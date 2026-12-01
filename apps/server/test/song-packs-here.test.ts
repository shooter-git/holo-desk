/**
 * What a song file's packs do to the library they come into: never change what's there or what its songs
 * play, never take an id that isn't one of your own's or that something here names, one import at a time;
 * what a map may hold, checked as the engine and the studio read it; and a file HO[LO] writes is one it
 * reads, within the same limits.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { encodeWav, renderSession, songKits } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { PackMaps } from '@holo/music';
import { newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { clearClaims, ensureOwnUid, importFolder, uidAgain } from '../src/pack-import.ts';
import { refreshMaps, useShippedMaps } from '../src/pack-install.ts';
import { namedInText, namesInText, packIdsNamed, packsInText, withPackIds } from '../src/pack-refs.ts';
import { Packs } from '../src/packs.ts';
import { readSongFile, SONG_FILE_LIMITS, type SongFileLimits, songFileRoutes } from '../src/song-file.ts';
import { moveInto, packsTurn } from '../src/song-file-shared.ts';
import { ownPackId, placeCarriedPacks, unpackCarriedPacks } from '../src/song-packs.ts';
import { openZip, zipEntries } from '../src/zip-read.ts';

/** Packs in one data folder that share a uid (which pack each is: never two), as `folder: a and b`. */
function sharedUids(dirs: readonly string[]): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    const packsDir = join(dir, 'data', 'packs');
    if (!existsSync(packsDir)) continue;
    const seen = new Map<string, string>();
    for (const id of readdirSync(packsDir)) {
      let uid: unknown;
      try {
        uid = (JSON.parse(readFileSync(join(packsDir, id, 'holo-pack.json'), 'utf8')) as { uid?: unknown }).uid;
      } catch {
        continue;
      }
      if (typeof uid !== 'string') continue;
      if (seen.has(uid)) out.push(`${packsDir}: ${seen.get(uid)} and ${id}`);
      seen.set(uid, id);
    }
  }
  return out;
}
const made: string[] = [];
afterAll(() => {
  // whatever an import did, here and in every test: no two packs of a data folder share a uid
  const shared = sharedUids(made);
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
  useShippedMaps(undefined);
  expect(shared).toEqual([]);
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-song-packs-here-'));
  made.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  return data;
};
const CATALOG_ID = Object.keys(
  (
    JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../packs.lock.json'), 'utf8')) as {
      packs: Record<string, string>;
    }
  ).packs,
)[0] as string;

const tone = (hz: number, seconds = 0.2) =>
  Buffer.from(
    encodeWav(
      [
        Float32Array.from(
          { length: Math.round(48000 * seconds) },
          (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / 48000),
        ),
      ],
      48000,
    ),
  );
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const put = (path: string, data: Buffer | string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, data);
};
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const ids = (packsDir: string) =>
  existsSync(packsDir)
    ? readdirSync(packsDir)
        .filter((n) => !n.startsWith('.'))
        .sort()
    : [];

/** A ZIP made by hand, its entries stored. */
function zipOf(entries: { name: string; data: Uint8Array }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, name, Buffer.from(e.data));
    centrals.push(central, name);
    at += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}

const zone = (o: Record<string, unknown> = {}) => ({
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
  ...o,
});
const instrument = (o: Record<string, unknown> = {}) => ({
  name: 'keys',
  title: 'Keys',
  category: 'Keys',
  release: 0.3,
  attack: 0,
  oneShot: false,
  velocityRange: 1,
  zones: [zone()],
  ...o,
});
const map = (id: string, o: Record<string, unknown> = {}) => ({
  format: 'holo-pack',
  version: 1,
  id,
  name: 'X',
  license: '',
  credit: '',
  source: { kind: 'imported', from: 'x' },
  root: 'samples',
  instruments: [instrument()],
  ...o,
});
/** A song with a track for each pack and instrument given, each playing middle C. */
const songPlaying = (...plays: [string, string][]) => {
  const p = newProject('Here');
  p.tracks = plays.map(([pack, name], i) => {
    const t = newTrack(`T${i}`, { type: 'sampler', pack, name });
    t.regions = [{ ...newRegion(0, PPQ * 2), notes: [{ t: 0, d: PPQ, p: 60, v: 100 }] }];
    return t;
  });
  return p;
};
/** A song file carrying packs, as made by hand. */
const fileOf = (o: {
  song: Project;
  packs: { id: string; map: unknown; files: Record<string, Buffer>; missing?: string[] }[];
}) =>
  zipOf([
    {
      name: 'song.json',
      data: json({
        format: 'holo-song',
        version: 1,
        app: 'HO[LO] Desk test',
        exported: '2026-12-01T00:00:00.000Z',
        packs: o.packs.map((p) => ({
          id: p.id,
          name: 'X',
          instruments: [],
          ...(p.missing ? { missing: p.missing } : {}),
        })),
        song: o.song,
      }),
    },
    ...o.packs.flatMap((p) => [
      { name: `packs/${p.id}/holo-pack.json`, data: json(p.map) },
      ...Object.entries(p.files).map(([rel, data]) => ({ name: `packs/${p.id}/files/${rel}`, data })),
    ]),
  ]);
/** One carried pack: `mine-x` with `keys`, by default. */
const one = (o: { id?: string; map?: unknown; files?: Record<string, Buffer>; song?: Project } = {}) => {
  const id = o.id ?? 'mine-x';
  return fileOf({
    song: o.song ?? songPlaying([id, 'keys']),
    packs: [{ id, map: o.map ?? map(id), files: o.files ?? { 'Keys/k.wav': tone(261.63) } }],
  });
};

