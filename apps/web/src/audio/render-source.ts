/**
 * Where a render made for the studio finds what it plays: each pack's instruments and samples as the
 * page keeps them (by their sha256, in the install the library lists), the song's audio files and the
 * packs' spaces. The bounce's worker (render.worker.ts) uses it, and so does a render HO[LO] Engine
 * makes through installed plugins (engine-render.ts), which asks the page for each.
 */
import type { RenderSource } from '@holo/engine';
import { fetchPackFile, fetchSpace } from './pack-fetch.ts';
import { askOf, impulseUrl } from './pack-urls.ts';

/** What a render needs of the library (pack-files.ts packImpulses). */
export interface RenderLibrary {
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

/** A render's source for a song (by id), as the page's library has its packs. */
export function renderSource(project: string, lib: RenderLibrary): RenderSource {
  // (a pack's files asked for by their sha256, as its instruments' maps say them)
  const hashes = new Map<string, Record<string, string>>();
  return {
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
        await fetchPackFile(askOf(pack, file, hashes.get(pack), lib.gens?.[pack]), {
          create: false,
          others: lib.others?.[pack] ?? [],
        }),
      ),
    audio: (file) => cached(AUDIO, `/api/projects/${project}/files/${file}`),
    impulse: async (pack, name) => {
      const h = lib.impulses?.[pack]?.[name];
      return new Uint8Array(await fetchSpace(impulseUrl(pack, name, h), pack, h));
    },
  };
}
