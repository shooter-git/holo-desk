import { compileClips, compileTempo, compileTrack } from '@holo/engine';
import {
  type Articulation,
  applyOps,
  articulationKind,
  newAudioTrack,
  newProject,
  newRegion,
  newTrack,
  offeredArticulations,
  PPQ,
  type Project,
  parseProject,
  type Region,
  type Track,
  tickToSeconds,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import {
  type CopiedRegions,
  copiedWords,
  copyRegions,
  moveRegions,
  pasteRegions,
  pasteTargets,
} from '../src/edits/regions.ts';

const BAR = PPQ * 4;
const strings = (name: string) => ({ type: 'sampler' as const, pack: 'orchestra', name });
const art = (of: string, kind: string): Articulation => ({
  id: kind,
  name: articulationKind(`${of}_${kind}`)?.name ?? kind,
  instrument: strings(`${of}_${kind}`),
});

/** Violins with two regions (bars 1 and 5), the cellos, a synth, and two audio tracks with takes over each other. */
function song(): Project {
  const p = newProject('Parts');
  const violins: Track = { ...newTrack('Violins', strings('violins')), id: 'violins' };
  violins.articulations = [art('violins', 'pizz'), art('violins', 'trem')];
  violins.regions = [
    {
      ...newRegion(0, BAR, 'Theme'),
      id: 'theme',
      notes: [
        { t: 0, d: PPQ, p: 67, v: 90, art: 'pizz' },
        { t: PPQ, d: PPQ, p: 69, v: 80, art: 'trem' },
        { t: 2 * PPQ, d: PPQ, p: 71, v: 70, n: { a: ['stacc'] } },
      ],
      cc: { '11': [[0, 64]] },
      marks: [{ t: 0, k: 'dyn', v: 'mf' }],
    },
    { ...newRegion(4 * BAR, 2 * BAR, 'Answer'), id: 'answer', notes: [{ t: 0, d: BAR, p: 74, v: 100 }] },
  ];
  const cellos: Track = { ...newTrack('Cellos', strings('cellos')), id: 'cellos' };
  const synth: Track = { ...newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }), id: 'pad' };
  const vocal: Track = { ...newAudioTrack('Vocal'), id: 'vocal' };
  const take = (id: string, file: string, start: number, length: number): Region => ({
    ...newRegion(start, length, id),
    id,
    audio: { file, offset: 1, gain: -2, fadeIn: 0.1, fadeOut: 0.2, stretch: 1 },
  });
  vocal.regions = [take('t1', 'aud_1', 0, 3 * BAR), take('t2', 'aud_2', BAR, BAR)];
  const double: Track = { ...newAudioTrack('Double'), id: 'double' };
  p.files = ['aud_1', 'aud_2'].map((id) => ({ id, name: `${id}.wav`, seconds: 60, rate: 48000, channels: 1 }));
  p.tracks = [violins, cellos, synth, vocal, double];
  return p;
}

const trackOf = (p: Project, id: string) => p.tracks.find((t) => t.id === id) as Track;
const offers = (t: Track) =>
  t.instrument.type === 'sampler' ? offeredArticulations(t.instrument, ['cellos', 'cellos_pizz', 'violins_pizz']) : [];
const all = (p: Project, id: string) =>
  copyRegions(
    p,
    trackOf(p, id).regions.map((r) => r.id),
    true,
  ) as CopiedRegions;
const paste = (p: Project, c: CopiedRegions, targets: string[], at: number | null = null) => {
  const r = pasteRegions(p, c, { targets, at, offers });
  return { ...r, song: applyOps(p, r.ops) };
};

