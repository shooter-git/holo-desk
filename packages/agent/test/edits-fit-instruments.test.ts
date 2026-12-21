/** Imported MIDI and MusicXML parts on instruments that fit them: installed sounds first, else a built-in synth. */
import type { PartHint } from '@holo/session';
import { describe, expect, it } from 'vitest';
import type { PackSummary } from '../src/api.ts';
import { fullerWith, instrumentsFor, type Library } from '../src/edits/fit-instruments.ts';

const part = (name: string, program?: number, drums = false): PartHint => ({
  name,
  ...(program !== undefined ? { program } : {}),
  drums,
});

const NONE: Library = { packs: [] };

const ORCHESTRA: PackSummary = {
  id: 'orchestra',
  name: 'Orchestra',
  instruments: [
    { name: 'violins', title: 'Violins', category: 'strings' },
    { name: 'violins_pizz', title: 'Violins pizzicato', category: 'strings' },
    { name: 'cellos', title: 'Cellos', category: 'strings' },
    { name: 'flute', title: 'Flute', category: 'woodwinds' },
    { name: 'studio_kit', title: 'Studio Kit', category: 'drums', kit: true },
    { name: 'kit_808', title: '808 Kit', category: 'drums', kit: true },
  ],
};

describe('instruments for imported parts', () => {
  it('stands in a built-in synth for each family when nothing is installed, and a kit for channel 10', () => {
    const fits = instrumentsFor(
      [
        part('Track 1', 0),
        part('Track 2', 33),
        part('Track 3', 40),
        part('Track 4', 56),
        part('Track 5', 73),
        part('Track 6', 89),
        part('Drums', 0, true),
        part('Beat', 25, true),
        part('Channel 1'),
      ],
      NONE,
    );
    expect(fits.map((f) => (f.instrument.type === 'synth' ? f.instrument.preset : f.instrument.type))).toEqual([
      'Soft Keys',
      'Solid Bass',
      'Strings Ensemble',
      'FM Brass',
      'Air Whistle',
      'Warm Pad',
      'Drum Synth',
      'Analog Machine',
      'Soft Keys',
    ]);
    expect(fits.every((f) => f.standIn)).toBe(true);
  });

  it('takes installed sounds, a name over a generic program, and a pack’s pizzicato for program 45', () => {
    const lib: Library = { packs: [ORCHESTRA] };
    const fits = instrumentsFor(
      [
        part('Cello', 48),
        part('Strings', 48),
        part('Pizz', 45),
        part('Flute'),
        part('Kit', 0, true),
        part('Beat', 25, true),
      ],
      lib,
    );
    expect(fits.map((f) => f.said)).toEqual([
      'Cellos (Orchestra)',
      'Violins (Orchestra)',
      'Violins pizzicato (Orchestra)',
      'Flute (Orchestra)',
      'Studio Kit (Orchestra)',
      '808 Kit (Orchestra)',
    ]);
    // the same file and packs, the same answer
    expect(instrumentsFor([part('Cello', 48)], lib)).toEqual(instrumentsFor([part('Cello', 48)], lib));
  });

  it('keeps the old way on request, and names a pack that would sound better', () => {
    expect(instrumentsFor([part('Cello', 42)], NONE, 'stand-in')[0]?.said).toBe('Soft Keys');
    const fits = instrumentsFor([part('Violin', 40), part('Horn', 60), part('Bass', 33)], NONE);
    const lib: Library = {
      packs: [],
      available: [{ ...ORCHESTRA, installed: false, bytes: 1.1e9 }],
    };
    expect(fullerWith(fits, lib)).toBe(
      'Strings would sound fuller with the Orchestra pack (1.1 GB): Install in the Library.',
    );
  });
});
