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
  decodeHeader,
  encodeHeader,
  HEADER_BYTES,
  PAGE_BYTES,
  pageAt,
  SAMPLE_FLOAT32,
  type StreamHeader,
} from './stream-file.ts';

export type StoreRequest =
  | { type: 'probe'; id: number }
  | { type: 'open'; id: number; index: number; name: string; key: string }
  | { type: 'begin'; id: number; index: number; name: string; header: StreamHeader }
  | { type: 'pages'; id: number; index: number; first: number; data: ArrayBuffer }
  | { type: 'finish'; id: number; index: number }
  | { type: 'close'; index: number }
  | { type: 'closeAll' }
  | { type: 'attach'; spec: StreamSpec | null }
  | { type: 'patience'; ms: number };

export type StoreReply =
  | { id: number; ok: true; frames?: number; channels?: number }
  | { id: number; ok: false; error: string }
  | { type: 'failed'; index: number };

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
  const at = pageAt(page);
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
  } catch {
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
    .catch(() => {
      f.broken = 3;
    })
    .finally(() => {
      f.reopening = false;
      server?.serve();
    });
}

let server: StreamServer | null = null;
let serving = 0;

function attach(spec: StreamSpec | null): void {
  const gen = ++serving;
  server = spec
    ? new StreamServer(spec, (index, page, into) => {
        const f = files.get(index);
        if (!f) return 'failed';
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

// ---- writing, and what's kept ----

/** When each file was last used, and its size: what goes first when the store is full. */
let index: Record<string, { bytes: number; used: number }> | null = null;
let indexDirty: ReturnType<typeof setTimeout> | null = null;

async function loadIndex(): Promise<Record<string, { bytes: number; used: number }>> {
  if (index) return index;
  index = {};
  try {
    const h = await handleOf(INDEX, true);
    try {
      const bytes = new Uint8Array(h.getSize());
      h.read(bytes, { at: 0 });
      const read = bytes.length ? (JSON.parse(new TextDecoder().decode(bytes)) as unknown) : {};
      if (read && typeof read === 'object') index = read as Record<string, { bytes: number; used: number }>;
    } finally {
      h.close();
    }
  } catch {
    // (none yet, or unreadable: begun afresh)
  }
  return index;
}

function used(name: string, bytes: number): void {
  void loadIndex().then((i) => {
    i[name] = { bytes, used: Date.now() };
    if (indexDirty) return;
    indexDirty = setTimeout(() => {
      indexDirty = null;
      void saveIndex().then(() => tidy());
    }, 2000);
  });
}

async function saveIndex(): Promise<void> {
  const i = await loadIndex();
  try {
    const h = await handleOf(INDEX, true);
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(i));
      h.truncate(0);
      h.write(bytes, { at: 0 });
      h.flush();
    } finally {
      h.close();
    }
  } catch {
    // (kept in memory: written the next time)
  }
}

/**
 * The store kept within its room (a quarter of what the browser allows this site, 8 GB at most):
 * the files used longest ago go first, never one that's open. Files the index doesn't know (a
 * writing that never finished) go too. When `aggressive` is true (recovering from a full-storage
 * write), evict every closed file to maximize available headroom.
 */
async function tidy(aggressive = false): Promise<void> {
  const i = await loadIndex();
  const open = new Set([...files.values()].map((f) => f.name));
  const dir = await folder();
  const present = new Set<string>();
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) present.add(name);
  for (const name of present) {
    if (name === INDEX || open.has(name) || i[name]) continue;
    await dir.removeEntry(name).catch(() => undefined);
  }
  for (const name of Object.keys(i)) if (!present.has(name)) delete i[name];
  const quota = (await navigator.storage.estimate().catch(() => ({ quota: 0 }))).quota ?? 0;
  const room = aggressive
    ? 0
    : quota > 0
      ? Math.min(8 * 2 ** 30, Math.max(Math.min(512 * 2 ** 20, quota * 0.4), quota / 4))
      : 512 * 2 ** 20;
  let total = Object.values(i).reduce((sum, e) => sum + e.bytes, 0);
  const oldest = Object.entries(i).sort((a, b) => a[1].used - b[1].used);
  for (const [name, e] of oldest) {
    if (total <= room) break;
    if (open.has(name)) continue;
    await dir.removeEntry(name).catch(() => undefined);
    delete i[name];
    total -= e.bytes;
  }
  await saveIndex();
}

