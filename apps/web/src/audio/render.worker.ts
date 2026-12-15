/// <reference lib="webworker" />
/**
 * Bouncing off the page's thread, with the same renderer (and the same sample decoding) as a
 * headless render: the studio's bounce and the server's render of a song are the same numbers. A
 * FLAC is encoded here as the host encodes one (@holo/music/flac-encode), a block at a time from the
 * render, so the page never holds a WAV of it as well.
 */

import { encodeWav, type RenderSource, renderSession } from '@holo/engine';
import { encodeFlacParts, type FlacTags } from '@holo/music/flac-encode';
import type { Project } from '@holo/session';
import { fetchPackFile, fetchSpace } from './pack-fetch.ts';
import { askOf, impulseUrl } from './pack-urls.ts';

interface Job {
  project: Project;
  sampleRate: number;
  from: number;
  to: number;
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

const AUDIO = 'holo-audio-v1';

async function cached(cacheName: string, url: string): Promise<Uint8Array> {
  const cache = await caches.open(cacheName).catch(() => null);
  let res = cache ? await cache.match(url).catch(() => undefined) : undefined;
  if (!res) {
    res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    // (a song's file read for a bounce isn't kept: the device keeps what the song plays, one of each,
    // and a bounce would otherwise keep a second of every recording: kept-audio.ts)
    if (cache && cacheName !== AUDIO) await cache.put(url, res.clone()).catch(() => undefined);
  }
  return new Uint8Array(await res.arrayBuffer());
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  // (a pack's files asked for by their sha256, as its instruments' maps say them)
  const hashes = new Map<string, Record<string, string>>();
  const source: RenderSource = {
    async instrument(pack, name) {
      const res = await fetch(`/api/packs/${encodeURIComponent(pack)}/instruments/${encodeURIComponent(name)}`);
      if (!res.ok) throw new Error(`No instrument ${pack}/${name}`);
      const map = (await res.json()) as Awaited<ReturnType<RenderSource['instrument']>> & {
        hashes?: Record<string, string>;
      };
      if (map.hashes) hashes.set(pack, { ...hashes.get(pack), ...map.hashes });
      return map;
    },
    // (kept where the page keeps them, but never in a cache the page has let go of: a pack removed meanwhile)
    sample: async (pack, file) =>
      new Uint8Array(
        await fetchPackFile(askOf(pack, file, hashes.get(pack), job.gens?.[pack]), {
          create: false,
          others: job.others?.[pack] ?? [],
        }),
      ),
    audio: (file) => cached(AUDIO, `/api/projects/${job.project.id}/files/${file}`),
    impulse: async (pack, name) => {
      const h = job.impulses?.[pack]?.[name];
      return new Uint8Array(await fetchSpace(impulseUrl(pack, name, h), pack, h));
    },
  };
  try {
    const out = await renderSession(job.project, source, {
      sampleRate: job.sampleRate,
      from: job.from,
      to: job.to,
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
