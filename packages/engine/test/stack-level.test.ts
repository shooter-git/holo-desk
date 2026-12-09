/**
 * A stack's level is a VCA fader for its tracks: it scales each one on top of its fader and its
 * volume automation, its post-fader sends (a reverb's) follow it and its pre-fader ones don't, the
 * tracks outside the stack don't hear it, and moving it is a mixer change, not a new graph.
 */
import { applyOp, newBus, newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, mixChanges } from '../src/compile.ts';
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
 * Keys (its volume automated, sending after its fader) and Pad (sending before its fader) in a folder
 * "Keys", Bass outside it, and a hall. `heard` says which tracks play; `dry: false` sends the tracks'
 * own sound to a muted bus, so only the hall is heard.
 */
function song(levelDb: number, heard: string[], dry = true): Project {
  let p = newProject('VCA');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const hall = { ...newBus('Hall'), id: 'bus_hall' };
  hall.channel.inserts = [newPlugin('reverb', { mix: 100 })];
  const off = { ...newBus('Off'), id: 'bus_off' };
  off.channel.mute = true;
  p.buses = [hall, off];
  p.master.inserts = [];
  const part = (name: string, preset: string, pitches: number[]) => {
    const t = { ...newTrack(name, { type: 'synth', preset }), id: `trk_${name.toLowerCase()}` };
    t.regions = [{ ...newRegion(0, PPQ * 4), notes: pitches.map((k, i) => ({ t: i * PPQ, d: PPQ, p: k, v: 96 })) }];
    t.channel.sends = [];
    if (!heard.includes(name)) t.inactive = true;
    if (!dry) t.channel.output = 'bus_off';
    return t;
  };
  const keys = part('Keys', 'Soft Keys', [60, 64, 67, 72]);
  keys.channel.sends = [{ bus: 'bus_hall', level: -6, pre: false }];
  keys.channel.automation = [
    {
      param: 'volume',
      mode: 'read',
      points: [
        [0, -3],
        [PPQ * 2, -12],
        [PPQ * 4, -1],
      ],
      curve: 'smooth',
    },
  ];
  const pad = part('Pad', 'Warm Pad', [48, 55]);
  pad.channel.sends = [{ bus: 'bus_hall', level: -6, pre: true }];
  p.tracks = [keys, pad, part('Bass', 'Fat Mono', [36, 38, 41, 43])];
  p = applyOp(p, { op: 'addStack', stack: { id: 'stk_keys', name: 'Keys' }, tracks: ['trk_keys', 'trk_pad'] });
  return applyOp(p, { op: 'updateStack', stack: 'stk_keys', patch: { volume: levelDb } });
}

const render = async (p: Project) => {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 1 });
  expect(out.errors).toEqual([]);
  return out.channels as Float32Array[];
};

/** The largest difference between `b` and `a` scaled by `g`, against `a`'s peak. */
const apart = (a: Float32Array[], b: Float32Array[], g = 1) => {
  let most = 0;
  let peak = 0;
  a.forEach((ch, c) => {
    const other = b[c] as Float32Array;
    for (let i = 0; i < ch.length; i++) {
      peak = Math.max(peak, Math.abs(ch[i] as number));
      most = Math.max(most, Math.abs((ch[i] as number) * g - (other[i] as number)));
    }
  });
  expect(peak).toBeGreaterThan(0.001);
  return most / peak;
};

const G = 10 ** (-6 / 20);

describe("a stack's level", () => {
  it('scales its tracks on top of their faders and their volume automation', async () => {
    const at0 = await render(song(0, ['Keys']));
    expect(apart(at0, await render(song(-6, ['Keys'])), G)).toBeLessThan(1e-6);
  });

  it('leaves the tracks outside it as they are', async () => {
    expect(apart(await render(song(0, ['Bass'])), await render(song(-6, ['Bass'])))).toBe(0);
  });

  it('brings its tracks’ post-fader sends down with it, and not their pre-fader ones', async () => {
    // only the hall heard: Keys sends after its fader, Pad before
    const post = apart(await render(song(0, ['Keys'], false)), await render(song(-6, ['Keys'], false)), G);
    expect(post).toBeLessThan(1e-5);
    expect(apart(await render(song(0, ['Pad'], false)), await render(song(-6, ['Pad'], false)))).toBe(0);
  });

  it('moves as a mixer change on each of its tracks, the rest of the graph as it was', () => {
    const a = song(0, ['Keys', 'Pad', 'Bass']);
    const b = applyOp(a, { op: 'updateStack', stack: 'stk_keys', patch: { volume: -6 } });
    const nums = (id: string) =>
      a.tracks.findIndex((t) => t.id === id) + 1 || 10 + a.buses.findIndex((x) => x.id === id);
    const graph = (p: Project) => compileGraph(p, nums, compileTempo(p, SR));
    const moved = mixChanges(graph(a), graph(b));
    expect(moved?.changes).toEqual([
      { num: 1, trim: -6 },
      { num: 2, trim: -6 },
    ]);
    expect(mixChanges(graph(b), graph(a))?.changes).toEqual([
      { num: 1, trim: 0 },
      { num: 2, trim: 0 },
    ]);
  });
});
