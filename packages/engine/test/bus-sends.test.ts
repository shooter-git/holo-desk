/**
 * A bus sends as a track does: a group bus's send reaches the reverb it names and is heard there,
 * after the group's fader (pulling the group down takes its reverb down with it) or, "pre", before it.
 */
import { newBus, newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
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

/** Keys and Pad through a group bus, and a hall nothing sends to yet. */
function song(send?: { level: number; pre: boolean }, group = 0, hallMuted = false): Project {
  const p = newProject('Group sends');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const groupBus = { ...newBus('Group'), id: 'bus_group' };
  groupBus.channel.volume = group;
  if (send) groupBus.channel.sends = [{ bus: 'bus_hall', ...send }];
  const hall = { ...newBus('Hall'), id: 'bus_hall' };
  hall.channel.inserts = [newPlugin('reverb', { mix: 100 })];
  hall.channel.mute = hallMuted;
  p.buses = [groupBus, hall];
  const part = (name: string, preset: string, pitches: number[]) => {
    const t = { ...newTrack(name, { type: 'synth', preset }), id: `trk_${name.toLowerCase()}` };
    // (from bar 2: a render's faders glide from 0 dB to where they're set over its first moments)
    const notes = pitches.map((k, i) => ({ t: PPQ * 4 + i * PPQ, d: PPQ, p: k, v: 96 }));
    t.regions = [{ ...newRegion(0, PPQ * 8), notes }];
    t.channel.sends = [];
    t.channel.output = 'bus_group';
    return t;
  };
  p.tracks = [part('Keys', 'Soft Keys', [60, 64, 67, 72]), part('Pad', 'Warm Pad', [48, 55])];
  return p;
}

const render = async (p: Project) => {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 1 });
  expect(out.errors).toEqual([]);
  return out.channels;
};

/** The largest difference between two renders' samples. */
const apart = (a: Float32Array[], b: Float32Array[]) => {
  let most = 0;
  a.forEach((ch, c) => {
    const other = b[c] as Float32Array;
    for (let i = 0; i < ch.length; i++) most = Math.max(most, Math.abs((ch[i] as number) - (other[i] as number)));
  });
  return most;
};

describe("a group bus's send", () => {
  it('is heard through the reverb it names, and nowhere else', async () => {
    const dry = await render(song());
    const sent = await render(song({ level: -6, pre: false }));
    expect(apart(dry, sent)).toBeGreaterThan(0.01);
    // with the hall muted, the send changes nothing: what it added was the hall's
    const quiet = await render(song({ level: -6, pre: false }, 0, true));
    expect(apart(await render(song(undefined, 0, true)), quiet)).toBe(0);
  });

  it("follows the group's fader after it, and doesn't before it", async () => {
    // the group pulled all the way down: a post-fader send goes with it, a pre-fader one carries on
    const down = await render(song(undefined, -144));
    expect(apart(down, await render(song({ level: -6, pre: false }, -144)))).toBeLessThan(1e-5);
    expect(apart(down, await render(song({ level: -6, pre: true }, -144)))).toBeGreaterThan(0.01);
  });
});
