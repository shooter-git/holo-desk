/**
 * Which files a pack's are, as a device asks for them: a pinned pack's by their pinned sha256 (the map it
 * was installed from, the lock's or an older one's), any other's by its install record. Neither depends
 * on where the folder is or when its files were written; an address that isn't the pack's now is
 * refused, and open studios are told when the packs change.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { manifestOf, PackMaps, type PinnedPack } from '@holo/music';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { importFolder } from '../src/pack-import.ts';
import { installedPinnedFiles, useShippedMaps } from '../src/pack-install.ts';
import { Packs } from '../src/packs.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
  useShippedMaps(undefined);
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
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const zone = (file: string) => ({
  file,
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
});
const instrument = (name: string, file: string) => ({
  name,
  title: name,
  category: 'Keys',
  release: 0.3,
  attack: 0,
  oneShot: false,
  velocityRange: 1,
  zones: [zone(file)],
});

/** A pack of your own in the data folder, as an import writes it (or, `uid: false`, as one from before uids). */
function own(dataDir: string, id: string, bytes: string, o: { uid?: boolean } = {}) {
  const dir = join(dataDir, 'packs', id);
  mkdirSync(join(dir, 'samples', 'Keys'), { recursive: true });
  writeFileSync(join(dir, 'samples', 'Keys', 'k.wav'), bytes);
  writeFileSync(
    join(dir, 'holo-pack.json'),
    JSON.stringify({
      format: 'holo-pack',
      version: 1,
      id,
      ...(o.uid !== false ? { uid: sha(`${id}${bytes}${Math.random()}`).slice(0, 32) } : {}),
      name: 'X',
      license: '',
      credit: '',
      source: { kind: 'imported', from: 'x' },
      root: 'samples',
      instruments: [instrument('keys', 'Keys/k.wav')],
    }),
  );
  return dir;
}

/** A pinned pack's map (each file's sha256), as the maps folder keeps it under its hash. */
function pinnedMap(
  id: string,
  files: Record<string, string>,
  commit = 'a'.repeat(40),
): { pack: PinnedPack; text: string; hash: string } {
  const instruments = Object.keys(files).map((f, i) => instrument(`i${i}`, f));
  const pack = {
    id,
    name: id,
    license: '',
    credit: '',
    // (other files are another commit: a pinned pack's source says where its files came from)
    source: { kind: 'git', url: 'https://example.com/r', commit },
    root: 'samples',
    instruments,
    files: Object.fromEntries(Object.entries(files).map(([f, b]) => [f, sha(b)])),
  } as unknown as PinnedPack;
  const text = JSON.stringify(pack);
  return { pack, text, hash: sha(text) };
}
/** It installed in the data folder (as installPack writes it, its `files` on disk), its maps kept, the lock pinning `lockAt`. */
function installPinned(
  dataDir: string,
  installed: ReturnType<typeof pinnedMap>,
  files: Record<string, string>,
  lockAt = installed,
) {
  const dir = join(dataDir, 'packs', installed.pack.id);
  for (const [f, b] of Object.entries(files)) {
    mkdirSync(join(dir, 'samples', f, '..'), { recursive: true });
    writeFileSync(join(dir, 'samples', f), b);
  }
  writeFileSync(join(dir, 'holo-pack.json'), `${JSON.stringify(manifestOf(installed.pack))}\n`);
  const maps = join(dataDir, 'pack-maps');
  mkdirSync(maps, { recursive: true });
  for (const m of [installed, lockAt]) writeFileSync(join(maps, `${m.hash}.json`), m.text);
  useShippedMaps(
    new PackMaps(
      {
        format: 'holo-packs-lock',
        version: 1,
        repo: 'o/r',
        commit: '0'.repeat(40),
        packs: { [installed.pack.id]: lockAt.hash },
      },
      maps,
    ),
  );
  return dir;
}
const pinnedLibrary = (dataDir: string) =>
  new Packs(join(dataDir, 'packs'), { pinned: () => true, pinnedFiles: installedPinnedFiles });

/** A uid written into a pack of your own's map that has none (as the own packs' helper does). */
const writeUid = (_id: string, dir: string) => {
  const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
  map.uid = sha(dir).slice(0, 32);
  writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify(map));
  return map.uid as string;
};

