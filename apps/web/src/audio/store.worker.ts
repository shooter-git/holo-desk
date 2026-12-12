/// <reference lib="webworker" />
/**
 * The device's storage, for recordings played from it (store.ts, stream-file.ts): the one thread
 * that reads and writes the browser's private storage (its origin private file system). It writes
 * a recording's pages as the page hands them over, keeps each file open, and fills the slots the
 * engines ask for (StreamServer) from the file, straight into the memory they read.
 *
 * Every file is opened here alone, with a sync access handle (a browser lets one be open at a time):
 * one put away with the page (it was hidden into the back/forward cache) is opened again when it's
 * next read, and one another tab has open is tried again for a few seconds.
 */
import { StreamServer, type StreamSpec } from '@holo/engine';
import {
  copyOf,
  decodeHeader,
  encodeHeader,
  HEADER_BYTES,
  layoutOf,
  PAGE_BYTES,
  placeOf,
  runsOf,
  SAMPLE_FLOAT32,
  STREAM_FORMAT,
  type StreamHeader,
  unlayPages,
} from './stream-file.ts';

export type StoreRequest =
  | { type: 'probe'; id: number }
  | { type: 'open'; id: number; index: number; name: string; key: string }
  | { type: 'begin'; id: number; index: number; name: string; header: StreamHeader }
  /** Pages written, in order: their numbers, and their frames one after another (silent ones left out). */
  | { type: 'pages'; id: number; index: number; pages: number[]; data: ArrayBuffer }
  | { type: 'finish'; id: number; index: number }
  | { type: 'close'; index: number }
  | { type: 'closeAll' }
  | { type: 'attach'; spec: StreamSpec | null }
  | { type: 'patience'; ms: number }
  | { type: 'list'; id: number }
  | { type: 'forget'; id: number; names: string[] }
  | { type: 'read'; id: number; name: string; key: string; shared: boolean };

export type StoreReply =
  | {
      id: number;
      ok: true;
      frames?: number;
      channels?: number;
      /** A recording's frames read whole (`read`). */
      audio?: Float32Array[];
      /** The file opened or finished (a recording found under a key from before has another's name). */
      name?: string;
      /** The probe: the store can be used, but the device's storage is full (nothing could be written). */
      full?: boolean;
      files?: KeptFile[];
      freed?: number;
      kept?: string[];
      /** What went wrong reaching the store's files lately (Settings › Audio's details). */
      troubles?: string[];
    }
  | { id: number; ok: false; error: string; name?: string }
  | { type: 'failed'; index: number }
  /** The browser's storage stopped answering this worker (Safari: "Connection is lost"): a new one is needed. */
  | { type: 'lost' };

const FOLDER = 'holo-recordings';
const INDEX = 'index.json';
/**
 * How long a file another tab (or a page reloaded a moment ago) has open is tried again for, ms: a
 * few seconds, after which the recording is held instead; on a phone, where holding it is what this
 * is for, a minute (the page says so: patience).
 */
let lockedFor = 8000;

interface Open {
  name: string;
  key: string;
  handle: FileSystemSyncAccessHandle | null;
  reopening: boolean;
  /** Reads that went wrong in a row (a third gives the file up). */
  broken: number;
  writing: boolean;
  /** Where each page is among those written, counting from 1, 0 for silence (null: every page, in order). */
  map: Uint32Array | null;
  /** Where the pages written begin. */
  data: number;
  /** How many pages have been written (one being written). */
  stored: number;
}

const files = new Map<number, Open>();
let folderHandle: Promise<FileSystemDirectoryHandle> | null = null;
const folder = () =>
  (folderHandle ??= navigator.storage.getDirectory().then((root) => root.getDirectoryHandle(FOLDER, { create: true })));
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const say = (msg: StoreReply) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);

