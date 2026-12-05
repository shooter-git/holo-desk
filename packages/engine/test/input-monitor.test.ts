import { newAudioTrack, newProject, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, compileTrack, meterTicks } from '../src/compile.ts';
import { EngineCore, type EnginePost } from '../src/core.ts';
import { INPUT_AT, INPUT_FLOATS, type InputSpec, METERS_LENGTH, type ToWorklet } from '../src/protocol.ts';

// An audio track's input: its level as it comes in, heard or not (what a take records), after the
// channels' meters; heard through the track while it's monitored, and with automatic monitoring an
// armed track's input isn't heard while the song plays back. Monitoring comes in and goes out over
// 10 ms, never at once.

const SR = 48000;
const BLOCK = 128;
/** Monitoring's fade (10 ms). */
const FADE = 480;
const NUM = 1;

/** A song of one audio track, no plugins, no sends, no buses: the mix is what the track hears. */
function song(): Project {
  const p = newProject('Input');
  p.buses = [];
  p.master.inserts = [];
  const t = { ...newAudioTrack('Vocal'), id: 'trk_v' };
  t.channel.sends = [];
  p.tracks = [t];
  return p;
}

function engine(meters: SharedArrayBuffer | null = null, post: EnginePost = () => {}): EngineCore {
  const p = song();
  const core = new EngineCore(SR, (m, transfer) => {
    if (m.type === 'error') throw new Error(m.message);
    post(m, transfer);
  });
  const segments = compileTempo(p, SR);
  core.receive({ type: 'init', ring: null, meters, transport: null });
  core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
  core.receive({ type: 'graph', graph: compileGraph(p, () => NUM, segments) });
  core.receive({
    type: 'sequence',
    num: NUM,
    events: compileTrack(p.tracks[0] as Project['tracks'][number], segments),
  });
  return core;
}

const spec = (over: Partial<InputSpec>): InputSpec => ({
  num: NUM,
  input: 0,
  channels: 1,
  monitor: false,
  record: false,
  ...over,
});
const inputs = (...tracks: InputSpec[]): ToWorklet => ({ type: 'inputs', tracks });

/** A steady input (a constant: what's heard of it is how much is heard). */
const DC = 0.5;

/** `blocks` blocks played from the input, the messages at each sent before it: the mix's left channel. */
function play(core: EngineCore, blocks: number, at: Record<number, ToWorklet[]> = {}, level = DC): Float32Array {
  const out = new Float32Array(blocks * BLOCK);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  const input = new Float32Array(BLOCK).fill(level);
  for (let b = 0; b < blocks; b++) {
    for (const m of at[b] ?? []) core.receive(m);
    core.process(l, r, [input], b * BLOCK);
    out.set(l, b * BLOCK);
  }
  return out;
}

const loudest = (a: Float32Array, from = 0, to = a.length) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(a[i] as number));
  return p;
};

