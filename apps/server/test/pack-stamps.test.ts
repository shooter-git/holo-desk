/**
 * Which files a pack's are, as a device asks for them: by their sha256, a pinned pack's as the map it was
 * installed from says them (the lock's or an older one's), any other's as their bytes are (worked out in
 * the background, or as an importer wrote them, and kept by path in the pack while the file is the one it
 * was). Nothing waits for one: a file not known yet is left out of its map. None of it depends on where
 * the folder is, when its files were written or what the pack's map says it is; an address that isn't
 * the file's now is refused, what a page holds is let go of instrument by instrument, and open studios
 * are told when the packs change.
 */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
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
import { crc32 } from 'node:zlib';
import { manifestOf, PackMaps, type PinnedPack } from '@holo/music';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Hasher, holds, PackHashes, SETTLED_MS, settled } from '../src/pack-hashes.ts';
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
const pinnedLibrary = (dataDir: string, hashes?: PackHashes) =>
  new Packs(join(dataDir, 'packs'), {
    pinned: () => true,
    pinnedFiles: installedPinnedFiles,
    ...(hashes ? { hashes } : {}),
  });
/** A library whose background has read everything it was asked to (the store: kept in the data folder). */
/** Files read as if a while after they were written (a test's files are just written: kept as weak otherwise). */
const LATER = () => Date.now() + 60_000;
async function settledLibrary(dataDir: string, o: { pinned?: boolean } = {}) {
  const hashes = new PackHashes(join(dataDir, 'pack-hashes'));
  const lib = new Packs(join(dataDir, 'packs'), {
    ...(o.pinned ? { pinned: () => true, pinnedFiles: installedPinnedFiles } : {}),
    hashes,
    hashClock: LATER,
  });
  await lib.hasher.idle();
  return { lib, hashes };
}
/** Files' times put a while back (a file just written isn't kept: it could be written again unseen). */
function aged(dir: string) {
  const at = new Date(Date.now() - 60_000);
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (e.isFile()) utimesSync(join(e.parentPath, e.name), at, at);
}

const K = join('samples', 'Keys', 'k.wav');