/** A file's sync access handle, tried again while another tab (or a page put away) has it open. */
async function handleOf(name: string, create: boolean): Promise<FileSystemSyncAccessHandle> {
  const file = await (await folder()).getFileHandle(name, { create });
  const until = Date.now() + lockedFor;
  for (let wait = 50; ; wait = Math.min(wait * 2, 1000)) {
    try {
      return await file.createSyncAccessHandle();
    } catch (err) {
      if ((err as Error)?.name !== 'NoModificationAllowedError' || Date.now() > until) throw err;
      await pause(wait);
    }
  }
}

// ---- reading: the engines' pages ----

/** Read into a copy and copied across, where a browser won't read into shared memory. */
let scratch: Uint8Array | null = null;

function readPage(f: Open, page: number, into: Float32Array): 'ok' | 'failed' | 'later' {
  const handle = f.handle;
  if (!handle) {
    // (one that couldn't be opened again: given up)
    if (f.broken >= 3) return 'failed';
    reopen(f);
    return 'later';
  }
  const at = placeOf(page, f.data, f.map);
  // (silence, not written: zeros, as it was)
  if (at === null) {
    into.fill(0, 0, PAGE_BYTES / 4);
    return 'ok';
  }
  try {
    let n: number;
    if (scratch) {
      n = handle.read(scratch, { at });
      new Uint8Array(into.buffer, into.byteOffset, PAGE_BYTES).set(scratch);
    } else {
      try {
        n = handle.read(new Uint8Array(into.buffer, into.byteOffset, PAGE_BYTES), { at });
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        scratch = new Uint8Array(PAGE_BYTES);
        n = handle.read(scratch, { at });
        new Uint8Array(into.buffer, into.byteOffset, PAGE_BYTES).set(scratch);
      }
    }
    if (n !== PAGE_BYTES) throw new Error(`page ${page}: ${n} bytes`);
    f.broken = 0;
    return 'ok';
  } catch (err) {
    // (the storage gone for this worker: the page starts a new one, and the page is read there)
    if (isLost(err)) {
      noteLost(err);
      return 'later';
    }
    // (closed under it, or the file itself gone wrong: opened again, then given up)
    if (++f.broken >= 3) return 'failed';
    try {
      handle.close();
    } catch {
      // (closed already)
    }
    f.handle = null;
    reopen(f);
    return 'later';
  }
}

function reopen(f: Open): void {
  if (f.reopening || f.writing) return;
  f.reopening = true;
  void handleOf(f.name, false)
    .then((h) => {
      if ([...files.values()].includes(f)) f.handle = h;
      else h.close();
    })
    .catch((err: unknown) => {
      // (the storage gone for this worker: not the file's fault, the page starts a new worker)
      if (isLost(err)) noteLost(err);
      else f.broken = 3;
    })
    .finally(() => {
      f.reopening = false;
      server?.serve();
    });
}

/** When this worker started, and how long a file it doesn't have yet is waited for after that (ms). */
const born = Date.now();
const REOPEN_MS = 15_000;

let server: StreamServer | null = null;
let serving = 0;

function attach(spec: StreamSpec | null): void {
  const gen = ++serving;
  server = spec
    ? new StreamServer(spec, (index, page, into) => {
        const f = files.get(index);
        // (a worker started anew a moment ago: the page is opening its files again under their numbers,
        // and the engines wait for them a moment rather than take them as failed)
        if (!f) return Date.now() - born < REOPEN_MS ? 'later' : 'failed';
        const got = readPage(f, page, into);
        if (got === 'failed') say({ type: 'failed', index });
        return got;
      })
    : null;
  if (server) void serve(server, gen);
}

async function serve(s: StreamServer, gen: number): Promise<void> {
  while (gen === serving) {
    const bell = s.bell;
    s.serve();
    // (one waiting for a file to be opened again: looked at again soon; else when the engines ask)
    await s.untilBell(bell, s.asked ? 20 : 1000);
  }
}

// ---- what's kept ----

