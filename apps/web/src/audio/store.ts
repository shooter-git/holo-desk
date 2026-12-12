/**
 * Recordings kept in the device's storage, to be played from it (the page's side of
 * store.worker.ts): whether this browser can, each recording's file found or written (from the
 * frames the decoder gives, a stretch at a time, never a second copy of them held), and the engines'
 * slots handed to the store to fill. Each file gets a number for as long as the page is open (never
 * another's: the engines know pages by it).
 */
import type { StreamSpec } from '@holo/engine';
import type { KeptFile, StoreReply, StoreRequest } from './store.worker.ts';
import StoreWorker from './store.worker.ts?worker';
import { layPages, PAGE_BYTES, packSound, pagesOf, SAMPLE_FLOAT32, streamFileName } from './stream-file.ts';

/** Pages written at a time: 4 MB. */
const CHUNK_PAGES = 64;

export interface StoredRecording {
  /** The store's number for its file (what the engines ask for pages by). */
  index: number;
  frames: number;
  channels: number;
  /** The file's name in the store (one written under a key from before has its own). */
  name: string;
}

export type { KeptFile };

/** The store's refusal, with its kind: `QuotaExceededError` when the device's storage is full. */
export class StoreError extends Error {
  constructor(message: string, kind: string) {
    super(message);
    this.name = kind;
  }
}

type Request = StoreRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

class StreamStore {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly calls = new Map<number, (r: StoreReply) => void>();
  private probing: Promise<boolean> | null = null;
  private probed: boolean | null = null;
  /** Recordings found or written, by key (one on its way: the promise everyone asking waits on). */
  private readonly kept = new Map<string, Promise<StoredRecording>>();
  private readonly byIndex = new Map<number, string>();
  private nextIndex = 1;
  private readonly failedListeners = new Set<(key: string) => void>();

