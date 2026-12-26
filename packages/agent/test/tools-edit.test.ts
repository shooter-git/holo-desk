/**
 * Editing, arranging, automating and the song's details: the regions and timeline tools, automate's
 * list, show and plugin references, fx's move and its key, song_set's artist and album, and the new
 * operations through ops_apply.
 */

import {
  FM6_SOUNDS,
  newPlugin,
  newProject,
  newRegion,
  newTrack,
  PLUGINS,
  PPQ,
  PRISM_SOUNDS,
  type Project,
  parseProject,
  type Region,
  SCALES,
  type Track,
  tickToSeconds,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { type FakeJobApi, type FakeJobApiOptions, fakeJobApi } from '../src/api.ts';
import { BAR, call, lastOps, refused } from './helpers.ts';

/**
 * Piano (MIDI: "Riff" bars 1–4 with notes and a mod-wheel lane, "Tag" bar 9), Vocal (audio: "Take"
 * bars 5–8, 20 s into its recording), Pad (empty); EQ, EQ, Reverb and Delay on the Vocal. 92 bpm, D minor.
 */
function editSong(): Project {
  const p = newProject('Edits');
  p.key = 'D minor';
  p.tempo = [{ tick: 0, bpm: 92 }];
  p.files = [{ id: 'aud_take', name: 'Take 3.wav', seconds: 90, rate: 48000, channels: 1 }];
  p.markers = [{ id: 'mrk_chorus', tick: 8 * BAR, name: 'Chorus' }];
  const piano: Track = { ...newTrack('Piano', { type: 'synth', preset: 'Soft Keys' }), id: 'trk_piano' };
  const riff: Region = { ...newRegion(0, 4 * BAR, 'Riff'), id: 'rgn_riff' };
  riff.notes = [
    { t: 10, d: PPQ, p: 62, v: 100 },
    { t: PPQ + 130, d: PPQ, p: 65, v: 80 },
    { t: 2 * BAR + 470, d: PPQ, p: 69, v: 60 },
  ];
  riff.cc = {
    '1': [
      [0, 0],
      [BAR, 64],
    ],
  };
  const tag: Region = { ...newRegion(8 * BAR, BAR, 'Tag'), id: 'rgn_tag' };
  tag.notes = [{ t: 0, d: PPQ, p: 74, v: 90 }];
  piano.regions = [riff, tag];
  const vocal: Track = { ...newTrack('Vocal', { type: 'none' }), id: 'trk_vocal', kind: 'audio' };
  const take: Region = { ...newRegion(4 * BAR, 4 * BAR, 'Take'), id: 'rgn_take' };
  take.audio = { file: 'aud_take', offset: 20, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
  vocal.regions = [take];
  vocal.channel.inserts = [
    { ...newPlugin('eq'), id: 'fx_eq1' },
    { ...newPlugin('eq'), id: 'fx_eq2' },
    { ...newPlugin('reverb'), id: 'fx_verb' },
    { ...newPlugin('delay'), id: 'fx_delay' },
  ];
  const pad: Track = { ...newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }), id: 'trk_pad' };
  p.tracks = [piano, vocal, pad];
  return parseProject(p);
}

const setup = (options: FakeJobApiOptions = {}): FakeJobApi => fakeJobApi(editSong(), options);
const regionOf = (api: FakeJobApi, id: string) =>
  api.project.tracks.flatMap((t) => t.regions).find((r) => r.id === id) as Region;
const trackOf = (api: FakeJobApi, id: string) => api.project.tracks.find((t) => t.id === id) as Track;

