import { describe, expect, it } from 'vitest';
import type { Creation, CreationEngine, ProjectRow } from '../src/app/api.ts';
import {
  engineBadge,
  groupCount,
  groupSongs,
  isFolded,
  searchSongs,
  shortTitle,
  shortWhen,
  songDetailNames,
  songPlace,
} from '../src/app/songs.ts';
import { newSongPlaces, songStats } from '../src/ui/Songs.tsx';

const row = (
  id: string,
  title: string,
  modified: string,
  creation: string | null = null,
  details: { artist?: string; album?: string } = {},
): ProjectRow => ({
  id,
  title,
  revision: 1,
  created: modified,
  modified,
  creation,
  piece: creation ? title.toLowerCase() : null,
  artist: details.artist ?? null,
  album: details.album ?? null,
});

const engine = (relation: CreationEngine['relation']): CreationEngine => ({
  label: '0.1.0+1111111',
  commit: '1'.repeat(40),
  date: '2026-10-01T00:00:00.000Z',
  node: '22.23.2',
  relation,
  studio: '0.1.0+2222222',
  studioDate: '2026-10-17T00:00:00.000Z',
});

const creation = (name: string, title: string, pieces: Creation['pieces'], e: CreationEngine | null): Creation => ({
  name,
  title,
  exportHelp: null,
  renderHelp: null,
  canRender: true,
  engine: e,
  pieces,
});

describe("a song's length, tracks and size", () => {
  it('says what is known, in order, and leaves out what isn’t or there’s none of', () => {
    expect(songStats({ seconds: 346.6, tracks: 31, bytes: 864_200_000 })).toBe('5:47 · 31 tracks · 864 MB');
    expect(songStats({ seconds: 3725, tracks: 1, bytes: 0 })).toBe('62:05 · 1 track');
    expect(songStats({ seconds: null, tracks: 2, bytes: 0 })).toBe('2 tracks');
    expect(songStats({ seconds: 252, tracks: 9, bytes: 1_300_000_000 }, ['length', 'size'])).toBe('4:12 · 1.3 GB');
    // an empty song, or a host that hasn't said
    expect(songStats({ seconds: null, tracks: 0, bytes: 0 })).toBe('');
    expect(songStats({})).toBe('');
  });
});

