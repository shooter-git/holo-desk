/**
 * The note right where the song is put: Play on a beat, a locate to one, a cycle around to its start. A
 * note is at a fraction of a frame (at most tempos), the playhead at the nearest whole one, so the two are
 * up to half a frame apart: whichever comes first, that note is played, and the one on a cycle's end isn't.
 * And what plays along with the song by its place (the arpeggiator, the drummer), there and around it.
 */
import {
  type Note,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  type Plugin,
  PPQ,
  type Project,
  type Region,
} from '@holo/session';
import { describe, expect, it, vi } from 'vitest';
import { compileGraph, compileTempo, compileTrack, meterTicks, tickToFrame } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import {
  EV_BEND,
  EV_CC,
  EV_OFF,
  EV_ON,
  EV_PRESSURE,
  type HostedBridge,
  type HostedEvents,
  type Rendered,
  type RenderSource,
  renderSession,
} from '../src/index.ts';
import { type PartPlans, type PerformanceManifest, partWithin, planTrack } from '../src/parts.ts';

const BLOCK = 128;
/** Every whole tempo, and a few that aren't. */
const TEMPOS = [...Array.from({ length: 141 }, (_, i) => 60 + i), 97.3, 128.19, 144.44];

/** One of each kind: a beat before the frame it's nearest to, after it, on it, and half way between two (at 44.1 kHz). */
const FEW = [96, 97, 100, 120, 131, 160, 128.19];

/** An installed plugin that only writes down what it's sent: [frame, kind, key, velocity or value]. */
class Heard implements HostedBridge {
  at = 0;
  heard: [number, number, number, number][] = [];
  lead: number;
  constructor(lead: number) {
    this.lead = lead;
  }
  ready() {
    return true;
  }
  latency() {
    return 0;
  }
  ahead() {
    return this.lead;
  }
  sleeping() {
    return false;
  }
  setTransport() {}
  start(_key: string, _n: number, e: HostedEvents | null) {
    for (let i = 0; i < (e?.count ?? 0); i++)
      this.heard.push([
        this.at + ((e as HostedEvents).offset[i] as number),
        (e as HostedEvents).kind[i] as number,
        (e as HostedEvents).a[i] as number,
        (e as HostedEvents).b[i] as number,
      ]);
    return true;
  }
  finish() {
    return true;
  }
}

/** Two recorded notes that tell themselves apart by their sign, each with a slow attack: it begins early. */
const bowed = (attack: number): PerformanceManifest => ({
  kind: 'sus',
  release: 0.1,
  lag: 0,
  maxLead: 0.04,
  legatoSkip: 0.12,
  xfade: 0.14,
  pan: 0,
  width: 0.8,
  maxAttack: 0,
  rebow: 2.5,
  rows: [60, 84].map((midi, sample) => ({
    sample,
    midi,
    layer: 1,
    start: 0,
    attack,
    frames: 96000,
    tune: 0,
    gainDb: 0,
    loopStart: 48000,
    loopEnd: 72000,
    loopRho: 1,
  })),
  files: ['a.wav', 'b.wav'],
});

/** A note every half beat for 32 beats, each a key higher than the one before (from 20 up). */
const steps = Array.from({ length: 64 }, (_, i) => ({ t: (i * PPQ) / 2, d: PPQ / 2, p: 20 + i, v: 100 }));

function studio(
  bpm: number,
  {
    sr = 48000,
    lead = 0,
    notes = steps,
    fx = '',
    set = {} as Record<string, number>,
    length = 64,
    meter = undefined as Project['meter'] | undefined,
    cc = {} as Region['cc'],
    then = [] as Project['tempo'],
    more = [] as Region[],
  } = {},
) {
  const p = newProject('First note');
  p.tempo = [{ tick: 0, bpm }, ...then];
  if (meter) p.meter = meter;
  p.buses = [];
  p.master.inserts = [];
  const t = newTrack('Lead', {
    type: 'plugin',
    plugin: { format: 'clap', uid: 'x', name: 'X', vendor: 'V', version: '1', kind: 'instrument' },
    host: 'hst_a',
    hostName: 'Here',
  });
  t.id = 'trk_a';
  t.channel.sends = [];
  t.channel.inserts = [];
  t.midiFx = fx ? [newPlugin(fx, set)] : [];
  t.regions = [{ ...newRegion(0, PPQ * length), notes, cc }, ...more];
  p.tracks = [t];
  const segments = compileTempo(p, sr);
  const bridge = new Heard(lead);
  const core = new EngineCore(sr, () => {});
  core.hosted = bridge;
  const sequence = (now = notes) => {
    t.regions = t.regions.map((r) => ({ ...r, notes: now }));
    core.receive({ type: 'sequence', num: 1, events: compileTrack(t, segments) });
  };
  core.receive({ type: 'init', ring: null, meters: null, transport: null });
  core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
  const effects = (list: Plugin[]) => {
    t.midiFx = list;
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
  };
  effects(t.midiFx);
  sequence();
  const l = new Float32Array(BLOCK);
  const exact = (beat: number) => tickToFrame(segments, beat * PPQ);
  const frame = (beat: number) => Math.round(exact(beat));
  return {
    bridge,
    core,
    exact,
    frame,
    sequence,
    effects,
    /** Plays on for so many frames: the keys struck. */
    run: (frames: number): number[] => {
      bridge.heard = [];
      for (let k = Math.max(1, Math.ceil(frames / BLOCK)); k > 0; k--, bridge.at += BLOCK)
        core.process(l, l, undefined, bridge.at);
      return bridge.heard.filter(([, kind]) => kind === EV_ON).map(([, , key]) => key);
    },
    play: (beat: number) => core.receive({ type: 'play', frame: frame(beat), record: false, countIn: 0 }),
    stop: () => core.receive({ type: 'stop' }),
    locate: (beat: number) => core.receive({ type: 'locate', frame: frame(beat) }),
    cycle: (from: number, to: number, on = true) =>
      core.receive({ type: 'cycle', on, start: frame(from), end: frame(to) }),
  };
}

