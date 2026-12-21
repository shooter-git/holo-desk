/** General MIDI programs read from a file and written back: each with a family and a built-in stand-in. */
import { describe, expect, it } from 'vitest';
import { newProject, newRegion, newTrack } from '../src/defaults.ts';
import { GM_STAND_INS, gmFamily, programFor, programInWords } from '../src/general-midi.ts';
import { SYNTH_PRESETS } from '../src/instruments.ts';
import { readMidi, writeMidi } from '../src/midi-file.ts';
import { SOUND_FAMILIES } from '../src/palettes.ts';

describe('General MIDI', () => {
  it('has a family and a stand-in that exists for every program', () => {
    expect(GM_STAND_INS).toHaveLength(128);
    for (let p = 0; p < 128; p++) {
      expect(SYNTH_PRESETS, `program ${p}`).toContain(GM_STAND_INS[p]);
      expect(SOUND_FAMILIES, `program ${p}`).toContain(gmFamily(p));
    }
  });

  it('reads the instrument in a part’s words, the particular before the general', () => {
    expect(programInWords('Violin I')).toBe(40);
    expect(programInWords('Cello')).toBe(42);
    expect(programInWords('English Horn')).toBe(69);
    expect(programInWords('French Horn')).toBe(60);
    expect(programInWords('Electric Piano')).toBe(4);
    expect(programInWords('Piano')).toBe(0);
    expect(programInWords('strings.violin')).toBe(40);
    expect(programInWords('Fretless')).toBe(35);
    expect(programInWords('Track 3')).toBeNull();
  });

  it('writes each track’s program and instrument name, and reads them back with the bank', () => {
    const p = newProject('Programs');
    const parts = [
      newTrack('Cello', { type: 'synth', preset: 'Strings Ensemble' }),
      newTrack('Bass', { type: 'synth', preset: 'Solid Bass' }),
      newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }),
      newTrack('Drums', { type: 'synth', preset: 'Drum Synth' }),
    ];
    for (const t of parts) t.regions = [{ ...newRegion(0, 3840), notes: [{ t: 0, d: 480, p: 48, v: 90 }] }];
    p.tracks = parts;
    expect(parts.map((t) => programFor(t))).toEqual([42, 33, 0, 0]);
    const back = readMidi(writeMidi(p));
    expect(back.tracks.map((t) => [t.name, t.program, t.instrument])).toEqual([
      ['Cello', 42, 'Strings Ensemble'],
      ['Bass', 33, 'Solid Bass'],
      ['Keys', 0, 'Soft Keys'],
      ['Drums', 0, 'Drum Synth'],
    ]);
  });
});

/** A one-track MIDI file of events, for the reader. */
function file(events: number[][]): Uint8Array {
  const body: number[] = [];
  for (const e of events) body.push(...e);
  body.push(0, 0xff, 0x2f, 0);
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  return new Uint8Array([
    ...[0x4d, 0x54, 0x68, 0x64],
    ...u32(6),
    0,
    0,
    0,
    1,
    0x01,
    0xe0,
    ...[0x4d, 0x54, 0x72, 0x6b],
    ...u32(body.length),
    ...body,
  ]);
}

describe('reading a part’s sound', () => {
  it('splits a channel where its program changes between notes, each part on its own', () => {
    const name = [...new TextEncoder().encode('Strings')];
    const read = readMidi(
      file([
        [0, 0xff, 0x03, name.length, ...name],
        [0, 0xb0, 0, 1],
        [0, 0xc0, 48],
        [0, 0x90, 60, 90],
        [100, 0x80, 60, 0],
        [0, 0xc0, 45],
        [0, 0x90, 64, 90],
        [100, 0x80, 64, 0],
      ]),
    );
    expect(read.tracks.map((t) => [t.name, t.program, t.notes.map((n) => n.p)])).toEqual([
      ['Strings', 48, [60]],
      ['Strings (2)', 45, [64]],
    ]);
    expect(read.tracks[0]?.bank).toEqual([1, 0]);
  });
});