/**
 * What the store knows of each file, by name: its size, when it was last used and begun, and whose
 * recording it is (stream-file.ts copyOf). Files from before these were kept (only size and use) are
 * read for them once (their header says). Another tab's store writes the same index: each change is
 * put onto the index as it is on the device at that moment, never the whole of a copy held here.
 */
export interface KeptEntry {
  bytes: number;
  used: number;
  /** When its writing began (a file begun a moment ago, by this tab or another, is never let go of). */
  at?: number;
  project?: string;
  file?: string;
  copy?: string;
  /** Written to the end (absent in an index from before: only finished files were in it). */
  complete?: boolean;
}

export interface KeptFile extends KeptEntry {
  name: string;
}

/** How long a file begun is left alone, whatever the index says of it (ms). */
const GRACE = 10 * 60 * 1000;

/** The index as last read and changed here. */
let index: Record<string, KeptEntry> | null = null;
/** Changes not yet written (null: the file's gone). */
const pending = new Map<string, Partial<KeptEntry> | null>();
let indexDirty: ReturnType<typeof setTimeout> | null = null;

async function readIndex(): Promise<Record<string, KeptEntry>> {
  let read: Record<string, KeptEntry> = {};
  try {
    const h = await handleOf(INDEX, true);
    try {
      const bytes = new Uint8Array(h.getSize());
      h.read(bytes, { at: 0 });
      const parsed = bytes.length ? (JSON.parse(new TextDecoder().decode(bytes)) as unknown) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) read = parsed as Record<string, KeptEntry>;
    } finally {
      h.close();
    }
  } catch {
    // (none yet, or unreadable: begun afresh)
  }
  return read;
}

/** The index with the changes made here put onto it. */
function merged(base: Record<string, KeptEntry>): Record<string, KeptEntry> {
  const out = { ...base };
  for (const [name, change] of pending) {
    if (change === null) delete out[name];
    else out[name] = { bytes: 0, used: 0, ...out[name], ...change };
  }
  return out;
}

async function loadIndex(): Promise<Record<string, KeptEntry>> {
  if (!index) index = merged(await readIndex());
  return index;
}

function change(name: string, c: Partial<KeptEntry> | null): void {
  const was = pending.get(name);
  pending.set(name, c === null ? null : { ...(was ?? {}), ...c });
  if (index) {
    if (c === null) delete index[name];
    else index[name] = { bytes: 0, used: 0, ...index[name], ...c };
  }
  if (indexDirty) return;
  indexDirty = setTimeout(() => {
    indexDirty = null;
    void saveIndex().then(tidy);
  }, 2000);
}

function used(name: string, bytes: number): void {
  change(name, { bytes, used: Date.now() });
}