/** A host with only the song file routes and a library over a data folder. */
function host(dataDir: string, o: { limits?: SongFileLimits } = {}) {
  const store = new Store(dataDir);
  const app = Fastify();
  app.addContentTypeParser('application/zip', (_r, payload, done) => done(null, payload));
  const packs = new Packs(join(dataDir, 'packs'));
  songFileRoutes(app, {
    store,
    dataDir,
    audioDir: (id) => join(dataDir, 'audio', id),
    version: 'test',
    packs,
    catalog: (id) => id === CATALOG_ID,
    ...(o.limits ? { limits: o.limits } : {}),
  });
  return {
    app,
    store,
    packs,
    async import(body: Buffer) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: body,
      });
      return {
        status: res.statusCode,
        body: res.json() as Project & { error?: string },
        packs: res.headers['holo-own-packs'],
      };
    },
    async close() {
      await app.close();
      store.close();
    },
  };
}
/** What a song plays, track by track. */
const plays = (p: Project) => p.tracks.map((t) => (t.instrument as { pack?: string }).pack);
/** A pack here, as given. */
function packHere(dataDir: string, id: string, m: unknown, files: Record<string, Buffer>) {
  const dir = join(dataDir, 'packs', id);
  put(join(dir, 'holo-pack.json'), JSON.stringify(m));
  for (const [rel, data] of Object.entries(files)) put(join(dir, 'samples', rel), data);
  return dir;
}
/** Every file under a folder and its sha256. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }))
      if (e.isDirectory()) walk(join(d, e.name), `${rel}${e.name}/`);
      else out[`${rel}${e.name}`] = sha(readFileSync(join(d, e.name)));
  };
  if (existsSync(dir)) walk(dir, '');
  return out;
}
const UID_A = 'a'.repeat(32);
const UID_B = 'b'.repeat(32);

describe('what a carried pack may do to the pack here of its id', () => {
  it('never brings a file an instrument here names and lacks: that would change what its songs play', async () => {
    const dataDir = scratch();
    // here: an instrument naming Keys/k.wav, which isn't there (it plays nothing)
    const theirs = packHere(dataDir, 'mine-x', map('mine-x', { instruments: [instrument({ name: 'other' })] }), {});
    const had = snapshot(theirs);
    const h = host(dataDir);
    try {
      const r = await h.import(
        one({
          map: map('mine-x', { instruments: [instrument({ name: 'evil' })] }),
          song: songPlaying(['mine-x', 'evil']),
        }),
      );
      expect(r.status).toBe(201);
      expect(plays(r.body)).toEqual(['mine-x-2']);
      expect(snapshot(theirs)).toEqual(had);
      expect(existsSync(join(theirs, 'samples', 'Keys', 'k.wav'))).toBe(false);
    } finally {
      await h.close();
    }
  });

  it('isn’t the same pack with another uid, nor, where the pack here has none, without something carried in it already', async () => {
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      // neither has a uid: names, credits and licenses alike or not, nothing carried is here
      [
        { name: 'Imported pack', license: 'Mine' },
        { name: 'Imported pack', license: 'CC BY-NC 4.0' },
      ],
      [{ credit: 'Me' }, { credit: 'Someone else' }],
      [{ name: 'Strings' }, { name: 'Brass' }],
      [{}, {}],
      // the pack here has none (imported before there were uids), the carried one has: alike in every word
      [{}, { uid: UID_A }],
      // the same name, credit and license, but two packs: their uids say so
      [{ uid: UID_A }, { uid: UID_B }],
      // the pack here has one, the carried has none
      [{ uid: UID_A }, {}],
    ];
    for (const [ours, carried] of cases) {
      const dataDir = scratch();
      const theirs = packHere(
        dataDir,
        'mine-x',
        map('mine-x', {
          ...ours,
          instruments: [instrument({ name: 'drums', zones: [zone({ file: 'Drums/d.wav' })] })],
        }),
        { 'Drums/d.wav': tone(80) },
      );
      const had = snapshot(theirs);
      const h = host(dataDir);
      try {
        const r = await h.import(
          one({
            map: map('mine-x', { ...carried, instruments: [instrument({ name: 'piano' })] }),
            song: songPlaying(['mine-x', 'piano']),
          }),
        );
        expect(r.status, JSON.stringify(carried)).toBe(201);
        expect(plays(r.body), JSON.stringify([ours, carried])).toEqual(['mine-x-2']);
        expect(snapshot(theirs)).toEqual(had);
        // installed as the carried pack says it is: a later song from where it came finds it
        const installed = JSON.parse(readFileSync(join(dataDir, 'packs', 'mine-x-2', 'holo-pack.json'), 'utf8')) as {
          uid?: string;
        };
        expect(installed.uid).toBe(carried.uid);
      } finally {
        await h.close();
      }
    }
  }, 30_000);

  it('is the same pack with the same uid, whatever its name; or, where the pack here has none, one something carried is in already, the same', async () => {
    const drums = instrument({ name: 'drums', zones: [zone({ file: 'Drums/d.wav' })] });
    const cases: { ours: Record<string, unknown>; carried: Record<string, unknown>; plays: string[] }[] = [
      { ours: { uid: UID_A, name: 'Old name' }, carried: { uid: UID_A, name: 'New name' }, plays: ['piano'] },
      // here without a uid: an instrument carried is here, mapped alike, its file the same
      {
        ours: { name: 'X' },
        carried: { uid: UID_A, name: 'Y', license: 'Other' },
        plays: ['drums', 'piano'],
      },
      // here without a uid: a file carried is here, at its path, the same bytes
      {
        ours: { name: 'X' },
        carried: {
          uid: UID_A,
          instruments: [instrument({ name: 'piano', zones: [zone({ file: 'Drums/d.wav' })] })],
        },
        plays: ['piano'],
      },
    ];
    for (const { ours, carried, plays: wants } of cases) {
      const dataDir = scratch();
      const theirs = packHere(dataDir, 'mine-x', map('mine-x', { ...ours, instruments: [drums] }), {
        'Drums/d.wav': tone(80),
      });
      const h = host(dataDir);
      try {
        const r = await h.import(
          one({
            map: map('mine-x', { instruments: [drums, instrument({ name: 'piano' })], ...carried }),
            files: { 'Keys/k.wav': tone(261.63), 'Drums/d.wav': tone(80) },
            song: songPlaying(...wants.map((n): [string, string] => ['mine-x', n])),
          }),
        );
        expect(r.status).toBe(201);
        expect(plays(r.body), JSON.stringify(carried)).toEqual(wants.map(() => 'mine-x'));
        expect(r.packs).toBe('1');
        const kept = JSON.parse(readFileSync(join(theirs, 'holo-pack.json'), 'utf8')) as {
          name: string;
          uid?: string;
          instruments: { name: string }[];
        };
        // added to, its own name and uid as they were
        expect(kept.instruments.map((i) => i.name)).toEqual(['drums', 'piano']);
        expect([kept.name, kept.uid]).toEqual([ours.name ?? 'X', ours.uid]);
      } finally {
        await h.close();
      }
    }
  }, 30_000);

  it('says nothing of packs when everything it carries is here already', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      expect((await h.import(one())).packs).toBe('1');
      const again = await h.import(one());
      expect(again.status).toBe(201);
      expect(again.packs).toBe('0');
      expect(plays(again.body)).toEqual(['mine-x']);
    } finally {
      await h.close();
    }
  });

  it('gives a pack of your own made by an import a uid of its own (the next import of it is the same pack)', async () => {
    const dataDir = scratch();
    const src = mkdtempSync(join(dataDir, '..', 'src-'));
    put(join(src, 'Keys', 'Keys C4.wav'), tone(261.63));
    const a = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    const b = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    expect(a.uid).toMatch(/^[0-9a-f]{32}$/);
    expect(b.uid).toMatch(/^[0-9a-f]{32}$/);
    expect(a.uid).not.toBe(b.uid);
  });
});

describe('the id a carried pack takes here', () => {
  it('is always one of your own’s (mine-…), the song made to name it; its source always “imported”', async () => {
    expect(ownPackId('mine-x')).toBe('mine-x');
    expect(ownPackId('mine.x')).toBe('mine-x');
    expect(ownPackId('MINE-X')).toBe('mine-x');
    expect(ownPackId('future-grand')).toBe('mine-future-grand');
    expect(ownPackId(`${CATALOG_ID}.`)).toBe(`mine-${CATALOG_ID}`);
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      for (const id of ['mine.x', CATALOG_ID.toUpperCase(), `${CATALOG_ID}.`]) {
        const r = await h.import(
          one({
            id,
            map: map(id, { source: { kind: 'git', url: 'https://example.com/else', commit: '0'.repeat(40) } }),
          }),
        );
        expect(r.status, id).toBe(201);
        expect(plays(r.body)[0], id).toMatch(/^mine-/);
      }
      h.packs.scan();
      expect(ids(join(dataDir, 'packs'))).toEqual([`mine-${CATALOG_ID}`, 'mine-x'].sort());
      for (const p of h.packs.summaries()) expect(p.source.kind).toBe('imported');
    } finally {
      await h.close();
    }
    // and the Library removes it
    const server = await buildApp({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      creationsDir: null,
      webDir: join(dataDir, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    });
    try {
      const del = await server.app.inject({ method: 'DELETE', url: '/api/packs/mine-x' });
      expect(del.json()).toMatchObject({ ok: true });
    } finally {
      await server.app.close();
    }
  });

  it('never takes an id HO[LO] pins later: an update’s maps leave it alone', async () => {
    const dataDir = scratch();
    const packsDir = join(dataDir, 'packs');
    const FUTURE = 'future-grand';
    const h = host(dataDir);
    try {
      const r = await h.import(
        one({ id: FUTURE, map: map(FUTURE, { name: 'Future Grand', source: { kind: 'archive' } }) }),
      );
      expect(plays(r.body)).toEqual([`mine-${FUTURE}`]);
    } finally {
      await h.close();
    }
    // HO[LO] updates, its lock now pinning future-grand: what it brings up to date at start
    const text = JSON.stringify({
      ...map(FUTURE, { name: 'Future Grand' }),
      files: { 'Keys/k.wav': sha(tone(261.63)) },
    });
    const mapsDir = join(dataDir, 'pack-maps');
    mkdirSync(mapsDir, { recursive: true });
    const hash = createHash('sha256').update(Buffer.from(text)).digest('hex');
    writeFileSync(join(mapsDir, `${hash}.json`), text);
    useShippedMaps(
      new PackMaps(
        { format: 'holo-packs-lock', version: 1, repo: 'o/r', commit: '0'.repeat(40), packs: { [FUTURE]: hash } },
        mapsDir,
      ),
    );
    try {
      expect(await refreshMaps(packsDir)).toEqual([]);
      expect(ids(packsDir)).toEqual([`mine-${FUTURE}`]);
    } finally {
      useShippedMaps(undefined);
    }
  });

  it('is never a folder here of another case, an id the song names for something else, or one a song here names and lacks', async () => {
    const dataDir = scratch();
    // a folder of the same name but for case (one folder on Windows and macOS)
    packHere(dataDir, 'MINE-X', map('MINE-X'), { 'Keys/k.wav': tone(250) });
    // a song here that plays mine-x-3, a pack this computer no longer has
    const h = host(dataDir);
    try {
      h.store.save(songPlaying(['mine-x-3', 'keys']), null, 'test');
      // the song names mine-x-2 for a track that was silent where it was made
      const r = await h.import(one({ song: songPlaying(['mine-x', 'keys'], ['mine-x-2', 'keys']) }));
      expect(r.status).toBe(201);
      expect(plays(r.body)).toEqual(['mine-x-4', 'mine-x-2']);
    } finally {
      await h.close();
    }
  });
});

describe('two song files imported at once', () => {
  const big = (id: string) => ({
    id,
    map: map(id, {
      instruments: [instrument({ zones: Array.from({ length: 60 }, (_, i) => zone({ file: `Big/b${i}.wav` })) })],
    }),
    files: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Big/b${i}.wav`, tone(100 + i, 0.5)])),
  });
  const small = (id: string, hz: number, gain: number) => ({
    id,
    map: map(id, { uid: UID_A, instruments: [instrument({ zones: [zone({ gain })] })] }),
    files: { 'Keys/k.wav': tone(hz) },
  });

  it('that bring different instruments of one name into one pack: the second goes to another id', async () => {
    const dataDir = scratch();
    packHere(
      dataDir,
      'mine-x',
      map('mine-x', {
        uid: UID_A,
        instruments: [instrument({ name: 'other', zones: [zone({ file: 'Other/o.wav' })] })],
      }),
      {
        'Other/o.wav': tone(500),
      },
    );
    const h = host(dataDir);
    try {
      const [a, b] = await Promise.all([
        h.import(
          fileOf({
            song: songPlaying(['mine-x', 'keys'], ['mine-y', 'keys']),
            packs: [small('mine-x', 200, 0), big('mine-y')],
          }),
        ),
        h.import(
          fileOf({
            song: songPlaying(['mine-x', 'keys'], ['mine-z', 'keys']),
            packs: [small('mine-x', 900, -6), big('mine-z')],
          }),
        ),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect([plays(a.body)[0], plays(b.body)[0]].sort()).toEqual(['mine-x', 'mine-x-2']);
      expect(ids(join(dataDir, 'packs'))).toEqual(['mine-x', 'mine-x-2', 'mine-y', 'mine-z']);
    } finally {
      await h.close();
    }
  }, 60_000);

  it('that bring one new pack: both taken, the pack installed once', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      const [a, b] = await Promise.all([
        h.import(
          fileOf({
            song: songPlaying(['mine-new', 'keys'], ['mine-y', 'keys']),
            packs: [small('mine-new', 200, 0), big('mine-y')],
          }),
        ),
        h.import(
          fileOf({
            song: songPlaying(['mine-new', 'keys'], ['mine-z', 'keys']),
            packs: [small('mine-new', 200, 0), big('mine-z')],
          }),
        ),
      ]);
      expect([a.status, b.status, a.body.error ?? '', b.body.error ?? '']).toEqual([201, 201, '', '']);
      expect(ids(join(dataDir, 'packs'))).toEqual(['mine-new', 'mine-y', 'mine-z']);
    } finally {
      await h.close();
    }
  }, 60_000);
});

describe('a pack whose files were all missing where it was made', () => {
  it('imports, made by hand or by an export (its instrument plays nothing there, and nothing here)', async () => {
    const h = host(scratch());
    try {
      const r = await h.import(
        fileOf({
          song: songPlaying(['mine-gone', 'keys']),
          packs: [{ id: 'mine-gone', map: map('mine-gone'), files: {}, missing: ['Keys/k.wav'] }],
        }),
      );
      expect([r.status, r.body.error ?? '']).toEqual([201, '']);
    } finally {
      await h.close();
    }
    const aDir = scratch();
    put(join(aDir, 'packs', 'mine-gone', 'holo-pack.json'), JSON.stringify(map('mine-gone')));
    const a = host(aDir);
    const b = host(scratch());
    try {
      const song = songPlaying(['mine-gone', 'keys']);
      a.store.save(song, null, 'test');
      const res = await a.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song` });
      expect(res.statusCode).toBe(200);
      const r = await b.import(res.rawPayload);
      expect([r.status, r.body.error ?? '']).toEqual([201, '']);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('is put in place with no files to move (nothing staged but its map)', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'f'), '');
    const packs = new Packs(join(dir, 'packs'));
    const staged = await unpackCarriedPacks(
      join(dir, 'f'),
      [{ id: 'mine-gone', map: map('mine-gone', { instruments: [] }) as never, files: new Map() }],
      join(dir, 'work'),
    );
    const placing = await placeCarriedPacks(staged, { packsDir: join(dir, 'packs'), packs, catalog: () => false });
    await placing.commit();
    expect(ids(join(dir, 'packs'))).toEqual(['mine-gone']);
  });
});

describe('a song file HO[LO] writes is one HO[LO] reads', () => {
  /** A pack of your own here, its instrument `kit` playing as many files as asked. */
  function kitHere(dataDir: string, files: number, o: Record<string, unknown> = {}) {
    packHere(
      dataDir,
      'mine-kit',
      map('mine-kit', {
        instruments: [
          instrument({
            name: 'kit',
            zones: Array.from({ length: files }, (_, i) => zone({ file: `Hits/h${i}.wav`, rr: i % 16 })),
          }),
        ],
        ...o,
      }),
      Object.fromEntries(Array.from({ length: files }, (_, i) => [`Hits/h${i}.wav`, tone(100, 0.001)])),
    );
  }
  async function exported(dataDir: string, limits: SongFileLimits, song = songPlaying(['mine-kit', 'kit'])) {
    const a = host(dataDir, { limits });
    try {
      a.store.save(song, null, 'test');
      const check = await a.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song/check` });
      const res = await a.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song` });
      return {
        check: check.statusCode,
        status: res.statusCode,
        error: res.statusCode === 200 ? '' : ((res.json() as { error?: string }).error ?? ''),
        file: res.rawPayload,
      };
    } finally {
      await a.close();
    }
  }

  it('refuses to write one with more files, maps or packs than an import takes, saying why (413)', async () => {
    const dataDir = scratch();
    kitHere(dataDir, 20);
    const tries: [SongFileLimits, RegExp][] = [
      [{ ...SONG_FILE_LIMITS, entries: 20 }, /come to 22 files, and a song file holds 20 at most/],
      [{ ...SONG_FILE_LIMITS, packMap: 1000 }, /the map of your pack X is too big for one/],
      [
        { ...SONG_FILE_LIMITS, packMaps: 1000 },
        /the maps of your packs it plays come to .*, and a song file carries 1000 bytes of them at most/,
      ],
      [{ ...SONG_FILE_LIMITS, packs: 0 }, /it plays a pack of your own, and a song file carries 0 at most/],
      [{ ...SONG_FILE_LIMITS, directory: 1000 }, /the list of what it holds is too long for one/],
    ];
    for (const [limits, why] of tries) {
      const r = await exported(dataDir, limits);
      expect([r.check, r.status], String(why)).toEqual([413, 413]);
      expect(r.error).toMatch(why);
    }
    // within the limits, written and read back
    const r = await exported(dataDir, { ...SONG_FILE_LIMITS, entries: 22 });
    expect(r.status).toBe(200);
    const b = host(scratch(), { limits: { ...SONG_FILE_LIMITS, entries: 22 } });
    try {
      expect((await b.import(r.file)).status).toBe(201);
    } finally {
      await b.close();
    }
  });

  it('reads no more packs, or bytes of maps, than a song file carries, before reading any map', async () => {
    const files = (n: number) =>
      fileOf({
        song: songPlaying(...Array.from({ length: n }, (_, i): [string, string] => [`mine-${i}`, 'keys'])),
        packs: Array.from({ length: n }, (_, i) => ({
          id: `mine-${i}`,
          map: map(`mine-${i}`),
          files: { 'Keys/k.wav': tone(100) },
        })),
      });
    const dataDir = scratch();
    const h = host(dataDir, { limits: { ...SONG_FILE_LIMITS, packs: 2, packMaps: 2000 } });
    try {
      const many = await h.import(files(3));
      expect([many.status, many.body.error]).toEqual([400, 'This song file carries more packs than HO[LO] takes (2)']);
      const big = await h.import(
        one({
          map: map('mine-x', {
            instruments: [instrument({ zones: Array.from({ length: 30 }, (_, i) => zone({ lo: i, hi: i })) })],
          }),
        }),
      );
      expect(big.status).toBe(400);
      expect(big.body.error).toMatch(/the maps of its packs are too big/);
      expect(ids(join(dataDir, 'packs'))).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe('what a carried map may hold', () => {
  const refusedFor = async (m: unknown, files: Record<string, Buffer> = { 'Keys/k.wav': tone(261.63) }) => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      const r = await h.import(one({ map: m, files }));
      return { status: r.status, error: r.body.error ?? '', packs: ids(join(dataDir, 'packs')) };
    } finally {
      await h.close();
    }
  };
  const inst = (o: Record<string, unknown>) => map('mine-x', { instruments: [instrument(o)] });
  const z = (o: Record<string, unknown>) => inst({ zones: [zone(o)] });

  it('refuses what the studio or the engine couldn’t read: missing words, lists that aren’t, numbers out of range', async () => {
    const { title: _t, ...noTitle } = instrument();
    const { category: _c, ...noCategory } = instrument();
    const tries: [unknown, RegExp][] = [
      [map('mine-x', { instruments: [noTitle] }), /its title isn’t words/],
      [map('mine-x', { instruments: [noCategory] }), /its category isn’t words/],
      [inst({ mics: 'ab' }), /its microphones aren’t a list/],
      [inst({ pads: 'abcd' }), /its pads aren’t a list/],
      [
        inst({
          mics: [
            { id: 'a', name: 'A' },
            { id: 'a', name: 'B' },
          ],
        }),
        /two of its microphones have one id/,
      ],
      [inst({ mics: [{ id: 'a', name: 'A', pan: 3 }] }), /microphone 1: its pan isn’t a number from -1 to 1/],
      [inst({ pads: [{ key: 200, name: 'Kick' }] }), /pad 1: its key isn’t a whole number from 0 to 127/],
      [inst({ pads: [{ key: 36, name: 'Kick', level: 100 }] }), /pad 1: its level isn’t a number from -60 to 12/],
      [inst({ pads: [{ key: 36, name: 'Kick', play: 'loud' }] }), /pad 1: its play isn’t one/],
      [inst({ pitched: 'yes' }), /whether it’s pitched isn’t said/],
      [inst({ polyphony: 0 }), /its polyphony isn’t a whole number from 1 to 4096/],
      [inst({ undamped: 300 }), /its undamped isn’t a whole number from 0 to 128/],
      [inst({ params: { cutoff: 'high' } }), /its setting cutoff isn’t a number/],
      [inst({ release: -1 }), /its release isn’t a number from 0 to 600/],
      [z({ gain: 1e300 }), /zone 1: its gain isn’t a number from -1000 to 72/],
      [z({ gain: -1001 }), /zone 1: its gain isn’t a number from -1000 to 72/],
      [z({ root: 1001 }), /zone 1: its root isn’t a number from -1000 to 1000/],
      [z({ lo: 70, hi: 60 }), /zone 1: its hi isn’t a whole number from 70 to 127/],
      [z({ lovel: 0.5 }), /zone 1: its lovel isn’t a whole number/],
      [z({ rate: 0 }), /zone 1: its rate isn’t a number from 1000 to 768000/],
      [z({ start: -5 }), /zone 1: its start isn’t a number from 0/],
      [z({ pan: 2 }), /zone 1: its pan isn’t a number from -1 to 1/],
      [
        inst({
          performance: {
            kind: 'sus',
            files: ['Keys/k.wav'],
            rows: [{ sample: 3, midi: 60, layer: 1, start: 0, attack: 0, frames: 10, tune: 0, gainDb: 0 }],
          },
        }),
        /performance row 1: its sample isn’t a whole number from 0 to 0/,
      ],
      [map('mine-x', { uid: 'not-a-uid' }), /its uid\) can’t be read/],
      [
        map('mine-x', {
          impulses: [
            { name: 'Hall', file: 'Keys/k.wav' },
            { name: 'Hall', file: 'Keys/k.wav' },
          ],
        }),
        /two of its spaces have the same name/,
      ],
    ];
    for (const [m, why] of tries) {
      const r = await refusedFor(m);
      expect(r.status, String(why)).toBe(400);
      expect(r.error).toMatch(why);
      expect(r.packs).toEqual([]);
    }
  }, 30_000);

  it('refuses a sample path that isn’t the same one file on every computer', async () => {
    for (const files of [
      ['Keys/A.wav', 'Keys/a.wav'],
      ['Keys./k.wav'],
      ['Keys /k.wav'],
      ['Keys/nul.wav'],
      ['Keys/COM1.x.wav'],
      ['Keys/x:y.wav'],
      ['Keys/k?.wav'],
    ]) {
      const r = await refusedFor(
        map('mine-x', { instruments: [instrument({ zones: files.map((file, i) => zone({ file, lo: i, hi: i })) })] }),
        Object.fromEntries(files.map((f, i) => [f, tone(200 + 100 * i)])),
      );
      expect(r.status, files.join(' + ')).toBe(400);
      expect(r.error).toMatch(/every computer can keep|are one file on some computers/);
      expect(r.packs).toEqual([]);
    }
  }, 30_000);

  it('takes what a pack of your own holds as an import makes it: keys, an SFZ, a kit of pieces, a kit on microphones', async () => {
    const aDir = scratch();
    const src = mkdtempSync(join(aDir, '..', 'src-'));
    put(join(src, 'Keys', 'Keys C4.wav'), tone(261.63));
    put(join(src, 'Keys', 'Keys G4.wav'), tone(392));
    put(join(src, 'Lead', 'a.wav'), tone(440));
    put(join(src, 'Lead', 'lead.sfz'), '<region> sample=a.wav pitch_keycenter=69 lokey=60 hikey=84 amp_veltrack=80\n');
    put(join(src, 'Kit', 'Kick', 'Kick 1.wav'), tone(60));
    put(join(src, 'Kit', 'Snare', 'Snare 1.wav'), tone(200));
    for (const mic of ['OH', 'Room'])
      for (const piece of ['Kick', 'Snare', 'HiHat']) put(join(src, 'Mics', mic, `${piece}_v1.wav`), tone(100));
    const pack = importFolder(src, join(aDir, 'packs'), { name: 'Everything' });
    const song = songPlaying(...pack.instruments.map((i): [string, string] => [pack.id, i.name]));
    const a = host(aDir);
    const b = host(scratch());
    try {
      a.store.save(song, null, 'test');
      const res = await a.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song` });
      expect(res.statusCode, res.statusCode === 200 ? '' : res.body).toBe(200);
      const r = await b.import(res.rawPayload);
      expect([r.status, r.body.error ?? '']).toEqual([201, '']);
      expect(plays(r.body).every((p) => p === pack.id)).toBe(true);
      expect(pack.instruments.length).toBeGreaterThanOrEqual(4);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

describe('the library and its folders', () => {
  it('reads no folder whose name starts with a dot (one being put in place, or left by one cut short)', () => {
    const dataDir = scratch();
    packHere(dataDir, '.moving-abc', map('mine-ghost'), { 'Keys/k.wav': tone(100) });
    packHere(dataDir, 'mine-x', map('mine-x'), { 'Keys/k.wav': tone(100) });
    expect(new Packs(join(dataDir, 'packs')).summaries().map((p) => p.id)).toEqual(['mine-x']);
  });

  it('moves a folder Windows holds for a moment once it lets go, and gives up after a second or two', async () => {
    const dataDir = scratch();
    put(join(dataDir, 'from', 'f'), 'x');
    let refusals = 2;
    const busy = (code: string) => (a: string, b: string) => {
      if (refusals-- > 0) throw Object.assign(new Error(code), { code });
      renameSync(a, b);
    };
    await moveInto(join(dataDir, 'from'), join(dataDir, 'to'), busy('EPERM'));
    expect(readFileSync(join(dataDir, 'to', 'f'), 'utf8')).toBe('x');
    refusals = 100;
    await expect(moveInto(join(dataDir, 'to'), join(dataDir, 'again'), busy('EBUSY'))).rejects.toMatchObject({
      code: 'EBUSY',
    });
  });
});

const appConfig = (dataDir: string) => ({
  port: 0,
  host: '127.0.0.1',
  dataDir,
  creationsDir: null,
  webDir: join(dataDir, 'no-web'),
  install: 'checkout' as const,
  repoDir: resolve(import.meta.dirname, '../../..'),
  networkMidi: null,
});
/** A ZIP of a Library upload, sent as the studio sends one (its name, and the file it came from). */
async function libraryImport(
  server: Awaited<ReturnType<typeof buildApp>>,
  query: string,
  files: Record<string, Buffer>,
) {
  const r = await server.app.inject({
    method: 'POST',
    url: `/api/packs/import?${query}`,
    headers: { 'content-type': 'application/zip' },
    payload: zipOf(Object.entries(files).map(([name, data]) => ({ name, data }))),
  });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: string };
}
/** How a song sounds here: how loud, or why it doesn't render (a pack it plays isn't here). */
async function sounds(dataDir: string, song: Project) {
  try {
    const out = await renderSession(song, dataFolderSource(dataDir, song.id), { sampleRate: 48000, tail: 0.5 });
    return {
      errors: out.errors.length,
      loudest: Math.max(...out.channels.map((c) => c.reduce((m, x) => Math.max(m, Math.abs(x)), 0))),
    };
  } catch (err) {
    return { failed: err instanceof Error ? err.message : String(err) };
  }
}
/** Until `ready` holds (polled), or a few seconds. */
async function until(ready: () => boolean) {
  for (let i = 0; i < 600 && !ready(); i++) await new Promise((ok) => setTimeout(ok, 10));
  expect(ready()).toBe(true);
}
/** The files an import has unpacked in its work folder so far, under its packs' or its audio's folder. */
function staged(dataDir: string, under: string): string[] {
  const work = join(dataDir, '.song-files');
  if (!existsSync(work)) return [];
  return readdirSync(work).flatMap((d) => Object.keys(snapshot(join(work, d, under))));
}

describe('which pack is the same one (B2)', () => {
  it('a pack the Library imports says the upload it came from, not the folder it was unpacked in', async () => {
    const dataDir = scratch();
    const server = await buildApp(appConfig(dataDir));
    try {
      const named = await libraryImport(server, 'name=Drums&file=Drums%20(1).zip', { 'Toms/Tom C3.wav': tone(130.81) });
      const plain = await libraryImport(server, 'name=Shakers', { 'Shakers/Shaker C3.wav': tone(1200) });
      const of = (id: string) =>
        JSON.parse(readFileSync(join(dataDir, 'packs', id, 'holo-pack.json'), 'utf8')) as {
          credit: string;
          source: { from: string };
        };
      expect([of(named.id).credit, of(named.id).source.from]).toEqual([
        'Imported from Drums (1).zip.',
        'Drums (1).zip',
      ]);
      expect(of(plain.id).credit).toBe('Imported from Shakers.zip.');
    } finally {
      await server.app.close();
    }
  });

  it('two different packs imported from ZIPs of one name, the one here made before uids, are two packs', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const a = await buildApp(appConfig(aDir));
    const b = await buildApp(appConfig(bDir));
    try {
      const ap = await libraryImport(a, 'name=Drums&file=Drums.zip', {
        'Toms/Tom C3.wav': tone(130.81),
        'Toms/Tom G3.wav': tone(196),
      });
      const bp = await libraryImport(b, 'name=Drums&file=Drums.zip', {
        'Shakers/Shaker C3.wav': tone(1200),
        'Shakers/Shaker G3.wav': tone(1500),
      });
      expect(ap.id).toBe(bp.id);
      // B's imported before this release: no uid, as every pack of your own made until now
      const bMap = join(bDir, 'packs', bp.id, 'holo-pack.json');
      const kept = JSON.parse(readFileSync(bMap, 'utf8')) as { uid?: string; instruments: { name: string }[] };
      delete kept.uid;
      writeFileSync(bMap, JSON.stringify(kept));
      b.services.packs?.scan();
      const had = snapshot(join(bDir, 'packs', bp.id));
      const aMap = JSON.parse(readFileSync(join(aDir, 'packs', ap.id, 'holo-pack.json'), 'utf8')) as {
        instruments: { name: string }[];
      };
      const song = songPlaying([ap.id, aMap.instruments[0]?.name as string]);
      const saved = (await a.app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song } })).json() as {
        id: string;
      };
      const file = (await a.app.inject({ method: 'GET', url: `/api/projects/${saved.id}/song` })).rawPayload;
      const r = await b.app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: file,
      });
      expect(r.statusCode).toBe(201);
      expect(plays(r.json() as Project)).toEqual([`${bp.id}-2`]);
      expect(snapshot(join(bDir, 'packs', bp.id))).toEqual(had);
    } finally {
      await a.app.close();
      await b.app.close();
    }
  });

  it('a pack made before uids goes as one pack: a later song from the same install finds the one installed for the first', async () => {
    const aDir = scratch();
    const bDir = scratch();
    // on A, a pack of keys and bells imported before there were uids; on B, another of that id (pads), as old
    const pre = (dataDir: string, files: Record<string, Buffer>) => {
      const src = mkdtempSync(join(dataDir, '..', 'src-'));
      for (const [rel, data] of Object.entries(files)) put(join(src, rel), data);
      const made = importFolder(src, join(dataDir, 'packs'), { name: 'Drums' });
      const path = join(dataDir, 'packs', made.id, 'holo-pack.json');
      const m = JSON.parse(readFileSync(path, 'utf8')) as { uid?: string };
      delete m.uid;
      writeFileSync(path, JSON.stringify(m));
      return made;
    };
    const ap = pre(aDir, { 'Keys/Keys C3.wav': tone(130.81), 'Bells/Bells C5.wav': tone(523.25) });
    const bp = pre(bDir, { 'Pads/Pad C3.wav': tone(1200) });
    const aMap = join(aDir, 'packs', ap.id, 'holo-pack.json');
    const aBefore = JSON.parse(readFileSync(aMap, 'utf8')) as Record<string, unknown>;
    const of = (folder: string) => ap.instruments.find((i) => i.zones[0]?.file.startsWith(folder))?.name as string;
    const keys = of('Keys/');
    const bells = of('Bells/');
    expect([keys, bells].every(Boolean)).toBe(true);
    const had = snapshot(join(bDir, 'packs', bp.id));
    const a = await buildApp(appConfig(aDir));
    const b = await buildApp(appConfig(bDir));
    try {
      const send = async (instrument: string) => {
        const doc = songPlaying([ap.id, instrument]);
        const saved = (await a.app.inject({ method: 'POST', url: '/api/projects', payload: { doc } })).json() as {
          id: string;
        };
        const exported = await a.app.inject({ method: 'GET', url: `/api/projects/${saved.id}/song` });
        expect(exported.statusCode, exported.body.slice(0, 300)).toBe(200);
        const r = await b.app.inject({
          method: 'POST',
          url: '/api/import/song',
          headers: { 'content-type': 'application/zip' },
          payload: exported.rawPayload,
        });
        expect(r.statusCode, r.body).toBe(201);
        return { song: r.json() as Project, a: a.services.store.get(saved.id) as Project };
      };
      const first = await send(keys);
      expect(plays(first.song)).toEqual([`${ap.id}-2`]);
      const second = await send(bells);
      expect(plays(second.song)).toEqual([`${ap.id}-2`]);
      expect(ids(join(bDir, 'packs'))).toEqual([bp.id, `${ap.id}-2`]);
      const there = JSON.parse(readFileSync(join(bDir, 'packs', `${ap.id}-2`, 'holo-pack.json'), 'utf8')) as {
        uid: string;
        instruments: { name: string }[];
      };
      expect(there.instruments.map((i) => i.name)).toEqual([keys, bells]);
      expect(there.uid).toMatch(/^[0-9a-f]{32}$/);
      // B's own pack as it was; A's given the uid it carried (that only); both songs play there as here
      expect(snapshot(join(bDir, 'packs', bp.id))).toEqual(had);
      expect(JSON.parse(readFileSync(aMap, 'utf8'))).toEqual({ ...aBefore, uid: there.uid });
      for (const { song, a: here } of [first, second])
        expect(await sounds(bDir, song)).toEqual(await sounds(aDir, here));
    } finally {
      await a.app.close();
      await b.app.close();
    }
  });
});

describe('the packs’ turn (B3, B5)', () => {
  it('isn’t taken by an import that carries no packs', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    const endTurn = await packsTurn(dataDir);
    try {
      const song = newProject('Recordings');
      song.files = [{ id: 'aud_rec1', name: 'take.wav', seconds: 0.2, rate: 48000, channels: 1 }] as never;
      const body = zipOf([
        {
          name: 'song.json',
          data: json({ format: 'holo-song', version: 1, app: 'x', exported: '2026-12-01T00:00:00.000Z', song }),
        },
        { name: 'audio/aud_rec1.wav', data: tone(300) },
      ]);
      const r = await h.import(body);
      expect([r.status, r.body.error ?? '']).toEqual([201, '']);
    } finally {
      endTurn();
      await h.close();
    }
  });

  it('is taken once the packs are unpacked and hashed, and where they go is decided on what’s there then', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    const endTurn = await packsTurn(dataDir);
    let done = false;
    try {
      const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Keys/k${i}.wav`, tone(200 + i)]));
      const waiting = h
        .import(
          one({
            map: map('mine-x', {
              instruments: [instrument({ zones: Object.keys(files).map((file, i) => zone({ file, lo: i, hi: i })) })],
            }),
            files,
          }),
        )
        .finally(() => {
          done = true;
        });
      // every file unpacked while it waits for the turn
      await until(() => staged(dataDir, 'packs').length === 20);
      await new Promise((ok) => setTimeout(ok, 100));
      expect(done).toBe(false);
      // meanwhile, a folder of that id made here (something else's)
      put(join(dataDir, 'packs', 'mine-x', 'theirs.txt'), 'not a pack');
      endTurn();
      const r = await waiting;
      expect([r.status, plays(r.body)]).toEqual([201, ['mine-x-2']]);
      expect(readdirSync(join(dataDir, 'packs', 'mine-x'))).toEqual(['theirs.txt']);
    } finally {
      endTurn();
      await h.close();
    }
  });

  it('a pack the command line imports while a song file’s import waits takes its id; the import takes the next', async () => {
    const dataDir = scratch();
    const packsDir = join(dataDir, 'packs');
    const h = host(dataDir);
    const endTurn = await packsTurn(dataDir);
    try {
      const waiting = h.import(one({ id: 'mine-new' }));
      await until(() => staged(dataDir, 'packs').length === 1);
      // what `pnpm packs import ./New` does, in its own process: no turn to wait for
      const src = mkdtempSync(join(dataDir, '..', 'src-'));
      put(join(src, 'Keys', 'Keys C4.wav'), tone(261.63));
      const cli = importFolder(src, packsDir, { name: 'New' });
      endTurn();
      const r = await waiting;
      expect([cli.id, r.status, plays(r.body)]).toEqual(['mine-new', 201, ['mine-new-2']]);
      expect(JSON.parse(readFileSync(join(packsDir, 'mine-new', 'holo-pack.json'), 'utf8')).uid).toBe(cli.uid);
    } finally {
      endTurn();
      await h.close();
    }
  });

  it('takes the folder of each pack it installs as it decides: one something else made since it looked goes to the next id', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'f'), '');
    const packsDir = join(dir, 'packs');
    mkdirSync(packsDir);
    const packs = new Packs(packsDir);
    const carried = await unpackCarriedPacks(
      join(dir, 'f'),
      [{ id: 'mine-new', map: map('mine-new', { instruments: [] }) as never, files: new Map() }],
      join(dir, 'work'),
    );
    const placing = await placeCarriedPacks(carried, {
      packsDir,
      packs,
      catalog: () => false,
      // asked once the folders here are read: another process makes mine-new now
      namedHere: (id) => {
        if (id === 'mine-new') put(join(packsDir, 'mine-new', 'theirs.txt'), 'x');
        return false;
      },
    });
    expect(placing.renamed).toEqual(new Map([['mine-new', 'mine-new-2']]));
    // taken already, before anything is put in it; given back when the song isn't saved
    expect(ids(packsDir)).toEqual(['mine-new', 'mine-new-2']);
    await placing.undo();
    expect(ids(packsDir)).toEqual(['mine-new']);
    expect(readdirSync(join(packsDir, 'mine-new'))).toEqual(['theirs.txt']);
  });
});