describe('the note where the song is put', () => {
  it('is played by Play and by a locate, at every tempo, once', () => {
    for (const sr of [44100, 48000])
      for (const bpm of TEMPOS)
        for (const lead of [0, 2560]) {
          const s = studio(bpm, { sr, lead });
          const name = `at ${bpm}, ${sr} Hz, ${lead} ahead`;
          s.play(7);
          expect(s.run(sr / 8).slice(0, 1), `Play ${name}`).toEqual([34]);
          s.locate(3);
          expect(s.run(sr / 8).slice(0, 1), `locate ${name}`).toEqual([26]);
          // the song sent again before anything has played from there, and Play while it plays there
          s.stop();
          s.play(5);
          s.sequence();
          const on = s.run(1);
          s.sequence();
          expect(
            [...on, ...s.run(sr / 8)].filter((key) => key === 30),
            `sent again ${name}`,
          ).toEqual([30]);
        }
  });

  it('starts every pass of a cycle, and the one on its end isn’t in it', () => {
    for (const sr of [44100, 48000])
      for (const lead of [0, 2560])
        for (const bpm of sr === 48000 && lead === 0 ? TEMPOS : FEW) {
          const s = studio(bpm, { sr, lead });
          s.cycle(7, 8);
          s.play(7);
          const on = s.run((s.exact(8) - s.exact(7)) * 3.6 - lead);
          expect(on.slice(0, 7), `at ${bpm}, ${sr} Hz, ${lead} ahead`).toEqual([34, 35, 34, 35, 34, 35, 34]);
          // each note's end comes before it's struck again
          const held = new Set<number>();
          for (const [, kind, key] of s.bridge.heard)
            if (kind === EV_ON) {
              expect(held.has(key)).toBe(false);
              held.add(key);
            } else if (kind === EV_OFF) held.delete(key);
        }
  });

  it('is still to come when the cycle is turned off right on its end', () => {
    for (const bpm of TEMPOS) {
      const s = studio(bpm);
      // (from a whole number of blocks before the cycle's end: a block ends right on it)
      s.cycle(5, 7);
      s.core.receive({ type: 'play', frame: s.frame(7) - 20 * BLOCK, record: false, countIn: 0 });
      const before = s.run(20 * BLOCK);
      expect(before, `at ${bpm}`).not.toContain(34);
      s.cycle(5, 7, false);
      expect(
        s.run(20 * BLOCK).filter((key) => key === 34),
        `at ${bpm}`,
      ).toEqual([34]);
    }
  });

  it('ends when an edit has it end there, the cycle turned off with it', () => {
    const long = [{ t: PPQ * 5, d: PPQ * 6, p: 40, v: 100 }];
    for (const lead of [0, 2560])
      for (const bpm of TEMPOS) {
        const s = studio(bpm, { lead, notes: long });
        s.cycle(4, 8);
        // (from a whole number of blocks before the cycle's end, which what's read ends right on too)
        const blocks = Math.floor((s.frame(8) - s.frame(5) + 200) / BLOCK);
        s.core.receive({ type: 'play', frame: s.frame(8) - blocks * BLOCK, record: false, countIn: 0 });
        s.run(blocks * BLOCK - lead);
        expect(
          s.bridge.heard.map(([, kind]) => kind),
          `at ${bpm}, ${lead} ahead`,
        ).toEqual([EV_ON]);
        s.sequence([{ ...(long[0] as (typeof long)[0]), d: PPQ * 3 }]);
        s.cycle(4, 8, false);
        s.run(30 * BLOCK);
        const ends = s.bridge.heard.filter(([, kind, key]) => kind === EV_OFF && key === 40);
        expect(ends.length, `ended at ${bpm}, ${lead} ahead`).toBeGreaterThan(0);
      }
  });

  it('has every pass at the level it had there, over the last bars of a passage that’s repeated', () => {
    // (played, the passage is a part of its own each time: the first has the next section's level right on its
    // end, where the second starts with the passage's own)
    for (const lead of [0, 2560])
      for (const bpm of lead ? FEW : TEMPOS) {
        const cc = (...points: [number, number][]) => ({ 11: points });
        const s = studio(bpm, {
          lead,
          notes: [],
          length: 8,
          cc: cc([0, 40], [PPQ * 8, 110]),
          more: [{ ...newRegion(PPQ * 8, PPQ * 8), notes: [], cc: cc([0, 40]) }],
        });
        s.cycle(4, 8);
        s.play(0);
        s.run((s.exact(8) - s.exact(0)) * 1.2);
        const level = s.bridge.heard.filter(([, kind, key]) => kind === EV_CC && key === 11).at(-1)?.[3];
        expect(level, `at ${bpm}, ${lead} ahead`).toBe(40);
      }
  });

  /** What a track's controllers stand at by the end of what it was sent, by lane (128 the bend, 129 the pressure). */
  const stands = (heard: number[][]) => {
    const at: Record<string, number> = {};
    for (const [, kind, a, b] of heard as [number, number, number, number][])
      if (kind === EV_CC) at[a] = b;
      else if (kind === EV_BEND) at.pb = a;
      else if (kind === EV_PRESSURE) at.at = a;
    return at;
  };

  it('has every lane as it’s written there each time around, whatever the pass did with it', () => {
    const cc: Region['cc'] = {
      7: [
        [0, 60],
        [PPQ * 6, 120],
      ],
      11: [
        [0, 100],
        [PPQ * 6, 40],
      ],
      1: [
        [0, 20],
        [PPQ * 6, 110],
      ],
      at: [
        [0, 10],
        [PPQ * 6, 90],
      ],
      pb: [
        [0, 1000],
        [PPQ * 6, -3000],
      ],
      64: [
        [0, 127],
        [PPQ * 6, 0],
      ],
    };
    for (const lead of [0, 2560])
      for (const bpm of FEW)
        for (const from of [0, 4]) {
          const s = studio(bpm, { lead, notes: [], cc });
          s.cycle(4, 8);
          s.play(from);
          s.run(s.exact(8) - s.exact(from) - lead);
          const was = s.bridge.heard;
          // (a little into the next pass, and the one after)
          for (let pass = 2; pass < 4; pass++) {
            s.run(pass === 2 ? 4 * BLOCK : s.exact(4));
            expect(stands([...was, ...s.bridge.heard]), `pass ${pass} at ${bpm}, ${lead} ahead, from ${from}`).toEqual({
              7: 60,
              11: 100,
              1: 20,
              at: 10,
              pb: 1000,
              64: 127,
            });
          }
        }
  });

  it('sends nothing of its own where a cycle’s lanes come round right, or it moves none', () => {
    // (the pedal and the bend let go, as ever)
    const rest = [
      [EV_CC, 64, 0],
      [EV_BEND, 0, 0],
    ];
    const sent = (cc: Region['cc']) => {
      const s = studio(120, { notes: [], cc });
      s.cycle(4, 8);
      s.play(4);
      s.run(s.exact(4) - 4 * BLOCK);
      s.run(8 * BLOCK);
      return s.bridge.heard.map(([, kind, a, b]) => [kind, a, b]);
    };
    expect(sent({})).toEqual(rest);
    expect(
      sent({
        11: [
          [0, 90],
          [PPQ * 5, 90],
          [PPQ * 6, 40],
          [PPQ * 7, 90],
        ],
      }),
    ).toEqual(rest);
    expect(
      sent({
        11: [
          [PPQ * 4, 90],
          [PPQ * 6, 40],
        ],
      }),
    ).toEqual([...rest, [EV_CC, 11, 90]]);
    // (before the cycle alone: it isn't moved in it)
    expect(sent({ 11: [[PPQ * 2, 90]] })).toEqual(rest);
  });

  it('leaves alone a lane written anew before the cycle’s first note, which only the tails would be heard to jump by', () => {
    const sent = (first: number, at = 10) => {
      const s = studio(120, { notes: [{ t: first, d: PPQ, p: 60, v: 100 }], cc: { at: [[at, 50]] } });
      s.cycle(0, 4);
      s.play(0);
      s.run(s.exact(4) - 2 * BLOCK);
      s.run(8 * BLOCK);
      return s.bridge.heard.filter(([, kind]) => kind === EV_PRESSURE).map(([, , v]) => v);
    };
    expect(sent(20)).toEqual([50]);
    // (nor so soon after it)
    expect(sent(0)).toEqual([50]);
    // written later, the note before it is as the first time
    expect(sent(0, PPQ)).toEqual([0]);
  });

  it('has a networked plugin at the right level when the cycle changes within what it’s been sent', () => {
    type Studio = ReturnType<typeof studio>;
    /** The notes sent once the cycle changes, 0.1 s before its end (it has been sent past there), each with its level. */
    const levels = (cc: [number, number][], before: (s: Studio) => void, change: (s: Studio) => void) => {
      const s = studio(120, { lead: 9600, notes: steps, cc: { 11: cc } });
      before(s);
      s.play(4);
      s.run(s.exact(4) - 4800);
      const was = s.bridge.heard;
      change(s);
      s.run(s.exact(3));
      let level = Number.NaN;
      for (const [, kind, a, b] of was) if (kind === EV_CC && a === 11) level = b;
      return s.bridge.heard.flatMap(([, kind, a, b]) => {
        if (kind === EV_CC && a === 11) level = b;
        return kind === EV_ON ? [`${a}@${level}`] : [];
      });
    };
    // turned off: the song goes on at the level it came to
    const swell: [number, number][] = [
      [0, 100],
      [PPQ * 7, 40],
    ];
    const on = levels(
      swell,
      (s) => s.cycle(4, 8),
      (s) => s.cycle(4, 8, false),
    );
    expect(on.slice(0, 3)).toEqual(['36@40', '37@40', '38@40']);
    // turned on: back to its start, at the level there, not the next section's
    const back = levels(
      [...swell, [PPQ * 8, 20]],
      () => {},
      (s) => s.cycle(4, 8),
    );
    expect(back.slice(0, 6)).toEqual(['28@100', '29@100', '30@100', '31@100', '32@100', '33@100']);
  });

  it('is at its own frame while the song plays on, as it always was', () => {
    for (const bpm of TEMPOS) {
      const s = studio(bpm);
      s.play(0);
      s.run(s.exact(8));
      const at = s.bridge.heard.filter(([, kind]) => kind === EV_ON).map(([frame]) => frame);
      expect(at.slice(0, 16), `at ${bpm}`).toEqual(Array.from({ length: 16 }, (_, i) => Math.floor(s.exact(i / 2))));
    }
  });

  it('is there for the arpeggiator and the drummer: their step on the beat, once', () => {
    for (const sr of [44100, 48000])
      for (const lead of [0, 2560])
        for (const bpm of lead === 0 ? TEMPOS : FEW)
          for (const beat of FEW.includes(bpm) ? [8, 13, 19, 27, 35] : [8, 13]) {
            const name = `at ${bpm}, ${sr} Hz, ${lead} ahead, beat ${beat}`;
            const drums = studio(bpm, { sr, lead, fx: 'drummer', notes: [] });
            drums.play(beat);
            expect(drums.run(BLOCK).length, `drummer ${name}`).toBeGreaterThan(0);
            const note = { t: PPQ * beat, d: PPQ, p: 60, v: 100 };
            const arp = studio(bpm, { sr, lead, fx: 'arpeggiator', notes: [note] });
            arp.play(beat);
            expect(arp.run(BLOCK), `arpeggiator ${name}`).toHaveLength(1);
          }
  });

  it('is struck on one side of the cycle’s end by the drummer, a block ending right on it', () => {
    for (const sr of [44100, 48000])
      for (const bpm of TEMPOS)
        for (const from of FEW.includes(bpm) ? [4, 9, 15, 17, 19, 21, 23] : [4, 9]) {
          const s = studio(bpm, { sr, fx: 'drummer', notes: [] });
          s.cycle(from, from + 4);
          const blocks = 20;
          s.core.receive({ type: 'play', frame: s.frame(from + 4) - blocks * BLOCK, record: false, countIn: 0 });
          s.run((blocks + 4) * BLOCK);
          // (the closed hat, on every beat: one there, within a block of the end)
          const hats = s.bridge.heard.filter(([at, kind, key]) => kind === EV_ON && key === 42 && at > 15 * BLOCK);
          expect(hats.length, `at ${bpm}, ${sr} Hz, from beat ${from}`).toBe(1);
        }
  });

  it('isn’t struck twice where the song slows down on it', () => {
    // (the beat is in the last half frame of a block: the next begins at the new tempo, a little before its end)
    const then = [{ tick: 4 * PPQ, bpm: 102 }];
    for (const fx of ['drummer', 'arpeggiator']) {
      const notes = fx === 'drummer' ? [] : [{ t: 0, d: PPQ * 8, p: 60, v: 100 }];
      const s = studio(136, { sr: 44100, fx, notes, then });
      s.play(0);
      const near = s.exact(4);
      s.run(near + 4 * BLOCK);
      const at = s.bridge.heard.filter(([x, kind, key]) => kind === EV_ON && key !== 42 && Math.abs(x - near) < BLOCK);
      expect(at.length, fx).toBe(1);
    }
  });
});

