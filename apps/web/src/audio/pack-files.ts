/**
 * Pack files the studio fetches: an instrument's manifest (with its Performance data), and sample
 * files, each fetched once and kept in the browser's cache storage (so the next session, or the
 * next restart of the audio thread, loads from disk instead of the network), decoded once each at
 * the context's rate.
 */
import type { InstrumentManifest } from '@holo/engine';

const CACHE = 'holo-samples-v1';

/** Sample files on their way at once, the whole library over (a song opens many instruments at once). */
const IN_FLIGHT = 6;

/** Bounded PCM memory budget for decoded Performance sample files (LRU-evicted past this). */
export const MAX_DECODED_BYTES = 64 * 1024 * 1024;

interface DecodedEntry {
  promise: Promise<[Float32Array, Float32Array]>;
  bytes: number;
}

/** A sample file decoded at a context's rate, by pack and file (Performance instruments share them). */
const decoded = new Map<string, DecodedEntry>();
let decodedBytes = 0;

/** An instrument's map as the studio reads it: what the engine plays, and what the studio shows of it. */
export type InstrumentMap = InstrumentManifest & {
  /** Its name in the Library ("Rock Kit"). */
  title?: string;
  /** A kit's pads, every piece once, in rows of four (the top row first): the key each plays and what sounds there. */
  pads?: { key: number; name: string }[];
};

/** An instrument's manifest (with its Performance data), fetched once. */
const manifests = new Map<string, Promise<InstrumentMap>>();

let cacheOwner: CacheStorage | null = null;
let cachePromise: Promise<Cache | null> | null = null;

function openCache(): Promise<Cache | null> {
  if (!('caches' in globalThis) || !globalThis.caches) return Promise.resolve(null);
  if (cacheOwner !== globalThis.caches || !cachePromise) {
    cacheOwner = globalThis.caches;
    cachePromise = globalThis.caches.open(CACHE).catch(() => {
      if (cacheOwner === globalThis.caches) cachePromise = null;
      return null;
    });
  }
  return cachePromise;
}

function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export function instrumentManifest(pack: string, name: string): Promise<InstrumentMap> {
  const key = `${pack}/${name}`;
  let m = manifests.get(key);
  if (!m) {
    m = fetch(`/api/packs/${encodeURIComponent(pack)}/instruments/${encodeURIComponent(name)}`).then((res) => {
      if (!res.ok) throw new Error(`No instrument ${key} (${res.status})`);
      return res.json() as Promise<InstrumentMap>;
    });
    m.catch(() => manifests.delete(key));
    manifests.set(key, m);
  }
  return m;
}

interface TurnWaiter {
  priority: number;
  start: () => void;
}

let inFlight = 0;
const waiting: TurnWaiter[] = [];

function wakeNextTurn(): void {
  if (inFlight >= IN_FLIGHT || !waiting.length) return;
  let best = 0;
  for (let i = 1; i < waiting.length; i++) {
    if ((waiting[i] as TurnWaiter).priority < (waiting[best] as TurnWaiter).priority) best = i;
  }
  waiting.splice(best, 1)[0]?.start();
}

/**
 * A turn to fetch a file, the lowest priority number first; the turn is given back by calling what
 * resolves. Supports dynamic priority elevation while queued and immediate removal on abort.
 */
