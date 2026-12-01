/**
 * What a song file's packs do to the library they come into: never change what's there or what its songs
 * play, never take an id that isn't one of your own's or that something here names, one import at a time;
 * what a map may hold, checked as the engine and the studio read it; and a file HO[LO] writes is one it
 * reads, within the same limits.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { encodeWav } from '@holo/engine';
import { PackMaps } from '@holo/music';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { importFolder } from '../src/pack-import.ts';
import { refreshMaps, useShippedMaps } from '../src/pack-install.ts';
import { Packs } from '../src/packs.ts';
import { SONG_FILE_LIMITS, type SongFileLimits, songFileRoutes } from '../src/song-file.ts';
import { moveInto } from '../src/song-file-shared.ts';
import { ownPackId, stageCarriedPacks } from '../src/song-packs.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
  useShippedMaps(undefined);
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

  it('isn’t the same pack with another name, credit or license (neither having a uid), nor another uid', async () => {
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      [
        { name: 'Imported pack', license: 'Mine' },
        { name: 'Imported pack', license: 'CC BY-NC 4.0' },
      ],
      [{ credit: 'Me' }, { credit: 'Someone else' }],
      [{ name: 'Strings' }, { name: 'Brass' }],
      // the same name, credit and license, but two packs: their uids say so
      [{ uid: UID_A }, { uid: UID_B }],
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
        expect(plays(r.body)).toEqual(['mine-x-2']);
        expect(snapshot(theirs)).toEqual(had);
      } finally {
        await h.close();
      }
    }
  });

  it('is the same pack with the same uid, whatever its name; or, where either has none, the same name, credit and license', async () => {
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      [
        { uid: UID_A, name: 'Old name' },
        { uid: UID_A, name: 'New name' },
      ],
      [{ name: 'X' }, { uid: UID_A, name: 'X' }],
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
      const h = host(dataDir);
      try {
        const r = await h.import(
          one({
            map: map('mine-x', { ...carried, instruments: [instrument({ name: 'piano' })] }),
            song: songPlaying(['mine-x', 'piano']),
          }),
        );
        expect(r.status).toBe(201);
        expect(plays(r.body)).toEqual(['mine-x']);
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
  });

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
    map: map(id, { instruments: [instrument({ zones: [zone({ gain })] })] }),
    files: { 'Keys/k.wav': tone(hz) },
  });

  it('that bring different instruments of one name into one pack: the second goes to another id', async () => {
    const dataDir = scratch();
    packHere(
      dataDir,
      'mine-x',
      map('mine-x', { instruments: [instrument({ name: 'other', zones: [zone({ file: 'Other/o.wav' })] })] }),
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
    const placing = await stageCarriedPacks(
      join(dir, 'f'),
      [{ id: 'mine-gone', map: map('mine-gone', { instruments: [] }) as never, files: new Map() }],
      { work: join(dir, 'work'), packsDir: join(dir, 'packs'), packs, catalog: () => false },
    );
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
      [z({ gain: 1e300 }), /zone 1: its gain isn’t a number from -120 to 72/],
      [z({ root: 1000 }), /zone 1: its root isn’t a number/],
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
  });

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
  });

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
