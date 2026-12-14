/**
 * A hand on an automated control (`touch`): the setting as set is heard in place of the lane while
 * it's held, and the lane takes over again when it's let go. Renders play Touch, Latch and Write
 * lanes as Read, to the sample.
 */
import {
  type AutomationLane,
  type AutomationMode,
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, compileTrack, meterTicks, mixChanges } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import type { GraphSpec, ToWorklet } from '../src/protocol.ts';

const SR = 48000;
const BLOCK = 128;
const BAR = PPQ * 4;

/** One track holding a chord the whole time, its lanes as given, into a bus by a pre-fader send. */
function song(lanes: AutomationLane[], opts: { gain?: boolean; send?: boolean } = {}): Project {
  const p = newProject('Touch');
  p.tempo = [{ tick: 0, bpm: 120 }];
  p.master.inserts = [];
  const bus = newBus('Room');
  bus.channel.inserts = [];
  p.buses = opts.send ? [bus] : [];
  const t = newTrack('Organ', { type: 'synth', preset: 'Tonewheel Jazz' });
  t.regions = [
    { ...newRegion(0, BAR * 16), notes: [48, 55, 60, 64].map((n) => ({ t: 0, d: BAR * 16, p: n, v: 100 })) },
  ];
  t.channel.volume = 0;
  t.channel.pan = 0;
  if (opts.gain) {
    const g = newPlugin('gain');
    g.id = 'fx_gain';
    t.channel.inserts = [g];
  } else t.channel.inserts = [];
  if (opts.send) {
    // (the fader at the bottom: only the send is heard)
    t.channel.volume = -144;
    t.channel.sends = [{ bus: bus.id, level: 0, pre: true }];
  }
  t.channel.automation = lanes;
  p.tracks = [t];
  return p;
}

const flat = (param: string, value: number, mode: AutomationMode = 'read'): AutomationLane => ({
  param,
  mode,
  points: [
    [0, value],
    [BAR * 16, value],
  ],
});

interface Run {
  core: EngineCore;
  num: number;
  graph: GraphSpec;
  nums: (id: string) => number;
  segments: ReturnType<typeof compileTempo>;
}

function start(p: Project): Run {
  const ids = new Map<string, number>();
  const nums = (id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id) as number;
  };
  const segments = compileTempo(p, SR);
  const core = new EngineCore(SR, (m) => {
    if (m.type === 'error') throw new Error(m.message);
  });
  const graph = compileGraph(p, nums, segments);
  const messages: ToWorklet[] = [
    { type: 'init', ring: null, meters: null, transport: null },
    { type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) },
    { type: 'graph', graph },
    ...p.tracks.map((t): ToWorklet => ({ type: 'sequence', num: nums(t.id), events: compileTrack(t, segments) })),
    { type: 'play', frame: 0, record: false, countIn: 0 },
  ];
  for (const m of messages) core.receive(m);
  return { core, num: nums((p.tracks[0] as Track).id), graph, nums, segments };
}

/** Blocks played, with what's said before some of them: the left and right channels. */
function play(run: Run, blocks: number, say: Map<number, ToWorklet[]> = new Map()): [Float32Array, Float32Array] {
  const L = new Float32Array(blocks * BLOCK);
  const R = new Float32Array(blocks * BLOCK);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  for (let k = 0; k < blocks; k++) {
    for (const m of say.get(k) ?? []) run.core.receive(m);
    run.core.process(l, r, undefined, k * BLOCK);
    L.set(l, k * BLOCK);
    R.set(r, k * BLOCK);
  }
  return [L, R];
}

/** The level (dB, RMS) of a stretch, in seconds. */
function level(x: Float32Array, from: number, to: number): number {
  let sum = 0;
  const a = Math.round(from * SR);
  const b = Math.round(to * SR);
  for (let i = a; i < b; i++) sum += (x[i] as number) ** 2;
  return 10 * Math.log10(sum / (b - a) + 1e-30);
}

const blockAt = (seconds: number) => Math.round((seconds * SR) / BLOCK);

/** A `mix` message of what moved (there must be something). */
function said(mix: ReturnType<typeof mixChanges>): ToWorklet {
  if (!mix) throw new Error('the whole graph, not a mix');
  return { type: 'mix', ...mix };
}

/** The graph after a change to the song: what a `mix` says (null: the whole graph). */
function mixOf(run: Run, p: Project): ReturnType<typeof mixChanges> {
  return mixChanges(run.graph, compileGraph(p, run.nums, run.segments));
}

