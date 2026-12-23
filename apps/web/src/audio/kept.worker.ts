/// <reference lib="webworker" />
/**
 * Reads what this device keeps of packs' files off the page's thread (kept-reader.ts): a big song's
 * samples are hundreds of megabytes, and read on the page they held it up. Each file is asked for by its
 * cache's name every time: one let go of is gone here too, and none is made by asking.
 */
import type { KeptAsk, KeptReply } from './kept-reader.ts';

self.onmessage = async (e: MessageEvent<KeptAsk>) => {
  const { id, cache, key } = e.data;
  const post = (reply: KeptReply, transfer: ArrayBuffer[] = []) =>
    (self as unknown as Worker).postMessage(reply, transfer);
  try {
    const hit = await caches.match(key, { cacheName: cache });
    const bytes = hit ? await hit.arrayBuffer() : null;
    post({ id, bytes }, bytes ? [bytes] : []);
  } catch {
    post({ id, bytes: null });
  }
};