describe('what plays along with the song', () => {
  const on = (s: ReturnType<typeof studio>) => s.bridge.heard.filter(([, kind]) => kind === EV_ON);
  /** A key held live, for an arpeggio wherever the song is. */
  const hold = (s: ReturnType<typeof studio>) => {
    s.core.receive({ type: 'live', events: [0x90, 60, 100, 1] });
    s.run(BLOCK);
  };

  it('is swung by the arpeggiator’s Swing: every other step late by it, wherever a block falls', () => {
    for (const sr of [44100, 48000])
      for (const bpm of FEW)
        for (const lead of [0, 2560]) {
          const s = studio(bpm, { sr, lead, notes: [], fx: 'arpeggiator', set: { swing: 60 } });
          hold(s);
          // (put between a late step's even place and its own, it's still to come)
          s.play(4.3);
          s.run(s.frame(8.2) - s.frame(4.3));
          const at = on(s).map(([frame]) => frame - (lead ? 0 : s.bridge.at));
          const from = at[0] as number;
          for (let i = 0; i < 14; i++) {
            const beat = (k: number) => k / 4 + (k % 2 ? 0.6 * 0.125 : 0);
            const due = s.exact(beat(17 + i)) - s.exact(beat(17));
            // (read ahead, the first few come quicker, to be in time)
            if (lead && i < 6) continue;
            expect(
              Math.abs((at[i] as number) - from - due),
              `step ${i} at ${bpm}, ${sr} Hz, ${lead} ahead`,
            ).toBeLessThan(lead ? 2561 : 1.01);
          }
          expect(at.length).toBeGreaterThanOrEqual(14);
        }
  });

  it('gives an arpeggio’s notes their whole length where the song slows down', () => {
    const then = Array.from({ length: 16 }, (_, i) => ({ tick: (i + 9) * (PPQ / 2), bpm: 120 - 4 * i }));
    for (const lead of [0, 2560]) {
      const s = studio(120, { lead, notes: [], fx: 'arpeggiator', then });
      hold(s);
      s.play(4);
      s.run(s.frame(11) - s.frame(4));
      const starts = on(s).map(([frame]) => frame);
      const ends = s.bridge.heard.filter(([, kind]) => kind === EV_OFF).map(([frame]) => frame);
      expect(starts.length).toBeGreaterThan(26);
      for (const [i, frame] of starts.slice(6, -1).entries())
        expect((ends.find((x) => x > frame) as number) - frame, `note ${i + 6}, ${lead} ahead`).toBeGreaterThan(4500);
    }
  });

  it('starts every pass of a cycle where it is in the song, whatever its length', () => {
    for (const fx of ['arpeggiator', 'drummer'])
      for (const bpm of FEW)
        for (const to of [6.6, 7, 7.125]) {
          const s = studio(bpm, { notes: [], fx, set: fx === 'drummer' ? { fills: 0, complexity: 70 } : {} });
          if (fx === 'arpeggiator') hold(s);
          s.cycle(4, to);
          const length = s.frame(to) - s.frame(4);
          s.play(4);
          const start = s.bridge.at;
          s.run(length * 5);
          const passes = Array.from({ length: 4 }, (_, k) =>
            on(s)
              .map(([frame, , key]) => [frame - start - k * length, key] as const)
              .filter(([frame]) => frame >= 0 && frame < length),
          );
          const name = `${fx} at ${bpm}, 4 to ${to}`;
          expect(passes[0]?.length, name).toBeGreaterThan(5);
          for (const pass of passes) {
            expect(
              pass.map(([, key]) => key),
              name,
            ).toEqual(passes[0]?.map(([, key]) => key));
            for (const [i, [frame]] of pass.entries())
              expect(Math.abs(frame - (passes[0]?.[i]?.[0] as number)), name).toBeLessThan(1.01);
          }
        }
  });

  it('is struck once at the cycle’s end where the tempo changes just before it, or on it', () => {
    for (const fx of ['arpeggiator', 'drummer'])
      for (const [back, change, sr] of [
        [1, 0.8, 48000],
        [2, 0.8, 48000],
        [4, 0.8, 44100],
        [0, 1.25, 44100],
        [0, 1.25, 48000],
        [1, 1.5, 44100],
      ] as const)
        for (let bpm = 70; bpm < 180; bpm += 3) {
          const then = [{ tick: 8 * PPQ - back, bpm: Math.round(bpm * change) }];
          const set = fx === 'drummer' ? { fills: 0, complexity: 0 } : undefined;
          const s = studio(bpm, { sr, notes: [], fx, then, ...(set ? { set } : {}) });
          if (fx === 'arpeggiator') hold(s);
          s.cycle(4, 8);
          // a block ends right on the cycle's end
          s.core.receive({ type: 'play', frame: s.frame(8) - 20 * BLOCK, record: false, countIn: 0 });
          const turn = s.bridge.at + 20 * BLOCK;
          s.run(24 * BLOCK);
          const near = on(s).filter(([frame, , key]) => Math.abs(frame - turn) < 60 && key !== 42 && key !== 44);
          expect(
            near.map(([frame]) => frame - turn),
            `${fx} at ${bpm}, ${sr} Hz, ${back} ticks, ${change}`,
          ).toEqual([0]);
        }
  });

  it('has every hit of the drummer’s once in bars of any meter', () => {
    const meters: Project['meter'][] = [
      [{ tick: 0, num: 3, den: 4 }],
      [{ tick: 0, num: 6, den: 8 }],
      [{ tick: 0, num: 7, den: 8 }],
      [
        { tick: 0, num: 4, den: 4 },
        { tick: PPQ * 8, num: 3, den: 4 },
      ],
    ];
    const hits = (bpm: number, meter: Project['meter'], genre: number) => {
      const s = studio(bpm, { notes: [], fx: 'drummer', set: { fills: 0, genre }, meter });
      s.play(0);
      const from = s.bridge.at;
      s.run(s.frame(23.9));
      return on(s).map(([frame, , key]) => `${Math.round(((frame - from) * bpm * 12) / (60 * 48000))} ${key}`);
    };
    // (at 123 no step is on a block's edge; at these, many are)
    for (const meter of meters)
      for (const genre of [0, 9])
        for (const bpm of [90, 120, 125, 180])
          expect(
            hits(bpm, meter, genre),
            `${meter.length} ${meter[0]?.num}/${meter[0]?.den}, ${genre} at ${bpm}`,
          ).toEqual(hits(123, meter, genre));
  });

  it('is there for a drummer whose track had come to rest', () => {
    const p = newProject('Rested');
    p.buses = [];
    p.master.inserts = [];
    const t = newTrack('Kit', { type: 'synth', preset: 'Drum Synth' });
    t.channel.sends = [];
    t.midiFx = [newPlugin('drummer')];
    p.tracks = [t];
    const segments = compileTempo(p, 48000);
    const core = new EngineCore(48000, () => {});
    core.rest = true;
    core.receive({ type: 'init', ring: null, meters: null, transport: null });
    core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
    const l = new Float32Array(BLOCK);
    let at = 0;
    const loudest = (frames: number) => {
      let most = 0;
      for (let k = 0; k < frames / BLOCK; k++, at += BLOCK) {
        core.process(l, l, undefined, at);
        for (const x of l) most = Math.max(most, Math.abs(x));
      }
      return most;
    };
    expect(loudest(48000 * 6)).toBe(0);
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
    expect(loudest(48000)).toBeGreaterThan(0.1);
    core.receive({ type: 'stop' });
    loudest(48000);
    // (and after a count-in as long)
    core.receive({ type: 'play', frame: 0, record: false, countIn: 48000 * 6 });
    loudest(48000 * 6);
    expect(loudest(48000)).toBeGreaterThan(0.1);
  });

  it('is there for an installed effect that plays by itself, on a track that had come to rest', () => {
    const p = newProject('Sequenced');
    p.buses = [];
    p.master.inserts = [];
    const t = newTrack('Lead', { type: 'synth', preset: 'Soft Keys' });
    t.channel.sends = [];
    t.midiFx = [{ id: 'fx_seq', type: 'hosted', bypass: false, params: {} }];
    p.tracks = [t];
    const segments = compileTempo(p, 48000);
    const core = new EngineCore(48000, () => {});
    core.rest = true;
    let playing = false;
    let asked = 0;
    core.hosted = {
      ready: () => true,
      latency: () => 0,
      sleeping: () => false,
      setTransport: (x) => {
        playing = x.playing;
      },
      start: () => {
        asked++;
        return true;
      },
      finish: () => true,
      events: (_key, out) => {
        if (playing && asked % 100 === 1) out.push(0, EV_ON, 60, 100);
        if (asked % 100 === 50) out.push(0, EV_OFF, 60, 0);
      },
    };
    core.receive({ type: 'init', ring: null, meters: null, transport: null });
    core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
    const l = new Float32Array(BLOCK);
    let at = 0;
    const loudest = (frames: number) => {
      let most = 0;
      for (let k = 0; k < frames / BLOCK; k++, at += BLOCK) {
        core.process(l, l, undefined, at);
        for (const x of l) most = Math.max(most, Math.abs(x));
      }
      return most;
    };
    loudest(48000 * 6);
    // (at rest by now: it isn't asked for anything)
    asked = 0;
    expect(loudest(4800)).toBe(0);
    expect(asked).toBe(0);
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
    expect(loudest(48000)).toBeGreaterThan(0.01);
    // (with nothing from it, it's asked still, but the instrument and the plugins after it rest)
    const events = core.hosted.events;
    core.hosted.events = () => {};
    loudest(48000 * 8);
    asked = 0;
    expect(loudest(BLOCK * 10)).toBe(0);
    expect(asked).toBe(10);
    expect((core as unknown as { trackOrder: { resting: boolean }[] }).trackOrder[0]?.resting).toBe(true);
    core.hosted.events = events;
    expect(loudest(48000)).toBeGreaterThan(0.01);
  });

  it('ends a note of an arpeggio played in a count-in', () => {
    const s = studio(120, { notes: [], fx: 'arpeggiator' });
    s.core.receive({ type: 'play', frame: 0, record: false, countIn: 96000 });
    s.run(30000);
    s.core.receive({ type: 'live', events: [0x90, 60, 100, 1] });
    s.run(6400);
    const struck = on(s).length;
    s.core.receive({ type: 'live', events: [0x80, 60, 0, 1] });
    s.run(6000);
    expect(struck).toBe(1);
    expect(s.bridge.heard.filter(([, kind, key]) => kind === EV_OFF && key === 60).length).toBe(1);
  });

  it('is struck once in a count-in too', () => {
    for (const bpm of [75, 100, 120]) {
      const s = studio(bpm, { notes: [], fx: 'arpeggiator', set: { rate: bpm === 75 ? 3 : 1 } });
      const beats = (n: number) => Math.round((n * 60 * 48000) / bpm);
      s.core.receive({ type: 'play', frame: 0, record: false, countIn: beats(4) });
      s.core.receive({ type: 'live', events: [0x90, 60, 100, 1] });
      s.run(beats(4));
      const at = on(s).map(([frame]) => frame);
      expect(at.length).toBeGreaterThan(6);
      for (let i = 1; i < at.length; i++)
        expect((at[i] as number) - (at[i - 1] as number), `at ${bpm}`).toBeGreaterThan(1000);
    }
  });

  it('is the new bar’s own where the meter changes', () => {
    const met = (from: number, to: number): Project['meter'] => [
      { tick: 0, num: from, den: 4 },
      { tick: PPQ * from * 7, num: to, den: 4 },
      { tick: PPQ * (from * 7 + to), num: 4, den: 4 },
    ];
    // (the fourth and the eighth bar of a phrase may end in a fill, as long as the bar)
    const downbeat = (from: number, to: number, fills: number, before: number) => {
      const s = studio(121, { notes: [], fx: 'drummer', set: { fills }, meter: met(from, to) });
      const bar = from * 7;
      s.play(bar - before);
      const at = s.bridge.at + s.frame(bar) - s.frame(bar - before);
      s.run(s.frame(bar) - s.frame(bar - before) + 3000);
      return on(s)
        .filter(([frame]) => Math.abs(frame - at) < 100)
        .map(([, , key, vel]) => `${key} ${Math.round(vel)}`);
    };
    for (const [from, to] of [
      [3, 4],
      [2, 4],
      [4, 3],
      [4, 2],
    ] as const)
      for (const fills of [20, 40, 60, 80, 100])
        expect(downbeat(from, to, fills, 1), `${from} to ${to}, Fills ${fills}`).toEqual(downbeat(from, to, fills, 0));
  });

  it('stops with the song, whatever is held and however slow its tail', () => {
    for (const fx of ['arpeggiator', 'repeat', 'drummer'])
      for (const rate of [0, 1, 3])
        for (const then of [
          [],
          [{ tick: PPQ * 8.25, bpm: 110 }],
          Array.from({ length: 12 }, (_, i) => ({ tick: PPQ * (7.5 + i / 4), bpm: 118 - 4 * i })),
        ] as Project['tempo'][]) {
          const held = [{ t: 0, d: 32 * PPQ, p: 60, v: 100 }];
          const s = studio(120, { notes: held, fx, set: fx === 'drummer' ? {} : { rate }, then });
          s.core.receive({ type: 'play', frame: 0, record: false, countIn: 0, end: s.frame(8) });
          s.run(s.frame(8) + 48000 * 3);
          const at = on(s).map(([frame]) => frame);
          expect(at.length).toBeGreaterThan(6);
          expect(
            at.filter((f) => f >= s.frame(8) - 1),
            `${fx}, ${rate}, ${then.length} tempos`,
          ).toEqual([]);
        }
  });

  it('echoes on past the song’s end, as a delay does', () => {
    const s = studio(120, { notes: [{ t: 7.5 * PPQ, d: PPQ / 4, p: 60, v: 100 }], fx: 'repeat', set: { count: 6 } });
    s.core.receive({ type: 'play', frame: 0, record: false, countIn: 0, end: s.frame(8) });
    expect(s.run(s.frame(8) + 48000 * 3)).toHaveLength(7);
  });

  it('doesn’t play on for good when what comes before it is taken away', () => {
    for (const before of ['drummer', 'chord', 'scale', 'harmonizer'])
      for (const after of ['repeat', 'arpeggiator'])
        for (const change of ['bypassed', 'removed'])
          for (const wait of [30000, 30300, 36000, 42000]) {
            const first = newPlugin(before, before === 'scale' ? { transpose: 3 } : {});
            const then = newPlugin(after, {});
            const s = studio(120, { notes: [] });
            s.effects([first, then]);
            s.play(0);
            if (before !== 'drummer') hold(s);
            s.run(wait);
            s.effects(change === 'removed' ? [then] : [{ ...first, bypass: true }, then]);
            s.core.receive({ type: 'live', events: [0x80, 60, 0, 1] });
            s.run(6000);
            expect(s.run(48000), `${after} after a ${before} ${change} at ${wait}`).toEqual([]);
          }
  });

  it('plays on over a held chord when an effect before it is switched, and ends with the chord', () => {
    const chord = [60, 64, 67].map((p) => ({ t: 0, d: 8 * PPQ - 20, p, v: 96 }));
    for (const before of ['scale', 'chord', 'harmonizer', 'repeat', 'drummer'])
      for (const after of ['repeat', 'arpeggiator'])
        for (const on of before === 'drummer' ? [true] : [true, false]) {
          const first = newPlugin(before, {});
          const then = newPlugin(after, {});
          const name = `${after} after a ${before} switched ${on ? 'off' : 'on'}`;
          const s = studio(120, { notes: chord });
          s.effects([{ ...first, bypass: !on }, then]);
          s.play(0);
          s.run(s.frame(2));
          s.effects([{ ...first, bypass: on }, then]);
          // (four a beat from the arpeggiator, twelve from three rolls)
          const heard = s.run(s.frame(7.5) - s.frame(2)).length;
          expect(heard, name).toBeGreaterThan(after === 'repeat' ? 60 : 20);
          s.run(s.frame(8.5) - s.frame(7.5));
          expect(s.run(s.frame(12) - s.frame(8.5)), `${name}, after the chord`).toEqual([]);
        }
  });

  it('ends with its key when an effect comes in front of it, the only one until then', () => {
    for (const before of ['repeat', 'arpeggiator', 'scale'])
      for (const after of ['repeat', 'arpeggiator']) {
        const then = newPlugin(after, {});
        const s = studio(120, { notes: [] });
        s.effects([then]);
        s.play(0);
        hold(s);
        s.run(30000);
        s.effects([newPlugin(before, before === 'scale' ? { transpose: 12 } : {}), then]);
        s.run(12000);
        s.core.receive({ type: 'live', events: [0x80, 60, 0, 1] });
        s.run(6000);
        expect(s.run(96000), `${after} after a new ${before}`).toEqual([]);
      }
  });

  it('still starts each latched chord afresh once an effect before it is switched off', () => {
    const [first, then] = [newPlugin('harmonizer', {}), newPlugin('arpeggiator', { latch: 1 })];
    // (the song has the held key too, on beat 1)
    const s = studio(120, { notes: [{ t: PPQ, d: PPQ, p: 60, v: 100 }] });
    const live = (...events: number[]) => {
      s.core.receive({ type: 'live', events });
      s.run(6000);
    };
    s.effects([first, then]);
    s.play(0);
    live(0x90, 60, 100, 1);
    s.effects([{ ...first, bypass: true }, then]);
    // (the harmony's key, a third up, struck for itself)
    live(0x90, 64, 100, 1);
    live(0x80, 64, 0, 1);
    s.run(12000);
    live(0x80, 60, 0, 1);
    s.run(24000);
    for (const chord of [
      [48, 52, 55],
      [50, 53, 57],
    ]) {
      for (const key of chord) live(0x90, key, 100, 1);
      for (const key of chord) live(0x80, key, 0, 1);
      expect(new Set(s.run(48000))).toEqual(new Set(chord));
    }
  });

  it('still starts each latched chord afresh after a Stop between the ends of two notes on one key', () => {
    const notes = [
      { t: 0, d: 2 * PPQ, p: 60, v: 100 },
      { t: PPQ, d: 2 * PPQ, p: 60, v: 100 },
    ];
    const s = studio(120, { notes, fx: 'arpeggiator', set: { latch: 1 } });
    s.play(0);
    s.run(s.frame(2.5));
    s.stop();
    s.run(BLOCK * 4);
    s.play(8);
    for (const chord of [
      [48, 52, 55],
      [50, 53, 57],
    ]) {
      for (const kind of [0x90, 0x80])
        for (const key of chord) {
          s.core.receive({ type: 'live', events: [kind, key, kind === 0x90 ? 100 : 0, 1] });
          s.run(6000);
        }
      expect(new Set(s.run(48000))).toEqual(new Set(chord));
    }
  });

  it('keeps a latched chord a hand holds over a jump, where the song had its keys too', () => {
    const chord = [60, 64, 67];
    for (const jump of ['around the cycle', 'a locate', 'Play again']) {
      const s = studio(120, {
        notes: chord.map((p) => ({ t: PPQ, d: PPQ, p, v: 100 })),
        fx: 'arpeggiator',
        set: { latch: 1, rate: 5 },
      });
      if (jump === 'around the cycle') s.cycle(0, 4);
      s.play(0);
      s.run(s.frame(1.5));
      for (const key of chord) s.core.receive({ type: 'live', events: [0x90, key, 100, 1] });
      s.run(s.frame(jump === 'around the cycle' ? 2.6 : 2));
      if (jump === 'a locate') s.locate(0);
      if (jump === 'Play again') s.play(0);
      s.run(BLOCK * 8);
      // (one more key, the others still down, before the song has the chord again)
      s.core.receive({ type: 'live', events: [0x90, 71, 100, 1] });
      s.run(BLOCK * 8);
      expect(new Set(s.run(s.frame(0.7))), jump).toEqual(new Set([...chord, 71]));
    }
  });

  it('is on the beat after its Rate is changed as it plays', () => {
    for (const [from, to, beats] of [
      [3, 1, 0.5],
      [3, 0, 1],
      [4, 3, 0.25],
      [2, 1, 0.5],
    ] as const) {
      const arp = newPlugin('arpeggiator', { rate: from });
      const s = studio(120, { notes: [] });
      s.effects([arp]);
      s.play(0);
      hold(s);
      s.run(s.frame(2.6));
      s.effects([{ ...arp, params: { ...arp.params, rate: to } }]);
      const at = s.bridge.at;
      const song = s.frame(2.6) + BLOCK * 2;
      s.run(s.frame(8));
      const off = on(s).map(([frame]) => {
        const beat = (frame - at + song) / 24000 / beats;
        return Math.abs(beat - Math.round(beat)) * beats * 24000;
      });
      expect(off.length, `${from} to ${to}`).toBeGreaterThan(5);
      expect(Math.max(...off), `${from} to ${to}`).toBeLessThan(BLOCK * 2);
    }
  });

  it('strikes nothing on the last frames of an export that ends inside a roll', () => {
    for (let bpm = 60; bpm < 140; bpm += 3)
      for (const from of [0, 1, 3]) {
        const s = studio(bpm, { notes: [{ t: from * PPQ, d: 16 * PPQ, p: 60, v: 100 }], fx: 'repeat', sr: 44100 });
        s.core.receive({ type: 'play', frame: 0, record: false, countIn: 0, end: s.frame(5) });
        s.run(s.frame(5) + 44100);
        const last = on(s).at(-1)?.[0] ?? 0;
        expect(s.frame(5) - last, `at ${bpm} from ${from}`).toBeGreaterThan(1000);
      }
  });

  it('plays on when what comes before it leaves its keys alone', () => {
    const [first, then] = [newPlugin('velocity', {}), newPlugin('arpeggiator', {})];
    const s = studio(120, { notes: [] });
    s.effects([first, then]);
    s.play(0);
    hold(s);
    s.run(30000);
    s.effects([{ ...first, bypass: true }, then]);
    expect(s.run(48000).length).toBeGreaterThan(3);
  });

  it('is as long as the groove has it with any Swing', () => {
    for (const swing of [21, 22, 25]) {
      const s = studio(120, { notes: [], fx: 'drummer', set: { fills: 0, complexity: 100, swing } });
      s.play(0);
      s.run(48000 * 4);
      const { heard } = s.bridge;
      for (const [i, [frame, kind, key]] of heard.entries()) {
        if (kind !== EV_ON || frame > 48000 * 3) continue;
        const end = heard.find((e, j) => j > i && e[1] === EV_OFF && e[2] === key)?.[0] as number;
        expect(end - frame, `${key} at ${frame}, Swing ${swing}`).toBeGreaterThan(1000);
      }
    }
  });

  it('crashes out of a fill into the cycle’s next pass, wherever the blocks fall', () => {
    for (const bpm of [120, 97, 131]) {
      const s = studio(bpm, { notes: [], fx: 'drummer', set: { fills: 100 } });
      s.cycle(0, 16);
      s.play(12);
      const turn = s.bridge.at + s.frame(16) - s.frame(12);
      s.run(turn - s.bridge.at + 9600);
      expect(
        on(s)
          .filter(([, , key]) => key === 49)
          .map(([frame]) => frame - turn),
        `at ${bpm}`,
      ).toEqual([0]);
      // (and not out of nothing)
      s.stop();
      s.run(BLOCK);
      s.play(0);
      s.run(9600);
      expect(on(s).some(([, , key]) => key === 49)).toBe(false);
    }
  });

  it('ends a note on a plugin whose networked host is back just as the cycle goes around', () => {
    const s = studio(120, { notes: [{ t: PPQ * 7, d: PPQ * 4, p: 60, v: 100 }] });
    s.cycle(4, 8);
    s.core.receive({ type: 'play', frame: s.frame(8) - 200 * BLOCK, record: false, countIn: 0 });
    s.run(200 * BLOCK);
    s.bridge.lead = 2560;
    s.run(20 * BLOCK);
    expect(s.bridge.heard.some(([, kind, key]) => kind === EV_OFF && key === 60)).toBe(true);
  });
});