/** The changes made here written onto the index as the device has it now (another tab's with them). */
async function saveIndex(): Promise<void> {
  if (!pending.size) return;
  const writing = new Map(pending);
  pending.clear();
  try {
    const h = await handleOf(INDEX, true);
    try {
      const bytes = new Uint8Array(h.getSize());
      h.read(bytes, { at: 0 });
      let base: Record<string, KeptEntry> = {};
      try {
        const parsed = bytes.length ? (JSON.parse(new TextDecoder().decode(bytes)) as unknown) : {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, KeptEntry>;
      } catch {
        // (unreadable: written afresh)
      }
      for (const [name, c] of writing) {
        if (c === null) delete base[name];
        else base[name] = { bytes: 0, used: 0, ...base[name], ...c };
      }
      const out = new TextEncoder().encode(JSON.stringify(base));
      h.truncate(0);
      h.write(out, { at: 0 });
      h.flush();
      // (what this page knows is what the device has, with what's changed here since)
      index = merged(base);
    } finally {
      h.close();
    }
  } catch {
    // (kept: written the next time)
    for (const [name, c] of writing) if (!pending.has(name)) pending.set(name, c);
  }
}

/**
 * What went wrong reaching the store's files lately (listing them, reading what one holds, deleting
 * one, writing): said in Settings › Audio's details, so a device's own trouble can be seen.
 */
const troubles: string[] = [];

/**
 * Whether the browser's storage has stopped answering this worker for good: Safari says "Connection is
 * lost" once its storage process has gone (a device whose storage is full, say), and every call after
 * fails. A new worker has a new connection.
 */
const isLost = (err: unknown) => /connection is lost/i.test(String((err as Error)?.message ?? ''));
let saidLost = false;
function noteLost(err: unknown): void {
  if (saidLost || !isLost(err)) return;
  saidLost = true;
  say({ type: 'lost' });
}

function trouble(what: string, err: unknown): void {
  noteLost(err);
  const e = err as Error | undefined;
  const line = `${what}: ${e?.name ?? 'Error'}${e?.message ? ` (${e.message})` : ''}`;
  if (troubles.includes(line)) return;
  troubles.push(line);
  if (troubles.length > 8) troubles.shift();
}

/** What a file holds, as far as its header says: its key, whether it was written to the end, its size. */
interface FileHead {
  key: string | null;
  complete: boolean;
  size: number;
  /** When it was last written (0: not known). */
  modified: number;
}

/**
 * What a file holds, read without writing to it: one this store has open is known already; else its
 * header as a File gives it, else as a sync access handle reads it (as playback does: a browser whose
 * storage is full may hand no File out). Null: not readable now (another tab has it open, say).
 */
async function headerOf(name: string): Promise<FileHead | null> {
  const mine = [...files.values()].find((f) => f.name === name);
  if (mine) {
    let size = 0;
    try {
      size = mine.handle?.getSize() ?? 0;
    } catch {
      // (closed under it: its size comes with the next look)
    }
    return { key: mine.key, complete: !mine.writing, size, modified: Date.now() };
  }
  let handle: FileSystemFileHandle;
  try {
    handle = await (await folder()).getFileHandle(name);
  } catch (err) {
    // (not there: one being looked for that was never written, an everyday miss)
    if ((err as Error)?.name !== 'NotFoundError') trouble('finding a file', err);
    return null;
  }
  try {
    const file = await handle.getFile();
    const header = decodeHeader(new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer()));
    return {
      key: header?.key ?? null,
      complete: header?.complete === true,
      size: file.size,
      modified: file.lastModified,
    };
  } catch (err) {
    trouble('reading a file', err);
  }
  try {
    const h = await handle.createSyncAccessHandle();
    try {
      const head = new Uint8Array(HEADER_BYTES);
      h.read(head, { at: 0 });
      const header = decodeHeader(head);
      return { key: header?.key ?? null, complete: header?.complete === true, size: h.getSize(), modified: 0 };
    } finally {
      h.close();
    }
  } catch (err) {
    if ((err as Error)?.name !== 'NoModificationAllowedError') trouble('opening a file', err);
    return null;
  }
}

/** What a file whose index entry doesn't say whose it is (from before, or another tab's) holds, from its header. */
async function learn(name: string, e: KeptEntry | undefined): Promise<void> {
  const read = await headerOf(name);
  if (!read) return;
  const of = read.key ? copyOf(read.key) : null;
  change(name, {
    bytes: e?.bytes || read.size,
    used: e?.used || read.modified,
    at: e?.at ?? read.modified,
    project: of?.project ?? '',
    file: of?.file ?? '',
    copy: of?.copy ?? '',
    complete: read.complete,
  });
}

/**
 * The index made whole: every file in the folder in it (one another tab wrote, or a writing that never
 * finished), each one saying whose it is, and none that's gone. A file that never finished and is past
 * its grace goes.
 */
