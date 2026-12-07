/**
 * One pinned file downloaded (speech/install.ts): streamed to disk beside where it goes (`<name>.part`),
 * its size and SHA-256 checked, and only then moved into place, so a file under its own name is always
 * whole. A download that stops part way (the network, a cancel, the computer sleeping) carries on from
 * where it stopped the next time (an HTTP range); a server that won't send a range is read from the start.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PinnedFile } from './types.ts';

export interface DownloadOptions {
  signal?: AbortSignal;
  /** Bytes come in (how many, each time). */
  onBytes?: (n: number) => void;
  fetch?: typeof fetch;
}

/** A download refused or broken, said so it can be put right. */
export class DownloadError extends Error {}

/** A file's SHA-256, read as a stream (the model's largest file is 650 MB). */
async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The host of an address, for what's said (never the whole address: it can be long). */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return 'the server';
  }
};

/**
 * `file` downloaded to `to` (a whole file there already is kept as it is). Throws a DownloadError for a
 * refusal or a file that isn't the one pinned (its part is then dropped, so the next try starts afresh).
 */
export async function download(file: PinnedFile, to: string, o: DownloadOptions = {}): Promise<void> {
  if (existsSync(to) && statSync(to).size === file.size) return;
  const part = `${to}.part`;
  let have = existsSync(part) ? statSync(part).size : 0;
  if (have > file.size) {
    rmSync(part, { force: true });
    have = 0;
  }
  const ask = o.fetch ?? fetch;
  let res: Response;
  try {
    res = await ask(file.url, {
      ...(have ? { headers: { range: `bytes=${have}-` } } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
    });
  } catch (err) {
    if (o.signal?.aborted) throw err;
    throw new DownloadError(`${hostOf(file.url)} couldn't be reached (${err instanceof Error ? err.message : err})`);
  }
  // (a part that's whole already: the range asked for is past its end)
  if (res.status === 416 && have === file.size) {
    await res.body?.cancel();
  } else {
    if (res.status !== 200 && res.status !== 206) {
      await res.body?.cancel();
      throw new DownloadError(`${hostOf(file.url)} answered ${res.status} for ${file.url.split('/').pop()}`);
    }
    // a range sent carries on the part; anything else is the whole file again
    const resumed = res.status === 206 && have > 0;
    if (!resumed) have = 0;
    if (!res.body) throw new DownloadError(`${hostOf(file.url)} sent nothing`);
    try {
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
        async function* (source) {
          for await (const chunk of source) {
            o.onBytes?.((chunk as Buffer).length);
            yield chunk;
          }
        },
        createWriteStream(part, { flags: resumed ? 'a' : 'w' }),
        ...(o.signal ? [{ signal: o.signal }] : []),
      );
    } catch (err) {
      if (o.signal?.aborted) throw err;
      // (what came is kept: the next try carries on from it)
      throw new DownloadError(
        `The download from ${hostOf(file.url)} was cut off (${err instanceof Error ? err.message : err}): it carries on from there next time`,
      );
    }
  }
  const size = statSync(part).size;
  if (size !== file.size) {
    // (more than it should be is wrong; less is a download cut short, carried on next time)
    if (size > file.size) rmSync(part, { force: true });
    throw new DownloadError(
      `${file.url.split('/').pop()} came to ${size} bytes where ${file.size} were expected: try again`,
    );
  }
  const sum = await sha256Of(part);
  if (sum !== file.sha256) {
    rmSync(part, { force: true });
    throw new DownloadError(
      `${file.url.split('/').pop()} isn't the file HO[LO] expects (its SHA-256 differs): nothing of it was kept`,
    );
  }
  renameSync(part, to);
}