describe('a Performance part around a cycle', () => {
  const SR = 48000;
  const frames = SR * 2;

  function part(bpm: number, attack: number, notes: Note[]) {
    const p = newProject('Part');
    p.tempo = [{ tick: 0, bpm }];
    p.buses = [];
    p.master.inserts = [];
    const t = newTrack('Bowed', { type: 'performance', pack: 'test', name: 'bowed' });
    t.channel.sends = [];
    t.channel.inserts = [];
    t.regions = [{ ...newRegion(0, PPQ * 32), notes }];
    p.tracks = [t];
    const segments = compileTempo(p, SR);
    const plans = planTrack(t, p, segments, SR, bowed(attack)) as PartPlans & { kind: 'performance' };
    const core = new EngineCore(SR, (m) => {
      if (m.type === 'error') throw new Error(m.message);
    });
    core.receive({ type: 'init', ring: null, meters: null, transport: null });
    core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
    const sample = (level: number) => new Float32Array(frames).fill(level);
    core.receive({
      type: 'performance',
      key: plans.key,
      samples: [0.3, -0.3].map((x, index) => ({ index, left: sample(x), right: sample(x) })),
    });
    core.receive({ type: 'plans', num: 1, plans });
    const frame = (beat: number) => Math.round(tickToFrame(segments, beat * PPQ));
    const l = new Float32Array(BLOCK);
    const out: number[] = [];
    let block = 0;
    return {
      core,
      frame,
      out,
      plans,
      cycle: (from: number, to: number, on = true) =>
        core.receive({ type: 'cycle', on, start: frame(from), end: frame(to) }),
      play: (at: number) => core.receive({ type: 'play', frame: at, record: false, countIn: 0 }),
      run: (n: number) => {
        for (let k = Math.ceil(n / BLOCK); k > 0; k--) {
          core.process(l, new Float32Array(BLOCK), undefined, BLOCK * block++);
          out.push(...l);
        }
      },
      /** The sign of what sounds a little after each beat: 1 the low note, -1 the high one, 0 nothing. */
      heard: (beats: number, from = 0) =>
        Array.from({ length: beats }, (_, k) => {
          const x = out[from + Math.round((k * 60 * SR) / bpm) + 2400] as number;
          return Math.abs(x) < 0.01 ? 0 : Math.sign(x);
        }),
    };
  }
  const low = (beat: number, d = 0.25): Note => ({ t: beat * PPQ, d: d * PPQ, p: 60, v: 100 });
  const high = (beat: number): Note => ({ ...low(beat), p: 84 });

  it('has the note on its start in every pass, however early its attack, and not the one on its end', () => {
    for (const bpm of [97.3, 120, 125, 131, 144.44])
      for (const attack of [0, 300, 1800]) {
        const s = part(bpm, attack, [low(4), high(5), low(6), high(8)]);
        s.cycle(4, 8);
        s.play(s.frame(4));
        s.run((12.5 * 60 * SR) / bpm);
        const pass = [1, -1, 1, 0];
        expect(s.heard(12), `at ${bpm}, ${attack} early`).toEqual([...pass, ...pass, ...pass]);
      }
  });

  it('has it once when the song starts within its attack, or goes on past the cycle after all', () => {
    const bpm = 120;
    const s = part(bpm, 1800, [low(4), high(8)]);
    s.cycle(4, 8);
    // (from inside the attack the next pass begins with)
    s.play(s.frame(8) - 640);
    s.run(640 + SR / 4);
    expect(s.heard(1, 640)).toEqual([1]);
    // the one on the cycle's end, held back in the cycle: turned off within its attack, the song goes on into it
    for (const off of [false, true]) {
      const on = part(bpm, 1800, [high(8)]);
      on.cycle(4, 8);
      on.play(on.frame(8) - 3200);
      on.run(2560);
      if (off) on.cycle(4, 8, false);
      on.run(640 + SR / 4);
      expect(on.heard(1, 3200), off ? 'turned off' : 'left on').toEqual([off ? -1 : 0]);
    }
  });

  it('goes to the cycle’s new place when it moves within the attack, with nothing left at the old one', () => {
    for (const to of [null, 10]) {
      const s = part(120, 1800, [low(4, 0.5), high(9)]);
      s.cycle(4, 8);
      s.play(s.frame(4));
      const beat = SR / 2;
      s.run(4 * beat - 900);
      expect(s.out.at(-1), 'begun for the next pass').toBeGreaterThan(0.01);
      if (to) s.cycle(4, to);
      else s.cycle(4, 8, false);
      s.run(5 * beat);
      // (beat 8, 9, 10, 11 as the song goes on; or beat 8, 9, then the cycle's start and the beat after it)
      expect(s.heard(4, 4 * beat), to ? 'moved' : 'off').toEqual(to ? [0, -1, 1, 0] : [0, -1, 0, 0]);
    }
  });

  it('clicks nowhere when the cycle changes within the attack, whatever comes next', () => {
    // (the largest step from one sample to the next: the notes themselves are steady, and begin over 64 frames)
    const jolt = (x: readonly number[]) => {
      let most = 0;
      for (let i = 1; i < x.length; i++) most = Math.max(most, Math.abs((x[i] as number) - (x[i - 1] as number)));
      return most;
    };
    const after: [string, (s: ReturnType<typeof part>) => void][] = [
      ['off', (s) => s.cycle(4, 8, false)],
      ['longer', (s) => s.cycle(4, 10)],
      ['a new start', (s) => s.cycle(6, 8)],
      [
        'off, then a stop',
        (s) => {
          s.cycle(4, 8, false);
          s.run(BLOCK);
          s.core.receive({ type: 'stop' });
        },
      ],
      [
        'off, then elsewhere',
        (s) => {
          s.cycle(4, 8, false);
          s.core.receive({ type: 'locate', frame: s.frame(1) });
        },
      ],
      [
        'off, then the part again',
        (s) => {
          s.cycle(4, 8, false);
          s.run(BLOCK);
          s.core.receive({ type: 'plans', num: 1, plans: s.plans });
        },
      ],
    ];
    for (const notes of [[low(4, 0.5)], [low(8, 0.5)]])
      for (const early of [1500, 500, 200])
        for (const [name, change] of after) {
          const s = part(120, 1800, notes);
          s.core.transportFades = true;
          s.cycle(4, 8);
          s.play(s.frame(8) - 9600);
          s.run(9600 - early);
          change(s);
          s.run(SR / 4);
          expect(jolt(s.out), `${name}, ${early} before the end`).toBeLessThan(0.02);
        }
  });

  it('fades out when the playhead is put on the cycle’s end as it plays', () => {
    const s = part(120, 0, [low(6, 1.5)]);
    s.core.transportFades = true;
    s.cycle(4, 8);
    s.play(s.frame(6));
    s.run(9600);
    const from = s.out.length;
    s.core.receive({ type: 'locate', frame: s.frame(8) });
    s.run(4800);
    const x = s.out.slice(from - 1);
    expect(Math.abs(x[0] as number)).toBeGreaterThan(0.05);
    for (let i = 1; i < x.length; i++) expect(Math.abs((x[i] as number) - (x[i - 1] as number))).toBeLessThan(0.01);
    expect(Math.abs(x[2400] as number)).toBeLessThan(0.001);
  });

  it('is heard once, and without a click, when more than one change comes between two blocks', () => {
    const jolts = (x: readonly number[]) => {
      let most = 0;
      for (let i = 1; i < x.length; i++) most = Math.max(most, Math.abs((x[i] as number) - (x[i - 1] as number)));
      return most;
    };
    type S = ReturnType<typeof part>;
    const again = (s: S) => s.core.receive({ type: 'plans', num: 1, plans: s.plans });
    const elsewhere = (s: S) => s.core.receive({ type: 'locate', frame: s.frame(1) });
    const off = (s: S) => s.cycle(4, 8, false);
    const changes: [string, ((s: S) => void)[]][] = [
      ['off, the part again, elsewhere', [off, again, elsewhere]],
      ['the part again, off, elsewhere', [again, off, elsewhere]],
      ['elsewhere, the part again', [elsewhere, again]],
      ['off, on, the part again', [off, (s) => s.cycle(4, 8), again]],
    ];
    for (const early of [1440, 960, 480])
      for (const [name, list] of changes) {
        const s = part(120, 1800, [low(4, 0.5)]);
        s.core.transportFades = true;
        s.cycle(4, 8);
        s.play(s.frame(8) - 9600);
        s.run(9600 - early);
        for (const change of list) change(s);
        s.run(SR / 4);
        expect(jolts(s.out), `${name}, ${early} before the end`).toBeLessThan(0.02);
        expect(Math.max(...s.out), name).toBeLessThan(0.3);
      }
  });

  it('isn’t heard for an edit that comes as the song stands right on the cycle’s end', () => {
    const heard = (edit: boolean) => {
      const s = part(120, 1800, [low(4, 1), high(8)]);
      s.core.transportFades = true;
      s.cycle(4, 8);
      s.play(s.frame(4));
      s.run(s.frame(8) - s.frame(4));
      if (edit) s.core.receive({ type: 'plans', num: 1, plans: s.plans });
      s.run(SR);
      return s.out;
    };
    const [x, y] = [heard(true), heard(false)];
    let most = 0;
    for (let i = 0; i < y.length; i++) most = Math.max(most, Math.abs((x[i] as number) - (y[i] as number)));
    expect(most).toBe(0);
  });

  it('comes in without a click where the song is put inside it, and keeps its onset where it’s put on it', () => {
    const put = (at: number, from: 'stopped' | 'playing', attack = 0) => {
      const s = part(120, attack, [low(4, 3)]);
      s.core.transportFades = true;
      if (from === 'playing') {
        s.play(s.frame(1));
        s.run(SR / 10);
        s.core.receive({ type: 'locate', frame: s.frame(at) });
      } else s.play(s.frame(at));
      const start = s.out.length;
      s.run(SR / 4);
      const x = [0, ...s.out.slice(start)];
      let most = 0;
      for (let i = 1; i < x.length; i++) most = Math.max(most, Math.abs((x[i] as number) - (x[i - 1] as number)));
      return { most, x };
    };
    for (const from of ['stopped', 'playing'] as const) {
      const inside = put(5, from);
      expect(inside.most, from).toBeLessThan(0.01);
      expect(inside.x.at(-1)).toBeGreaterThan(0.1);
      // (its attack begun 38 ms before: all there 2 ms after)
      const on = put(4, from, 1800);
      expect(on.most, from).toBeLessThan(0.01);
      expect(on.x[96] as number).toBeCloseTo(on.x[2000] as number, 3);
    }
    // (played again right where it plays: nothing has moved, and it goes on as it was)
    const s = part(120, 0, [low(4, 3)]);
    s.core.transportFades = true;
    s.play(s.frame(5));
    s.run(BLOCK * 40);
    s.play(s.frame(5) + BLOCK * 40);
    s.run(SR / 10);
    expect(Math.min(...s.out.slice(BLOCK * 30))).toBeGreaterThan(0.1);
  });

  it('is there when the song is put on the cycle’s end, edited, and the cycle turned off, before it plays', () => {
    const level = (...list: ((s: ReturnType<typeof part>) => void)[]) => {
      const s = part(120, 0, [low(7, 2)]);
      s.core.transportFades = true;
      s.cycle(4, 8);
      s.play(s.frame(1));
      s.run(SR / 10);
      for (const change of list) change(s);
      s.run(SR / 10);
      return s.out.at(-1) as number;
    };
    type S = ReturnType<typeof part>;
    const there = (s: S) => s.core.receive({ type: 'locate', frame: s.frame(8) });
    const again = (s: S) => s.core.receive({ type: 'plans', num: 1, plans: s.plans });
    const off = (s: S) => s.cycle(4, 8, false);
    expect(level(off, there)).toBeGreaterThan(0.1);
    expect(level(there, off)).toBeGreaterThan(0.1);
    expect(level(there, again, off)).toBeGreaterThan(0.1);
    expect(level(there, again)).toBe(0);
  });

  it('keeps the onset of a note written a few milliseconds after the place the song is put', () => {
    for (const late of [0, 100, 250, 400]) {
      const s = part(120, 1800, [{ ...low(4, 3), t: Math.round(4 * PPQ + (late / 24000) * PPQ) }]);
      s.core.transportFades = true;
      s.play(s.frame(4));
      s.run(SR / 4);
      expect(s.out[late + 80] as number, `${late} frames after`).toBeCloseTo(s.out[4000] as number, 3);
    }
  });

  it('keeps its onset where the song is put on the cycle’s end, or just before it', () => {
    for (const early of [0, 192]) {
      const s = part(120, 1800, [low(4, 1)]);
      s.core.transportFades = true;
      s.cycle(4, 8);
      s.play(s.frame(6));
      s.run(SR / 10);
      s.core.receive({ type: 'locate', frame: s.frame(8) - early });
      const from = s.out.length;
      s.run(SR / 8);
      expect(s.out[from + early + 80] as number, `${early} before`).toBeCloseTo(s.out[from + 4000] as number, 3);
    }
  });

  it('is as loud as ever through a new tempo as it begins', () => {
    for (const early of [30, 200, 400, 600]) {
      const s = part(120, 1800, [low(8, 2)]);
      s.core.transportFades = true;
      s.play(s.frame(6));
      const blocks = Math.ceil((s.frame(8) - s.frame(6) - early) / BLOCK);
      s.run(blocks * BLOCK);
      s.core.receive({ type: 'locate', frame: s.frame(6) + blocks * BLOCK + 5, same: true });
      s.run(SR / 4);
      const most = Math.max(...s.out);
      expect(most / (s.out.at(-1) as number), `${early} before it`).toBeLessThan(1.01);
    }
  });

  it('is there from the start after an edit in the count-in before it', () => {
    const s = part(120, 1800, [low(0, 2)]);
    s.core.transportFades = true;
    s.core.receive({ type: 'metronome', on: false, level: 0 });
    s.core.receive({ type: 'play', frame: 0, record: false, countIn: SR / 2 });
    s.run(SR / 4);
    s.core.receive({ type: 'sequence', num: 1, events: new Float64Array(0) });
    s.run(SR / 2);
    expect(Math.abs(s.out[SR / 2 + 200] as number)).toBeGreaterThan(0.1);
  });

  it('fades out what is still fading in, without a step, when the cycle moves', () => {
    const s = part(120, 1800, [low(4, 1)]);
    s.core.transportFades = true;
    s.cycle(4, 8);
    // (within the attack the next pass begins with, the cycle ends a little sooner two blocks later)
    s.play(s.frame(8) - 900);
    s.run(BLOCK * 2);
    s.core.receive({ type: 'cycle', on: true, start: s.frame(4), end: s.frame(8) - 40 });
    s.run(BLOCK * 20);
    let most = 0;
    for (let i = 1; i < s.out.length; i++)
      most = Math.max(most, Math.abs((s.out[i] as number) - (s.out[i - 1] as number)));
    expect(most).toBeLessThan(0.01);
  });

  it('is looked for no more than twice for a new tempo, whether a cycle is on or not', () => {
    for (const on of [false, true]) {
      const s = part(120, 0, [low(4, 8)]);
      s.core.transportFades = true;
      s.cycle(2, 16, on);
      s.play(s.frame(5));
      s.run(SR / 10);
      const sought = vi.spyOn(s.core as unknown as { seekPart: () => void }, 'seekPart');
      s.core.receive({ type: 'locate', frame: s.frame(6), same: true });
      s.cycle(1, 15, on);
      s.core.receive({ type: 'sequence', num: 1, events: new Float64Array(0) });
      s.run(BLOCK);
      expect(sought.mock.calls.length, on ? 'on' : 'off').toBe(2);
      sought.mockRestore();
    }
  });

  it('clicks nowhere when the cycle is turned on as the song stands right on its end, and then edited', () => {
    for (const notes of [[low(4, 1)], [low(8, 1)]])
      for (const early of [0, BLOCK, 960]) {
        const s = part(120, 1800, notes);
        s.core.transportFades = true;
        s.play(s.frame(6));
        s.run(s.frame(8) - s.frame(6) - early);
        s.cycle(4, 8);
        if (early) s.run(BLOCK);
        s.core.receive({ type: 'plans', num: 1, plans: s.plans });
        s.run(SR / 4);
        let most = 0;
        for (let i = 1; i < s.out.length; i++)
          most = Math.max(most, Math.abs((s.out[i] as number) - (s.out[i - 1] as number)));
        expect(most, `the note on beat ${(notes[0] as Note).t / PPQ}, ${early} before`).toBeLessThan(0.02);
      }
  });

  it('leaves out the note on the end of a cycle shorter than its attack', () => {
    const s = part(120, 1800, [{ ...high(4), t: 4.03125 * PPQ, d: 0.05 * PPQ }]);
    s.cycle(4, 4.03125);
    s.play(s.frame(4) - 6400);
    s.run(SR / 2);
    expect(Math.min(...s.out)).toBeGreaterThan(-0.001);
  });

  it('plays no more than it did for a studio from before notes said where they’re written', () => {
    const s = part(120, 300, [low(4), high(6)]);
    const old = structuredClone(s.plans);
    for (const n of old.notes) delete n.on;
    s.core.receive({ type: 'plans', num: 1, plans: old });
    s.cycle(4, 8);
    s.play(s.frame(4));
    s.run(8.5 * 24000);
    expect(s.heard(8)).toEqual([1, 0, -1, 0, 0, 0, -1, 0]);
  });

  it('rings on through an edit right between the cycle’s end and its start', () => {
    // (4 beats at 120: a whole number of blocks)
    const s = part(120, 0, [low(7, 2)]);
    s.cycle(4, 8);
    s.play(s.frame(4));
    s.run(4 * 24000);
    s.core.receive({ type: 'plans', num: 1, plans: s.plans });
    const from = s.out.length;
    s.run(4800);
    expect(Math.min(...s.out.slice(from))).toBeGreaterThan(0.01);
  });

  it('plays on through an edit within the attack', () => {
    const s = part(120, 1800, [low(4, 1)]);
    s.cycle(4, 8);
    s.play(s.frame(4));
    s.run(4 * 24000 - 900);
    const from = s.out.length;
    s.core.receive({ type: 'plans', num: 1, plans: s.plans });
    s.run(2400);
    expect(Math.min(...s.out.slice(from))).toBeGreaterThan(0.01);
  });

  it('plays nothing of the cycle’s end when the playhead is put on it', () => {
    const one = part(120, 1800, [low(4)]);
    one.play(one.frame(4));
    one.run(SR / 4);
    const alone = one.out[2400] as number;
    const s = part(120, 1800, [low(4), high(8)]);
    s.cycle(4, 8);
    s.play(s.frame(5));
    s.run(6400);
    s.core.receive({ type: 'locate', frame: s.frame(8) });
    const from = s.out.length;
    s.run(SR / 4);
    expect(s.heard(1, from)).toEqual([1]);
    // (the note on it would take its own level off this one's)
    expect(s.out[from + 2400] as number).toBeCloseTo(alone, 3);
  });

  it('takes a note performed far from where it’s written, its song’s tempo changed since, as where it’s played', () => {
    const far: Note = { ...low(16), x: { perf: { t: 8, d: 0.1, v: 0.8, tick: 16 * PPQ, len: PPQ / 4, vel: 100 } } };
    const s = part(100, 300, [far]);
    expect(s.plans.notes[0]?.on).toBe(8 * SR);
  });

  it('knows where a note is written when it was performed a little before it', () => {
    const t = 4 * 0.5 - 0.01;
    const early: Note = {
      ...low(4),
      x: { perf: { t, d: 0.1, v: 0.8, tick: 4 * PPQ, len: PPQ / 4, vel: 100 } },
    };
    const s = part(120, 300, [early, high(6)]);
    expect(s.plans.notes[0]?.on).toBe(96000);
    s.cycle(4, 8);
    s.play(s.frame(4));
    s.run(9 * 24000);
    // (its own end comes sooner: looked at a little after the beat)
    expect([0, 4, 8].map((k) => Math.sign(Math.round((s.out[k * 24000 + 1200] as number) * 1000)))).toEqual([1, 1, 1]);
  });
});