describe('what’s kept of a pack’s files’ sha256', () => {
  it('holds while the file is the one hashed: strongly, or as a copy of it (its size and write time)', () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'AAAA');
    const st = statSync(join(dir, K));
    const h = { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, sha: sha('AAAA') };
    expect(holds(h, st)).toBe('strong');
    // (its inode not asked: some network file systems number a file afresh each time they're mounted)
    expect(holds({ ...h, ino: h.ino + 1 }, st)).toBe('strong');
    expect(holds({ ...h, ctimeMs: h.ctimeMs - 1 }, st)).toBe('weak');
    expect(holds({ ...h, mtimeMs: h.mtimeMs - 1 }, st)).toBeNull();
    expect(holds(undefined, st)).toBeNull();
    // (a file is kept only once it has settled; one whose time is ahead of this computer's clock has too)
    expect(settled(st, Date.now())).toBe(false);
    expect(settled(st, Date.now() + SETTLED_MS + 1000)).toBe(true);
    expect(settled(st, Date.now() - 60_000)).toBe(true);
  });

  it('is kept by path in the pack, in a file of the pack’s own beside the packs: appended, written whole once it has grown, gone with the pack', () => {
    const dataDir = scratch();
    const dir = join(dataDir, 'pack-hashes');
    const store = new PackHashes(dir);
    const h = (n: number) => ({ size: n, mtimeMs: n, ctimeMs: n, ino: n, sha: sha(String(n)) });
    for (let i = 0; i < 100; i++) store.set('mine-x', 'a.wav', h(i));
    store.set('mine-x', 'b.wav', h(7));
    store.flush();
    expect(readdirSync(dir)).toEqual(['mine-x.jsonl']);
    // (each file's last line counts)
    expect(new PackHashes(dir).of('mine-x').get('a.wav')).toEqual(h(99));
    expect(readFileSync(join(dir, 'mine-x.jsonl'), 'utf8').trim().split('\n')).toHaveLength(101);
    store.keepOnly(new Map([['mine-x', new Set(['a.wav'])]]));
    expect(readFileSync(join(dir, 'mine-x.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(new PackHashes(dir).of('mine-x').get('b.wav')).toBeUndefined();
    store.keepOnly(new Map());
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('a pack’s file of hashes', () => {
  it('with a line cut short (a stop as it was written): only that line lost, the file ended and written whole again in time', () => {
    const dataDir = scratch();
    const dir = join(dataDir, 'pack-hashes');
    const h = (n: number) => ({
      size: 10 + n,
      mtimeMs: 1000 + n,
      ctimeMs: 2000 + n,
      ino: 3000 + n,
      sha: String(n % 10).repeat(64),
    });
    let store = new PackHashes(dir);
    for (let i = 0; i < 3; i++) store.set('mine-x', `f${i}.wav`, h(i));
    store.flush();
    appendFileSync(join(dir, 'mine-x.jsonl'), '["f3.wav",13,1003,20');
    store = new PackHashes(dir);
    expect(store.of('mine-x').size).toBe(3);
    for (let i = 3; i < 6; i++) store.set('mine-x', `f${i}.wav`, h(i));
    store.flush();
    for (let start = 0; start < 3; start++) {
      store = new PackHashes(dir);
      expect([...store.of('mine-x').keys()].sort()).toEqual([
        'f0.wav',
        'f1.wav',
        'f2.wav',
        'f3.wav',
        'f4.wav',
        'f5.wav',
      ]);
    }
    // (lines counted whole, the cut one too: written whole once there are many more than files)
    for (let i = 0; i < 80; i++) store.set('mine-x', 'f0.wav', h(i * 10));
    store.flush();
    store.keepOnly(new Map([['mine-x', new Set(['f0.wav', 'f1.wav', 'f2.wav', 'f3.wav', 'f4.wav', 'f5.wav'])]]));
    expect(readFileSync(join(dir, 'mine-x.jsonl'), 'utf8').trim().split('\n')).toHaveLength(6);
  });

  it('is named by the pack’s folder, never by what its map says (one saying "../../x" writes nothing outside)', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'AAAA');
    const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify({ ...map, id: '../../escaped' }));
    const { lib } = await settledLibrary(dataDir);
    lib.close();
    expect(readdirSync(join(dataDir, 'pack-hashes'))).toEqual(['mine-x.jsonl']);
    expect(existsSync(join(dataDir, '..', 'escaped.jsonl'))).toBe(false);
    expect(existsSync(join(dataDir, 'escaped.jsonl'))).toBe(false);
    // (and nothing kept for a name that isn't a folder's)
    const store = new PackHashes(join(dataDir, 'pack-hashes'));
    store.set('../x', 'a.wav', { size: 1, mtimeMs: 1, ctimeMs: 1, ino: 1, sha: 'a'.repeat(64) });
    store.flush();
    expect(readdirSync(join(dataDir, 'pack-hashes'))).toEqual(['mine-x.jsonl']);
  });
});

describe('the background reading packs’ files', () => {
  it('reads one at a time, an instrument’s files asked for before the rest, and one a request waits for at once', async () => {
    const dataDir = scratch();
    const dir = join(dataDir, 'packs', 'mine-x', 'samples');
    mkdirSync(dir, { recursive: true });
    // (the first of the background big: the request's comes before it's done)
    for (const n of ['a', 'b', 'c', 'd']) writeFileSync(join(dir, `${n}.wav`), n.repeat(n === 'a' ? 64 << 20 : 1000));
    aged(dir);
    const hasher = new Hasher(new PackHashes(null));
    const order: string[] = [];
    hasher.onHashed((_id, rel) => order.push(rel));
    const job = (n: string) => ({ id: 'mine-x', rel: `${n}.wav`, path: join(dir, `${n}.wav`) });
    hasher.want([job('a'), job('b')], 'later');
    hasher.want([job('c')], 'soon');
    const asked = hasher.one(job('d'));
    expect(await asked).toBe(sha('d'.repeat(1000)));
    await hasher.idle();
    // (the request's first, as it's asked; the first of the background had started already)
    expect(order[0]).toBe('d.wav');
    expect(order.indexOf('c.wav')).toBeLessThan(order.indexOf('b.wav'));
    expect(order).toHaveLength(4);
  });

  it('keeps a file’s sha256 whose time is ahead of this computer’s clock (it isn’t read again and again)', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'AAAA');
    const ahead = new Date(Date.now() + 3_600_000);
    utimesSync(join(dir, K), ahead, ahead);
    const store = new PackHashes(null);
    const hasher = new Hasher(store, { now: () => Date.now() - 3_600_000 });
    await hasher.one({ id: 'mine-x', rel: 'Keys/k.wav', path: join(dir, K) });
    expect(store.of('mine-x').get('Keys/k.wav')?.sha).toBe(sha('AAAA'));
  });
});

