import { newPlugin, newProject, newRegion, newTrack, PPQ, type Project, type Region, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { AHEAD_BLOCK, aheadControl, aheadData } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, meterTicks, tickToFrame } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import type { EventList } from '../src/midifx.ts';
import { EV_CC, EV_OFF, type ToWorklet } from '../src/protocol.ts';

// A track's notes edited while the song plays: one that was sounding and isn't there any more ends at
// the edit (its own end won't come), and every other one plays on as if nothing had happened.

const SR = 48000;
const BLOCK = AHEAD_BLOCK;
/** 120 bpm: two beats a second. */
const SECOND = PPQ * 2;

type Notes = Region['notes'];
const note = (from: number, to: number, p = 60, art?: string): Notes[number] => ({
  t: Math.round(from * SECOND),
  d: Math.round((to - from) * SECOND),
  p,
  v: 100,
  ...(art ? { art } : {}),
});
const region = (notes: Notes, more: Partial<Region> = {}): Region => ({ ...newRegion(0, SECOND * 16), notes, ...more });

const PAD = { type: 'synth' as const, preset: 'Fat Poly' };
function track(regions: Region[], more: Partial<Track> = {}): Track {
  const t = newTrack('Pad', PAD);
  t.channel.sends = [];
  return { ...t, regions, ...more };
}

interface Inside {
  events: EventList;
  instruments: { active: number; sustain: boolean; voices: { key: number; released: boolean; done: boolean }[] }[];
}

