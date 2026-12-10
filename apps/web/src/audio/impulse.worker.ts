/// <reference lib="webworker" />
/**
 * Spaces for Space Designer, made away from the page: a generated hall (a few seconds of work for a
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
import { keepImpulse, keepPackImpulse, keptImpulse, packImpulse, resolvePackImpulse } from './impulse-cache.ts';

interface Job {
  key: string;
  source: ImpulseSource;
  rate: number;
  /** The studio's engine: a hall is kept on the device under it (none: nothing kept). */
  engine: string;
  /** When true (and SharedArrayBuffer is available), return SAB-backed arrays directly (zero-copy). */
  shared?: boolean;
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const { key, source, rate, engine, shared } = e.data;
  const useShared = Boolean(shared) && typeof SharedArrayBuffer !== 'undefined';
  try {
    if (source.kind === 'space') {
      // a generated hall as it was made the last time, when this device kept it
      const kept = await keptImpulse(engine, key, useShared);
      if (kept) {
        if (useShared) postMessage({ key, data: kept });
        else postMessage({ key, data: kept }, impulseBuffers(kept));
        return;
      }
      const raw = prepareImpulse(generateSpace(source.name, source.seed, source.decay, rate));
      const data = useShared ? sharedImpulse(raw) : raw;
      if (useShared) {
        // SABs are not detached by postMessage: deliver immediately so reverb activates before caching.
        postMessage({ key, data });
        if (engine) void keepImpulse(engine, key, packImpulse(data));
      } else {
        // (packed before it's handed over: its arrays go with the message)
        const packed = engine ? packImpulse(data) : null;
        postMessage({ key, data }, impulseBuffers(data));
        if (packed) void keepImpulse(engine, key, packed);
      }
      return;
    }

    const result = await resolvePackImpulse(engine, source.pack, source.name, rate, useShared, (wavBytes) => {
      const raw = prepareImpulse(impulseFromAudio(decodeWav(new Uint8Array(wavBytes)), rate));
      return useShared ? sharedImpulse(raw) : raw;
    });
    if (useShared) {
      postMessage({ key, data: result.data });
      if (!result.fromCache && engine && result.etag) {
        void keepPackImpulse(engine, source.pack, source.name, rate, result.etag, packImpulse(result.data));
      }
    } else {
      const packed = !result.fromCache && engine && result.etag ? packImpulse(result.data) : null;
      postMessage({ key, data: result.data }, impulseBuffers(result.data));
      if (packed && result.etag) void keepPackImpulse(engine, source.pack, source.name, rate, result.etag, packed);
    }
  } catch (err) {
    postMessage({ key, error: err instanceof Error ? err.message : String(err) });
  }
};
