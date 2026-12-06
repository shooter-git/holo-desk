/**
 * Whoever reads the store, as a Node thread (worker_threads): what the studio's store worker does
 * with the device's storage, for the tests. It holds each file's frames and fills the slots the
 * engines ask for, each page after a while (`delay`: up to so many ms, at random), and not at all
 * while `pause` holds 1 (a store that hangs a moment).
 */
import { workerData } from 'node:worker_threads';
import type { StreamSpec } from '../src/protocol.ts';
import { StreamServer, streamPageFrames } from '../src/stream.ts';

const { spec, files, delay, pause } = workerData as {
  spec: StreamSpec;
  files: Record<number, Float32Array[]>;
  delay: number;
  pause: SharedArrayBuffer;
};
const held = new Int32Array(pause);
const nap = new Int32Array(new SharedArrayBuffer(4));
let seed = 12345;
const random = () => {
  seed = (seed * 1103515245 + 12345) >>> 0;
  return seed / 4294967296;
};
const server = new StreamServer(spec, (file, page, into) => {
  const channels = files[file];
  if (!channels) return 'failed';
  if (delay > 0) Atomics.wait(nap, 0, 0, random() * delay);
  const pf = streamPageFrames(channels.length);
  into.fill(0);
  channels.forEach((c, i) => {
    into.set(c.subarray(page * pf, Math.min(c.length, (page + 1) * pf)), i * pf);
  });
  return 'ok';
});
for (;;) {
  const bell = server.bell;
  if (Atomics.load(held, 0) === 1) {
    Atomics.wait(nap, 0, 0, 5);
    continue;
  }
  if (server.serve() === 0) server.waitBell(bell, 50);
}