describe('a hand on an automated control', () => {
  it('is heard over a volume lane while held, and the lane comes back when it is let go', () => {
    const p = song([flat('volume', -40)]);
    const run = start(p);
    const held = structuredClone(p);
    (held.tracks[0] as Track).channel.volume = -6;
    const mix = mixOf(run, held);
    expect(mix).not.toBeNull();
    const say = new Map<number, ToWorklet[]>([
      [blockAt(1), [{ type: 'touch', num: run.num, param: 'volume', on: true }, said(mix)]],
      [blockAt(2), [{ type: 'touch', num: run.num, param: 'volume', on: false }]],
    ]);
    const [L] = play(run, blockAt(3), say);
    const [ref] = play(start(p), blockAt(3));
    // (the organ's own sound moves: each stretch is measured against the lane alone)
    expect(Math.abs(level(L, 0.5, 1) - level(ref, 0.5, 1))).toBeLessThan(0.01);
    const hand = level(L, 1.5, 2) - level(ref, 1.5, 2);
    expect(hand).toBeGreaterThan(33.5);
    expect(hand).toBeLessThan(34.5);
    expect(Math.abs(level(L, 2.5, 3) - level(ref, 2.5, 3))).toBeLessThan(0.01);
    // let go, it glides back over a tenth of a second, not at once
    const glide = level(L, 2.02, 2.04) - level(ref, 2.02, 2.04);
    expect(glide).toBeLessThan(hand - 3);
    expect(glide).toBeGreaterThan(3);
  });

  it('starts from where the lane had it, not from the setting as last set', () => {
    // (the setting at 0 dB, the lane at -40: touched with nothing moved, it stays at -40)
    const p = song([flat('volume', -40)]);
    const run = start(p);
    const say = new Map<number, ToWorklet[]>([
      [blockAt(1), [{ type: 'touch', num: run.num, param: 'volume', on: true }]],
    ]);
    const [L] = play(run, blockAt(2), say);
    const [ref] = play(start(p), blockAt(2));
    expect(Math.abs(level(L, 1, 2) - level(ref, 1, 2))).toBeLessThan(0.01);
  });

  it('is heard over a pan lane', () => {
    const p = song([flat('pan', -1)]);
    const run = start(p);
    const held = structuredClone(p);
    (held.tracks[0] as Track).channel.pan = 1;
    const say = new Map<number, ToWorklet[]>([
      [blockAt(1), [{ type: 'touch', num: run.num, param: 'pan', on: true }, said(mixOf(run, held))]],
    ]);
    const [L, R] = play(run, blockAt(2), say);
    expect(level(L, 0.5, 1) - level(R, 0.5, 1)).toBeGreaterThan(40);
    expect(level(R, 1.5, 2) - level(L, 1.5, 2)).toBeGreaterThan(40);
  });

  it("is heard over a send's lane", () => {
    const p = song([], { send: true });
    const bus = (p.buses[0] as Project['buses'][number]).id;
    (p.tracks[0] as Track).channel.automation = [flat(`send:${bus}`, -50)];
    const run = start(p);
    const held = structuredClone(p);
    ((held.tracks[0] as Track).channel.sends[0] as Track['channel']['sends'][number]).level = -10;
    const say = new Map<number, ToWorklet[]>([
      [blockAt(1), [{ type: 'touch', num: run.num, param: `send:${bus}`, on: true }, said(mixOf(run, held))]],
    ]);
    const [L] = play(run, blockAt(2), say);
    expect(level(L, 1.5, 2) - level(L, 0.5, 1)).toBeGreaterThan(35);
  });

  it("is heard over a plugin's lane, not snapped back the next block", () => {
    const p = song([flat('fx:fx_gain:gain', -40)], { gain: true });
    const run = start(p);
    const held = structuredClone(p);
    ((held.tracks[0] as Track).channel.inserts[0] as Track['channel']['inserts'][number]).params.gain = -6;
    const say = new Map<number, ToWorklet[]>([
      [blockAt(1), [{ type: 'touch', num: run.num, param: 'fx:fx_gain:gain', on: true }, said(mixOf(run, held))]],
      [blockAt(2), [{ type: 'touch', num: run.num, param: 'fx:fx_gain:gain', on: false }]],
    ]);
    const [L] = play(run, blockAt(3), say);
    const [ref] = play(start(p), blockAt(3));
    expect(level(L, 1.5, 2) - level(ref, 1.5, 2)).toBeGreaterThan(33.5);
    expect(Math.abs(level(L, 2.5, 3) - level(ref, 2.5, 3))).toBeLessThan(0.01);
  });

  it('plays the lane again when it is let go, even across a new graph while held', () => {
    const p = song([flat('volume', -40)]);
    const run = start(p);
    const held = structuredClone(p);
    (held.tracks[0] as Track).channel.volume = -6;
    const say = new Map<number, ToWorklet[]>([
      [blockAt(1), [{ type: 'touch', num: run.num, param: 'volume', on: true }]],
      // (a whole graph meanwhile, as an edit elsewhere sends: the hand keeps the control)
      [blockAt(1.2), [{ type: 'graph', graph: compileGraph(held, run.nums, run.segments) }]],
      [blockAt(2), [{ type: 'touch', num: run.num, param: 'volume', on: false }]],
    ]);
    const [L] = play(run, blockAt(3), say);
    const [ref] = play(start(p), blockAt(3));
    expect(level(L, 1.5, 2) - level(ref, 1.5, 2)).toBeGreaterThan(33.5);
    expect(Math.abs(level(L, 2.5, 3) - level(ref, 2.5, 3))).toBeLessThan(0.01);
  });
});

