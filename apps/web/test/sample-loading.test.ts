import { newPlugin, newProject, newTrack } from '@holo/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine, engine } from '../src/audio/engine.ts';
import {
  decodedCacheBytes,
  forgetPackFiles,
  instrumentManifest,
  MAX_DECODED_BYTES,
  packFileData,
  pruneDecoded,
  sampleFile,
} from '../src/audio/pack-files.ts';
import { DECODE_CONCURRENCY, SampleLibrary } from '../src/audio/samples.ts';

function mockCaches(initial: Record<string, ArrayBuffer> = {}) {
  const store = new Map<string, Response>();
  for (const [url, buf] of Object.entries(initial)) store.set(url, new Response(buf));
  const stats = { opens: 0, matches: 0, puts: 0, deletes: 0 };
  const norm = (req: RequestInfo | URL) => {
    const raw = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
    return new URL(raw, 'http://localhost').pathname;
  };
  const cache: Cache = {
    async match(req: RequestInfo | URL) {
      stats.matches++;
      const hit = store.get(norm(req));
      return hit ? hit.clone() : undefined;
    },
    async put(req: RequestInfo | URL, res: Response) {
      stats.puts++;
      store.set(norm(req), res.clone());
    },
    async delete(req: RequestInfo | URL) {
      stats.deletes++;
      return store.delete(norm(req));
    },
    async keys() {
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
    keys: async () => ['holo-samples-v1'],
    match: async () => undefined,
  };
  return { cachesMock, store, stats };
}

function makeAudioBuffer(frames: number, rate = 48000, seed = 0): AudioBuffer {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const sampleCount = Math.min(frames, 1024);
  for (let i = 0; i < sampleCount; i++) {
    left[i] = Math.sin((i + seed) / 10);
    right[i] = Math.cos((i + seed) / 10);
  }
  return {
    length: frames,
    sampleRate: rate,
    numberOfChannels: 2,
    duration: frames / rate,
    getChannelData: (c: number) => (c === 0 ? left : right),
  } as unknown as AudioBuffer;
}

describe('pack-files cache-before-turn, deduplication, cancellation & LRU eviction', () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    pruneDecoded(new Set());
    await forgetPackFiles('p_cache');
    await forgetPackFiles('p_dedup');
    await forgetPackFiles('p_abort');
    await forgetPackFiles('p_lru');
    await forgetPackFiles('p_forget');
  });

  it('memoizes caches.open and serves cached files immediately even when all 6 network turns are full', async () => {
    const cachedBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    const { cachesMock, stats } = mockCaches({
      '/packs/p_cache/files/cached.flac': cachedBytes,
    });
    vi.stubGlobal('caches', cachesMock);

    const pendingReleases: (() => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const onAbort = () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            };
            init?.signal?.addEventListener('abort', onAbort, { once: true });
            pendingReleases.push(() => resolve(new Response(new Uint8Array([9, 9]).buffer)));
          }),
      ),
    );

    // Occupy all 6 IN_FLIGHT network slots with slow uncached downloads
    const slow = Array.from({ length: 6 }, (_, i) => packFileData('p_cache', `slow_${i}.flac`, 1));
    await new Promise((r) => setTimeout(r, 10));
    expect(pendingReleases).toHaveLength(6);

    // Cached priority-0 file resolves IMMEDIATELY without waiting for any of the 6 slow downloads!
    const got = await packFileData('p_cache', 'cached.flac', 0);
    expect(Array.from(new Uint8Array(got))).toEqual([1, 2, 3, 4]);
    expect(stats.opens).toBe(1);

    // Clean up slow downloads
    for (const release of pendingReleases) release();
    await Promise.all(slow);
    expect(stats.opens).toBe(1);
  });

  it('deduplicates concurrent fetches, returns independent buffers, and elevates queued priority', async () => {
    const { cachesMock } = mockCaches();
    vi.stubGlobal('caches', cachesMock);

    const gates = new Map<string, () => void>();
    const started: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string) =>
          new Promise<Response>((resolve) => {
            started.push(url);
            gates.set(url, () => resolve(new Response(new Uint8Array([7, 8, 9, 10]).buffer)));
          }),
      ),
    );

    // Fill all 6 network slots
    const blockers = Array.from({ length: 6 }, (_, i) => packFileData('p_dedup', `blk_${i}.flac`, 1));
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toHaveLength(6);

    // Queue 2 priority-1 files: first low_a, then target
    const lowA = packFileData('p_dedup', 'low_a.flac', 1);
    const targetA = packFileData('p_dedup', 'target.flac', 1);
    // Second concurrent caller requests target.flac at priority 0 -> deduped AND bumped ahead of low_a!
    const targetB = packFileData('p_dedup', 'target.flac', 0);

    // Release 1 blocker slot -> target.flac (now priority 0) starts BEFORE low_a.flac (priority 1)!
    gates.get('/packs/p_dedup/files/blk_0.flac')?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(started[6]).toBe('/packs/p_dedup/files/target.flac');

    // Release target.flac -> only 1 fetch happened, and both callers get independent ArrayBuffers
    gates.get('/packs/p_dedup/files/target.flac')?.();
    const [bufA, bufB] = await Promise.all([targetA, targetB]);
    expect(bufA).not.toBe(bufB);
    expect(Array.from(new Uint8Array(bufA))).toEqual([7, 8, 9, 10]);
    expect(Array.from(new Uint8Array(bufB))).toEqual([7, 8, 9, 10]);

    // Release everything else
    for (const [u, release] of gates) if (u !== '/packs/p_dedup/files/target.flac') release();
    await new Promise((r) => setTimeout(r, 10));
    gates.get('/packs/p_dedup/files/low_a.flac')?.();
    await Promise.all([...blockers, lowA]);
    expect(started.filter((u) => u === '/packs/p_dedup/files/target.flac')).toHaveLength(1);
  });

  it('cancels queued fetches immediately on AbortSignal and only aborts shared fetch when last waiter aborts', async () => {
    const { cachesMock } = mockCaches();
    vi.stubGlobal('caches', cachesMock);

    const gates = new Map<string, () => void>();
    const abortedUrls: string[] = [];
    const fetchUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            fetchUrls.push(url);
            init?.signal?.addEventListener(
              'abort',
              () => {
                abortedUrls.push(url);
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true },
            );
            gates.set(url, () => resolve(new Response(new Uint8Array([42]).buffer)));
          }),
      ),
    );

    // Fill 6 slots
    const blockers = Array.from({ length: 6 }, (_, i) => packFileData('p_abort', `b_${i}.flac`, 1));
    await new Promise((r) => setTimeout(r, 10));

    // Queue a file and abort it while still queued -> never fetched!
    const acQueued = new AbortController();
    const queuedP = packFileData('p_abort', 'never_fetched.flac', 1, acQueued.signal);
    acQueued.abort();
    await expect(queuedP).rejects.toMatchObject({ name: 'AbortError' });

    // Share an in-flight download between 2 callers; abort caller 1 -> caller 2 still succeeds!
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const shared1 = packFileData('p_abort', 'shared.flac', 0, ac1.signal);
    const shared2 = packFileData('p_abort', 'shared.flac', 0, ac2.signal);
    gates.get('/packs/p_abort/files/b_0.flac')?.();
    await new Promise((r) => setTimeout(r, 10));
    ac1.abort();
    await expect(shared1).rejects.toMatchObject({ name: 'AbortError' });
    expect(abortedUrls).not.toContain('/packs/p_abort/files/shared.flac');
    gates.get('/packs/p_abort/files/shared.flac')?.();
    expect(Array.from(new Uint8Array(await shared2))).toEqual([42]);

    // Release remaining blockers
    for (const [u, fn] of gates) if (u.includes('/b_')) fn();
    await Promise.all(blockers);
    expect(fetchUrls).not.toContain('/packs/p_abort/files/never_fetched.flac');
  });

  it('bounds decoded PCM cache with LRU eviction and clears manifests + decoded + CacheStorage on forgetPackFiles', async () => {
    const { cachesMock, store } = mockCaches();
    vi.stubGlobal('caches', cachesMock);

    let manifestFetches = 0;
    let fileFetches = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/instruments/')) {
          manifestFetches++;
          return new Response(
            JSON.stringify({ zones: [], release: 0.2, oneShot: false, velocityRange: 20, attack: 0.005 }),
          );
        }
        fileFetches++;
        return new Response(new Uint8Array([1, 2, 3, 4]).buffer);
      }),
    );

    // Stereo 3M frames = 3M * 4 * 2 = 24 MB per decoded file -> 3 files = 72 MB > 64 MB cap -> oldest evicted!
    const frames = 3_000_000;
    let decodeCalls = 0;
    const ctx = {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        return makeAudioBuffer(frames, 48000, decodeCalls);
      },
    } as unknown as BaseAudioContext;

    await sampleFile('p_lru', 'one.flac', ctx);
    await sampleFile('p_lru', 'two.flac', ctx);
    expect(decodedCacheBytes()).toBeLessThanOrEqual(MAX_DECODED_BYTES);
    // Touch one.flac so two.flac becomes LRU
    await sampleFile('p_lru', 'one.flac', ctx);
    expect(decodeCalls).toBe(2);

    // Adding three.flac pushes total to 72 MB -> evicts two.flac (oldest), keeping one.flac + three.flac (48 MB)
    await sampleFile('p_lru', 'three.flac', ctx);
    expect(decodedCacheBytes()).toBeLessThanOrEqual(MAX_DECODED_BYTES);

    // one.flac is still cached (no new decode); two.flac was evicted (triggers re-decode)
    await sampleFile('p_lru', 'one.flac', ctx);
    expect(decodeCalls).toBe(3);
    await sampleFile('p_lru', 'two.flac', ctx);
    expect(decodeCalls).toBe(4);

    // forgetPackFiles clears manifests, decoded, AND CacheStorage for that pack
    await instrumentManifest('p_forget', 'piano');
    await sampleFile('p_forget', 'c4.flac', {
      sampleRate: 48000,
      decodeAudioData: async () => makeAudioBuffer(256, 48000),
    } as unknown as BaseAudioContext);
    expect(store.has('/packs/p_forget/files/c4.flac')).toBe(true);

    const removed = await forgetPackFiles('p_forget');
    expect(removed).toBe(1);
    expect(store.has('/packs/p_forget/files/c4.flac')).toBe(false);

    // Re-requesting manifest & sample fetches fresh after forgetPackFiles
    const beforeManifest = manifestFetches;
    const beforeFiles = fileFetches;
    await instrumentManifest('p_forget', 'piano');
    await sampleFile('p_forget', 'c4.flac', {
      sampleRate: 48000,
      decodeAudioData: async () => makeAudioBuffer(256, 48000),
    } as unknown as BaseAudioContext);
    expect(manifestFetches).toBe(beforeManifest + 1);
    expect(fileFetches).toBe(beforeFiles + 1);
  });
});

