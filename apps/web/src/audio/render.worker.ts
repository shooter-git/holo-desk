/// <reference lib="webworker" />
/**
 * Bouncing off the page's thread, with the same renderer (and the same sample decoding) as a
 * headless render: the studio's bounce and the server's render of a song are the same numbers. A
 * FLAC is encoded here as the host encodes one (@holo/music/flac-encode), a block at a time from the
 * render, so the page never holds a WAV of it as well.
 */

import { encodeWav, renderSession } from '@holo/engine';
import { encodeFlacParts, type FlacTags } from '@holo/music/flac-encode';
import type { Project } from '@holo/session';
import { renderSource } from './render-source.ts';

interface Job {
  project: Project;
  sampleRate: number;
  from: number;
  to: number;
  whole: boolean;
  tail: number;
  format: 'pcm24' | 'float32' | 'flac';
  /** A FLAC's tags, as the host works them out. */
  tags?: FlacTags;
  /** Each pack's spaces' sha256 (their addresses), as the page's library lists them. */
  impulses?: Record<string, Record<string, string>>;
  /** Which install of each pack the page's library lists (where its files are kept). */
  gens?: Record<string, string>;
  /** The caches of each pack's other installs on this device (what's in them is moved over). */
  others?: Record<string, string[]>;
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  const source = renderSource(job.project.id, job);
  try {
    const out = await renderSession(job.project, source, {
      sampleRate: job.sampleRate,
      from: job.from,
      to: job.to,
      whole: job.whole,
      tail: job.tail,
      onProgress: (text) => postMessage({ type: 'progress', text }),
    });
    const seconds = (out.channels[0]?.length ?? 0) / out.sampleRate;
    const parts =
      job.format === 'flac'
        ? encodeFlacParts(out.channels, out.sampleRate, job.tags ? { tags: job.tags } : {})
        : [encodeWav(out.channels, out.sampleRate, job.format)];
    postMessage(
      { type: 'done', parts, seconds, errors: out.errors },
      parts.map((p) => p.buffer as ArrayBuffer),
    );
  } catch (err) {
    postMessage({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
  }
};
