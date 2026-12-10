/**
 * Sample packs: what the server has, and loading an instrument's samples into the audio thread.
 * Each file is fetched once and kept in the browser's cache storage, so the next session (or the
 * next device restart of the audio thread) loads from disk instead of the network.
 */

import {
  fadeTail,
  playingExtras,
  type SamplerSpec,
  type SampleZone,
  type ZoneManifest,
  zoneExtras,
} from '@holo/engine';
import { type Instrument, type PackSound, type ParamDef, type SampleMic, samplerKnobs } from '@holo/session';
import { engine } from './engine.ts';
import { channelData, elevatePackFile, instrumentManifest, isAbortError, packFileData } from './pack-files.ts';

export interface InstrumentSummary {
  name: string;
  title: string;
  category: string;
  zones: number;
  /** Megabytes the samples take on disk. */
  size: number;
  /** A kit (pads of its pieces, or one sound): it has Tune and Decay knobs. */
  kit?: boolean;
  /** The microphones it was recorded with: a level knob for each. */
  mics?: SampleMic[];
}

export interface PackSummary {
  id: string;
  name: string;
  license: string;
  credit: string;
  /** Where its samples came from: `imported` for a pack of your own. */
  source?: { kind: string };
  /** Its folder's size on disk (what removing it frees). */
  bytes?: number;
  instruments: InstrumentSummary[];
  /** Impulse responses for Space Designer. */
  impulses?: { name: string; title: string; seconds: number | null }[];
  /** A palette's ready-made sounds, the packs they play, and what it is in a line. */
  sounds?: PackSound[];
  requires?: string[];
  description?: string;
}

export type LoadState =
  | { state: 'loading'; done: number; total: number }
  | { state: 'ready' }
  | { state: 'error'; message: string };

function computeDecodeConcurrency(): number {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const touch = typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return touch || cores <= 4 ? 4 : 6;
}

/** Global cap on concurrent `decodeAudioData()` calls across all instruments and SampleLibrary instances. */
export const DECODE_CONCURRENCY = computeDecodeConcurrency();

interface DecodeWaiter {
  priority: number;
  start: () => void;
}

let decodingNow = 0;
const decodeWaiting: DecodeWaiter[] = [];

function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function wakeNextDecode(): void {
  if (decodingNow >= DECODE_CONCURRENCY || !decodeWaiting.length) return;
  let best = 0;
  for (let i = 1; i < decodeWaiting.length; i++) {
    if ((decodeWaiting[i] as DecodeWaiter).priority < (decodeWaiting[best] as DecodeWaiter).priority) best = i;
  }
  decodeWaiting.splice(best, 1)[0]?.start();
}