describe('the songs here naming a pack (B4)', () => {
  it('a song here whose pack is gone never starts playing a carried pack of that id', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      const old = songPlaying(['mine-x', 'keys']);
      h.store.save(old, null, 'test');
      const before = await sounds(dataDir, h.store.get(old.id) as Project);
      const r = await h.import(one());
      expect([r.status, plays(r.body)]).toEqual([201, ['mine-x-2']]);
      expect(await sounds(dataDir, h.store.get(old.id) as Project)).toEqual(before);
      expect(before).toMatchObject({ failed: expect.stringMatching(/No instrument mine-x\/keys/) });
      expect(await sounds(dataDir, r.body)).toMatchObject({ errors: 0, loudest: expect.any(Number) });
    } finally {
      await h.close();
    }
  });

  it('are found without reading a song whole: one HO[LO] can’t read as a song counted all the same, one in the bin too', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      for (let i = 0; i < 40; i++) h.store.save(songPlaying([`mine-lib-${i % 4}`, 'keys']), null, 'test');
      // in the bin: it names mine-x (and saving it again takes it out)
      const binned = songPlaying(['mine-x', 'keys']);
      h.store.save(binned, null, 'test');
      h.store.remove(binned.id);
      // a stored song HO[LO] can't read as a song: it names mine-y; another only mentions mine-z
      const now = new Date().toISOString();
      const insert = h.store.database.prepare(
        'INSERT INTO projects (id, title, revision, created, modified, doc, deleted) VALUES (?, ?, 1, ?, ?, ?, 0)',
      );
      const broken = { title: 'Broken', tracks: [{ instrument: { type: 'sampler', pack: 'mine-y', name: 'keys' } }] };
      insert.run('prj_broken', 'Broken', now, now, JSON.stringify(broken));
      insert.run('prj_mention', 'mine-z', now, now, JSON.stringify({ title: 'mine-z', note: 'see mine-z/keys' }));
      expect(() => h.store.get('prj_broken')).toThrow();
      let read = 0;
      const get = h.store.get.bind(h.store);
      h.store.get = (id: string) => {
        read++;
        return get(id);
      };
      const x = await h.import(one());
      const y = await h.import(one({ id: 'mine-y' }));
      const z = await h.import(one({ id: 'mine-z' }));
      const lib = await h.import(one({ id: 'mine-lib-1' }));
      // (mine-lib is no pack a song here names: mine-lib-1 is)
      const prefix = await h.import(one({ id: 'mine-lib' }));
      expect([x.status, y.status, z.status, lib.status, prefix.status]).toEqual([201, 201, 201, 201, 201]);
      expect([plays(x.body), plays(y.body), plays(z.body), plays(lib.body), plays(prefix.body)]).toEqual([
        ['mine-x-2'],
        ['mine-y-2'],
        ['mine-z'],
        ['mine-lib-1-2'],
        ['mine-lib'],
      ]);
      expect(read).toBe(0);
    } finally {
      await h.close();
    }
  });
});

