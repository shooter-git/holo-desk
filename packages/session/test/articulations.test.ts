import { describe, expect, it } from 'vitest';
import {
  ARTICULATIONS,
  articulationId,
  articulationKind,
  articulationOps,
  findArticulationKind,
  noteArticulation,
  offeredArticulations,
  tidyArticulations,
  tremoloArticulations,
} from '../src/articulations.ts';
import { newProject, newRegion, newTrack } from '../src/defaults.ts';
import { performed } from '../src/form.ts';
import { formatNotation, parseNotation } from '../src/notation.ts';
import { applyOps } from '../src/ops.ts';
import { realize } from '../src/realize.ts';
import { type Instrument, type Note, PPQ, type Track } from '../src/types.ts';

/** The orchestral pack's string sections, as its map names them. */
const VSCO2 = [
  'violins',
  'violins_pizz',
  'violins_spic',
  'violins_trem',
  'violas',
  'violas_pizz',
  'violas_spic',
  'violas_trem',
  'cellos',
  'cellos_pizz',
  'cellos_spic',
  'cellos_trem',
  'basses',
  'basses_pizz',
  'basses_spic',
  'horns',
  'horns_stac',
  'harp',
];

const violins: Instrument = { type: 'performance', pack: 'vsco2', name: 'violins', play: { seed: 2 } };

describe('the articulations a track is offered', () => {
  it('offers a string section its siblings in the pack, Arco first', () => {
    const offer = offeredArticulations(violins, VSCO2);
    expect(offer.map((o) => o.name)).toEqual(['Arco', 'Pizzicato', 'Spiccato', 'Tremolo']);
    // the main instrument as it is; the others the same kind of instrument, from the same pack
    expect(offer[0]?.instrument).toBe(violins);
    expect(offer[1]?.instrument).toEqual({ type: 'performance', pack: 'vsco2', name: 'violins_pizz' });
  });

  it('offers only what the pack has: no Tremolo for the basses, Staccato for the horns', () => {
    const basses = offeredArticulations({ type: 'sampler', pack: 'vsco2', name: 'basses' }, VSCO2);
    expect(basses.map((o) => o.kind)).toEqual(['arco', 'pizz', 'spic']);
    expect(basses[1]?.instrument).toEqual({ type: 'sampler', pack: 'vsco2', name: 'basses_pizz' });
    expect(offeredArticulations({ type: 'sampler', pack: 'vsco2', name: 'horns' }, VSCO2).map((o) => o.kind)).toEqual([
      'arco',
      'stac',
    ]);
  });

  it('offers nothing to an instrument without siblings, a sibling itself, or a synth', () => {
    expect(offeredArticulations({ type: 'sampler', pack: 'vsco2', name: 'harp' }, VSCO2)).toEqual([]);
    expect(offeredArticulations({ type: 'sampler', pack: 'vsco2', name: 'violins_pizz' }, VSCO2)).toEqual([]);
    expect(offeredArticulations({ type: 'synth', preset: 'Warm Pad' }, VSCO2)).toEqual([]);
  });

  it('knows its ways of playing by name, kind and ending', () => {
    expect(ARTICULATIONS.map((a) => a.kind)).toEqual(['arco', 'pizz', 'spic', 'trem', 'stac', 'marc', 'fp']);
    expect(articulationKind('cello_pizz')?.name).toBe('Pizzicato');
    expect(articulationKind('cello')).toBeUndefined();
    for (const [text, kind] of [
      ['pizz.', 'pizz'],
      ['Pizzicato', 'pizz'],
      ['arco', 'arco'],
      ['spicc.', 'spic'],
      ['trem.', 'trem'],
      ['stacc', 'stac'],
      ['marc.', 'marc'],
      ['Marcato', 'marc'],
      ['fp', 'fp'],
      ['Fortepiano', 'fp'],
    ])
      expect(findArticulationKind(text as string)?.kind).toBe(kind);
    expect(findArticulationKind('dolce')).toBeUndefined();
    // a dynamic spelled out isn't Fortepiano
    expect(findArticulationKind('forte')).toBeUndefined();
    expect(findArticulationKind('fort.')).toBeUndefined();
  });

  it("offers a layered section all seven ways its pack plays it, in the table's order", () => {
    const layered = [
      'violins',
      'violins_pizz',
      'violins_spic',
      'violins_trem',
      'violins_marc',
      'violins_fp',
      'violins_stac',
    ];
    const offer = offeredArticulations({ type: 'sampler', pack: 'orchestral-sections', name: 'violins' }, layered);
    expect(offer.map((o) => o.kind)).toEqual(['arco', 'pizz', 'spic', 'trem', 'stac', 'marc', 'fp']);
    expect(offer.find((o) => o.kind === 'fp')?.instrument).toEqual({
      type: 'sampler',
      pack: 'orchestral-sections',
      name: 'violins_fp',
    });
    expect(
      offeredArticulations({ type: 'sampler', pack: 'orchestral-sections', name: 'violins_marc' }, layered),
    ).toEqual([]);
  });
});

function stringsTrack(notes: Note[]): Track {
  const t = { ...newTrack('Violins', violins), id: 'trk_v' };
  t.regions = [{ ...newRegion(0, PPQ * 8), id: 'rgn_a', notes }];
  return t;
}

