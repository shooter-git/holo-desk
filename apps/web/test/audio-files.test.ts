import { decodeWav, encodeWav } from '@holo/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioFiles, computePeaks, PEAK_STEP, peaksFromBytes, peaksToBytes, Turns } from '../src/audio/files.ts';
import { TakeRecorder } from '../src/audio/recorder.ts';

/** A decoder that counts: how many files it has decoded, and how many at once. */
function decoder(rate = 48000, frames = 4800) {
  const state = { calls: 0, atOnce: 0, most: 0 };
  const ctx = {
    sampleRate: rate,
    async decodeAudioData(_bytes: ArrayBuffer) {
      state.calls++;
      state.most = Math.max(state.most, ++state.atOnce);
      await new Promise((done) => setTimeout(done, 15));
      state.atOnce--;
      const left = Float32Array.from({ length: frames }, (_, i) => Math.sin(i / 20));
      const right = Float32Array.from({ length: frames }, (_, i) => Math.cos(i / 20) * 0.5);
      return {
        numberOfChannels: 2,
        sampleRate: rate,
        duration: frames / rate,
        getChannelData: (c: number) => (c === 0 ? left : right),
      } as unknown as AudioBuffer;
    },
  };
  return { state, ctx: ctx as unknown as BaseAudioContext };
}

