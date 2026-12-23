/**
 * A pack's file, as the page and the bounce's worker fetch it (pack-urls.ts says where): from what this
 * device kept of its install, else from what it kept of another install of the pack (moved over), else
 * (once) from what it kept before files were kept by what they are, else from the server.
 *
 * What's kept is only ever what it says it is: a file's bytes are kept under its sha256 only once they're
 * checked to be that sha256's, and bytes asked for by a sha256 they aren't are never played as it. Where
 * the server says they're other bytes (a pinned pack installed from a folder of other files) they're
 * played and kept nowhere; where it says they're those (`holo-pack-stamp`) and they aren't (a file written
 * as it was sent), or the server refuses the address (409), the pack's map is asked for again (StalePack).
 *
 * Nothing is copied that needn't be: the first to ask for a file takes its bytes, and only someone else
 * asking for it meanwhile gets a copy; what's kept is put as the response it came in (a clone), not a
 * copy made here; and a file is put in the background, so what plays needn't wait for the device's disk,
 * with only so many bytes being kept at once (a phone's memory).
 */
import { blobKey, cacheOf, type FileAsk, fileUrl, LEGACY_CACHE, PACK_META, plainFileUrl } from './pack-urls.ts';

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

/** Whether bytes can be checked here (a page served over plain http on the network has no WebCrypto). */
const canCheck = (): boolean => typeof crypto !== 'undefined' && Boolean(crypto.subtle);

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
/** The old cache deleted (its time ran out, or the device's storage is nearly full): never asked again. */
export function forgetLegacy(): void {
  legacy = Promise.resolve(null);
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

/** Bytes being kept at once, at most (what's taken over or fetched waits for room: a phone's memory). */
const KEEPING_BYTES = 48 << 20;
/** A file whose size isn't said, counted as this much. */
const UNKNOWN_SIZE = 4 << 20;
let keeping = 0;
const waitingForRoom: (() => void)[] = [];
/** Room for `bytes` more being kept (one file always has room, however big). */
async function room(bytes: number): Promise<void> {
  while (keeping > 0 && keeping + bytes > KEEPING_BYTES) await new Promise<void>((ok) => waitingForRoom.push(ok));
  keeping += bytes;
}
function freed(bytes: number): void {
  keeping -= bytes;
  for (const ok of waitingForRoom.splice(0)) ok();
}
const sizeOf = (res: Response) => Number(res.headers.get('content-length')) || UNKNOWN_SIZE;

/** How a file is fetched and kept. */
export interface FetchOptions {
  /** Whether what's fetched may still be kept (the page lets go of a pack removed while its files come). */
  still?: () => boolean;
  /** false: only kept where its install's cache is there already (a worker: it never makes one again). */
  create?: boolean;
  /** The caches of the pack's other installs this device has (what's in them is moved over as it's asked for). */
  others?: readonly string[];
}

/** Each pack install's cache, opened once (each opening is a round trip to the browser). */
const opened = new Map<string, Promise<Cache | null>>();
function openCache(name: string): Promise<Cache | null> {
  let c = opened.get(name);
  if (!c) {
    c = caches.open(name).catch(() => null);
    opened.set(name, c);
  }
  return c;
}
/** A cache deleted: opened again (made again) only if it's asked for again. */
export function forgetCache(name: string): void {
  opened.delete(name);
}

/** Reads a kept file off this thread (kept-reader.ts; null: none kept, or not read there). */
let reader: ((cache: string, key: string) => Promise<ArrayBuffer | null>) | null = null;
export function readKeptWith(read: typeof reader): void {
  reader = read;
}

/** Files on their way, by address: two asking for one at once share it. */
const coming = new Map<string, [(b: ArrayBuffer) => void, (e: unknown) => void][]>();

/**
 * A pack's file's bytes. The first to ask takes them; anyone asking meanwhile gets a copy of their own,
 * made as they come (before the first can hand them to a decoder, which takes them).
 */
export function fetchPackFile(a: FileAsk, o: FetchOptions = {}): Promise<ArrayBuffer> {
  const url = fileUrl(a);
  let waiting = coming.get(url);
  if (!waiting) {
    const all: [(b: ArrayBuffer) => void, (e: unknown) => void][] = [];
    waiting = all;
    coming.set(url, all);
    fetchOnce(a, o).then(
      (bytes) => {
        coming.delete(url);
        // (each copy made here, before the first can hand its bytes to a decoder, which takes them)
        const each = all.map((_, i) => (i === 0 ? bytes : bytes.slice(0)));
        for (const [i, [ok]] of all.entries()) ok(each[i] as ArrayBuffer);
      },
      (err) => {
        coming.delete(url);
        for (const [, no] of all) no(err);
      },
    );
  }
  const into = waiting;
  return new Promise((ok, no) => into.push([ok, no]));
}

async function fetchOnce(a: FileAsk, o: FetchOptions): Promise<ArrayBuffer> {
  const may = o.still ?? (() => true);
  const stores = 'caches' in globalThis;
  if (!a.h) return asItIs(a, stores);
  const key = blobKey(a.h);
  const name = cacheOf(a);
  const cache =
    stores && name && (opened.has(name) || o.create !== false || (await caches.has(name).catch(() => false)))
      ? await openCache(name)
      : null;
  if (cache && name) {
    // (kept only once checked: what's here is that sha256's)
    const read = reader ? await reader(name, key).catch(() => null) : null;
    if (read) return read;
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) return hit.arrayBuffer();
    // another install's of the pack, the same bytes (kept by their sha256): moved over
    for (const other of o.others ?? []) {
      if (other === name || !(await caches.has(other).catch(() => false))) continue;
      const got = await (await caches.open(other).catch(() => null))?.match(key).catch(() => undefined);
      if (!got) continue;
      const size = sizeOf(got);
      await room(size);
      keep(cache, key, got.clone(), size, may);
      return got.arrayBuffer();
    }
    // from before files were kept by what they are: taken over once, if its bytes are the file's, and
    // let go of there
    const old = await legacyCache();
    const plain = plainFileUrl(a.pack, a.file);
    const kept = old ? await old.match(plain).catch(() => undefined) : undefined;
    if (kept && old) {
      const size = sizeOf(kept);
      await room(size);
      const copy = kept.clone();
      const bytes = await kept.arrayBuffer();
      if (canCheck() && (await sha256Hex(bytes)) === a.h) {
        void tookFromLegacy();
        // (moved over while it's played: kept here first, then let go of there, so whoever asks
        // meanwhile finds it in one or the other)
        keep(cache, key, copy, size, may, () => old.delete(plain));
        return bytes;
      }
      freed(size);
      await old.delete(plain).catch(() => undefined);
    } else if (old) {
      // (moved over meanwhile by another asking for it: kept here before it's let go of there)
      const moved = await cache.match(key).catch(() => undefined);
      if (moved) return moved.arrayBuffer();
    }
  }
  // (kept in the pack's cache, not in the browser's as well; where there's none, in the browser's)
  const res = await fetch(fileUrl(a), cache ? { cache: 'no-store' } : {});
  if (res.status === 409) throw new StalePack(a.pack);
  if (!res.ok) throw new Error(`Missing sample ${a.file}`);
  const said = res.headers.get('holo-pack-stamp');
  // kept as the response they came in (a clone of it, not a copy made here). The server saying they're
  // those: put as they come, and let go of again at once if they aren't. Saying nothing of them (a pinned
  // pack's file, never read on the server): put only once they're checked, so a page closed meanwhile
  // never leaves bytes that aren't the file's kept as it. Saying they're others: kept nowhere
  const keeping = cache && canCheck() && (said === null || said === a.h) && may() ? cache : null;
  const size = sizeOf(res);
  if (keeping) await room(size);
  const clone = keeping ? res.clone() : null;
  const early = keeping && clone && said === a.h ? keeping.put(key, clone).catch(() => undefined) : null;
  let bytes: ArrayBuffer;
  try {
    bytes = await res.arrayBuffer();
  } catch (err) {
    if (keeping) freed(size);
    throw err;
  }
  // (nothing to check them with: a page with no WebCrypto has no cache storage either, nothing kept)
  const right = !canCheck() || (await sha256Hex(bytes)) === a.h;
  if (early && keeping) {
    void early.finally(() => freed(size));
    if (!right) {
      await early;
      await keeping.delete(key).catch(() => false);
    }
  } else if (keeping && clone) {
    if (right) keep(keeping, key, clone, size, may);
    else freed(size);
  }
  if (right) return bytes;
  // the server said they're those, and they aren't (a file written as it was sent): its map is asked for again
  if (said === a.h) throw new StalePack(a.pack);
  // other bytes than the map says (a pinned pack installed from a folder of other files): played, kept nowhere
  return bytes;
}

