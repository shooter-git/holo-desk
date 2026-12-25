import {
  type Channel,
  newBus,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  performed,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, mixChanges } from '../src/compile.ts';
import type { GraphSpec, TempoSegment } from '../src/protocol.ts';

// A compiled lane is kept for the lane it's from (an edit shares every lane it leaves alone), so a
// fader's drag doesn't work through every lane of the song. What's compiled, and what's sent, must be
// what a compiler that keeps nothing makes: the same song copied through has no lane it has seen.

const SR = 48000;
type Lane = NonNullable<Channel['automation']>[number];

/** Three tracks, a bus and the master, each with lanes: smooth and straight, stepped, a plugin's, a send's. */
function song(): Project {
  const p = newProject('Lanes');
  const bus = newBus('Room');
  const ramp = (n: number, up = 1): Lane['points'] =>
    Array.from({ length: n }, (_, i): [number, number] => [i * 240, up * Math.sin(i / 7)]);
  p.tracks = ['Lead', 'Pad', 'Bass'].map((name, i) => {
    const t = newTrack(name, { type: 'synth', preset: 'Warm Pad' });
    const comp = newPlugin('compressor');
    t.regions = [{ ...newRegion(0, PPQ * 16), notes: [{ t: 0, d: PPQ, p: 60 + i, v: 90 }] }];
    t.channel.inserts = [comp];
    t.channel.sends = [{ bus: bus.id, level: -12, pre: false }];
    t.channel.automation = [
      { param: 'volume', mode: 'read', points: ramp(60 + i, -6) },
      { param: 'pan', mode: 'read', points: ramp(12), curve: 'smooth' },
      {
        param: 'mute',
        mode: 'read',
        points: [
          [0, 0],
          [PPQ * 6, 1],
          [PPQ * 7, 0],
        ],
      },
      {
        param: `fx:${comp.id}:detector`,
        mode: 'read',
        points: [
          [0, 0],
          [PPQ * 5, 1],
        ],
      },
      { param: `send:${bus.id}`, mode: 'touch', points: ramp(9, -20) },
    ];
    return t;
  });
  bus.channel.automation = [{ param: 'volume', mode: 'read', points: ramp(30, -3) }];
  p.buses = [bus];
  p.master.automation = [
    {
      param: 'volume',
      mode: 'read',
      points: [
        [0, 0],
        [PPQ * 16, -4],
      ],
    },
  ];
  return p;
}

/** The song with one strip's channel changed, everything else the very same objects (as an edit leaves them). */
const strip = (p: Project, k: number, f: (c: Channel) => Channel): Project => {
  if (k < p.tracks.length)
    return { ...p, tracks: p.tracks.map((t, i) => (i === k ? { ...t, channel: f(t.channel) } : t)) };
  if (k < p.tracks.length + p.buses.length)
    return {
      ...p,
      buses: p.buses.map((b, i) => (i === k - p.tracks.length ? { ...b, channel: f(b.channel) } : b)),
    };
  return { ...p, master: f(p.master) };
};
const lanes = (p: Project, k: number, f: (a: Lane[]) => Lane[]) =>
  strip(p, k, (c) => ({ ...c, automation: f(c.automation ?? []) }));

const numbering = () => {
  const nums = new Map<string, number>([['master', 0]]);
  return (id: string) => {
    if (!nums.has(id)) nums.set(id, nums.size);
    return nums.get(id) as number;
  };
};

/** The song's mixer from a compiler that has seen none of it. */
const afresh = (p: Project, numOf: (id: string) => number, segments: TempoSegment[]): GraphSpec =>
  JSON.parse(JSON.stringify(compileGraph(structuredClone(p), numOf, segments)));

