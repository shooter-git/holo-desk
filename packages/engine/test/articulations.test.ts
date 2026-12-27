/**
 * Articulations: a note that names one of its track's articulations plays on that articulation's
 * instrument, on a sampler track and on a Performance track (its part planned per articulation, and
 * legato never handed over across a change). A song whose notes name none renders as it always did,
 * to the byte: its digests are pinned here from before articulations played on Performance tracks.
 */
import { createHash } from 'node:crypto';
import { type Note, newPlugin, newProject, newRegion, newTrack, PPQ, type Project, type Track } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileTempo } from '../src/compile.ts';
import { createMidiEffect, EventList, type MidiHost } from '../src/midifx.ts';
import {
  type PerformanceManifest,
  partArticulations,
  partInstruments,
  partNotes,
  partSamples,
  planTrack,
} from '../src/parts.ts';
import { planPart } from '../src/performance.ts';
import { EV_ON } from '../src/protocol.ts';
import { type InstrumentManifest, type RenderSource, renderSession, type ZoneManifest } from '../src/render.ts';
import { encodeWav } from '../src/wav.ts';

const SR = 48000;
const FILE_SR = 44100;

/** A tone a second and a half long, its own colour per instrument (so which one played is heard). */
function tone(freq: number, harmonic: number, seconds = 1.5): Float32Array {
  const n = Math.round(FILE_SR * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / FILE_SR;
    const env = Math.min(1, i / 120) * Math.exp(-t * 0.6);
    out[i] = (Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(2 * Math.PI * freq * harmonic * t)) * 0.4 * env;
  }
  return out;
}

const HARMONICS: Record<string, number> = { keys: 2, keys_stac: 3, strings: 2, strings_pizz: 5, strings_trem: 7 };

/** A Performance instrument's data: two recorded notes, one layer, its kind as the pack says. */
function perfData(name: string, kind: PerformanceManifest['kind']): PerformanceManifest {
  const frames = Math.round(FILE_SR * 1.5);
  const row = (sample: number, midi: number) => ({
    sample,
    midi,
    layer: 1,
    start: 0,
    attack: 200,
    frames,
    tune: 0,
    gainDb: 0,
    ...(kind === 'sus'
      ? { loopStart: Math.round(FILE_SR * 0.4), loopEnd: Math.round(FILE_SR * 1.2), loopRho: 0.95 }
      : {}),
  });
  return {
    kind,
    release: kind === 'sus' ? 0.4 : 0.2,
    lag: 0,
    maxLead: 0.04,
    legatoSkip: 0.12,
    xfade: 0.14,
    pan: 0,
    width: 0.8,
    maxAttack: 0,
    ...(kind === 'sus' ? { rebow: 2.5 } : {}),
    rows: [row(0, 60), row(1, 67)],
    files: [`${name}/60.wav`, `${name}/67.wav`],
  };
}

const PERF: Record<string, PerformanceManifest['kind']> = {
  strings: 'sus',
  strings_pizz: 'short',
  strings_trem: 'sus',
};

function manifest(name: string): InstrumentManifest {
  const zone = (root: number, lo: number, hi: number): ZoneManifest => ({
    file: `${name}/${root}.wav`,
    root,
    lo,
    hi,
    lovel: 0,
    hivel: 127,
    gain: 0,
    start: 0,
    end: Math.round(FILE_SR * 1.5),
    loopStart: 0,
    loopEnd: 0,
    rate: FILE_SR,
    rr: 0,
  });
  const kind = PERF[name];
  return {
    pack: 'test',
    name,
    release: 0.2,
    attack: 0.002,
    oneShot: false,
    velocityRange: 12,
    zones: [zone(60, 0, 63), zone(67, 64, 127)],
    ...(kind ? { performance: perfData(name, kind) } : {}),
  };
}

/** The instruments a render asked for, by name. */
const asked = new Set<string>();

const source = {
  instrument: async (_pack: string, name: string) => {
    asked.add(name);
    return manifest(name);
  },
  sample: async (_pack: string, file: string) => {
    const [name = '', key = '60'] = file.replace('.wav', '').split('/');
    const f = 440 * 2 ** ((Number(key) - 69) / 12);
    const t = tone(f, HARMONICS[name] ?? 2);
    return encodeWav([t, t], FILE_SR);
  },
  audio: async () => {
    throw new Error('no audio here');
  },
  impulse: async () => {
    throw new Error('no impulses here');
  },
} as unknown as RenderSource;