describe('the Songs dialog', () => {
  it('groups songs by the experience they belong to, your own on their own', () => {
    const rows = [
      row('p1', 'Sketch', '2026-10-17T10:00:00Z'),
      row('p2', 'Theme', '2026-10-17T09:00:00Z', 'moon'),
      row('p3', 'Boss', '2026-10-17T11:00:00Z', 'tide'),
      row('p4', 'Lost', '2026-10-16T11:00:00Z', 'gone'),
    ];
    const creations = [
      creation(
        'moon',
        'Paper Moon',
        [
          { piece: 'theme', title: 'Theme', modified: '', tracks: 1, edited: 0, project: 'p2' },
          { piece: 'ending', title: 'Ending', modified: '', tracks: 1, edited: 0, project: null },
        ],
        engine('older'),
      ),
      creation('tide', 'Tide Pool', [], engine('same')),
      creation('empty', 'Empty One', [], null),
    ];
    const groups = groupSongs(rows, creations);
    expect(groups.map((g) => g.title)).toEqual(['Your songs', 'Tide Pool', 'Paper Moon', 'gone', 'Empty One']);
    expect(groups[0]?.songs.map((s) => s.title)).toEqual(['Sketch']);
    const moon = groups.find((g) => g.key === 'moon');
    expect(moon?.songs.map((s) => s.id)).toEqual(['p2']);
    // a piece already open in the studio is the song; the other waits in its folder
    expect(moon?.pieces.map((p) => p.piece)).toEqual(['ending']);
    expect(groups.find((g) => g.key === 'gone')?.creation).toBeNull();
  });

  it('groups your songs by artist, their albums inside, artists A to Z, after those with neither', () => {
    const rows = [
      row('a1', 'Lantern Theme', '2026-11-09T10:00:00Z', null, { artist: 'Mara Vale', album: 'Hallowed Lanterns' }),
      row('a2', 'Ember', '2026-11-08T10:00:00Z', null, { artist: 'Mara Vale', album: 'Hallowed Lanterns' }),
      row('a3', 'Demo 4', '2026-11-09T12:00:00Z', null, { artist: 'Mara Vale' }),
      row('a7', 'Night Swim', '2026-11-10T10:00:00Z', null, { artist: 'Mara Vale', album: 'Low Tide' }),
      row('a4', 'Opener', '2026-11-01T10:00:00Z', null, { artist: 'Cold Harbor', album: 'Tidewater' }),
      row('a5', 'Loose Idea', '2026-11-02T10:00:00Z', null, { album: 'Sketches' }),
      row('a6', 'Untitled', '2026-11-03T10:00:00Z'),
    ];
    const groups = groupSongs(rows, []);
    // one group for each artist, however many albums; an album by no one said after the artists
    expect(groups.map((g) => [g.kind, g.title, g.key])).toEqual([
      ['own', 'Your songs', ''],
      ['artist', 'Cold Harbor', 'artist:Cold Harbor'],
      ['artist', 'Mara Vale', 'artist:Mara Vale'],
      ['album', 'Sketches', 'album:Sketches'],
    ]);
    const mara = groups.find((g) => g.title === 'Mara Vale');
    // the artist's songs on no album first, then the albums, the latest worked on first
    expect(mara?.songs.map((s) => s.id)).toEqual(['a3']);
    expect(mara?.albums.map((a) => [a.album, a.songs.map((s) => s.id)])).toEqual([
      ['Low Tide', ['a7']],
      ['Hallowed Lanterns', ['a1', 'a2']],
    ]);
    expect(mara && groupCount(mara)).toBe(4);
    expect(groups.find((g) => g.title === 'Cold Harbor')?.songs).toEqual([]);

    // where each is filed, in words
    const at = (id: string) => {
      const r = rows.find((x) => x.id === id);
      const g = groups.find((x) => [...x.songs, ...x.albums.flatMap((a) => a.songs)].some((s) => s.id === id));
      return r && g ? songPlace(r, g) : '';
    };
    expect([at('a1'), at('a3'), at('a5'), at('a6')]).toEqual([
      'Mara Vale · Hallowed Lanterns',
      'Mara Vale',
      'Sketches',
      'Your songs',
    ]);

    // when every song has an artist or album, there's no empty "Your songs"
    expect(groupSongs(rows.slice(0, 6), [])[0]?.title).toBe('Cold Harbor');
    // but with no songs at all, it's there to say so
    expect(groupSongs([], []).map((g) => g.title)).toEqual(['Your songs']);

    expect(songDetailNames(rows)).toEqual({
      artists: ['Cold Harbor', 'Mara Vale'],
      albums: ['Hallowed Lanterns', 'Low Tide', 'Sketches', 'Tidewater'],
    });
  });

  it('offers a new song your songs, each artist, each of their albums, and an experience that builds its own', () => {
    const rows = [
      row('a1', 'Lantern Theme', '2026-11-09T10:00:00Z', null, { artist: 'Mara Vale', album: 'Hallowed Lanterns' }),
      row('a5', 'Loose Idea', '2026-11-02T10:00:00Z', null, { album: 'Sketches' }),
      row('p2', 'Theme', '2026-10-17T09:00:00Z', 'moon'),
      row('p3', 'Boss', '2026-10-17T11:00:00Z', 'tide'),
    ];
    const creations = [creation('moon', 'Paper Moon', [], engine('older')), creation('tide', 'Tide Pool', [], null)];
    const places = newSongPlaces(groupSongs(rows, creations));
    expect(places.map((p) => [p.name, p.sub ?? '', p.artist, p.album, p.creation?.name ?? null])).toEqual([
      ['Your songs', '', null, null, null],
      ['Mara Vale', '', 'Mara Vale', null, null],
      ['Mara Vale', 'Hallowed Lanterns', 'Mara Vale', 'Hallowed Lanterns', null],
      ['Sketches', '', null, 'Sketches', null],
      // (Tide Pool pins no engine of its own: its songs aren't made from here)
      ['Paper Moon', '', null, null, 'moon'],
    ]);
  });

  it('folds a group as this device left it, an experience folded until opened', () => {
    const groups = groupSongs(
      [
        row('a1', 'Lantern Theme', '2026-11-09T10:00:00Z', null, { artist: 'Mara Vale' }),
        row('p2', 'Theme', '2026-10-17T09:00:00Z', 'moon'),
      ],
      [],
    );
    const [mara, moon] = groups;
    expect(mara && isFolded(mara, {})).toBe(false);
    expect(moon && isFolded(moon, {})).toBe(true);
    expect(mara && isFolded(mara, { 'artist:Mara Vale': true })).toBe(true);
    expect(moon && isFolded(moon, { moon: false })).toBe(false);
  });

  it('searches by title, artist, album and experience, in one list, best first', () => {
    const rows = [
      row('a1', 'Lantern Theme', '2026-11-09T10:00:00Z', null, { artist: 'Mara Vale', album: 'Hallowed Lanterns' }),
      row('a2', 'Ember', '2026-11-08T10:00:00Z', null, { artist: 'Mara Vale', album: 'Hallowed Lanterns' }),
      row('a3', 'Opener', '2026-11-01T10:00:00Z', null, { artist: 'Cold Harbor', album: 'Tidewater' }),
      row('a4', 'Ember Reprise', '2026-11-02T10:00:00Z'),
      row('p2', 'Theme', '2026-10-17T09:00:00Z', 'moon'),
    ];
    const groups = groupSongs(rows, [
      creation(
        'moon',
        'Paper Moon',
        [{ piece: 'ending', title: 'Ending', modified: '', tracks: 1, edited: 0, project: null }],
        null,
      ),
    ]);
    const found = (q: string) => searchSongs(groups, q)?.map((h) => h.song?.id ?? h.piece?.piece);

    expect(searchSongs(groups, '  ')).toBeNull();
    // (as alike as each other: the shorter name first, as in the studio's other searches)
    expect(found('mara')).toEqual(['a2', 'a1']);
    // the name that is the word, before the longer one
    expect(found('ember')).toEqual(['a2', 'a4']);
    expect(found('tidewater')).toEqual(['a3']);
    // a song and a piece in the experience's folder alike
    expect(found('paper moon')).toEqual(['p2', 'ending']);
    // a slip of the keys, when nothing matches as typed
    expect(found('hallowd')).toEqual(['a2', 'a1']);
    expect(found('zzzz')).toEqual([]);
  });

  it('says when a song was saved, short: the time today, the day this week, the date before', () => {
    const now = new Date(2026, 11, 4, 20, 13);
    const at = (...when: [number, number, number, number, number]) => new Date(...when).toISOString();
    expect(shortWhen(at(2026, 11, 4, 20, 9), now, 'en-US')).toBe('8:09 PM');
    expect(shortWhen(at(2026, 11, 4, 0, 5), now, 'en-US')).toBe('12:05 AM');
    expect(shortWhen(at(2026, 11, 3, 23, 50), now, 'en-US')).toBe('Thu');
    expect(shortWhen(at(2026, 10, 28, 20, 59), now, 'en-US')).toBe('Sat');
    expect(shortWhen(at(2026, 10, 27, 14, 55), now, 'en-US')).toBe('Nov 27');
    expect(shortWhen(at(2025, 10, 27, 14, 55), now, 'en-US')).toBe('Nov 27, 2025');
    // a stamp from a clock ahead of this one, on a later day: its date
    expect(shortWhen(at(2026, 11, 6, 9, 0), now, 'en-US')).toBe('Dec 6');
    expect(shortWhen('not a date', now, 'en-US')).toBe('');
  });

  it("badges an experience whose engine isn't the studio's, and points to holo update-engine", () => {
    expect(engineBadge('Tide Pool', engine('same'))).toBeNull();
    expect(engineBadge('Plain', null)).toBeNull();
    const older = engineBadge('Paper Moon', engine('older'));
    expect(older?.text).toBe('Builds with engine 0.1.0+1111111 · holo update-engine');
    expect(older?.detail).toMatch(/the studio plays a newer one, 0\.1\.0\+2222222/);
    expect(engineBadge('X', engine('newer'))?.detail).toMatch(/Rebuild the studio \(pnpm up\)/);
    expect(engineBadge('X', engine('different'))?.text).toBe('Builds with engine 0.1.0+1111111');
  });

  it('names an experience in a button or a menu item only when its title fits whole', () => {
    expect(shortTitle('Lantern Run')).toBe('Lantern Run');
    expect(shortTitle('Harbour Lights, the Second Winter')).toBeNull();
    expect(shortTitle('')).toBeNull();
    expect(shortTitle(undefined)).toBeNull();
  });
});