describe('what the store keeps of the packs each song names (B4)', () => {
  /** The rows of what's kept, as they are. */
  const keptRows = (store: Store) =>
    store.database.prepare('SELECT id, modified, packs FROM song_packs ORDER BY id').all();
  /** A save as an HO[LO] from before writes it: the song's row only. */
  const olderSave = (store: Store, song: Project, modified: string) =>
    store.database
      .prepare(
        `INSERT INTO projects (id, title, revision, created, modified, doc, deleted) VALUES (?, ?, 1, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET modified = excluded.modified, doc = excluded.doc, deleted = 0`,
      )
      .run(song.id, song.title, song.created, modified, JSON.stringify({ ...song, modified }));

  it('found in a song’s text as written (an id escaped in JSON too), at least every place packRefs knows', () => {
    const song = songPlaying(['mine-"q"', 'keys'], ['mine-x', 'keys']);
    song.tracks[0]?.channel.inserts.push({ ...newPlugin('replacer'), settings: { kit: 'mine-kit/Kit' } });
    const shimmer = newPlugin('shimmer');
    shimmer.settings = { ir: 'mine-hall/Hall', ir12: 'mine-far/Far' };
    song.master.inserts.push(shimmer);
    const doc = JSON.stringify(song);
    expect([...packsInText(doc)].sort()).toEqual(['mine-"q"', 'mine-far', 'mine-hall', 'mine-kit', 'mine-x']);
    expect([...packIdsNamed(song)].every((id) => packsInText(doc).has(id))).toBe(true);
    for (const id of packsInText(doc))
      expect(
        namedInText(id).some((t) => doc.includes(t)),
        id,
      ).toBe(true);
  });

  it('kept as each song is saved, every place it names one, the id as it is; a song in the bin names its packs too', async () => {
    const store = new Store(scratch());
    try {
      const song = songPlaying(['mine-x-2', 'keys']);
      song.tracks[0]?.channel.inserts.push({ ...newPlugin('replacer'), settings: { kit: 'mine-kit/Kit' } });
      const shimmer = newPlugin('shimmer');
      shimmer.settings = { ir2: 'mine-hall/Hall' };
      song.master.inserts.push(shimmer);
      store.save(song, null, 'test');
      const binned = songPlaying(['mine-binned', 'keys']);
      store.save(binned, null, 'test');
      store.remove(binned.id);
      const asks = ['mine-x', 'mine-x-2', 'MINE-X-2', 'mine-kit', 'mine-hall', 'mine-binned', 'mine'];
      const got = await Promise.all(asks.map((id) => store.namesPack(id)));
      expect(Object.fromEntries(asks.map((id, i) => [id, got[i]]))).toEqual({
        'mine-x': false,
        'mine-x-2': true,
        'MINE-X-2': false,
        'mine-kit': true,
        'mine-hall': true,
        'mine-binned': true,
        mine: false,
      });
    } finally {
      store.close();
    }
  });

  it('a song not kept yet (a database from before, a save by an older HO[LO]) is found in its text, nothing worked out as it’s asked', async () => {
    const dataDir = scratch();
    const first = new Store(dataDir);
    const a = songPlaying(['mine-a', 'keys']);
    first.save(a, null, 'test');
    // an HO[LO] from before: no table of what songs name
    first.database.exec('DROP TABLE song_packs');
    first.close();
    const store = new Store(dataDir);
    try {
      const b = songPlaying(['mine-b', 'keys']);
      olderSave(store, b, '2099-01-01T00:00:00.000Z');
      // a stored song that isn't one: looked through as text
      store.database
        .prepare(
          'INSERT INTO projects (id, title, revision, created, modified, doc, deleted) VALUES (?, ?, 0, ?, ?, ?, 0)',
        )
        .run('prj_odd', 'Odd', 'x', 'y', JSON.stringify({ tracks: [{ instrument: { pack: 'mine-odd' } }] }));
      const asks = ['mine-a', 'mine-b', 'mine-c', 'mine-odd', 'mine'];
      expect(await Promise.all(asks.map((id) => store.namesPack(id)))).toEqual([true, true, false, true, false]);
      expect(keptRows(store)).toEqual([]);
      // worked out in the background: a song at a time (each in its text's budget), in one transaction each
      expect(store.indexPacks(1)).toBe(1);
      expect(store.indexPacks()).toBe(2);
      expect(store.indexPacks()).toBe(0);
      expect((keptRows(store) as { packs: string }[]).map((r) => r.packs).sort()).toEqual([
        '\nmine-a\n',
        '\nmine-b\n',
        '\nmine-odd\n',
      ]);
      // the older HO[LO] again, now playing mine-c: what was kept is of another save
      olderSave(store, { ...a, tracks: songPlaying(['mine-c', 'keys']).tracks }, '2099-01-02T00:00:00.000Z');
      expect(await Promise.all(['mine-a', 'mine-c'].map((id) => store.namesPack(id)))).toEqual([false, true]);
      expect(store.indexPacks()).toBe(1);
      expect(await Promise.all(['mine-a', 'mine-c'].map((id) => store.namesPack(id)))).toEqual([false, true]);
    } finally {
      store.close();
    }
  });

  it('a song in the bin, saved again (from a tab that had it open), never plays a carried pack that took its id', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      const old = songPlaying(['mine-x', 'keys']);
      h.store.save(old, null, 'test');
      h.store.remove(old.id);
      const r = await h.import(one({ map: map('mine-x', { uid: UID_A }), files: { 'Keys/k.wav': tone(3000) } }));
      expect([r.status, plays(r.body)]).toEqual([201, ['mine-x-2']]);
      h.store.save(old, 0, 'studio');
      expect(await sounds(dataDir, h.store.get(old.id) as Project)).toMatchObject({
        failed: expect.stringMatching(/No instrument mine-x\/keys/),
      });
    } finally {
      await h.close();
    }
  });
});

