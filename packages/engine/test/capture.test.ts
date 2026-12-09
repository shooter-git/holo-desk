import { newAudioTrack, newPlugin, newProject, newRegion, PPQ } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { AHEAD_BLOCK, aheadControl, aheadData, aheadRoom } from '../src/ahead.ts';
import { compileClips, compileGraph, compileTempo, meterTicks } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import type { FromWorklet, ToWorklet } from '../src/protocol.ts';

type RecordedMsg = Extract<FromWorklet, { type: 'recorded' }>;

function runBlocks(
  core: EngineCore,
  blocks: number,
  blockSize: number,
  inputAt: (frame: number) => Float32Array[],
): { outL: Float32Array; outR: Float32Array } {
  const outL = new Float32Array(blocks * blockSize);
  const outR = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let b = 0; b < blocks; b++) {
    const frame = b * blockSize;
    core.process(bL, bR, inputAt(frame), frame);
    outL.set(bL, frame);
    outR.set(bR, frame);
  }
  return { outL, outR };
}

describe('zero-allocation AudioWorklet capture pool', () => {
  it('reuses recycled capture buffers across multi-second mono & stereo takes with exact sample fidelity', () => {
    const sr = 1024; // 1 second = 8 blocks of 128 frames
    const received: RecordedMsg[] = [];
    const transfers: ArrayBuffer[][] = [];
    const core = new EngineCore(sr, (msg, transfer) => {
      if (msg.type === 'recorded') {
        received.push(msg);
        transfers.push(transfer ?? []);
      }
    });

    const p = newProject('CapturePool');
    const vox = newAudioTrack('Vox');
    p.tracks = [vox];
    const segs = compileTempo(p, sr);
    core.receive({ type: 'tempo', segments: segs, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segs) });
    core.receive({
      type: 'inputs',
      tracks: [{ num: 1, input: 0, channels: 2, monitor: false, record: true }],
    });

    // Pre-warm the worklet capture pool with 6 buffers (3 stereo seconds)
    const pool = Array.from({ length: 6 }, () => new Float32Array(sr));
    const poolBuffers = new Set(pool.map((b) => b.buffer));
    core.receive({ type: 'captureRecycle', buffers: pool });

    // Start recording and feed 2.25 seconds (18 blocks of 128 = 2304 frames)
    core.receive({ type: 'play', frame: 0, record: true, countIn: 0 });
    const totalFrames = 18 * 128;
    const srcL = new Float32Array(totalFrames);
    const srcR = new Float32Array(totalFrames);
    for (let i = 0; i < totalFrames; i++) {
      srcL[i] = Math.sin(i * 0.03) * 0.75;
      srcR[i] = Math.cos(i * 0.05) * 0.5;
    }
    const inL = new Float32Array(128);
    const inR = new Float32Array(128);
    runBlocks(core, 18, 128, (frame) => {
      inL.set(srcL.subarray(frame, frame + 128));
      inR.set(srcR.subarray(frame, frame + 128));
      return [inL, inR];
    });
    core.receive({ type: 'stop' });

    // Expect 2 steady-state full chunks (1024 frames each) + 1 partial final chunk (256 frames)
    expect(received).toHaveLength(3);
    expect(received.map((m) => [m.frame, m.frames, m.channels[0]?.length, m.last])).toEqual([
      [0, 1024, 1024, false],
      [1024, 1024, 1024, false],
      [2048, 256, 256, true],
    ]);

    // Every single flushed chunk must have reused a pre-allocated buffer from our pool (zero audio-thread allocations!)
    for (let i = 0; i < received.length; i++) {
      const msg = received[i] as RecordedMsg;
      const xfer = transfers[i] as ArrayBuffer[];
      expect(msg.channels).toHaveLength(2);
      expect(xfer).toHaveLength(2);
      expect(poolBuffers.has(msg.channels[0]?.buffer as ArrayBuffer)).toBe(true);
      expect(poolBuffers.has(msg.channels[1]?.buffer as ArrayBuffer)).toBe(true);
      expect(xfer[0]).toBe(msg.channels[0]?.buffer);
      expect(xfer[1]).toBe(msg.channels[1]?.buffer);
    }

    // Reconstruct the full stereo take and verify bit-exact equality with the input signal
    const gotL = new Float32Array(totalFrames);
    const gotR = new Float32Array(totalFrames);
    let offset = 0;
    for (const msg of received) {
      gotL.set(msg.channels[0] as Float32Array, offset);
      gotR.set(msg.channels[1] as Float32Array, offset);
      offset += msg.frames ?? msg.channels[0]?.length ?? 0;
    }
    expect(Buffer.from(gotL.buffer).equals(Buffer.from(srcL.buffer))).toBe(true);
    expect(Buffer.from(gotR.buffer).equals(Buffer.from(srcR.buffer))).toBe(true);
  });

  it('returns buffers directly to the pool on empty final flush and ignores invalid recycled buffers', () => {
    const sr = 512;
    const received: RecordedMsg[] = [];
    const core = new EngineCore(sr, (msg) => {
      if (msg.type === 'recorded') received.push(msg);
    });

    const p = newProject('EmptyFlush');
    const vox = newAudioTrack('Vox');
    p.tracks = [vox];
    const segs = compileTempo(p, sr);
    core.receive({ type: 'tempo', segments: segs, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segs) });
    core.receive({
      type: 'inputs',
      tracks: [{ num: 1, input: 0, channels: 1, monitor: false, record: true }],
    });

    const valid = new Float32Array(sr);
    const wrongLen = new Float32Array(sr / 2);
    const subView = new Float32Array(sr * 2).subarray(0, sr);
    core.receive({ type: 'captureRecycle', buffers: [wrongLen, subView, valid] });

    // Start & stop immediately without processing any blocks: fill === 0 -> returns `valid` to pool
    core.receive({ type: 'play', frame: 0, record: true, countIn: 0 });
    core.receive({ type: 'stop' });
    expect(received).toHaveLength(1);
    expect(received[0]?.channels).toEqual([]);
    expect(received[0]?.frames).toBe(0);
    expect(received[0]?.last).toBe(true);

    // Next take should still receive the returned `valid` buffer!
    core.receive({ type: 'play', frame: 0, record: true, countIn: 0 });
    const inBuf = new Float32Array(128).fill(0.42);
    runBlocks(core, 1, 128, () => [inBuf]);
    core.receive({ type: 'stop' });
    expect(received).toHaveLength(2);
    expect(received[1]?.channels[0]?.buffer).toBe(valid.buffer);
    expect(received[1]?.frames).toBe(128);
    expect(received[1]?.channels[0]?.[0]).toBeCloseTo(0.42, 6);
  });
});

