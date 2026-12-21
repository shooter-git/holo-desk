/** One test of whether a track plays drums: MIDI export, the score, the Step Grid and a transpose all ask it. */
import { describe, expect, it } from 'vitest';
import { newProject, newRegion, newTrack } from '../src/defaults.ts';
import { isUnpitched, playsHits } from '../src/drums.ts';
import { readMidi, writeMidi } from '../src/midi-file.ts';
import type { Track } from '../src/types.ts';

const synth = (name: string, preset: string) => newTrack(name, { type: 'synth', preset });
const sampler = (name: string, pack: string, inst: string) => newTrack(name, { type: 'sampler', pack, name: inst });

describe('whether a track plays drums', () => {
  it('knows every drum machine, a sliced Sampler, and a kit by its map', () => {
    for (const preset of ['Drum Synth', 'Analog Machine', 'Punch Machine', 'Lo-fi Machine', 'Hand Machine'])
      expect(isUnpitched(synth('Beat', preset)), preset).toBe(true);
    expect(isUnpitched(synth('Keys', 'Soft Keys'))).toBe(false);
    const chops = newTrack('Chops', { type: 'sample', file: 'f', params: { mode: 2 } } as Track['instrument']);
    expect(isUnpitched(chops)).toBe(true);
    const groove = sampler('Groove', 'pk', 'studio');
    expect(isUnpitched(groove, { pads: [{ key: 36, name: 'Kick' }] })).toBe(true);
    expect(isUnpitched(groove, { pitched: false })).toBe(true);
    expect(isUnpitched(groove, {})).toBe(false);
  });

  it('goes by a pack’s name until its map is known, and the map outweighs the name', () => {
    const marimba = sampler('Mallets', 'orchestral-percussion', 'marimba');
    expect(isUnpitched(marimba)).toBe(true);
    expect(isUnpitched(marimba, {})).toBe(false);
    // (playsHits alone says nothing before the map)
    expect(playsHits(marimba.instrument, null)).toBe(false);
  });

  it('takes a part written as drums, or a track named so, as drums; an audio track never', () => {
    const written = synth('Taps', 'Soft Keys');
    written.score = { drums: {} };
    expect(isUnpitched(written)).toBe(true);
    expect(isUnpitched(synth('Percussion', 'Soft Keys'))).toBe(true);
    const audio = { ...synth('Drums', 'Soft Keys'), kind: 'audio' as const };
    expect(isUnpitched(audio)).toBe(false);
  });

  it('puts every drum machine on channel 10 in a MIDI file, as General MIDI wants', () => {
    const p = newProject('Beat');
    const parts = [synth('Keys', 'Soft Keys'), synth('Beat', 'Analog Machine'), synth('Hands', 'Hand Machine')];
    for (const t of parts) t.regions = [{ ...newRegion(0, 3840), notes: [{ t: 0, d: 480, p: 36, v: 100 }] }];
    p.tracks = parts;
    expect(readMidi(writeMidi(p)).tracks.map((t) => [t.name, t.channel])).toEqual([
      ['Keys', 0],
      ['Beat', 9],
      ['Hands', 9],
    ]);
  });
});