describe('SampleLibrary file-level dedup, global decode cap, cancellation & priority upgrade', () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await forgetPackFiles('p_lib');
    await forgetPackFiles('p_cap');
    await forgetPackFiles('p_cancel');
  });

  it('deduplicates file fetch + decodeAudioData across distinct slices while sharing identical slices', async () => {
    const { cachesMock } = mockCaches();
    vi.stubGlobal('caches', cachesMock);

    const manifest = {
      release: 0.2,
      oneShot: false,
      velocityRange: 20,
      attack: 0.002,
      zones: [
        // Zones 0 & 1 share the exact same slice of multi.flac -> same Float32Array
        {
          file: 'multi.flac',
          root: 60,
          lo: 60,
          hi: 60,
          lovel: 1,
          hivel: 127,
          gain: 0,
          rate: 48000,
          start: 0,
          end: 500,
          loopStart: 0,
          loopEnd: 0,
          rr: 0,
        },
        {
          file: 'multi.flac',
          root: 61,
          lo: 61,
          hi: 61,
          lovel: 1,
          hivel: 127,
          gain: 0,
          rate: 48000,
          start: 0,
          end: 500,
          loopStart: 0,
          loopEnd: 0,
          rr: 0,
        },
        // Zone 2 slices a DIFFERENT range of the SAME multi.flac -> reuses the ONE decoded AudioBuffer!
        {
          file: 'multi.flac',
          root: 62,
          lo: 62,
          hi: 62,
          lovel: 1,
          hivel: 127,
          gain: 0,
          rate: 48000,
          start: 500,
          end: 1000,
          loopStart: 0,
          loopEnd: 0,
          rr: 0,
        },
        // Zone 3 uses a second file
        {
          file: 'other.flac',
          root: 63,
          lo: 63,
          hi: 63,
          lovel: 1,
          hivel: 127,
          gain: 0,
          rate: 48000,
          start: 0,
          end: 400,
          loopStart: 0,
          loopEnd: 0,
          rr: 0,
        },
      ],
    };

    const fileFetches: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/instruments/')) return new Response(JSON.stringify(manifest));
        fileFetches.push(url);
        return new Response(new Uint8Array([1, 2, 3, 4]).buffer);
      }),
    );

    let decodeCalls = 0;
    const sourceBuf = makeAudioBuffer(1200, 48000, 0);
    const ctx = {
      sampleRate: 48000,
      async decodeAudioData() {
        decodeCalls++;
        await new Promise((r) => setTimeout(r, 5));
        return sourceBuf;
      },
    } as unknown as BaseAudioContext;

    const lib = new SampleLibrary();
    const spec = await lib.build('p_lib', 'sliced', ctx);

    // Only 2 files fetched and only 2 decodeAudioData calls for 4 zones!
    expect(fileFetches).toHaveLength(2);
    expect(decodeCalls).toBe(2);
    expect(spec.zones).toHaveLength(4);
    // Zones 0 & 1 share the exact same Float32Array reference
    expect(spec.zones[0]?.left).toBe(spec.zones[1]?.left);
    expect(spec.zones[0]?.left.length).toBe(500);
    // Zone 2 has its own slice starting at frame 500 matching sourceBuf exactly
    expect(spec.zones[2]?.left).not.toBe(spec.zones[0]?.left);
    expect(spec.zones[2]?.left.length).toBe(500);
    expect(Array.from(spec.zones[2]?.left.subarray(0, 8) ?? [])).toEqual(
      Array.from(sourceBuf.getChannelData(0).subarray(500, 508)),
    );
  });

  it('enforces global DECODE_CONCURRENCY across multiple simultaneous instrument builds', async () => {
    const initial: Record<string, ArrayBuffer> = {};
    for (let inst = 0; inst < 4; inst++) {
      for (let z = 0; z < 6; z++) {
        initial[`/packs/p_cap/files/i${inst}_z${z}.flac`] = new Uint8Array([inst, z]).buffer;
      }
    }
    const { cachesMock } = mockCaches(initial);
    vi.stubGlobal('caches', cachesMock);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const idx = Number(url.slice(-1));
        return new Response(
          JSON.stringify({
            release: 0.2,
            oneShot: false,
            velocityRange: 20,
            attack: 0.002,
            zones: Array.from({ length: 6 }, (_, z) => ({
              file: `i${idx}_z${z}.flac`,
              root: 60 + z,
              lo: 60 + z,
              hi: 60 + z,
              lovel: 1,
              hivel: 127,
              gain: 0,
              rate: 48000,
              start: 0,
              end: 128,
              loopStart: 0,
              loopEnd: 0,
              rr: 0,
            })),
          }),
        );
      }),
    );

    let active = 0;
    let peak = 0;
    const ctx = {
      sampleRate: 48000,
      async decodeAudioData() {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return makeAudioBuffer(128, 48000);
      },
    } as unknown as BaseAudioContext;

    const libA = new SampleLibrary();
    const libB = new SampleLibrary();
    // 4 concurrent instruments * 6 zones = 24 decodes across 2 SampleLibrary instances
    await Promise.all([
      libA.build('p_cap', 'inst0', ctx),
      libA.build('p_cap', 'inst1', ctx),
      libB.build('p_cap', 'inst2', ctx),
      libB.build('p_cap', 'inst3', ctx),
    ]);
    expect(peak).toBeLessThanOrEqual(DECODE_CONCURRENCY);
    expect(peak).toBeGreaterThanOrEqual(2);
  });

  it('cancels unwanted in-flight instrument loads on song switch without calling engine.addSampler and upgrades priority on ensure(..., 0)', async () => {
    const initial: Record<string, ArrayBuffer> = {
      '/packs/p_cancel/files/a0.flac': new Uint8Array([1]).buffer,
      '/packs/p_cancel/files/a1.flac': new Uint8Array([2]).buffer,
      '/packs/p_cancel/files/b0.flac': new Uint8Array([3]).buffer,
    };
    const { cachesMock } = mockCaches(initial);
    vi.stubGlobal('caches', cachesMock);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const isA = url.endsWith('/songA');
        return new Response(
          JSON.stringify({
            release: 0.2,
            oneShot: false,
            velocityRange: 20,
            attack: 0.002,
            zones: isA
              ? [
                  {
                    file: 'a0.flac',
                    root: 60,
                    lo: 60,
                    hi: 60,
                    lovel: 1,
                    hivel: 127,
                    gain: 0,
                    rate: 48000,
                    start: 0,
                    end: 128,
                    loopStart: 0,
                    loopEnd: 0,
                    rr: 0,
                  },
                  {
                    file: 'a1.flac',
                    root: 61,
                    lo: 61,
                    hi: 61,
                    lovel: 1,
                    hivel: 127,
                    gain: 0,
                    rate: 48000,
                    start: 0,
                    end: 128,
                    loopStart: 0,
                    loopEnd: 0,
                    rr: 0,
                  },
                ]
              : [
                  {
                    file: 'b0.flac',
                    root: 62,
                    lo: 62,
                    hi: 62,
                    lovel: 1,
                    hivel: 127,
                    gain: 0,
                    rate: 48000,
                    start: 0,
                    end: 128,
                    loopStart: 0,
                    loopEnd: 0,
                    rr: 0,
                  },
                ],
          }),
        );
      }),
    );

    const gates: (() => void)[] = [];
    const fakeCtx = {
      sampleRate: 48000,
      decodeAudioData: () =>
        new Promise<AudioBuffer>((resolve) => {
          gates.push(() => resolve(makeAudioBuffer(128, 48000)));
        }),
    } as unknown as AudioContext;

    const prevCtx = engine.ctx;
    engine.ctx = fakeCtx;
    const addSpy = vi.spyOn(engine, 'addSampler').mockImplementation(() => undefined);
    const hasSpy = vi.spyOn(engine, 'hasSampler').mockReturnValue(false);
    try {
      const lib = new SampleLibrary();
      // Start loading songA at priority 1, then upgrade it to priority 0
      const pA = lib.ensure('p_cancel', 'songA', 1);
      const pAUpgrade = lib.ensure('p_cancel', 'songA', 0);
      expect(pAUpgrade).toBe(pA);
      await new Promise((r) => setTimeout(r, 10));

      // Switch to songB -> cancelUnwanted aborts songA immediately
      lib.cancelUnwanted(new Set(['p_cancel/songB']));
      expect(lib.state('p_cancel', 'songA')).toBeUndefined();

      const pB = lib.ensure('p_cancel', 'songB', 0);
      await new Promise((r) => setTimeout(r, 10));
      for (const release of gates) release();
      await Promise.all([pA, pB]);

      // Only songB was transferred into the engine; cancelled songA was NEVER added!
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(addSpy.mock.calls[0]?.[0].key).toBe('p_cancel/songB');
      expect(lib.state('p_cancel', 'songB')).toEqual({ state: 'ready' });
      expect(lib.state('p_cancel', 'songA')).toBeUndefined();
    } finally {
      hasSpy.mockRestore();
      addSpy.mockRestore();
      engine.ctx = prevCtx;
    }
  });
});