describe('non-monitored armed audio track in render-ahead split mode', () => {
  function setupSplit(monitor: boolean) {
    const sr = 48000;
    const p = newProject('SplitArmed');
    p.tempo = [{ tick: 0, bpm: 120 }];
    const track = newAudioTrack('Vocal');
    // Put an EQ (+6 dB output) on the track so insert execution is directly observable on audio & via call count
    track.channel.inserts = [newPlugin('eq', { output: 6 })];
    // Existing clip on the track played by the worker
    const region = newRegion(0, PPQ * 4, 'Existing');
    region.audio = { file: 'clip1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
    track.regions = [region];
    p.tracks = [track];

    const segs = compileTempo(p, sr);
    const graph = compileGraph(p, () => 1, segs);
    const clips = compileClips(track, segs, sr);
    const clipData = new Float32Array(sr);
    for (let i = 0; i < sr; i++) clipData[i] = 0.2;

    const edges = aheadRoom(16);
    const control = aheadControl();
    const data = aheadData(edges);
    const recorded: RecordedMsg[] = [];

    const worker = new EngineCore(sr, () => undefined);
    const live = new EngineCore(sr, (msg) => {
      if (msg.type === 'recorded') recorded.push(msg);
    });
    worker.rest = true;
    live.rest = true;

    worker.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges, workers: 1, self: 0 },
    });
    live.receive({
      type: 'init',
      ring: null,
      meters: null,
      transport: null,
      ahead: { control, data, edges, workers: 1, self: -1 },
    });

    // Worker 0 owns track 1; audio thread (-1) owns master (0) and holds a ROLE_TWIN for track 1
    const owners = [-1, 0];
    const msgs: ToWorklet[] = [
      { type: 'tempo', segments: segs, ppq: PPQ, ...meterTicks(p) },
      { type: 'graph', graph },
      { type: 'ahead', owners },
      { type: 'audio', key: 'clip1', channels: [clipData] },
      { type: 'clips', num: 1, clips },
      { type: 'inputs', tracks: [{ num: 1, input: 0, channels: 1, monitor, record: true }] },
      { type: 'play', frame: 0, record: true, countIn: 0 },
    ];
    for (const m of msgs) {
      worker.receive(m);
      live.receive(m);
    }

    // Instrument the twin track's insert effect to count real-time process() invocations
    const twinTrack = (
      live as unknown as {
        tracks: Map<number, { ran: boolean; inserts: { effect: { process: (...args: unknown[]) => void } }[] }>;
      }
    ).tracks.get(1);
    let twinInsertCalls = 0;
    const fx = twinTrack?.inserts[0]?.effect;
    if (fx) {
      const orig = fx.process.bind(fx);
      fx.process = (...args: unknown[]) => {
        twinInsertCalls++;
        orig(...args);
      };
    }

    const blocks = 6;
    const inSignal = new Float32Array(blocks * AHEAD_BLOCK);
    for (let i = 0; i < inSignal.length; i++) inSignal[i] = 0.15;

    const wL = new Float32Array(AHEAD_BLOCK);
    const wR = new Float32Array(AHEAD_BLOCK);
    const outL = new Float32Array(blocks * AHEAD_BLOCK);
    const outR = new Float32Array(blocks * AHEAD_BLOCK);
    const bL = new Float32Array(AHEAD_BLOCK);
    const bR = new Float32Array(AHEAD_BLOCK);
    const inBlock = new Float32Array(AHEAD_BLOCK);

    for (let k = 0; k < blocks; k++) {
      worker.aheadBlock(k);
      worker.process(wL, wR, undefined, k * AHEAD_BLOCK);
      live.aheadBlock(k);
      inBlock.set(inSignal.subarray(k * AHEAD_BLOCK, (k + 1) * AHEAD_BLOCK));
      live.process(bL, bR, [inBlock], k * AHEAD_BLOCK);
      outL.set(bL, k * AHEAD_BLOCK);
      outR.set(bR, k * AHEAD_BLOCK);
    }

    worker.receive({ type: 'stop' });
    live.receive({ type: 'stop' });

    return { outL, outR, recorded, inSignal, twinRan: twinTrack?.ran ?? false, twinInsertCalls, blocks };
  }

  it('captures exact input audio WITHOUT waking the twin or running inserts when monitor is false', () => {
    const res = setupSplit(false);
    // Twin never woke up and its insert plugin chain never ran!
    expect(res.twinRan).toBe(false);
    expect(res.twinInsertCalls).toBe(0);
    // Input audio was still captured bit-exact
    expect(res.recorded).toHaveLength(1);
    expect(res.recorded[0]?.frames).toBe(res.inSignal.length);
    expect(
      Buffer.from(res.recorded[0]?.channels[0]?.buffer ?? new ArrayBuffer(0))
        .subarray(0, res.inSignal.byteLength)
        .equals(Buffer.from(res.inSignal.buffer)),
    ).toBe(true);
    // Existing clip played by the worker (+6 dB gain -> ~0.4) is still audible at master, with NO monitored input added
    const steady = res.outL[res.outL.length - 1] as number;
    expect(steady).toBeCloseTo(0.2 * 10 ** (6 / 20), 3);
  });

  it('wakes the twin, runs inserts, and mixes monitored input when monitor is true', () => {
    const res = setupSplit(true);
    expect(res.twinRan).toBe(true);
    expect(res.twinInsertCalls).toBe(res.blocks);
    // Captured raw input is still exact
    expect(res.recorded).toHaveLength(1);
    expect(res.recorded[0]?.frames).toBe(res.inSignal.length);
    // Output has BOTH the worker's existing clip (0.2) AND the twin's monitored input (0.15), each through +6 dB gain
    const steady = res.outL[res.outL.length - 1] as number;
    expect(steady).toBeCloseTo((0.2 + 0.15) * 10 ** (6 / 20), 3);
  });
});
