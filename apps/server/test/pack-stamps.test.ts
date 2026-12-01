/**
 * Which install of a pack is there (its stamp): the same across restarts and while nothing a device
 * keeps changes; another once a pack of that id is installed again with other files. A pack of your
 * own's files are asked for with it and kept for good; a pinned pack's addresses stay as they are, and
 * are checked each time.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeWav } from '@holo/engine';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Packs } from '../src/packs.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-pack-stamps-'));
  made.push(dir);
  return join(dir, 'data');
};
const config = (dataDir: string) => ({
  port: 0,
  host: '127.0.0.1',
  dataDir,
  creationsDir: null,
  webDir: join(dataDir, 'no-web'),
  install: 'checkout' as const,
  repoDir: resolve(import.meta.dirname, '../../..'),
  networkMidi: null,
});
/** One of the packs HO[LO] pins. */
const PINNED = Object.keys(
  (JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../packs.lock.json'), 'utf8')) as { packs: object })
    .packs,
)[0] as string;

const tone = (hz: number) =>
  Buffer.from(
    encodeWav([Float32Array.from({ length: 4800 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / 48000))], 48000),
  );

/** A pack in the data folder: its map and its one sample (`hz`'s tone); `uid` when given. */
function install(dataDir: string, id: string, o: { hz?: number; uid?: string; pad?: string; source?: object } = {}) {
  const dir = join(dataDir, 'packs', id);
  mkdirSync(join(dir, 'samples', 'Keys'), { recursive: true });
  writeFileSync(join(dir, 'samples', 'Keys', 'k.wav'), tone(o.hz ?? 220));
  writeFileSync(
    join(dir, 'holo-pack.json'),
    JSON.stringify({
      format: 'holo-pack',
      version: 1,
      id,
      ...(o.uid ? { uid: o.uid } : {}),
      name: 'X',
      license: '',
      credit: '',
      source: o.source ?? { kind: 'imported', from: 'x' },
      root: 'samples',
      instruments: [
        {
          name: 'keys',
          title: o.pad ?? 'Keys',
          category: 'Keys',
          release: 0.3,
          attack: 0,
          oneShot: false,
          velocityRange: 1,
          zones: [
            {
              file: 'Keys/k.wav',
              root: 60,
              lo: 0,
              hi: 127,
              lovel: 1,
              hivel: 127,
              gain: 0,
              start: 0,
              end: 0,
              loopStart: 0,
              loopEnd: 0,
              rate: 48000,
              rr: 0,
            },
          ],
        },
      ],
    }),
  );
  return dir;
}
const UID = '0123456789abcdef0123456789abcdef';
const stampOf = (dataDir: string, id: string, pinned = (_: string) => false) =>
  new Packs(join(dataDir, 'packs'), pinned).stampOf(id);

describe('a pack’s stamp', () => {
  it('is the same after a restart: a pack of your own with a uid, one without, one HO[LO] pins', async () => {
    const dataDir = scratch();
    install(dataDir, 'mine-uid', { uid: UID });
    install(dataDir, 'mine-old');
    install(dataDir, PINNED, { source: { kind: 'git', url: 'https://example.com/r', commit: 'a'.repeat(40) } });
    const before = ['mine-uid', 'mine-old', PINNED].map((id) => new Packs(join(dataDir, 'packs')).stampOf(id));
    expect(before[0]?.stamp).toBe(UID.slice(0, 16));
    expect(before[1]?.stamp).toMatch(/^[0-9a-f]{16}$/);
    // the server started twice: what its library says of each is the same
    const listed: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      const { app } = await buildApp(config(dataDir));
      try {
        listed.push((await app.inject({ method: 'GET', url: '/api/packs' })).json());
      } finally {
        await app.close();
      }
    }
    const pick = (l: unknown) =>
      (l as { id: string; stamp: string; v?: string }[]).map(({ id, stamp, v }) => ({ id, stamp, v }));
    expect(pick(listed[0])).toEqual(pick(listed[1]));
    expect(pick(listed[0])).toEqual(
      expect.arrayContaining([
        { id: 'mine-uid', stamp: before[0]?.stamp, v: before[0]?.stamp },
        { id: 'mine-old', stamp: before[1]?.stamp, v: before[1]?.stamp },
        // (a pinned pack's addresses carry none)
        { id: PINNED, stamp: expect.stringMatching(/^[0-9a-f]{16}$/), v: undefined },
      ]),
    );
  });

  it('is another once the pack is removed and another installed under its id', async () => {
    const dataDir = scratch();
    for (const [first, second] of [
      [{ hz: 220 }, { hz: 330 }],
      [
        { uid: UID, hz: 220 },
        { uid: 'f'.repeat(32), hz: 330 },
      ],
      // the same map, other sound: what a device kept of the first must not be played as the second
      [{ hz: 220 }, { hz: 220.5 }],
    ]) {
      install(dataDir, 'mine-x', first);
      const a = stampOf(dataDir, 'mine-x');
      rmSync(join(dataDir, 'packs', 'mine-x'), { recursive: true });
      // (a removal and an install are two requests: not within one tick of the file system's clock)
      await new Promise((ok) => setTimeout(ok, 50));
      install(dataDir, 'mine-x', second);
      const b = stampOf(dataDir, 'mine-x');
      expect(a?.stamp).not.toBe(b?.stamp);
      rmSync(join(dataDir, 'packs', 'mine-x'), { recursive: true });
    }
  });

  it('stays the same while its files do: a new map for them, an instrument and file added to a pack with a uid', () => {
    const dataDir = scratch();
    // a pinned pack's map brought up to date (a pad renamed), its files as they were
    install(dataDir, PINNED);
    const pinned = stampOf(dataDir, PINNED, () => true);
    const map = JSON.parse(readFileSync(join(dataDir, 'packs', PINNED, 'holo-pack.json'), 'utf8'));
    map.instruments[0].title = 'Keys (renamed)';
    writeFileSync(join(dataDir, 'packs', PINNED, 'holo-pack.json'), JSON.stringify(map));
    expect(stampOf(dataDir, PINNED, () => true)).toEqual(pinned);
    expect(pinned?.v).toBeUndefined();
    // a pack of your own with a uid that a song file adds to
    const dir = install(dataDir, 'mine-uid', { uid: UID });
    const own = stampOf(dataDir, 'mine-uid');
    const added = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    added.instruments.push({
      ...added.instruments[0],
      name: 'more',
      zones: [{ ...added.instruments[0].zones[0], file: 'More/m.wav' }],
    });
    mkdirSync(join(dir, 'samples', 'More'), { recursive: true });
    writeFileSync(join(dir, 'samples', 'More', 'm.wav'), tone(500));
    writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify(added));
    expect(stampOf(dataDir, 'mine-uid')).toEqual(own);
  });
});

