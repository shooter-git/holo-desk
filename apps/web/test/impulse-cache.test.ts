import { encodeWav, generateSpace, impulseFromAudio, prepareImpulse } from '@holo/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  keepImpulse,
  keepPackImpulse,
  keptImpulse,
  MAX_HALLS,
  packImpulse,
  resolvePackImpulse,
  unpackImpulse,
} from '../src/audio/impulse-cache.ts';

/** In-memory CacheStorage mock with call counters for open/keys/put/match/delete. */
function mockCaches() {
  const store = new Map<string, Response>();
  const stats = { opens: 0, keysCalls: 0, puts: 0, deletes: 0 };
  const norm = (req: RequestInfo | URL) => {
    const raw = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
    return new URL(raw, 'http://localhost').pathname;
  };
  const cache: Cache = {
    async match(req: RequestInfo | URL) {
      const hit = store.get(norm(req));
      return hit ? hit.clone() : undefined;
    },
    async put(req: RequestInfo | URL, res: Response) {
      stats.puts++;
      const k = norm(req);
      // Preserve insertion order on update like CacheStorage.
      store.delete(k);
      store.set(k, res.clone());
    },
    async delete(req: RequestInfo | URL) {
      stats.deletes++;
      return store.delete(norm(req));
    },
    async keys() {
      stats.keysCalls++;
      return [...store.keys()].map((u) => new Request(`http://localhost${u}`));
    },
    add: async () => undefined,
    addAll: async () => undefined,
    matchAll: async () => [],
  };
  const cachesMock: CacheStorage = {
    async open() {
      stats.opens++;
      return cache;
    },
    delete: async () => false,
    has: async () => true,
    keys: async () => ['holo-halls-v1'],
    match: async () => undefined,
  };
  return { cachesMock, store, stats };
}