describe('jobs as many at a time as their weights allow', () => {
  const job = (weight: number, log: { now: number; most: number; done: number[] }, i: number) => async () => {
    log.now += weight;
    log.most = Math.max(log.most, log.now);
    await new Promise((ok) => setTimeout(ok, 5));
    log.now -= weight;
    log.done.push(i);
  };

  it('never runs more than there is room for, and runs them all in turn', async () => {
    const turns = new Turns(10);
    const log = { now: 0, most: 0, done: [] as number[] };
    await Promise.all([4, 4, 4, 1, 1, 9, 2].map((w, i) => turns.run(job(w, log, i), w)));
    expect(log.most).toBeLessThanOrEqual(10);
    expect(log.done).toHaveLength(7);
    // (in the order they came: the light ones don't jump the heavy one's place)
    expect(log.done.indexOf(5)).toBeLessThan(log.done.indexOf(6));
  });

  it('lets one job through however heavy it is, alone', async () => {
    const turns = new Turns(10);
    const log = { now: 0, most: 0, done: [] as number[] };
    await Promise.all([50, 3, 60].map((w, i) => turns.run(job(w, log, i), w)));
    expect(log.most).toBe(60);
    expect(log.done).toEqual([0, 1, 2]);
  });

  it('goes on after a job that fails', async () => {
    const turns = new Turns(1);
    await expect(turns.run(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await turns.run(async () => 3)).toBe(3);
  });

  it('cancels queued jobs immediately via AbortSignal and unblocks jobs behind them', async () => {
    const turns = new Turns(10);
    let releaseFirst!: () => void;
    const first = turns.run(
      () =>
        new Promise<string>((r) => {
          releaseFirst = () => r('first');
        }),
      6,
    );
    const ac = new AbortController();
    const ranCancelled = vi.fn(async () => 'cancelled');
    // Heavy queued job (weight 9) blocks the light job (weight 3) behind it until aborted
    const queued = turns.run(ranCancelled, 9, ac.signal);
    const light = turns.run(async () => 'light', 3);

    ac.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(ranCancelled).not.toHaveBeenCalled();
    // Light job (weight 3) now fits alongside first (weight 6) immediately!
    expect(await light).toBe('light');

    releaseFirst();
    expect(await first).toBe('first');

    // Pre-aborted signal rejects immediately without running the job
    const ranPre = vi.fn(async () => 'pre');
    await expect(turns.run(ranPre, 1, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(ranPre).not.toHaveBeenCalled();
  });
});

describe("a file's peaks, kept on the device", () => {
  it('come back from their bytes as they went in', () => {
    const peaks = {
      step: 256,
      rate: 44100,
      min: new Float32Array([-0.5, -0.25, 0]),
      max: new Float32Array([0.5, 1, 0.125]),
    };
    expect(peaksFromBytes(peaksToBytes(peaks))).toEqual(peaks);
  });

  it("are not made of bytes that aren't peaks", () => {
    expect(peaksFromBytes(new ArrayBuffer(8))).toBeNull();
    expect(peaksFromBytes(new Float32Array([256, 48000, 5, 0, 0]).buffer)).toBeNull();
    expect(peaksFromBytes(new Float32Array([0, 48000, 1, 0, 0]).buffer)).toBeNull();
  });
});

describe('audio files for the engine and the screen', () => {
  afterEach(() => vi.unstubAllGlobals());
  const served = () => vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(64)));
  const file = (id: string, seconds: number) => ({ id, name: id, seconds, rate: 48000, channels: 2 });
  const each = (n: number) => Array.from({ length: n }, (_, i) => `aud_${i}`);

  it('decodes a file once for its waveform and its clips together', async () => {
    served();
    const files = new AudioFiles();
    const { state, ctx } = decoder();
    // the screen asks for the peaks as the engine asks for two clips of the same file
    files.ensurePeaks('prj_a', 'aud_one', ctx);
    const [a, b] = await Promise.all([
      files.load('prj_a', { file: 'aud_one', stretch: 1 }, ctx),
      files.load('prj_a', { file: 'aud_one', stretch: 1 }, ctx),
    ]);
    expect(state.calls).toBe(1);
    expect(files.peaks.get('aud_one')?.rate).toBe(48000);
    expect(a).toHaveLength(2);
    // each asker has its own copy to hand on
    expect(a[0]).not.toBe(b[0]);
    expect(Array.from((a[0] as Float32Array).subarray(0, 4))).toEqual(
      Array.from((b[0] as Float32Array).subarray(0, 4)),
    );
  });

  it('decodes long takes a few at a time and short clips together, by how long the song says they are', async () => {
    served();
    // nine four-minute stereo takes: two at a time
    const long = new AudioFiles();
    long.know(each(9).map((id) => file(id, 240)));
    const a = decoder();
    await Promise.all(each(9).map((id) => long.load('prj_a', { file: id, stretch: 1 }, a.ctx)));
    expect(a.state.calls).toBe(9);
    expect(a.state.most).toBe(2);
    // nine ten-second clips: all at once
    const short = new AudioFiles();
    short.know(each(9).map((id) => file(id, 10)));
    const b = decoder();
    await Promise.all(each(9).map((id) => short.load('prj_a', { file: id, stretch: 1 }, b.ctx)));
    expect(b.state.most).toBe(9);
    // files whose length isn't known: one at a time
    const unknown = new AudioFiles();
    const c = decoder();
    await Promise.all(each(4).map((id) => unknown.load('prj_a', { file: id, stretch: 1 }, c.ctx)));
    expect(c.state.most).toBe(1);
  });

  it('copies straight into shared memory when every engine reads the one copy', async () => {
    served();
    const files = new AudioFiles();
    const { ctx } = decoder();
    const shared = await files.load('prj_a', { file: 'aud_one', stretch: 1 }, ctx, true);
    const own = await files.load('prj_a', { file: 'aud_one', stretch: 1 }, ctx);
    expect(shared[0]?.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(own[0]?.buffer).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(shared[1] as Float32Array)).toEqual(Array.from(own[1] as Float32Array));
  });

  it('says so when a file is missing, and tries again when asked again', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    const files = new AudioFiles();
    const { state, ctx } = decoder();
    await expect(files.load('prj_a', { file: 'aud_gone', stretch: 1 }, ctx)).rejects.toThrow(
      'Missing audio file aud_gone',
    );
    served();
    await files.load('prj_a', { file: 'aud_gone', stretch: 1 }, ctx);
    expect(state.calls).toBe(1);
  });

  it('peaksFromBytes uses zero-copy views over the same ArrayBuffer', () => {
    const bytes = peaksToBytes({
      step: 256,
      rate: 48000,
      min: new Float32Array([-0.25, -0.5]),
      max: new Float32Array([0.25, 0.75]),
    });
    const peaks = peaksFromBytes(bytes);
    expect(peaks).not.toBeNull();
    expect(peaks?.min.buffer).toBe(bytes);
    expect(peaks?.max.buffer).toBe(bytes);
  });

  it('seed() hands off decoded PCM without re-decoding, zero-copy for SAB, and is one-shot', async () => {
    const fetchSpy = vi.fn(async () => new Response(new ArrayBuffer(64)));
    vi.stubGlobal('fetch', fetchSpy);
    const files = new AudioFiles();
    const { state, ctx } = decoder(48000);
    let notified = 0;
    const unsub = files.subscribe(() => notified++);

    const sabL = new Float32Array(new SharedArrayBuffer(512 * 4));
    const sabR = new Float32Array(new SharedArrayBuffer(512 * 4));
    for (let i = 0; i < 512; i++) {
      sabL[i] = Math.sin(i / 10);
      sabR[i] = -Math.cos(i / 10);
    }
    files.seed('prj_a', 'aud_seed', [sabL, sabR], 48000);
    expect(notified).toBe(1);
    expect(files.peaks.get('aud_seed')?.min.length).toBe(2);

    // First load at matching sample rate consumes the one-shot seed zero-copy (no fetch, no decode)
    const loaded = await files.load('prj_a', { file: 'aud_seed', stretch: 1 }, ctx, true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(state.calls).toBe(0);
    expect(loaded[0]).toBe(sabL);
    expect(loaded[1]).toBe(sabR);

    // Second load falls back to decode since the handoff was consumed
    await files.load('prj_a', { file: 'aud_seed', stretch: 1 }, ctx, true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(state.calls).toBe(1);
    unsub();
  });

  it('seed() falls back to decode when ctx.sampleRate differs', async () => {
    served();
    const files = new AudioFiles();
    const { state, ctx } = decoder(44100);
    files.seed('prj_a', 'aud_mismatch', [new Float32Array([0.1, 0.2])], 48000);
    await files.load('prj_a', { file: 'aud_mismatch', stretch: 1 }, ctx);
    expect(state.calls).toBe(1);
  });

  it('upload() seeds already-decoded channels so immediate load() skips re-decoding', async () => {
    const wavBytes = encodeWav([new Float32Array([0.25, -0.5, 0.75, 0])], 48000, 'float32');
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ id: 'aud_up', seconds: 0.1, rate: 48000, channels: 2 })),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const files = new AudioFiles();
    const { state, ctx } = decoder(48000, 1024);

    const file = await files.upload('prj_a', new Blob([wavBytes], { type: 'audio/wav' }), 'take.wav', ctx);
    expect(file.id).toBe('aud_up');
    expect(state.calls).toBe(1);
    expect(files.peaks.has('aud_up')).toBe(true);

    // Immediate load() reuses the uploaded decode instead of decoding a second time
    const channels = await files.load('prj_a', { file: 'aud_up', stretch: 1 }, ctx);
    expect(state.calls).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(channels).toHaveLength(2);
    expect(channels[0]?.length).toBe(1024);
  });

  it('memoizes caches.open across repeated loads and peak writes', async () => {
    const store = new Map<string, Response>();
    let opens = 0;
    const cache: Cache = {
      match: async (req) => store.get(String(req))?.clone(),
      put: async (req, res) => {
        store.set(String(req), res.clone());
      },
      delete: async (req) => store.delete(String(req)),
      keys: async () => [],
      add: async () => undefined,
      addAll: async () => undefined,
      matchAll: async () => [],
    };
    vi.stubGlobal('caches', {
      open: async () => {
        opens++;
        return cache;
      },
      delete: async () => false,
      has: async () => true,
      keys: async () => [],
      match: async () => undefined,
    });
    served();
    const files = new AudioFiles();
    const { ctx } = decoder();
    await Promise.all([
      files.load('prj_a', { file: 'aud_1', stretch: 1 }, ctx),
      files.load('prj_a', { file: 'aud_2', stretch: 1 }, ctx),
      files.load('prj_a', { file: 'aud_3', stretch: 1 }, ctx),
    ]);
    expect(opens).toBe(1);
  });

  it('prune() evicts old songs peaks/sizes/seeds and cancels queued decodes for closed songs', async () => {
    served();
    const files = new AudioFiles();
    // Gate the first decode so queued decodes for prj_old stay waiting in Turns
    let releaseFirst!: () => void;
    let calls = 0;
    const ctx = {
      sampleRate: 48000,
      async decodeAudioData() {
        const n = ++calls;
        if (n === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        const ch = new Float32Array(256);
        return {
          numberOfChannels: 1,
          sampleRate: 48000,
          duration: 256 / 48000,
          getChannelData: () => ch,
        } as unknown as AudioBuffer;
      },
    } as unknown as BaseAudioContext;

    files.seed('prj_old', 'aud_old_seed', [new Float32Array(256)], 48000);
    files.seed('prj_new', 'aud_keep', [new Float32Array(256)], 48000);
    files.know([file('aud_old_1', 600), file('aud_old_2', 600), file('aud_keep', 10)]);

    const first = files.load('prj_old', { file: 'aud_old_1', stretch: 1 }, ctx);
    const queued = files.load('prj_old', { file: 'aud_old_2', stretch: 1 }, ctx);
    // Allow first job to enter decodeAudioData
    await new Promise((r) => setTimeout(r, 10));

    // Switch to prj_new: prj_old's queued decode cancels immediately and old peaks/seeds are evicted
    files.prune('prj_new', new Set(['aud_keep']));
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(files.peaks.has('aud_old_seed')).toBe(false);
    expect(files.peaks.has('aud_keep')).toBe(true);

    // Release in-flight decode; it also aborts before storing peaks for the closed song
    releaseFirst();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(files.peaks.has('aud_old_1')).toBe(false);
    expect(calls).toBe(1);
  });
});

