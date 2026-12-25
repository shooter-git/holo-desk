import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { formatChecksums, type PackLock, type PackManifest, PackMaps, packSha256, pinPack, sha256 } from '@holo/music';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import {
  availablePacks,
  installedPack,
  installPack,
  packFiles,
  refreshMaps,
  removePack,
  useShippedMaps,
} from '../src/pack-install.ts';
import { folderBytes, Packs } from '../src/packs.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-pack-maps-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => useShippedMaps(undefined));

/** A small kit's map, as the packs repository has it. */
function kit(id: string, name: string): PackManifest {
  const zone = (file: string, key: number) => ({
    file,
    root: key,
    lo: key,
    hi: key,
    lovel: 1,
    hivel: 127,
    gain: 0,
    start: 0,
    end: 100,
    loopStart: 0,
    loopEnd: 0,
    rate: 48000,
  });
  return {
    format: 'holo-pack',
    version: 1,
    id,
    name,
    license: 'CC0-1.0',
    credit: `${name}, for the tests`,
    source: { kind: 'mix', note: 'made for the tests' } as unknown as PackManifest['source'],
    root: 'samples',
    instruments: [
      {
        name: 'kit',
        title: name,
        category: 'Drums',
        pitched: false,
        zones: [zone('kick/kick_v1.wav', 36), zone('snare/snare_v1.wav', 38)],
        pads: [
          { key: 36, name: 'Kick' },
          { key: 38, name: 'Snare' },
        ],
      } as unknown as PackManifest['instruments'][number],
    ],
  };
}

/** The packs repository at one commit (its files by path), and a lock of it. */
function repository(manifests: PackManifest[]) {
  const files = new Map<string, string>();
  const packs: Record<string, string> = {};
  for (const m of manifests) {
    const sums = Object.fromEntries(packFiles(m as never).map((f) => [f, sha256(Buffer.from(''))]));
    files.set(`packs/${m.id}/pack.json`, `${JSON.stringify(m, null, 1)}\n`);
    files.set(`packs/${m.id}/files.sha256`, formatChecksums(sums));
    packs[m.id] = packSha256(pinPack(m, sums));
  }
  const lock: PackLock = { format: 'holo-packs-lock', version: 1, repo: 'test/packs', commit: 'c'.repeat(40), packs };
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const path = url.replace(`https://raw.githubusercontent.com/test/packs/${'c'.repeat(40)}/`, '');
    const text = files.get(path);
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' };
  };
  return { files, lock, fetch, asked };
}

/** Install a pinned pack's samples (empty files will do) under an older map of it. */
function install(dir: string, m: PackManifest, older: (m: PackManifest) => void, files = true) {
  const copy = structuredClone(m);
  if (files)
    for (const f of packFiles(copy as never)) {
      const path = join(dir, copy.id, copy.root || 'samples', f);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '');
    }
  older(copy);
  mkdirSync(join(dir, copy.id), { recursive: true });
  writeFileSync(join(dir, copy.id, 'holo-pack.json'), `${JSON.stringify(copy)}\n`);
  return readFileSync(join(dir, copy.id, 'holo-pack.json'), 'utf8');
}