function turn(
  getPriority: () => number,
  signal?: AbortSignal,
  onElevate?: (fn: (p: number) => void) => void,
): Promise<() => void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight--;
      wakeNextTurn();
    };
    const waiter: TurnWaiter = {
      priority: getPriority(),
      start: () => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) {
          reject(abortError());
          wakeNextTurn();
          return;
        }
        inFlight++;
        resolve(release);
      },
    };
    const onAbort = () => {
      const idx = waiting.indexOf(waiter);
      if (idx >= 0) waiting.splice(idx, 1);
      reject(abortError());
    };
    if (inFlight < IN_FLIGHT) {
      waiter.start();
    } else {
      waiting.push(waiter);
      onElevate?.((p: number) => {
        if (p < waiter.priority) waiter.priority = p;
      });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

interface InFlightFetch {
  url: string;
  priority: number;
  controller: AbortController;
  waiters: Set<symbol>;
  consumers: number;
  elevate: (p: number) => void;
  promise: Promise<ArrayBuffer>;
}

/** Deduplicated concurrent network fetches by URL. */
const inFlightFetches = new Map<string, InFlightFetch>();

const packFileUrl = (pack: string, file: string) =>
  `/packs/${encodeURIComponent(pack)}/files/${file.split('/').map(encodeURIComponent).join('/')}`;

function startInFlight(url: string, file: string, priority: number, cache: Cache | null): InFlightFetch {
  const controller = new AbortController();
  let queueElevate: ((p: number) => void) | null = null;
  const entry: InFlightFetch = {
    url,
    priority,
    controller,
    waiters: new Set(),
    consumers: 0,
    elevate(p: number) {
      if (p < entry.priority) {
        entry.priority = p;
        queueElevate?.(p);
      }
    },
    promise: null as unknown as Promise<ArrayBuffer>,
  };
  entry.promise = (async () => {
    const release = await turn(
      () => entry.priority,
      controller.signal,
      (fn) => {
        queueElevate = fn;
      },
    );
    queueElevate = null;
    try {
      if (controller.signal.aborted) throw abortError();
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`Missing sample ${file}`);
      if (cache) await cache.put(url, response.clone()).catch(() => undefined);
      return await response.arrayBuffer();
    } finally {
      release();
    }
  })();
  // Prevent unhandled rejections if all attached callers abort before settlement.
  entry.promise.catch(() => undefined);
  entry.promise.finally(() => {
    if (inFlightFetches.get(url) === entry) inFlightFetches.delete(url);
  });
  inFlightFetches.set(url, entry);
  return entry;
}