describe('a generated hall kept on the device', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('comes back from its bytes as it was made, array for array', () => {
    const made = prepareImpulse(generateSpace('room', 7, 0.6, 48000));
    const back = unpackImpulse(packImpulse(made));
    expect(back).not.toBeNull();
    expect(back?.rate).toBe(made.rate);
    expect(back?.length).toBe(made.length);
    expect(back?.segments.map((s) => [s.size, s.start, s.parts])).toEqual(
      made.segments.map((s) => [s.size, s.start, s.parts]),
    );
    const same = (a: Float32Array | null | undefined, b: Float32Array | null) => {
      if (!b) return expect(a ?? null).toBeNull();
      expect(a?.length).toBe(b.length);
      for (let i = 0; i < b.length; i += 97) expect(a?.[i]).toBe(b[i]);
    };
    made.segments.forEach((s, i) => {
      same(back?.segments[i]?.ll, s.ll);
      same(back?.segments[i]?.rr, s.rr);
      same(back?.segments[i]?.lr, s.lr);
      same(back?.segments[i]?.rl, s.rl);
    });
    same(back?.head?.ll, made.head?.ll ?? null);
    same(back?.head?.rl, made.head?.rl ?? null);
    // each array has its own memory (they are handed to the engine one by one)
    expect(back?.segments[0]?.ll.buffer).not.toBe(back?.segments[0]?.rr.buffer);
  });

  it('unpacks directly into SharedArrayBuffer when shared=true with bit-identical data', () => {
    const made = prepareImpulse(generateSpace('room', 7, 0.6, 48000));
    const packed = packImpulse(made);
    const sab = unpackImpulse(packed, true);
    expect(sab).not.toBeNull();
    if (sab?.head) {
      expect(sab.head.ll.buffer).toBeInstanceOf(SharedArrayBuffer);
      expect(sab.head.rr.buffer).toBeInstanceOf(SharedArrayBuffer);
      expect(Array.from(sab.head.ll)).toEqual(Array.from(made.head?.ll ?? []));
    }
    for (let i = 0; i < made.segments.length; i++) {
      const s = made.segments[i];
      const out = sab?.segments[i];
      expect(out?.ll.buffer).toBeInstanceOf(SharedArrayBuffer);
      expect(out?.rr.buffer).toBeInstanceOf(SharedArrayBuffer);
      expect(Array.from(out?.ll ?? [])).toEqual(Array.from(s?.ll ?? []));
      expect(Array.from(out?.rr ?? [])).toEqual(Array.from(s?.rr ?? []));
    }
  });

  it('is not made of bytes that are something else, or cut short', () => {
    expect(unpackImpulse(new ArrayBuffer(4))).toBeNull();
    expect(unpackImpulse(new Uint8Array(64).buffer)).toBeNull();
    const packed = packImpulse(prepareImpulse(generateSpace('room', 7, 0.6, 48000)));
    expect(unpackImpulse(packed.slice(0, packed.byteLength - 8))).toBeNull();
  });

  it('memoizes caches.open, sweeps old engines once, and enforces LRU cap of MAX_HALLS', async () => {
    const { cachesMock, store, stats } = mockCaches();
    // Seed stale entries from an older engine version
    store.set('/halls/old-engine/hall-stale', new Response(new ArrayBuffer(16)));
    vi.stubGlobal('caches', cachesMock);

    const packed = packImpulse(prepareImpulse(generateSpace('room', 1, 0.3, 48000)));
    for (let i = 0; i < MAX_HALLS; i++) {
      await keepImpulse('eng-v2', `hall-${i}`, packed);
    }
    // Memoized caches.open + single old-engine sweep across all 40 writes!
    expect(stats.opens).toBe(1);
    expect(stats.keysCalls).toBe(1);
    expect(store.has('/halls/old-engine/hall-stale')).toBe(false);
    expect(store.size).toBe(MAX_HALLS);

    // Touch hall-0 via keptImpulse (moves hall-0 to MRU) before adding 2 more halls
    const hit = await keptImpulse('eng-v2', 'hall-0', true);
    expect(hit).not.toBeNull();
    expect(hit?.segments[0]?.ll.buffer).toBeInstanceOf(SharedArrayBuffer);

    await keepImpulse('eng-v2', 'hall-extra-1', packed);
    await keepImpulse('eng-v2', 'hall-extra-2', packed);

    expect(stats.opens).toBe(1);
    expect(stats.keysCalls).toBe(1);
    expect(store.size).toBe(MAX_HALLS);
    // hall-0 survived because it was touched; hall-1 and hall-2 were evicted as LRU
    expect(store.has('/halls/eng-v2/hall-0')).toBe(true);
    expect(store.has('/halls/eng-v2/hall-1')).toBe(false);
    expect(store.has('/halls/eng-v2/hall-2')).toBe(false);
    expect(store.has('/halls/eng-v2/hall-extra-1')).toBe(true);
    expect(store.has('/halls/eng-v2/hall-extra-2')).toBe(true);
  });

  it('caches prepared pack IRs by ETag and skips WAV decode + FFT prep on 304 Not Modified', async () => {
    const { cachesMock } = mockCaches();
    vi.stubGlobal('caches', cachesMock);

    const irL = Float32Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : Math.exp(-i / 60) * 0.2));
    const irR = Float32Array.from({ length: 512 }, (_, i) => (i === 0 ? 0.8 : Math.exp(-i / 70) * 0.2));
    const wavBytes = encodeWav([irL, irR], 48000, 'float32');
    const expected = prepareImpulse(impulseFromAudio({ rate: 48000, channels: [irL, irR] }, 48000));

    let currentEtag = '"ir-v1"';
    const seenIfNoneMatch: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const inm = headers.get('If-None-Match');
        seenIfNoneMatch.push(inm);
        if (inm === currentEtag) {
          return new Response(null, { status: 304 });
        }
        return new Response(wavBytes, { status: 200, headers: { etag: currentEtag } });
      }),
    );

    const prepareSpy = vi.fn(() => expected);

    // 1. First load: cache miss -> fetches WAV, prepares FFT, persists with ETag
    const first = await resolvePackImpulse('eng-v2', 'spaces', 'cathedral', 48000, true, prepareSpy);
    expect(first.fromCache).toBe(false);
    expect(first.etag).toBe('"ir-v1"');
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(seenIfNoneMatch).toEqual([null]);
    await keepPackImpulse('eng-v2', 'spaces', 'cathedral', 48000, first.etag ?? '', packImpulse(first.data));

    // 2. Second load: sends If-None-Match -> server returns 304 -> zero WAV download, zero FFT prep, SAB-backed!
    const second = await resolvePackImpulse('eng-v2', 'spaces', 'cathedral', 48000, true, prepareSpy);
    expect(second.fromCache).toBe(true);
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(seenIfNoneMatch).toEqual([null, '"ir-v1"']);
    expect(second.data.segments[0]?.ll.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(Array.from(second.data.segments[0]?.ll ?? [])).toEqual(Array.from(expected.segments[0]?.ll ?? []));

    // 3. Server updates pack IR (new ETag) -> rebuilds from fresh WAV
    currentEtag = '"ir-v2"';
    const third = await resolvePackImpulse('eng-v2', 'spaces', 'cathedral', 48000, false, prepareSpy);
    expect(third.fromCache).toBe(false);
    expect(third.etag).toBe('"ir-v2"');
    expect(prepareSpy).toHaveBeenCalledTimes(2);
  });
});