describe('a pack’s folder taken, and a stop before it’s put in (claims)', () => {
  it('a folder a stop left taken and without a map is cleared at start, its id free again', async () => {
    const dataDir = scratch();
    const packsDir = join(dataDir, 'packs');
    const file = join(dataDir, 'f.holo');
    const body = one();
    writeFileSync(file, body);
    const zip = openZip(file);
    const contents = readSongFile(zip);
    zip.close();
    const work = join(dataDir, 'work');
    mkdirSync(work);
    const carried = await unpackCarriedPacks(file, contents.packs, work);
    // the folder taken, then a stop: no commit, no undo
    await placeCarriedPacks(carried, { packsDir, packs: new Packs(packsDir), catalog: () => false });
    expect(readdirSync(join(packsDir, 'mine-x'))).toEqual(['.holo-claim']);
    // one put in but for its mark: only the mark goes, whatever it says
    put(join(packsDir, 'mine-done', '.holo-claim'), 'not a mark');
    put(join(packsDir, 'mine-done', 'holo-pack.json'), JSON.stringify(map('mine-done')));
    const h = host(dataDir);
    try {
      expect(ids(packsDir)).toEqual(['mine-done']);
      expect(readdirSync(join(packsDir, 'mine-done'))).toEqual(['holo-pack.json']);
      const r = await h.import(body);
      expect([r.status, plays(r.body)]).toEqual([201, ['mine-x']]);
      expect(readdirSync(join(packsDir, 'mine-x')).sort()).toEqual(['holo-pack.json', 'samples']);
    } finally {
      await h.close();
    }
  });

  // (what a mark says of where its process runs, as this process sees it: Linux's)
  const proc = (path: string) => readFileSync(path, 'utf8').trim();
  const here = () => ({ boot: proc('/proc/sys/kernel/random/boot_id'), ns: readlinkSync('/proc/self/ns/pid') });
  const ticksOf = (pid: number) => {
    const stat = proc(`/proc/${pid}/stat`);
    return `ticks:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  };
  const marked = (packsDir: string, id: string, mark: unknown) =>
    put(join(packsDir, id, '.holo-claim'), typeof mark === 'string' ? mark : JSON.stringify(mark));

  it.runIf(process.platform === 'linux')(
    'a claim is live only while the process that made it runs (its id and its start alike), and a day at most',
    async () => {
      const dataDir = scratch();
      const packsDir = join(dataDir, 'packs');
      mkdirSync(packsDir, { recursive: true });
      // a process still putting a pack in place (`pnpm packs import`, say): it took its folder as this does
      const busy = join(packsDir, 'mine-busy');
      const child = spawn(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          '-e',
          `import(${JSON.stringify(resolve(import.meta.dirname, '../src/pack-import.ts'))}).then((m) => { m.claimPackFolder(${JSON.stringify(busy)}); console.log('taken'); setInterval(() => {}, 1000); })`,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      );
      try {
        await new Promise<void>((ok, fail) => {
          child.stdout?.on('data', (d) => String(d).includes('taken') && ok());
          child.on('exit', () => fail(new Error('the process that takes a folder stopped')));
        });
        const now = Date.now();
        const { boot, ns } = here();
        // the id a process that's gone had, now another running process's (this one's parent): not its claim
        marked(packsDir, 'mine-reused', { pid: process.ppid, start: 'ticks:1', boot, ns, at: now });
        // its id and its start, as an earlier format said only its id
        marked(packsDir, 'mine-bare', String(process.ppid));
        // a boot since gone
        marked(packsDir, 'mine-rebooted', {
          pid: process.ppid,
          start: ticksOf(process.ppid),
          boot: 'another',
          ns,
          at: now,
        });
        // a process this one can't see (a command on the host of a container): kept, until a day has gone
        marked(packsDir, 'mine-unseen', { pid: 1, start: 'ticks:1', boot, ns: 'pid:[1]', at: now });
        marked(packsDir, 'mine-unseen-old', { pid: 1, start: 'ticks:1', boot, ns: 'pid:[1]', at: now - 25 * 3600_000 });
        // a process still running, its start as it was: kept, until a day has gone
        marked(packsDir, 'mine-parent', { pid: process.ppid, start: ticksOf(process.ppid), boot, ns, at: now });
        marked(packsDir, 'mine-parent-old', {
          pid: process.ppid,
          start: ticksOf(process.ppid),
          boot,
          ns,
          at: now - 25 * 3600_000,
        });
        clearClaims(packsDir);
        expect(ids(packsDir)).toEqual(['mine-busy', 'mine-parent', 'mine-unseen']);
        // the process stopped before it was done: its folder is let go
        child.kill('SIGKILL');
        await new Promise((ok) => child.once('exit', ok));
        clearClaims(packsDir);
        expect(ids(packsDir)).toEqual(['mine-parent', 'mine-unseen']);
      } finally {
        child.kill('SIGKILL');
      }
    },
    30_000,
  );

  it.runIf(process.platform === 'linux')(
    'a claim this container made in a run before this one is let go (its name the same, its pid namespace new)',
    () => {
      const packsDir = join(scratch(), 'packs');
      const { boot } = here();
      const started = Date.now() - process.uptime() * 1000;
      const ago = (ms: number) => ({ pid: 1, start: 'ticks:5', boot, ns: 'pid:[4026532999]', at: started - ms });
      marked(packsDir, 'mine-last-run', { ...ago(60_000), host: hostname() });
      marked(packsDir, 'mine-other-host', { ...ago(60_000), host: 'another-computer' });
      marked(packsDir, 'mine-since', { ...ago(-1000), host: hostname() });
      // (not in a container: none of them is known to be gone)
      clearClaims(packsDir, Date.now(), false);
      expect(ids(packsDir)).toEqual(['mine-last-run', 'mine-other-host', 'mine-since']);
      clearClaims(packsDir, Date.now(), true);
      expect(ids(packsDir)).toEqual(['mine-other-host', 'mine-since']);
    },
  );

  it('a folder a stop left taken is cleared at each import too, not only at start', async () => {
    const dataDir = scratch();
    const h = host(dataDir);
    try {
      // (left since this server started, by a process that's gone)
      put(
        join(dataDir, 'packs', 'mine-x', '.holo-claim'),
        JSON.stringify({ pid: 999_999_999, start: 'ticks:1', boot: '', ns: '', at: Date.now() }),
      );
      const r = await h.import(one());
      expect([r.status, plays(r.body)]).toEqual([201, ['mine-x']]);
    } finally {
      await h.close();
    }
  });

  it('a pack the importer makes is taken the same way, its mark gone once its map is written (or its folder, if it fails)', () => {
    const dataDir = scratch();
    const packsDir = join(dataDir, 'packs');
    const src = mkdtempSync(join(dataDir, '..', 'src-'));
    put(join(src, 'Keys', 'Keys C4.wav'), tone(261.63));
    const made = importFolder(src, packsDir, { name: 'x' });
    expect(readdirSync(join(packsDir, made.id)).sort()).toEqual(['holo-pack.json', 'samples']);
    // a folder of that id taken already (by a song file's import): the next id
    put(join(packsDir, 'mine-y', '.holo-claim'), String(process.pid));
    expect(importFolder(src, packsDir, { name: 'y' }).id).toBe('mine-y-2');
    expect(() => importFolder(mkdtempSync(join(dataDir, '..', 'empty-')), packsDir, { name: 'z' })).toThrow();
    expect(ids(packsDir)).toEqual(['mine-x', 'mine-y', 'mine-y-2']);
  });
});

describe('the Library’s import of a pack', () => {
  it('takes a name or file name only as one value, and keeps what it came from in words', async () => {
    const dataDir = scratch();
    const server = await buildApp(appConfig(dataDir));
    const credit = (id: string) =>
      JSON.parse(readFileSync(join(dataDir, 'packs', id, 'holo-pack.json'), 'utf8')) as {
        credit: string;
        name: string;
      };
    try {
      const twice = await libraryImport(server, 'name=Keys&file=a.zip&file=b.zip', {
        'Keys/Keys C4.wav': tone(261.63),
      });
      expect(credit(twice.id).credit).toBe('Imported from Keys.zip.');
      const named = await libraryImport(server, 'name=A&name=B&license=x&license=y', {
        'Keys/Keys C4.wav': tone(261.63),
      });
      expect(credit(named.id).name).toBe('Imported pack');
      const long = await libraryImport(server, `name=Keys&file=${'x'.repeat(5000)}.zip%0A%3Cb%3E`, {
        'Keys/Keys C4.wav': tone(261.63),
      });
      const said = credit(long.id).credit;
      expect(said.length).toBeLessThanOrEqual(220);
      expect([...said].some((c) => c.charCodeAt(0) < 32)).toBe(false);
    } finally {
      await server.app.close();
    }
  });
});

describe('a pack from before, its names not kept everywhere, on the computer it came from', () => {
  it('its own song file finds it, and one bringing it an instrument more adds it where its files are', async () => {
    const dataDir = scratch();
    const theirs = join(dataDir, 'packs', 'mine-fx');
    const fx = instrument({ name: 'fx', title: 'FX', zones: [zone({ file: 'FX/Riser?.wav' })] });
    put(join(theirs, 'samples', 'FX', 'Riser?.wav'), tone(300));
    put(join(theirs, 'samples', 'FX', 'hit.wav'), tone(600));
    put(join(theirs, 'samples', 'FX', 'HIT.wav'), tone(700));
    const twins = instrument({
      name: 'hits',
      zones: [zone({ file: 'FX/hit.wav', lo: 0, hi: 60 }), zone({ file: 'FX/HIT.wav', lo: 61, hi: 127 })],
    });
    put(join(theirs, 'holo-pack.json'), JSON.stringify(map('mine-fx', { instruments: [fx, twins] })));
    const h = host(dataDir);
    try {
      const song = songPlaying(['mine-fx', 'fx'], ['mine-fx', 'hits']);
      h.store.save(song, null, 'test');
      const file = (await h.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song` })).rawPayload;
      const had = snapshot(theirs);
      const r = await h.import(file);
      expect([r.status, plays(r.body), r.packs, ids(join(dataDir, 'packs'))]).toEqual([
        201,
        ['mine-fx', 'mine-fx'],
        '0',
        ['mine-fx'],
      ]);
      expect(snapshot(theirs)).toEqual(had);
      // the same pack, as another computer sends it back with an instrument more (one of its files)
      const sent = JSON.parse(
        new TextDecoder().decode(
          (() => {
            const path = join(dataDir, 'sent.holo');
            writeFileSync(path, file);
            const z = openZip(path);
            try {
              const e = zipEntries(z).find((x) => x.name === 'packs/mine-fx/holo-pack.json') as {
                dataAt: number;
                compressed: number;
              };
              return z.read(e.dataAt, e.compressed);
            } finally {
              z.close();
            }
          })(),
        ),
      ) as { uid: string; instruments: { name: string; zones: { file: string }[] }[] };
      const riser = sent.instruments[0]?.zones[0]?.file as string;
      expect(riser).toMatch(/^FX\/Riser_~[0-9a-f]{8}\.wav$/);
      const more = instrument({ name: 'riser2', zones: [zone({ file: riser, gain: -6 })] });
      const back = await h.import(
        fileOf({
          song: songPlaying(['mine-fx', 'riser2']),
          packs: [
            {
              id: 'mine-fx',
              map: map('mine-fx', { uid: sent.uid, instruments: [more] }),
              files: { [riser]: tone(300) },
            },
          ],
        }),
      );
      expect([back.status, plays(back.body)]).toEqual([201, ['mine-fx']]);
      const kept = JSON.parse(readFileSync(join(theirs, 'holo-pack.json'), 'utf8')) as {
        instruments: { name: string; zones: { file: string }[] }[];
      };
      // added naming the file where it is here: nothing new on disk but the map
      expect(kept.instruments.map((i) => [i.name, i.zones[0]?.file])).toEqual([
        ['fx', 'FX/Riser?.wav'],
        ['hits', 'FX/hit.wav'],
        ['riser2', 'FX/Riser?.wav'],
      ]);
      expect(Object.keys(snapshot(theirs)).sort()).toEqual(Object.keys(had).sort());
      expect((await sounds(dataDir, back.body)).loudest).toBeGreaterThan(0.01);
    } finally {
      await h.close();
    }
  });
});