function acquireDecode(
  priority: number,
  signal?: AbortSignal,
  onWaiter?: (waiter: DecodeWaiter) => void,
): Promise<() => void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      decodingNow--;
      wakeNextDecode();
    };
    const waiter: DecodeWaiter = {
      priority,
      start: () => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) {
          reject(abortError());
          wakeNextDecode();
          return;
        }
        decodingNow++;
        resolve(release);
      },
    };
    const onAbort = () => {
      const idx = decodeWaiting.indexOf(waiter);
      if (idx >= 0) decodeWaiting.splice(idx, 1);
      reject(abortError());
    };
    if (decodingNow < DECODE_CONCURRENCY) {
      waiter.start();
    } else {
      decodeWaiting.push(waiter);
      onWaiter?.(waiter);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export interface PriorityRef {
  value: number;
  listeners: Set<(priority: number) => void>;
}

export interface BuildOptions {
  signal?: AbortSignal;
  priorityRef?: PriorityRef;
}

interface LoadingEntry {
  promise: Promise<void>;
  controller: AbortController;
  priorityRef: PriorityRef;
}

export class SampleLibrary {
  packs: PackSummary[] = [];
  readonly states = new Map<string, LoadState>();
  private loading = new Map<string, LoadingEntry>();
  private listeners = new Set<() => void>();

  constructor() {
    engine.onRestart((keys) => {
      for (const key of keys) {
        const prev = this.loading.get(key);
        if (prev) {
          this.loading.delete(key);
          prev.controller.abort();
        }
        const [pack, ...rest] = key.split('/');
        void this.ensure(pack ?? '', rest.join('/'));
      }
    });
    // let go by the engine (no track plays them): loaded again when one does
    engine.onForget((keys) => {
      for (const key of keys) {
        const prev = this.loading.get(key);
        if (prev) {
          this.loading.delete(key);
          prev.controller.abort();
        }
        this.states.delete(key);
      }
      this.emit();
    });
    // when switching songs or removing tracks, abort queued loads for instruments no longer wanted
    engine.onUsedSamplers((wanted) => {
      this.cancelUnwanted(wanted);
    });
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Goes up whenever anything here changes (for the screen to follow). */
  version = 0;

  private emit(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** Once a frame at most: a load's progress comes file by file, and the screen needn't follow each. */
  private emitDue = false;
  private emitSoon(): void {
    if (this.emitDue) return;
    this.emitDue = true;
    const flush = () => {
      this.emitDue = false;
      this.emit();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    else setTimeout(flush, 16);
  }

  async refresh(): Promise<void> {
    try {
      const res = await fetch('/api/packs');
      if (res.ok) this.packs = (await res.json()) as PackSummary[];
    } catch {
      this.packs = [];
    }
    this.emit();
  }

  state(pack: string, name: string): LoadState | undefined {
    return this.states.get(`${pack}/${name}`);
  }

  /**
   * Abort in-flight sample fetches and decodes for instruments not in `wantedKeys` (e.g., on song
   * switch), preventing stale instruments from wasting bandwidth or being transferred into the engine.
   */
  cancelUnwanted(wantedKeys: ReadonlySet<string>): void {
    let changed = false;
    for (const [key, entry] of this.loading) {
      if (wantedKeys.has(key)) continue;
      this.loading.delete(key);
      this.states.delete(key);
      entry.controller.abort();
      changed = true;
    }
    if (changed) this.emit();
  }

  /**
   * Load an instrument into the audio thread unless it's there already (or on its way). Files are
   * fetched and decoded a few at a time the library over, the lowest `priority` first (0: the track
   * about to be played). Re-requesting an in-flight instrument at a higher priority upgrades all its
   * queued fetches and decodes immediately.
   */
  ensure(pack: string, name: string, priority = 1): Promise<void> {
    const key = `${pack}/${name}`;
    if (engine.hasSampler(key)) return Promise.resolve();
    const existing = this.loading.get(key);
    if (existing) {
      if (priority < existing.priorityRef.value) {
        existing.priorityRef.value = priority;
        for (const fn of existing.priorityRef.listeners) fn(priority);
      }
      return existing.promise;
    }
    const controller = new AbortController();
    const priorityRef: PriorityRef = { value: priority, listeners: new Set() };
    const promise = this.load(pack, name, controller, priorityRef).catch((err: unknown) => {
      const current = this.loading.get(key)?.controller === controller;
      if (controller.signal.aborted || isAbortError(err)) {
        if (current) {
          this.loading.delete(key);
          this.states.delete(key);
          this.emit();
        }
        return;
      }
      if (current) {
        this.states.set(key, { state: 'error', message: err instanceof Error ? err.message : String(err) });
        this.loading.delete(key);
        this.emit();
      }
    });
    this.loading.set(key, { promise, controller, priorityRef });
    return promise;
  }

  private async load(pack: string, name: string, controller: AbortController, priorityRef: PriorityRef): Promise<void> {
    const key = `${pack}/${name}`;
    const ctx = engine.ctx;
    if (!ctx) throw new Error('Start the audio first');
    const spec = await this.build(
      pack,
      name,
      ctx,
      (done, total) => {
        if (controller.signal.aborted) return;
        this.states.set(key, { state: 'loading', done, total });
        this.emitSoon();
      },
      priorityRef.value,
      { signal: controller.signal, priorityRef },
    );
    if (controller.signal.aborted || this.loading.get(key)?.controller !== controller) return;
    engine.addSampler(spec);
    this.states.set(key, { state: 'ready' });
    this.loading.delete(key);
    this.emit();
  }

  /**
   * An instrument's samples, decoded at a context's rate and trimmed to their measured start and
   * end (from the device's cache when it has them). Used for the live engine and for bouncing.
   * Deduplicates both file-level decode (releasing each full AudioBuffer as soon as all its slices
   * are cut) and slice-level buffers, under the global decode concurrency cap.
   */
  async build(
    pack: string,
    name: string,
    ctx: BaseAudioContext,
    progress?: (done: number, total: number) => void,
    priority = 1,
    options?: BuildOptions,
  ): Promise<SamplerSpec> {
    const signal = options?.signal;
    const priorityRef = options?.priorityRef;
    const currentPriority = () => priorityRef?.value ?? priority;
    if (signal?.aborted) throw abortError();
    const key = `${pack}/${name}`;
    const manifest = await instrumentManifest(pack, name);
    if (signal?.aborted) throw abortError();
    const total = manifest.zones.length;
    let done = 0;
    progress?.(done, total);
    const zones: SampleZone[] = new Array(total);

    const sliceKeyOf = (z: ZoneManifest) => `${z.file}|${z.start}|${z.end}|${z.fadeOut ?? 0}`;
    // Count unique slice consumers per source file so each decoded AudioBuffer is released immediately
    // once every slice referencing that file has been cut.
    const uniqueSlices = new Set<string>();
    const fileRefs = new Map<string, number>();
    for (const z of manifest.zones) {
      const sk = sliceKeyOf(z);
      if (uniqueSlices.has(sk)) continue;
      uniqueSlices.add(sk);
      fileRefs.set(z.file, (fileRefs.get(z.file) ?? 0) + 1);
    }

    const pendingFiles = new Set<string>();
    const pendingDecodes = new Set<DecodeWaiter>();
    const onElevate = (p: number) => {
      for (const f of pendingFiles) elevatePackFile(pack, f, p);
      for (const w of pendingDecodes) if (p < w.priority) w.priority = p;
    };
    priorityRef?.listeners.add(onElevate);

    const decodedFiles = new Map<string, { left: number; promise: Promise<AudioBuffer> }>();
    const decodeFile = (file: string): Promise<AudioBuffer> => {
      let entry = decodedFiles.get(file);
      if (!entry) {
        const promise = (async () => {
          pendingFiles.add(file);
          let raw: ArrayBuffer;
          try {
            raw = await packFileData(pack, file, currentPriority(), signal);
          } finally {
            pendingFiles.delete(file);
          }
          if (signal?.aborted) throw abortError();
          let waiterRef: DecodeWaiter | null = null;
          let release: () => void;
          try {
            release = await acquireDecode(currentPriority(), signal, (w) => {
              waiterRef = w;
              pendingDecodes.add(w);
            });
          } finally {
            if (waiterRef) pendingDecodes.delete(waiterRef);
          }
          try {
            if (signal?.aborted) throw abortError();
            return await ctx.decodeAudioData(raw);
          } finally {
            release();
          }
        })();
        // Prevent unhandled rejections if another slice fails or aborts before awaiting this file.
        promise.catch(() => undefined);
        entry = { left: fileRefs.get(file) ?? 1, promise };
        decodedFiles.set(file, entry);
      }
      return entry.promise;
    };
    const releaseFile = (file: string) => {
      const entry = decodedFiles.get(file);
      if (!entry) return;
      entry.left--;
      if (entry.left <= 0) decodedFiles.delete(file);
    };

    // zones that play the same stretch of the same file (a drum on two pads) share one copy
    const shared = new Map<string, Promise<{ left: Float32Array; right: Float32Array | null; k: number }>>();
    const load = (z: ZoneManifest) => {
      const sk = sliceKeyOf(z);
      let p = shared.get(sk);
      if (!p) {
        p = (async () => {
          try {
            const audio = await decodeFile(z.file);
            if (signal?.aborted) throw abortError();
            // the decoder resampled to the context's rate: move the manifest's frames with it
            const k = audio.sampleRate / z.rate;
            const start = Math.max(0, Math.round(z.start * k));
            const end = Math.min(audio.length, z.end > 0 ? Math.round(z.end * k) : audio.length);
            // (in shared memory where the page has it: the audio thread and the workers play the one copy)
            const left = channelData(audio, 0, start, end);
            const right = audio.numberOfChannels > 1 ? channelData(audio, 1, start, end) : null;
            if (z.fadeOut) {
              fadeTail(left, Math.round(z.fadeOut * k));
              if (right) fadeTail(right, Math.round(z.fadeOut * k));
            }
            return { left, right, k };
          } finally {
            releaseFile(z.file);
          }
        })();
        p.catch(() => undefined);
        shared.set(sk, p);
      }
      return p;
    };

    try {
      let next = 0;
      const worker = async () => {
        while (next < total) {
          if (signal?.aborted) throw abortError();
          const index = next++;
          const z = manifest.zones[index] as ZoneManifest;
          const { left, right, k } = await load(z);
          if (signal?.aborted) throw abortError();
          const start = Math.max(0, Math.round(z.start * k));
          zones[index] = {
            left,
            right,
            root: z.root,
            lo: z.lo,
            hi: z.hi,
            lovel: z.lovel,
            hivel: z.hivel,
            gain: 10 ** (z.gain / 20),
            loopStart: z.loopEnd > z.loopStart ? Math.max(0, Math.round(z.loopStart * k) - start) : 0,
            loopEnd: z.loopEnd > z.loopStart ? Math.max(0, Math.round(z.loopEnd * k) - start) : 0,
            rr: z.rr,
            ...zoneExtras(z),
          };
          done++;
          progress?.(done, total);
        }
      };
      await Promise.all(Array.from({ length: Math.min(DECODE_CONCURRENCY, total) }, worker));
      if (signal?.aborted) throw abortError();
      return {
        key,
        zones,
        release: manifest.release,
        oneShot: manifest.oneShot,
        pitched: manifest.pitched !== false,
        velocityRange: manifest.velocityRange,
        attack: manifest.attack,
        ...playingExtras(manifest),
      };
    } finally {
      decodedFiles.clear();
      priorityRef?.listeners.delete(onElevate);
    }
  }
}

export const library = new SampleLibrary();

/**
 * A sampler instrument's knobs (a level for each microphone it was recorded with, a kit's tune and
 * decay), from what the library knows of it: none for one without them, or not installed.
 */
export function samplerKnobDefs(i: Instrument, packs: PackSummary[] = library.packs): ParamDef[] | null {
  if (i.type !== 'sampler') return null;
  const summary = packs.find((p) => p.id === i.pack)?.instruments.find((x) => x.name === i.name);
  if (!summary || (!summary.kit && !summary.mics?.length)) return null;
  return samplerKnobs(summary.mics);
}