describe('the edges of a render', () => {
  const source = {
    manifest: async () => {
      throw new Error('no packs here');
    },
  } as unknown as RenderSource;
  const SR = 48000;
  const song = (bpm: number, notes: typeof steps, loop?: Project['loop']): Project => {
    const p = newProject('Edges');
    p.tempo = [{ tick: 0, bpm }];
    p.buses = [];
    p.master.inserts = [];
    const t = { ...newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_keys' };
    t.regions = [{ ...newRegion(0, PPQ * 32), notes }];
    t.channel.sends = [];
    p.tracks = [t];
    if (loop) p.loop = loop;
    return p;
  };
  const beat = (n: number, d = 0.5, p = 60) => ({ t: n * PPQ, d: d * PPQ, p, v: 100 });
  const peak = (x: Float32Array, from: number, to: number) => {
    let most = 0;
    for (let i = Math.round(from); i < to; i++) most = Math.max(most, Math.abs(x[i] as number));
    return most;
  };
  /** How far apart two renders are at the most (Infinity: not as long). */
  const apart = (a: Rendered, b: Rendered) => {
    const [x, y] = [a.channels[0] as Float32Array, b.channels[0] as Float32Array];
    if (x.length !== y.length) return Number.POSITIVE_INFINITY;
    let most = 0;
    for (let i = 0; i < x.length; i++) most = Math.max(most, Math.abs((x[i] as number) - (y[i] as number)));
    return most;
  };
  /** Tempos whose beat 7 is nearer the frame after it than the one before. */
  const up = TEMPOS.filter((bpm) => ((7 * 60 * SR) / bpm) % 1 > 0.5).slice(0, 3);

  it('has the note a stretch starts on, and not the one on its end', async () => {
    for (const bpm of up) {
      const render = (notes: typeof steps, from: number, to: number) =>
        renderSession(song(bpm, notes), source, { sampleRate: SR, tail: 0.3, from: from * PPQ, to: to * PPQ });
      const with7 = await render([beat(5), beat(7)], 5, 7);
      const without = await render([beat(5)], 5, 7);
      expect(with7.channels[0], `the end, at ${bpm}`).toEqual(without.channels[0]);
      const from7 = await render([beat(7)], 7, 8);
      expect(peak(from7.channels[0] as Float32Array, 0, SR / 10), `the start, at ${bpm}`).toBeGreaterThan(0.01);
    }
  });

  it('keeps a loop’s note whose key is held around the end right up to it', async () => {
    // (the loop's exact length is a little over its whole number of frames)
    for (const bpm of [102, 129, 120]) {
      const loop = { start: 0, end: 4 * PPQ, tail: 0 };
      const out = await renderSession(song(bpm, [beat(1, 4)], loop), source, { sampleRate: SR });
      const each = (60 * SR) / bpm;
      expect(peak(out.channels[0] as Float32Array, each * 1.3, each * 1.8), `at ${bpm}`).toBeGreaterThan(0.05);
    }
  });

  it('ends with the song for what plays along with it: the drummer, a latched arpeggio', async () => {
    for (const fx of ['drummer', 'arpeggiator']) {
      const p = song(120, [beat(0, 0.2)]);
      const t = p.tracks[0] as Project['tracks'][0];
      if (fx === 'drummer') t.instrument = { type: 'synth', preset: 'Drum Synth' };
      t.midiFx = [newPlugin(fx, fx === 'drummer' ? {} : { latch: 1, gate: 20 })];
      for (const r of t.regions) r.length = 4 * PPQ;
      for (const split of [undefined, 2]) {
        const out = await renderSession(p, source, {
          sampleRate: SR,
          tail: 4,
          ...(split ? { from: 0, to: 3 * PPQ } : {}),
        });
        const x = out.channels[0] as Float32Array;
        const end = split ? 1.5 * SR : 2 * SR;
        expect(peak(x, end - SR / 4, end), fx).toBeGreaterThan(0.01);
        expect(peak(x, end + 2.5 * SR, x.length), fx).toBeLessThan(0.002);
      }
    }
  });

  it('has only its own notes of a planned part, in a stretch and in a loop', async () => {
    const glass = (notes: typeof steps, line: boolean, loop?: Project['loop']) => {
      const p = song(120, notes, loop);
      (p.tracks[0] as Project['tracks'][0]).instrument = { type: 'glass', line };
      return p;
    };
    const mine = [beat(4, 1), beat(5, 1, 64), beat(7, 0.8, 67)];
    for (const line of [false, true]) {
      const stretch = (notes: typeof steps) =>
        renderSession(glass(notes, line), source, { sampleRate: SR, tail: 2, from: 4 * PPQ, to: 8 * PPQ });
      const more = await stretch([...mine, beat(8, 1, 72), beat(9, 1, 76)]);
      const alone = await stretch(mine);
      // (a phrase's breath is drawn for its whole length: the same line, a hair apart)
      expect(apart(more, alone), `a stretch, ${line ? 'a line' : 'notes'}`).toBeLessThan(line ? 0.02 : 1e-9);
      expect(peak(alone.channels[0] as Float32Array, 0, SR)).toBeGreaterThan(0.02);
      // the notes outside a loop, away from its own
      const loop = { start: 4 * PPQ, end: 8 * PPQ, tail: 0 };
      const around = await renderSession(glass([beat(1, 0.5, 72), beat(12.5, 0.5, 76)], line, loop), source, {
        sampleRate: SR,
      });
      expect(peak(around.channels[0] as Float32Array, 0, 2 * SR), `a loop, ${line ? 'a line' : 'notes'}`).toBe(0);
    }
  });

  it('has the notes of a part performed at an older tempo, however far off they play', async () => {
    // (made at 100 bpm, now at 125: they keep the seconds they were played at, so the last are past the end)
    const render = (count: number) => {
      const p = song(125, []);
      const t = p.tracks[0] as Project['tracks'][0];
      t.instrument = { type: 'glass' };
      const notes = Array.from({ length: count }, (_, i) => ({
        ...beat(i, 0.5, 60 + i),
        x: { perf: { t: i * 0.6, d: 0.3, v: 0.8, tick: i * PPQ, len: PPQ / 2, vel: 100 } },
      }));
      t.regions = [{ ...newRegion(0, PPQ * 8), notes }];
      return renderSession(p, source, { sampleRate: SR, tail: 1 });
    };
    expect(apart(await render(8), await render(7))).toBeGreaterThan(0.02);
  });

  it('has the bows of a long note begun before a loop that start in it, as the studio plays them', () => {
    const p = song(120, [], { start: 8 * PPQ, end: 16 * PPQ, tail: 0 });
    const t = p.tracks[0] as Project['tracks'][0];
    t.instrument = { type: 'performance', pack: 'test', name: 'bowed' };
    t.regions = [{ ...newRegion(0, PPQ * 32), notes: [beat(0, 32)] }];
    const plans = planTrack(t, p, compileTempo(p, SR), SR, bowed(0)) as PartPlans & { kind: 'performance' };
    const [start, end] = [4 * SR, 8 * SR];
    const starts = (of: PartPlans) => (of.kind === 'performance' ? of.notes.map((n) => n.at) : []);
    const inside = starts(plans).filter((at) => at >= start && at < end);
    expect(inside.length).toBeGreaterThan(0);
    expect(starts(partWithin(plans, start, end, SR, true))).toEqual(inside);
    // (one written in the loop and held over its end goes on into its start, for up to a turn)
    const over = { ...plans, notes: plans.notes.map((p) => ({ ...p, at: p.at + 7 * SR })) };
    for (const p of over.notes) if (p.bowOf !== undefined) p.bowOf += 7 * SR;
    for (const p of over.notes) if (p.on !== undefined) p.on += 7 * SR;
    const held = starts(partWithin(over, start, end, SR, true));
    expect(held).toEqual(starts(over).filter((at) => at < 11 * SR - 1));
    expect(held.length).toBeGreaterThan(1);
    // (a stretch of the song has the whole note with its beginning, and none of it without)
    expect(starts(partWithin(plans, start, end, SR))).toEqual([]);
    expect(starts(partWithin(plans, Number.NEGATIVE_INFINITY, end, SR))).toEqual(starts(plans));
  });

  it('is the same alone as among others, where a part played late goes on past the stretch', async () => {
    const render = (others: boolean, whole = false) => {
      const p = song(140, []);
      const t = p.tracks[0] as Project['tracks'][0];
      t.instrument = { type: 'glass', options: { release: 0.2 } };
      const notes = [0, 1, 2, 3].map((i) => ({
        ...beat(i, 0.5, 60 + i),
        x: { perf: { t: i * 0.6, d: 0.3, v: 0.8, tick: i * PPQ, len: PPQ / 2, vel: 100 } },
      }));
      t.regions = [{ ...newRegion(0, PPQ * 4), notes }];
      const quiet = { ...newTrack('Rest', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_rest' };
      quiet.regions = [newRegion(0, PPQ * 8)];
      if (others) p.tracks = [t, quiet];
      return renderSession(p, source, { sampleRate: SR / 2, from: 0, to: 4 * PPQ, tail: 1, whole });
    };
    expect(apart(await render(false), await render(true))).toBe(0);
    // (the whole song keeps the note it plays late)
    expect(apart(await render(false), await render(false, true))).toBeGreaterThan(0.01);
  });

  // (they keep the seconds they were played at: at the new tempo, places further on or further back)
  it.each([
    [125, 100],
    [100, 140],
  ])('has in a loop what the studio plays there, of a part performed at %i in a song now at %i', async (made, now) => {
    const at = (i: number) => (i * 60) / made;
    const played = (i: number) => (at(i) * now) / 60;
    const render = (left: (i: number) => boolean) => {
      const p = song(now, [], { start: 0, end: 4 * PPQ, tail: 0 });
      const t = p.tracks[0] as Project['tracks'][0];
      // (a short ring: a loop is played until it has all come around)
      t.instrument = { type: 'glass', options: { release: 0.2 } };
      const notes = Array.from({ length: 8 }, (_, i) => ({
        ...beat(i, 0.5, 60 + i),
        x: { perf: { t: at(i), d: 0.3, v: 0.8, tick: i * PPQ, len: PPQ / 2, vel: 100 } },
      })).filter((_, i) => !left(i));
      t.regions = [{ ...newRegion(0, PPQ * 8), notes }];
      return renderSession(p, source, { sampleRate: SR / 2 });
    };
    const all = await render(() => false);
    // the notes written on the other side of the loop's end than they play
    const crossing = Array.from({ length: 8 }, (_, i) => i).filter((i) => i < 4 !== played(i) < 4);
    expect(crossing.length).toBeGreaterThan(0);
    const without = apart(all, await render((i) => crossing.includes(i)));
    if (made > now) expect(without, 'written after the loop, played in it').toBeGreaterThan(0.02);
    else expect(without, 'written in the loop, played after it').toBe(0);
  });

  it('is the whole song when it’s asked for by its written end, the last bars’ repeat with it', async () => {
    const p = song(
      120,
      [0, 1, 2, 3, 4, 5, 6, 7].map((n) => beat(n)),
    );
    for (const r of p.tracks[0]?.regions ?? []) r.length = 8 * PPQ;
    p.form = [
      { tick: 4 * PPQ, k: 'start' },
      { tick: 8 * PPQ, k: 'end' },
    ];
    const whole = await renderSession(p, source, { sampleRate: SR, tail: 1 });
    const range = { sampleRate: SR, tail: 1, from: 0, to: 8 * PPQ };
    const asked = await renderSession(p, source, { ...range, whole: true });
    expect(whole.channels[0]?.length).toBe(7 * SR);
    expect(apart(asked, whole)).toBe(0);
    // (a stretch is what's asked for, as before: the cycle, though it's drawn over the whole song)
    expect((await renderSession(p, source, range)).channels[0]?.length).toBe(5 * SR);
    const stretch = await renderSession(p, source, { sampleRate: SR, tail: 1, from: 4 * PPQ, to: 8 * PPQ });
    expect(stretch.channels[0]?.length).toBe(3 * SR);
  });

  it('lets a loop’s pedal up on its end', async () => {
    for (const bpm of [120, 97, 102, 131]) {
      const p = song(bpm, [beat(7, 0.25)], { start: 7 * PPQ, end: 11 * PPQ, tail: 0 });
      const r = p.tracks[0]?.regions[0] as Region;
      r.cc = {
        64: [
          [9 * PPQ, 127],
          [11 * PPQ, 0],
        ],
      };
      const out = await renderSession(p, source, { sampleRate: SR });
      const each = (60 * SR) / bpm;
      const x = out.channels[0] as Float32Array;
      expect(peak(x, 0, each * 0.2), `at ${bpm}`).toBeGreaterThan(0.05);
      expect(peak(x, each * 1.5, each * 1.9), `at ${bpm}`).toBeLessThan(0.01);
    }
  });

  it('starts a loop at the level written there, whatever it ends on', async () => {
    const each = SR / 2;
    const level = async (cc: Region['cc'], loop: Project['loop']) => {
      const p = song(
        120,
        [4, 5, 6, 7].map((n) => beat(n, 0.9)),
        loop,
      );
      (p.tracks[0]?.regions[0] as Region).cc = cc;
      const x = (await renderSession(p, source, { sampleRate: SR })).channels[0] as Float32Array;
      const at = loop ? 0 : 4 * each;
      return peak(x, at + each * 0.2, at + each * 0.8);
    };
    const loop = { start: 4 * PPQ, end: 8 * PPQ, tail: 0 };
    const [down, up]: Region['cc'][] = [
      {
        11: [
          [0, 127],
          [6 * PPQ, 40],
        ],
      },
      {
        11: [
          [0, 40],
          [6 * PPQ, 127],
        ],
      },
    ];
    for (const cc of [down, up] as Region['cc'][]) {
      const played = await level(cc, undefined);
      expect(played).toBeGreaterThan(0.001);
      expect(Math.abs(20 * Math.log10((await level(cc, loop)) / played))).toBeLessThan(1.5);
    }
  });

  it('leaves a loop’s pedal as it was where the loop starts with it down', async () => {
    // (down from before the loop, up and down again in it, and up right on its end: the next bars')
    const p = song(120, [beat(7, 0.25)], { start: 7 * PPQ, end: 11 * PPQ, tail: 0 });
    const r = p.tracks[0]?.regions[0] as Region;
    r.cc = {
      64: [
        [5 * PPQ, 127],
        [9 * PPQ, 0],
        [10 * PPQ, 127],
        [11 * PPQ, 0],
      ],
    };
    const x = (await renderSession(p, source, { sampleRate: SR })).channels[0] as Float32Array;
    expect(peak(x, SR * 0.75, SR * 0.95)).toBeGreaterThan(0.01);
  });

  it('has a loop’s pedal ring over its end, as the song does there', async () => {
    // (the pedal changed on the second beat of each bar, as it's played)
    const cc: Region['cc'] = {
      64: [5, 9, 13].flatMap(
        (n) =>
          [
            [n * PPQ, 0],
            [(n + 0.1) * PPQ, 127],
          ] as [number, number][],
      ),
    };
    const bars = async (loop: Project['loop']) => {
      const p = song(
        120,
        [1, 4, 6, 8, 11, 12].map((n) => beat(n, 0.25)),
        loop,
      );
      (p.tracks[0]?.regions[0] as Region).cc = cc;
      return (await renderSession(p, source, { sampleRate: SR })).channels[0] as Float32Array;
    };
    // (the last note's pedal is up a beat into the next bars)
    const loop = await bars({ start: 0, end: 8 * PPQ, tail: 0 });
    expect(peak(loop, SR * 0.1, SR * 0.4)).toBeGreaterThan(0.005);
  });

  it('has a loop’s first note in the loop, also when the same key ends with it', async () => {
    for (const bpm of [...up, 97, 131]) {
      const loop = { start: 7 * PPQ, end: 11 * PPQ, tail: 0 };
      const out = await renderSession(
        song(
          bpm,
          [7, 8, 9, 10].map((n) => beat(n, 1)),
          loop,
        ),
        source,
        { sampleRate: SR },
      );
      const x = out.channels[0] as Float32Array;
      const each = (60 * SR) / bpm;
      const loud = [0, 1, 2, 3].map((k) => peak(x, k * each + each * 0.3, k * each + each * 0.8));
      for (const y of loud) expect(y / (loud[1] as number), `at ${bpm}: ${loud}`).toBeGreaterThan(0.8);
    }
  });
});