describe('a pack of your own’s files', () => {
  it('are left out of a map until known (nothing waits), then known by their bytes; nothing written to the pack', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-old', 'OLD', { uid: false });
    aged(dir);
    const before = readFileSync(join(dir, 'holo-pack.json'), 'utf8');
    const hashes = new PackHashes(join(dataDir, 'pack-hashes'));
    const lib = new Packs(join(dataDir, 'packs'), { hashes, hashAfterMs: 60_000 });
    // (the background not started yet: the map says nothing it doesn't know)
    expect(lib.instrumentHashes('mine-old', 'keys')?.hashes).toEqual({});
    const now = new Packs(join(dataDir, 'packs'), { hashes, hashClock: LATER });
    await now.hasher.idle();
    expect(now.instrumentHashes('mine-old', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('OLD') });
    expect(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(['holo-pack.json', 'samples']);
    lib.close();
    now.close();
  });

  it('are known at once after a restart, a move or a copy of the data folder (read through again in the background only after a copy)', async () => {
    const dataDir = scratch();
    aged(own(dataDir, 'mine-x', 'XXXX'));
    const { lib } = await settledLibrary(dataDir);
    lib.close();
    const again = new Packs(join(dataDir, 'packs'), {
      hashes: new PackHashes(join(dataDir, 'pack-hashes')),
      hashClock: LATER,
    });
    expect(again.instrumentHashes('mine-x', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('XXXX') });
    expect(again.hasher.busy).toBe(false);
    // copied (another inode, the same size and times): known at once, checked again in the background
    const copy = `${dataDir}-copy`;
    cpSync(dataDir, copy, { recursive: true, preserveTimestamps: true });
    made.push(copy);
    const there = new Packs(join(copy, 'packs'), {
      hashes: new PackHashes(join(copy, 'pack-hashes')),
      hashAfterMs: 60_000,
    });
    expect(there.instrumentHashes('mine-x', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('XXXX') });
    expect(there.hasher.busy).toBe(true);
    there.close();
  });

  it('are other addresses once other bytes are there, whatever the pack’s id, map, uid and sizes say', async () => {
    const dataDir = scratch();
    // two packs alike in all but their bytes, both given one uid: one put in place of the other
    const uid = 'c'.repeat(32);
    const dir = own(dataDir, 'mine-x', 'AAAA', { uid });
    aged(dir);
    const map = readFileSync(join(dir, 'holo-pack.json'), 'utf8');
    const first = (await settledLibrary(dataDir)).lib;
    expect(first.instrumentHashes('mine-x', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('AAAA') });
    first.close();
    rmSync(dir, { recursive: true });
    own(dataDir, 'mine-x', 'BBBB', { uid });
    aged(dir);
    expect(readFileSync(join(dir, 'holo-pack.json'), 'utf8')).toBe(map);
    const second = (await settledLibrary(dataDir)).lib;
    expect(second.genOf('mine-x')).toEqual(first.genOf('mine-x'));
    expect(second.instrumentHashes('mine-x', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('BBBB') });
    // the old address refused, the new one answered with what it is
    expect(await second.ask('mine-x', 'Keys/k.wav', sha('AAAA'))).toMatchObject({ refuse: true });
    // written over where it is (the same file, its size and write time put back): read again as it's asked for
    const was = statSync(join(dir, K));
    await new Promise((ok) => setTimeout(ok, 50));
    writeFileSync(join(dir, K), 'CCCC');
    utimesSync(join(dir, K), was.atime, was.mtime);
    expect([statSync(join(dir, K)).ino, statSync(join(dir, K)).mtimeMs]).toEqual([was.ino, was.mtimeMs]);
    expect(await second.ask('mine-x', 'Keys/k.wav', sha('BBBB'))).toMatchObject({ refuse: true, said: sha('CCCC') });
    // (and its map says the new one at once)
    expect(second.instrumentHashes('mine-x', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('CCCC') });
    second.close();
  });

  it('written by an importer are known as it says, nothing read again', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'FRESH');
    const hashes = new PackHashes(join(dataDir, 'pack-hashes'));
    const lib = new Packs(join(dataDir, 'packs'), { hashes, hashAfterMs: 60_000 });
    lib.record('mine-x', [['Keys/k.wav', sha('FRESH')]]);
    lib.scan();
    expect(lib.instrumentHashes('mine-x', 'keys')?.hashes).toEqual({ 'Keys/k.wav': sha('FRESH') });
    // (kept as the file is now: strongly, nothing to read again)
    expect(holds(hashes.of('mine-x').get('Keys/k.wav'), statSync(join(dir, K)))).toBe('strong');
    lib.close();
  });

  it('say which install it is (its uid, else its map’s hash): another imported under its id is another', () => {
    const dataDir = scratch();
    const src = mkdtempSync(join(dataDir, '..', 'src-'));
    mkdirSync(join(src, 'Keys'), { recursive: true });
    writeFileSync(join(src, 'Keys', 'Keys C4.wav'), 'A');
    const a = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    const first = new Packs(join(dataDir, 'packs')).genOf(a.id);
    expect(first).toEqual({ gen: a.uid, uid: a.uid });
    rmSync(join(dataDir, 'packs', a.id), { recursive: true });
    const b = importFolder(src, join(dataDir, 'packs'), { name: 'Twice' });
    expect(b.id).toBe(a.id);
    expect(new Packs(join(dataDir, 'packs')).genOf(b.id)?.gen).not.toBe(first?.gen);
    // one from before uids: its map's hash; given one since it was read (a song file took it): listed with it
    own(dataDir, 'mine-old', 'OLD', { uid: false });
    const lib = new Packs(join(dataDir, 'packs'));
    expect(lib.genOf('mine-old')).toEqual({ gen: expect.stringMatching(/^[0-9a-f]{16}$/) });
    lib.keptUid('mine-old', 'd'.repeat(32));
    expect(lib.genOf('mine-old')?.uid).toBe('d'.repeat(32));
    expect(lib.summaries().find((p) => p.id === 'mine-old')?.uid).toBe('d'.repeat(32));
  });
});

