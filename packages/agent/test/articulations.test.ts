/**
 * Articulations and the Legato tools from the agent: what a track is offered by its pack, notes put on
 * one (notes_write's markers, regions' articulation action), its list kept to what its notes are on,
 * and the Legato tools (regions' shape action) as pure, repeatable edits.
 */
import {
  MAIN_ARTICULATION,
  type Note,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import type { PackSummary } from '../src/api.ts';
import { fakeJobApi } from '../src/api.ts';
import { MIDI_NOTE_EDITS, noteShape, shapeArgs, shapeOps, trackOffers } from '../src/edits/index.ts';
import { BAR, call, refused } from './helpers.ts';

/** The orchestral pack as the host lists it: Performance data on every instrument. */
const VSCO2: PackSummary = {
  id: 'vsco2',
  name: 'Orchestra',
  instruments: [
    ['violins', 'sus'],
    ['violins_pizz', 'short'],
    ['violins_spic', 'short'],
    ['violins_trem', 'sus'],
    ['basses', 'sus'],
    ['basses_pizz', 'short'],
    ['basses_spic', 'short'],
    ['harp', 'oneshot'],
  ].map(([name, kind]) => ({ name: name as string, title: name as string, category: 'Strings', performance: kind })),
};

/** A pack whose cello has pizzicato and staccato samples, but no Performance data. */
const CELLO: PackSummary = {
  id: 'bigcat-cello',
  name: 'Cello',
  instruments: ['cello', 'cello_stac', 'cello_pizz'].map((name) => ({ name, title: name, category: 'Strings' })),
};

function orchestra(): Project {
  const p = newProject('Strings');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const violins: Track = {
    ...newTrack('Violins', { type: 'performance', pack: 'vsco2', name: 'violins' }),
    id: 'trk_vln',
  };
  violins.regions = [
    {
      ...newRegion(0, BAR * 4, 'Theme'),
      id: 'rgn_theme',
      notes: [0, 1, 2, 3, 4, 5, 6, 7].map((i): Note => ({ t: i * PPQ, d: PPQ / 2, p: 67 + (i % 3), v: 90 })),
    },
  ];
  const basses: Track = { ...newTrack('Basses', { type: 'sampler', pack: 'vsco2', name: 'basses' }), id: 'trk_cb' };
  const cello: Track = { ...newTrack('Cello', { type: 'sampler', pack: 'bigcat-cello', name: 'cello' }), id: 'trk_vc' };
  const pad: Track = { ...newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }), id: 'trk_pad' };
  p.tracks = [violins, basses, cello, pad];
  return parseProject(p);
}

const setup = () => fakeJobApi(orchestra(), { packs: [VSCO2, CELLO] });
const track = (p: Project, id: string) => p.tracks.find((t) => t.id === id) as Track;

describe('what a track is offered', () => {
  it('offers a Performance string section the siblings that play a Performance part, Arco first', () => {
    const p = orchestra();
    expect(trackOffers(track(p, 'trk_vln'), [VSCO2]).map((o) => o.name)).toEqual([
      'Arco',
      'Pizzicato',
      'Spiccato',
      'Tremolo',
    ]);
    expect(trackOffers(track(p, 'trk_cb'), [VSCO2]).map((o) => o.kind)).toEqual(['arco', 'pizz', 'spic']);
    // a sampler's siblings need no Performance data; a Performance track's do
    expect(trackOffers(track(p, 'trk_vc'), [CELLO]).map((o) => o.kind)).toEqual(['arco', 'pizz', 'stac']);
    const perfCello = {
      ...track(p, 'trk_vc'),
      instrument: { type: 'performance', pack: 'bigcat-cello', name: 'cello' },
    } as Track;
    expect(trackOffers(perfCello, [CELLO])).toEqual([]);
    expect(trackOffers(track(p, 'trk_pad'), [VSCO2, CELLO])).toEqual([]);
  });

  it('lists them for the agent, with which its notes are on', async () => {
    const api = setup();
    const text = (await call(api, 'regions', { action: 'articulations', track: 'Violins' })).text;
    expect(text).toMatch(/pizz\s+Pizzicato \(vsco2\/violins_pizz\): 0 notes/);
    expect(text).toMatch(/arco\s+Arco \(the instrument itself\): 8 notes/);
    expect((await call(api, 'regions', { action: 'articulations', track: 'Pad' })).text).toMatch(/no articulations/);
  });
});