/** A track on the engine as the studio plays it: `edit` sends its regions, as the page does after an edit. */
function studio(t: Track, init: Partial<Extract<ToWorklet, { type: 'init' }>> = {}) {
  const p: Project = { ...newProject('Edit'), buses: [], tracks: [t] };
  const core = new EngineCore(SR, (m) => {
    if (m.type === 'error') throw new Error(m.message);
  });
  core.rest = true;
  core.transportFades = true;
  const segments = compileTempo(p, SR);
  const send = (msg: ToWorklet) => core.receive(msg);
  send({ type: 'init', ring: null, meters: null, transport: null, ...init });
  if (init.ahead) send({ type: 'ahead', owners: [-1, 0] });
  send({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
  send({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
  const edit = (regions: Region[]) =>
    send({ type: 'sequence', num: 1, events: compileTrack({ ...t, regions }, segments) });
  edit(t.regions);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  let at = 0;
  /** Plays on for so many seconds: what came out, on the left. */
  const run = (seconds: number): Float32Array => {
    const blocks = Math.round((seconds * SR) / BLOCK);
    const out = new Float32Array(blocks * BLOCK);
    for (let b = 0; b < blocks; b++) {
      core.process(l, r, undefined, at);
      out.set(l, b * BLOCK);
      at += BLOCK;
    }
    return out;
  };
  const inside = () => (core as unknown as { tracks: Map<number, Inside> }).tracks.get(1) as Inside;
  /** The keys held (not let go, not finished) on each of the track's instruments. */
  const held = () =>
    inside().instruments.map((i) => i.voices.filter((v) => !v.released && !v.done).map((v) => v.key % 128));
  const sounding = () => inside().instruments.reduce((n, i) => n + i.active, 0);
  const frame = (seconds: number) => Math.round(tickToFrame(segments, seconds * SECOND));
  const play = (seconds = 0, countIn = 0) =>
    send({ type: 'play', frame: frame(seconds), record: false, countIn: frame(countIn) });
  return { core, send, edit, run, play, held, sounding, inside, frame };
}

/** Sample for sample the same, over the first `seconds` (all of it, left out). */
const same = (a: Float32Array, b: Float32Array, seconds = a.length / SR) => {
  const n = Math.round(seconds * SR);
  return Buffer.from(a.buffer, 0, n * 4).equals(Buffer.from(b.buffer, 0, n * 4));
};
const level = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

describe('a note sounding when an edit takes it away', () => {
  const was = [region([note(0, 2)])];
  const edits: [string, Region[]][] = [
    ['deleted', [region([])]],
    ['its region gone', []],
    ['shortened to before the playhead', [region([note(0, 0.5)])]],
    ['on another key', [region([note(0, 2, 67)])]],
    ['moved later', [region([note(4, 6)])]],
    ['moved to before the playhead', [region([note(0, 0.5), note(3, 4)])]],
    ['its region muted', [region([note(0, 2)], { muted: true })]],
    ['its region moved later', [region([note(0, 2)], { start: SECOND * 4 })]],
    ['its region cut short before the playhead', [region([note(0, 2)], { length: SECOND / 2 })]],
  ];
  for (const [name, now] of edits)
    it(`ends there: ${name}`, () => {
      const s = studio(track(was));
      s.play();
      const before = s.run(1);
      expect(level(before)).toBeGreaterThan(0.01);
      expect(s.held()).toEqual([[60]]);
      s.edit(now);
      s.run(0.01);
      expect(s.held()).toEqual([[]]);
      s.run(1.9);
      expect(s.sounding()).toBe(0);
    });

  it('plays from where it was moved to, and ends there', () => {
    const s = studio(track(was));
    s.play();
    s.run(1);
    s.edit([region([note(2, 3)])]);
    s.run(0.9);
    expect(s.held()).toEqual([[]]);
    s.run(0.2);
    expect(s.held()).toEqual([[60]]);
    s.run(3);
    expect(s.sounding()).toBe(0);
  });

  it('ends alone: the rest of its chord plays on', () => {
    const s = studio(track([region([note(0, 2, 60), note(0, 2, 64), note(0, 2, 67)])]));
    s.play();
    s.run(1);
    s.edit([region([note(0, 2, 60), note(0, 2, 67)])]);
    s.run(0.5);
    expect(s.held()).toEqual([[60, 67]]);
    s.run(3);
    expect(s.sounding()).toBe(0);
  });

  it('ends on the articulation it plays on, and no other', () => {
    const articulations = [{ id: 'leg', name: 'Legato', instrument: PAD }];
    const s = studio(track([region([note(0, 2, 60), note(0, 2, 60, 'leg')])], { articulations }));
    s.play();
    s.run(1);
    expect(s.held()).toEqual([[60], [60]]);
    s.edit([region([note(0, 2, 60)])]);
    s.run(0.1);
    expect(s.held()).toEqual([[60], []]);
    // (and a note put on the articulation as it sounds leaves the instrument's own)
    s.edit([region([note(0, 2, 60, 'leg')])]);
    s.run(0.1);
    expect(s.held()).toEqual([[], []]);
  });

  it('ends what a harmonizer made of it', () => {
    const midiFx = [newPlugin('harmonizer', { voice1: 2, voice2: 4 })];
    const s = studio(track(was, { midiFx }));
    s.play();
    s.run(1);
    expect(s.held()[0]?.length).toBe(3);
    s.edit([region([])]);
    s.run(3);
    expect(s.sounding()).toBe(0);
  });

  it('ends the arpeggio made of it', () => {
    const midiFx = [newPlugin('arpeggiator', { rate: 3, gate: 80 })];
    const chord = [60, 64, 67].map((p) => note(0, 8, p));
    const s = studio(track([region(chord)], { midiFx }));
    s.play();
    expect(level(s.run(1))).toBeGreaterThan(0.01);
    // (one key fewer: it plays on over the ones left)
    s.edit([region(chord.slice(0, 2))]);
    s.run(1);
    expect(level(s.run(1))).toBeGreaterThan(0.01);
    s.edit([region([])]);
    s.run(3);
    expect(s.sounding()).toBe(0);
    expect(level(s.run(1))).toBeLessThan(1e-6);
  });
});

describe('a note sounding when an edit leaves it there', () => {
  /** The song played for `seconds`, edited at 1 s or left alone. */
  const heard = (from: Region[], to: Region[] | null, seconds: number) => {
    const s = studio(track(from));
    s.play();
    const first = s.run(1);
    if (to) s.edit(to);
    const out = new Float32Array(Math.round(seconds * SR));
    out.set(first);
    out.set(s.run(seconds - 1), first.length);
    return out;
  };

  it('plays on to the sample through an edit somewhere else on its track', () => {
    const was = [region([note(0, 2), note(3, 4, 64)])];
    const untouched = heard(was, null, 5);
    expect(level(untouched.subarray(SR, 2 * SR))).toBeGreaterThan(0.01);
    const cc = { '1': [[SECOND * 6, 90]] as [number, number][] };
    for (const now of [
      [region([note(0, 2), note(3, 4, 64), note(6, 7, 72)])],
      [region([note(0, 2), note(3, 4, 64)], { cc })],
      [region([note(0, 2), note(3, 4, 64)]), region([note(9, 10)])],
      // (the same notes sent again)
      was,
    ])
      expect(same(heard(was, now, 5), untouched)).toBe(true);
    // the same pitch again where it ends: the first is itself to its end
    expect(same(heard(was, [region([note(0, 2), note(2, 3)])], 5), untouched, 1.99)).toBe(true);
  });

  it('plays on to the sample where another on its key overlaps it, in its region or another', () => {
    const one = [region([note(0, 3), note(2.5, 4)])];
    const two = [region([note(0, 3)]), region([note(2.5, 4)])];
    const doubled = [region([note(0, 3)]), region([note(0, 3)])];
    for (const was of [one, two, doubled]) {
      const untouched = heard(was, null, 5);
      expect(level(untouched.subarray(2 * SR, 3 * SR))).toBeGreaterThan(0.01);
      expect(same(heard(was, [...was, region([note(9, 10, 72)])], 5), untouched)).toBe(true);
    }
    // one of two gone: the other still has the key down, to its own end
    const s = studio(track(doubled));
    s.play();
    s.run(1);
    s.edit([region([note(0, 3)])]);
    s.run(1);
    expect(s.held()[0]?.length).toBeGreaterThan(0);
    s.run(3);
    expect(s.sounding()).toBe(0);
  });

  it('plays on to its new end, later or sooner', () => {
    const s = studio(track([region([note(0, 2)])]));
    s.play();
    s.run(1);
    s.edit([region([note(0, 4)])]);
    s.run(2);
    expect(s.held()).toEqual([[60]]);
    // (started sooner, and ending at 3.5 s: still under the playhead)
    s.edit([region([note(0.5, 3.5)])]);
    s.run(0.4);
    expect(s.held()).toEqual([[60]]);
    s.run(0.2);
    expect(s.held()).toEqual([[]]);
  });
});

describe('the pedal the song holds down', () => {
  const pedal = { '64': [[0, 127] as [number, number], [SECOND * 6, 0] as [number, number]] };
  const was = [region([note(0, 0.5)], { cc: pedal })];

  it('comes up when an edit takes its lane away, and what it held ends', () => {
    const s = studio(track(was));
    s.play();
    s.run(1);
    expect(s.inside().instruments[0]?.sustain).toBe(true);
    expect(s.sounding()).toBe(1);
    s.edit([region([note(0, 0.5)])]);
    s.run(2);
    expect(s.inside().instruments[0]?.sustain).toBe(false);
    expect(s.sounding()).toBe(0);
  });

  it('stays down through an edit that leaves it down there', () => {
    const s = studio(track(was));
    s.play();
    s.run(1);
    s.edit([
      region([note(0, 0.5), note(9, 10)], {
        cc: {
          '64': [
            [0, 127],
            [SECOND * 4, 0],
          ],
        },
      }),
    ]);
    s.run(2);
    expect(s.inside().instruments[0]?.sustain).toBe(true);
    expect(s.sounding()).toBe(1);
    s.run(2);
    expect(s.inside().instruments[0]?.sustain).toBe(false);
  });
});

describe('an edit around what is played live, a count-in and a cycle', () => {
  it('leaves the keys and the pedal a player holds on the same track', () => {
    const s = studio(track([region([note(0, 2)])]));
    s.play();
    s.run(0.5);
    s.send({ type: 'live', events: [0x90, 72, 100, 1, 0xb0, 64, 127, 1] });
    s.run(0.5);
    s.edit([region([])]);
    s.run(1);
    // (the song's note let go, under the player's pedal as at any note's end)
    expect(s.held()[0]).toContain(72);
    expect(s.inside().instruments[0]?.sustain).toBe(true);
    s.send({ type: 'live', events: [0xb0, 64, 0, 1] });
    s.run(1.5);
    expect(s.held()).toEqual([[72]]);
    s.send({ type: 'live', events: [0x80, 72, 0, 1] });
    s.run(2);
    expect(s.sounding()).toBe(0);
  });

  it('does nothing in a count-in before the song, and plays what is there when it starts', () => {
    const s = studio(track([region([note(0, 2)])]));
    s.play(0, 2);
    s.run(1);
    s.edit([region([note(0, 2, 67)])]);
    expect(s.inside().events.count).toBe(0);
    s.run(1.5);
    expect(s.held()).toEqual([[67]]);
  });

  it('ends a note in a count-in further into the song (the bar before, played)', () => {
    const s = studio(track([region([note(2, 8), note(2, 8, 67)])]));
    s.play(4, 2);
    s.run(1);
    expect(s.held()).toEqual([[60, 67]]);
    s.edit([region([note(2, 8, 67)])]);
    s.run(0.1);
    expect(s.held()).toEqual([[67]]);
  });

  it('counts from the playhead inside a cycle, whichever time around', () => {
    // (a note held over the cycle's end, and one that ends inside it)
    const was = [region([note(0, 8), note(0.2, 1.5, 67)])];
    const cycled = (now: Region[] | null) => {
      const s = studio(track(was));
      s.send({ type: 'cycle', on: true, start: 0, end: s.frame(2) });
      s.play();
      s.run(5);
      expect(s.held()).toEqual([[60, 67]]);
      if (now) s.edit(now);
      return s;
    };
    const untouched = cycled(null).run(3);
    expect(same(cycled([...was, region([note(9, 10)])]).run(3), untouched)).toBe(true);
    const s = cycled([region([note(0, 8)])]);
    s.run(0.1);
    expect(s.held()).toEqual([[60]]);
    s.edit([]);
    s.run(4);
    expect(s.sounding()).toBe(0);
  });

  it('sends nothing stopped, or where nothing sounds', () => {
    const s = studio(track([region([note(0, 1), note(3, 4)])]));
    s.edit([region([])]);
    expect(s.inside().events.count).toBe(0);
    s.edit([region([note(0, 1), note(3, 4)])]);
    s.play();
    s.run(2);
    s.edit([region([])]);
    expect(s.inside().events.count).toBe(0);
  });
});

describe('an edit while the song renders ahead', () => {
  const pedal = { '64': [[0, 127] as [number, number]] };
  const was = [region([note(0, 2)], { cc: pedal })];
  const ahead = (self: number) => ({
    ahead: { control: aheadControl(), data: aheadData(16), edges: 16, workers: 1, self },
  });

  it("sends the audio thread's twin of the track nothing: a pedal held there is the player's", () => {
    const s = studio(track(was), ahead(-1));
    s.play(1);
    s.edit([region([])]);
    expect(s.inside().events.count).toBe(0);
  });

  it('ends the note, and brings the pedal up, on the worker that plays it', () => {
    const s = studio(track(was), ahead(0));
    s.play();
    s.run(0.5);
    expect(s.held()).toEqual([[60]]);
    s.edit([region([])]);
    const { events } = s.inside();
    expect(Array.from({ length: events.count }, (_, i) => [events.kind[i], events.a[i], events.b[i]])).toEqual([
      [EV_OFF, 60, 0],
      [EV_CC, 64, 0],
    ]);
  });
});
