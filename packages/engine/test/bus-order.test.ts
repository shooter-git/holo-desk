/**
 * Moving a bus in the mixer moves where it's shown, never what's heard: a song renders to the same
 * samples, every one, with its buses shown in any order (the order they're mixed in comes from the
 * order they were made, which the mixer's order leaves alone).
 */
import {
  applyOp,
  groupsFirst,
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  shownBuses,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo } from '../src/compile.ts';
import { type RenderSource, renderSession } from '../src/render.ts';

const SR = 48000;
const source = {
  manifest: async () => {
    throw new Error('no packs here');
  },
  sample: async () => {
    throw new Error('no samples here');
  },
} as unknown as RenderSource;

/**
 * Returns made first (a hall, a plate, a delay), then two group buses: Keys and Pad play through the
 * Keys group, which sends to the hall; Bass plays through its own group, which plays into the Keys
 * group; everything sends a little to the plate and the delay.
 */
function song(): Project {
  const p = newProject('Bus order');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const bus = (name: string) => ({ ...newBus(name), id: `bus_${name.toLowerCase()}` });
  const hall = bus('Hall');
  hall.channel.inserts = [newPlugin('reverb', { mix: 100 })];
  const plate = bus('Plate');
  plate.channel.inserts = [newPlugin('reverb', { mix: 100, decay: 1.2 })];
  plate.channel.volume = -4;
  const delay = bus('Delay');
  delay.channel.inserts = [newPlugin('delay', { mix: 100 })];
  delay.channel.pan = 0.3;
  const keys = bus('Keys');
  keys.channel.volume = -2;
  keys.channel.sends = [{ bus: 'bus_hall', level: -8, pre: false }];
  keys.channel.inserts = [newPlugin('compressor', { threshold: -24, ratio: 3 })];
  const low = bus('Low');
  low.channel.output = 'bus_keys';
  low.channel.sends = [{ bus: 'bus_delay', level: -14, pre: false }];
  p.buses = [hall, plate, delay, keys, low];
  const part = (name: string, preset: string, pitches: number[], output: string) => {
    const t = { ...newTrack(name, { type: 'synth', preset }), id: `trk_${name.toLowerCase()}` };
    t.regions = [{ ...newRegion(0, PPQ * 4), notes: pitches.map((k, i) => ({ t: i * PPQ, d: PPQ, p: k, v: 96 })) }];
    t.channel.output = output;
    t.channel.sends = [
      { bus: 'bus_plate', level: -16, pre: false },
      { bus: 'bus_delay', level: -20, pre: false },
    ];
    return t;
  };
  p.tracks = [
    part('Keys', 'Soft Keys', [60, 64, 67, 72], 'bus_keys'),
    part('Pad', 'Warm Pad', [48, 55], 'bus_keys'),
    part('Bass', 'Deep Bass', [36, 36, 43, 41], 'bus_low'),
  ];
  return p;
}

const render = async (p: Project) => {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 2 });
  expect(out.errors).toEqual([]);
  return out.channels;
};

/**
 * The buses shown groups first, then that with the delay moved to the front: the second puts buses
 * that don't feed each other in another order (were the song's own list reordered, the engine would
 * mix them in another order, and the master's sum would differ in its last bits).
 */
function arrangements(before: Project): Project[] {
  const after = applyOp(before, { op: 'orderBuses', buses: groupsFirst(before) });
  expect(shownBuses(after).map((b) => b.name)).toEqual(['Keys', 'Low', 'Hall', 'Plate', 'Delay']);
  const moved = applyOp(after, { op: 'moveBus', bus: 'bus_delay', index: 0 });
  expect(shownBuses(moved).map((b) => b.name)).toEqual(['Delay', 'Keys', 'Low', 'Hall', 'Plate']);
  return [after, moved];
}

describe("the buses' order in the mixer", () => {
  it('renders the same samples, every one, however the buses are shown', async () => {
    const before = song();
    const a = await render(before);
    // (something plays: the test isn't comparing two silences)
    expect((a[0] as Float32Array).reduce((most, x) => Math.max(most, Math.abs(x)), 0)).toBeGreaterThan(0.01);
    for (const p of arrangements(before)) {
      const b = await render(p);
      expect(b.length).toBe(a.length);
      a.forEach((ch, c) => {
        expect(Buffer.from((b[c] as Float32Array).buffer).equals(Buffer.from(ch.buffer))).toBe(true);
      });
    }
  });

  it('gives the engine the same mixer, its buses mixed in the same order', () => {
    const before = song();
    const nums = new Map<string, number>();
    const numOf = (id: string) => nums.get(id) ?? nums.set(id, nums.size + 1).get(id) ?? 0;
    const segments = compileTempo(before, SR);
    const graph = compileGraph(before, numOf, segments);
    for (const p of arrangements(before)) expect(compileGraph(p, numOf, segments)).toEqual(graph);
  });
});