describe('notes put on an articulation', () => {
  it('adds the articulation to the list with its first note, and drops it with its last', async () => {
    const api = setup();
    expect(track(api.project, 'trk_vln').articulations).toEqual([]);
    await call(api, 'regions', {
      action: 'articulation',
      track: 'Violins',
      start: '2',
      end: '3',
      articulation: 'pizz',
    });
    const v = track(api.project, 'trk_vln');
    expect(v.articulations.map((a) => [a.id, a.name])).toEqual([['pizz', 'Pizzicato']]);
    expect(v.regions[0]?.notes.map((n) => n.art ?? '-')).toEqual(['-', '-', '-', '-', 'pizz', 'pizz', 'pizz', 'pizz']);
    // (one undo step: the list and the notes together)
    expect(api.batches.at(-1)?.ops.map((o) => o.op)).toEqual(['updateTrack', 'setNotes']);
    await call(api, 'regions', { action: 'articulation', track: 'Violins', articulation: 'arco' });
    expect(track(api.project, 'trk_vln').articulations).toEqual([]);
    expect(track(api.project, 'trk_vln').regions[0]?.notes.some((n) => n.art)).toBe(false);
  });

  it('refuses one the track isn’t offered, saying what it is', async () => {
    const api = setup();
    expect(await refused(api, 'regions', { action: 'articulation', track: 'Basses', articulation: 'trem' })).toMatch(
      /isn't offered Tremolo: its pack has Arco, Pizzicato, Spiccato/,
    );
    expect(await refused(api, 'regions', { action: 'articulation', track: 'Pad', articulation: 'pizz' })).toMatch(
      /no articulations/,
    );
  });

  it('writes them from the notation, and notes_show shows them as written', async () => {
    const api = setup();
    await call(api, 'notes_write', {
      track: 'Cello',
      at: '1',
      notes: 'C3:2 [pizz] E3:1 G3:1 [arco] C4:4',
      unit: '1/8',
    });
    const c = track(api.project, 'trk_vc');
    expect(c.articulations.map((a) => a.id)).toEqual(['pizz']);
    expect(c.regions[0]?.notes.map((n) => n.art ?? '-')).toEqual(['-', 'pizz', 'pizz', '-']);
    const shown = (await call(api, 'notes_show', { track: 'Cello' })).text;
    expect(shown.match(/art=pizz/g)?.length).toBe(2);
    // replaced by notes on none: the list lets it go
    await call(api, 'notes_write', { track: 'Cello', at: '1', notes: 'C3:8', unit: '1/8', replace: true });
    expect(track(api.project, 'trk_vc').articulations).toEqual([]);
    expect(await refused(api, 'notes_write', { track: 'Pad', at: '1', notes: '[pizz] C4:1' })).toMatch(
      /no articulations/,
    );
  });

  it('refreshes a list that keeps one no note is on', async () => {
    const p = orchestra();
    const v = track(p, 'trk_vln');
    v.articulations = [
      { id: 'old', name: 'Pizzicato', instrument: { type: 'performance', pack: 'vsco2', name: 'violins_pizz' } },
    ];
    const api = fakeJobApi(p, { packs: [VSCO2] });
    expect((await call(api, 'regions', { action: 'articulations', track: 'Violins' })).text).toMatch(/Pizzicato/);
    expect(track(api.project, 'trk_vln').articulations).toHaveLength(1);
    await call(api, 'regions', { action: 'articulations', track: 'Violins', refresh: true });
    expect(track(api.project, 'trk_vln').articulations).toEqual([]);
  });
});