describe('AudioEngine impulse eviction and idle worker termination', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prunes unused impulses after FORGET_AFTER grace and cancels forget if reused', () => {
    vi.useFakeTimers();
    const eng = new AudioEngine();
    const posted: { type: string; key?: string }[] = [];
    const fakeWorker = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
      onmessage: null as ((e: MessageEvent) => void) | null,
      onerror: null as ((e: ErrorEvent) => void) | null,
    };

    // Inject fake ctx, port, and impulseWorker slot to test syncImpulses & idle timer deterministically
    eng.ctx = { sampleRate: 48000 } as unknown as AudioContext;
    const priv = eng as unknown as {
      port: { postMessage: (msg: { type: string; key?: string }) => void };
      impulseWorkers: { worker: typeof fakeWorker; pending: number }[];
      syncImpulses: (p: ReturnType<typeof newProject>) => void;
    };
    priv.port = {
      postMessage: (msg) => posted.push(msg),
    };
    const slot = { worker: fakeWorker, pending: 0 };
    priv.impulseWorkers = [slot, slot, slot];

    const projWithHall = newProject('With Hall');
    const track = newTrack('Keys', { type: 'synth', preset: 'Warm Pad' });
    track.channel.inserts.push(newPlugin('space'));
    projWithHall.tracks = [track];

    priv.syncImpulses(projWithHall);
    expect(fakeWorker.postMessage).toHaveBeenCalledTimes(1);
    const hallKey = (fakeWorker.postMessage.mock.calls[0]?.[0] as { key: string } | undefined)?.key ?? '';
    expect(hallKey).not.toBe('');

    // Remove Space Designer -> schedules forgetImpulse after 30s grace
    const projDry = {
      ...projWithHall,
      tracks: [{ ...track, channel: { ...track.channel, inserts: [] } }],
    };
    priv.syncImpulses(projDry);

    // Re-add Space Designer before 30s elapses -> cancels forget!
    vi.advanceTimersByTime(15_000);
    priv.syncImpulses(projWithHall);
    vi.advanceTimersByTime(20_000);
    expect(posted.some((m) => m.type === 'forgetImpulse')).toBe(false);

    // Remove again and wait past 30s grace -> posts forgetImpulse
    priv.syncImpulses(projDry);
    vi.advanceTimersByTime(30_001);
    expect(posted).toContainEqual({ type: 'forgetImpulse', key: hallKey });
  });

  it('prunes unused performance instruments after 30s grace and terminates idle impulse workers after 25s', () => {
    vi.useFakeTimers();
    const eng = new AudioEngine();
    const posted: { type: string; key?: string }[] = [];
    const fakeWorker = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    const priv = eng as unknown as {
      port: { postMessage: (msg: { type: string; key?: string }) => void };
      perfSent: Map<string, Set<number>>;
      prunePerformances: (p: ReturnType<typeof newProject>) => void;
      impulseWorkers: { worker: typeof fakeWorker; pending: number }[];
      scheduleImpulseIdle: () => void;
    };
    priv.port = { postMessage: (msg) => posted.push(msg) };
    priv.perfSent.set('orch/violin', new Set([0, 1]));

    const projWithPerf = newProject('Perf');
    const track = newTrack('Strings', { type: 'performance', pack: 'orch', name: 'violin' });
    projWithPerf.tracks = [track];
    const projWithoutPerf = { ...projWithPerf, tracks: [] };

    priv.prunePerformances(projWithPerf);
    priv.prunePerformances(projWithoutPerf);
    vi.advanceTimersByTime(15_000);
    // Re-add before grace expires -> cancelled!
    priv.prunePerformances(projWithPerf);
    vi.advanceTimersByTime(20_000);
    expect(posted.some((m) => m.type === 'forgetPerformance')).toBe(false);

    // Remove again and wait past 30s grace -> posts forgetPerformance and clears perfSent
    priv.prunePerformances(projWithoutPerf);
    vi.advanceTimersByTime(30_001);
    expect(posted).toContainEqual({ type: 'forgetPerformance', key: 'orch/violin' });
    expect(priv.perfSent.has('orch/violin')).toBe(false);

    // Idle impulse workers terminate after 25s with 0 pending jobs
    priv.impulseWorkers = [{ worker: fakeWorker, pending: 0 }];
    priv.scheduleImpulseIdle();
    vi.advanceTimersByTime(24_000);
    expect(fakeWorker.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_500);
    expect(fakeWorker.terminate).toHaveBeenCalledTimes(1);
    expect(priv.impulseWorkers).toHaveLength(0);
  });
});