async function tidy(): Promise<void> {
  const i = await loadIndex();
  const open = new Set([...files.values()].map((f) => f.name));
  const dir = await folder();
  const present = new Set<string>();
  // (a listing that fails part way: those listed, and those the index knows, are looked at, and nothing is
  // taken for gone)
  let listed = true;
  try {
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) present.add(name);
  } catch (err) {
    listed = false;
    trouble('listing the files', err);
    for (const name of Object.keys(i)) present.add(name);
  }
  const now = Date.now();
  for (const name of present) {
    if (name === INDEX || name === 'probe.bin' || open.has(name)) continue;
    try {
      const e = (index ?? i)[name];
      if (!e || e.copy === undefined || (e.copy === '' && !e.project)) await learn(name, e);
      const known = (index ?? i)[name];
      if (known && known.complete === false && now - (known.at ?? 0) > GRACE) {
        if (
          await dir.removeEntry(name).then(
            () => true,
            () => false,
          )
        )
          change(name, null);
      }
    } catch (err) {
      trouble('looking at a file', err);
    }
  }
  if (listed) for (const name of Object.keys(index ?? i)) if (!present.has(name) && !open.has(name)) change(name, null);
  await saveIndex();
}

/** Every file the store keeps, and whose it is (the page decides what goes: kept-audio.ts). */
async function list(): Promise<KeptFile[]> {
  try {
    await tidy();
  } catch (err) {
    trouble('tidying the files', err);
  }
  return Object.entries(await loadIndex())
    .filter(([name]) => name !== INDEX && name !== 'probe.bin')
    .map(([name, e]) => ({ ...e, name }));
}

/** Files let go of, by name: closed here first (the page released them), then deleted. How much was freed. */
async function forget(names: readonly string[]): Promise<{ freed: number; kept: string[] }> {
  const i = await loadIndex();
  const dir = await folder();
  let freed = 0;
  const kept: string[] = [];
  for (const name of names) {
    for (const [n, f] of files)
      if (f.name === name) {
        files.delete(n);
        try {
          f.handle?.close();
        } catch {
          // (closed already)
        }
      }
    const bytes = i[name]?.bytes ?? 0;
    const gone = await dir.removeEntry(name).then(
      () => true,
      (err: unknown) => {
        if ((err as Error)?.name === 'NotFoundError') return true;
        trouble('deleting a file', err);
        return false;
      },
    );
    if (gone) {
      freed += bytes;
      change(name, null);
    } else kept.push(name);
  }
  await saveIndex();
  return { freed, kept };
}

/**
 * The complete file holding the recording `key` names, whatever key it was written under (one from
 * before has the browser in its key, and its name from that): null, none here.
 */
async function findCopy(name: string, key: string): Promise<string | null> {
  const want = copyOf(key)?.copy;
  if (!want) return null;
  // (files from before, or another tab's, read once for whose they are)
  for (const [n, e] of Object.entries(await loadIndex())) if (e.copy === undefined) await learn(n, e);
  const i = await loadIndex();
  const matches = Object.keys(i)
    .filter((n) => i[n]?.copy === want && i[n]?.complete !== false)
    .sort((a, b) => (i[b]?.used ?? 0) - (i[a]?.used ?? 0));
  if (matches.includes(name)) return name;
  if (matches[0]) return matches[0];
  // (one another tab finished a moment ago, its index entry not written yet: by its own name)
  const read = await headerOf(name);
  return read?.complete && read.key && copyOf(read.key)?.copy === want ? name : null;
}

type Opened = { ok: true; frames: number; channels: number; name: string } | { ok: false; error: string };