  /** Whether this page can reach the browser's private storage at all (to list and delete what's there). */
  private get reachable(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function' &&
      typeof Worker !== 'undefined' &&
      this.probed !== null
    );
  }

  /**
   * Whether a copy failed for want of room, and nothing has been let go of since: no copy is begun
   * meanwhile (the recording is asked about, or held), so a full device never grows.
   */
  noRoom = false;

  /** What went wrong reaching the store's files lately, as the store said (Settings › Audio's details). */
  troubles: string[] = [];

  /** Whether the device's storage was full as the studio started (the probe could write nothing). */
  fullAtStart = false;

  /** Whether this browser can play recordings from its storage (known once probe has answered). */
  get usable(): boolean {
    return this.probed === true;
  }

  /**
   * Whether this browser can: its storage read from a worker into shared memory. Asked once, at the
   * studio's start (never between a tap and the audio starting: a phone starts audio only from the tap).
   */
  probe(): Promise<boolean> {
    if (this.probing) return this.probing;
    const can =
      globalThis.crossOriginIsolated === true &&
      typeof SharedArrayBuffer !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function' &&
      typeof Worker !== 'undefined';
    this.probing = can
      ? this.call({ type: 'probe' }).then(
          (r) => {
            if ('ok' in r && r.ok && r.full) this.fullAtStart = true;
            return 'ok' in r && r.ok;
          },
          () => false,
        )
      : Promise.resolve(false);
    void this.probing.then((ok) => {
      this.probed = ok;
    });
    return this.probing;
  }

  /**
   * A recording's file: found in the store as it was written, or written now from `frames` (the
   * decoder's: read a stretch at a time, a page at a time). Rejected when the store won't have it
   * (full, refused): whoever asked holds it, as ever.
   */
  ensure(key: string, frames: () => Promise<readonly Float32Array[]>, rate: number): Promise<StoredRecording> {
    let job = this.kept.get(key);
    if (!job) {
      const made = this.keep(key, frames, rate);
      job = made;
      this.kept.set(key, made);
      made.then(
        (r) => {
          if (this.kept.get(key) === made) this.openByKey.set(key, r.name);
        },
        () => {
          if (this.kept.get(key) === made) this.kept.delete(key);
        },
      );
    }
    return job;
  }

  private async keep(
    key: string,
    frames: () => Promise<readonly Float32Array[]>,
    rate: number,
  ): Promise<StoredRecording> {
    const index = this.nextIndex++;
    const name = await streamFileName(key);
    const found = await this.call({ type: 'open', index, name, key });
    if ('ok' in found && found.ok && found.frames !== undefined && found.channels !== undefined) {
      this.byIndex.set(index, key);
      return { index, frames: found.frames, channels: found.channels, name: found.name ?? name };
    }
    // (the device found full, and no room made since: no copy begun, so a full device never grows)
    if (this.noRoom) throw new StoreError('The device’s storage: full', 'QuotaExceededError');
    const channels = await frames();
    const count = Math.min(2, channels.length);
    const length = channels[0]?.length ?? 0;
    const header = { key, frames: length, channels: count, rate, sampleType: SAMPLE_FLOAT32, complete: false };
    try {
      await this.must({ type: 'begin', index, name, header });
      const pages = pagesOf(length, count);
      const lay = channels.slice(0, count);
      for (let first = 0; first < pages; first += CHUNK_PAGES) {
        const n = Math.min(CHUNK_PAGES, pages - first);
        const chunk = new Float32Array((n * PAGE_BYTES) / 4);
        layPages(lay, first, chunk);
        // (silence through and through isn't written: the file's map says so, and it's read as zeros)
        const sound = packSound(chunk, first, n);
        if (sound.length) await this.must({ type: 'pages', index, pages: sound, data: chunk.buffer }, [chunk.buffer]);
      }
      await this.must({ type: 'finish', index });
    } catch (err) {
      this.post({ type: 'close', index });
      if ((err as Error)?.name === 'QuotaExceededError') this.noRoom = true;
      throw err;
    }
    this.byIndex.set(index, key);
    return { index, frames: length, channels: count, name };
  }

  /** A recording no longer played: its file let go of (kept in the store for the next time). */
  release(key: string): void {
    const job = this.kept.get(key);
    if (!job) return;
    this.kept.delete(key);
    this.openByKey.delete(key);
    void job.then(
      (r) => {
        this.byIndex.delete(r.index);
        this.post({ type: 'close', index: r.index });
      },
      () => undefined,
    );
  }

  /** Whether a recording's file is open, found or written (to be played from again at once). */
  has(key: string): boolean {
    return this.kept.has(key);
  }

  /** The recording's file, as `ensure` gave it (one still on its way: undefined). */
  stored(key: string): Promise<StoredRecording> | undefined {
    return this.kept.get(key);
  }

  /** Every file the store keeps, and whose recording each is (kept-audio.ts decides what goes). */
  async files(): Promise<KeptFile[]> {
    // (listed and let go of whether or not they can be played from: a store too full or too broken to play
    // from is still made room in, its files read and deleted without a sync access handle)
    if (!this.reachable) return [];
    const r = await this.call({ type: 'list' });
    if ('ok' in r && r.ok) this.troubles = r.troubles ?? [];
    else this.troubles = [...this.troubles, `listing the store: ${'error' in r ? r.error : 'refused'}`].slice(-8);
    return 'ok' in r && r.ok ? (r.files ?? []) : [];
  }

  /** The names of the files open here now (found or written, and not let go of). */
  async openNames(): Promise<Set<string>> {
    // (those found or written: one still on its way is being written, and kept as such, never waited for)
    return new Set(this.openByKey.values());
  }
  /** The file each recording found or written is open as, by key (openNames). */
  private readonly openByKey = new Map<string, string>();

  /**
   * Files deleted, by name: any open here let go of first (none the engines are playing: the plan
   * keeps those). How much was freed, and the names that couldn't go (another tab has them open).
   */
  async forget(names: readonly string[]): Promise<{ freed: number; kept: string[] }> {
    if (!names.length || !this.reachable) return { freed: 0, kept: [...names] };
    const going = new Set(names);
    for (const [key, job] of [...this.kept]) {
      const r = await job.catch(() => null);
      if (r && going.has(r.name)) this.release(key);
    }
    const r = await this.call({ type: 'forget', names: [...names] });
    if ('ok' in r && r.ok && r.troubles) this.troubles = r.troubles;
    // (room made: copies may be begun again)
    if ('ok' in r && r.ok && (r.freed ?? 0) > 0) this.noRoom = false;
    return 'ok' in r && r.ok ? { freed: r.freed ?? 0, kept: r.kept ?? [] } : { freed: 0, kept: [...names] };
  }

  /**
   * A recording's frames read whole from its file, as `load` would have decoded them (into shared
   * memory, `shared`): null when the store has no complete copy of it.
   */
  async read(key: string, shared: boolean): Promise<Float32Array[] | null> {
    if (!this.usable) return null;
    const r = await this.call({ type: 'read', name: await streamFileName(key), key, shared });
    return 'ok' in r && r.ok ? (r.audio ?? null) : null;
  }

  /** The engines' slots for the store to fill (null: none, the audio stopped or held). */
  attach(spec: StreamSpec | null): void {
    this.spec = spec;
    if (!spec && !this.worker) return;
    this.post({ type: 'attach', spec });
  }
  /** The engines' slots as last handed over (given again to a worker started anew). */
  private spec: StreamSpec | null = null;
  /** The patience as last asked (given again to a worker started anew). */
  private lockedMs: number | null = null;

  /**
   * How long a file another tab (or a page reloaded a moment ago) has open is tried again for before
   * the recording is held instead, ms.
   */
  patience(ms: number): void {
    this.lockedMs = ms;
    this.post({ type: 'patience', ms });
  }

  /**
   * The browser's storage stopped answering the store's worker (Safari: "Connection is lost", its storage
   * process gone, on a device whose storage is full, say): a new worker, with a new connection, is handed
   * the engines' slots and opens each file again under its number (the engines read on as they were). A
   * few times a page at most: after that, or when the new one is no better, the person is told (onLost).
   */
  private restart(): Promise<void> {
    if (this.restarting) return this.restarting;
    this.restarting = (async () => {
      if (this.restarts >= 3) {
        this.giveUp();
        return;
      }
      this.restarts++;
      this.worker?.terminate();
      this.worker = null;
      // (what was asked of the old one is answered as lost: its asker holds or tries again)
      for (const [id, answer] of this.calls)
        answer({ id, ok: false, error: 'Connection is lost', name: 'UnknownError' });
      this.calls.clear();
      if (this.lockedMs !== null) this.post({ type: 'patience', ms: this.lockedMs });
      if (this.spec) this.post({ type: 'attach', spec: this.spec });
      let reopened = true;
      for (const [key, job] of [...this.kept]) {
        const r = await job.catch(() => null);
        if (!r || this.kept.get(key) !== job) continue;
        const again = await this.call({ type: 'open', index: r.index, name: r.name, key });
        if (!('ok' in again) || !again.ok) reopened = false;
      }
      if (!reopened) this.giveUp();
    })().finally(() => {
      this.restarting = null;
    });
    return this.restarting;
  }
  private restarting: Promise<void> | null = null;
  private restarts = 0;
  /** How many times the store's worker was started anew this page (Settings › Audio's details). */
  get restarted(): number {
    return this.restarts;
  }
  /** Whether the browser's storage has stopped answering for good this page (the person was told). */
  lost = false;
  private readonly lostListeners = new Set<() => void>();

  private giveUp(): void {
    if (this.lost) return;
    this.lost = true;
    for (const fn of this.lostListeners) fn();
  }

  /** The browser's storage has stopped answering, and a new worker was no better: the person is told. */
  onLost(fn: () => void): () => void {
    this.lostListeners.add(fn);
    return () => this.lostListeners.delete(fn);
  }

  /** A recording whose pages couldn't be read (its file gone wrong): whoever plays it holds it instead. */
  onFailed(fn: (key: string) => void): () => void {
    this.failedListeners.add(fn);
    return () => this.failedListeners.delete(fn);
  }

  private listening = false;

  private start(): Worker {
    if (this.worker) return this.worker;
    const w = new StoreWorker();
    w.onmessage = (e: MessageEvent<StoreReply>) => {
      const msg = e.data;
      if ('type' in msg) {
        if (msg.type === 'lost') {
          if (this.worker === w) void this.restart();
          return;
        }
        // (a worker whose storage was lost, being started anew: its files aren't at fault)
        if (this.worker !== w || this.restarting) return;
        const key = this.byIndex.get(msg.index);
        if (key) {
          this.release(key);
          for (const fn of this.failedListeners) fn(key);
        }
        return;
      }
      this.calls.get(msg.id)?.(msg);
      this.calls.delete(msg.id);
    };
    // put away with the page (the back/forward cache), its files are let go of for another tab to have
    if (typeof addEventListener === 'function' && !this.listening) {
      this.listening = true;
      addEventListener('pagehide', () => {
        this.post({ type: 'closeAll' });
      });
    }
    this.worker = w;
    return w;
  }

  private post(msg: StoreRequest, transfer: Transferable[] = []): void {
    this.start().postMessage(msg, transfer);
  }

  private call(msg: Request, transfer: Transferable[] = []): Promise<StoreReply> {
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.calls.set(id, resolve);
      this.post({ ...msg, id } as StoreRequest, transfer);
    });
  }

  private async must(msg: Request, transfer: Transferable[] = []): Promise<void> {
    const r = await this.call(msg, transfer);
    if (!('ok' in r) || !r.ok)
      throw new StoreError(
        `The device’s storage: ${'error' in r ? r.error : 'refused'}`,
        ('name' in r && r.name) || 'Error',
      );
  }
}

export const streamStore = new StreamStore();