function attachInFlight(entry: InFlightFetch, priority: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (signal?.aborted) return Promise.reject(abortError());
  entry.elevate(priority);
  const token = Symbol();
  entry.waiters.add(token);
  return new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      entry.waiters.delete(token);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (entry.waiters.size === 0) {
        if (inFlightFetches.get(entry.url) === entry) inFlightFetches.delete(entry.url);
        entry.controller.abort();
      }
      reject(abortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (buf) => {
        if (settled) return;
        settled = true;
        cleanup();
        // First consumer owns the buffer directly; additional concurrent callers get a copy because
        // AudioContext.decodeAudioData() detaches the ArrayBuffer handed to it.
        resolve(entry.consumers++ === 0 ? buf : buf.slice(0));
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
}

/** Raise the priority of an already-queued network fetch for a pack file (lower number = higher priority). */
export function elevatePackFile(pack: string, file: string, priority: number): void {
  inFlightFetches.get(packFileUrl(pack, file))?.elevate(priority);
}

/** Let go of a pack's files kept on this device (it was removed): how many went. */
export async function forgetPackFiles(pack: string): Promise<number> {
  const memPrefix = `${pack}/`;
  for (const key of manifests.keys()) {
    if (key.startsWith(memPrefix)) manifests.delete(key);
  }
  for (const [key, entry] of decoded) {
    if (key.startsWith(memPrefix)) {
      decoded.delete(key);
      decodedBytes -= entry.bytes;
    }
  }
  const cache = await openCache();
  if (!cache) return 0;
  try {
    const prefix = `/packs/${encodeURIComponent(pack)}/`;
    let n = 0;
    for (const req of await cache.keys()) {
      if (new URL(req.url, 'http://localhost').pathname.startsWith(prefix) && (await cache.delete(req))) n++;
    }
    return n;
  } catch {
    return 0;
  }
}

/**
 * A pack's file, from the device's cache when it has it (checked BEFORE acquiring a network turn so
 * locally cached instruments never stall behind uncached background downloads), else fetched once
 * and kept there. Concurrent fetches for the same file share one download and inherit the highest
 * caller priority.
 */
export async function packFileData(
  pack: string,
  file: string,
  priority = 1,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (signal?.aborted) throw abortError();
  const url = packFileUrl(pack, file);
  const existing = inFlightFetches.get(url);
  if (existing) return attachInFlight(existing, priority, signal);

  const cache = await openCache();
  if (signal?.aborted) throw abortError();
  const cached = cache ? await cache.match(url) : undefined;
  if (cached) {
    if (signal?.aborted) throw abortError();
    return await cached.arrayBuffer();
  }

  const raced = inFlightFetches.get(url);
  if (raced) return attachInFlight(raced, priority, signal);

  const entry = startInFlight(url, file, priority, cache);
  return attachInFlight(entry, priority, signal);
}

/**
 * A stretch of a decoded channel: in shared memory where the page has it (the audio thread and the
 * workers then play the one copy, which outlives them), else a copy of its own.
 */
export function channelData(audio: AudioBuffer, channel: number, start: number, end: number): Float32Array {
  const data = audio.getChannelData(channel);
  if (globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined') {
    const out = new Float32Array(new SharedArrayBuffer(Math.max(0, end - start) * 4));
    out.set(data.subarray(start, end));
    return out;
  }
  return data.slice(start, end);
}

function touchDecoded(key: string, entry: DecodedEntry): void {
  decoded.delete(key);
  decoded.set(key, entry);
}

function evictDecoded(keepKey?: string): void {
  if (decodedBytes <= MAX_DECODED_BYTES) return;
  for (const [k, entry] of decoded) {
    if (decodedBytes <= MAX_DECODED_BYTES) break;
    if (k === keepKey || entry.bytes === 0) continue;
    decoded.delete(k);
    decodedBytes -= entry.bytes;
  }
}

/** Evict decoded sample cache entries not in `keepKeys` (returns number of entries evicted). */
export function pruneDecoded(keepKeys: ReadonlySet<string>): number {
  let removed = 0;
  for (const [k, entry] of decoded) {
    if (keepKeys.has(k)) continue;
    decoded.delete(k);
    decodedBytes -= entry.bytes;
    removed++;
  }
  return removed;
}

/** Total PCM bytes currently retained in the decoded sample cache. */
export function decodedCacheBytes(): number {
  return decodedBytes;
}

/** A pack's sample file, decoded (the decoder resamples it to the context's rate), LRU-bounded in RAM. */
export function sampleFile(
  pack: string,
  file: string,
  ctx: BaseAudioContext,
  priority = 1,
  signal?: AbortSignal,
): Promise<[Float32Array, Float32Array]> {
  const key = `${pack}/${file}@${ctx.sampleRate}`;
  const hit = decoded.get(key);
  if (hit) {
    touchDecoded(key, hit);
    return hit.promise;
  }
  const entry: DecodedEntry = {
    promise: null as unknown as Promise<[Float32Array, Float32Array]>,
    bytes: 0,
  };
  entry.promise = (async () => {
    const audio = await ctx.decodeAudioData(await packFileData(pack, file, priority, signal));
    const left = channelData(audio, 0, 0, audio.length);
    const right = audio.numberOfChannels > 1 ? channelData(audio, 1, 0, audio.length) : left;
    const bytes = left.byteLength + (right === left ? 0 : right.byteLength);
    if (decoded.get(key) === entry) {
      entry.bytes = bytes;
      decodedBytes += bytes;
      touchDecoded(key, entry);
      evictDecoded(key);
    }
    return [left, right] as [Float32Array, Float32Array];
  })();
  entry.promise.catch(() => {
    if (decoded.get(key) === entry) {
      decoded.delete(key);
      decodedBytes -= entry.bytes;
    }
  });
  decoded.set(key, entry);
  return entry.promise;
}
