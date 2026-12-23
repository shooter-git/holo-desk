import { newProject, newTrack, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { type FakeJobApiOptions, fakeJobApi, type LevelRow } from '../src/api.ts';
import { newMemory, type ToolContext } from '../src/tools/common.ts';
import { toolNamed } from '../src/tools/index.ts';
import { albumOf, onSong } from '../src/tools/other-songs.ts';

const song = (id: string, title: string): Project => ({ ...newProject(title), id });
const here = song('prj_here', 'Night Drive');
const dawn = song('prj_dawn', 'Dawn');
dawn.tracks.push(newTrack('Dawn Piano', { type: 'poly', preset: null } as never));
const rain = song('prj_rain', 'Rain');
const ALBUM = { artist: 'Example Artist', album: 'Example Album' };

const world = (more: FakeJobApiOptions = {}) => {
  const api = fakeJobApi(structuredClone(here), {
    filed: ALBUM,
    others: [{ project: dawn, about: ALBUM }, { project: rain }],
    ...more,
  });
  const ctx: ToolContext = { api, middleC: 'C4', memory: newMemory() };
  const run = async (name: string, args: Record<string, unknown>) =>
    (await (toolNamed(name) as NonNullable<ReturnType<typeof toolNamed>>).run(ctx, args)).text;
  return { api, ctx, run };
};

const levels = (played: number, more: Partial<LevelRow> = {}): Partial<LevelRow> => ({
  finish: { lufs: -16, ceiling: -1 },
  levels: {
    measured: '2026-12-22T00:00:00Z',
    seconds: 200,
    played: { lufs: played, loudest: played + 4, range: 6, peak: -2 },
    bounced: { lufs: -16, loudest: -12, range: 6, peak: -1 },
    silent: [],
  },
  ...more,
});

describe('the user’s other songs', () => {
  it('are listed, and read by title without touching this one', async () => {
    const w = world();
    const said = await w.run('song_status', { songs: true });
    expect(said).toContain('- "Night Drive" [prj_here]: Example Artist, on "Example Album" (this song)');
    expect(said).toContain('- "Rain" [prj_rain]');
    expect(await w.run('song_show', { song: 'dawn' })).toContain('Dawn Piano');
    // its master too: how loud a song is depends on it
    expect(await w.run('song_show', { song: 'dawn' })).toMatch(/Stereo Out \(the master\): 0(\.0)? dB/);
    expect(await w.run('song_show', {})).not.toContain('Dawn Piano');
    await expect(w.run('song_show', { song: 'Dusk' })).rejects.toThrow(/No song "Dusk"/);
    expect(w.api.batches).toEqual([]);
  });

  it('can’t be changed through a reading tool’s song', async () => {
    const w = world();
    const there = await onSong(w.ctx, { song: 'Dawn' });
    await expect(there.api.ops([], 'x', 'y')).rejects.toThrow(/only read from here/);
    // this song, named: the song itself
    expect(await onSong(w.ctx, { song: 'Night Drive' })).toBe(w.ctx);
  });

  it('are changed by a request of their own', async () => {
    const w = world();
    expect(await w.run('song_set', { in_song: 'Rain', request: 'turn the bass down' })).toMatch(
      /Started in "Rain".*isn't done yet.*Nothing changed in this song/,
    );
    expect(w.api.calls.at(-1)).toEqual({ method: 'requestIn', args: ['prj_rain', 'turn the bass down'] });
    await expect(w.run('song_set', { in_song: 'Night Drive', request: 'x' })).rejects.toThrow(/is this song/);
    await expect(w.run('song_set', { in_song: 'Rain', request: 'x', tempo: 90 })).rejects.toThrow(/say tempo in/);
  });
});

describe('an album’s levels', () => {
  it('are of the songs filed with this one, or an album, an artist or an experience by name', async () => {
    const songs = [
      { id: 'a', title: 'A', modified: '', ...ALBUM, here: true },
      { id: 'b', title: 'B', modified: '', ...ALBUM },
      { id: 'c', title: 'C', modified: '', artist: 'Example Artist' },
      { id: 'd', title: 'D', modified: '', creation: 'forest-walk', creationId: 'exp_1' },
      { id: 'e', title: 'E', modified: '' },
    ];
    const ids = (name?: string) => albumOf(songs, name).songs.map((s) => s.id);
    expect(ids()).toEqual(['a', 'b']);
    expect(ids('example artist')).toEqual(['a', 'b', 'c']);
    expect(ids('Forest Walk')).toEqual(['d']);
    expect(ids('all')).toHaveLength(5);
    expect(() => ids('Nope')).toThrow(/No album, artist or experience "Nope": there are "Example Album"/);
  });

  it('say who stands apart, and what is still to come', async () => {
    const third = song('prj_dusk', 'Dusk');
    const w = world({
      others: [
        { project: dawn, about: ALBUM },
        { project: third, about: ALBUM },
      ],
      levels: {
        prj_here: levels(-22),
        prj_dawn: levels(-18, { finish: { lufs: -14, ceiling: -1 } }),
        prj_dusk: levels(-17.6),
      },
    });
    const said = await w.run('measure', { what: 'levels' });
    expect(said).toContain('- Night Drive (this song): plays at -22.0 LUFS, its loudest 3 s -18.0');
    expect(said).toContain('As they play in the studio, the middle of them is -18.0 LUFS: Night Drive 4.0 LU quieter.');
    expect(said).toContain('-14 LUFS (Dawn); -16 LUFS (Night Drive, Dusk)');
    expect(said).not.toContain('still to measure');
    const none = await world().run('measure', { what: 'levels', album: 'Example Album' });
    expect(none).toContain('- Dawn: waiting to be measured');
    expect(none).toContain('2 songs still to measure');
  });
});
