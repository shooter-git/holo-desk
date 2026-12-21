/** Transpose song: the notes, the key, the chords and the plugins' keys moved together, drums left alone. */
import { notate, pitchOf, spellInKey } from '@holo/score';
import {
  applyOps,
  freezeKey,
  type KeyMode,
  keysOf,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseKey,
  parseProject,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { keyLetters, transposeChord } from '../src/edits/chords.ts';
import {
  isUnpitched,
  keyWithin,
  semitonesTo,
  transposeLabel,
  transposeLines,
  transposeRefusal,
  transposeSong,
} from '../src/edits/transpose.ts';

const BAR = PPQ * 4;
const LETTERS = 'CDEFGAB';

function track(name: string, instrument: Track['instrument'], pitches: number[], id = name.toLowerCase()): Track {
  const t = newTrack(name, instrument);
  t.id = `trk_${id}`;
  t.regions = [
    {
      ...newRegion(0, BAR * 8),
      id: `rgn_${id}`,
      notes: pitches.map((p, i) => ({ t: (i % 32) * PPQ, d: PPQ, p, v: 90 })),
    },
  ];
  return t;
}

const KIT_MAP = { pads: [{ key: 36, name: 'Kick' }] };

function song(): Project {
  const p = newProject('Transpose');
  p.key = 'C major';
  p.keys = [
    { tick: 0, fifths: 0, mode: 'major' },
    { tick: BAR * 4, fifths: 1, mode: 'minor' },
  ];
  p.chords = [
    { tick: 0, symbol: 'C/E' },
    { tick: BAR, symbol: 'Bb7' },
    { tick: BAR * 2, symbol: 'N.C.' },
    { tick: BAR * 4, symbol: 'Em7' },
  ];
  const piano = track('Piano', { type: 'synth', preset: 'Soft Keys' }, [60, 64, 67]);
  piano.midiFx = [{ ...newPlugin('harmonizer', { key: 0 }), id: 'fx_harm' }];
  const bass = track('Bass', { type: 'synth', preset: 'Solid Bass' }, [36, 43]);
  bass.channel.inserts.push({ ...newPlugin('pitch', { key: 0 }), id: 'fx_tune' });
  bass.channel.automation = [
    {
      param: 'fx:fx_tune:key',
      points: [
        [0, 0],
        [BAR * 4, 7],
      ],
      mode: 'read',
    },
  ];
  const kit = track('Kit', { type: 'sampler', pack: 'some-pack', name: 'studio-kit' }, [36, 38], 'kit');
  kit.name = 'Groove'; // (its map says it's a kit; its name doesn't)
  const machine = track('Machine', { type: 'synth', preset: 'Drum Synth' }, [36, 42]);
  const slices = track(
    'Chops',
    { type: 'sample', file: 'f_loop', params: { mode: 2 } } as Track['instrument'],
    [60, 61],
  );
  const voice = newTrack('Vocal', { type: 'none' });
  voice.id = 'trk_vocal';
  voice.kind = 'audio';
  voice.regions = [
    {
      ...newRegion(0, BAR * 2),
      id: 'rgn_vocal',
      audio: {
        file: 'f_vocal',
        offset: 0,
        gain: 0,
        fadeIn: 0,
        fadeOut: 0,
        stretch: 1,
        notes: {
          mode: 'mono',
          v: 1,
          n: [
            { t: 0.5, d: 0.4, p: 64.1 },
            { t: 1, d: 0.3, p: null },
          ],
        },
      },
    },
  ];
  p.tracks = [piano, bass, kit, machine, slices, voice];
  return p;
}

const maps = (t: Track) => (t.instrument.type === 'sampler' ? KIT_MAP : null);
const after = (p: Project, ops: ReturnType<typeof transposeSong>['ops']) => parseProject(applyOps(p, ops));

describe('a chord symbol moved to another key', () => {
  it('spells the root and the bass for the new key', () => {
    expect(transposeChord('C/E', 2, keyLetters(2, 2), { fifths: 2, mode: 'major' })).toBe('D/F#');
    // G major → F major, down a tone: B♭7 (its ♭III7) becomes A♭7
    expect(transposeChord('Bb7', -2, keyLetters(-2, -2), { fifths: -1, mode: 'major' })).toBe('Ab7');
    expect(transposeChord('F#m7b5', 1, keyLetters(1, -5), { fifths: -5, mode: 'major' })).toBe('Gm7b5');
    expect(transposeChord('C6/9', 3, keyLetters(3, -3), { fifths: -3, mode: 'major' })).toBe('Eb6/9');
  });

  it('leaves what is not a chord as it is', () => {
    for (const text of ['N.C.', '%', 'tacet', '']) expect(transposeChord(text, 2, 1)).toBeNull();
  });

  it('moves every root of a key, and its slash basses, into every key spelling', () => {
    // 15 signatures × 2 modes: the 30 key spellings, each a source and every interval from it
    const modes: KeyMode[] = ['major', 'minor'];
    for (const mode of modes)
      for (let fifths = -7; fifths <= 7; fifths++)
        for (let s = -12; s <= 12; s++) {
          if (s === 0) continue;
          const to = keyWithin(fifths + 7 * s);
          const letters = keyLetters(s, to - fifths);
          expect(Number.isInteger(letters)).toBe(true);
          for (const degree of [0, 2, 4, 5, 7, 9, 11]) {
            // (a minor key's notes are its relative major's)
            const from = spellInKey(60 + degree + 7 * fifths, fifths, mode);
            const root = `${LETTERS[from.step]}${from.alter > 0 ? '#'.repeat(from.alter) : 'b'.repeat(-from.alter)}`;
            const moved = transposeChord(`${root}/${root}`, s, letters, { fifths: to, mode });
            const [r, b] = (moved as string).split('/') as [string, string];
            expect(r).toBe(b);
            const step = LETTERS.indexOf(r[0] as string);
            const alter = [...r.slice(1)].reduce((n, c) => n + (c === '#' ? 1 : -1), 0);
            // the same pitch class moved, with a single accidental at most
            expect((((pitchOf({ step, alter, octave: 4 }) - pitchOf(from) - s) % 12) + 12) % 12).toBe(0);
            expect(Math.abs(alter)).toBeLessThanOrEqual(1);
          }
        }
  });
});

describe('the key spelled within six sharps or flats', () => {
  it('leans sharp at six unless asked for flats', () => {
    expect(keyWithin(6)).toBe(6);
    expect(keyWithin(-6)).toBe(6);
    expect(keyWithin(6, 'flat')).toBe(-6);
    expect(keyWithin(8)).toBe(-4);
    expect(keyWithin(-7)).toBe(5);
  });

  it('says how far a key is, the nearer way or the way asked', () => {
    const p = { key: 'A minor', keys: undefined };
    expect(semitonesTo(p, parseKey('D minor') as never)).toBe(5);
    expect(semitonesTo(p, parseKey('F# minor') as never)).toBe(-3);
    expect(semitonesTo(p, parseKey('F# minor') as never, 'up')).toBe(9);
    expect(semitonesTo(p, parseKey('D minor') as never, 'down')).toBe(-7);
    expect(() => semitonesTo(p, parseKey('D major') as never)).toThrow(/keeps the mode.*D minor/);
    expect(() => semitonesTo(p, parseKey('A minor') as never)).toThrow(/already/);
    expect(() => semitonesTo({ key: null, keys: undefined }, parseKey('D minor') as never)).toThrow(/no key/);
  });
});

describe('Transpose song', () => {
  it('knows drums by either test', () => {
    const p = song();
    const named = (n: string) => p.tracks.find((t) => t.name === n) as Track;
    expect(isUnpitched(named('Groove'), KIT_MAP)).toBe(true);
    expect(isUnpitched(named('Machine'), null)).toBe(true);
    expect(isUnpitched(named('Chops'), null)).toBe(true);
    expect(isUnpitched(named('Piano'), null)).toBe(false);
    const drums = track('Drums', { type: 'synth', preset: 'Soft Keys' }, [36]);
    expect(isUnpitched(drums, null)).toBe(true);
  });

  it('moves the pitched notes, the keys, the chords and the plugins’ keys up a tone', () => {
    const p = song();
    const { ops, report } = transposeSong(p, 2, {}, maps);
    const q = after(p, ops);
    const notes = (id: string) => q.tracks.find((t) => t.id === id)?.regions[0]?.notes.map((n) => n.p);
    expect(notes('trk_piano')).toEqual([62, 66, 69]);
    expect(notes('trk_bass')).toEqual([38, 45]);
    // the drums didn't move: a kit by its map, the Drum Synth, a sliced Sampler
    expect(notes('trk_kit')).toEqual([36, 38]);
    expect(notes('trk_machine')).toEqual([36, 42]);
    expect(notes('trk_chops')).toEqual([60, 61]);
    expect(report.drums).toEqual(['Groove', 'Machine', 'Chops']);
    // the keys: C major → D major, E minor at bar 5 → F# minor
    expect(q.key).toBe('D major');
    expect(keysOf(q)).toEqual([
      { tick: 0, fifths: 2, mode: 'major' },
      { tick: BAR * 4, fifths: 3, mode: 'minor' },
    ]);
    expect(q.chords.map((c) => c.symbol)).toEqual(['D/F#', 'C7', 'N.C.', 'F#m7']);
    expect(report.chordsKept).toEqual(['N.C.']);
    // the Harmonizer and Pitch Correction, with its key automation
    const piano = q.tracks.find((t) => t.id === 'trk_piano') as Track;
    const bass = q.tracks.find((t) => t.id === 'trk_bass') as Track;
    expect(piano.midiFx?.[0]?.params.key).toBe(2);
    expect(bass.channel.inserts.find((x) => x.id === 'fx_tune')?.params.key).toBe(2);
    expect(bass.channel.automation?.[0]?.points).toEqual([
      [0, 2],
      [BAR * 4, 9],
    ]);
    // a recording keeps its pitch unless asked
    const vocal = q.tracks.find((t) => t.id === 'trk_vocal') as Track;
    expect(vocal.regions[0]?.audio?.notes?.n[0]?.to).toBeUndefined();
    expect(report.recordings).toEqual([{ track: 'Vocal', why: 'a recording keeps its pitch' }]);
    expect(transposeLabel(report)).toBe('Transpose song +2 (to D major)');
    const text = transposeLines(report).join('\n');
    expect(text).toMatch(/^Transpose song \+2 \(to D major\): 5 notes on Piano and Bass, the key C major → D major/);
    expect(text).toMatch(/Left alone \(drums: their keys are pads\): Groove, Machine and Chops/);
    expect(text).toMatch(/"N\.C\."/);
  });

  it('moves only what is ticked', () => {
    const p = song();
    const { ops } = transposeSong(p, -3, { key: false, chords: false, effects: false }, maps);
    const q = after(p, ops);
    expect(q.key).toBe('C major');
    expect(q.chords).toEqual(p.chords);
    expect(q.tracks[0]?.midiFx?.[0]?.params.key).toBe(0);
    expect(q.tracks[0]?.regions[0]?.notes.map((n) => n.p)).toEqual([57, 61, 64]);
  });

  it('shifts a one-line recording’s notes when asked, as the Notes view does', () => {
    const p = song();
    const { ops, report } = transposeSong(p, 2, { lines: true }, maps);
    const q = after(p, ops);
    const n = q.tracks.find((t) => t.id === 'trk_vocal')?.regions[0]?.audio?.notes?.n;
    expect(n?.[0]?.to).toBeCloseTo(66.1, 5);
    expect(n?.[1]?.to).toBeUndefined();
    expect(report.lines).toEqual(['Vocal']);
  });

  it('spells a key at six sharps or flats as asked, and keeps the song’s words for its key', () => {
    const p = song();
    p.key = 'C major';
    p.keys = undefined;
    expect(after(p, transposeSong(p, 6).ops).key).toBe('F# major');
    expect(after(p, transposeSong(p, 6, { spell: 'flat' }).ops).key).toBe('Gb major');
    const minor = song();
    minor.keys = undefined;
    minor.key = 'E harmonic minor';
    expect(after(minor, transposeSong(minor, 2).ops).key).toBe('F# harmonic minor');
    // to a key as chosen: G♭ major, written so
    const to = parseKey('Gb major') as { fifths: number; mode: KeyMode };
    expect(after(p, transposeSong(p, semitonesTo(p, to), { to }).ops).key).toBe('Gb major');
  });

  it('refuses notes that would leave 0–127, naming the tracks and bars, and changes nothing', () => {
    const p = song();
    (p.tracks[0]?.regions[0]?.notes[2] as { p: number }).p = 120;
    const { ops, report } = transposeSong(p, 12, {}, maps);
    expect(ops).toEqual([]);
    expect(report.refused).toEqual([{ track: 'Piano', bars: 'bar 1', high: true }]);
    expect(transposeRefusal(report)).toMatch(/Can't transpose up 12: .*Piano \(bar 1, above G9\)/);
    expect(transposeRefusal(transposeSong(p, 2, {}, maps).report)).toBeNull();
  });

  it('warns of notes moved out of an instrument’s usual range', () => {
    const p = song();
    // (the Score's check allows a tone past the range; so does this)
    p.tracks.push(track('Violin', { type: 'synth', preset: 'Strings Ensemble' }, [54, 55, 57, 67]));
    const { report } = transposeSong(p, -3, {}, maps);
    expect(report.ranges).toEqual(['Violin: 2 notes below G3 (bar 1)']);
  });

  it('lists a frozen track that plays live until frozen again', () => {
    const p = song();
    p.files = [{ id: 'f_render', name: 'render.wav', seconds: 8, rate: 48000, channels: 2 }];
    const piano = p.tracks[0] as Track;
    piano.frozen = { file: 'f_render', key: freezeKey(p, piano.id) as string, rate: 48000 };
    expect(transposeSong(p, 2, {}, maps).report.frozen).toEqual(['Piano']);
  });

  it('carries a note’s spelling with it, and the Score spells in the new key', () => {
    const p = song();
    p.keys = undefined;
    p.key = 'F major';
    p.chords = [];
    const piano = p.tracks[0] as Track;
    piano.regions[0] = {
      ...(piano.regions[0] as Track['regions'][number]),
      notes: [
        { t: 0, d: PPQ, p: 70, v: 90, n: { sp: [6, -1, 70], tb: [2, 70] } },
        { t: PPQ, d: PPQ, p: 64, v: 90 },
        { t: PPQ * 2, d: PPQ, p: 65, v: 90 },
      ],
    };
    // F major up a tone to G major: B♭ → C, E → F♯, F → G
    const { ops } = transposeSong(p, 2, {}, maps);
    const q = after(p, ops);
    const moved = q.tracks[0]?.regions[0]?.notes[0];
    expect(moved?.p).toBe(72);
    expect(moved?.n).toEqual({ sp: [0, 0, 72] });
    const doc = notate({ ...q, tracks: [q.tracks[0] as Track] });
    const heads = doc.parts[0]?.staves.flatMap((st) =>
      st.bars.flatMap((b) => b.voices.flatMap((v) => v.events.flatMap((e) => (e.kind === 'chord' ? e.heads : [])))),
    );
    const names = heads?.map((h) => `${LETTERS[h.step]}${h.alter === 1 ? '#' : h.alter === -1 ? 'b' : ''}`);
    expect(names?.slice(0, 3)).toEqual(['C', 'F#', 'G']);
    expect(names?.some((n) => n.endsWith('b'))).toBe(false);
  });

  it('takes a whole number of semitones, ±12 at most', () => {
    const p = song();
    expect(() => transposeSong(p, 0)).toThrow();
    expect(() => transposeSong(p, 13)).toThrow();
    expect(() => transposeSong(p, 1.5)).toThrow();
  });
});