const q = PPQ;

/** A phrase: legato steps, a held note long enough to re-bow, a chord, and short notes. */
function phrase(): Note[] {
  return [
    { t: 0, d: q, p: 60, v: 90 },
    { t: q, d: q, p: 62, v: 80 },
    { t: 2 * q, d: q, p: 64, v: 100 },
    { t: 3 * q, d: q / 2, p: 67, v: 70 },
    { t: 3 * q + q / 2, d: q / 2, p: 65, v: 70 },
    { t: 4 * q, d: 7 * q, p: 64, v: 95 },
    { t: 12 * q, d: 2 * q, p: 55, v: 80 },
    { t: 12 * q, d: 2 * q, p: 60, v: 80 },
    { t: 12 * q, d: 2 * q, p: 64, v: 80 },
    { t: 14 * q, d: q / 4, p: 67, v: 110 },
    { t: 14 * q + q / 2, d: q / 4, p: 69, v: 110 },
    { t: 15 * q, d: q / 4, p: 71, v: 110 },
  ];
}

function song(edit?: (keys: Track, strings: Track) => void): Project {
  const p = newProject('Articulations');
  p.tempo = [{ tick: 0, bpm: 100 }];
  const keys = { ...newTrack('Keys', { type: 'sampler', pack: 'test', name: 'keys' }), id: 'trk_keys' };
  keys.regions = [{ ...newRegion(0, 16 * q), notes: phrase() }];
  const strings = {
    ...newTrack('Strings', { type: 'performance', pack: 'test', name: 'strings', play: { seed: 3 } }),
    id: 'trk_strings',
  };
  strings.regions = [{ ...newRegion(0, 16 * q), notes: phrase().map((n) => ({ ...n, p: n.p - 5 })) }];
  edit?.(keys, strings);
  p.tracks = [keys, strings];
  return p;
}

async function digest(p: Project): Promise<string> {
  const out = await renderSession(p, source, { sampleRate: SR, tail: 1 });
  expect(out.errors).toEqual([]);
  const h = createHash('sha256');
  for (const c of out.channels) h.update(Buffer.from(c.buffer, c.byteOffset, c.byteLength));
  return h.digest('hex').slice(0, 16);
}

describe('a song whose notes name no articulation', () => {
  it('renders to the byte as before, a Performance part included', async () => {
    expect(await digest(song())).toBe('27a224c11abdb12f');
  });

  it("plays a sampler track's articulations as it always did", async () => {
    const d = await digest(
      song((keys) => {
        keys.articulations = [
          { id: 'art_s', name: 'Staccato', instrument: { type: 'sampler', pack: 'test', name: 'keys_stac' } },
        ];
        keys.regions = keys.regions.map((r) => ({
          ...r,
          notes: r.notes.map((n, i) => (i % 3 ? n : { ...n, art: 'art_s' })),
        }));
      }),
    );
    expect(d).toBe('283f6dd1b409cab8');
  });

  it('plays a random arpeggio as it always did, from the start', async () => {
    const d = await digest(
      song((keys) => {
        const arp = newPlugin('arpeggiator');
        arp.params = { ...arp.params, mode: 4, rate: 3 };
        keys.midiFx = [arp];
      }),
    );
    expect(d).toBe('0cf0d528e65cfb15');
  });

  it('renders as before when its tracks list articulations its notes never use', async () => {
    const plain = await digest(song());
    const listed = await digest(
      song((keys, strings) => {
        keys.articulations = [
          { id: 'art_s', name: 'Staccato', instrument: { type: 'sampler', pack: 'test', name: 'keys_stac' } },
        ];
        strings.articulations = [
          { id: 'art_p', name: 'Pizzicato', instrument: { type: 'performance', pack: 'test', name: 'strings_pizz' } },
        ];
      }),
    );
    expect(listed).toBe(plain);
  });
});

const PIZZ = {
  id: 'art_p',
  name: 'Pizzicato',
  instrument: { type: 'performance', pack: 'test', name: 'strings_pizz' },
} as const;
const TREM = {
  id: 'art_t',
  name: 'Tremolo',
  instrument: { type: 'performance', pack: 'test', name: 'strings_trem' },
} as const;