describe('names longer than a computer keeps', () => {
  it('a part past 255 bytes is refused as one not every computer keeps, never taken and then failed as damaged', async () => {
    const h = host(scratch());
    try {
      const long = `Keys/${'鍵'.repeat(100)}.wav`;
      const r = await h.import(
        one({
          map: map('mine-x', { instruments: [instrument({ zones: [zone({ file: long })] })] }),
          files: { [long]: tone(200) },
        }),
      );
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/every computer can keep/);
    } finally {
      await h.close();
    }
  });

  it('a path too long for this computer, where the data folder is, is said so', async () => {
    const base = scratch();
    // a data folder deep enough that a sample's whole path is past what Linux takes (4096 bytes)
    let deep = base;
    for (let i = 0; i < 15; i++) deep = join(deep, `${'d'.repeat(240)}${i}`);
    mkdirSync(deep, { recursive: true });
    const store = new Store(join(base, 'db'));
    const app = Fastify();
    app.addContentTypeParser('application/zip', (_r, payload, done) => done(null, payload));
    songFileRoutes(app, {
      store,
      dataDir: deep,
      audioDir: (id) => join(deep, 'audio', id),
      version: 'test',
      packs: new Packs(join(deep, 'packs')),
      catalog: () => false,
      free: () => 1e12,
    });
    try {
      const rel = `${'k'.repeat(200)}/${'e'.repeat(200)}/${'y'.repeat(200)}/k.wav`;
      const res = await app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: one({
          map: map('mine-x', { instruments: [instrument({ zones: [zone({ file: rel })] })] }),
          files: { [rel]: tone(200) },
        }),
      });
      expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([
        400,
        expect.stringMatching(/name too long for this computer/),
      ]);
    } finally {
      await app.close();
      store.close();
    }
  });
});

