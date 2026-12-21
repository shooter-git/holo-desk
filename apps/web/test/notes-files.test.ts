/** Files dropped on the tracks: a MIDI or MusicXML file is notes, never tried as a recording. */
import { describe, expect, it } from 'vitest';
import { isAudioFile } from '../src/app/actions.ts';

describe('a file dropped on the tracks', () => {
  it('is a recording by its name or type, but a MIDI file is not, though browsers call it audio/midi', () => {
    const file = (name: string, type = '') => new File([], name, { type });
    expect(isAudioFile(file('take.wav', 'audio/wav'))).toBe(true);
    expect(isAudioFile(file('take', 'audio/webm'))).toBe(true);
    expect(isAudioFile(file('band.mid', 'audio/midi'))).toBe(false);
    expect(isAudioFile(file('band.midi', 'audio/x-midi'))).toBe(false);
    expect(isAudioFile(file('score.musicxml'))).toBe(false);
  });
});