async function open(index: number, name: string, key: string): Promise<Opened> {
  const want = copyOf(key)?.copy;
  const found = await findCopy(name, key);
  if (!found || !want) return { ok: false, error: 'not there' };
  let h: FileSystemSyncAccessHandle;
  try {
    h = await handleOf(found, false);
  } catch (err) {
    return { ok: false, error: (err as Error)?.name ?? 'not there' };
  }
  const head = new Uint8Array(HEADER_BYTES);
  let header: StreamHeader | null = null;
  try {
    h.read(head, { at: 0 });
    header = decodeHeader(head);
  } catch {
    // (unreadable: as one that isn't the recording asked for)
  }
  if (!header?.complete || copyOf(header.key)?.copy !== want || header.sampleType !== SAMPLE_FLOAT32) {
    h.close();
    return { ok: false, error: 'not the recording asked for' };
  }
  // (the second format: where its pages are)
  const layout = layoutOf(header);
  let map: Uint32Array | null = null;
  if (layout.map !== null) {
    map = new Uint32Array(layout.pages);
    const bytes = new Uint8Array(map.buffer);
    if (h.read(bytes, { at: layout.map }) !== bytes.length) {
      h.close();
      return { ok: false, error: 'not the recording asked for' };
    }
  }
  files.set(index, {
    name: found,
    key,
    handle: h,
    reopening: false,
    broken: 0,
    writing: false,
    map,
    data: layout.data,
    stored: 0,
  });
  const of = copyOf(header.key);
  change(found, { project: of?.project, file: of?.file, copy: want, complete: true });
  used(found, h.getSize());
  return { ok: true, frames: header.frames, channels: header.channels, name: found };
}

/**
 * A recording's frames read whole from its file (held from the device's storage, as `load` would
 * have decoded them): into shared memory when asked. Null: no complete copy of it here.
 */
async function readAll(name: string, key: string, shared: boolean): Promise<Float32Array[] | null> {
  const found = await findCopy(name, key);
  if (!found) return null;
  // (one this store has open to play from: read through its handle)
  const mine = [...files.values()].find((f) => f.name === found && f.handle && !f.writing);
  const h = mine?.handle ?? (await handleOf(found, false));
  try {
    const head = new Uint8Array(HEADER_BYTES);
    h.read(head, { at: 0 });
    const header = decodeHeader(head);
    if (!header?.complete || copyOf(header.key)?.copy !== copyOf(key)?.copy) return null;
    const count = header.channels > 1 ? 2 : 1;
    const out = Array.from({ length: count }, () =>
      shared && typeof SharedArrayBuffer !== 'undefined'
        ? new Float32Array(new SharedArrayBuffer(header.frames * 4))
        : new Float32Array(header.frames),
    );
    const layout = layoutOf(header);
    let map: Uint32Array | null = null;
    if (layout.map !== null) {
      map = new Uint32Array(layout.pages);
      const bytes = new Uint8Array(map.buffer);
      if (h.read(bytes, { at: layout.map }) !== bytes.length) throw new Error('short read');
    }
    // read a run of pages at a time, those that follow one another in the file (silence stays the zeros it is)
    const chunk = new Uint8Array(Math.min(64, Math.max(1, layout.pages)) * PAGE_BYTES);
    for (const { first, count: n, at } of runsOf(layout.pages, layout.data, map, 64)) {
      const view = chunk.subarray(0, n * PAGE_BYTES);
      if (h.read(view, { at }) !== view.length) throw new Error('short read');
      unlayPages(new Float32Array(chunk.buffer, 0, (n * PAGE_BYTES) / 4), first, out);
    }
    used(found, h.getSize());
    return out;
  } finally {
    if (!mine) h.close();
  }
}

/** Whether a file opens with a sync access handle and reads into shared memory (a page, or what it has). */
async function readsInto(name: string): Promise<boolean> {
  const h = await handleOf(name, false);
  try {
    const want = Math.min(PAGE_BYTES, h.getSize());
    const into = new Uint8Array(new SharedArrayBuffer(PAGE_BYTES), 0, want);
    let n: number;
    try {
      n = h.read(into, { at: 0 });
    } catch {
      n = h.read(new Uint8Array(want), { at: 0 });
    }
    return n === want;
  } finally {
    h.close();
  }
}

/** A file the store keeps already (a copy first, else the index): read to probe a store too full to write in. */
async function keptFileName(dir: FileSystemDirectoryHandle): Promise<string | null> {
  let index: string | null = null;
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
    if (name.endsWith('.holostream')) return name;
    if (name === INDEX) index = name;
  }
  return index;
}