/** A Performance track's plans, with every articulation's data at hand. */
function plansOf(p: Project, track = 'trk_strings') {
  const t = p.tracks.find((x) => x.id === track) as Track;
  const arts = new Map(
    t.articulations.map((a) => [a.id, perfData(a.instrument.type === 'performance' ? a.instrument.name : '', 'short')]),
  );
  for (const a of t.articulations)
    if (a.instrument.type === 'performance')
      arts.set(a.id, manifest(a.instrument.name).performance as PerformanceManifest);
  const plans = planTrack(t, p, compileTempo(p, SR), SR, manifest('strings').performance, arts);
  if (plans?.kind !== 'performance') throw new Error('not planned');
  return plans;
}

describe('a Performance track with articulations', () => {
  it('plays notes on an articulation on its instrument, the rest on its own', async () => {
    const p = song((_keys, strings) => {
      strings.articulations = [PIZZ, TREM];
      strings.regions = strings.regions.map((r) => ({
        ...r,
        notes: r.notes.map((n, i) => (i >= 9 ? { ...n, art: PIZZ.id } : i === 5 ? { ...n, art: TREM.id } : n)),
      }));
    });
    const plans = plansOf(p);
    expect(partInstruments(plans)).toEqual(['test/strings', 'test/strings_pizz', 'test/strings_trem']);
    expect(plans.notes.filter((n) => n.key === 'test/strings_pizz')).toHaveLength(3);
    // (the held note is re-bowed on the tremolo as on its own: two bows)
    expect(plans.notes.filter((n) => n.key === 'test/strings_trem').length).toBeGreaterThanOrEqual(2);
    expect(partSamples(plans, 'test/strings_pizz').length).toBeGreaterThan(0);
    // and the render plays them: it sounds otherwise, and asked for nothing more than it plays
    asked.clear();
    const d = await digest(p);
    expect(d).not.toBe('27a224c11abdb12f');
    expect([...asked].sort()).toEqual(['keys', 'strings', 'strings_pizz', 'strings_trem']);
  });

  it('loads only the articulations its notes use', async () => {
    const p = song((_keys, strings) => {
      strings.articulations = [PIZZ, TREM];
      strings.regions = strings.regions.map((r) => ({
        ...r,
        notes: r.notes.map((n, i) => (i === 0 ? { ...n, art: PIZZ.id } : n)),
      }));
    });
    expect(partArticulations(p.tracks[1] as Track).map((a) => a.id)).toEqual([PIZZ.id]);
    asked.clear();
    await digest(p);
    expect(asked.has('strings_trem')).toBe(false);
    expect(asked.has('strings_pizz')).toBe(true);
  });

  it('never hands legato over across an articulation change', () => {
    // arco, a pizzicato note in the gap, arco again: without the pizzicato the two arco notes slur
    const notes = (withPizz: boolean): Note[] => [
      { t: 0, d: q, p: 60, v: 90 },
      ...(withPizz ? [{ t: q, d: 10, p: 64, v: 90, art: PIZZ.id }] : []),
      { t: q + 20, d: q, p: 62, v: 90 },
    ];
    const plan = (withPizz: boolean) =>
      plansOf(
        song((_keys, strings) => {
          strings.articulations = [PIZZ];
          strings.regions = [{ ...newRegion(0, 4 * q), notes: notes(withPizz) }];
        }),
      ).notes.filter((n) => !n.key);
    const slurred = plan(false);
    expect(slurred.map((n) => (n.sus?.legatoK ?? 0) > 0)).toEqual([false, true]);
    const split = plan(true);
    expect(split.map((n) => (n.sus?.legatoK ?? 0) > 0)).toEqual([false, false]);
  });

  it("keeps legato between notes of the same articulation, and a chord isn't a change", () => {
    const p = song((_keys, strings) => {
      strings.articulations = [PIZZ];
      strings.regions = [
        {
          ...newRegion(0, 4 * q),
          notes: [
            { t: 0, d: q, p: 60, v: 90 },
            // a pizzicato note with the next arco note, not between
            { t: q + 10, d: 10, p: 48, v: 90, art: PIZZ.id },
            { t: q + 10, d: q, p: 62, v: 90 },
          ],
        },
      ];
    });
    const arco = plansOf(p).notes.filter((n) => !n.key);
    expect(arco.map((n) => (n.sus?.legatoK ?? 0) > 0)).toEqual([false, true]);
  });

  it("plays its articulations as the track's own instrument when their data isn't at hand", () => {
    const p = song((_keys, strings) => {
      strings.articulations = [PIZZ];
      strings.regions = strings.regions.map((r) => ({ ...r, notes: r.notes.map((n) => ({ ...n, art: PIZZ.id })) }));
    });
    const t = p.tracks[1] as Track;
    const segments = compileTempo(p, SR);
    const plain = song();
    const without = planTrack(t, p, segments, SR, manifest('strings').performance);
    const before = planTrack(plain.tracks[1] as Track, plain, segments, SR, manifest('strings').performance);
    expect(without).toEqual(before);
  });
});