describe('regions', () => {
  it('shows a track’s regions, and one in detail with its lanes', async () => {
    const api = setup();
    const list = await call(api, 'regions', { action: 'show', track: 'Piano' });
    expect(list.text).toContain('"Riff" [rgn_riff] on Piano, 1 to 5 (bars 1–4), 3 notes');
    expect(list.text).toContain('"Tag" [rgn_tag]');
    const one = await call(api, 'regions', { action: 'show', region: 'Take' });
    expect(one.text).toContain('audio, Take 3.wav');
    expect(one.text).toContain('starts 20 s into the recording; gain 0 dB');
    expect((await call(api, 'regions', { action: 'show', region: 'rgn_riff' })).text).toContain('CC 1 (mod): 1=0 2=64');
    expect(api.batches).toHaveLength(0);
  });

  it('splits at a position (the region there on the track), and chops at several', async () => {
    const api = setup();
    const r = await call(api, 'regions', { action: 'split', track: 'Vocal', at: '7' });
    const [op] = lastOps(api);
    expect(op).toMatchObject({ op: 'splitRegion', track: 'trk_vocal', region: 'rgn_take', at: 6 * BAR });
    expect(r.progress).toBe('Split "Take" at 7');
    expect(trackOf(api, 'trk_vocal').regions.map((x) => [x.start, x.length])).toEqual([
      [4 * BAR, 2 * BAR],
      [6 * BAR, 2 * BAR],
    ]);
    const chop = setup();
    await call(chop, 'regions', { action: 'split', region: 'Riff', at: '2 3, 4' });
    expect(lastOps(chop).map((o) => (o.op === 'splitRegion' ? o.at : null))).toEqual([3 * BAR, 2 * BAR, BAR]);
    expect(trackOf(chop, 'trk_piano').regions.filter((x) => x.start < 4 * BAR)).toHaveLength(4);
    expect(await refused(chop, 'regions', { action: 'split', region: 'Tag', at: '3' })).toMatch(/isn't inside/);
  });

  it('takes "selected" from the studio, and says when nothing is', async () => {
    const api = setup({ state: { selection: { track: 'trk_piano', regions: ['rgn_riff', 'rgn_tag'] } } });
    await call(api, 'regions', { action: 'mute', region: 'selected' });
    expect(lastOps(api)).toEqual([
      { op: 'updateRegion', track: 'trk_piano', region: 'rgn_riff', patch: { muted: true } },
      { op: 'updateRegion', track: 'trk_piano', region: 'rgn_tag', patch: { muted: true } },
    ]);
    await call(api, 'regions', { action: 'unmute', region: 'selected' });
    expect(regionOf(api, 'rgn_tag').muted).toBe(false);
    expect(await refused(setup(), 'regions', { action: 'mute', region: 'selected' })).toMatch(/No region is selected/);
    expect(await refused(setup(), 'regions', { action: 'mute', region: 'Verse' })).toMatch(/No region "Verse"/);
    expect(await refused(setup(), 'regions', { action: 'mute', track: 'Piano' })).toMatch(/has 2 regions/);
  });

  it('deletes only with confirm', async () => {
    const api = setup();
    expect(await refused(api, 'regions', { action: 'delete', region: 'Tag' })).toMatch(/confirm/);
    await call(api, 'regions', { action: 'delete', region: 'Tag', confirm: true });
    expect(lastOps(api)).toEqual([{ op: 'removeRegion', track: 'trk_piano', region: 'rgn_tag' }]);
  });

  it('copies, moves and repeats, in time and to another track of the same kind', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'copy', region: 'Riff', at: '13', to_track: 'Pad' });
    const copy = trackOf(api, 'trk_pad').regions[0] as Region;
    expect(copy).toMatchObject({ start: 12 * BAR, length: 4 * BAR, name: 'Riff' });
    expect(copy.id).not.toBe('rgn_riff');
    await call(api, 'regions', { action: 'move', region: 'Tag', at: '10' });
    expect(lastOps(api)).toEqual([
      { op: 'moveRegion', from: 'trk_piano', to: 'trk_piano', region: 'rgn_tag', start: 9 * BAR },
    ]);
    await call(api, 'regions', { action: 'repeat', region: 'Tag', times: 3 });
    expect(
      trackOf(api, 'trk_piano')
        .regions.map((x) => x.start)
        .filter((s) => s >= 9 * BAR),
    ).toEqual([9 * BAR, 10 * BAR, 11 * BAR, 12 * BAR]);
    expect(await refused(api, 'regions', { action: 'move', region: 'Take', to_track: 'Pad' })).toMatch(
      /recording: it goes on an audio track/,
    );
    expect(await refused(api, 'regions', { action: 'copy', region: 'rgn_tag' })).toMatch(/Say where/);
  });

  it('puts a whole part on another track, at the same places, in one step', async () => {
    const api = setup();
    const r = await call(api, 'regions', { action: 'copy', region: 'all', track: 'Piano', to_track: 'Pad' });
    expect(r.text).toMatch(/^Copied .* to Pad \(new: rgn_/);
    expect(trackOf(api, 'trk_pad').regions.map((x) => [x.name, x.start, x.length, x.notes, x.cc])).toEqual(
      trackOf(api, 'trk_piano').regions.map((x) => [x.name, x.start, x.length, x.notes, x.cc]),
    );
    expect(lastOps(api)).toHaveLength(2);
    // (asked for twice, nothing is doubled)
    expect(await refused(api, 'regions', { action: 'copy', region: 'all', track: 'Piano', to_track: 'Pad' })).toMatch(
      /there already/,
    );
    // in place on its own track it's layered (an octave is put on it next)
    await call(api, 'regions', { action: 'copy', region: 'rgn_tag', to_track: 'Piano' });
    expect(trackOf(api, 'trk_piano').regions.filter((x) => x.name === 'Tag')).toHaveLength(2);
    await call(api, 'regions', {
      action: 'delete',
      region: trackOf(api, 'trk_piano').regions.at(-1)?.id,
      confirm: true,
    });
    // "all" is a track's: of the whole song it's no region's name
    expect(await refused(api, 'regions', { action: 'copy', region: 'all', to_track: 'Pad' })).toMatch(
      /No region "all"/,
    );
    // and one that's called that is still itself
    await call(api, 'regions', { action: 'rename', region: 'rgn_tag', name: 'All' });
    await call(api, 'regions', { action: 'copy', region: 'all', track: 'Piano', at: '20', to_track: 'Pad' });
    expect(trackOf(api, 'trk_pad').regions.filter((x) => x.start >= 19 * BAR)).toMatchObject([
      { name: 'All', start: 19 * BAR },
    ]);
  });

  it('repeats a whole part after itself, not each region on the next', async () => {
    const api = setup();
    const was = trackOf(api, 'trk_piano').regions.map((r) => [r.name, r.start]);
    const from = Math.min(...trackOf(api, 'trk_piano').regions.map((r) => r.start));
    const to = Math.max(...trackOf(api, 'trk_piano').regions.map((r) => r.start + r.length));
    await call(api, 'regions', { action: 'repeat', region: 'all', track: 'Piano', times: 2 });
    expect(trackOf(api, 'trk_piano').regions.map((r) => [r.name, r.start])).toEqual(
      expect.arrayContaining([0, 1, 2].flatMap((k) => was.map(([n, s]) => [n, (s as number) + k * (to - from)]))),
    );
    expect(trackOf(api, 'trk_piano').regions).toHaveLength(3 * was.length);
  });

  it('trims a recording’s edges and a MIDI region’s', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'trim', region: 'Take', start: '6', end: '8' });
    const take = regionOf(api, 'rgn_take');
    expect([take.start, take.length]).toEqual([5 * BAR, 2 * BAR]);
    expect(take.audio?.offset).toBeCloseTo(20 + tickToSeconds(api.project.tempo, BAR), 9);
    await call(api, 'regions', { action: 'trim', region: 'Riff', start: '2', end: '4' });
    const riff = regionOf(api, 'rgn_riff');
    expect([riff.start, riff.length]).toEqual([BAR, 2 * BAR]);
    expect(riff.notes.map((n) => [n.t, n.p])).toEqual([[BAR + 470, 69]]);
    expect(riff.cc['1']).toEqual([[0, 64]]);
    expect(await refused(api, 'regions', { action: 'trim', region: 'Riff', start: '9' })).toMatch(
      /before the region's end/,
    );
  });

  it('sets a recording’s gain, and scales a MIDI region’s velocities', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'gain', region: 'Take', db: -4.5 });
    expect(regionOf(api, 'rgn_take').audio?.gain).toBe(-4.5);
    await call(api, 'regions', { action: 'gain', region: 'Riff', db: -6 });
    expect(regionOf(api, 'rgn_riff').notes.map((n) => n.v)).toEqual([50, 40, 30]);
    expect(lastOps(api)[0]?.op).toBe('setNotesIn');
  });

  it('fades a recording, and ramps a MIDI region’s velocities', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'fade', region: 'Take', fade_in: 0.25, fade_out: 1.5 });
    expect(regionOf(api, 'rgn_take').audio).toMatchObject({ fadeIn: 0.25, fadeOut: 1.5 });
    await call(api, 'regions', { action: 'fade', region: 'Riff', fade_in: 2 });
    const vs = regionOf(api, 'rgn_riff').notes.map((n) => n.v);
    expect(vs[0]).toBeLessThan(5);
    expect(vs[1]).toBeLessThan(80);
    expect(vs[2]).toBe(60);
  });

  it('stretches a recording (by a ratio, or to an end) and a MIDI region', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'stretch', region: 'Take', ratio: 1.5 });
    expect(regionOf(api, 'rgn_take')).toMatchObject({ length: 6 * BAR, audio: { stretch: 1.5 } });
    await call(api, 'regions', { action: 'stretch', region: 'Take', end: '9' });
    expect(regionOf(api, 'rgn_take')).toMatchObject({ length: 4 * BAR, audio: { stretch: 1 } });
    await call(api, 'regions', { action: 'stretch', region: 'Tag', ratio: 2 });
    const tag = regionOf(api, 'rgn_tag');
    expect([tag.length, tag.notes[0]?.d]).toEqual([2 * BAR, 2 * PPQ]);
  });

  it('renames, quantizes and transposes', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'rename', region: 'Tag', name: 'Ending' });
    expect(regionOf(api, 'rgn_tag').name).toBe('Ending');
    await call(api, 'regions', { action: 'quantize', region: 'Riff', unit: '1/8' });
    expect(regionOf(api, 'rgn_riff').notes.map((n) => n.t)).toEqual([0, PPQ, 2 * BAR + PPQ / 2]);
    const half = setup();
    await call(half, 'regions', { action: 'quantize', region: 'Riff', unit: '1/4', strength: 50 });
    expect(regionOf(half, 'rgn_riff').notes.map((n) => n.t)).toEqual([5, PPQ + 65, 2 * BAR + 235]);
    // swung: the off-eighths fall late (60 % of half an eighth), the others where a straight quantize puts them
    const swing = setup();
    await call(swing, 'regions', { action: 'quantize', region: 'Riff', unit: '1/8', swing: 60 });
    expect(regionOf(swing, 'rgn_riff').notes.map((n) => n.t)).toEqual([0, PPQ, 2 * BAR + PPQ / 2 + 144]);
    expect(swing.batches.at(-1)?.label).toContain('swung 60%');
    // a grid with no off-steps can't
    expect(
      await refused(setup(), 'regions', { action: 'quantize', region: 'Riff', unit: '1/8T', swing: 60 }),
    ).toContain("doesn't swing");
    // into the key: the song is in D minor; an F♯ and a C♯ go to the F and the C under them, the D stays
    const sharp = editSong();
    const riff = sharp.tracks[0]?.regions[0] as Region;
    riff.notes = [
      { ...(riff.notes[0] as Region['notes'][number]), p: 62 },
      { ...(riff.notes[1] as Region['notes'][number]), p: 66 },
      { ...(riff.notes[2] as Region['notes'][number]), p: 61 },
    ];
    const keyed = fakeJobApi(sharp);
    expect((await call(keyed, 'notes_show', { track: 'Piano' })).text).toContain(
      '2 notes outside the key (D minor): F#',
    );
    await call(keyed, 'regions', { action: 'into_key', region: 'Riff' });
    expect(regionOf(keyed, 'rgn_riff').notes.map((n) => n.p)).toEqual([62, 65, 60]);
    expect(keyed.batches.at(-1)?.label).toBe('Moved 2 notes of "Riff" into the key');
    expect((await call(keyed, 'regions', { action: 'into_key', region: 'Riff' })).text).toContain('in the key already');
    expect((await call(keyed, 'notes_show', { track: 'Piano' })).text).not.toContain('outside the key');
    const keyless = editSong();
    keyless.key = null;
    expect(await refused(fakeJobApi(keyless), 'regions', { action: 'into_key', region: 'Riff' })).toContain(
      'has no key',
    );
    await call(api, 'regions', { action: 'transpose', region: 'Riff', semitones: -12 });
    expect(regionOf(api, 'rgn_riff').notes.map((n) => n.p)).toEqual([50, 53, 57]);
    expect(await refused(api, 'regions', { action: 'transpose', region: 'Take', semitones: 2 })).toMatch(/recording/);
    await call(api, 'regions', { action: 'transpose', region: 'Riff', semitones: 48 });
    expect(await refused(api, 'regions', { action: 'transpose', region: 'Riff', semitones: 48 })).toMatch(/0–127/);
  });

  it('writes, shows and clears controller and pitch-bend lanes', async () => {
    const api = setup();
    await call(api, 'regions', { action: 'cc', region: 'Riff', lane: 'pb', points: '1=0 1.3=4096 2=-8192' });
    expect(lastOps(api)).toEqual([
      {
        op: 'setCC',
        track: 'trk_piano',
        region: 'rgn_riff',
        lane: 'pb',
        points: [
          [0, 0],
          [2 * PPQ, 4096],
          [BAR, -8192],
        ],
      },
    ]);
    // new points replace the lane's from the first to the last, the rest stays
    await call(api, 'regions', { action: 'cc', region: 'Riff', lane: 'mod', points: '1.2=30 1.4=40' });
    expect(regionOf(api, 'rgn_riff').cc['1']).toEqual([
      [0, 0],
      [PPQ, 30],
      [3 * PPQ, 40],
      [BAR, 64],
    ]);
    expect((await call(api, 'regions', { action: 'cc', region: 'Riff', lane: 'pb' })).text).toBe(
      'pitch bend on "Riff": 1=0 1.3=4096 2=-8192',
    );
    await call(api, 'regions', { action: 'cc', region: 'Riff', lane: 'pb', clear: true });
    expect(regionOf(api, 'rgn_riff').cc.pb).toBeUndefined();
    expect(await refused(api, 'regions', { action: 'cc', region: 'Riff', lane: '7', points: '9=100' })).toMatch(
      /outside "Riff"/,
    );
    expect(await refused(api, 'regions', { action: 'cc', region: 'Riff', lane: '7', points: '1=300' })).toMatch(
      /0 to 127/,
    );
    expect(await refused(api, 'regions', { action: 'cc', region: 'Riff', lane: 'wobble', points: '1=3' })).toMatch(
      /CC number/,
    );
  });
});

