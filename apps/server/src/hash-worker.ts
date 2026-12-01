/**
 * A file's sha256, worked out off the server's thread (pack-hashes.ts sends each one): reading it through
 * and hashing it never holds up the requests the server answers meanwhile.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parentPort } from 'node:worker_threads';

parentPort?.on('message', async (m: { id: number; path: string; chunk: number }) => {
  try {
    const hash = createHash('sha256');
    for await (const c of createReadStream(m.path, { highWaterMark: m.chunk })) hash.update(c as Buffer);
    parentPort?.postMessage({ id: m.id, sha: hash.digest('hex') });
  } catch (err) {
    parentPort?.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
});
