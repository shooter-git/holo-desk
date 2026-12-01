/**
 * A pack's file, as the page and the bounce's worker fetch it (pack-urls.ts says where): from what this
 * device kept of it, else (once) from what it kept before files were kept by what they are, else from
 * the server. What's kept is only ever what it says it is: a pinned pack's file only if its bytes are its
 * sha256's, any other's only as the install the server says it served. An address of an install that
 * isn't there any more is refused by the server (StalePack): the pack's map is asked for again.
 */
import { cacheOf, type FileAsk, fileUrl, LEGACY_CACHE, plainFileUrl } from './pack-urls.ts';

/** A pack here is another install than the map a file was asked for by (its map is asked for again). */
export class StalePack extends Error {
  readonly pack: string;
  constructor(pack: string) {
    super(`${pack} is another install now`);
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
export const LEGACY_CLOCK = { cache: 'holo-pack-meta', key: '/legacy/last-taken' };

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
 * what's fetched of an install may still be kept (the page lets go of a pack while its files are on
 * their way: they're then not put back). A pinned file is kept whenever its bytes are its sha256's:
 * they're that file's, whatever happened meanwhile.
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
  const may = () => Boolean(a.h) || still();
  const url = fileUrl(a);
  const name = cacheOf(a);
  const cache = name && 'caches' in globalThis ? await caches.open(name).catch(() => null) : null;
  /** The server's answer, its bytes kept if they're what was asked for. */
  const answered = async (res: Response): Promise<ArrayBuffer> => {
    if (res.status === 409) throw new StalePack(a.pack);
    if (!res.ok) throw new Error(`Missing sample ${a.file}`);
    const bytes = await res.arrayBuffer();
    const said = res.headers.get('holo-pack-stamp');
    if (a.v && said !== a.v) throw new StalePack(a.pack);
    // (a pinned pack's file whose bytes aren't its sha256's, installed from a folder of other files: played,
    // not kept; and nothing kept once the page has let go of the pack while it came)
    const whole = !a.h || (await sha256Hex(bytes)) === a.h;
    // (kept while the file is played: what plays needn't wait for the device's disk)
    if (cache && whole) keep(cache, url, bytes, res.headers.get('content-type'), said ?? '', may);
    return bytes;
  };
  if (cache) {
    const hit = await cache.match(url).catch(() => undefined);
    // (kept as what it says it is: a pinned file was checked as it was kept; an install's says which)
    if (hit && (!a.v || hit.headers.get('holo-pack-stamp') === a.v)) return hit.arrayBuffer();
    if (hit) await cache.delete(url).catch(() => undefined);
    // from before files were kept by what they are: taken over once, and let go of there
    const old = await legacyCache();
    const plain = plainFileUrl(a.pack, a.file);
    const kept = old ? await old.match(plain).catch(() => undefined) : undefined;
    if (kept && old) {
      if (a.h) {
        // a pinned file: if its bytes are the file's
        const bytes = await kept.arrayBuffer();
        if ((await sha256Hex(bytes)) === a.h) {
          void tookFromLegacy();
          // (moved over while it's played: kept here first, then let go of there, so whoever asks
          // meanwhile finds it in one or the other)
          keep(cache, url, bytes, kept.headers.get('content-type'), a.h, may, () => old.delete(plain));
          return bytes;
        }
        await old.delete(plain).catch(() => undefined);
      } else if (a.v) {
        // an install's: if the server says the file it was kept as is the one there now (its tag: an
        // answer without the bytes); else what the server sends instead
        const tag = kept.headers.get('etag');
        const since = kept.headers.get('last-modified');
        if (tag || since) {
          const res = await fetch(url, {
            cache: 'no-store',
            headers: tag ? { 'if-none-match': tag } : { 'if-modified-since': since as string },
          });
          if (res.status === 304) {
            if (res.headers.get('holo-pack-stamp') !== a.v) throw new StalePack(a.pack);
            const bytes = await kept.arrayBuffer();
            void tookFromLegacy();
            keep(cache, url, bytes, kept.headers.get('content-type'), a.v, may, () => old.delete(plain));
            return bytes;
          }
          await old.delete(plain).catch(() => undefined);
          return answered(res);
        }
        await old.delete(plain).catch(() => undefined);
      }
    }
  }
  return answered(await fetch(url, url.includes('?') ? {} : { cache: 'no-cache' }));
}

/** Bytes kept at an address, in the background (if they still may be, as they're put), then `after`. */
function keep(
  cache: Cache,
  url: string,
  bytes: ArrayBuffer,
  type: string | null,
  stamp: string,
  may: () => boolean,
  after?: () => Promise<unknown>,
): void {
  const headers = { 'content-type': type ?? 'audio/wav', 'holo-pack-stamp': stamp };
  const copy = bytes.slice(0);
  void (async () => {
    if (may()) await cache.put(url, new Response(copy, { headers }));
    await after?.();
  })().catch(() => undefined);
}