describe('the packs HO[LO] pins', () => {
  it('come from the packs repository at the locked commit, each kept only if it is the map the lock names', async () => {
    const rock = kit('rock-kit', 'Rock Kit');
    const repo = repository([rock, kit('jazz-kit', 'Jazz Kit')]);
    const dir = join(work, 'maps');
    useShippedMaps(new PackMaps(repo.lock, dir, repo.fetch));
    expect((await availablePacks()).map((p) => p.name)).toEqual(['Jazz Kit', 'Rock Kit']);
    // the map as the packs repository has it, exactly
    expect((await availablePacks()).find((p) => p.id === 'rock-kit')).toEqual(rock);
    expect(repo.asked).toHaveLength(4);

    // kept by its hash: a second studio (or the CLI) needs no network
    const again = new PackMaps(repo.lock, dir, async () => {
      throw new Error('offline');
    });
    expect((await again.all()).map((p) => p.id)).toEqual(['jazz-kit', 'rock-kit']);

    // a map that isn't the locked one is refused
    repo.files.set('packs/rock-kit/pack.json', JSON.stringify({ ...rock, name: 'Changed' }));
    const fresh = new PackMaps(repo.lock, null, repo.fetch);
    await expect(fresh.get('rock-kit')).rejects.toThrow(/isn't the one packs.lock.json pins/);
    await expect(fresh.get('nope')).rejects.toThrow(/isn't one of the packs/);
  });
});

describe("an installed pack's map, when HO[LO] pins a newer one", () => {
  it('is brought up to date when its samples are the same, and left alone when they are not', async () => {
    const [rock, jazz, prog] = [kit('rock-kit', 'Rock Kit'), kit('jazz-kit', 'Jazz Kit'), kit('prog-kit', 'Prog Kit')];
    const repo = repository([rock, jazz, prog]);
    useShippedMaps(new PackMaps(repo.lock, null, repo.fetch));
    const dir = join(work, 'packs');
    const unnamed = (m: PackManifest) => {
      for (const i of m.instruments) delete (i as { pads?: unknown }).pads;
    };
    // the Rock Kit as installed before its pads had names
    install(dir, rock, unnamed);
    // the Jazz Kit from another recipe (its samples aren't the ones the new map plays)
    const jazzText = install(dir, jazz, (m) => {
      unnamed(m);
      m.source = { kind: 'mix', note: 'an older mix' } as unknown as PackManifest['source'];
    });
    // the Prog Kit with its samples missing
    const progText = install(dir, prog, unnamed, false);

    expect(await refreshMaps(dir)).toEqual(['Rock Kit']);
    expect(installedPack(dir, 'rock-kit')).toEqual(rock);
    expect(readFileSync(join(dir, 'jazz-kit', 'holo-pack.json'), 'utf8')).toBe(jazzText);
    expect(readFileSync(join(dir, 'prog-kit', 'holo-pack.json'), 'utf8')).toBe(progText);
    // and once current, nothing more to do
    expect(await refreshMaps(dir)).toEqual([]);
  });
});

describe('the packs at start, once their maps are checked', () => {
  /** A start of the server with this kit installed, its maps coming from `fetch`: how many times the packs were read. */
  async function start(id: string, lock: PackLock, fetch: ConstructorParameters<typeof PackMaps>[2]) {
    const dataDir = join(work, id);
    useShippedMaps(new PackMaps(lock, join(dataDir, 'pack-maps'), fetch));
    const scans = vi.spyOn(Packs.prototype, 'scan');
    const checked = vi.spyOn(Packs.prototype, 'mappedSince');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { app, services } = await buildApp({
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
      // (the maps checked, or not to be had)
      await vi.waitFor(() => {
        const failed = warned.mock.calls.filter(([line]) => /couldn't be checked/.test(String(line)));
        expect(checked.mock.results.length + failed.length).toBe(1);
      });
      return {
        scans: scans.mock.calls.length,
        unmapped: services.packs.unmappedPinned(),
        kick: services.packs.instrumentHashes(id, 'kit')?.hashes['kick/kick_v1.wav'],
      };
    } finally {
      await app.close();
      vi.restoreAllMocks();
    }
  }
  /** A kit as the lock pins it, and as an older one did: from another mix, its files others. */
  function kits(id: string) {
    const now = kit(id, 'Rock Kit');
    const older = structuredClone(now);
    older.source = { kind: 'mix', note: 'an older mix' } as unknown as PackManifest['source'];
    const sums = Object.fromEntries(packFiles(older as never).map((f) => [f, sha256(Buffer.from('old'))]));
    return { now, older, olderMap: JSON.stringify(pinPack(older, sums)), repo: repository([now]) };
  }

  it('are read once when no map came for any of them (one installed from a map not kept here)', async () => {
    const { older, repo } = kits('kit-none');
    install(join(work, 'kit-none', 'packs'), older, () => undefined);
    expect(await start('kit-none', repo.lock, repo.fetch)).toMatchObject({ scans: 1, unmapped: true });
    // (and at the next start, the lock's own map here from before)
    expect(await start('kit-none', repo.lock, repo.fetch)).toMatchObject({ scans: 1, unmapped: true });
  });

  it('are read again, once, when the lock’s map came after they were read', async () => {
    const { now, repo } = kits('kit-lock');
    install(join(work, 'kit-lock', 'packs'), now, () => undefined);
    const known = { unmapped: false, kick: sha256(Buffer.from('')) };
    expect(await start('kit-lock', repo.lock, repo.fetch)).toEqual({ scans: 2, ...known });
    // (known from the first read at the next)
    expect(await start('kit-lock', repo.lock, repo.fetch)).toEqual({ scans: 1, ...known });
  });

  it('are read again, once, when the older map one was installed from came', async () => {
    const { older, olderMap, repo } = kits('kit-older');
    install(join(work, 'kit-older', 'packs'), older, () => undefined);
    const maps = join(work, 'kit-older', 'pack-maps');
    const started = await start('kit-older', repo.lock, async (url) => {
      mkdirSync(maps, { recursive: true });
      writeFileSync(join(maps, `${sha256(Buffer.from(olderMap))}.json`), olderMap);
      return repo.fetch(url);
    });
    expect(started).toEqual({ scans: 2, unmapped: false, kick: sha256(Buffer.from('old')) });
  });

  it('are read once with no maps to be had (offline)', async () => {
    const { now, repo } = kits('kit-offline');
    install(join(work, 'kit-offline', 'packs'), now, () => undefined);
    const offline = async () => {
      throw new Error('offline');
    };
    expect(await start('kit-offline', repo.lock, offline)).toMatchObject({ scans: 1, unmapped: true });
  });
});

describe('a palette (sounds, and no files of its own)', () => {
  it('is pinned and installed as its map alone, and brings the packs it requires', async () => {
    const rock = kit('rock-kit', 'Rock Kit');
    const palette: PackManifest = {
      format: 'holo-pack',
      version: 1,
      id: 'big-drums',
      name: 'Big Drums',
      license: 'CC0-1.0',
      credit: 'for the tests',
      source: { kind: 'none' },
      instruments: [],
      requires: ['rock-kit'],
      sounds: [
        {
          name: 'Rock Kit, Roomy',
          family: 'Drums and percussion',
          instrument: { pack: 'rock-kit', name: 'kit' },
          space: { name: 'Room', type: 'space', send: -12 },
        },
      ],
    };
    const repo = repository([rock, palette]);
    // no files: a checksums file of one comment line (GitHub's raw host can refuse an empty file)
    repo.files.set('packs/big-drums/files.sha256', "# No files of its own: this palette's sounds play other packs.\n");
    useShippedMaps(new PackMaps(repo.lock, null, repo.fetch));
    const dir = join(work, 'palette');
    // the kit's samples from a folder (empty files: their checksums are the empty file's)
    const from = join(work, 'palette-from');
    for (const f of packFiles(rock as never)) {
      mkdirSync(dirname(join(from, f)), { recursive: true });
      writeFileSync(join(from, f), '');
    }
    const lines: string[] = [];
    const r = await installPack(dir, 'big-drums', { from, requires: true, log: (l) => lines.push(l) });
    expect(r).toEqual({ present: 0, total: 0, checked: true, wrong: [] });
    expect(installedPack(dir, 'big-drums')).toEqual(palette);
    expect(installedPack(dir, 'rock-kit')).toEqual(rock);
    expect(lines[0]).toBe('Rock Kit, which Big Drums plays:');
    // the server lists it with its sounds and no instruments
    const packs = new Packs(dir);
    const listed = packs.summaries().find((p) => p.id === 'big-drums');
    expect(listed?.instruments).toEqual([]);
    expect(listed?.sounds?.[0]?.name).toBe('Rock Kit, Roomy');
    expect(listed?.requires).toEqual(['rock-kit']);
  });
});

describe('removing a pack', () => {
  it('frees its folder, and says how much', () => {
    const dir = join(work, 'remove');
    install(dir, kit('rock-kit', 'Rock Kit'), () => undefined);
    writeFileSync(join(dir, 'rock-kit', 'samples', 'kick', 'kick_v1.wav'), Buffer.alloc(1000));
    const size = folderBytes(join(dir, 'rock-kit'));
    expect(size).toBeGreaterThanOrEqual(1000);
    expect(removePack(dir, 'rock-kit')).toBe(size);
    expect(installedPack(dir, 'rock-kit')).toBeNull();
    expect(() => removePack(dir, 'rock-kit')).toThrow(/No installed pack/);
    expect(() => removePack(dir, '../etc')).toThrow(/No installed pack/);
  });
});

describe("the studio's own lock", () => {
  it('names a commit of the packs repository and every pack by its hash', () => {
    const lock = JSON.parse(readFileSync(join(loadConfig().repoDir, 'packs.lock.json'), 'utf8')) as PackLock;
    expect(lock.repo).toBe('shooter-git/holo-packs');
    expect(lock.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(lock.packs).length).toBeGreaterThan(0);
    for (const hash of Object.values(lock.packs)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