describe("the Arpeggiator's random mode", () => {
  /** Keys held and the arpeggio's notes over `blocks` blocks of 128 frames, from a start. */
  function run(
    arp: ReturnType<typeof createMidiEffect>,
    host: { beat: number; playing: boolean },
    blocks: number,
    press = true,
  ) {
    const input = new EventList();
    const output = new EventList();
    const keys: number[] = [];
    for (let b = 0; b < blocks; b++) {
      input.clear();
      output.clear();
      if (b === 0 && press) for (const k of [60, 64, 67]) input.push(0, EV_ON, k, 100);
      arp?.process(input, output, 128);
      host.beat += 128 / (0.5 * SR);
      for (let i = 0; i < output.count; i++) if (output.kind[i] === EV_ON) keys.push(output.a[i] as number);
    }
    return keys;
  }
  const make = () => {
    const state = { beat: 0, playing: true };
    const host: MidiHost = { sr: SR, beatSeconds: () => 0.5, beatAt: () => state.beat, playing: () => state.playing };
    const arp = createMidiEffect('arpeggiator', host);
    arp?.setParams({ mode: 4, rate: 3 });
    return { arp, state };
  };

  it('makes the same choices again after a reset', () => {
    const { arp, state } = make();
    const first = run(arp, state, 800);
    expect(new Set(first).size).toBeGreaterThan(2);
    arp?.reset();
    state.beat = 0;
    expect(run(arp, state, 800)).toEqual(first);
  });

  it('makes the same choices from each start of the song', () => {
    const { arp, state } = make();
    const first = run(arp, state, 800);
    // stopped (the keys still held, the arpeggio running on its own clock), then started from the top
    state.playing = false;
    expect(run(arp, state, 400, false).length).toBeGreaterThan(0);
    state.playing = true;
    state.beat = 0;
    expect(run(arp, state, 800, false)).toEqual(first);
  });
});

describe('a part’s dynamics as a lane', () => {
  const dyn: [number, number][] = [
    [0, 0.2],
    [8 * q, 0.9],
    [15 * q, 0.4],
  ];
  const withPlay = (play: object) =>
    song((_, strings) => {
      strings.instrument = { type: 'performance', pack: 'test', name: 'strings', play: { seed: 3, ...play } };
    }).tracks[1] as Track;
  const segments = [{ frame: 0, tick: 0, framesPerTick: (FILE_SR * 60) / 100 / PPQ }];
  const plan = (t: Track) => planTrack(t, {}, segments, FILE_SR, perfData('strings', 'sus'));

  it('plays a song that has a curve note for note as the part’s own plan of it does', () => {
    const t = withPlay({ dyn });
    const plans = plan(t);
    if (plans?.kind !== 'performance') throw new Error('no plan');
    // (what the player is handed: the curve in seconds, as it always was)
    const sec = (tick: number) => ((tick / PPQ) * 60) / 100;
    const direct = planPart(
      { ...perfData('strings', 'sus'), name: 'strings' },
      partNotes(t, segments, FILE_SR),
      { seed: 3, dyn: { t: dyn.map(([x]) => sec(x)), v: dyn.map(([, v]) => v) } },
      FILE_SR,
    );
    expect(plans.notes).toEqual(direct);
  });

  it('plays the same however the lane records, and by velocity alone when it’s off', () => {
    const read = plan(withPlay({ dyn }));
    for (const dynMode of ['touch', 'latch', 'write']) expect(plan(withPlay({ dyn, dynMode }))).toEqual(read);
    expect(plan(withPlay({ dyn, dynMode: 'off' }))).toEqual(plan(withPlay({})));
    expect(plan(withPlay({ dyn, dynMode: 'off' }))).not.toEqual(read);
  });
});