describe('a pack of your own’s install', () => {
  it('is its uid: the same after a restart, a copy of the data folder, a file touched; one made for a pack without', () => {
    const dataDir = scratch();
    own(dataDir, 'mine-old', 'OLD', { uid: false });
    const dir = own(dataDir, 'mine-x', 'X');
    const uid = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).uid as string;
    const first = new Packs(join(dataDir, 'packs'), { ownUid: writeUid }).stampOf('mine-x');
    expect(first?.v).toBe(uid);
    // a pack from before uids: one made for it, in its own map
    const old = new Packs(join(dataDir, 'packs'), { ownUid: writeUid }).stampOf('mine-old');
    expect(old?.v).toBe(JSON.parse(readFileSync(join(dataDir, 'packs', 'mine-old', 'holo-pack.json'), 'utf8')).uid);
    // a file's time changed, a restart, the whole data folder copied elsewhere: the same
    utimesSync(join(dir, 'samples', 'Keys', 'k.wav'), new Date(2000, 0, 1), new Date(2000, 0, 1));
    expect(new Packs(join(dataDir, 'packs')).stampOf('mine-x')).toEqual(first);
    const copy = `${dataDir}-copy`;
    cpSync(dataDir, copy, { recursive: true });
    made.push(copy);
    expect(new Packs(join(copy, 'packs')).stampOf('mine-x')).toEqual(first);
    expect(new Packs(join(copy, 'packs')).stampOf('mine-old')).toEqual(old);
  });

  it('without a uid that can be written, is its map’s: the same through a copy, nothing written to the pack', () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-old', 'OLD', { uid: false });
    const before = readFileSync(join(dir, 'holo-pack.json'), 'utf8');
    const got = new Packs(join(dataDir, 'packs')).stampOf('mine-old');
    expect(got?.v).toMatch(/^[0-9a-f]{16}$/);
    expect(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).toBe(before);
    const copy = `${dataDir}-copy`;
    cpSync(dataDir, copy, { recursive: true });
    made.push(copy);
    expect(new Packs(join(copy, 'packs')).stampOf('mine-old')).toEqual(got);
  });

  it('is another once the pack is removed and another imported under its id', () => {
    const dataDir = scratch();
    const src = mkdtempSync(join(dataDir, '..', 'src-'));
    mkdirSync(join(src, 'Keys'), { recursive: true });
    writeFileSync(join(src, 'Keys', 'Keys C4.wav'), 'A');
    const a = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    const first = new Packs(join(dataDir, 'packs')).stampOf(a.id);
    expect(first?.v).toBe(a.uid);
    rmSync(join(dataDir, 'packs', a.id), { recursive: true });
    const b = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    expect(b.id).toBe(a.id);
    const second = new Packs(join(dataDir, 'packs')).stampOf(b.id);
    expect(second?.v).not.toBe(first?.v);
    expect(second?.stamp).not.toBe(first?.stamp);
  });
});

describe('a pinned pack’s files', () => {
  it('are known by their pinned sha256: the lock’s map, or the older one it was installed from', () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A1', 'Keys/b.wav': 'B1' };
    const older = pinnedMap('pinned-x', files);
    const newer = pinnedMap('pinned-x', { 'Keys/a.wav': 'A2', 'Keys/b.wav': 'B1' }, 'b'.repeat(40));
    // installed from the older map; the lock now pins the newer (not installed again since)
    installPinned(dataDir, older, files, newer);
    const lib = pinnedLibrary(dataDir);
    expect(lib.stampOf('pinned-x')).toMatchObject({ hashed: true });
    expect(lib.stampOf('pinned-x')?.v).toBeUndefined();
    expect(lib.hashOf('pinned-x', 'Keys/a.wav')).toBe(sha('A1'));
    // installed again from the newer: a's address another, b's the same
    const again = scratch();
    installPinned(again, newer, { 'Keys/a.wav': 'A2', 'Keys/b.wav': 'B1' });
    const now = pinnedLibrary(again);
    expect(now.hashOf('pinned-x', 'Keys/a.wav')).toBe(sha('A2'));
    expect(now.hashOf('pinned-x', 'Keys/b.wav')).toBe(lib.hashOf('pinned-x', 'Keys/b.wav'));
    expect(now.instrumentHashes('pinned-x', 'i1')).toEqual({ 'Keys/b.wav': sha('B1') });
  });

  it('keep their addresses through a copy of the data folder, and a map brought up to date with fewer files', () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A', 'Keys/b.wav': 'B' };
    const first = pinnedMap('pinned-x', files);
    installPinned(dataDir, first, files);
    const before = pinnedLibrary(dataDir).hashOf('pinned-x', 'Keys/a.wav');
    const copy = `${dataDir}-copy`;
    cpSync(dataDir, copy, { recursive: true });
    made.push(copy);
    useShippedMaps(
      new PackMaps(
        {
          format: 'holo-packs-lock',
          version: 1,
          repo: 'o/r',
          commit: '0'.repeat(40),
          packs: { 'pinned-x': first.hash },
        },
        join(copy, 'pack-maps'),
      ),
    );
    expect(pinnedLibrary(copy).hashOf('pinned-x', 'Keys/a.wav')).toBe(before);
    // the lock's map now drops b (refreshMaps: the same files, a new map)
    const fewer = pinnedMap('pinned-x', { 'Keys/a.wav': 'A' });
    installPinned(copy, fewer, files);
    expect(pinnedLibrary(copy).hashOf('pinned-x', 'Keys/a.wav')).toBe(before);
  });

  it('fall back to their map’s hash when no pinned map of theirs is here (nothing written to the pack)', () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A' };
    const m = pinnedMap('pinned-x', files);
    installPinned(dataDir, m, files);
    rmSync(join(dataDir, 'pack-maps'), { recursive: true });
    useShippedMaps(
      new PackMaps(
        {
          format: 'holo-packs-lock',
          version: 1,
          repo: 'o/r',
          commit: '0'.repeat(40),
          packs: { 'pinned-x': 'f'.repeat(64) },
        },
        join(dataDir, 'pack-maps'),
      ),
    );
    const got = pinnedLibrary(dataDir).stampOf('pinned-x');
    expect(got?.hashed).toBeUndefined();
    expect(got?.v).toMatch(/^[0-9a-f]{16}$/);
    expect(readdirSync(join(dataDir, 'packs', 'pinned-x')).sort()).toEqual(['holo-pack.json', 'samples']);
  });
});

