/**
 * A render plays its faders, balances and Gain plugins as they're set from its first sample: nothing
 * glides there from unity at the start (where a song's first notes are), and a bus pulled all the way
 * down is silent from the start. A Gain put on a strip that's already playing still glides in.
 */
import { newBus, newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { createEffect, type Host } from '../src/fx.ts';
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

/** One synth track, a chord struck on the song's very first tick, straight to the master. */
function song(edit: (p: Project) => void = () => {}): Project {
  const p = newProject('Start');
  p.tempo = [{ tick: 0, bpm: 120 }];
  p.buses = [];
  p.master.inserts = [];
  const t = { ...newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_keys' };
  t.regions = [{ ...newRegion(0, PPQ * 2), notes: [60, 64, 67].map((k) => ({ t: 0, d: PPQ, p: k, v: 100 })) }];
  t.channel.sends = [];
  p.tracks = [t];
  edit(p);
  return p;
}

const render = async (p: Project) => {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 0.5 });
  expect(out.errors).toEqual([]);
  return out.channels as Float32Array[];
};

/** How far `b` is from `a` scaled by each side's gain, at its worst, and where. */
const off = (a: Float32Array[], b: Float32Array[], gains: [number, number]) => {
  let most = 0;
  let at = -1;
  a.forEach((ch, c) => {
    const other = b[c] as Float32Array;
    for (let i = 0; i < ch.length; i++) {
      const d = Math.abs((ch[i] as number) * gains[c as 0 | 1] - (other[i] as number));
      if (d > most) {
        most = d;
        at = i;
      }
    }
  });
  return { most, at };
};

const keys = (p: Project) => p.tracks[0] as Project['tracks'][number];

describe('the start of a render', () => {
  it("plays a track's fader and balance as they're set from the first sample", async () => {
    const plain = await render(song());
    const g = 10 ** (-20 / 20);
    const down = await render(song((p) => (keys(p).channel.volume = -20)));
    expect(off(plain, down, [g, g]).most).toBeLessThan(1e-6);
    // (the balance: turned left, the right side is let down)
    const left = await render(song((p) => (keys(p).channel.pan = -0.5)));
    expect(off(plain, left, [1, 0.5]).most).toBeLessThan(1e-6);
  });

  it("plays the master's fader and a Gain plugin as they're set from the first sample", async () => {
    const plain = await render(song());
    const g = 10 ** (-6 / 20);
    expect(off(plain, await render(song((p) => (p.master.volume = -6))), [g, g]).most).toBeLessThan(1e-6);
    const gain = await render(song((p) => keys(p).channel.inserts.push(newPlugin('gain', { gain: -6 }))));
    expect(off(plain, gain, [g, g]).most).toBeLessThan(1e-6);
  });

  it('is silent through a bus pulled all the way down, from the first sample', async () => {
    const out = await render(
      song((p) => {
        const group = { ...newBus('Group'), id: 'bus_group' };
        group.channel.volume = -144;
        p.buses = [group];
        keys(p).channel.output = 'bus_group';
      }),
    );
    expect(Math.max(...out.map((ch) => ch.reduce((m, x) => Math.max(m, Math.abs(x)), 0)))).toBeLessThan(1e-6);
  });
});

describe('a Gain plugin', () => {
  const host: Host = {
    sr: SR,
    lowLatency: false,
    beatSeconds: () => 0.5,
    impulse: () => undefined,
    songFrame: () => 0,
    clip: () => undefined,
  };
  const first = (settled: boolean) => {
    const fx = createEffect('gain', host);
    if (!fx) throw new Error('no gain');
    fx.setParams({ gain: -12 });
    if (settled) fx.settle?.();
    const l = new Float32Array(128).fill(1);
    const r = new Float32Array(128).fill(1);
    fx.process(l, r, 128);
    return l[0] as number;
  };

  it('glides in when it’s put on a strip already playing, and starts where it’s set on a new one', () => {
    expect(first(false)).toBeGreaterThan(0.9);
    expect(first(true)).toBeCloseTo(10 ** (-12 / 20), 6);
  });
});