/**
 * A file whose sha256 isn't known yet (the server is still working it out): kept nowhere. What this device
 * kept of it before (by its plain address) is played if the server says it's the file there now (its tag:
 * an answer without the bytes); else the file as it is.
 */
async function asItIs(a: FileAsk, stores: boolean): Promise<ArrayBuffer> {
  const plain = plainFileUrl(a.pack, a.file);
  const old = stores ? await legacyCache() : null;
  const kept = old ? await old.match(plain).catch(() => undefined) : undefined;
  const tag = kept?.headers.get('etag');
  const since = kept?.headers.get('last-modified');
  if (kept && (tag || since)) {
    // (`max-age=0`: asked to be checked, not fetched again whole; `no-store` alone has a browser send
    // `no-cache`, which a server answers with the whole file)
    const res = await fetch(plain, {
      cache: 'no-store',
      headers: {
        'cache-control': 'max-age=0',
        ...(tag ? { 'if-none-match': tag } : { 'if-modified-since': since as string }),
      },
    });
    if (res.status === 304) return kept.arrayBuffer();
    if (res.ok) return res.arrayBuffer();
  }
  const res = await fetch(plain, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Missing sample ${a.file}`);
  return res.arrayBuffer();
}

/**
 * A pack's space (an impulse response: kept in the browser's own cache, small) by its sha256, checked:
 * bytes the server says are that sha256's and aren't (a file written as it was sent) refused (StalePack);
 * other bytes it says are something else, or doesn't know yet, played as they are.
 */
export async function fetchSpace(url: string, pack: string, h: string | undefined): Promise<ArrayBuffer> {
  const res = await fetch(url, h ? {} : { cache: 'no-cache' });
  if (res.status === 409) throw new StalePack(pack);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const bytes = await res.arrayBuffer();
  if (h && canCheck() && res.headers.get('holo-pack-stamp') === h && (await sha256Hex(bytes)) !== h)
    throw new StalePack(pack);
  return bytes;
}

/** A response kept in the background (if it still may be, as it's put), then `after`; its room given back. */
function keep(
  cache: Cache,
  key: string,
  res: Response,
  size: number,
  may: () => boolean,
  after?: () => Promise<unknown>,
): void {
  void (async () => {
    try {
      if (may()) await cache.put(key, res);
      await after?.();
    } catch {
      // (not kept: fetched again next time)
    } finally {
      freed(size);
    }
  })();
}