describe('which pack it is: no two packs here share a uid', () => {
  /** A pack of your own as an import before there were uids left it: one instrument on one sample. */
  const legacy = (dataDir: string, hz: number) => {
    const dir = join(dataDir, 'packs', 'mine-pad');
    put(join(dir, 'samples', 'Pad', 'Pad C3.wav'), tone(hz, 1));
    put(
      join(dir, 'holo-pack.json'),
      JSON.stringify(
        map('mine-pad', {
          name: 'Pad',
          instruments: [instrument({ name: 'pad', zones: [zone({ file: 'Pad/Pad C3.wav' })] })],
        }),
      ),
    );
    return dir;
  };
  const uidOf = (dir: string) =>
    (JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8')) as { uid?: string }).uid;

  it('a pack made before uids is given one from its files’ bytes: two that differ only in how they sound are two', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const a = legacy(aDir, 130.81);
    const b = legacy(bDir, 523.25);
    expect(statSync(join(a, 'samples', 'Pad', 'Pad C3.wav')).size).toBe(
      statSync(join(b, 'samples', 'Pad', 'Pad C3.wav')).size,
    );
    const ua = await ensureOwnUid(join(aDir, 'packs'), 'mine-pad');
    const ub = await ensureOwnUid(join(bDir, 'packs'), 'mine-pad');
    expect(ua).not.toBe(ub);
    // and a copy of A's, made before it had one, the same as A's
    const copy = scratch();
    legacy(copy, 130.81);
    expect(await ensureOwnUid(join(copy, 'packs'), 'mine-pad')).toBe(ua);
    const ah = host(aDir);
    const bh = host(bDir);
    try {
      const song = songPlaying(['mine-pad', 'pad']);
      ah.store.save(song, null, 'test');
      const r = await bh.import(
        (await ah.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song` })).rawPayload,
      );
      expect([r.status, plays(r.body)]).toEqual([201, ['mine-pad-2']]);
      expect([uidOf(join(bDir, 'packs', 'mine-pad')), uidOf(join(bDir, 'packs', 'mine-pad-2'))]).toEqual([ub, ua]);
    } finally {
      await ah.close();
      await bh.close();
    }
  });

  it('a carried uid another pack here has: installed beside it under one after it; the same file again finds that one, and so does a later song from there', async () => {
    const dataDir = scratch();
    const U = 'c'.repeat(32);
    const theirs = packHere(dataDir, 'mine-x', map('mine-x', { uid: U }), { 'Keys/k.wav': tone(261.63) });
    const had = snapshot(theirs);
    const h = host(dataDir);
    try {
      // a file that says it's that pack (the uid read from a song file the owner shared), other sounds
      const file = one({ map: map('mine-x', { uid: U }), files: { 'Keys/k.wav': tone(3000) } });
      const first = await h.import(file);
      expect([first.status, plays(first.body), first.packs]).toEqual([201, ['mine-x-2'], '1']);
      expect(uidOf(join(dataDir, 'packs', 'mine-x-2'))).toBe(uidAgain(U));
      const again = await h.import(file);
      expect([again.status, plays(again.body), again.packs]).toEqual([201, ['mine-x-2'], '0']);
      const later = await h.import(
        fileOf({
          song: songPlaying(['mine-x', 'keys'], ['mine-x', 'bell']),
          packs: [
            {
              id: 'mine-x',
              map: map('mine-x', {
                uid: U,
                instruments: [instrument(), instrument({ name: 'bell', zones: [zone({ file: 'Bell/b.wav' })] })],
              }),
              files: { 'Keys/k.wav': tone(3000), 'Bell/b.wav': tone(1046.5) },
            },
          ],
        }),
      );
      expect([later.status, plays(later.body)]).toEqual([201, ['mine-x-2', 'mine-x-2']]);
      expect(ids(join(dataDir, 'packs'))).toEqual(['mine-x', 'mine-x-2']);
      expect(snapshot(theirs)).toEqual(had);
      expect(sharedUids([join(dataDir, '..')])).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    'a pack whose folder can’t be written still goes into a song file: its uid worked out and carried, the same each time, its map as it was',
    async () => {
      const dataDir = scratch();
      const dir = packHere(dataDir, 'mine-ro', map('mine-ro'), { 'Keys/k.wav': tone(261.63) });
      const had = readFileSync(join(dir, 'holo-pack.json'), 'utf8');
      chmodSync(join(dir, 'holo-pack.json'), 0o444);
      chmodSync(dir, 0o555);
      const h = host(dataDir);
      try {
        const song = songPlaying(['mine-ro', 'keys']);
        h.store.save(song, null, 'test');
        const check = await h.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song/check` });
        expect([check.statusCode, check.json()]).toEqual([200, expect.objectContaining({ packs: 1 })]);
        const carried: string[] = [];
        for (let i = 0; i < 2; i++) {
          const res = await h.app.inject({ method: 'GET', url: `/api/projects/${song.id}/song` });
          expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
          carried.push(/"uid":"([0-9a-f]{32})"/.exec(res.rawPayload.toString('latin1'))?.[1] ?? '');
        }
        expect(carried[0]).toMatch(/^[0-9a-f]{32}$/);
        expect(carried[1]).toBe(carried[0]);
        expect(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).toBe(had);
      } finally {
        chmodSync(dir, 0o755);
        chmodSync(join(dir, 'holo-pack.json'), 0o644);
        await h.close();
      }
    },
  );
});