describe('compiled lanes, kept from one graph to the next', () => {
  it('are the same as compiled afresh, and so is what is sent, through any edits', () => {
    let seed = 11;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const pick = (n: number) => Math.floor(rnd() * n);
    const first = (f: (a: Lane) => Lane) => (a: Lane[]) => {
      const at = pick(a.length);
      return a.map((x, i) => (i === at ? f(x) : x));
    };
    const B = PPQ * 4;
    const edits: ((p: Project, k: number) => Project)[] = [
      (p, k) => strip(p, k, (c) => ({ ...c, volume: -pick(20) })),
      (p, k) => strip(p, k, (c) => ({ ...c, mute: !c.mute })),
      // a point moved, added, taken away; the curve; off and on again
      (p, k) =>
        lanes(
          p,
          k,
          first((a) => ({ ...a, points: a.points.map(([t, v], i) => [t, i ? v : v + rnd()]) })),
        ),
      (p, k) =>
        lanes(
          p,
          k,
          first((a) => ({ ...a, points: [...a.points, [B * 5 + pick(999), rnd()]] })),
        ),
      (p, k) =>
        lanes(
          p,
          k,
          first((a) => ({ ...a, points: a.points.slice(1) })),
        ),
      (p, k) =>
        lanes(
          p,
          k,
          first(({ curve, ...a }) => (curve ? a : { ...a, curve: 'smooth' })),
        ),
      (p, k) =>
        lanes(
          p,
          k,
          first((a) => ({ ...a, mode: a.mode === 'off' ? 'read' : 'off' })),
        ),
      // lanes in another order, one gone, the same ones as new objects
      (p, k) => lanes(p, k, (a) => a.slice().reverse()),
      (p, k) => lanes(p, k, (a) => (a.length > 1 ? a.slice(1) : a)),
      (p, k) => lanes(p, k, (a) => structuredClone(a)),
      // the plugin a lane is for gone: the lane, the same object, steps no more
      (p, k) => strip(p, k, (c) => ({ ...c, inserts: [] })),
      (p) => ({
        ...p,
        tempo: [
          { tick: 0, bpm: 60 + pick(120) },
          { tick: B * 2, bpm: 90 },
        ],
      }),
      (p) => ({ ...p, meter: [{ tick: 0, num: 3 + pick(4), den: 4 }] }),
      // repeats, and none: the lanes are played pass by pass
      ({ form, ...p }) =>
        form
          ? p
          : {
              ...p,
              form: [
                { tick: B, k: 'start' },
                { tick: 2 * B, k: 'end' },
              ],
            },
    ];
    const numOf = numbering();
    let p = song();
    const before = [p];
    // (as the page does: the tempo's segments made again when the tempo or the meter changes)
    let played = performed(p);
    let segments = compileTempo(played, SR);
    let graph = compileGraph(played, numOf, segments);
    let plain = afresh(played, numOf, segments);
    let sent = 0;
    let shared = 0;
    let stepless = 0;
    for (let n = 0; n < 600; n++) {
      // (one in ten: an undo, to a song it was before)
      const edit = edits[pick(edits.length)] as (typeof edits)[number];
      p = rnd() < 0.1 ? (before[pick(before.length)] as Project) : edit(p, pick(5));
      if (rnd() < 0.2) before.push(p);
      const now = performed(p);
      if (now.tempo !== played.tempo || now.meter !== played.meter) segments = compileTempo(now, SR);
      played = now;
      const next = compileGraph(now, numOf, segments);
      const nextPlain = afresh(now, numOf, segments);
      expect(JSON.stringify(next)).toBe(JSON.stringify(nextPlain));
      const mix = mixChanges(graph, next);
      expect(JSON.stringify(mix)).toBe(JSON.stringify(mixChanges(plain, nextPlain)));
      if (mix?.changes.some((c) => c.automation)) sent++;
      const was = new Set(graph.tracks.flatMap((t) => t.automation));
      if (next.tracks.some((t) => t.automation.some((a) => was.has(a)))) shared++;
      if (next.tracks.some((t) => t.automation.some((a) => a.param.endsWith(':detector') && !a.stepped))) stepless++;
      graph = next;
      plain = nextPlain;
    }
    // (what it's about was there: lanes sent, lanes kept, a lane that stepped and then didn't)
    expect(sent).toBeGreaterThan(100);
    expect(shared).toBeGreaterThan(100);
    expect(stepless).toBeGreaterThan(0);
  });

  it('are sent when one changed, whole, with the strip it is on and no other', () => {
    const p = song();
    const numOf = numbering();
    const segments = compileTempo(p, SR);
    const was = compileGraph(p, numOf, segments);
    const faded = compileGraph(
      strip(p, 1, (c) => ({ ...c, volume: -9 })),
      numOf,
      segments,
    );
    const pad = was.tracks[1]?.num;
    expect(mixChanges(was, faded)).toEqual({ changes: [{ num: pad, volume: -9 }] });
    // the same lanes, untouched by the fader: the very same objects
    expect(faded.tracks[1]?.automation.every((a, i) => a === was.tracks[1]?.automation[i])).toBe(true);
    const drawn = compileGraph(
      lanes(p, 1, ([a, ...rest]) => [{ ...(a as Lane), points: [[0, -3]] }, ...rest]),
      numOf,
      segments,
    );
    const changes = mixChanges(was, drawn)?.changes;
    expect(changes).toEqual([{ num: pad, automation: drawn.tracks[1]?.automation }]);
    expect(changes?.[0]?.automation?.[0]).toEqual({ param: 'volume', points: [0, -3], stepped: false });
    expect(changes?.[0]?.automation).toHaveLength(5);
  });
});