/** An error as the page is told it: its message and its kind (the storage full, a file another tab has open). */
function failed(id: number, err: unknown): StoreReply {
  noteLost(err);
  const e = err as Error | undefined;
  return { id, ok: false, error: String(e?.message ?? err), name: e?.name ?? 'Error' };
}

/**
 * A write that failed, as the page is told it: no room, whatever the browser called it (Safari says
 * "Internal error", an UnknownError, where others say QuotaExceededError), so room is made and the
 * write tried again, and the person asked if that's not enough. Not a file another tab has open.
 */
function writeFailed(id: number, err: unknown): StoreReply {
  const r = failed(id, err);
  if ('name' in r && r.name !== 'NoModificationAllowedError' && r.name !== 'NotFoundError')
    r.name = 'QuotaExceededError';
  return r;
}

async function handle(msg: StoreRequest): Promise<void> {
  switch (msg.type) {
    case 'probe': {
      // the store as it will be used: a sync access handle, a read into shared memory. Shown first on a file
      // the store keeps already (no room needed), else on a page written for it. Room to write is asked
      // apart: a device whose storage is full still plays what it keeps, and needs it tended most of all,
      // so any write that fails (Safari says "Internal error" where others say the quota) is `full`, never
      // a store that can't be used
      let full = false;
      try {
        const dir = await folder();
        const kept = await keptFileName(dir);
        let shown = kept !== null && (await readsInto(kept).catch(() => false));
        try {
          const h = await handleOf('probe.bin', true);
          try {
            h.truncate(0);
            if (h.write(new Uint8Array(PAGE_BYTES).fill(7), { at: 0 }) !== PAGE_BYTES)
              throw new DOMException('the device’s storage is full', 'QuotaExceededError');
            h.flush();
          } finally {
            h.close();
          }
          if (!shown) shown = await readsInto('probe.bin');
        } catch (err) {
          full = true;
          trouble('writing (the device’s storage is taken as full)', err);
        }
        await dir.removeEntry('probe.bin').catch(() => undefined);
        if (!shown) throw new Error('this browser can’t read its storage into shared memory');
        say({ id: msg.id, ok: true, full });
      } catch (err) {
        say(failed(msg.id, err));
      }
      return;
    }
    case 'open': {
      const reply = await open(msg.index, msg.name, msg.key);
      say({ ...reply, id: msg.id });
      return;
    }
    case 'begin': {
      let h: FileSystemSyncAccessHandle | null = null;
      try {
        h = await handleOf(msg.name, true);
        h.truncate(0);
        // (a short write: the storage full)
        if (!(h.write(encodeHeader({ ...msg.header, complete: false }), { at: 0 }) > 0))
          throw new DOMException('the device’s storage is full', 'QuotaExceededError');
        const layout = layoutOf({ ...msg.header, format: STREAM_FORMAT });
        files.set(msg.index, {
          name: msg.name,
          key: msg.header.key,
          handle: h,
          reopening: false,
          broken: 0,
          writing: true,
          map: new Uint32Array(layout.pages),
          data: layout.data,
          stored: 0,
        });
        const of = copyOf(msg.header.key);
        const now = Date.now();
        change(msg.name, {
          bytes: HEADER_BYTES,
          used: now,
          at: now,
          project: of?.project ?? '',
          file: of?.file ?? '',
          copy: of?.copy ?? '',
          complete: false,
        });
        say({ id: msg.id, ok: true });
      } catch (err) {
        // (not begun: its handle let go of, and the file with it, so nothing holds it when it's tried again)
        if (h && !files.has(msg.index)) {
          try {
            h.close();
          } catch {
            // (closed already)
          }
          await (await folder()).removeEntry(msg.name).catch(() => undefined);
        }
        say(writeFailed(msg.id, err));
      }
      return;
    }
    case 'pages': {
      const f = files.get(msg.index);
      try {
        if (!f?.handle || !f.map) throw new Error('not being written');
        const bytes = new Uint8Array(msg.data, 0, msg.pages.length * PAGE_BYTES);
        // each after the last written (silent pages aren't: the map says so)
        const at = f.data + f.stored * PAGE_BYTES;
        let done = 0;
        while (done < bytes.length) {
          const n = f.handle.write(bytes.subarray(done), { at: at + done });
          if (!(n > 0)) throw new DOMException('the device’s storage is full', 'QuotaExceededError');
          done += n;
        }
        for (const page of msg.pages) f.map[page] = ++f.stored;
        say({ id: msg.id, ok: true });
      } catch (err) {
        say(writeFailed(msg.id, err));
      }
      return;
    }
    case 'finish': {
      const f = files.get(msg.index);
      try {
        if (!f?.handle) throw new Error('not being written');
        // the map, then the header saying it's whole
        if (f.map) {
          const map = new Uint8Array(f.map.buffer);
          if (f.handle.write(map, { at: HEADER_BYTES }) !== map.length)
            throw new DOMException('the device’s storage is full', 'QuotaExceededError');
        }
        f.handle.flush();
        const head = new Uint8Array(HEADER_BYTES);
        f.handle.read(head, { at: 0 });
        const header = decodeHeader(head);
        if (!header) throw new Error('its header is gone');
        f.handle.write(encodeHeader({ ...header, complete: true }), { at: 0 });
        f.handle.flush();
        f.writing = false;
        change(f.name, { complete: true });
        used(f.name, f.handle.getSize());
        say({ id: msg.id, ok: true, name: f.name });
      } catch (err) {
        say(writeFailed(msg.id, err));
      }
      return;
    }
    case 'close': {
      const f = files.get(msg.index);
      files.delete(msg.index);
      try {
        f?.handle?.close();
      } catch {
        // (closed already)
      }
      if (f?.writing) {
        await (await folder()).removeEntry(f.name).catch(() => undefined);
        change(f.name, null);
      }
      return;
    }
    case 'closeAll': {
      // the page put away: every file let go of (another tab may want them), opened again as they're read
      for (const f of files.values()) {
        try {
          f.handle?.close();
        } catch {
          // (closed already)
        }
        f.handle = null;
      }
      return;
    }
    case 'list': {
      try {
        say({ id: msg.id, ok: true, files: await list(), troubles: [...troubles] });
      } catch (err) {
        say(failed(msg.id, err));
      }
      return;
    }
    case 'forget': {
      try {
        const { freed, kept } = await forget(msg.names);
        say({ id: msg.id, ok: true, freed, kept, troubles: [...troubles] });
      } catch (err) {
        say(failed(msg.id, err));
      }
      return;
    }
    case 'read': {
      try {
        const channels = await readAll(msg.name, msg.key, msg.shared);
        if (!channels) say({ id: msg.id, ok: false, error: 'not there', name: 'NotFoundError' });
        else
          (self as unknown as DedicatedWorkerGlobalScope).postMessage(
            { id: msg.id, ok: true, audio: channels } satisfies StoreReply,
            channels.filter((c) => !(c.buffer instanceof SharedArrayBuffer)).map((c) => c.buffer as ArrayBuffer),
          );
      } catch (err) {
        say(failed(msg.id, err));
      }
      return;
    }
    case 'attach':
      attach(msg.spec);
      return;
    case 'patience':
      lockedFor = Math.max(0, msg.ms);
      return;
  }
}

// one request at a time, in the order they came (a file's pages after its beginning)
let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<StoreRequest>) => {
  const msg = e.data;
  // (the engines' memory changes hands at once: it's what reads are waiting on)
  if (msg.type === 'attach' || msg.type === 'closeAll' || msg.type === 'patience') {
    void handle(msg);
    return;
  }
  queue = queue.then(() => handle(msg)).catch(() => undefined);
};