describe('regions copied from one track and pasted on another', () => {
  it('puts a whole part on another track at the same places, all that’s in it kept', () => {
    const p = song();
    const before = JSON.stringify(p);
    const { song: q, made } = paste(p, all(p, 'violins'), ['pad']);
    const got = trackOf(q, 'pad').regions;
    expect(got.map((r) => [r.name, r.start, r.length])).toEqual([
      ['Theme', 0, BAR],
      ['Answer', 4 * BAR, 2 * BAR],
    ]);
    expect(got.map((r) => r.id)).toEqual(made);
    expect(got[0]?.cc).toEqual({ '11': [[0, 64]] });
    expect(got[0]?.marks).toEqual([{ t: 0, k: 'dyn', v: 'mf' }]);
    expect(got[0]?.notes.map((n) => [n.t, n.d, n.p, n.v])).toEqual([
      [0, PPQ, 67, 90],
      [PPQ, PPQ, 69, 80],
      [2 * PPQ, PPQ, 71, 70],
    ]);
    // the track they came from is as it was, and the song reads back
    expect(JSON.stringify(p)).toBe(before);
    expect(trackOf(q, 'violins')).toEqual(trackOf(p, 'violins'));
    expect(() => parseProject(JSON.parse(JSON.stringify(q)))).not.toThrow();
    expect(new Set(q.tracks.flatMap((t) => t.regions.map((r) => r.id))).size).toBe(6);
  });

  it('pastes at a place with their spacing kept, whichever was picked first', () => {
    const p = song();
    for (const ids of [
      ['theme', 'answer'],
      ['answer', 'theme'],
    ]) {
      const { song: q } = paste(p, copyRegions(p, ids) as CopiedRegions, ['pad'], 8 * BAR);
      expect(trackOf(q, 'pad').regions.map((r) => [r.name, r.start])).toEqual([
        ['Theme', 8 * BAR],
        ['Answer', 12 * BAR],
      ]);
    }
  });

  it('keeps each note’s articulation where the track is offered it, and says where it isn’t', () => {
    const p = song();
    const { song: q, ops, notes } = paste(p, all(p, 'violins'), ['cellos']);
    const cellos = trackOf(q, 'cellos');
    expect(ops[0]?.op).toBe('updateTrack');
    expect(cellos.articulations.map((a) => a.instrument)).toEqual([strings('cellos_pizz')]);
    const ids = new Set(cellos.articulations.map((a) => a.id));
    const played = cellos.regions[0]?.notes.map((n) => n.art);
    expect(played).toEqual([[...ids][0], undefined, undefined]);
    // (each on the sound it says: the pizzicato note on the cellos' own)
    const rows = compileTrack(cellos, compileTempo(q, 48000));
    expect(rows.length).toBeGreaterThan(0);
    expect(notes).toEqual(['Cellos has no tremolo: one note plays on its own sound']);
    // a track with none: no id left behind that could come alive later
    const pad = trackOf(paste(p, all(p, 'violins'), ['pad']).song, 'pad');
    expect(pad.articulations).toEqual([]);
    expect(pad.regions.flatMap((r) => r.notes).some((n) => 'art' in n)).toBe(false);
  });

  it('plays all of them on its own track, and on one with the same instrument with no packs here', () => {
    const p = song();
    const own = trackOf(paste(p, all(p, 'violins'), ['violins'], 8 * BAR).song, 'violins');
    expect(own.articulations).toHaveLength(2);
    expect(own.regions[2]?.notes.map((n) => n.art)).toEqual(['pizz', 'trem', undefined]);
    const second: Track = { ...newTrack('Violins II', strings('violins')), id: 'second' };
    // (an id of its own already stands for another sound there)
    second.articulations = [{ id: 'pizz', name: 'Other', instrument: strings('violins_stac') }];
    const q = { ...p, tracks: [...p.tracks, second] };
    const r = pasteRegions(q, all(q, 'violins'), { targets: ['second'], at: null, offers: () => [] });
    const got = trackOf(applyOps(q, r.ops), 'second');
    const sound = (id?: string) => got.articulations.find((a) => a.id === id)?.instrument;
    expect(got.regions[0]?.notes.map((n) => sound(n.art))).toEqual([
      strings('violins_pizz'),
      strings('violins_trem'),
      undefined,
    ]);
    expect(r.notes).toEqual([]);
  });

  it('finds the track’s own of the same kind, with no packs here, and one the table doesn’t know by its name', () => {
    const p = song();
    const own = (id: string, name: string, of: string): Articulation => ({ id, name, instrument: strings(of) });
    trackOf(p, 'violins').articulations = [art('violins', 'pizz'), own('harm', 'Harmonics', 'violins_harmonics')];
    trackOf(p, 'violins').regions[0]?.notes.splice(1, 1, { t: PPQ, d: PPQ, p: 69, v: 80, art: 'harm' });
    for (const [pizz, harm] of [
      ['pizz', 'harm'],
      ['art_a', 'art_b'],
    ] as const) {
      trackOf(p, 'cellos').articulations = [
        own(pizz, 'Plucked', 'cellos_pizz'),
        own(harm, 'Harmonics', 'cellos_harmonics'),
      ];
      const none = { targets: ['cellos'], at: null, offers: () => [] };
      const pasted = pasteRegions(p, all(p, 'violins'), none);
      const moved = moveRegions(p, [{ from: 'violins', to: 'cellos', region: 'theme', start: 0 }], () => []);
      for (const r of [pasted, moved]) {
        const got = trackOf(applyOps(p, r.ops), 'cellos');
        expect(got.regions[0]?.notes.map((n) => n.art)).toEqual([pizz, harm, undefined]);
        expect(got.articulations).toEqual(trackOf(p, 'cellos').articulations);
        expect(r.notes).toEqual([]);
      }
    }
  });

  it('plays from the score in a song at another tempo, not at the first song’s times', () => {
    const p = song();
    p.tempo = [{ tick: 0, bpm: 60 }];
    const note = { t: BAR, d: PPQ, p: 60, v: 90 };
    trackOf(p, 'violins').regions = [
      { ...newRegion(0, 2 * BAR), id: 'r', notes: [{ ...note, x: { perf: [4.02, 1, BAR, PPQ, 90], legato: true } }] },
    ];
    const at = (bpm: number, id = 'prj_b') => {
      const q = { ...song(), id, tempo: [{ tick: 0, bpm }] };
      return trackOf(paste(q, all(p, 'violins'), ['cellos']).song, 'cellos').regions[0]?.notes[0];
    };
    expect(at(120)).toEqual({ ...note, x: { legato: true } });
    expect(at(60)?.x).toHaveProperty('perf');
    expect(at(120, p.id)?.x).toHaveProperty('perf');
  });

  it('keeps the pieces of a recording that was cut together, at any tempo', () => {
    const p = song();
    const piece = (i: number): Region => ({
      ...newRegion(i * BAR, BAR, `p${i}`),
      id: `p${i}`,
      audio: { file: 'aud_1', offset: 1 + i * 2, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    });
    // (a phrase of its own two bars on keeps its place in beats)
    trackOf(p, 'vocal').regions = [piece(1), piece(0), piece(2), { ...piece(5), id: 'apart' }];
    for (const bpm of [120, 118, 122, 60, 240]) {
      const q = { ...song(), id: 'prj_b', tempo: [{ tick: 0, bpm }] };
      const got = trackOf(paste(q, all(p, 'vocal'), ['double']).song, 'double').regions;
      const [b, a, c, apart] = got as [Region, Region, Region, Region];
      expect([a.start, b.start, c.start]).toEqual([0, a.length, a.length + b.length]);
      expect(tickToSeconds(q.tempo, c.start + c.length)).toBeCloseTo(6, 2);
      expect(apart.start).toBe(5 * BAR);
      if (bpm === 120) expect(got.map((r) => [r.start, r.length])).toEqual([1, 0, 2, 5].map((i) => [i * BAR, BAR]));
    }
  });

  it('keeps a recording whole when the cut was moved since, at any tempo', () => {
    const piece = (id: string, start: number, end: number): Region => ({
      ...newRegion(start, end - start, id),
      id,
      audio: { file: 'aud_1', offset: start / BAR / 0.5, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    });
    // (the second one's edge dragged earlier, under it; by a hair; and the first one's dragged later)
    for (const [end, start] of [
      [4 * BAR, 4 * BAR - PPQ],
      [4 * BAR, 4 * BAR - 2],
      [5 * BAR, 4 * BAR],
    ] as const)
      for (const bpm of [100, 120, 140]) {
        const p = song();
        trackOf(p, 'vocal').regions = [piece('a', 0, end), piece('b', start, 8 * BAR)];
        const q = { ...song(), id: 'prj_b', tempo: [{ tick: 0, bpm }] };
        const [a, b] = trackOf(paste(q, all(p, 'vocal'), ['double']).song, 'double').regions as [Region, Region];
        const at = tickToSeconds(q.tempo, b.start);
        expect(b.start).toBeLessThanOrEqual(a.start + a.length + 1);
        expect(at).toBeCloseTo(b.audio?.offset ?? Number.NaN, 2);
        expect(at + tickToSeconds(q.tempo, b.length)).toBeCloseTo(16, 2);
      }
  });

  it('plays an articulation as the track’s instrument has it now, not as one it had before', () => {
    const p = song();
    const cellos = trackOf(p, 'cellos');
    // (the violins' pizzicato left in its list by the instrument it had)
    cellos.articulations = [{ ...art('violins', 'pizz'), id: 'left' }];
    const pizz = (q: Project) => {
      const t = trackOf(q, 'cellos');
      const id = t.regions.find((r) => r.name === 'Theme')?.notes[0]?.art;
      return t.articulations.find((a) => a.id === id)?.instrument;
    };
    expect(pizz(paste(p, all(p, 'violins'), ['cellos']).song)).toEqual(strings('cellos_pizz'));
    const to = [{ from: 'violins', to: 'cellos', region: 'theme', start: 0 }];
    for (const copy of [false, true])
      expect(pizz(applyOps(p, moveRegions(p, to, offers, copy).ops))).toEqual(strings('cellos_pizz'));
    // while a note there is on it, it's the track's own way of playing it
    cellos.regions = [{ ...newRegion(8 * BAR, BAR), notes: [{ t: 0, d: PPQ, p: 50, v: 80, art: 'left' }] }];
    expect(pizz(applyOps(p, moveRegions(p, to, offers, true).ops))).toEqual(strings('violins_pizz'));
  });

  it('leaves what the track had before alone where its instrument now has none, and one it’s offered comes first', () => {
    const p = song();
    const left = { ...art('violins', 'pizz'), id: 'left' };
    // a synth, and cellos, both once violins; and pizzicato violins of their own
    trackOf(p, 'pad').articulations = [left];
    trackOf(p, 'cellos').articulations = [left];
    const second: Track = { ...newTrack('Cellos II', strings('cellos')), id: 'second' };
    second.articulations = [art('cellos', 'pizz')];
    second.regions = [{ ...newRegion(0, BAR, 'Pluck'), notes: [{ t: 0, d: PPQ, p: 50, v: 80, art: 'pizz' }] }];
    const plucked: Track = { ...newTrack('Plucked', strings('violins_pizz')), id: 'plucked' };
    p.tracks = [...p.tracks, second, plucked];
    const sound = (q: Project, id: string) => {
      const [t, n] = [trackOf(q, id), trackOf(q, id).regions.at(-1)?.notes[0]];
      return t.articulations.find((a) => a.id === n?.art)?.instrument ?? t.instrument;
    };
    for (const [from, region, to, heard, said] of [
      [
        'violins',
        'theme',
        'pad',
        { type: 'synth', preset: 'Warm Pad' },
        ['Pad has no pizzicato or tremolo: 2 notes play on its own sound'],
      ],
      ['second', second.regions[0]?.id as string, 'cellos', strings('cellos_pizz'), []],
      ['second', second.regions[0]?.id as string, 'plucked', strings('violins_pizz'), []],
    ] as const) {
      const pasted = paste(p, copyRegions(p, [region]) as CopiedRegions, [to]);
      expect([sound(pasted.song, to), pasted.notes]).toEqual([heard, said]);
      for (const copy of [false, true]) {
        const r = moveRegions(p, [{ from, to, region, start: 0 }], offers, copy);
        expect([sound(applyOps(p, r.ops), to), r.notes]).toEqual([heard, said]);
      }
    }
  });

  it('never puts notes that were there on an articulation new to the track', () => {
    const p = song();
    // (as a drag left them before: they name one the cellos haven't got, and play on their own sound)
    trackOf(p, 'cellos').regions = [
      { ...newRegion(8 * BAR, BAR, 'Old'), id: 'old', notes: [{ t: 0, d: PPQ, p: 50, v: 80, art: 'pizz' }] },
    ];
    const cellos = trackOf(paste(p, all(p, 'violins'), ['cellos']).song, 'cellos');
    expect(cellos.articulations.map((a) => a.id)).toEqual(['pizz2']);
    expect(cellos.regions.find((r) => r.id === 'old')?.notes[0]?.art).toBe('pizz');
    expect(cellos.regions.find((r) => r.name === 'Theme')?.notes[0]?.art).toBe('pizz2');
  });

  it('keeps a recording in many pieces in time to the end at another tempo', () => {
    const p = song();
    p.tempo = [{ tick: 0, bpm: 92 }];
    const at = (tick: number) => tickToSeconds(p.tempo, tick);
    trackOf(p, 'vocal').regions = Array.from({ length: 256 }, (_, i) => ({
      ...newRegion(i * PPQ, PPQ, `p${i}`),
      id: `p${i}`,
      audio: { file: 'aud_1', offset: at(i * PPQ), gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    }));
    for (const bpm of [100, 97.3, 104, 92]) {
      const q = { ...song(), id: 'prj_b', tempo: [{ tick: 0, bpm }] };
      const got = trackOf(paste(q, all(p, 'vocal'), ['double']).song, 'double').regions;
      for (const [i, r] of got.entries()) {
        expect(Math.abs(tickToSeconds(q.tempo, r.start) - (r.audio?.offset ?? 0))).toBeLessThan(0.002);
        if (i) expect(r.start).toBe((got[i - 1]?.start ?? 0) + (got[i - 1]?.length ?? 0));
      }
    }
  });

  it('brings an articulation back from a track without it, copied too', () => {
    const p = song();
    const away = applyOps(p, moveRegions(p, [{ from: 'violins', to: 'pad', region: 'theme', start: 0 }], offers).ops);
    const played = (q: Project) =>
      trackOf(q, 'violins')
        .regions.find((r) => r.name === 'Theme')
        ?.notes.map((n) => n.art);
    const back = moveRegions(away, [{ from: 'pad', to: 'violins', region: 'theme', start: 0 }], offers, true);
    expect(played(applyOps(away, back.ops))).toEqual(['pizz', 'trem', undefined]);
    expect(played(paste(away, all(away, 'pad'), ['violins']).song)).toEqual(['pizz', 'trem', undefined]);
    expect(() => paste(away, all(away, 'pad'), ['pad'])).toThrow('That region is there already');
  });

  it('copies recordings with their takes in the order they lie, whichever was picked first', () => {
    const p = song();
    const segments = compileTempo(p, 48000);
    const { song: q } = paste(p, copyRegions(p, ['t2', 't1']) as CopiedRegions, ['double']);
    const plain = (t: Track) =>
      compileClips(t, segments, 48000).map((c) => ({ ...c, id: undefined, region: undefined, key: undefined }));
    expect(plain(trackOf(q, 'double'))).toEqual(plain(trackOf(q, 'vocal')));
    expect(trackOf(q, 'double').regions.map((r) => r.audio)).toEqual(trackOf(p, 'vocal').regions.map((r) => r.audio));
  });

  it('keeps a recording as long as it was, whatever the tempo is there; notes keep their beats', () => {
    for (const bpm of [120, 133.333, 97.3]) {
      const p = song();
      p.tempo = [{ tick: 0, bpm }];
      const q = paste(p, all(p, 'vocal'), ['double'], 5 * BAR + 7).song;
      expect(trackOf(q, 'double').regions.map((r) => r.length)).toEqual([3 * BAR, BAR]);
    }
    const p = song();
    p.tempo = [
      { tick: 0, bpm: 120 },
      { tick: 8 * BAR, bpm: 60 },
    ];
    const q = paste(p, all(p, 'vocal'), ['double'], 8 * BAR).song;
    const got = trackOf(q, 'double').regions;
    // (the second starts as many beats after the first as it did)
    expect(got.map((r) => [r.start, r.length])).toEqual([
      [8 * BAR, 1.5 * BAR],
      [9 * BAR, 0.5 * BAR],
    ]);
    const first = got[0] as Region;
    expect(tickToSeconds(p.tempo, first.start + first.length) - tickToSeconds(p.tempo, first.start)).toBeCloseTo(6, 9);
    expect(trackOf(paste(p, all(p, 'violins'), ['pad'], 8 * BAR).song, 'pad').regions.map((r) => r.length)).toEqual([
      BAR,
      2 * BAR,
    ]);
  });

  it('refuses notes on an audio track and recordings on an instrument track, in a sentence', () => {
    const p = song();
    expect(() => paste(p, all(p, 'violins'), ['vocal'])).toThrow(
      'These are notes: they go on an instrument track, and Vocal is an audio track',
    );
    expect(() => paste(p, all(p, 'vocal'), ['pad'])).toThrow(
      'These are recordings: they go on an audio track, and Pad isn’t one',
    );
  });

  it('doesn’t put a region on top of itself', () => {
    const p = song();
    expect(() => paste(p, all(p, 'violins'), ['violins'])).toThrow('Those regions are there already');
    const once = paste(p, copyRegions(p, ['answer']) as CopiedRegions, ['pad']).song;
    expect(() => paste(once, copyRegions(p, ['answer']) as CopiedRegions, ['pad'])).toThrow(
      'That region is there already',
    );
    // on its own track it may be, asked for as such: to put an octave on it
    const twice = { targets: ['violins'], at: null, offers, doubled: true };
    expect(pasteRegions(p, copyRegions(p, ['answer']) as CopiedRegions, twice).made).toHaveLength(1);
    // (known for the same whatever order its notes' fields are in, as a song read back has them)
    const read = parseProject(JSON.parse(JSON.stringify(paste(p, all(p, 'violins'), ['cellos']).song)));
    expect(() => paste(read, all(p, 'violins'), ['cellos'])).toThrow('Those regions are there already');
    // (one edited since is another region)
    const edited = applyOps(once, [
      {
        op: 'updateRegion',
        track: 'pad',
        region: trackOf(once, 'pad').regions[0]?.id as string,
        patch: { muted: true },
      },
    ]);
    expect(paste(edited, copyRegions(p, ['answer']) as CopiedRegions, ['pad']).made).toHaveLength(1);
  });

  it('spreads several tracks’ regions over the tracks from the chosen one down, each on its own kind', () => {
    const p = song();
    const c = copyRegions(p, ['theme', 't1']) as CopiedRegions;
    expect(pasteTargets(p.tracks, c, 'cellos')).toEqual(['cellos', 'vocal']);
    const two = copyRegions({ ...p, tracks: [trackOf(p, 'violins'), { ...trackOf(p, 'violins'), id: 'x' }] }, [
      'theme',
    ]) as CopiedRegions;
    expect(pasteTargets(p.tracks, two, 'violins')).toEqual(['violins', 'cellos']);
    expect(() => pasteTargets(p.tracks, two, 'pad')).toThrow(/there aren’t enough of their kind from Pad down/);
    expect(copiedWords(c)).toBe('2 regions of 2 tracks');
    expect(copiedWords(all(p, 'violins'))).toBe('both regions of Violins');
    expect(copiedWords(copyRegions(p, ['theme']) as CopiedRegions)).toBe('one region of Violins');
  });

  it('moves and copies dragged regions with their articulations, and leaves the rest as it was', () => {
    const p = song();
    const to = (track: string, start: number) => [{ from: 'violins', to: track, region: 'theme', start }];
    const moved = moveRegions(p, to('cellos', BAR), offers);
    const q = applyOps(p, moved.ops);
    const cellos = trackOf(q, 'cellos');
    expect(cellos.regions.map((r) => [r.id, r.start])).toEqual([['theme', BAR]]);
    expect(cellos.articulations.map((a) => a.instrument)).toEqual([strings('cellos_pizz')]);
    // (the tremolo the cellos haven't plays on their own sound, and isn't forgotten)
    expect(cellos.regions[0]?.notes.map((n) => n.art)).toEqual([cellos.articulations[0]?.id, 'trem', undefined]);
    expect(moved.notes).toEqual(['Cellos has no tremolo: one note plays on its own sound']);
    // moved on to a track with none, and back: as it was
    const away = applyOps(p, moveRegions(p, to('pad', 0), offers).ops);
    const home = moveRegions(away, [{ from: 'pad', to: 'violins', region: 'theme', start: 0 }], offers);
    expect(trackOf(applyOps(away, home.ops), 'violins').regions.find((r) => r.id === 'theme')).toEqual(
      trackOf(p, 'violins').regions[0],
    );
    // in time on its own track, as ever: the one op
    expect(moveRegions(p, to('violins', BAR), offers).ops).toEqual([
      { op: 'moveRegion', from: 'violins', to: 'violins', region: 'theme', start: BAR },
    ]);
    expect(moveRegions(p, to('violins', 0), offers).ops).toEqual([]);
    const copied = moveRegions(p, to('violins', 0), offers, true);
    expect(copied.ops).toHaveLength(1);
    expect(copied.made).toHaveLength(1);
  });
});