describe('the Legato tools', () => {
  const ctx = { tempo: [{ tick: 0, bpm: 120 }], meter: [{ tick: 0, num: 4, den: 4 }], grid: PPQ / 4, legatoGap: 0.06 };

  it('are each pure: the same notes give the same result', () => {
    const notes: Note[] = [
      { t: 0, d: 400, p: 60, v: 80 },
      { t: 480, d: 400, p: 62, v: 80 },
      { t: 960, d: 400, p: 64, v: 80 },
    ];
    for (const shape of MIDI_NOTE_EDITS) {
      const a = shape.run(notes, shapeArgs(shape), ctx);
      expect(shape.run(notes, shapeArgs(shape), ctx), shape.id).toEqual(a);
      expect(notes[0]?.d, `${shape.id} leaves the notes given as they were`).toBe(400);
    }
  });

  it('Slur these closes the gaps and marks each note after the first legato; Separate bows marks each its own', () => {
    const slur = noteShape('slur');
    const separate = noteShape('separate');
    if (!slur || !separate) throw new Error('no legato tools');
    const notes: Note[] = [
      { t: 0, d: 400, p: 60, v: 80 },
      { t: 480, d: 400, p: 62, v: 80 },
      { t: 960, d: 400, p: 64, v: 80 },
    ];
    const slurred = slur.run(notes, {}, ctx).map((s) => s.note);
    expect(slurred.map((n) => n.d)).toEqual([480, 480, 400]);
    expect(slurred.map((n) => n.x?.legato)).toEqual([undefined, true, true]);
    expect(separate.run(notes, {}, ctx).map((s) => s.note.x?.legato)).toEqual([false, false, false]);
  });

  it('runs on a region from the agent, as one undo step named for it', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'shape', region: 'Theme', shape: 'slur' });
    const notes = track(api.project, 'trk_vln').regions[0]?.notes ?? [];
    expect(notes.map((n) => n.d)).toEqual([PPQ, PPQ, PPQ, PPQ, PPQ, PPQ, PPQ, PPQ / 2]);
    expect(api.batches.at(-1)?.label).toMatch(/^Slur these: 8 notes/);
  });

  it('runs on the studio’s selected notes', async () => {
    const api = fakeJobApi(orchestra(), {
      packs: [VSCO2],
      state: {
        selection: { track: 'trk_vln', regions: [], notes: 2, noteRefs: [{ region: 'rgn_theme', notes: [2, 3] }] },
      },
    });
    await call(api, 'regions', { action: 'shape', region: 'selected', shape: 'separate' });
    const notes = track(api.project, 'trk_vln').regions[0]?.notes ?? [];
    expect(notes.map((n) => n.x?.legato ?? '-')).toEqual(['-', '-', false, false, '-', '-', '-', '-']);
    await call(api, 'regions', { action: 'articulation', region: 'selected', articulation: 'spiccato' });
    expect(track(api.project, 'trk_vln').regions[0]?.notes.map((n) => n.art ?? '-')).toEqual([
      '-',
      '-',
      'spic',
      'spic',
      '-',
      '-',
      '-',
      '-',
    ]);
  });

  it('grows a region to hold what a tool gives back', () => {
    const p = orchestra();
    const t = track(p, 'trk_vln');
    const shape = noteShape('slur');
    if (!shape) throw new Error('slur');
    const { ops } = shapeOps(t, () => true, shape, {}, ctx);
    expect(ops.map((o) => o.op)).toEqual(['setNotes']);
    expect(MAIN_ARTICULATION.kind).toBe('arco');
  });
});

describe('the score’s technique words from the agent', () => {
  it('score_write’s pizz. and arco put the notes on Pizzicato and back', async () => {
    const api = setup();
    await call(api, 'score_write', { text: 'bar 1\n  P3: "pizz." c3:q d3:q "arco" e3:q f3:q' });
    const c = track(api.project, 'trk_vc');
    expect(c.regions[0]?.notes.map((n) => n.art ?? '-')).toEqual(['pizz', 'pizz', '-', '-']);
    expect(c.articulations.map((a) => a.id)).toEqual(['pizz']);
    // (one undo step with the bars)
    expect(api.batches).toHaveLength(1);
  });

  it('score_part says what short marks play, where the pack offers it', async () => {
    const api = setup();
    await call(api, 'score_write', { text: 'bar 1\n  P3: c3:q+stacc d3:q+stacc e3:h' });
    await call(api, 'score_part', { part: 'P3', short: 'stac' });
    expect(track(api.project, 'trk_vc').regions[0]?.notes.map((n) => n.art ?? '-')).toEqual(['stac', 'stac', '-']);
    expect(await refused(api, 'score_part', { part: 'P2', short: 'stac' })).toMatch(/isn't offered Staccato/);
  });
});