describe("a track's list of articulations", () => {
  const offer = offeredArticulations(violins, VSCO2);
  const pizz = offer[1] as (typeof offer)[number];

  it('is empty until a note is put on one, and then holds just that one', () => {
    const t = stringsTrack([
      { t: 0, d: PPQ, p: 67, v: 90 },
      { t: PPQ, d: PPQ, p: 69, v: 90 },
    ]);
    expect(t.articulations).toEqual([]);
    const { id, list } = articulationId(t.articulations, pizz);
    expect(id).toBe('pizz');
    expect(list).toEqual([{ id: 'pizz', name: 'Pizzicato', instrument: pizz.instrument }]);
    const notes = (t.regions[0]?.notes ?? []).map((n, i) => (i === 1 ? { ...n, art: id } : n));
    const ops = articulationOps(t, list, new Map([['rgn_a', notes]]));
    expect(ops.map((o) => o.op)).toEqual(['updateTrack', 'setNotes']);
    const p = newProject('A');
    p.tracks = [t];
    const after = applyOps(p, ops).tracks[0] as Track;
    expect(after.articulations.map((a) => a.id)).toEqual(['pizz']);
    expect(noteArticulation(after, after.regions[0]?.notes[1]?.art).name).toBe('Pizzicato');
    expect(noteArticulation(after, after.regions[0]?.notes[0]?.art).name).toBe('Arco');
    // back on Arco: the list empties
    const back = articulationOps(after, after.articulations, new Map([['rgn_a', notes.map(({ art: _, ...n }) => n)]]));
    expect((applyOps(applyOps(p, ops), back).tracks[0] as Track).articulations).toEqual([]);
  });

  it('reuses the id it has for an instrument, and the main instrument is none', () => {
    const { list } = articulationId([], pizz);
    expect(articulationId(list, pizz)).toEqual({ id: 'pizz', list });
    expect(articulationId(list, offer[0] as typeof pizz)).toEqual({ id: undefined, list });
    // an id taken by something else: the next free one
    const taken = [{ id: 'pizz', name: 'Other', instrument: { type: 'synth', preset: 'Warm Pad' } as Instrument }];
    expect(articulationId(taken, pizz).id).toBe('pizz2');
  });

  it("keeps an articulation the table doesn't know, used or not", () => {
    const list = [
      { id: 'a1', name: 'Mine', instrument: { type: 'sampler', pack: 'p', name: 'whatever' } as Instrument },
      { id: 'a2', name: 'Pizzicato', instrument: pizz.instrument },
    ];
    expect(tidyArticulations(list, []).map((a) => a.id)).toEqual(['a1']);
    expect(tidyArticulations(list, [{ t: 0, d: 1, p: 60, v: 1, art: 'a2' }])).toBe(list);
  });
});

describe('a tremolo written on a note', () => {
  const ctx = { start: 0, tempo: [{ tick: 0, bpm: 120 }], keys: [] };
  const note: Note = { t: 0, d: PPQ * 2, p: 67, v: 90, art: 'trem', n: { a: ['trem3'] } };

  it('plays as one held note on a tremolo articulation', () => {
    const list = [
      {
        id: 'trem',
        name: 'Tremolo',
        instrument: { type: 'sampler', pack: 'vsco2', name: 'violins_trem' } as Instrument,
      },
    ];
    const tremolo = tremoloArticulations(list);
    expect([...tremolo]).toEqual(['trem']);
    expect(realize([note], { ...ctx, tremolo })).toEqual([note]);
  });

  it('plays held in the song as it plays (its track has the tremolo articulation)', () => {
    const t = stringsTrack([note]);
    t.articulations = [
      { id: 'trem', name: 'Tremolo', instrument: { type: 'performance', pack: 'vsco2', name: 'violins_trem' } },
    ];
    const p = newProject('T');
    p.tracks = [t];
    expect(performed(p).tracks[0]?.regions[0]?.notes).toEqual([note]);
    t.articulations = [];
    expect(performed({ ...p, tracks: [{ ...t }] }).tracks[0]?.regions[0]?.notes.length).toBe(16);
  });

  it('plays as repeats without one, as it always has', () => {
    const out = realize([note], ctx);
    expect(out.length).toBe(16);
    expect(realize([{ ...note, art: undefined }], { ...ctx, tremolo: new Set(['trem']) }).length).toBe(16);
  });
});

describe('articulations in the notation', () => {
  it('puts the notes after a marker on that articulation, until another', () => {
    const notes = parseNotation('C4:1 [pizz] E4:1 (G4 C5):2 [arco] C5:2 [spicc.] D5:1', { unit: 480 });
    expect(notes.map((n) => n.art ?? '-')).toEqual(['-', 'pizz', 'pizz', 'pizz', '-', 'spic']);
  });

  it("refuses a marker it doesn't know", () => {
    expect(() => parseNotation('[dolce] C4:1', { unit: 480 })).toThrow(/isn't an articulation/);
  });

  it('writes the markers back where the articulation changes', () => {
    const text = 'C4:1 [pizz] E4:1 (G4 C5):2 [arco] C5:2';
    const notes = parseNotation(text, { unit: 480 });
    expect(formatNotation(notes, 480, 0, 'C4', (n) => n.art ?? 'arco')).toBe(text);
    // without, as it always was
    expect(formatNotation(notes, 480)).toBe('C4:1 E4:1 (G4 C5):2 C5:2');
  });
});
