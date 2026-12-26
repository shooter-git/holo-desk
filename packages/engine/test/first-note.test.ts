/**
 * The note right where the song is put: Play on a beat, a locate to one, a cycle around to its start. A
 * note is at a fraction of a frame (at most tempos), the playhead at the nearest whole one, so the two are
 * up to half a frame apart: whichever comes first, that note is played, and the one on a cycle's end isn't.
 */
import { type Note, newPlugin, newProject, newRegion, newTrack, PPQ, type Project, type Region } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, compileTrack, meterTicks, tickToFrame } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import {
  EV_CC,
  EV_OFF,
  EV_ON,
  type HostedBridge,
  type HostedEvents,
  type RenderSource,
  renderSession,
} from '../src/index.ts';
import { type PartPlans, type PerformanceManifest, planTrack } from '../src/parts.ts';

const BLOCK = 128;
/** Every whole tempo, and a few that aren't. */
const TEMPOS = [...Array.from({ length: 141 }, (_, i) => 60 + i), 97.3, 128.19, 144.44];

/** One of each kind: a beat before the frame it's nearest to, after it, on it, and half way between two (at 44.1 kHz). */
const FEW = [96, 97, 100, 120, 131, 160, 128.19];

/** An installed plugin that only writes down what it's sent: [frame, kind, key]. */
class Heard implements HostedBridge {
  at = 0;
  heard: [number, number, number][] = [];
  readonly lead: number;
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
      ]);
    return true;
  }
  finish() {
    return true;
  }
}

/** A note every half beat for 32 beats, each a key higher than the one before (from 20 up). */
const steps = Array.from({ length: 64 }, (_, i) => ({ t: (i * PPQ) / 2, d: PPQ / 2, p: 20 + i, v: 100 }));

function studio(
  bpm: number,
  { sr = 48000, lead = 0, notes = steps, fx = '', cc = {} as Region['cc'], then = [] as Project['tempo'] } = {},
) {
  const p = newProject('First note');
  p.tempo = [{ tick: 0, bpm }, ...then];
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
  t.midiFx = fx ? [newPlugin(fx)] : [];
  t.regions = [{ ...newRegion(0, PPQ * 64), notes, cc }];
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
  core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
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

  it('leaves a controller’s place on the cycle’s end in the cycle', () => {
    for (const bpm of TEMPOS.filter((x) => ((8 * 60 * 48000) / x) % 1 > 0.5)) {
      const s = studio(bpm, {
        notes: [],
        cc: {
          '1': [
            [PPQ * 5, 99],
            [PPQ * 8, 0],
          ],
        },
      });
      s.cycle(4, 8);
      s.play(4);
      s.run((s.exact(8) - s.exact(4)) * 1.1);
      const wheel = s.bridge.heard.filter(([, kind, cc]) => kind === EV_CC && cc === 1);
      expect(wheel.length, `at ${bpm}`).toBe(2);
    }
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

describe('a Performance part around a cycle', () => {
  const SR = 48000;
  const frames = SR * 2;
  /** Two recorded notes that tell themselves apart by their sign, each with a slow attack: it begins early. */
  const perf = (attack: number): PerformanceManifest => ({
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
      frames,
      tune: 0,
      gainDb: 0,
      loopStart: SR,
      loopEnd: SR * 1.5,
      loopRho: 1,
    })),
    files: ['a.wav', 'b.wav'],
  });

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
    const plans = planTrack(t, p, segments, SR, perf(attack)) as PartPlans & { kind: 'performance' };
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
