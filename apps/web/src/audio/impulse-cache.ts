/**
 * Prepared halls kept on the device. Making one (a Space Designer's space, a Shimmer's, or a pack's
 * impulse response) is seconds of work, the same work every time the song is opened: the prepared
 * response is kept in the device's cache, under the engine that made it (another engine may make
 * another hall), and read back the next time. Pack responses store their server ETag and revalidate
 * with If-None-Match so a 304 Not Modified skips both the WAV download and FFT preparation.
 */
import type { PreparedImpulse } from '@holo/engine';

const CACHE = 'holo-halls-v1';
/** Maximum cached halls (generated + pack IRs) kept per engine in CacheStorage. */
export const MAX_HALLS = 40;

type Path = Float32Array | null;

interface Shape {
  rate: number;
  length: number;
  /** Each array's length in the order they're laid out (-1: none): the head's four paths, then each segment's. */
  head: number[] | null;
  segments: { size: number; start: number; parts: number; paths: number[] }[];
}

let cacheOwner: CacheStorage | null = null;
let cachePromise: Promise<Cache | null> | null = null;
let sweptEngine: string | null = null;
let sweepInFlight: { engine: string; promise: Promise<void> } | null = null;
/** Insertion-ordered LRU set of cached hall pathnames for the active engine. */
const knownKeys = new Set<string>();

function openCache(): Promise<Cache | null> {
  if (!('caches' in globalThis) || !globalThis.caches) return Promise.resolve(null);
  if (cacheOwner !== globalThis.caches || !cachePromise) {
    cacheOwner = globalThis.caches;
    sweptEngine = null;
    sweepInFlight = null;
    knownKeys.clear();
    cachePromise = globalThis.caches.open(CACHE).catch(() => {
      if (cacheOwner === globalThis.caches) cachePromise = null;
      return null;
    });
  }
  return cachePromise;
}

/** Sweep old engines' halls once per worker lifetime and seed the LRU set from existing entries. */
async function ensureEngineSweep(cache: Cache, engine: string): Promise<void> {
  if (sweptEngine === engine) return;
  if (sweepInFlight?.engine === engine) {
    await sweepInFlight.promise;
    return;
  }
  const owner = cacheOwner;
  const promise = (async () => {
    const mine = `/halls/${encodeURIComponent(engine)}/`;
    const reqs = await cache.keys();
    const current: string[] = [];
    for (const req of reqs) {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (!pathname.startsWith(mine)) await cache.delete(req);
      else current.push(pathname);
    }
    if (cacheOwner !== owner) return;
    const touched = [...knownKeys];
    knownKeys.clear();
    for (const p of current) knownKeys.add(p);
    // Preserve any LRU touches recorded by reads before the first write.
    for (const p of touched) {
      if (knownKeys.has(p)) {
        knownKeys.delete(p);
        knownKeys.add(p);
      }
    }
    sweptEngine = engine;
  })().finally(() => {
    if (sweepInFlight?.promise === promise) sweepInFlight = null;
  });
  sweepInFlight = { engine, promise };
  await promise;
}

function touchKey(url: string): void {
  knownKeys.delete(url);
  knownKeys.add(url);
}

async function putHall(engine: string, url: string, response: Response): Promise<void> {
  if (!engine) return;
  const cache = await openCache();
  if (!cache) return;
  try {
    await cache.put(url, response);
    await ensureEngineSweep(cache, engine);
    touchKey(url);
    while (knownKeys.size > MAX_HALLS) {
      const oldest = knownKeys.values().next().value as string | undefined;
      if (!oldest) break;
      knownKeys.delete(oldest);
      await cache.delete(oldest).catch(() => undefined);
    }
  } catch {
    // made again next time
  }
}

/** A prepared response as one run of bytes: its shape as text, then every array end to end. */
export function packImpulse(p: PreparedImpulse): ArrayBuffer {
  const arrays: Float32Array[] = [];
  const lay = (paths: Path[]) =>
    paths.map((a) => {
      if (a) arrays.push(a);
      return a ? a.length : -1;
    });
  const shape: Shape = {
    rate: p.rate,
    length: p.length,
    head: p.head ? lay([p.head.ll, p.head.rr, p.head.lr, p.head.rl]) : null,
    segments: p.segments.map((s) => ({
      size: s.size,
      start: s.start,
      parts: s.parts,
      paths: lay([s.ll, s.rr, s.lr, s.rl]),
    })),
  };
  const text = new TextEncoder().encode(JSON.stringify(shape));
  // (the arrays start on a multiple of four bytes)
  const at = 8 + Math.ceil(text.length / 4) * 4;
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new ArrayBuffer(at + total * 4);
  const view = new DataView(out);
  view.setUint32(0, 0x484c4c31, true);
  view.setUint32(4, text.length, true);
  new Uint8Array(out, 8, text.length).set(text);
  const data = new Float32Array(out, at, total);
  let o = 0;
  for (const a of arrays) {
    data.set(a, o);
    o += a.length;
  }
  return out;
}

/**
 * The response those bytes hold, each array its own memory (null when they aren't one).
 * When `shared` is true and SharedArrayBuffer is available, each array is allocated directly in
 * shared memory so the main thread and ahead workers read it without copying.
 */