describe('TakeRecorder (streaming WAV + incremental peaks + SAB assembly)', () => {
  it('assembles byte-identical mono and stereo WAVs and bit-identical peaks across arbitrary chunk sizes', async () => {
    const sr = 48000;
    const total = 1000; // non-multiple of PEAK_STEP (256)
    const fullL = Float32Array.from({ length: total }, (_, i) => Math.sin(i / 17) * 0.8);
    const fullR = Float32Array.from({ length: total }, (_, i) => Math.cos(i / 23) * 0.6);

    // Stereo with shared=true across uneven chunk sizes (128, 100, 256, 300, 216)
    const recStereo = new TakeRecorder(sr, true, true);
    const sizes = [128, 100, 256, 300, 216];
    let at = 0;
    for (const sz of sizes) {
      recStereo.push(fullL.slice(at, at + sz), fullR.slice(at, at + sz));
      at += sz;
    }
    const stereoOut = await recStereo.finish();
    expect(stereoOut.frames).toBe(total);
    expect(stereoOut.sr).toBe(sr);
    expect(stereoOut.channels).toHaveLength(2);
    expect(stereoOut.channels[0]?.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(stereoOut.channels[1]?.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(Array.from(stereoOut.channels[0] as Float32Array)).toEqual(Array.from(fullL));
    expect(Array.from(stereoOut.channels[1] as Float32Array)).toEqual(Array.from(fullR));

    // WAV Blob bytes match encodeWav() byte-for-byte
    const wavBytes = new Uint8Array(await stereoOut.wav.arrayBuffer());
    const expectedWav = encodeWav([fullL, fullR], sr, 'float32');
    expect(Buffer.from(wavBytes).equals(Buffer.from(expectedWav))).toBe(true);
    const decoded = decodeWav(wavBytes);
    expect(decoded.rate).toBe(sr);
    expect(Array.from(decoded.channels[0] as Float32Array)).toEqual(Array.from(fullL));

    // Incremental peaks match computePeaks() identically
    const expectedPeaks = computePeaks([fullL, fullR], sr, PEAK_STEP);
    expect(stereoOut.peaks.step).toBe(PEAK_STEP);
    expect(stereoOut.peaks.rate).toBe(sr);
    expect(Array.from(stereoOut.peaks.min)).toEqual(Array.from(expectedPeaks.min));
    expect(Array.from(stereoOut.peaks.max)).toEqual(Array.from(expectedPeaks.max));

    // Mono with shared=false and exact multiple of PEAK_STEP (512 frames)
    const recMono = new TakeRecorder(sr, false, false);
    recMono.push(fullL.slice(0, 128), null);
    recMono.push(fullL.slice(128, 512), null);
    const monoOut = await recMono.finish();
    expect(monoOut.frames).toBe(512);
    expect(monoOut.channels).toHaveLength(1);
    expect(monoOut.channels[0]?.buffer).toBeInstanceOf(ArrayBuffer);
    const monoWav = new Uint8Array(await monoOut.wav.arrayBuffer());
    expect(Buffer.from(monoWav).equals(Buffer.from(encodeWav([fullL.slice(0, 512)], sr, 'float32')))).toBe(true);
    const expectedMonoPeaks = computePeaks([fullL.slice(0, 512)], sr, PEAK_STEP);
    expect(Array.from(monoOut.peaks.min)).toEqual(Array.from(expectedMonoPeaks.min));
    expect(Array.from(monoOut.peaks.max)).toEqual(Array.from(expectedMonoPeaks.max));
  });

  it('handles 0-frame recording and rejects finish() after dispose()', async () => {
    const empty = new TakeRecorder(48000, false, false);
    const out = await empty.finish();
    expect(out.frames).toBe(0);
    expect(out.peaks.min.length).toBe(0);
    expect((await out.wav.arrayBuffer()).byteLength).toBe(44);

    const cancelled = new TakeRecorder(48000, true, false);
    cancelled.push(new Float32Array(128), new Float32Array(128));
    cancelled.dispose();
    await expect(cancelled.finish()).rejects.toThrow('Recorder was disposed');
  });
});
