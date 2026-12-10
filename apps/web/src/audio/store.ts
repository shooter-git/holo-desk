/**
 * Recordings kept in the device's storage, to be played from it (the page's side of
 * store.worker.ts): whether this browser can, each recording's file found or written (from the
 * frames the decoder gives, a stretch at a time, never a second copy of them held), and the engines'
 * slots handed to the store to fill. Each file gets a number for as long as the page is open (never
 * another's: the engines know pages by it).
 */
import type { StreamSpec } from '@holo/engine';
import type { StoreReply, StoreRequest } from './store.worker.ts';
import StoreWorker from './store.worker.ts?worker';
import { layPages, PAGE_BYTES, pagesOf, SAMPLE_FLOAT32, streamFileName } from './stream-file.ts';

/** Pages written at a time: 4 MB. */
const CHUNK_PAGES = 64;

export interface StoredRecording {
  /** The store's number for its file (what the engines ask for pages by). */
  index: number;
  frames: number;
  channels: number;
}

type Request = StoreRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

class StreamStore {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly calls = new Map<number, (r: StoreReply) => void>();
  private probing: Promise<boolean> | null = null;
  private probed: boolean | null = null;
  /** Recordings found or written, by key (one on its way: the promise everyone asking waits on). */
  private readonly kept = new Map<string, { job: Promise<StoredRecording>; cancelled: boolean }>();
  private readonly byIndex = new Map<number, string>();
  private nextIndex = 1;
  private readonly failedListeners = new Set<(key: string) => void>();
  /**
   * Serializes the full open-miss -> decode -> OPFS write -> finish pipeline so at most one decoded
   * AudioBuffer (~95 MB for a 4.5-min stem) is resident in RAM while mobile flash writes complete.
   */
  private writeQueue: Promise<void> = Promise.resolve();

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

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
          (r) => 'ok' in r && r.ok,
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
    let entry = this.kept.get(key);
    if (!entry) {
      const token = { cancelled: false };
      const job = this.keep(key, frames, rate, token);
      entry = { job, cancelled: false };
      // keep token reference shared so release() cancels the in-flight job cleanly
      const keptEntry = Object.defineProperty(entry, 'cancelled', {
        get: () => token.cancelled,
        set: (v: boolean) => {
          token.cancelled = v;
        },
        enumerable: true,
      });
      this.kept.set(key, keptEntry);
      job.catch(() => {
        if (this.kept.get(key) === keptEntry) this.kept.delete(key);
      });
    }
    return entry.job;
  }

  private async keep(
    key: string,
    frames: () => Promise<readonly Float32Array[]>,
    rate: number,
    token: { cancelled: boolean },
  ): Promise<StoredRecording> {
    const index = this.nextIndex++;
    const name = await streamFileName(key);
    if (token.cancelled) throw new Error('released');
    const found = await this.call({ type: 'open', index, name, key });
    if ('ok' in found && found.ok && found.frames !== undefined && found.channels !== undefined) {
      if (token.cancelled) {
        this.post({ type: 'close', index });
        throw new Error('released');
      }
      this.byIndex.set(index, key);
      return { index, frames: found.frames, channels: found.channels };
    }
    return this.enqueueWrite(async () => {
      if (token.cancelled) throw new Error('released');
      const channels = await frames();
      if (token.cancelled) throw new Error('released');
      const count = Math.min(2, channels.length);
      const length = channels[0]?.length ?? 0;
      const header = { key, frames: length, channels: count, rate, sampleType: SAMPLE_FLOAT32, complete: false };
      try {
        await this.must({ type: 'begin', index, name, header });
        const pages = pagesOf(length, count);
        const lay = channels.slice(0, count);
        for (let first = 0; first < pages; first += CHUNK_PAGES) {
          if (token.cancelled) throw new Error('released');
          const chunk = new Float32Array((Math.min(CHUNK_PAGES, pages - first) * PAGE_BYTES) / 4);
          layPages(lay, first, chunk);
          await this.must({ type: 'pages', index, first, data: chunk.buffer }, [chunk.buffer]);
        }
        await this.must({ type: 'finish', index });
      } catch (err) {
        this.post({ type: 'close', index });
        throw err;
      }
      if (token.cancelled) {
        this.post({ type: 'close', index });
        throw new Error('released');
      }
      this.byIndex.set(index, key);
      return { index, frames: length, channels: count };
    });
  }

  /** A recording no longer played: its file let go of (kept in the store for the next time). */
  release(key: string): void {
    const entry = this.kept.get(key);
    if (!entry) return;
    entry.cancelled = true;
    this.kept.delete(key);
    void entry.job.then(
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
    return this.kept.get(key)?.job;
  }

  /** The engines' slots for the store to fill (null: none, the audio stopped or held). */
  attach(spec: StreamSpec | null): void {
    if (!spec && !this.worker) return;
    this.post({ type: 'attach', spec });
  }

  /**
   * How long a file another tab (or a page reloaded a moment ago) has open is tried again for before
   * the recording is held instead, ms.
   */
  patience(ms: number): void {
    this.post({ type: 'patience', ms });
  }

  /** A recording whose pages couldn't be read (its file gone wrong): whoever plays it holds it instead. */
  onFailed(fn: (key: string) => void): () => void {
    this.failedListeners.add(fn);
    return () => this.failedListeners.delete(fn);
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const w = new StoreWorker();
    w.onmessage = (e: MessageEvent<StoreReply>) => {
      const msg = e.data;
      if ('type' in msg) {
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
    if (typeof addEventListener === 'function')
      addEventListener('pagehide', () => {
        this.post({ type: 'closeAll' });
      });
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
    if (!('ok' in r) || !r.ok) throw new Error(`The device’s storage: ${'error' in r ? r.error : 'refused'}`);
  }
}

export const streamStore = new StreamStore();
