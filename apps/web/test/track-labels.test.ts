import { newAudioTrack } from '@holo/session';
import { afterEach, describe, expect, it } from 'vitest';
import { inputLabel, instrumentLabel } from '../src/app/track-labels.ts';
import { library } from '../src/audio/samples.ts';

const originalPacks = library.packs;

afterEach(() => {
  library.packs = originalPacks;
});

describe('track labels', () => {
  it('formats mono and stereo audio inputs', () => {
    const t = newAudioTrack('Vocals');
    expect(inputLabel(t)).toBe('Input 1');
    t.audioInput = { input: 2, channels: 2, monitor: false };
    expect(inputLabel(t)).toBe('Input 3-4');
  });

  it('formats synth, glass, sampler and performance instrument labels', () => {
    library.packs = [
      {
        id: 'piano-pack',
        name: 'Pianos',
        license: 'CC0',
        credit: 'Test',
        instruments: [{ name: 'grand', title: 'Concert Grand', category: 'Keys', zones: 10, size: 5 }],
      },
    ];
    expect(instrumentLabel({ type: 'synth', preset: 'Soft Keys' })).toBe('Soft Keys');
    expect(instrumentLabel({ type: 'glass' })).toBe('Glass');
    expect(instrumentLabel({ type: 'glass', line: true })).toBe('Glass Line');
    expect(instrumentLabel({ type: 'none' })).toBe('No instrument');
    expect(instrumentLabel({ type: 'sampler', pack: 'piano-pack', name: 'grand' })).toBe('Concert Grand');
    expect(instrumentLabel({ type: 'performance', pack: 'piano-pack', name: 'grand' })).toBe(
      'Concert Grand (Performance)',
    );
    expect(instrumentLabel({ type: 'sampler', pack: 'missing', name: 'upright' })).toBe('upright');
  });
});