type Opened = { ok: true; frames: number; channels: number } | { ok: false; error: string };

async function open(index: number, name: string, key: string): Promise<Opened> {
  let h: FileSystemSyncAccessHandle;
  try {
    h = await handleOf(name, false);
  } catch (err) {
    return { ok: false, error: (err as Error)?.name ?? 'not there' };
  }
  const head = new Uint8Array(HEADER_BYTES);
  h.read(head, { at: 0 });
  const header = decodeHeader(head);
  if (!header?.complete || header.key !== key || header.sampleType !== SAMPLE_FLOAT32) {
    h.close();
    return { ok: false, error: 'not the recording asked for' };
  }
  files.set(index, { name, key, handle: h, reopening: false, broken: 0, writing: false });
  used(name, h.getSize());
  return { ok: true, frames: header.frames, channels: header.channels };
}

async function handle(msg: StoreRequest): Promise<void> {
  switch (msg.type) {
    case 'probe': {
      // the store as it will be used: a file, a sync access handle, a read into shared memory
      try {
        const h = await handleOf('probe.bin', true);
        try {
          h.truncate(0);
          const bytes = new Uint8Array(PAGE_BYTES).fill(7);
          h.write(bytes, { at: 0 });
          h.flush();
          const into = new Uint8Array(new SharedArrayBuffer(PAGE_BYTES));
          let n: number;
          try {
            n = h.read(into, { at: 0 });
          } catch {
            n = h.read(new Uint8Array(PAGE_BYTES), { at: 0 });
          }
          if (n !== PAGE_BYTES) throw new Error('short read');
        } finally {
          h.close();
        }
        await (await folder()).removeEntry('probe.bin').catch(() => undefined);
        say({ id: msg.id, ok: true });
      } catch (err) {
        say({ id: msg.id, ok: false, error: String((err as Error)?.message ?? err) });
      }
      return;
    }
    case 'open': {
      const reply = await open(msg.index, msg.name, msg.key);
      say({ ...reply, id: msg.id });
      return;
    }
    case 'begin': {
      try {
        await tidy();
        const h = await handleOf(msg.name, true);
        h.truncate(0);
        h.write(encodeHeader({ ...msg.header, complete: false }), { at: 0 });
        files.set(msg.index, {
          name: msg.name,
          key: msg.header.key,
          handle: h,
          reopening: false,
          broken: 0,
          writing: true,
        });
        say({ id: msg.id, ok: true });
      } catch (err) {
        say({ id: msg.id, ok: false, error: String((err as Error)?.message ?? err) });
      }
      return;
    }
    case 'pages': {
      const f = files.get(msg.index);
      try {
        if (!f?.handle) throw new Error('not being written');
        const bytes = new Uint8Array(msg.data);
        let done = 0;
        let retried = false;
        while (done < bytes.length) {
          let n = 0;
          try {
            n = f.handle.write(bytes.subarray(done), { at: pageAt(msg.first) + done });
          } catch (writeErr) {
            if (retried) throw writeErr;
            retried = true;
            await tidy(true);
            continue;
          }
          if (!(n > 0)) {
            if (!retried) {
              retried = true;
              await tidy(true);
              continue;
            }
            throw new Error('the device’s storage is full');
          }
          done += n;
        }
        say({ id: msg.id, ok: true });
      } catch (err) {
        say({ id: msg.id, ok: false, error: String((err as Error)?.message ?? err) });
      }
      return;
    }
    case 'finish': {
      const f = files.get(msg.index);
      try {
        if (!f?.handle) throw new Error('not being written');
        f.handle.flush();
        const head = new Uint8Array(HEADER_BYTES);
        f.handle.read(head, { at: 0 });
        const header = decodeHeader(head);
        if (!header) throw new Error('its header is gone');
        f.handle.write(encodeHeader({ ...header, complete: true }), { at: 0 });
        f.handle.flush();
        f.writing = false;
        used(f.name, f.handle.getSize());
        say({ id: msg.id, ok: true });
      } catch (err) {
        say({ id: msg.id, ok: false, error: String((err as Error)?.message ?? err) });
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
      if (f?.writing) await (await folder()).removeEntry(f.name).catch(() => undefined);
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
