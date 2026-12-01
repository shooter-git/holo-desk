/**
 * A pack's file, as the page and the bounce's worker fetch it (pack-urls.ts says where): from what this
 * device kept of it, else (once) from what it kept before files were kept by what they are, else from
 * the server. What's kept is only ever what it says it is: a file's bytes are kept at its sha256's
 * address only once they're checked to be that sha256's. An address that isn't the file's any more is
 * refused by the server (StalePack): the pack's map is asked for again.
 */
import { cacheOf, type FileAsk, fileUrl, LEGACY_CACHE, PACK_META, plainFileUrl } from './pack-urls.ts';

/** A pack's file here isn't the one a map said (its map is asked for again). */
export class StalePack extends Error {
  readonly pack: string;
  constructor(pack: string) {
    super(`${pack} has other files now`);
    this.pack = pack;
  }
}

/** Bytes' sha256, as hex. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let out = '';
  for (const b of d) out += b.toString(16).padStart(2, '0');
  return out;
}

/** When something was last taken from the old cache (a clock for letting it go, pack-files.ts). */
export const LEGACY_CLOCK = { cache: PACK_META, key: '/legacy/last-taken' };

let legacy: Promise<Cache | null> | null = null;
let clocked = false;
/** The old cache, if this device has it (never made by asking). */
function legacyCache(): Promise<Cache | null> {
  legacy ??= caches.has(LEGACY_CACHE).then(
    (has) => (has ? caches.open(LEGACY_CACHE) : null),
    () => null,
  );
  return legacy;
}
/** Something came from the old cache: its clock starts again (once a visit is enough). */
async function tookFromLegacy(): Promise<void> {
  if (clocked) return;
  clocked = true;
  try {
    await (await caches.open(LEGACY_CLOCK.cache)).put(LEGACY_CLOCK.key, new Response(String(Date.now())));
  } catch {
    // (its clock not moved: the old cache may go a little sooner)
  }
}

/** Files on their way, by address: two asking for one at once (two instruments of a pack) share it. */
const coming = new Map<string, Promise<ArrayBuffer>>();

/**
 * A pack's file's bytes (a copy of their own for each who asks: decoding takes them). `still`: whether
 * what's fetched may still be kept (the page lets go of a pack removed while its files are on their way:
 * its cache isn't made again for them).
 */
export async function fetchPackFile(a: FileAsk, still: () => boolean = () => true): Promise<ArrayBuffer> {
  const url = fileUrl(a);
  let on = coming.get(url);
  if (!on) {
    on = fetchOnce(a, still).finally(() => coming.delete(url));
    coming.set(url, on);
  }
  return (await on).slice(0);
}

async function fetchOnce(a: FileAsk, still: () => boolean): Promise<ArrayBuffer> {
  const url = fileUrl(a);
  const name = cacheOf(a);
  const cache = name && 'caches' in globalThis ? await caches.open(name).catch(() => null) : null;
  if (cache && a.h) {
    // (kept only once checked: what's here is that sha256's)
    const hit = await cache.match(url).catch(() => undefined);
    if (hit) return hit.arrayBuffer();
    // from before files were kept by what they are: taken over once, if its bytes are the file's, and
    // let go of there
    const old = await legacyCache();
    const plain = plainFileUrl(a.pack, a.file);
    const kept = old ? await old.match(plain).catch(() => undefined) : undefined;
    if (kept && old) {
      const bytes = await kept.arrayBuffer();
      if ((await sha256Hex(bytes)) === a.h) {
        void tookFromLegacy();
        // (moved over while it's played: kept here first, then let go of there, so whoever asks
        // meanwhile finds it in one or the other)
        keep(cache, url, bytes, kept.headers.get('content-type'), still, () => old.delete(plain));
        return bytes;
      }
      await old.delete(plain).catch(() => undefined);
    } else if (old) {
      // (moved over meanwhile by another asking for it: kept here before it's let go of there)
      const moved = await cache.match(url).catch(() => undefined);
      if (moved) return moved.arrayBuffer();
    }
  }
  // (kept in the pack's cache, not in the browser's as well; where there's no pack's cache, in the browser's)
  const res = await fetch(url, cache ? { cache: 'no-store' } : a.h ? {} : { cache: 'no-cache' });
  if (res.status === 409) throw new StalePack(a.pack);
  if (!res.ok) throw new Error(`Missing sample ${a.file}`);
  const bytes = await res.arrayBuffer();
  if (!cache || !a.h) return bytes;
  if ((await sha256Hex(bytes)) === a.h) {
    // (kept while the file is played: what plays needn't wait for the device's disk)
    keep(cache, url, bytes, res.headers.get('content-type'), still, undefined);
    return bytes;
  }
  // not that sha256's bytes: the server said they're other bytes (a pinned pack installed from a folder
  // of other files has them under the pinned name), played and not kept; else the file was written
  // while it came, and its map is asked for again
  const said = res.headers.get('holo-pack-stamp');
  if (!said || said === a.h) throw new StalePack(a.pack);
  return bytes;
}

/** Bytes kept at an address, in the background (if they still may be, as they're put), then `after`. */
function keep(
  cache: Cache,
  url: string,
  bytes: ArrayBuffer,
  type: string | null,
  may: () => boolean,
  after: (() => Promise<unknown>) | undefined,
): void {
  const headers = { 'content-type': type ?? 'audio/wav' };
  const copy = bytes.slice(0);
  void (async () => {
    if (may()) await cache.put(url, new Response(copy, { headers }));
    await after?.();
  })().catch(() => undefined);
}