describe('an audio track’s input', () => {
  it('shows its level after the meters while it’s armed, heard or not', () => {
    const shared = new SharedArrayBuffer(METERS_LENGTH * 4);
    const m = new Float32Array(shared);
    const core = engine(shared);
    const out = play(core, 20, { 0: [inputs(spec({ record: true }))] });
    // armed, not monitored: nothing heard, and its level there all the same
    expect(loudest(out)).toBe(0);
    const at = INPUT_AT + NUM * INPUT_FLOATS;
    expect(m[at]).toBeCloseTo(DC, 6);
    expect(m[at + 1]).toBeCloseTo(DC, 6);
    // (the channel's own meter: what it plays, nothing)
    expect(m[NUM * 4]).toBe(0);
    // no longer listening: its level goes at once
    play(core, 1, { 0: [inputs()] });
    expect(m[at]).toBe(0);
    expect(m[at + 1]).toBe(0);
  });

  it('is heard through the track while it’s monitored, coming in over 10 ms', () => {
    const core = engine();
    const out = play(core, 20, { 0: [inputs(spec({ monitor: true }))] });
    const heard = out[out.length - 1] as number;
    expect(heard).toBeGreaterThan(0.1);
    // in over the fade: rising a step at a time, never a jump
    for (let i = 1; i < FADE + 10; i++) {
      expect((out[i] as number) - (out[i - 1] as number)).toBeLessThanOrEqual(heard / FADE + 1e-6);
      expect(out[i] as number).toBeGreaterThanOrEqual(out[i - 1] as number);
    }
    expect(out[FADE / 2] as number).toBeLessThan(heard * 0.6);
    expect(out[FADE + 5] as number).toBeCloseTo(heard, 6);
  });

  it('goes out over 10 ms when monitoring is switched off', () => {
    const core = engine();
    const out = play(core, 30, {
      0: [inputs(spec({ monitor: true }))],
      10: [inputs(spec({ monitor: false, record: true }))],
    });
    const from = 10 * BLOCK;
    const heard = out[from - 1] as number;
    for (let i = from; i < from + FADE + 10; i++)
      expect((out[i - 1] as number) - (out[i] as number)).toBeLessThanOrEqual(heard / FADE + 1e-6);
    expect(loudest(out, from + FADE + 1)).toBe(0);
  });

  describe('with automatic monitoring', () => {
    const armed = spec({ monitor: true, record: true, auto: true });

    it('isn’t heard on an armed track while the song plays back, and is again once it stops', () => {
      const core = engine();
      const out = play(core, 60, {
        0: [inputs(armed)],
        10: [{ type: 'play', frame: 0, record: false, countIn: 0 }],
        30: [{ type: 'stop' }],
      });
      const heard = out[10 * BLOCK - 1] as number;
      expect(heard).toBeGreaterThan(0.1);
      // playing back: out over the fade, then nothing
      expect(loudest(out, 10 * BLOCK + FADE + 1, 30 * BLOCK)).toBe(0);
      // stopped again: back (the transport's own fade aside, nothing here to fade)
      expect(out[out.length - 1] as number).toBeCloseTo(heard, 6);
    });

    it('is heard while recording, and from a punch in on', () => {
      const core = engine();
      const out = play(core, 60, {
        0: [inputs(armed)],
        10: [{ type: 'play', frame: 0, record: true, countIn: 0 }],
        30: [{ type: 'stop' }],
        35: [{ type: 'play', frame: 0, record: false, countIn: 0 }],
        45: [{ type: 'record', on: true }],
      });
      const heard = out[10 * BLOCK - 1] as number;
      for (let i = 10 * BLOCK; i < 30 * BLOCK; i++) expect(out[i] as number).toBeCloseTo(heard, 6);
      // playing back before the punch: not heard; recording from it: heard
      expect(loudest(out, 35 * BLOCK + FADE + 1, 45 * BLOCK)).toBe(0);
      expect(out[out.length - 1] as number).toBeCloseTo(heard, 6);
    });

    it('leaves a monitored track that isn’t armed heard while the song plays (playing along)', () => {
      const core = engine();
      const out = play(core, 30, {
        0: [inputs(spec({ monitor: true, auto: true }))],
        10: [{ type: 'play', frame: 0, record: false, countIn: 0 }],
      });
      const heard = out[10 * BLOCK - 1] as number;
      for (let i = 10 * BLOCK; i < out.length; i++) expect(out[i] as number).toBeCloseTo(heard, 6);
    });

    it('off, leaves an armed track’s monitored input heard while the song plays back', () => {
      const core = engine();
      const out = play(core, 30, {
        0: [inputs(spec({ monitor: true, record: true, auto: false }))],
        10: [{ type: 'play', frame: 0, record: false, countIn: 0 }],
      });
      const heard = out[10 * BLOCK - 1] as number;
      for (let i = 10 * BLOCK; i < out.length; i++) expect(out[i] as number).toBeCloseTo(heard, 6);
    });
  });

  it('sends its level with the meters by message only while a track listens to the input', () => {
    const sent: number[] = [];
    const core = engine(null, (m) => {
      if (m.type === 'state') sent.push(m.meters.length);
    });
    play(core, 16);
    play(core, 16, { 0: [inputs(spec({ record: true }))] });
    play(core, 16, { 0: [inputs()] });
    expect(sent).toEqual([INPUT_AT, INPUT_AT, METERS_LENGTH, METERS_LENGTH, INPUT_AT, INPUT_AT]);
  });
});
