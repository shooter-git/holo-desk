/**
 * Which files a pack's are, as a device asks for them: by their sha256, a pinned pack's as the map it was
 * installed from says them (the lock's or an older one's), any other's as their bytes are (worked out
 * once, kept while the file is the one it was). Neither depends on where the folder is, when its files
 * were written or what the pack's map says it is; an address that isn't the file's now is refused, and
 * open studios are told when the packs change.
 */
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { manifestOf, PackMaps, type PinnedPack } from '@holo/music';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { FileHashes } from '../src/file-hashes.ts';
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

/** A pack of your own in the data folder, as an import writes it (or, `uid: false`, as one from before uids; or with the uid given). */
function own(dataDir: string, id: string, bytes: string, o: { uid?: boolean | string } = {}) {
  const dir = join(dataDir, 'packs', id);
  mkdirSync(join(dir, 'samples', 'Keys'), { recursive: true });
  writeFileSync(join(dir, 'samples', 'Keys', 'k.wav'), bytes);
  writeFileSync(
    join(dir, 'holo-pack.json'),
    JSON.stringify({
      format: 'holo-pack',
      version: 1,
      id,
      ...(typeof o.uid === 'string'
        ? { uid: o.uid }
        : o.uid !== false
          ? { uid: sha(`${id}${bytes}${Math.random()}`).slice(0, 32) }
          : {}),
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

const K = join('samples', 'Keys', 'k.wav');

describe('a pack of your own’s files', () => {
  it('are known by their bytes: the same after a restart, a file touched, a copy of the data folder; nothing written to the pack', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-old', 'OLD', { uid: false });
    const before = readFileSync(join(dir, 'holo-pack.json'), 'utf8');
    const kept = join(dataDir, 'pack-hashes.json');
    // (read a while after it was written: a file just written is read again each time)
    const later = () => Date.now() + 10_000;
    const hashes = new FileHashes(kept, { now: later });
    const lib = new Packs(join(dataDir, 'packs'), { fileHashes: hashes });
    expect(await lib.instrumentHashes('mine-old', 'keys')).toEqual({ 'Keys/k.wav': sha('OLD') });
    expect(lib.stampOf('mine-old')).toEqual({ stamp: expect.stringMatching(/^[0-9a-f]{16}$/) });
    // (no uid made for it, nothing beside its files)
    expect(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(['holo-pack.json', 'samples']);
    // kept between starts: known without reading it again
    hashes.save();
    expect(new FileHashes(kept).known(join(dir, K))).toBe(sha('OLD'));
    // one just written isn't kept (it could be written again unseen in the same tick of the file system's clock)
    const now = new FileHashes(null);
    await now.of(join(dir, K));
    expect(now.known(join(dir, K))).toBeNull();
    // its time changed: read again, the same address
    utimesSync(join(dir, K), new Date(2000, 0, 1), new Date(2000, 0, 1));
    expect(new FileHashes(kept).known(join(dir, K))).toBeNull();
    expect(await new Packs(join(dataDir, 'packs')).fileHash('mine-old', 'Keys/k.wav')).toBe(sha('OLD'));
    const copy = `${dataDir}-copy`;
    cpSync(dataDir, copy, { recursive: true });
    made.push(copy);
    const there = new Packs(join(copy, 'packs'), { fileHashes: new FileHashes(join(copy, 'pack-hashes.json')) });
    expect(await there.fileHash('mine-old', 'Keys/k.wav')).toBe(sha('OLD'));
    expect(there.stampOf('mine-old')).toEqual(lib.stampOf('mine-old'));
  });

  it('are other addresses once other bytes are there, whatever the pack’s id, map, uid and sizes say', async () => {
    const dataDir = scratch();
    // two packs from before uids alike in all but their bytes, both given one uid (as a uid worked out from
    // the id, the map and the sizes would be): one put in place of the other
    const uid = 'c'.repeat(32);
    const dir = own(dataDir, 'mine-x', 'AAAA', { uid });
    const map = readFileSync(join(dir, 'holo-pack.json'), 'utf8');
    // (each read as if a while after the file was written: what's read is kept)
    const hashes = new FileHashes(join(dataDir, 'pack-hashes.json'), { now: () => Date.now() + 10_000 });
    const first = new Packs(join(dataDir, 'packs'), { fileHashes: hashes });
    expect(await first.fileHash('mine-x', 'Keys/k.wav')).toBe(sha('AAAA'));
    rmSync(dir, { recursive: true });
    own(dataDir, 'mine-x', 'BBBB', { uid });
    expect(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).toBe(map);
    const at = new Date(2001, 0, 1);
    utimesSync(join(dir, K), at, at);
    const second = new Packs(join(dataDir, 'packs'), { fileHashes: hashes });
    expect(second.stampOf('mine-x')).toEqual(first.stampOf('mine-x'));
    expect(await second.fileHash('mine-x', 'Keys/k.wav')).toBe(sha('BBBB'));
    // written over where it is (the same file, its size and write time put back as they were; a step of
    // the file system's clock later): read again
    const was = statSync(join(dir, K));
    await new Promise((ok) => setTimeout(ok, 50));
    writeFileSync(join(dir, K), 'CCCC');
    utimesSync(join(dir, K), at, at);
    expect([statSync(join(dir, K)).ino, statSync(join(dir, K)).mtimeMs]).toEqual([was.ino, was.mtimeMs]);
    expect(await second.fileHash('mine-x', 'Keys/k.wav')).toBe(sha('CCCC'));
  });

  it('are said in an instrument’s map in its files’ order, however their hashes came (the same map, the same tag)', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'K', { uid: false });
    const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    const names = ['Keys/a.wav', 'Keys/b.wav', 'Keys/c.wav'];
    names.forEach((f, i) => {
      writeFileSync(join(dir, 'samples', f), 'x'.repeat(100000 * (3 - i)));
    });
    map.instruments = [{ ...instrument('three', names[0] as string), zones: names.map(zone) }];
    writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify(map));
    const hashes = new FileHashes(null);
    // (the last already known: it comes first)
    await hashes.of(join(dir, 'samples', 'Keys', 'c.wav'));
    const lib = new Packs(join(dataDir, 'packs'), { fileHashes: hashes });
    expect(Object.keys((await lib.instrumentHashes('mine-x', 'three')) ?? {})).toEqual(names);
    // the server's answer: the same tag on a cold start as once they're all known
    const server = await buildApp(config(dataDir));
    try {
      const tag = async () =>
        (await server.app.inject({ method: 'GET', url: '/api/packs/mine-x/instruments/three' })).headers.etag;
      const cold = await tag();
      expect(await tag()).toBe(cold);
    } finally {
      await server.app.close();
    }
  });

  it('say which pack of your own it is (its uid, never one made for it): another imported under its id is another', () => {
    const dataDir = scratch();
    const src = mkdtempSync(join(dataDir, '..', 'src-'));
    mkdirSync(join(src, 'Keys'), { recursive: true });
    writeFileSync(join(src, 'Keys', 'Keys C4.wav'), 'A');
    const a = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    const first = new Packs(join(dataDir, 'packs')).stampOf(a.id);
    expect(first?.uid).toBe(a.uid);
    rmSync(join(dataDir, 'packs', a.id), { recursive: true });
    const b = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    expect(b.id).toBe(a.id);
    const second = new Packs(join(dataDir, 'packs')).stampOf(b.id);
    expect(second?.uid).not.toBe(first?.uid);
    expect(second?.stamp).not.toBe(first?.stamp);
    // one from before uids given one since it was read (a song file took it): listed with it
    own(dataDir, 'mine-old', 'OLD', { uid: false });
    const lib = new Packs(join(dataDir, 'packs'));
    expect(lib.stampOf('mine-old')?.uid).toBeUndefined();
    lib.keptUid('mine-old', 'd'.repeat(32));
    expect(lib.stampOf('mine-old')?.uid).toBe('d'.repeat(32));
    expect(lib.summaries().find((p) => p.id === 'mine-old')?.uid).toBe('d'.repeat(32));
  });
});

describe('a pinned pack’s files', () => {
  it('are known by their pinned sha256: the lock’s map, or the older one it was installed from', async () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A1', 'Keys/b.wav': 'B1' };
    const older = pinnedMap('pinned-x', files);
    const newer = pinnedMap('pinned-x', { 'Keys/a.wav': 'A2', 'Keys/b.wav': 'B1' }, 'b'.repeat(40));
    // installed from the older map; the lock now pins the newer (not installed again since)
    installPinned(dataDir, older, files, newer);
    const lib = pinnedLibrary(dataDir);
    expect(lib.stampOf('pinned-x')?.uid).toBeUndefined();
    expect(await lib.fileHash('pinned-x', 'Keys/a.wav')).toBe(sha('A1'));
    // installed again from the newer: a's address another, b's the same
    const again = scratch();
    installPinned(again, newer, { 'Keys/a.wav': 'A2', 'Keys/b.wav': 'B1' });
    const now = pinnedLibrary(again);
    expect(await now.fileHash('pinned-x', 'Keys/a.wav')).toBe(sha('A2'));
    expect(await now.fileHash('pinned-x', 'Keys/b.wav')).toBe(await lib.fileHash('pinned-x', 'Keys/b.wav'));
    expect(await now.instrumentHashes('pinned-x', 'i1')).toEqual({ 'Keys/b.wav': sha('B1') });
  });

  it('keep their addresses through a copy of the data folder, and a map brought up to date with fewer files', async () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A', 'Keys/b.wav': 'B' };
    const first = pinnedMap('pinned-x', files);
    installPinned(dataDir, first, files);
    const before = await pinnedLibrary(dataDir).fileHash('pinned-x', 'Keys/a.wav');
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
    expect(await pinnedLibrary(copy).fileHash('pinned-x', 'Keys/a.wav')).toBe(before);
    // the lock's map now drops b (refreshMaps: the same files, a new map)
    const fewer = pinnedMap('pinned-x', { 'Keys/a.wav': 'A' });
    installPinned(copy, fewer, files);
    expect(await pinnedLibrary(copy).fileHash('pinned-x', 'Keys/a.wav')).toBe(before);
  });

  it('are known by their bytes when no pinned map of theirs is here (the same addresses; nothing written to the pack)', async () => {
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
    const lib = pinnedLibrary(dataDir);
    expect(await lib.instrumentHashes('pinned-x', 'i0')).toEqual({ 'Keys/a.wav': sha('A') });
    expect(readdirSync(join(dataDir, 'packs', 'pinned-x')).sort()).toEqual(['holo-pack.json', 'samples']);
  });
});