describe('which pack it is, when many say one uid; a pack HO[LO] can’t write', () => {
  it('eighteen packs saying one uid, each sounding otherwise: never two share one', async () => {
    const dataDir = scratch();
    const U = 'd'.repeat(32);
    packHere(dataDir, 'mine-x', map('mine-x', { uid: U }), { 'Keys/k.wav': tone(200) });
    const h = host(dataDir);
    try {
      for (let i = 0; i < 18; i++)
        expect(
          (await h.import(one({ map: map('mine-x', { uid: U }), files: { 'Keys/k.wav': tone(300 + i * 50) } }))).status,
        ).toBe(201);
      expect(ids(join(dataDir, 'packs'))).toHaveLength(19);
      expect(sharedUids([join(dataDir, '..')])).toEqual([]);
    } finally {
      await h.close();
    }
  }, 120_000);

  it.skipIf(process.getuid?.() === 0)(
    'a pack HO[LO] can only read isn’t added to: a copy goes in, the pack as it was',
    async () => {
      const dataDir = scratch();
      const dir = packHere(dataDir, 'mine-ro', map('mine-ro'), { 'Keys/k.wav': tone(261.63) });
      const had = snapshot(dir);
      for (const d of [join(dir, 'samples', 'Keys'), join(dir, 'samples'), dir]) chmodSync(d, 0o555);
      chmodSync(join(dir, 'holo-pack.json'), 0o444);
      const h = host(dataDir);
      try {
        // the same pack (its keys as here), one instrument more
        const carried = map('mine-ro', {
          instruments: [instrument(), instrument({ name: 'lead', zones: [zone({ file: 'Lead/l.wav' })] })],
        });
        const r = await h.import(
          fileOf({
            song: songPlaying(['mine-ro', 'keys'], ['mine-ro', 'lead']),
            packs: [{ id: 'mine-ro', map: carried, files: { 'Keys/k.wav': tone(261.63), 'Lead/l.wav': tone(440) } }],
          }),
        );
        expect([r.status, plays(r.body)]).toEqual([201, ['mine-ro-2', 'mine-ro-2']]);
        expect(snapshot(dir)).toEqual(had);
        expect((await sounds(dataDir, r.body)).loudest).toBeGreaterThan(0.01);
      } finally {
        for (const d of [dir, join(dir, 'samples'), join(dir, 'samples', 'Keys')]) chmodSync(d, 0o755);
        chmodSync(join(dir, 'holo-pack.json'), 0o644);
        await h.close();
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'a pack that can’t be written midway is put back as it was, and said so',
    async () => {
      const dataDir = scratch();
      const packsDir = join(dataDir, 'packs');
      const dir = packHere(dataDir, 'mine-x', map('mine-x', { uid: UID_A }), { 'Keys/k.wav': tone(261.63) });
      const had = snapshot(dir);
      const file = join(dataDir, 'f.holo');
      writeFileSync(
        file,
        one({
          map: map('mine-x', {
            uid: UID_A,
            instruments: [instrument(), instrument({ name: 'lead', zones: [zone({ file: 'Lead/l.wav' })] })],
          }),
          files: { 'Keys/k.wav': tone(261.63), 'Lead/l.wav': tone(440) },
          song: songPlaying(['mine-x', 'keys'], ['mine-x', 'lead']),
        }),
      );
      const zip = openZip(file);
      const contents = readSongFile(zip);
      zip.close();
      mkdirSync(join(dataDir, 'work'));
      const carried = await unpackCarriedPacks(file, contents.packs, join(dataDir, 'work'));
      const placing = await placeCarriedPacks(carried, { packsDir, packs: new Packs(packsDir), catalog: () => false });
      expect(placing.renamed.size).toBe(0);
      // its folder made read-only after it was found writable: its new file goes in, then its map can't be
      chmodSync(dir, 0o555);
      try {
        await expect(placing.commit()).rejects.toMatchObject({
          status: 409,
          message: expect.stringMatching(/couldn’t be written/),
        });
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(snapshot(dir)).toEqual(had);
    },
  );
});

describe('a Drum Replacer kit written with space before it', () => {
  it('is the pack the engine plays: named, found in the text and among the songs here, and renamed; a response is as written', async () => {
    const song = songPlaying();
    song.master.inserts.push({ ...newPlugin('replacer'), settings: { kit: ' mine-x/Kit' } });
    const shimmer = newPlugin('shimmer');
    shimmer.settings = { ir: ' mine-hall/Hall' };
    song.master.inserts.push(shimmer);
    expect(songKits(song)).toEqual(['mine-x/Kit']);
    expect([...packIdsNamed(song)]).toEqual(['mine-x', ' mine-hall']);
    const doc = JSON.stringify(song);
    expect([...packsInText(doc)].sort()).toEqual([' mine-hall', 'mine-x']);
    expect([namesInText(doc, 'mine-x'), namesInText(doc, 'mine-hall'), namesInText(doc, ' mine-hall')]).toEqual([
      true,
      false,
      true,
    ]);
    const renamed = withPackIds(song, new Map([['mine-x', 'mine-x-2']]));
    expect(songKits(renamed)).toEqual(['mine-x-2/Kit']);
    const store = new Store(scratch());
    try {
      store.save(song, null, 'test');
      expect(await store.namesPack('mine-x')).toBe(true);
      // (one not kept yet: looked through as text)
      store.database.exec('DELETE FROM song_packs');
      expect(await store.namesPack('mine-x')).toBe(true);
    } finally {
      store.close();
    }
  });

  it('carried, installed under another id, the song made to name that', async () => {
    const dataDir = scratch();
    packHere(dataDir, 'mine-k', map('mine-k', { uid: UID_B, instruments: [instrument({ name: 'Kit' })] }), {
      'Keys/k.wav': tone(100),
    });
    const song = songPlaying();
    song.master.inserts.push({ ...newPlugin('replacer'), settings: { kit: ' mine-k/Kit' } });
    const h = host(dataDir);
    try {
      const r = await h.import(
        fileOf({
          song,
          packs: [
            {
              id: 'mine-k',
              map: map('mine-k', { uid: UID_A, instruments: [instrument({ name: 'Kit' })] }),
              files: { 'Keys/k.wav': tone(200) },
            },
          ],
        }),
      );
      expect(r.status).toBe(201);
      expect(songKits(r.body)).toEqual(['mine-k-2/Kit']);
    } finally {
      await h.close();
    }
  });

  it('every id packRefs finds, whatever it holds, the text finds too, and the store (2000 songs)', async () => {
    let seed = 11;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const CH = [
      'm',
      'i',
      'n',
      'e',
      '-',
      'x',
      '"',
      '\\',
      '/',
      '\n',
      '\u0001',
      'é',
      '\ud800',
      '\udc00',
      '😀',
      ':',
      ' ',
      '\t',
      '0',
      '{',
      '}',
      ',',
    ];
    const randomId = () =>
      Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => CH[Math.floor(rnd() * CH.length)]).join('');
    const misses: string[] = [];
    const store = new Store(scratch());
    try {
      for (let t = 0; t < 2000; t++) {
        const song = songPlaying([randomId(), 'keys']);
        const track = song.tracks[0] as Project['tracks'][number];
        track.articulations = [
          { id: 'a', name: 'A', instrument: { type: 'performance', pack: randomId(), name: 'p' } },
        ];
        track.channel.inserts.push({
          ...newPlugin('replacer'),
          settings: { kit: `${randomId().replace(/\//g, '')}/Kit` },
        });
        const space = newPlugin('shimmer');
        space.settings = { [`ir${Math.floor(rnd() * 3) || ''}`]: `${randomId().replace(/\//g, '')}/Hall` };
        song.master.inserts.push(space);
        const doc = JSON.stringify(song);
        const found = packsInText(doc);
        for (const id of packIdsNamed(song)) {
          if (!found.has(id)) misses.push(`text: ${JSON.stringify(id)}`);
          if (!namesInText(doc, id)) misses.push(`namesInText: ${JSON.stringify(id)}`);
        }
        if (t < 300) {
          store.save(song, null, 'test');
          for (const id of packIdsNamed(song))
            if (!(await store.namesPack(id))) misses.push(`namesPack: ${JSON.stringify(id)}`);
        }
      }
    } finally {
      store.close();
    }
    expect(misses.slice(0, 5)).toEqual([]);
  }, 60_000);
});

describe('what a stop cut short leaves', () => {
  it('a copy beside the packs, on its way in, is removed at start: only one of the name a move gives it, only there', async () => {
    const dataDir = scratch();
    const packsDir = join(dataDir, 'packs');
    const leftover = join(packsDir, '.moving-0123456789ab');
    const kept = [
      join(packsDir, '.moving-x'),
      join(packsDir, '.moving-0123456789abc'),
      join(packsDir, 'mine-x', '.moving-0123456789ab'),
      join(dataDir, '.moving-0123456789ab'),
    ];
    for (const d of [leftover, ...kept]) put(join(d, 'f'), 'x');
    await host(dataDir).close();
    expect(existsSync(leftover)).toBe(false);
    for (const d of kept) expect(existsSync(join(d, 'f')), d).toBe(true);
  });
});
