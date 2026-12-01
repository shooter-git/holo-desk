/// <reference lib="webworker" />
/**
 * Bouncing off the page's thread, with the same renderer (and the same sample decoding) as a
 * headless render: the studio's bounce and the server's render of a song are the same numbers.
 */

import { encodeWav, type RenderSource, renderSession } from '@holo/engine';
import type { Project } from '@holo/session';
import { fetchPackFile } from './pack-fetch.ts';
import { askOf, impulseUrl, type PackInstall } from './pack-urls.ts';

interface Job {
  project: Project;
  sampleRate: number;
  from: number;
  to: number;
  tail: number;
  format: 'pcm24' | 'float32';
  /** How each pack's files are asked for, as the page's library lists it, and its spaces' sha256. */
  installs?: Record<string, PackInstall>;
  impulses?: Record<string, Record<string, string>>;
}

const AUDIO = 'holo-audio-v1';

async function cached(cacheName: string, url: string): Promise<Uint8Array> {
  const cache = await caches.open(cacheName).catch(() => null);
  let res = cache ? await cache.match(url) : undefined;
  if (!res) {
    res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    if (cache) await cache.put(url, res.clone()).catch(() => undefined);
  }
  return new Uint8Array(await res.arrayBuffer());
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  // (a pack's files asked for as its instruments' maps say, else as the page's library listed it)
  const installs = new Map(Object.entries(job.installs ?? {}));
  const hashes = new Map<string, Record<string, string>>();
  const source: RenderSource = {
    async instrument(pack, name) {
      const res = await fetch(`/api/packs/${encodeURIComponent(pack)}/instruments/${encodeURIComponent(name)}`);
      if (!res.ok) throw new Error(`No instrument ${pack}/${name}`);
      const map = (await res.json()) as Awaited<ReturnType<RenderSource['instrument']>> &
        PackInstall & { hashes?: Record<string, string> };
      if (map.v) installs.set(pack, { v: map.v });
      if (map.hashes) hashes.set(pack, { ...hashes.get(pack), ...map.hashes });
      return map;
    },
    sample: async (pack, file) =>
      new Uint8Array(await fetchPackFile(askOf(pack, file, installs.get(pack), hashes.get(pack)))),
    audio: (file) => cached(AUDIO, `/api/projects/${job.project.id}/files/${file}`),
    impulse: async (pack, name) => {
      const h = job.impulses?.[pack]?.[name];
      const v = installs.get(pack)?.v;
      const url = impulseUrl(pack, name, h ? { h } : v ? { v } : {});
      const res = await fetch(url, url.includes('?') ? {} : { cache: 'no-cache' });
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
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
    const wav = encodeWav(out.channels, out.sampleRate, job.format);
    postMessage({ type: 'done', wav, seconds: (out.channels[0]?.length ?? 0) / out.sampleRate, errors: out.errors }, [
      wav.buffer,
    ]);
  } catch (err) {
    postMessage({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
  }
};
