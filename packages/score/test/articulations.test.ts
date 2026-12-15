/**
 * The score's technique marks as they sound: pizz. … arco puts exactly the notes between on the
 * track's Pizzicato, a tremolo on a track offered Tremolo plays its samples as one held note, short
 * marks play what the part says, slurs give a Performance part its bows, and the score shows the word
 * where a run the Piano Roll set starts. MusicXML carries the words and pizzicato="yes".
 */
import {
  applyOps,
  type Instrument,
  type Note,
  newProject,
  newRegion,
  offeredArticulations,
  PPQ,
  type Project,
  parseNotation,
  performed,
  type Track,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import {
  addMark,
  bakeArticulations,
  notate,
  type OffersOf,
  readMusicXml,
  removeMarks,
  scoreText,
  toggleArticulation,
  toMusicXml,
} from '../src/index.ts';

const q = PPQ;
const PACK = [
  'violins',
  'violins_pizz',
  'violins_spic',
  'violins_trem',
  'violins_marc',
  'violins_fp',
  'basses',
  'basses_pizz',
  'basses_spic',
];
const offersOf: OffersOf = (t) => offeredArticulations(t.instrument, PACK);

function strings(
  instrument: Instrument = { type: 'sampler', pack: 'vsco2', name: 'violins' },
  notes = 'G4:2 A4:2 B4:2 C5:2 D5:2 E5:2 F#5:2 G5:2',
): Project {
  const p = newProject('Strings');
  const t = p.tracks[0] as Track;
  t.name = 'Violins';
  t.instrument = instrument;
  const r = newRegion(0, 8 * q);
  r.notes = parseNotation(notes, { unit: q / 2 });
  t.regions = [r];
  return p;
}

/** An edit and what its marks make of the notes, applied. */
function edited(p: Project, ops: ReturnType<typeof addMark>['ops']): Project {
  return applyOps(p, [...ops, ...bakeArticulations(p, ops, offersOf)]);
}

const kinds = (p: Project) => {
  const t = p.tracks[0] as Track;
  return (t.regions[0]?.notes ?? [])
    .map((n) => t.articulations.find((a) => a.id === n.art)?.instrument ?? null)
    .map((i) => (i && 'name' in i ? i.name.replace('violins', '').replace('_', '') || 'arco' : '-'));
};

describe('pizz. and arco', () => {
  it('put exactly the notes between the marks on Pizzicato, and the list takes it', () => {
    let p = strings();
    const id = (p.tracks[0] as Track).id;
    p = edited(p, addMark(p, notate(p), id, 1, { t: 2 * q, k: 'text', v: 'pizz.' }).ops);
    expect(kinds(p)).toEqual(['-', '-', 'pizz', 'pizz', 'pizz', 'pizz', 'pizz', 'pizz']);
    p = edited(p, addMark(p, notate(p), id, 1, { t: 5 * q, k: 'text', v: 'arco' }).ops);
    expect(kinds(p)).toEqual(['-', '-', 'pizz', 'pizz', 'pizz', '-', '-', '-']);
    expect((p.tracks[0] as Track).articulations.map((a) => a.id)).toEqual(['pizz']);
    // the word taken away: the notes it put on Pizzicato go back, and the list lets it go
    p = edited(p, removeMarks(p, id, 1, 0, 3 * q, ['text']));
    expect(kinds(p)).toEqual(['-', '-', '-', '-', '-', '-', '-', '-']);
    expect((p.tracks[0] as Track).articulations).toEqual([]);
  });

  it('change nothing on a track not offered them, and spicc. finds Spiccato', () => {
    const synth = strings({ type: 'synth', preset: 'Warm Pad' });
    const ops = addMark(synth, notate(synth), (synth.tracks[0] as Track).id, 1, { t: 0, k: 'text', v: 'pizz.' }).ops;
    expect(bakeArticulations(synth, ops, offersOf)).toEqual([]);
    let p = strings();
    p = edited(p, addMark(p, notate(p), (p.tracks[0] as Track).id, 1, { t: 6 * q, k: 'text', v: 'spicc.' }).ops);
    expect(kinds(p).slice(-2)).toEqual(['spic', 'spic']);
  });

  it('marc. finds Marcato and the word fp Fortepiano, but the dynamic fp is only a dynamic', () => {
    let p = strings();
    const id = (p.tracks[0] as Track).id;
    p = edited(p, addMark(p, notate(p), id, 1, { t: 0, k: 'text', v: 'marc.' }).ops);
    p = edited(p, addMark(p, notate(p), id, 1, { t: 4 * q, k: 'text', v: 'fp' }).ops);
    p = edited(p, addMark(p, notate(p), id, 1, { t: 6 * q, k: 'text', v: 'arco' }).ops);
    expect(kinds(p)).toEqual(['marc', 'marc', 'marc', 'marc', 'fp', 'fp', '-', '-']);
    let d = strings();
    d = edited(d, addMark(d, notate(d), (d.tracks[0] as Track).id, 1, { t: 0, k: 'dyn', v: 'fp' }).ops);
    expect(kinds(d)).toEqual(['-', '-', '-', '-', '-', '-', '-', '-']);
  });
});

describe('a tremolo written on a note', () => {
  it('plays the track’s Tremolo as one held note', () => {
    let p = strings();
    const notes = (p.tracks[0] as Track).regions[0]?.notes.slice(0, 1) as Note[];
    p = edited(p, toggleArticulation(p, notate(p), notes, 'trem3').ops);
    expect(kinds(p)[0]).toBe('trem');
    const played = performed(p).tracks[0]?.regions[0]?.notes ?? [];
    expect(played).toHaveLength(8);
  });

  it('plays repeats as it always has on a track with no Tremolo', () => {
    let p = strings({ type: 'sampler', pack: 'vsco2', name: 'basses' });
    const notes = (p.tracks[0] as Track).regions[0]?.notes.slice(0, 1) as Note[];
    p = edited(p, toggleArticulation(p, notate(p), notes, 'trem3').ops);
    expect((p.tracks[0] as Track).regions[0]?.notes[0]?.art).toBeUndefined();
    expect((performed(p).tracks[0]?.regions[0]?.notes ?? []).length).toBeGreaterThan(8);
  });
});

describe('short marks', () => {
  it('play the sound shortened until the part says Spiccato, then on Spiccato', () => {
    let p = strings();
    const t = p.tracks[0] as Track;
    p = edited(p, toggleArticulation(p, notate(p), (t.regions[0]?.notes ?? []).slice(0, 2), 'stacc').ops);
    expect(kinds(p).slice(0, 2)).toEqual(['-', '-']);
    p = edited(p, [{ op: 'updateTrack', track: t.id, patch: { score: { short: 'spic' } } }]);
    expect(kinds(p).slice(0, 3)).toEqual(['spic', 'spic', '-']);
    // and back: the same sound, shortened
    p = edited(p, [{ op: 'updateTrack', track: t.id, patch: { score: {} } }]);
    expect(kinds(p).slice(0, 2)).toEqual(['-', '-']);
  });
});

describe('slurs on a Performance part', () => {
  it('make the notes under one legato, and the note after it a bow of its own', () => {
    let p = strings({ type: 'performance', pack: 'vsco2', name: 'violins' });
    const id = (p.tracks[0] as Track).id;
    p = edited(p, addMark(p, notate(p), id, 1, { t: q, k: 'slur', e: 3 * q }).ops);
    const legato = (p.tracks[0] as Track).regions[0]?.notes.map((n) => n.x?.legato ?? '-');
    expect(legato).toEqual(['-', '-', true, true, false, '-', '-', '-']);
    // a sampler track's notes keep no bows (only a Performance part hands notes over)
    let s = strings();
    s = edited(s, addMark(s, notate(s), (s.tracks[0] as Track).id, 1, { t: q, k: 'slur', e: 3 * q }).ops);
    expect((s.tracks[0] as Track).regions[0]?.notes.some((n) => n.x)).toBe(false);
  });
});

describe('the score and the Piano Roll agree', () => {
  it('shows the word where a run of notes on an articulation starts, and arco where it ends', () => {
    const p = strings();
    const t = p.tracks[0] as Track;
    t.articulations = [
      { id: 'pizz', name: 'Pizzicato', instrument: { type: 'sampler', pack: 'vsco2', name: 'violins_pizz' } },
    ];
    t.regions[0]?.notes.forEach((n, i) => {
      if (i >= 2 && i < 5) n.art = 'pizz';
    });
    const text = scoreText(notate(p));
    expect(text).toMatch(/"pizz\." a4:q|"pizz\." b4/);
    expect(text).toContain('"arco"');
    expect(text.match(/"pizz\."/g)).toHaveLength(1);
  });

  it('carries pizz. and arco through MusicXML, as words and as pizzicato for a player', () => {
    const p = strings();
    const t = p.tracks[0] as Track;
    t.articulations = [
      { id: 'pizz', name: 'Pizzicato', instrument: { type: 'sampler', pack: 'vsco2', name: 'violins_pizz' } },
    ];
    t.regions[0]?.notes.forEach((n, i) => {
      if (i >= 2 && i < 5) n.art = 'pizz';
    });
    const xml = toMusicXml(notate(p));
    expect(xml).toContain('<words>pizz.</words>');
    expect(xml).toContain('<sound pizzicato="yes"/>');
    expect(xml).toContain('<sound pizzicato="no"/>');
    const back = readMusicXml(xml).project;
    const marks = back.tracks[0]?.regions[0]?.marks?.filter((m) => m.k === 'text').map((m) => m.v);
    expect(marks).toEqual(['pizz.', 'arco']);
    // a player's pizzicato alone, with no words: the words it means
    const bare = xml.replace('<words>pizz.</words>', '<words></words>');
    const read = readMusicXml(bare)
      .project.tracks[0]?.regions[0]?.marks?.filter((m) => m.k === 'text')
      .map((m) => m.v);
    expect(read?.[0]).toBe('pizz.');
  });
});