describe('a pass written as the song plays', () => {
  it('goes to the engine with the settings (a mix), not as a whole graph', () => {
    const p = song([flat('volume', -40, 'touch')]);
    const run = start(p);
    const written = structuredClone(p);
    (written.tracks[0] as Track).channel.automation = [
      {
        param: 'volume',
        mode: 'touch',
        points: [
          [0, -40],
          [BAR, -40],
          [BAR, -6],
          [BAR * 2, -6],
          [BAR * 2 + 96, -40],
          [BAR * 16, -40],
        ],
      },
    ];
    const mix = mixOf(run, written);
    expect(mix).not.toBeNull();
    expect(mix?.changes).toHaveLength(1);
    expect(mix?.changes[0]?.automation?.[0]?.param).toBe('volume');
    // and plays it as the whole graph would
    const byMix = start(p);
    const a = play(byMix, blockAt(3), new Map([[blockAt(0.5), [said(mix)]]]));
    const byGraph = start(p);
    const b = play(
      byGraph,
      blockAt(3),
      new Map([[blockAt(0.5), [{ type: 'graph', graph: compileGraph(written, byGraph.nums, byGraph.segments) }]]]),
    );
    // (a bar is two seconds: the pass is the second bar)
    expect(level(a[0], 2.1, 2.9) - level(a[0], 1.1, 1.9)).toBeGreaterThan(30);
    expect(Buffer.from(a[0].buffer).equals(Buffer.from(b[0].buffer))).toBe(true);
  });

  it('lets a plugin whose lane is taken away go back to where it is set', () => {
    const p = song([flat('fx:fx_gain:gain', -40)], { gain: true });
    const run = start(p);
    const gone = structuredClone(p);
    (gone.tracks[0] as Track).channel.automation = [];
    const mix = mixOf(run, gone);
    expect(mix?.changes[0]?.automation).toEqual([]);
    const [L] = play(run, blockAt(2), new Map([[blockAt(1), [said(mix)]]]));
    const [ref] = play(start(p), blockAt(2));
    expect(level(L, 1.5, 2) - level(ref, 1.5, 2)).toBeGreaterThan(39);
  });
});

describe('Touch, Latch and Write lanes', () => {
  const moving = (mode: AutomationMode): AutomationLane[] => [
    {
      param: 'volume',
      mode,
      points: [
        [0, -30],
        [BAR * 2, 0],
      ],
    },
    {
      param: 'fx:fx_gain:gain',
      mode,
      points: [
        [0, -12],
        [BAR, 6],
        [BAR * 2, -3],
      ],
    },
  ];

  it('play as Read lanes do, to the sample', () => {
    const blocks = blockAt(4);
    const read = play(start(song(moving('read'), { gain: true })), blocks);
    for (const mode of ['touch', 'latch', 'write'] as const) {
      const other = play(start(song(moving(mode), { gain: true })), blocks);
      expect(Buffer.from(other[0].buffer).equals(Buffer.from(read[0].buffer))).toBe(true);
      expect(Buffer.from(other[1].buffer).equals(Buffer.from(read[1].buffer))).toBe(true);
    }
    // and an Off lane isn't played
    const off = play(start(song(moving('off'), { gain: true })), blocks);
    expect(Buffer.from(off[0].buffer).equals(Buffer.from(read[0].buffer))).toBe(false);
  });

  it('go to the engine in the graph', () => {
    for (const mode of ['touch', 'latch', 'write'] as const) {
      const g = compileGraph(song(moving(mode), { gain: true }), () => 1, compileTempo(song([]), SR));
      expect(g.tracks[0]?.automation.map((a) => a.param)).toEqual(['volume', 'fx:fx_gain:gain']);
    }
  });
});
