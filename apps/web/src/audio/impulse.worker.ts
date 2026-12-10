/// <reference lib="webworker" />
/**
 * Spaces for Convolution Reverb, made away from the page: a generated hall (a few seconds of work for a
 * long one) or a pack's response file, prepared for the audio thread and handed back without copying.
 */
import {
  decodeWav,
  generateSpace,
  type ImpulseSource,
  impulseBuffers,
  impulseFromAudio,
  prepareImpulse,
  sharedImpulse,
} from '@holo/engine';
import { keptImpulse, packImpulse } from './impulse-cache.ts';
import { fetchSpace, StalePack } from './pack-fetch.ts';
import { impulseUrl } from './pack-urls.ts';

interface Job {
  key: string;
  source: ImpulseSource;
  rate: number;
  /** The studio's engine: a generated hall is kept on the device under it (none: nothing kept). */
  engine: string;
  /** A pack's response: by its sha256 (as the library lists it). */
  ask?: { h?: string };
  /** True when the page renders ahead in shared memory: allocate partitions directly in SharedArrayBuffer. */
  shared?: boolean;
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const { key, source, rate, engine, ask, shared = false } = e.data;
  try {
    const cacheKey = source.kind === 'space' ? key : source.kind === 'file' && ask?.h ? `${key}#${ask.h}` : '';
    // a generated hall or hashed pack IR as it was prepared the last time, when this device kept it
    const kept = cacheKey && engine ? await keptImpulse(engine, cacheKey, shared) : null;
    if (kept) {
      postMessage({ key, data: kept }, shared ? [] : impulseBuffers(kept));
      return;
    }
    const ir =
      source.kind === 'space'
        ? generateSpace(source.name, source.seed, source.decay, rate)
        : await fetchSpace(impulseUrl(source.pack, source.name, ask?.h), source.pack, ask?.h)
            .catch((err: unknown) => {
              // (it isn't that file now: the page asks for the packs' list again)
              if (err instanceof StalePack)
                throw Object.assign(new Error(`${source.pack}'s ${source.name} is another file now`), { stale: true });
              throw err;
            })
            .then((b) => impulseFromAudio(decodeWav(new Uint8Array(b)), rate));
    const prepared = prepareImpulse(ir);
    // Pack before transferring and return `packed` to the page so CacheStorage persistence isn't
    // killed when the page terminates this worker after receiving `data`.
    const packed = cacheKey && engine ? packImpulse(prepared) : null;
    const data = shared ? sharedImpulse(prepared) : prepared;
    const transfer: Transferable[] = shared ? [] : impulseBuffers(data);
    if (packed) transfer.push(packed);
    postMessage({ key, data, cacheKey: packed ? cacheKey : undefined, packed: packed ?? undefined }, transfer);
  } catch (err) {
    postMessage({
      key,
      error: err instanceof Error ? err.message : String(err),
      ...((err as { stale?: boolean }).stale ? { stale: true } : {}),
    });
  }
};
