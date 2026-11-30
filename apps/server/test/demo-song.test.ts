/**
 * "Night Window", the demo song: an installed copy has it from its first start (when it has no songs),
 * once; a checkout or Docker doesn't.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { songPacks } from '@holo/music';
import { parseProject } from '@holo/session';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { addDemoSong, DEMO_ID, demoSong } from '../src/demo-song.ts';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-demo-'));
  made.push(d);
  return d;
};

describe('the demo song', () => {
  it('is a whole song, on the built-in synths and four packs', () => {
    const song = parseProject(demoSong());
    expect(song.title).toBe('Night Window');
    expect(song.id).toBe(DEMO_ID);
    expect(song.tracks).toHaveLength(8);
    expect(songPacks(song)).toEqual(['iowa', 'meatbass', 'vcsl', 'vsco2']);
  });

  it('is added to a copy with no songs, once: not again once deleted, and not to one with songs', () => {
    const store = new Store(join(scratch(), 'data'));
    addDemoSong(store);
    expect(store.list().map((r) => r.title)).toEqual(['Night Window']);
    store.remove(DEMO_ID);
    addDemoSong(store);
    expect(store.list()).toEqual([]);
    store.close();

    const kept = new Store(join(scratch(), 'data'));
    kept.save({ ...parseProject(demoSong()), id: 'prj_mine', title: 'Mine', revision: 0 }, null, 'studio');
    addDemoSong(kept);
    expect(kept.list().map((r) => r.title)).toEqual(['Mine']);
    kept.close();
  });

  it('comes with an installed copy, not a checkout', async () => {
    const start = async (install: 'installer' | 'checkout') => {
      const work = scratch();
      const { app, services } = await buildApp({
        port: 47899,
        host: '127.0.0.1',
        dataDir: join(work, 'data'),
        creationsDir: null,
        webDir: join(work, 'no-web'),
        install,
        repoDir: resolve(import.meta.dirname, '../../..'),
        networkMidi: null,
      });
      const titles = services.store.list().map((r) => r.title);
      await app.close();
      return titles;
    };
    expect(await start('installer')).toEqual(['Night Window']);
    expect(await start('checkout')).toEqual([]);
  });
});