describe('a pack’s files, as the server gives them', () => {
  it('kept for good at their address; another install’s or another file’s refused (409); a plain one checked each time', async () => {
    const dataDir = scratch();
    own(dataDir, 'mine-x', 'OLD-INSTALL-BYTES');
    const files = { 'Keys/a.wav': 'A', 'Keys/wrong.wav': 'NOT-THE-PINNED-BYTES' };
    installPinned(dataDir, pinnedMap('pinned-x', { 'Keys/a.wav': 'A', 'Keys/wrong.wav': 'W' }), files);
    const server = await buildApp(config(dataDir));
    try {
      const get = (url: string) => server.app.inject({ method: 'GET', url });
      const listed = (await get('/api/packs')).json() as { id: string; v?: string; hashed?: boolean }[];
      const mine = listed.find((p) => p.id === 'mine-x');
      expect(listed.find((p) => p.id === 'pinned-x')).toMatchObject({ hashed: true });
      const inst = (await get('/api/packs/pinned-x/instruments/i0')).json() as { hashes: Record<string, string> };
      expect(inst.hashes).toEqual({ 'Keys/a.wav': sha('A') });
      const ok = await get(`/packs/pinned-x/files/Keys/a.wav?h=${sha('A')}`);
      expect([ok.statusCode, ok.headers['cache-control'], ok.headers['holo-pack-stamp']]).toEqual([
        200,
        'public, max-age=31536000, immutable',
        sha('A'),
      ]);
      expect((await get(`/packs/pinned-x/files/Keys/a.wav?h=${sha('B')}`)).statusCode).toBe(409);
      // a file whose bytes aren't its pinned sha256's (installed from a folder of other files): not kept for good
      const wrong = await get(`/packs/pinned-x/files/Keys/wrong.wav?h=${sha('W')}`);
      expect([wrong.statusCode, wrong.headers['cache-control'], wrong.headers['holo-pack-stamp']]).toEqual([
        200,
        'no-cache',
        sha('NOT-THE-PINNED-BYTES'),
      ]);
      const v = await get(`/packs/mine-x/files/Keys/k.wav?v=${mine?.v}`);
      expect([v.statusCode, v.headers['cache-control'], v.headers['holo-pack-stamp']]).toEqual([
        200,
        'public, max-age=31536000, immutable',
        mine?.v,
      ]);
      expect((await get('/packs/mine-x/files/Keys/k.wav')).headers['cache-control']).toBe('no-cache');
      // asked with the tag a device kept it with (from before files were kept by install): no bytes, its install said
      const tag = (await get('/packs/mine-x/files/Keys/k.wav')).headers.etag as string;
      const same = await server.app.inject({
        method: 'GET',
        url: `/packs/mine-x/files/Keys/k.wav?v=${mine?.v}`,
        headers: { 'if-none-match': tag },
      });
      expect([same.statusCode, same.headers['holo-pack-stamp'], same.body]).toEqual([304, mine?.v, '']);
      // removed, another imported under its id, the library read again: the old install's address refused
      const told = vi.spyOn(server.services.live, 'tell');
      rmSync(join(dataDir, 'packs', 'mine-x'), { recursive: true });
      own(dataDir, 'mine-x', 'NEW-INSTALL-BYTES');
      await server.app.inject({ method: 'POST', url: '/api/packs/rescan' });
      // (every open studio told)
      expect(told).toHaveBeenCalledWith({ type: 'packs' });
      const old = await get(`/packs/mine-x/files/Keys/k.wav?v=${mine?.v}`);
      expect(old.statusCode).toBe(409);
      expect(old.body).not.toContain('NEW-INSTALL-BYTES');
    } finally {
      await server.app.close();
    }
  });
});