export function unpackImpulse(bytes: ArrayBuffer, shared = false): PreparedImpulse | null {
  try {
    if (bytes.byteLength < 8) return null;
    const view = new DataView(bytes);
    if (view.getUint32(0, true) !== 0x484c4c31) return null;
    const textLength = view.getUint32(4, true);
    const at = 8 + Math.ceil(textLength / 4) * 4;
    const shape = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, textLength))) as Shape;
    const useShared = shared && typeof SharedArrayBuffer !== 'undefined';
    let o = at;
    const take = (n: number): Path => {
      if (n < 0) return null;
      if (o + n * 4 > bytes.byteLength) throw new Error('short');
      let a: Float32Array;
      if (useShared) {
        a = new Float32Array(new SharedArrayBuffer(n * 4));
        a.set(new Float32Array(bytes, o, n));
      } else {
        a = new Float32Array(bytes.slice(o, o + n * 4));
      }
      o += n * 4;
      return a;
    };
    const four = (paths: number[]) => {
      const [ll, rr, lr, rl] = paths.map(take);
      if (!ll || !rr) throw new Error('no paths');
      return { ll, rr, lr: lr ?? null, rl: rl ?? null };
    };
    const head = shape.head ? four(shape.head) : null;
    const segments = shape.segments.map((s) => ({ size: s.size, start: s.start, parts: s.parts, ...four(s.paths) }));
    if (o !== bytes.byteLength) return null;
    return { rate: shape.rate, length: shape.length, head, segments };
  } catch {
    return null;
  }
}

const urlOf = (engine: string, key: string) => `/halls/${encodeURIComponent(engine)}/${encodeURIComponent(key)}`;

const packUrlOf = (engine: string, pack: string, name: string, rate: number) =>
  `/halls/${encodeURIComponent(engine)}/pack/${encodeURIComponent(pack)}/${encodeURIComponent(name)}@${rate}`;

/** A hall kept from before (null: none, or nowhere to keep them). */
export async function keptImpulse(engine: string, key: string, shared = false): Promise<PreparedImpulse | null> {
  if (!engine) return null;
  const cache = await openCache();
  if (!cache) return null;
  try {
    const url = urlOf(engine, key);
    const res = await cache.match(url);
    if (!res) return null;
    touchKey(url);
    return unpackImpulse(await res.arrayBuffer(), shared);
  } catch {
    return null;
  }
}

/** Keep a hall for the next time, sweeping old engines once and enforcing the LRU cap. */
export async function keepImpulse(engine: string, key: string, packed: ArrayBuffer): Promise<void> {
  if (!engine) return;
  await putHall(engine, urlOf(engine, key), new Response(packed));
}

export interface CachedPackImpulse {
  etag: string;
  read(shared?: boolean): Promise<PreparedImpulse | null>;
}

/** Look up a cached prepared pack IR and its validator tag (without unpacking until validated). */
export async function keptPackImpulse(
  engine: string,
  pack: string,
  name: string,
  rate: number,
): Promise<CachedPackImpulse | null> {
  if (!engine) return null;
  const cache = await openCache();
  if (!cache) return null;
  try {
    const url = packUrlOf(engine, pack, name, rate);
    const res = await cache.match(url);
    if (!res) return null;
    const etag = res.headers.get('x-holo-etag') ?? '';
    if (!etag) return null;
    touchKey(url);
    return {
      etag,
      async read(shared = false) {
        return unpackImpulse(await res.arrayBuffer(), shared);
      },
    };
  } catch {
    return null;
  }
}

/** Keep a prepared pack IR alongside its server ETag validator. */
export async function keepPackImpulse(
  engine: string,
  pack: string,
  name: string,
  rate: number,
  etag: string,
  packed: ArrayBuffer,
): Promise<void> {
  if (!engine || !etag) return;
  await putHall(
    engine,
    packUrlOf(engine, pack, name, rate),
    new Response(packed, { headers: { 'x-holo-etag': etag } }),
  );
}

/**
 * Fetch a pack impulse with conditional `If-None-Match` validation against any cached prepared IR.
 * On `304 Not Modified` (or matching ETag), returns the cached prepared FFT impulse directly with
 * zero WAV download and zero FFT preparation.
 */
export async function resolvePackImpulse(
  engine: string,
  pack: string,
  name: string,
  rate: number,
  shared: boolean,
  prepare: (wavBytes: ArrayBuffer) => PreparedImpulse,
): Promise<{ data: PreparedImpulse; etag: string | null; fromCache: boolean }> {
  const url = `/api/packs/${encodeURIComponent(pack)}/impulses/${encodeURIComponent(name)}`;
  const cached = engine ? await keptPackImpulse(engine, pack, name, rate) : null;
  const init: RequestInit | undefined = cached ? { headers: { 'If-None-Match': cached.etag } } : undefined;
  let res = await fetch(url, init);
  if (cached && (res.status === 304 || (res.ok && res.headers.get('etag') === cached.etag))) {
    if (res.status !== 304) void res.body?.cancel?.();
    const hit = await cached.read(shared);
    if (hit) return { data: hit, etag: cached.etag, fromCache: true };
    if (res.status === 304) res = await fetch(url, { cache: 'reload' });
  }
  if (!res.ok) throw new Error(`No impulse response ${pack}/${name}`);
  const etag = res.headers.get('etag') || res.headers.get('last-modified') || null;
  const data = prepare(await res.arrayBuffer());
  return { data, etag, fromCache: false };
}