describe('what a page holds of an instrument', () => {
  it('is another only when its map or its files are: one added beside it, or a uid written, changes nothing of it', () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'AAAA', { uid: false });
    const stamps = () =>
      Object.fromEntries(
        (new Packs(join(dataDir, 'packs')).summaries().find((p) => p.id === 'mine-x')?.instruments ?? []).map((i) => [
          i.name,
          i.stamp,
        ]),
      );
    const before = stamps();
    // a song file adds an instrument, and a uid: the first one's stamp the same
    const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    writeFileSync(join(dir, 'samples', 'Keys', 'l.wav'), 'LLLL');
    writeFileSync(
      join(dir, 'holo-pack.json'),
      JSON.stringify({
        ...map,
        uid: 'e'.repeat(32),
        instruments: [...map.instruments, instrument('more', 'Keys/l.wav')],
      }),
    );
    const after = stamps();
    expect(after.keys).toBe(before.keys);
    expect(after.more).toMatch(/^[0-9a-f]{16}$/);
    // its file written again: its stamp another
    writeFileSync(join(dir, K), 'ZZZZZ');
    expect(stamps().keys).not.toBe(before.keys);
    expect(stamps().more).toBe(after.more);
  });
});

describe('an instrument’s map, as a device asks for it', () => {
  it('is made once, and again only once more of its pack is known, or its uid written', async () => {
    const dataDir = scratch();
    own(dataDir, 'mine-x', 'AAAA', { uid: false });
    const lib = new Packs(join(dataDir, 'packs'), { hashAfterMs: 60_000 });
    const a = lib.instrumentAnswer('mine-x', 'keys');
    expect(lib.instrumentAnswer('mine-x', 'keys')).toBe(a);
    expect(JSON.parse(String(a?.body ?? '{}')).hashes).toEqual({});
    // (a file asked for by a sha256 it isn't: read through now, and known from then on)
    expect(await lib.ask('mine-x', 'Keys/k.wav', 'f'.repeat(64))).toMatchObject({ refuse: true });
    const b = lib.instrumentAnswer('mine-x', 'keys');
    expect(b?.etag).not.toBe(a?.etag);
    expect(JSON.parse(String(b?.body ?? '{}')).hashes).toEqual({ 'Keys/k.wav': sha('AAAA') });
    lib.keptUid('mine-x', 'e'.repeat(32));
    expect(JSON.parse(String(lib.instrumentAnswer('mine-x', 'keys')?.body ?? '{}')).uid).toBe('e'.repeat(32));
    expect(lib.instrumentAnswer('mine-x', 'nothing')).toBeNull();
    lib.close();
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
    expect(lib.genOf('pinned-x')?.uid).toBeUndefined();
    expect(lib.instrumentHashes('pinned-x', 'i0')?.hashes).toEqual({ 'Keys/a.wav': sha('A1') });
    // installed again from the newer: a's address another, b's the same; its install another (its files are)
    const again = scratch();
    installPinned(again, newer, { 'Keys/a.wav': 'A2', 'Keys/b.wav': 'B1' });
    const now = pinnedLibrary(again);
    expect(now.instrumentHashes('pinned-x', 'i0')?.hashes).toEqual({ 'Keys/a.wav': sha('A2') });
    expect(now.instrumentHashes('pinned-x', 'i1')?.hashes).toEqual({ 'Keys/b.wav': sha('B1') });
    expect(now.genOf('pinned-x')?.gen).not.toBe(lib.genOf('pinned-x')?.gen);
    // nothing read in the background: the map says them
    expect(lib.hasher.busy || now.hasher.busy).toBe(false);
  });

  it('keep their addresses and their install through a copy of the data folder, and a map brought up to date with the same files', () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A', 'Keys/b.wav': 'B' };
    const first = pinnedMap('pinned-x', files);
    installPinned(dataDir, first, files);
    const before = pinnedLibrary(dataDir);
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
    expect(pinnedLibrary(copy).instrumentHashes('pinned-x', 'i0')).toEqual(before.instrumentHashes('pinned-x', 'i0'));
    // the lock's map another (the same files, its instruments in another order): the same install
    const moved = pinnedMap('pinned-x', { 'Keys/b.wav': 'B', 'Keys/a.wav': 'A' });
    installPinned(copy, moved, files);
    const after = pinnedLibrary(copy);
    expect(after.instrumentHashes('pinned-x', 'i1')?.hashes).toEqual({ 'Keys/a.wav': sha('A') });
    expect(after.genOf('pinned-x')).toEqual(before.genOf('pinned-x'));
  });

  it('are known by their bytes when no pinned map of theirs is here (in the background; nothing written to the pack)', async () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A' };
    const m = pinnedMap('pinned-x', files);
    aged(installPinned(dataDir, m, files));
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
    const { lib } = await settledLibrary(dataDir, { pinned: true });
    expect(lib.instrumentHashes('pinned-x', 'i0')?.hashes).toEqual({ 'Keys/a.wav': sha('A') });
    expect(readdirSync(join(dataDir, 'packs', 'pinned-x')).sort()).toEqual(['holo-pack.json', 'samples']);
    lib.close();
  });
});