describe('a pack’s files, as the server gives them', () => {
  it('say their install: kept for good when asked for with it, else checked each time; an instrument says it too', async () => {
    const dataDir = scratch();
    install(dataDir, 'mine-x', { hz: 220 });
    install(dataDir, PINNED);
    let server = await buildApp(config(dataDir));
    try {
      const listed = (await server.app.inject({ method: 'GET', url: '/api/packs' })).json() as {
        id: string;
        stamp: string;
        v?: string;
      }[];
      const mine = listed.find((p) => p.id === 'mine-x') as { stamp: string; v?: string };
      const pinned = listed.find((p) => p.id === PINNED) as { stamp: string; v?: string };
      expect(mine.v).toBe(mine.stamp);
      expect(pinned.v).toBeUndefined();
      const get = (url: string) => server.app.inject({ method: 'GET', url });
      const kept = await get(`/packs/mine-x/files/Keys/k.wav?v=${mine.v}`);
      expect([kept.statusCode, kept.headers['cache-control'], kept.headers['holo-pack-stamp']]).toEqual([
        200,
        'public, max-age=31536000, immutable',
        mine.stamp,
      ]);
      for (const url of [
        '/packs/mine-x/files/Keys/k.wav',
        '/packs/mine-x/files/Keys/k.wav?v=0000000000000000',
        `/packs/${PINNED}/files/Keys/k.wav`,
      ])
        expect((await get(url)).headers['cache-control'], url).toBe('no-cache');
      const inst = await get('/api/packs/mine-x/instruments/keys');
      expect(inst.json()).toMatchObject({ pack: 'mine-x', stamp: mine.stamp, v: mine.v });
      const pinnedInst = (await get(`/api/packs/${PINNED}/instruments/keys`)).json() as { stamp?: string; v?: string };
      expect([pinnedInst.stamp, pinnedInst.v]).toEqual([pinned.stamp, undefined]);
      // removed in the Library, another installed under the id: another stamp, the instrument's tag another
      expect((await server.app.inject({ method: 'DELETE', url: '/api/packs/mine-x' })).json()).toMatchObject({
        ok: true,
      });
      await server.app.close();
      install(dataDir, 'mine-x', { hz: 330 });
      server = await buildApp(config(dataDir));
      const again = (
        (await server.app.inject({ method: 'GET', url: '/api/packs' })).json() as { id: string; stamp: string }[]
      ).find((p) => p.id === 'mine-x');
      expect(again?.stamp).not.toBe(mine.stamp);
      const inst2 = await server.app.inject({ method: 'GET', url: '/api/packs/mine-x/instruments/keys' });
      expect(inst2.headers.etag).not.toBe(inst.headers.etag);
    } finally {
      await server.app.close();
    }
  });
});
