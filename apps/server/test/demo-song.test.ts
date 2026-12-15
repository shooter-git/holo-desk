/**
 * "Night Window", the demo song: an installed copy has it from its first start (when it has no songs),
 * once; a checkout or Docker doesn't.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeWav, renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { decodeFlac, songPacks } from '@holo/music';
import { encodeFlac } from '@holo/music/flac-encode';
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

  it('as a FLAC, decodes to exactly its 24-bit WAV, in well under the room', async () => {
    // (its packs played by built-in synths: no pack is installed for the tests)
    const song = parseProject(demoSong());
    const synths: Record<string, string> = {
      Piano: 'Soft Keys',
      Cellos: 'Strings Ensemble',
      'Upright Bass': 'Analog Bass',
      Vibes: 'Glass Bells',
      Harp: 'Pluck',
      Clarinet: 'Bright Lead',
    };
    for (const t of song.tracks)
      if (t.instrument.type === 'sampler') t.instrument = { type: 'synth', preset: synths[t.name] ?? 'Soft Keys' };
    const out = await renderSession(song, dataFolderSource(join(scratch(), 'data'), song.id), {
      sampleRate: 48000,
      tail: 3,
    });
    expect(out.errors).toEqual([]);
    const wav = encodeWav(out.channels, 48000, 'pcm24');
    const flac = encodeFlac(out.channels, 48000, { tags: { title: song.title } });
    const decoded = decodeFlac(flac);
    const data = Buffer.from(wav.subarray(44));
    const again = Buffer.alloc(data.length);
    for (let i = 0, p = 0; i < (decoded.channels[0]?.length ?? 0); i++)
      for (const ch of decoded.channels) {
        again.writeIntLE(ch[i] as number, p, 3);
        p += 3;
      }
    expect(again.equals(data)).toBe(true);
    const ratio = flac.length / wav.length;
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(0.75);
  }, 120_000);
});
