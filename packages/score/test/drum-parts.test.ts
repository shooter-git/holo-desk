/** A drum machine's part is written as drums: the score asks the same test MIDI export and the Step Grid do. */
import { newTrack } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { partDefaults } from '../src/instruments.ts';

describe('a drum part on the score', () => {
  it('is any drum machine’s, not the Drum Synth’s alone', () => {
    for (const preset of ['Drum Synth', 'Analog Machine', 'Punch Machine', 'Lo-fi Machine', 'Hand Machine'])
      expect(partDefaults(newTrack('Beat', { type: 'synth', preset }), [36, 38]).drums, preset).toBe(true);
    expect(partDefaults(newTrack('Keys', { type: 'synth', preset: 'Soft Keys' }), [60]).drums).toBe(false);
  });
});
