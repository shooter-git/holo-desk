import { newBus, newPlugin, newProject, newRegion, newTrack, type Plugin, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { aheadOwners, aheadPlan } from '../src/ahead.ts';
import { compileGraph, compileTempo } from '../src/compile.ts';
import { renderThreads } from '../src/node.ts';
import { type RenderSource, renderSession } from '../src/render.ts';

// A side chain: a plugin that listens to another track or bus in place of its own sound. A
// compressor on a pad ducks to the kick; a gate on it opens to the kick. The other strip is heard
// before its fader, a block behind, the same on one engine and split over threads.

const SR = 48000;
const BAR = PPQ * 4;

const nothing: RenderSource = {
  instrument: () => Promise.reject(new Error('no packs here')),
  sample: () => Promise.reject(new Error('no packs here')),
  audio: () => Promise.reject(new Error('no audio here')),
  impulse: () => Promise.reject(new Error('no packs here')),
};

const keyed = (type: string, source: string, params: Record<string, number> = {}): Plugin => ({
  ...newPlugin(type, params),
  settings: { sidechain: source },
});

/** A pad held for two bars and a kick on every beat of the second. */
function song(): Project {
  const p = newProject('Side chain');
  p.tempo = [{ tick: 0, bpm: 120 }];
  p.master.inserts = [];
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' });
  pad.regions = [{ ...newRegion(0, BAR * 2), notes: [48, 55, 60].map((k) => ({ t: 0, d: BAR * 2, p: k, v: 90 })) }];
  const kick = newTrack('Kick', { type: 'synth', preset: 'Drum Synth' });
  kick.regions = [
    { ...newRegion(0, BAR * 2), notes: [0, 1, 2, 3].map((b) => ({ t: BAR + b * PPQ, d: PPQ / 4, p: 36, v: 120 })) },
  ];
  p.tracks = [pad, kick];
  return p;
}

const render = async (p: Project) =>
  (await renderSession(p, nothing, { sampleRate: SR, tail: 0.2, finish: false })).channels;

/** RMS of a stretch of a channel, in seconds. */
function rms(x: Float32Array, from: number, to: number): number {
  let sum = 0;
  const a = Math.round(from * SR);
  const b = Math.round(to * SR);
  for (let i = a; i < b; i++) sum += (x[i] as number) ** 2;
  return Math.sqrt(sum / (b - a));
}

const sameBytes = (a: Float32Array, b: Float32Array) =>
  a.length === b.length &&
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

describe('a side chain', () => {
  it('ducks a pad to the kick, and leaves it alone where the kick is silent', async () => {
    const p = song();
    const [pad, kick] = p.tracks as [Project['tracks'][number], Project['tracks'][number]];
    // (the kick itself is turned all the way down: only what it does to the pad is heard)
    kick.channel.volume = -144;
    const plain = (await render(p))[0] as Float32Array;
    pad.channel.inserts = [
      keyed('compressor', kick.id, { threshold: -40, ratio: 10, attack: 1, release: 80, knee: 0 }),
    ];
    const ducked = (await render(p))[0] as Float32Array;
    // bar 1 (no kick): as it was, to the sample (the compressor hears silence)
    expect(sameBytes(plain.subarray(0, SR * 2 - 256), ducked.subarray(0, SR * 2 - 256))).toBe(true);
    // on each kick of bar 2 the pad drops, and comes back before the next
    for (const beat of [0, 1, 2, 3]) {
      const at = 2 + beat * 0.5;
      const hit = rms(ducked, at + 0.01, at + 0.05) / rms(plain, at + 0.01, at + 0.05);
      const after = rms(ducked, at + 0.4, at + 0.48) / rms(plain, at + 0.4, at + 0.48);
      expect(hit, `beat ${beat + 1}`).toBeLessThan(0.5);
      expect(after, `after beat ${beat + 1}`).toBeGreaterThan(0.9);
    }
  });

  it('hears the other track before its fader and its mute, and not at all once it is inactive or gone', async () => {
    const p = song();
    const [pad, kick] = p.tracks as [Project['tracks'][number], Project['tracks'][number]];
    kick.channel.volume = -144;
    pad.channel.inserts = [
      keyed('compressor', kick.id, { threshold: -40, ratio: 10, attack: 1, release: 80, knee: 0 }),
    ];
    const ducked = (await render(p))[0] as Float32Array;
    kick.channel.mute = true;
    expect(sameBytes(ducked, (await render(p))[0] as Float32Array)).toBe(true);
    kick.channel.mute = false;
    // inactive: the kick isn't played, so nothing ducks (the compressor hears silence, as on bar 1)
    // (a song is changed by making it anew, as the studio does: what's heard of it is remembered by its tracks)
    const tracks = p.tracks;
    p.tracks = [pad, { ...kick, inactive: true }];
    const alone = (await render(p))[0] as Float32Array;
    pad.channel.inserts = [newPlugin('compressor', { threshold: 0, ratio: 1 })];
    const plain = (await render(p))[0] as Float32Array;
    expect(rms(alone, 2.01, 2.05) / rms(plain, 2.01, 2.05)).toBeGreaterThan(0.99);
    // a plugin that names its own track: its own sound, as with no side chain
    p.tracks = tracks;
    pad.channel.inserts = [newPlugin('compressor', { threshold: -30, ratio: 4 })];
    const own = (await render(p))[0] as Float32Array;
    pad.channel.inserts = [{ ...(pad.channel.inserts[0] as Plugin), settings: { sidechain: pad.id } }];
    expect(sameBytes(own, (await render(p))[0] as Float32Array)).toBe(true);
  });

  it('opens a gate to the kick, and drives a Character Compressor', async () => {
    const p = song();
    const [pad, kick] = p.tracks as [Project['tracks'][number], Project['tracks'][number]];
    kick.channel.volume = -144;
    pad.channel.inserts = [keyed('gate', kick.id, { threshold: -30, range: -80, attack: 1, hold: 20, release: 40 })];
    const gated = (await render(p))[0] as Float32Array;
    // closed through bar 1, open on the kicks of bar 2
    expect(rms(gated, 0.5, 1.5)).toBeLessThan(1e-4);
    expect(rms(gated, 2.01, 2.06)).toBeGreaterThan(0.01);
    expect(rms(gated, 2.4, 2.48)).toBeLessThan(rms(gated, 2.01, 2.06) * 0.2);
    for (const circuit of [0, 1, 2, 3]) {
      pad.channel.inserts = [newPlugin('charcomp', { circuit, threshold: -40, ratio: 8, attack: 1, release: 80 })];
      const own = (await render(p))[0] as Float32Array;
      pad.channel.inserts = [{ ...(pad.channel.inserts[0] as Plugin), settings: { sidechain: kick.id } }];
      const ducked = (await render(p))[0] as Float32Array;
      // its own sound holds it down all along; the kick only on its hits
      expect(rms(ducked, 0.5, 1.5), `circuit ${circuit}`).toBeGreaterThan(rms(own, 0.5, 1.5) * 1.5);
      expect(rms(ducked, 2.01, 2.05), `circuit ${circuit}`).toBeLessThan(rms(ducked, 0.5, 1.5) * 0.7);
    }
  });

  /** Side chains every which way: to a track before and after its source, to a bus, from a bus, to the master. */
  function tangled(): Project {
    const p = newProject('Tangled');
    p.tempo = [{ tick: 0, bpm: 132 }];
    const room = newBus('Room');
    room.channel.inserts = [newPlugin('reverb')];
    const drums = newBus('Drums');
    p.buses = [room, drums];
    const names = ['Warm Pad', 'Soft Keys', 'Bass', 'Pluck', 'Electric Piano'];
    const tracks = names.map((preset, k) => {
      const t = newTrack(preset, { type: 'synth', preset });
      const notes = [];
      for (let b = 0; b < 8; b++)
        notes.push({ t: b * PPQ + k * 60, d: PPQ - 80, p: 45 + k * 5 + (b % 3) * 2, v: 80 + k * 5 });
      t.regions = [{ ...newRegion(0, BAR * 2), notes }];
      t.channel.sends = [{ bus: room.id, level: -12, pre: false }];
      return t;
    });
    const kick = newTrack('Kick', { type: 'synth', preset: 'Drum Synth' });
    kick.regions = [
      { ...newRegion(0, BAR * 2), notes: [0, 1, 2, 3, 4, 5, 6, 7].map((b) => ({ t: b * PPQ, d: 200, p: 36, v: 118 })) },
    ];
    kick.channel.output = drums.id;
    const hat = newTrack('Hat', { type: 'synth', preset: 'Drum Synth' });
    hat.regions = [
      {
        ...newRegion(0, BAR * 2),
        notes: Array.from({ length: 16 }, (_, i) => ({ t: i * (PPQ / 2), d: 100, p: 42, v: 90 })),
      },
    ];
    hat.channel.output = drums.id;
    p.tracks = [...tracks, kick, hat];
    const [pad, keys, bass, pluck, piano] = tracks as [
      (typeof tracks)[number],
      (typeof tracks)[number],
      (typeof tracks)[number],
      (typeof tracks)[number],
      (typeof tracks)[number],
    ];
    const duck = { threshold: -36, ratio: 6, attack: 2, release: 90 };
    // to a track before its source, and from the drums' bus
    pad.channel.inserts = [keyed('compressor', kick.id, duck), newPlugin('eq')];
    keys.channel.inserts = [newPlugin('limiter'), keyed('charcomp', drums.id, { ...duck, circuit: 2 })];
    // two side chains on one strip, one of them from a track after a look-ahead
    bass.channel.inserts = [keyed('compressor', kick.id, duck), keyed('gate', hat.id, { threshold: -40, range: -12 })];
    hat.channel.inserts = [newPlugin('limiter')];
    // a track that listens to one before it, a bus that listens to a track, and the master
    piano.channel.inserts = [keyed('compressor', pluck.id, duck)];
    room.channel.inserts.push(keyed('compressor', kick.id, duck));
    kick.channel.inserts = [keyed('gate', pad.id, { threshold: -50 })];
    p.master.inserts = [keyed('compressor', bass.id, { ...duck, threshold: -30 })];
    return p;
  }

  for (const workers of [2, 3, 4])
    it(`is the same render split ${workers} ways as on one engine, to the byte`, async () => {
      const p = tangled();
      const opts = { sampleRate: SR, tail: 0.5, finish: false };
      const one = await renderSession(p, nothing, opts);
      expect(one.errors).toEqual([]);
      let told = 0;
      const split = { ...renderThreads(workers), learned: () => void told++ };
      const many = await renderSession(p, nothing, { ...opts, split });
      expect(many.errors).toEqual([]);
      expect(told, 'the threads made it').toBe(1);
      for (const [c, channel] of one.channels.entries())
        expect(sameBytes(channel, many.channels[c] as Float32Array), `channel ${c}`).toBe(true);
      // and the side chains did something: without them it's another render
      for (const s of [...p.tracks.map((t) => t.channel), ...p.buses.map((b) => b.channel), p.master])
        s.inserts = s.inserts.map((x) => ({ ...x, settings: undefined }));
      const bare = await renderSession(p, nothing, opts);
      expect(sameBytes(bare.channels[0] as Float32Array, one.channels[0] as Float32Array)).toBe(false);
    }, 120_000);

  it('is laid out so a strip is played no later than the ones that listen to it, and always handed over', () => {
    const p = tangled();
    const graph = compileGraph(
      p,
      (id) => [...p.tracks, ...p.buses].findIndex((x) => x.id === id) + 1,
      compileTempo(p, SR),
    );
    for (const workers of [2, 3, 4, 6]) {
      const owners = aheadOwners(graph, workers, () => 0.05);
      const plan = aheadPlan(graph, owners);
      const keys = plan.edges.flat().filter((e) => e.kind === 3);
      expect(keys.length).toBe(8);
      for (const e of keys) {
        // a worker's strip is handed over wherever its listener is played (the audio thread hears it too)
        if ((plan.owners[e.from] as number) >= 0) expect(e.slot).toBeGreaterThanOrEqual(0);
        // and what the audio thread plays is listened to there
        else expect(plan.owners[e.to]).toBe(-1);
        // a strip is played no later than whatever listens to it: no worker waits on one after it
        const to = plan.owners[e.to] as number;
        if (to >= 0) expect(plan.owners[e.from] as number, `${workers} workers`).toBeLessThanOrEqual(to);
      }
      expect(
        new Set(
          plan.edges
            .flat()
            .filter((e) => e.slot >= 0)
            .map((e) => e.slot),
        ).size,
      ).toBe(plan.handed);
    }
    // with room to choose, a track is on its listener's worker or an earlier one
    const two = newProject('Two');
    const a = newTrack('A', { type: 'synth', preset: 'Soft Keys' });
    const b = newTrack('B', { type: 'synth', preset: 'Soft Keys' });
    a.channel.inserts = [keyed('compressor', b.id)];
    two.tracks = [a, b, ...[1, 2, 3, 4].map((n) => newTrack(`T${n}`, { type: 'synth', preset: 'Soft Keys' }))];
    const g = compileGraph(two, (id) => two.tracks.findIndex((x) => x.id === id) + 1, compileTempo(two, SR));
    for (const cost of [
      () => 0.05,
      (num: number) => (num === 2 ? 0.4 : 0.01),
      (num: number) => (num === 1 ? 0.4 : 0.01),
    ]) {
      const owners = aheadOwners(g, 3, cost);
      expect(owners[2] as number).toBeLessThanOrEqual(owners[1] as number);
    }
  });
});
