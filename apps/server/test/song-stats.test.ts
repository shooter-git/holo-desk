import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Project, parseProject } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type ListedSong, Store } from '../src/db.ts';
import { demoSong } from '../src/demo-song.ts';
import { SongSizes, songStats } from '../src/song-stats.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-song-stats-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Four bars of 4/4 at 120: eight seconds. */
const song = (over: Partial<Project> = {}): Project => {
  const demo = parseProject(demoSong());
  const track = demo.tracks.find((t) => t.regions.length) as Project['tracks'][number];
  const region = { ...(track.regions[0] as (typeof track.regions)[number]), start: 0, length: 960 * 16 };
  return parseProject({
    ...demo,
    id: 'prj_four',
    form: undefined,
    tempo: [{ tick: 0, bpm: 120 }],
    meter: [{ tick: 0, num: 4, den: 4 }],
    tracks: [{ ...track, regions: [region] }],
    ...over,
  });
};

describe("a song's length and tracks", () => {
  it('counts its tempo changes and its repeats, and none of an empty song', () => {
    expect(songStats(song())).toEqual({ seconds: 8, tracks: 1 });
    const slower = song({
      tempo: [
        { tick: 0, bpm: 120 },
        { tick: 960 * 8, bpm: 60 },
      ],
    });
    expect(songStats(slower).seconds).toBeCloseTo(12);
    const repeated = song({
      form: [
        { tick: 0, k: 'start' },
        { tick: 960 * 16, k: 'end' },
      ],
    });
    expect(songStats(repeated).seconds).toBeCloseTo(16);
    expect(songStats(song({ tracks: [] }))).toEqual({ seconds: null, tracks: 0 });
    expect(songStats({} as Project)).toEqual({ seconds: null, tracks: null });
  });

  it('kept as it’s saved; worked out in the background for songs from before, one that can’t be read too', () => {
    const dir = join(work, 'old');
    const first = new Store(dir);
    first.save(song(), null, 'test');
    expect(first.list()[0]).toMatchObject({ seconds: 8, tracks: 1 });
    first.save(song({ tempo: [{ tick: 0, bpm: 60 }] }), null, 'test');
    expect(first.list()[0]).toMatchObject({ seconds: 16, tracks: 1 });
    // an HO[LO] from before: no such table, and a stored song that isn't one
    first.database.exec('DROP TABLE song_stats');
    first.database
      .prepare(
        "INSERT INTO projects (id, title, revision, created, modified, doc) VALUES ('prj_odd', 'Odd', 0, '', '', '{}')",
      )
      .run();
    first.close();
    const store = new Store(dir);
    try {
      expect(store.list().map((r) => r.seconds)).toEqual([null, null]);
      expect([store.indexStats(1), store.indexStats(), store.indexStats()]).toEqual([1, 1, 0]);
      const by = Object.fromEntries(store.list().map((r) => [r.id, [r.seconds, r.tracks]]));
      expect(by).toEqual({ prj_four: [16, 1], prj_odd: [null, null] });
      // saved since by an HO[LO] that keeps none: not said, rather than as it was
      store.database.prepare("UPDATE projects SET modified = '2099' WHERE id = 'prj_four'").run();
      expect(store.list().find((r) => r.id === 'prj_four')?.seconds).toBeNull();
      expect(store.indexStats()).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("the size of a song's own files", () => {
  const old = new Date(Date.now() - 60_000);
  const put = (dir: string, name: string, bytes: number, when = old) => {
    writeFileSync(join(dir, name), Buffer.alloc(bytes));
    utimesSync(join(dir, name), when, when);
  };

  it('is what’s in its folder, read again when that changes, never kept while a file may be arriving', async () => {
    const dir = join(work, 'audio');
    const sizes = new SongSizes(() => dir);
    expect(await sizes.of('prj_a')).toBe(0);
    mkdirSync(dir);
    put(dir, 'aud_a.wav', 1000);
    put(dir, '.aud_b.upload.wav', 500);
    put(dir, '.aud_c.wav.part', 500);
    utimesSync(dir, old, old);
    expect(await sizes.of('prj_a')).toBe(1000);
    // one more in, by a rename, as recordings arrive
    renameSync(join(dir, '.aud_b.upload.wav'), join(dir, 'aud_b.wav'));
    expect(await sizes.of('prj_a')).toBe(1500);
    // written where it stays: it grows without the folder changing
    put(dir, 'aud_d.mp3', 10, new Date());
    utimesSync(dir, old, old);
    expect(await sizes.of('prj_a')).toBe(1510);
    put(dir, 'aud_d.mp3', 2000, new Date());
    utimesSync(dir, old, old);
    expect(await sizes.of('prj_a')).toBe(3500);
    rmSync(dir, { recursive: true });
    expect(await sizes.of('prj_a')).toBe(0);
  });

  it('is in the list the studio asks for, with the length and tracks', async () => {
    const dataDir = join(work, 'data');
    const { app } = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      creationsDir: null,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    });
    try {
      const made = await app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song() } });
      expect(made.statusCode).toBe(201);
      const id = (made.json() as Project).id;
      mkdirSync(join(dataDir, 'audio', id), { recursive: true });
      put(join(dataDir, 'audio', id), 'aud_a.wav', 4321);
      const rows = (await app.inject({ method: 'GET', url: '/api/projects' })).json() as (ListedSong & {
        bytes: number;
      })[];
      expect(rows.find((r) => r.id === id)).toMatchObject({ seconds: 8, tracks: 1, bytes: 4321 });
    } finally {
      await app.close();
    }
  });
});