describe('timeline', () => {
  it('lists the song’s sections and takes one by name', async () => {
    // Intro 1–4, Verse 5–8, Chorus 9 on (the song's music ends with bar 9)
    const sectioned = () => {
      const p = editSong();
      p.markers = [
        { id: 'mrk_intro', tick: 0, name: 'Intro' },
        { id: 'mrk_verse', tick: 4 * BAR, name: 'Verse' },
        { id: 'mrk_chorus', tick: 8 * BAR, name: 'Chorus' },
      ];
      return fakeJobApi(p);
    };
    const api = sectioned();
    const list = (await call(api, 'timeline', { action: 'sections' })).text;
    expect(list).toBe('"Intro": bars 1–4\n"Verse": bars 5–8\n"Chorus": bar 9');
    await call(api, 'timeline', { action: 'repeat', section: 'verse' });
    expect(lastOps(api)).toEqual([{ op: 'arrange', edit: 'copy', from: 4 * BAR, to: 8 * BAR, at: 8 * BAR }]);
    expect(api.batches.at(-1)?.label).toBe('Repeated "Verse" (bars 5–8)');
    // before and after another section, and the confirm a move needs
    const moved = sectioned();
    expect(await refused(moved, 'timeline', { action: 'move', section: 'Chorus', at: 'before Verse' })).toMatch(
      /confirm/,
    );
    await call(moved, 'timeline', { action: 'move', section: 'Chorus', at: 'before Verse', confirm: true });
    expect(lastOps(moved)).toEqual([{ op: 'arrange', edit: 'move', from: 8 * BAR, to: 9 * BAR, at: 4 * BAR }]);
    expect(moved.project.markers.map((m) => [m.name, m.tick / BAR])).toEqual([
      ['Intro', 0],
      ['Chorus', 4],
      ['Verse', 5],
    ]);
    await call(moved, 'timeline', { action: 'copy', section: 'Intro', at: 'after Verse' });
    expect(lastOps(moved)).toEqual([{ op: 'arrange', edit: 'copy', from: 0, to: 4 * BAR, at: 9 * BAR }]);
    // a name no section has, and one two have
    expect(await refused(sectioned(), 'timeline', { action: 'repeat', section: 'Bridge' })).toMatch(
      /No section "Bridge". The sections: "Intro" \(bars 1–4\)/,
    );
    const twice = editSong();
    twice.markers = [
      { id: 'a', tick: 0, name: 'Theme' },
      { id: 'b', tick: 4 * BAR, name: 'Theme' },
    ];
    const two = fakeJobApi(twice);
    expect(await refused(two, 'timeline', { action: 'repeat', section: 'Theme' })).toMatch(/2 sections are named/);
    await call(two, 'timeline', { action: 'repeat', section: 'Theme 1' });
    expect(lastOps(two)).toEqual([{ op: 'arrange', edit: 'copy', from: 0, to: 4 * BAR, at: 4 * BAR }]);
    // a section whose marker is inside a bar can't be moved as bars
    const off = editSong();
    off.markers = [{ id: 'a', tick: 4 * BAR + PPQ, name: 'Late' }];
    expect(await refused(fakeJobApi(off), 'timeline', { action: 'repeat', section: 'Late' })).toMatch(/bar lines/);
    // a song with no markers has none
    const bare = editSong();
    bare.markers = [];
    expect((await call(fakeJobApi(bare), 'timeline', { action: 'sections' })).text).toMatch(/no sections/);
  });

  it('writes the song’s chord symbols', async () => {
    const api = setup();
    expect((await call(api, 'chords')).text).toBe('The chords: none.');
    await call(api, 'chords', { at: '9', symbol: 'Dm7' });
    await call(api, 'chords', { set: '1=Dm 1.3=A7 9=Gm7 13=' });
    expect(api.project.chords).toEqual([
      { tick: 0, symbol: 'Dm' },
      { tick: 2 * PPQ, symbol: 'A7' },
      { tick: 8 * BAR, symbol: 'Gm7' },
    ]);
    expect(api.batches.at(-1)?.label).toBe('4 chords written');
    expect((await call(api, 'chords')).text).toBe('The chords: 1.1.1 Dm, 1.3.1 A7, 9.1.1 Gm7.');
    await call(api, 'chords', { at: '1.3', remove: true });
    expect(api.project.chords.map((c) => c.symbol)).toEqual(['Dm', 'Gm7']);
    expect(await refused(api, 'chords', { at: '5', remove: true })).toMatch(/No chord at 5.1.1/);
    expect(await refused(api, 'chords', { at: '5' })).toMatch(/"symbol"/);
    expect(await refused(api, 'chords', { set: 'Dm7' })).toMatch(/isn't a chord at a position/);
  });

  it('inserts bars across the song, as one operation', async () => {
    const api = setup();
    const r = await call(api, 'timeline', { action: 'insert', at: '5', bars: 2 });
    expect(lastOps(api)).toEqual([{ op: 'arrange', edit: 'insert', from: 4 * BAR, to: 6 * BAR }]);
    expect(r.text).toBe('Inserted 2 bars at 5 (4/4); what was at 5 is at 7 now. One undo step takes it back.');
    expect(regionOf(api, 'rgn_take').start).toBe(6 * BAR);
    expect(api.project.markers[0]?.tick).toBe(10 * BAR);
  });

  it('deletes and moves only with confirm; copies to a bar', async () => {
    const api = setup();
    expect(await refused(api, 'timeline', { action: 'delete', from: '9', bars: 1 })).toMatch(/confirm/);
    await call(api, 'timeline', { action: 'delete', from: '9', bars: 1, confirm: true });
    expect(lastOps(api)).toEqual([{ op: 'arrange', edit: 'delete', from: 8 * BAR, to: 9 * BAR }]);
    expect(regionOf(api, 'rgn_tag')).toBeUndefined();
    await call(api, 'timeline', { action: 'copy', from: '1', to: '5', at: '9' });
    expect(lastOps(api)).toEqual([{ op: 'arrange', edit: 'copy', from: 0, to: 4 * BAR, at: 8 * BAR }]);
    expect(trackOf(api, 'trk_piano').regions.filter((x) => x.start === 8 * BAR)).toHaveLength(1);
    expect(await refused(api, 'timeline', { action: 'move', from: '5', to: '9', at: '1' })).toMatch(/confirm/);
    await call(api, 'timeline', { action: 'move', from: '5', to: '9', at: '1', confirm: true });
    expect(regionOf(api, 'rgn_take').start).toBe(0);
  });

  it('takes whole bars only', async () => {
    const api = setup();
    expect(await refused(api, 'timeline', { action: 'insert', at: '5.3', bars: 1 })).toMatch(/isn't on a bar line/);
    expect(await refused(api, 'timeline', { action: 'copy', from: '1', to: '2.2', at: '9' })).toMatch(/bar line/);
    expect(await refused(api, 'timeline', { action: 'move', from: '1', to: '5', at: '3', confirm: true })).toMatch(
      /inside themselves/,
    );
    expect(await refused(api, 'timeline', { action: 'insert', at: '5' })).toMatch(/how many "bars"/);
    expect(api.batches).toHaveLength(0);
  });
});

describe('automate', () => {
  it('lists every setting that can move, with plugins named the way automate takes them', async () => {
    const api = setup();
    const r = await call(api, 'automate', { action: 'list', target: 'Vocal' });
    expect(r.text).toContain('  volume (Volume): -60..6 dB, now 0');
    expect(r.text).toContain('  mute (Mute): 0/1, now 0');
    expect(r.text).toContain('  eq.hsGain (Channel EQ: High Shelf Gain, fx_eq1)');
    expect(r.text).toContain('  eq#2.hsGain (Channel EQ: High Shelf Gain, fx_eq2)');
    expect(r.text).toContain('  delay.mix (');
  });

  it('names the sends a track or a bus could add, so a bus with none yet doesn’t read as one that can’t send', async () => {
    const api = setup();
    // a stack's bus, as a summing stack makes one: no sends yet
    await call(api, 'stack', { action: 'make', name: 'Keys', tracks: ['Piano', 'Pad'], bus: 'new' });
    const stackBus = api.project.buses.find((b) => b.name === 'Keys');
    const reverb = api.project.buses.find((b) => b.name !== 'Keys');
    expect(stackBus?.channel.sends).toEqual([]);
    const bus = await call(api, 'automate', { action: 'list', target: 'Keys' });
    // the reverb it could send to, not itself
    expect(bus.text).toContain(`and sends it doesn't have yet: send:${reverb?.name} (track_set's "sends" adds one`);
    expect(bus.text).not.toContain('send:Keys');
    // a bus the stack's bus plays into (or that plays into it) would loop: not offered
    await call(api, 'track_set', { track: reverb?.name, output: 'Keys' });
    expect((await call(api, 'automate', { action: 'list', target: 'Keys' })).text).not.toContain("doesn't have yet");
    // the master sends nowhere
    expect((await call(api, 'automate', { action: 'list', target: 'master' })).text).not.toContain("doesn't have yet");
  });

  it('takes a plugin by position or id, and shows the lane', async () => {
    const api = setup();
    await call(api, 'automate', { target: 'Vocal', param: 'eq#2.hsGain', points: '5=0 7=-6' });
    expect(lastOps(api)[0]).toMatchObject({ op: 'setAutomation', param: 'fx:fx_eq2:hsGain' });
    await call(api, 'automate', { target: 'Vocal', param: 'fx_verb.mix', points: '5=10 9.3=40', smooth: true });
    expect(lastOps(api)[0]).toMatchObject({ param: 'fx:fx_verb:mix', curve: 'smooth' });
    // the parameter by its name too
    await call(api, 'automate', { target: 'Vocal', param: 'eq.High Shelf Gain', points: '5=3' });
    expect(lastOps(api)[0]).toMatchObject({ param: 'fx:fx_eq1:hsGain' });
    const shown = await call(api, 'automate', { action: 'show', target: 'Vocal', param: 'reverb.mix' });
    expect(shown.text).toBe('Vocal: Space Reverb: Mix (reverb.mix), read, smooth: 5=10 9.3=40');
    // read keeps its meaning: the lane plays again
    await call(api, 'automate', { action: 'off', target: 'Vocal', param: 'reverb.mix' });
    await call(api, 'automate', { action: 'read', target: 'Vocal', param: 'reverb.mix' });
    expect(trackOf(api, 'trk_vocal').channel.automation?.find((a) => a.param === 'fx:fx_verb:mix')?.mode).toBe('read');
    expect(await refused(api, 'automate', { target: 'Vocal', param: 'eq#3.hsGain', points: '1=0' })).toMatch(
      /has no eq#3: add it first.*eq, eq#2, reverb, delay/,
    );
    expect(await refused(api, 'automate', { target: 'Vocal', param: 'list' })).toMatch(/"param" is volume/);
  });

  it("sets a lane's mode, or every lane's on a track, and keeps it when the points are written again", async () => {
    const api = setup();
    await call(api, 'automate', { target: 'Vocal', param: 'volume', points: '5=-6 9=0', mode: 'touch' });
    expect(lastOps(api)[0]).toMatchObject({ op: 'setAutomation', param: 'volume', mode: 'touch' });
    await call(api, 'automate', { target: 'Vocal', param: 'pan', points: '5=0 9=1' });
    // the mode alone, for one lane and for all of them
    const one = await call(api, 'automate', { target: 'Vocal', param: 'pan', mode: 'latch' });
    expect(one.text).toBe('Vocal: Pan automation to Latch.');
    const all = await call(api, 'automate', { target: 'Vocal', mode: 'write' });
    expect(all.text).toBe('Vocal: automation to Write (2 lanes).');
    expect(trackOf(api, 'trk_vocal').channel.automation?.map((a) => a.mode)).toEqual(['write', 'write']);
    // written again, a lane keeps how it records
    await call(api, 'automate', { target: 'Vocal', param: 'volume', points: '5=-3' });
    expect(lastOps(api)[0]).toMatchObject({ mode: 'write' });
    const shown = await call(api, 'automate', { action: 'show', target: 'Vocal', param: 'volume' });
    expect(shown.text).toBe('Vocal: Volume (volume), write: 5=-3');
    expect(await refused(api, 'automate', { target: 'Piano', mode: 'touch' })).toMatch(/no automation lanes yet/);
  });

  it('thins the points it is given, and writes over their stretch only', async () => {
    const api = setup();
    await call(api, 'automate', { target: 'Vocal', param: 'volume', points: '1=-20 9=0 17=-20' });
    // (bars 5 to 7, a point every 192 ticks: -10 dB up to 0)
    const ramp = Array.from({ length: 41 }, (_, i) => `t:${PPQ * 16 + i * 192}=${-10 + i * 0.25}`).join(' ');
    const r = await call(api, 'automate', {
      target: 'Vocal',
      param: 'volume',
      points: ramp,
      thin: true,
      action: 'replace',
    });
    expect(r.text).toMatch(/2 points, thinned from 41, over that stretch/);
    const lane = trackOf(api, 'trk_vocal').channel.automation?.find((a) => a.param === 'volume');
    // the lane before and after the stretch is as it was, joined at its edges
    expect(lane?.points).toEqual([
      [0, -20],
      [PPQ * 16, -10],
      [PPQ * 24, 0],
      [PPQ * 24, -5],
      [PPQ * 32, 0],
      [PPQ * 64, -20],
    ]);
  });

  it('says a MIDI effect’s settings can’t be automated', async () => {
    const api = setup();
    await call(api, 'fx', { action: 'add', target: 'Piano', plugin: 'arpeggiator' });
    expect(await refused(api, 'automate', { target: 'Piano', param: 'arpeggiator.rate', points: '1=2' })).toMatch(
      /MIDI effect/,
    );
  });
});

describe('a Sampler, through track_add, track_set and kit_set', () => {
  const withHits = () => fakeJobApi(editSong(), { hits: { aud_take: { seconds: 90, hits: [20.5, 21, 21.5] } } });
  type Sample = Extract<Track['instrument'], { type: 'sample' }>;

  it('is a track’s instrument: one of the song’s recordings, or the stretch an audio region plays', async () => {
    const api = setup();
    await call(api, 'track_add', { name: 'Chops', instrument: 'sample:take 3' });
    const track = api.project.tracks.at(-1) as Track;
    expect(track.name).toBe('Chops');
    expect(track.instrument).toEqual({ type: 'sample', file: 'aud_take' });
    // from a region: bars 5-8 at 92 bpm, 20 s into a 90 s recording
    await call(api, 'track_set', { track: 'Pad', instrument: 'sample:Take' });
    const fromRegion = trackOf(api, 'trk_pad').instrument as Sample;
    const length = tickToSeconds(api.project.tempo, 4 * BAR);
    expect(fromRegion).toMatchObject({ type: 'sample', file: 'aud_take' });
    expect(fromRegion.params?.start).toBeCloseTo((20 / 90) * 100, 2);
    expect(fromRegion.params?.end).toBeCloseTo(((20 + length) / 90) * 100, 2);
    await call(api, 'track_set', { track: 'Pad', instrument: 'sample:aud_take' });
    expect(trackOf(api, 'trk_pad').instrument).toEqual({ type: 'sample', file: 'aud_take' });
    expect(await refused(api, 'track_set', { track: 'Pad', instrument: 'sample:nope' })).toMatch(
      /No recording or audio region "nope" in the song. Recordings: Take 3.wav \(aud_take\)/,
    );
  });

  it('shows and sets its settings through kit_set, by id or option name, within their ranges', async () => {
    const api = setup();
    await call(api, 'track_set', { track: 'Pad', instrument: 'sample:aud_take' });
    const shown = (await call(api, 'kit_set', { track: 'Pad' })).text;
    expect(shown).toContain('Pad: Sampler playing Take 3.wav (aud_take, 90 s)');
    expect(shown).toContain('mode = Classic  (Mode: 0=Classic 1=One-shot 2=Slices)');
    expect(shown).toContain('no slice points');
    await call(api, 'kit_set', {
      track: 'Pad',
      knobs: { mode: 'One-shot', tune: -2, filter: 'Low-pass', cutoff: 1200 },
    });
    expect((trackOf(api, 'trk_pad').instrument as Sample).params).toEqual({
      mode: 1,
      tune: -2,
      filter: 1,
      cutoff: 1200,
    });
    expect(await refused(api, 'kit_set', { track: 'Pad', knobs: { tune: 40 } })).toMatch(/tune goes from -24 to 24/);
    expect(await refused(api, 'kit_set', { track: 'Pad', knobs: { wobble: 1 } })).toMatch(/has no "wobble"/);
    expect(await refused(api, 'kit_set', { track: 'Piano' })).toMatch(/isn't a Sampler/);
  });

  it('cuts its recording into slices: at its hits, evenly, where told, or not at all', async () => {
    const api = withHits();
    await call(api, 'track_set', { track: 'Pad', instrument: 'sample:Take' });
    const hits = await call(api, 'kit_set', { track: 'Pad', slice: { how: 'hits', sensitivity: 70 } });
    const inst = () => trackOf(api, 'trk_pad').instrument as Sample;
    expect(inst().slices).toEqual([20.5, 21, 21.5]);
    expect(inst().params?.mode).toBe(2);
    expect(hits.text).toContain('4 slices, on keys 36 to 39');
    // asked of the host for the stretch it plays, at that sensitivity
    const asked = api.calls.find((c) => c.method === 'hits')?.args ?? [];
    expect(asked[0]).toBe('aud_take');
    expect(asked[1]).toMatchObject({ sensitivity: 70 });
    expect((asked[1] as { from: number }).from).toBeCloseTo(20, 1);
    await call(api, 'kit_set', { track: 'Pad', slice: { how: 'even', count: 4 } });
    expect(inst().slices).toHaveLength(3);
    await call(api, 'kit_set', { track: 'Pad', slice: { how: 'at', at: [22, 21.25] } });
    expect(inst().slices).toEqual([21.25, 22]);
    expect(await refused(api, 'kit_set', { track: 'Pad', slice: { how: 'at', at: [5] } })).toMatch(/outside that/);
    await call(api, 'kit_set', { track: 'Pad', slice: { how: 'clear' } });
    expect(inst().slices).toBeUndefined();
    expect(await refused(api, 'kit_set', { track: 'Pad', slice: { how: 'even' } })).toMatch(
      /"count" is how many pieces/,
    );
    expect(await refused(api, 'kit_set', { track: 'Pad', slice: { how: 'wild' } })).toMatch(/"slice" is/);
  });
});

describe('kit_set on a sampled instrument that is no kit', () => {
  const song = () => ({
    ...editSong(),
    tracks: [
      { ...newTrack('Cello', { type: 'sampler', pack: 'pk', name: 'Cello' }), id: 'trk_cello' },
      { ...newTrack('Glass', { type: 'sampler', pack: 'pk', name: 'Glass' }), id: 'trk_glass' },
    ],
  });
  const api = () => fakeJobApi(song(), { instruments: { 'pk/Cello': {}, 'pk/Glass': { synth: 'Prism' } } });

  it('lists and sets its tune and decay, as a kit’s', async () => {
    const a = api();
    const shown = (await call(a, 'kit_set', { track: 'Cello' })).text;
    expect(shown).toContain('Cello: pk/Cello');
    expect(shown).toMatch(/tune/);
    expect(shown).toMatch(/decay/);
    const set = await call(a, 'kit_set', { track: 'Cello', knobs: { tune: -12, decay: 40 } });
    expect(set.text).toBe("Cello's Cello: tune=-12 decay=40.");
    const inst = trackOf(a, 'trk_cello').instrument;
    expect(inst.type === 'sampler' && inst.params).toEqual({ tune: -12, decay: 40 });
    expect(await refused(a, 'kit_set', { track: 'Cello', knobs: { decay: 2 } })).toMatch(/decay goes from 5 to 100/);
  });

  it('sends one that plays through Prism to synth_set', async () => {
    expect(await refused(api(), 'kit_set', { track: 'Glass' })).toMatch(
      /plays through Prism: synth_set sets its macros and patch/,
    );
  });
});

describe('synth_set', () => {
  it('sets any key of a whole patch on the FM synth and on Prism, beside their knobs', async () => {
    const fm = FM6_SOUNDS[0] as string;
    const api = fakeJobApi({
      ...editSong(),
      tracks: [{ ...newTrack('Keys', { type: 'synth', preset: fm }), id: 'trk_keys' }],
    });
    const shown = (await call(api, 'synth_set', { track: 'Keys' })).text;
    expect(shown).toContain('It is a whole patch too');
    await call(api, 'synth_set', { track: 'Keys', knobs: { 'op2:ratio': 3.5, 'mod:2>1': 4, 'env1:t1': 0.4 } });
    const inst = trackOf(api, 'trk_keys').instrument;
    expect(inst.type === 'synth' && inst.params).toMatchObject({ 'op2:ratio': 3.5, 'mod:2>1': 4, 'env1:t1': 0.4 });
    expect((await call(api, 'synth_set', { track: 'Keys' })).text).toContain('op2:ratio=3.5');
    // out of range, and a key it hasn't
    expect(await refused(api, 'synth_set', { track: 'Keys', knobs: { 'op2:ratio': 200 } })).toMatch(
      /goes from 0 to 64/,
    );
    expect(await refused(api, 'synth_set', { track: 'Keys', knobs: { 'op9:ratio': 1 } })).toMatch(/has no "op9:ratio"/);
    // the format, every key of it
    const guide = (await call(api, 'synth_set', { track: 'Keys', guide: true })).text;
    expect(guide).toContain('op{n}:ratio');
    expect(guide).toContain('mod:{s}>{t}');
    expect(guide).not.toContain('*/');
    const prism = fakeJobApi({
      ...editSong(),
      tracks: [{ ...newTrack('Pad', { type: 'synth', preset: PRISM_SOUNDS[0] as string }), id: 'trk_pad' }],
    });
    expect((await call(prism, 'synth_set', { track: 'Pad', guide: true })).text).toContain('s{n}:kind');
    await call(prism, 'synth_set', { track: 'Pad', knobs: { 's1:kind': 3 } });
    const pad = trackOf(prism, 'trk_pad').instrument;
    expect(pad.type === 'synth' && pad.params).toMatchObject({ 's1:kind': 3 });
    // a synth that is only its knobs says so
    const plain = setup();
    expect(await refused(plain, 'synth_set', { track: 'Pad', guide: true })).toMatch(
      /no knobs here|has only its knobs/,
    );
  });
});

describe('fx', () => {
  it('moves a plugin to a place, or before or after another', async () => {
    const api = setup();
    const r = await call(api, 'fx', { action: 'move', target: 'Vocal', plugin: 'reverb', after: 'delay' });
    expect(lastOps(api)).toEqual([{ op: 'movePlugin', target: 'trk_vocal', plugin: 'fx_verb', index: 3 }]);
    expect(r.text).toContain('Channel EQ → Channel EQ → Tape Delay → Space Reverb');
    await call(api, 'fx', { action: 'move', target: 'Vocal', plugin: 'reverb', before: 'eq#2' });
    expect(trackOf(api, 'trk_vocal').channel.inserts.map((p) => p.id)).toEqual([
      'fx_eq1',
      'fx_verb',
      'fx_eq2',
      'fx_delay',
    ]);
    await call(api, 'fx', { action: 'move', target: 'Vocal', plugin: 'eq#2', index: 1 });
    expect(trackOf(api, 'trk_vocal').channel.inserts.map((p) => p.id)).toEqual([
      'fx_eq2',
      'fx_eq1',
      'fx_verb',
      'fx_delay',
    ]);
    expect((await call(api, 'fx', { action: 'move', target: 'Vocal', plugin: 'delay', index: 9 })).text).toBe(
      'Tape Delay is there already.',
    );
    expect(await refused(api, 'fx', { action: 'move', target: 'Vocal', plugin: 'delay' })).toMatch(/Say where/);
    // show numbers them
    expect((await call(api, 'fx', { action: 'show', target: 'Vocal' })).text).toContain('  1. Channel EQ [eq, fx_eq2]');
  });

  it('applies a preset by name, with any params over it', async () => {
    const api = setup();
    const r = await call(api, 'fx', { action: 'add', target: 'Vocal', plugin: 'deesser', preset: 'female vocal' });
    const added = trackOf(api, 'trk_vocal').channel.inserts.at(-1);
    expect(added?.params).toMatchObject({ freq: 7200, threshold: -34, range: 9 });
    expect(r.text).toContain('preset "Female Vocal"');
    await call(api, 'fx', {
      action: 'set',
      target: 'Vocal',
      plugin: 'deesser',
      preset: 'Heavy',
      params: { range: 12 },
    });
    expect(trackOf(api, 'trk_vocal').channel.inserts.at(-1)?.params).toMatchObject({ threshold: -40, range: 12 });
    expect(await refused(api, 'fx', { action: 'set', target: 'Vocal', plugin: 'deesser', preset: 'Nope' })).toMatch(
      /no preset "Nope": Female Vocal, Male Vocal/,
    );
    expect(await refused(api, 'fx', { action: 'set', target: 'Vocal', plugin: 'eq', preset: 'Any' })).toMatch(
      /no preset "Any": Vocal Presence, Kick Punch/,
    );
    // every preset of every plugin can be applied by its name
    for (const def of PLUGINS.filter((d) => d.kind === 'audio' && d.presets?.length)) {
      const fresh = setup();
      for (const preset of def.presets ?? []) {
        await call(fresh, 'fx', { action: 'add', target: 'Pad', plugin: def.type, preset: preset.name });
        expect(trackOf(fresh, 'trk_pad').channel.inserts.at(-1)?.params, `${def.type} ${preset.name}`).toMatchObject(
          preset.params,
        );
      }
    }
  });

  it('gives a plugin a side chain: another track or bus to listen to, or none', async () => {
    const api = setup();
    const r = await call(api, 'fx', {
      action: 'add',
      target: 'Pad',
      plugin: 'compressor',
      sidechain: 'piano',
      params: { threshold: -30, ratio: 6 },
    });
    const comp = trackOf(api, 'trk_pad').channel.inserts[0];
    expect(comp?.settings).toEqual({ sidechain: 'trk_piano' });
    expect(r.text).toContain('listening to Piano');
    expect((await call(api, 'fx', { action: 'show', target: 'Pad' })).text).toContain('side chain: Piano');
    // to a bus, by its name; and back to its own sound
    const hall = api.project.buses[0];
    await call(api, 'fx', { action: 'set', target: 'Pad', plugin: 'compressor', sidechain: hall?.name });
    expect(trackOf(api, 'trk_pad').channel.inserts[0]?.settings?.sidechain).toBe(hall?.id);
    const none = await call(api, 'fx', { action: 'set', target: 'Pad', plugin: 'compressor', sidechain: 'none' });
    expect(trackOf(api, 'trk_pad').channel.inserts[0]?.settings?.sidechain).toBe('');
    expect(none.text).toContain('no side chain');
    expect((await call(api, 'fx', { action: 'show', target: 'Pad' })).text).not.toContain('side chain');
    // not itself, not a track that isn't there, not a plugin that can't
    expect(await refused(api, 'fx', { action: 'set', target: 'Pad', plugin: 'compressor', sidechain: 'Pad' })).toMatch(
      /can't be its own side chain/,
    );
    expect(await refused(api, 'fx', { action: 'set', target: 'Pad', plugin: 'compressor', sidechain: 'Kick' })).toMatch(
      /No track or bus "Kick" to listen to: Piano, Vocal, Pad/,
    );
    expect(await refused(api, 'fx', { action: 'set', target: 'Vocal', plugin: 'reverb', sidechain: 'Piano' })).toMatch(
      /can't take a side chain. These can: .*compressor.*gate.*autofilter.*vocoder/,
    );
    // every plugin the table says can take one, can
    for (const def of PLUGINS.filter((d) => d.sidechain)) {
      await call(api, 'fx', { action: 'add', target: 'Vocal', plugin: def.type, sidechain: 'Piano' });
      expect(trackOf(api, 'trk_vocal').channel.inserts.at(-1)?.settings?.sidechain, def.type).toBe('trk_piano');
    }
  });

  it('sets the settings that are text, where a plugin has them', async () => {
    // (an impulse response is one an installed pack has)
    const api = setup({
      packs: [{ id: 'my-halls', name: 'My Halls', instruments: [], impulses: [{ name: 'concert', title: 'Concert' }] }],
    });
    await call(api, 'fx', { action: 'add', target: 'Pad', plugin: 'space', settings: { ir: 'my-halls/concert' } });
    expect(trackOf(api, 'trk_pad').channel.inserts[0]?.settings).toEqual({ ir: 'my-halls/concert' });
    await call(api, 'fx', { action: 'add', target: 'Vocal', plugin: 'replacer' });
    await call(api, 'fx', {
      action: 'set',
      target: 'Vocal',
      plugin: 'replacer',
      settings: { kit: 'drums/Studio Kit' },
    });
    expect(trackOf(api, 'trk_vocal').channel.inserts.at(-1)?.settings).toEqual({ kit: 'drums/Studio Kit' });
    expect((await call(api, 'fx', { action: 'show', target: 'Vocal' })).text).toContain('kit: drums/Studio Kit');
    expect(
      await refused(api, 'fx', { action: 'set', target: 'Vocal', plugin: 'replacer', settings: { ir: 'x/y' } }),
    ).toMatch(/Drum Replacer's settings: "kit"/);
    expect(await refused(api, 'fx', { action: 'set', target: 'Vocal', plugin: 'eq', settings: { ir: 'x/y' } })).toMatch(
      /has no settings besides its params/,
    );
    expect(
      await refused(api, 'fx', {
        action: 'set',
        target: 'Vocal',
        plugin: 'replacer',
        settings: { sidechain: 'trk_pad' },
      }),
    ).toMatch(/Set a side chain with "sidechain"/);
  });

  it('lists every stock plugin, with what can take a side chain and what has presets', async () => {
    const api = setup();
    const all = (await call(api, 'plugins', {})).text;
    for (const def of PLUGINS) expect(all, def.type).toContain(`${def.type} (${def.name}, `);
    expect(all).toMatch(/compressor \(Compressor, audio, Dynamics, side chain\)/);
    expect(all).toMatch(/analyzer \(Analyzer, audio, Utility, readings\)/);
    expect(all).toMatch(/chord \(Chord Trigger, MIDI\)/);
    const one = (await call(api, 'plugins', { type: 'multiband' })).text;
    expect(one).toContain('preset "Master Glue"');
    expect(one).toContain('xLow 40..500 Hz');
    expect((await call(api, 'plugins', { type: 'space' })).text).toContain('settings: "ir"');
  });

  it('puts a plugin with a key in the song’s key, unless told otherwise', async () => {
    const api = setup();
    const r = await call(api, 'fx', { action: 'add', target: 'Piano', plugin: 'harmonizer', params: { voice1: 2 } });
    const minor = SCALES.findIndex((s) => s.name === 'Natural minor');
    expect(trackOf(api, 'trk_piano').midiFx[0]?.params).toMatchObject({ key: 2, scale: minor, voice1: 2 });
    expect(r.text).toContain("in the song's key, D minor");
    const told = setup();
    await call(told, 'fx', { action: 'add', target: 'Piano', plugin: 'scale', params: { key: 'A', scale: 'Lydian' } });
    expect(trackOf(told, 'trk_piano').midiFx[0]?.params).toMatchObject({ key: 9, scale: 6 });
    // harmonic minor, as the song's key says
    const harmonic = fakeJobApi({ ...editSong(), key: 'E harmonic minor' });
    await call(harmonic, 'fx', { action: 'add', target: 'Piano', plugin: 'scale' });
    expect(trackOf(harmonic, 'trk_piano').midiFx[0]?.params).toMatchObject({ key: 4, scale: 2 });
    // a MIDI effect where the key changes: it stays in the first, and says so
    const changes = fakeJobApi({
      ...editSong(),
      keys: [
        { tick: 0, fifths: -1, mode: 'minor' },
        { tick: 8 * BAR, fifths: 2, mode: 'major' },
      ],
    });
    const said = await call(changes, 'fx', { action: 'add', target: 'Piano', plugin: 'harmonizer' });
    expect(said.text).toContain('it stays in D minor where the song changes key');
  });

  const tuner = PLUGINS.find((p) => p.kind !== 'midi' && p.params.some((x) => x.id === 'key'));
  // (an audio effect with a key and scale: Pitch Correction, once it's in the plugins)
  it.skipIf(!tuner)('an audio effect with a key follows the song’s key changes with automation', async () => {
    const api = fakeJobApi({
      ...editSong(),
      keys: [
        { tick: 0, fifths: -1, mode: 'minor' },
        { tick: 8 * BAR, fifths: 1, mode: 'major' },
      ],
    });
    await call(api, 'fx', { action: 'add', target: 'Vocal', plugin: tuner?.type });
    const lanes = Object.fromEntries(
      lastOps(api).flatMap((o) => (o.op === 'setAutomation' ? [[o.param.split(':')[2], o.points]] : [])),
    );
    // D minor, then G major
    expect(lanes.key).toEqual([
      [0, 2],
      [8 * BAR, 7],
    ]);
    expect(lanes.scale).toEqual([
      [0, SCALES.findIndex((s) => s.name === 'Natural minor')],
      [8 * BAR, 0],
    ]);
  });
});

describe('song_set: who it’s by and its album', () => {
  it('sets them beside the song, outside undo, with the song’s own settings in the same call', async () => {
    const api = setup();
    const r = await call(api, 'song_set', { title: 'Night Drive', artist: 'Example Artist', album: 'Example Album' });
    expect(r.text).toBe(
      'Set title "Night Drive"; artist "Example Artist"; album "Example Album". The artist and album are kept beside the song, outside undo: undo doesn\'t take them back.',
    );
    expect(api.calls.find((c) => c.method === 'details')?.args).toEqual([
      { artist: 'Example Artist', album: 'Example Album' },
    ]);
    expect(lastOps(api)).toEqual([{ op: 'setProject', patch: { title: 'Night Drive' } }]);
    const cleared = await call(api, 'song_set', { album: 'none' });
    expect(cleared.text).toBe(
      "Set no album. The album is kept beside the song, outside undo: undo doesn't take it back.",
    );
    expect(api.batches).toHaveLength(1);
  });

  it("is refused for a creation's song, with HO[LO]'s reason", async () => {
    const api = setup({ details: { refuse: "This song is moon's; it stays with its creation" } });
    expect(await refused(api, 'song_set', { artist: 'Me' })).toBe("This song is moon's; it stays with its creation");
    // and nothing else in the call changes either
    await refused(api, 'song_set', { title: 'Mine', artist: 'Me' });
    expect(api.batches).toHaveLength(0);
  });
});

describe('ops_apply takes the new operations', () => {
  it('splitRegion and arrange; arrange deletes and moves only with confirm', async () => {
    const api = setup();
    await call(api, 'ops_apply', {
      ops: [{ op: 'splitRegion', track: 'trk_vocal', region: 'rgn_take', at: 5 * BAR, id: 'rgn_half' }],
      label: 'Split the take',
    });
    expect(regionOf(api, 'rgn_half').start).toBe(5 * BAR);
    expect(
      await refused(api, 'ops_apply', {
        ops: [{ op: 'arrange', edit: 'delete', from: 0, to: BAR }],
        label: 'Cut the intro',
      }),
    ).toMatch(/confirm/);
    await call(api, 'ops_apply', {
      ops: [{ op: 'arrange', edit: 'insert', from: 0, to: BAR }],
      label: 'A bar of count-in',
    });
    expect(regionOf(api, 'rgn_riff').start).toBe(BAR);
    expect(
      await refused(api, 'ops_apply', { ops: [{ op: 'arrange', edit: 'insert', from: 100, to: BAR }], label: 'x' }),
    ).toMatch(/bar line/);
  });
});