describe('a pack’s files, as the server gives them', () => {
  it('kept for good only once known to be their sha256; another file’s refused (409); nothing waits; a plain one checked each time', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'OLD-INSTALL-BYTES', { uid: false });
    // (a space of its own: listed with its address once it's known)
    writeFileSync(join(dir, 'samples', 'room.wav'), 'ROOM');
    const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    writeFileSync(
      join(dir, 'holo-pack.json'),
      JSON.stringify({ ...map, impulses: [{ name: 'room', file: 'room.wav' }] }),
    );
    aged(dir);
    const files = { 'Keys/a.wav': 'A', 'Keys/wrong.wav': 'NOT-THE-PINNED-BYTES' };
    aged(installPinned(dataDir, pinnedMap('pinned-x', { 'Keys/a.wav': 'A', 'Keys/wrong.wav': 'W' }), files));
    const server = await buildApp(config(dataDir), { hashAfterMs: 0, hashClock: LATER });
    const packs = server.services.packs;
    try {
      const get = (url: string) => server.app.inject({ method: 'GET', url });
      // a pinned pack's file: never read through for it (the device checks what it gets), so neither said
      // nor kept for good, its own bytes or other ones (a pack installed from a folder of other files)
      const inst = (await get('/api/packs/pinned-x/instruments/i0')).json() as { hashes: Record<string, string> };
      expect(inst.hashes).toEqual({ 'Keys/a.wav': sha('A') });
      for (const [file, h] of [
        ['a', sha('A')],
        ['wrong', sha('W')],
      ]) {
        const r = await get(`/packs/pinned-x/files/Keys/${file}.wav?h=${h}`);
        expect([r.statusCode, r.headers['cache-control'], r.headers['holo-pack-stamp']]).toEqual([
          200,
          'no-cache',
          undefined,
        ]);
      }
      expect((await get(`/packs/pinned-x/files/Keys/a.wav?h=${sha('B')}`)).statusCode).toBe(409);
      // (and nothing of it read in the background: below, only the pack of your own's hashes are kept)
      await packs.hasher.idle();
      // a pack of your own's: by its bytes' sha256, as its map says once known; its space listed with its address
      const mine = (await get('/api/packs/mine-x/instruments/keys')).json() as { hashes: Record<string, string> };
      expect(mine.hashes).toEqual({ 'Keys/k.wav': sha('OLD-INSTALL-BYTES') });
      const listed = (await get('/api/packs')).json() as { id: string; impulses: { name: string; h?: string }[] }[];
      expect(listed.find((p) => p.id === 'mine-x')?.impulses).toMatchObject([{ name: 'room', h: sha('ROOM') }]);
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
      aged(own(dataDir, 'mine-x', 'NEW-INSTALL-BYTES', { uid: false }));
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
    // what was worked out kept beside the packs (never in them), by path in the pack
    expect(readdirSync(join(dataDir, 'pack-hashes')).sort()).toEqual(['mine-x.jsonl']);
    expect(readFileSync(join(dataDir, 'pack-hashes', 'mine-x.jsonl'), 'utf8')).toContain('"Keys/k.wav"');
  });

  it('a pack imported in the Library: its files known when the import answers (hashed as they were unpacked)', async () => {
    const dataDir = scratch();
    const server = await buildApp(config(dataDir), { hashAfterMs: 3_600_000 });
    try {
      const wav = (n: number) => {
        const b = Buffer.alloc(44 + 200);
        b.write('RIFF', 0);
        b.writeUInt32LE(36 + 200, 4);
        b.write('WAVEfmt ', 8);
        b.writeUInt32LE(16, 16);
        b.writeUInt16LE(1, 20);
        b.writeUInt16LE(1, 22);
        b.writeUInt32LE(48000, 24);
        b.writeUInt32LE(96000, 28);
        b.writeUInt16LE(2, 32);
        b.writeUInt16LE(16, 34);
        b.write('data', 36);
        b.writeUInt32LE(200, 40);
        b.fill(n, 44);
        return b;
      };
      const files = { 'Keys/Keys C4.wav': wav(1), 'Keys/Keys E4.wav': wav(2) };
      const res = await server.app.inject({
        method: 'POST',
        url: '/api/packs/import?name=Zipped',
        headers: { 'content-type': 'application/zip', host: '127.0.0.1:47800', origin: 'http://127.0.0.1:47800' },
        payload: zipOf(files),
      });
      expect(res.statusCode).toBe(201);
      const { id } = res.json() as { id: string };
      const loaded = server.services.packs.loaded(id);
      const inst = loaded?.pack.instruments[0]?.name as string;
      const map = JSON.parse(String(server.services.packs.instrumentAnswer(id, inst)?.body)) as {
        hashes: Record<string, string>;
      };
      expect(Object.values(map.hashes).sort()).toEqual(
        [sha(files['Keys/Keys C4.wav']), sha(files['Keys/Keys E4.wav'])].sort(),
      );
    } finally {
      await server.app.close();
    }
  });

  it('reads the packs again after their maps are checked at start only if something changed', () => {
    const dataDir = scratch();
    const files = { 'Keys/a.wav': 'A' };
    installPinned(dataDir, pinnedMap('pinned-x', files), files);
    expect(pinnedLibrary(dataDir).unmappedPinned()).toBe(false);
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
    expect(pinnedLibrary(dataDir).unmappedPinned()).toBe(true);
    expect(new Packs(join(dataDir, 'packs')).unmappedPinned()).toBe(false);
  });

  it('never makes the list or a map wait for a file to be read through', async () => {
    const dataDir = scratch();
    const dir = own(dataDir, 'mine-x', 'X'.repeat(1 << 20));
    writeFileSync(join(dir, 'samples', 'room.wav'), 'ROOM');
    const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8'));
    writeFileSync(
      join(dir, 'holo-pack.json'),
      JSON.stringify({ ...map, impulses: [{ name: 'room', file: 'room.wav' }] }),
    );
    const server = await buildApp(config(dataDir), { hashAfterMs: 60_000 });
    try {
      const get = (url: string) => server.app.inject({ method: 'GET', url });
      const listed = (await get('/api/packs')).json() as { id: string; impulses: { h?: string }[] }[];
      expect(listed.find((p) => p.id === 'mine-x')?.impulses[0]?.h).toBeUndefined();
      expect(((await get('/api/packs/mine-x/instruments/keys')).json() as { hashes: object }).hashes).toEqual({});
      expect(server.services.packs.hasher.busy).toBe(true);
      // asked for as it is meanwhile: answered as it is
      expect((await get('/packs/mine-x/files/Keys/k.wav')).statusCode).toBe(200);
    } finally {
      await server.app.close();
    }
  });
});

/** A ZIP of these files, stored (as a Library import gets one). */
function zipOf(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}
