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
  type PreparedImpulse,
  prepareImpulse,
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
}

/** What comes back: the response; a hall made now, packed too, for the page to keep; or what went wrong. */
export interface ImpulseMade {
  key: string;
  data?: PreparedImpulse;
  packed?: ArrayBuffer;
  error?: string;
  stale?: boolean;
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const { key, source, rate, engine, ask } = e.data;
  try {
    // a generated hall as it was made the last time, when this device kept it
    const kept = source.kind === 'space' ? await keptImpulse(engine, key) : null;
    if (kept) {
      postMessage({ key, data: kept }, impulseBuffers(kept));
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
    const data = prepareImpulse(ir);
    // (packed before it's handed over: its arrays go with the message)
    const packed = source.kind === 'space' && engine ? packImpulse(data) : null;
    const made: ImpulseMade = packed ? { key, data, packed } : { key, data };
    postMessage(made, packed ? [...impulseBuffers(data), packed] : impulseBuffers(data));
  } catch (err) {
    postMessage({
      key,
      error: err instanceof Error ? err.message : String(err),
      ...((err as { stale?: boolean }).stale ? { stale: true } : {}),
    });
  }
};