describe('a pack’s files, as the server gives them', () => {
  it('kept for good at their sha256; another file’s refused (409); a plain one checked each time', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'OLD-INSTALL-BYTES', { uid: false });
    // (a space of its own: listed with its address)
    writeFileSync(join(dir, 'samples', 'room.wav'), 'ROOM');
    const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    writeFileSync(
      join(dir, 'holo-pack.json'),
      JSON.stringify({ ...map, impulses: [{ name: 'room', file: 'room.wav' }] }),
    );
    const files = { 'Keys/a.wav': 'A', 'Keys/wrong.wav': 'NOT-THE-PINNED-BYTES' };
    installPinned(dataDir, pinnedMap('pinned-x', { 'Keys/a.wav': 'A', 'Keys/wrong.wav': 'W' }), files);
    const server = await buildApp(config(dataDir));
    try {
      const get = (url: string) => server.app.inject({ method: 'GET', url });
      const listed = (await get('/api/packs')).json() as { id: string; impulses: { name: string; h?: string }[] }[];
      expect(listed.find((p) => p.id === 'mine-x')?.impulses).toEqual([
        { name: 'room', title: 'room', seconds: null, h: sha('ROOM') },
      ]);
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
      // a pack of your own's: by its bytes' sha256, as its instrument's map says
      const mine = (await get('/api/packs/mine-x/instruments/keys')).json() as { hashes: Record<string, string> };
      expect(mine.hashes).toEqual({ 'Keys/k.wav': sha('OLD-INSTALL-BYTES') });
      const h = await get(`/packs/mine-x/files/Keys/k.wav?h=${sha('OLD-INSTALL-BYTES')}`);
      expect([h.statusCode, h.headers['cache-control'], h.headers['holo-pack-stamp'], h.body]).toEqual([
        200,
        'public, max-age=31536000, immutable',
        sha('OLD-INSTALL-BYTES'),
        'OLD-INSTALL-BYTES',
      ]);
      const room = await get(`/api/packs/mine-x/impulses/room?h=${sha('ROOM')}`);
      expect([room.statusCode, room.headers['cache-control']]).toEqual([200, 'public, max-age=31536000, immutable']);
      expect((await get('/packs/mine-x/files/Keys/k.wav')).headers['cache-control']).toBe('no-cache');
      // removed, another put in its place with the same map, the library read again: the old address refused
      const told = vi.spyOn(server.services.live, 'tell');
      rmSync(join(dataDir, 'packs', 'mine-x'), { recursive: true });
      own(dataDir, 'mine-x', 'NEW-INSTALL-BYTES', { uid: false });
      await server.app.inject({ method: 'POST', url: '/api/packs/rescan' });
      // (every open studio told)
      expect(told).toHaveBeenCalledWith({ type: 'packs' });
      const old = await get(`/packs/mine-x/files/Keys/k.wav?h=${sha('OLD-INSTALL-BYTES')}`);
      expect(old.statusCode).toBe(409);
      expect(old.body).not.toContain('NEW-INSTALL-BYTES');
      expect((await get(`/packs/mine-x/files/Keys/k.wav?h=${sha('NEW-INSTALL-BYTES')}`)).body).toBe(
        'NEW-INSTALL-BYTES',
      );
    } finally {
      await server.app.close();
    }
    // what was worked out kept beside the packs (never in them), for the next start (files just written: not yet)
    const kept = JSON.parse(readFileSync(join(dataDir, 'pack-hashes.json'), 'utf8')) as Record<string, unknown[]>;
    expect(Object.keys(kept).every((p) => p.startsWith(join(dataDir, 'packs')))).toBe(true);
  });
});
