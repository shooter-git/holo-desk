/**
 * A pinned pack whose files the packs repository renamed (their bytes the same: "sonic:tabla_dhec.wav",
 * a stream on Windows, is "sonic-tabla_dhec.wav" now): where it's installed, a new HO[LO] moves each
 * file to its new name with no download, and its songs play the same to the bit. Stopped anywhere, the
 * next start goes on; a file that isn't the one pinned is never moved; anything it can't do safely is
 * left as it was, the installed map playing, and said once. One HO[LO] at a time on a pack. An old name
 * asked for after (a tab open across the update) is still answered. An install from scratch gets the
 * new names. Each guard has a test that fails without it.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { encodeWav, renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import {
  decodeInput,
  formatChecksums,
  type MixRecipe,
  mixFile,
  type PackLock,
  type PackManifest,
  PackMaps,
  packSha256,
  pinPack,
  sha256,
} from '@holo/music';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  installedPack,
  installPack,
  mismatchedFiles,
  packFiles,
  refreshMaps,
  refreshPack,
  tidyRenamed,
  useShippedMaps,
} from '../src/pack-install.ts';
import {
  type Move,
  MovedFiles,
  movesIn,
  RENAMES_FILE,
  RENAMES_LOCK,
  RENAMES_REFUSED,
  type RenameOptions,
  sameButNames,
  upgradePack,
  writeMoves,
} from '../src/pack-renames.ts';
import { Packs } from '../src/packs.ts';

/** Hooks on the file calls pack-renames.ts makes (none: the real ones). */
const hooks: {
  link?: (src: string, dest: string) => Promise<void>;
  open?: (path: string, flags: string) => Promise<FileHandle>;
  rename?: (from: string, to: string) => Promise<void>;
  read?: (path: string) => void;
  readWhole?: (path: string) => void;
} = {};
vi.mock('node:fs/promises', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...orig,
    default: orig,
    link: (s: string, d: string) => (hooks.link ? hooks.link(s, d) : orig.link(s, d)),
    open: (p: string, flags: string, mode?: number) => (hooks.open ? hooks.open(p, flags) : orig.open(p, flags, mode)),
    rename: (a: string, b: string) => (hooks.rename ? hooks.rename(a, b) : orig.rename(a, b)),
  };
});
vi.mock('node:fs', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:fs')>();
  return {
    ...orig,
    default: orig,
    createReadStream: (p: string, ...rest: unknown[]) => {
      hooks.read?.(String(p));
      return (orig.createReadStream as (...a: unknown[]) => unknown)(p, ...rest);
    },
    readFileSync: (p: string, ...rest: unknown[]) => {
      hooks.readWhole?.(String(p));
      return (orig.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    },
  };
});
const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const work = mkdtempSync(join(tmpdir(), 'holo-pack-renames-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => {
  useShippedMaps(undefined);
  vi.unstubAllGlobals();
  for (const k of Object.keys(hooks)) delete hooks[k as keyof typeof hooks];
});
let n = 0;
const dataDir = () => {
  const d = join(work, `data-${++n}`);
  mkdirSync(join(d, 'packs'), { recursive: true });
  return d;
};

const ID = 'tabla-test';
const BASE = 'https://samples.example/sonic-pi/samples/';
/** Each stroke: its piece (a pad), its takes (round robins), a tone each. */
const STROKES: [piece: string, key: number, takes: [name: string, hz: number][]][] = [
  ['na', 36, [['tabla_na', 330]]],
  [
    'tun',
    37,
    [
      ['tabla_tun1', 196],
      ['tabla_tun2', 208],
    ],
  ],
  ['dhec', 38, [['tabla_dhec', 110]]],
  // a download in a folder: its name was portable all along, and stays
  ['ge', 39, [['ge/tabla_ge', 98]]],
];
const RATE = 48000;

/** A decaying tone, as a recording (the bytes a download serves). */
function recording(hz: number, seconds = 0.25): Uint8Array {
  const frames = Math.round(RATE * seconds);
  const ch = new Float32Array(frames);
  for (let i = 0; i < frames; i++) ch[i] = 0.6 * Math.sin((2 * Math.PI * hz * i) / RATE) * Math.exp((-6 * i) / frames);
  return encodeWav([ch], RATE);
}
const DOWNLOADS = new Map(STROKES.flatMap(([, , takes]) => takes.map(([t, hz]) => [`sonic:${t}.wav`, recording(hz)])));

/** The names the pack's files had, and have: the download's, tag and all, and the portable one. */
const OLD = (download: string) => download.slice(download.lastIndexOf('/') + 1).replace(/\.wav$/, '');
const NEW = (download: string) => OLD(download).replace(/:/g, '-');

type Pin = { map: PackManifest; sums: Record<string, string> };

/** The pack as the packs repository maps it, its files named by `name`, and their sha256. */
function tabla(name: (download: string) => string, id = ID): Pin {
  const files: Record<string, MixRecipe> = {};
  const sums: Record<string, string> = {};
  const zones: Record<string, unknown>[] = [];
  for (const [piece, key, takes] of STROKES)
    takes.forEach(([t], rr) => {
      const download = `sonic:${t}.wav`;
      const file = `strokes/${piece}/${name(download)}.wav`;
      const frames = decodeInput(DOWNLOADS.get(download) as Uint8Array).channels[0]?.length ?? 0;
      const recipe: MixRecipe = { in: [[download, 1, 1]], start: 0, frames, fadeIn: 0, fadeOut: 64 };
      files[file] = recipe;
      const bytes = mixFile(recipe, new Map([[download, decodeInput(DOWNLOADS.get(download) as Uint8Array)]]), 16);
      sums[file] = sha256(bytes);
      zones.push({
        file,
        root: key,
        lo: key,
        hi: key,
        lovel: 1,
        hivel: 127,
        gain: 0,
        start: 0,
        end: frames,
        loopStart: 0,
        loopEnd: 0,
        rate: RATE,
        rr: rr + 1,
      });
    });
  const map = {
    format: 'holo-pack',
    version: 1,
    id,
    name: id === ID ? 'Tabla, for the tests' : `Tabla ${id}, for the tests`,
    license: 'CC0-1.0',
    credit: 'Tones made for the tests',
    source: {
      kind: 'mix',
      note: 'made for the tests',
      bases: { sonic: BASE },
      downloads: Object.fromEntries([...DOWNLOADS].map(([d, bytes]) => [d, sha256(bytes)])),
      bits: 16,
      files,
    },
    root: 'samples',
    instruments: [
      {
        name: 'strokes',
        title: 'Tabla, Strokes',
        category: 'Percussion',
        pitched: false,
        release: 0.3,
        attack: 0,
        oneShot: true,
        velocityRange: 24,
        zones,
        pads: STROKES.map(([piece, key]) => ({ key, name: piece })),
      },
    ],
  } as unknown as PackManifest;
  return { map, sums };
}
const before = (id = ID) => tabla(OLD, id);
const after = (id = ID) => tabla(NEW, id);
const NAME = 'Tabla, for the tests';

/** The packs repository at a commit pinning these maps. */
function pinned(...pins: Pin[]): PackMaps {
  const commit = sha256(Buffer.from(JSON.stringify(pins.map((p) => p.map)))).slice(0, 40);
  const texts = new Map<string, string>();
  const packs: Record<string, string> = {};
  for (const { map, sums } of pins) {
    texts.set(`packs/${map.id}/pack.json`, `${JSON.stringify(map, null, 1)}\n`);
    texts.set(`packs/${map.id}/files.sha256`, formatChecksums(sums));
    packs[map.id] = packSha256(pinPack(map, sums));
  }
  const lock: PackLock = { format: 'holo-packs-lock', version: 1, repo: 'test/packs', commit, packs };
  return new PackMaps(lock, null, async (url: string) => {
    const text = texts.get(url.replace(`https://raw.githubusercontent.com/test/packs/${commit}/`, ''));
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' };
  });
}

/** The downloads' host: what was asked of it. */
function host(): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const name = url.startsWith(BASE) ? `sonic:${decodeURIComponent(url.slice(BASE.length))}` : '';
    const bytes = DOWNLOADS.get(name);
    return bytes ? new Response(bytes.slice()) : new Response('', { status: 404 });
  });
  return asked;
}

/** The pack installed (downloaded and made, as `pnpm packs install` does) under this map of it. */
async function install(data: string, pin: Pin): Promise<void> {
  useShippedMaps(pinned(pin));
  host();
  const r = await installPack(join(data, 'packs'), pin.map.id);
  expect(r).toMatchObject({ present: packFiles(pin.map as never).length, checked: true, wrong: [] });
  vi.unstubAllGlobals();
}

/** Every file in the pack's folder, by its path there (its moves' record, lock and refusal aside). */
function listing(data: string, id = ID): string[] {
  const dir = join(data, 'packs', id);
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .filter((f) => ![RENAMES_FILE, RENAMES_LOCK, RENAMES_REFUSED].includes(f))
    .sort();
}
const packsOf = (data: string) => join(data, 'packs');
const samples = (data: string, file: string, id = ID) => join(data, 'packs', id, 'samples', file);
const mapText = (data: string, id = ID) => readFileSync(join(data, 'packs', id, 'holo-pack.json'), 'utf8');
const zoneFiles = (data: string) => [
  ...new Set((installedPack(packsOf(data), ID)?.instruments ?? []).flatMap((i) => i.zones.map((z) => z.file))),
];
const leftovers = (data: string) => listing(data).filter((f) => f.endsWith('.moving'));

/** A song striking every stroke, each take in turn. */
function song(): Project {
  const p = newProject('Strokes');
  const t = newTrack('Tabla', { type: 'sampler', pack: ID, name: 'strokes' });
  const keys = [36, 37, 37, 38, 39, 36, 37, 38];
  t.regions = [{ ...newRegion(0, PPQ * 4), notes: keys.map((p, i) => ({ t: (i * PPQ) / 2, d: PPQ / 4, p, v: 100 })) }];
  p.tracks = [t];
  return p;
}
const SONG = song();

/** The song as it sounds from a data folder's packs: every sample of every channel. */
async function render(data: string): Promise<Float32Array[]> {
  const made = await renderSession(SONG, dataFolderSource(data, SONG.id), { sampleRate: RATE, tail: 1 });
  expect(made.errors).toEqual([]);
  return made.channels;
}

/** The largest difference between two renders, sample by sample (0: the same to the bit). */
function difference(a: Float32Array[], b: Float32Array[]): number {
  expect(b.map((c) => c.length)).toEqual(a.map((c) => c.length));
  let most = 0;
  for (const [i, ch] of a.entries()) {
    const other = b[i] as Float32Array;
    for (let k = 0; k < ch.length; k++) most = Math.max(most, Math.abs((ch[k] as number) - (other[k] as number)));
  }
  return most;
}
const loudest = (chs: Float32Array[]) => Math.max(...chs.map((c) => c.reduce((m, x) => Math.max(m, Math.abs(x)), 0)));

const OLD_FILES = Object.keys(before().sums).sort();
const NEW_FILES = Object.keys(after().sums).sort();
const RENAMED = OLD_FILES.filter((f) => f.includes(':'));
const AS_FILES = ['holo-pack.json', ...NEW_FILES.map((f) => `samples/${f}`)].sort();
const WIN = { platform: 'win32' as const };
const said = (lines: string[]): RenameOptions => ({ log: (l) => lines.push(l) });

describe('a pack whose files were renamed, installed under its old names', () => {
  it('has them moved to their new names with no download, and plays the same to the bit', async () => {
    const data = dataDir();
    await install(data, before());
    expect(RENAMED).toHaveLength(4);
    const was = await render(data);
    expect(loudest(was)).toBeGreaterThan(0.05);
    const oldBytes = Object.fromEntries(OLD_FILES.map((f) => [f, readFileSync(samples(data, f))]));
    const asked = host();
    useShippedMaps(pinned(after()));
    // each new file a second name of its old one (nothing copied); the studio told before the old names go
    const shared: boolean[] = [];
    const seen: string[] = [];
    const opts: RenameOptions = {
      placed: (f) => {
        const old = f.replace('sonic-', 'sonic:');
        shared.push(statSync(samples(data, f)).ino === statSync(samples(data, old)).ino);
      },
      switched: (id) => {
        seen.push(id);
        expect(installedPack(packsOf(data), ID)).toEqual(after().map);
        for (const f of RENAMED) expect(existsSync(samples(data, f))).toBe(true);
      },
    };
    expect(await refreshMaps(packsOf(data), opts)).toEqual([NAME]);
    expect(shared).toEqual([true, true, true, true]);
    expect(seen).toEqual([ID]);
    expect(asked).toEqual([]);
    // the new map, its files, and the old names gone
    expect(installedPack(packsOf(data), ID)).toEqual(after().map);
    expect(listing(data)).toEqual(AS_FILES);
    expect(mismatchedFiles(packsOf(data), after().map as never)).toEqual([]);
    for (const f of OLD_FILES) expect(readFileSync(samples(data, f.replace(/:/g, '-')))).toEqual(oldBytes[f]);
    expect(difference(was, await render(data))).toBe(0);
    // the moves are kept (an old name is still answered); and once current, nothing more to do or read
    expect(existsSync(join(packsOf(data), ID, RENAMES_FILE))).toBe(true);
    expect(existsSync(join(packsOf(data), ID, RENAMES_LOCK))).toBe(false);
    const reads: string[] = [];
    hooks.read = (p) => reads.push(p);
    expect(await refreshMaps(packsOf(data))).toEqual([]);
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(reads).toEqual([]);
  });

  it('is done one pack at a time: moved, switched, told and tidied before the next', async () => {
    const data = dataDir();
    await install(data, before());
    await install(data, before('tabla-two'));
    useShippedMaps(pinned(after(), after('tabla-two')));
    const switched: string[] = [];
    let checked = 0;
    const opts: RenameOptions = {
      placed: () => {
        // by the second pack's files, the first pack's old names are gone
        if (switched.length !== 1) return;
        checked++;
        for (const f of RENAMED) expect(existsSync(samples(data, f, switched[0]))).toBe(false);
      },
      switched: (id) => {
        switched.push(id);
      },
    };
    expect((await refreshMaps(packsOf(data), opts)).sort()).toEqual(['Tabla tabla-two, for the tests', NAME].sort());
    expect(switched).toHaveLength(2);
    expect(checked).toBe(4);
  });

  it('goes on where it stopped: part way through its files, or after its map before the old names went', async () => {
    const data = dataDir();
    await install(data, before());
    const was = await render(data);
    const oldMap = mapText(data);
    useShippedMaps(pinned(after()));
    const lines: string[] = [];

    // stopped after its second file
    let placed = 0;
    const stop = (file: string) => {
      if (++placed === 2) throw new Error(`stopped at ${file}`);
    };
    expect(await refreshMaps(packsOf(data), { ...said(lines), placed: stop })).toEqual([]);
    expect(lines).toEqual([expect.stringMatching(/^Tabla, for the tests: moving its files .* stopped \(stopped at/)]);
    // the map is the old one, every old name there: it plays as it did
    expect(mapText(data)).toBe(oldMap);
    for (const f of OLD_FILES) expect(existsSync(samples(data, f))).toBe(true);
    expect(NEW_FILES.filter((f) => existsSync(samples(data, f))).length).toBe(3);
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(difference(was, await render(data))).toBe(0);
    expect(leftovers(data)).toEqual([]);
    expect(existsSync(join(packsOf(data), ID, RENAMES_LOCK))).toBe(false);

    // the next start goes on, and stops after the map is switched (the studio's rescan fails)
    expect(
      await refreshMaps(packsOf(data), {
        switched: () => {
          throw new Error('the studio is gone');
        },
      }),
    ).toEqual([]);
    expect(installedPack(packsOf(data), ID)).toEqual(after().map);
    for (const f of RENAMED) expect(existsSync(samples(data, f))).toBe(true);
    // and a disk lost one of the new files
    rmSync(samples(data, 'strokes/na/sonic-tabla_na.wav'));

    // the next start makes it again from its old one, then lets the old names go
    expect(await refreshMaps(packsOf(data))).toEqual([]);
    expect(listing(data)).toEqual(AS_FILES);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    expect(difference(was, await render(data))).toBe(0);
  });

  it('stopped during a copy, leaves nothing of its own and the old files whole; the next start finishes', async () => {
    const data = dataDir();
    await install(data, before());
    const oldBytes = Object.fromEntries(OLD_FILES.map((f) => [f, readFileSync(samples(data, f))]));
    const oldMap = mapText(data);
    useShippedMaps(pinned(after()));
    // the third copy is stopped half written (the process killed, or the disk full)
    let copies = 0;
    hooks.open = async (p, flags) => {
      const fh = await realFs.open(p, flags);
      if (!p.endsWith('.moving') || !p.includes(join('samples', 'strokes')) || ++copies !== 3) return fh;
      return new Proxy(fh, {
        get(t, k) {
          if (k === 'writeFile')
            return async (bytes: Uint8Array) => {
              await t.write(bytes.subarray(0, bytes.length >> 1));
              throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            };
          const v = Reflect.get(t, k);
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    };
    const lines: string[] = [];
    expect(await refreshMaps(packsOf(data), { ...WIN, ...said(lines) })).toEqual([]);
    expect(lines[0]).toMatch(/ENOSPC/);
    expect(copies).toBe(3);
    // its own half-written copy went; the old map plays its old files, each whole
    expect(leftovers(data)).toEqual([]);
    expect(mapText(data)).toBe(oldMap);
    for (const f of OLD_FILES) expect(readFileSync(samples(data, f))).toEqual(oldBytes[f]);
    delete hooks.open;
    expect(await refreshMaps(packsOf(data), WIN)).toEqual([NAME]);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
  });

  it('goes on past what another run left (a half-written copy, a second name of an old file), and leaves it be', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // what a stopped run of an older HO[LO] left beside two new names
    writeFileSync(`${samples(data, 'strokes/na/sonic-tabla_na.wav')}.moving`, 'half');
    linkSync(
      samples(data, 'strokes/tun/sonic:tabla_tun1.wav'),
      `${samples(data, 'strokes/tun/sonic-tabla_tun1.wav')}.moving`,
    );
    const tun1 = readFileSync(samples(data, 'strokes/tun/sonic:tabla_tun1.wav'));
    expect(await refreshMaps(packsOf(data), WIN)).toEqual([NAME]);
    expect(readFileSync(samples(data, 'strokes/tun/sonic-tabla_tun1.wav'))).toEqual(tun1);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    // another run's: never this one's to remove (it may be going still)
    expect(readFileSync(`${samples(data, 'strokes/na/sonic-tabla_na.wav')}.moving`, 'utf8')).toBe('half');
  });

  it('only gives a copy its name once its sha256 is the one pinned', async () => {
    const data = dataDir();
    await install(data, before());
    const oldMap = mapText(data);
    useShippedMaps(pinned(after()));
    // a copy written wrong (a disk's error): the bytes that land aren't the ones read
    hooks.open = async (p, flags) => {
      const fh = await realFs.open(p, flags);
      if (!p.endsWith('.moving') || !p.includes('sonic-tabla_dhec')) return fh;
      return new Proxy(fh, {
        get(t, k) {
          if (k === 'writeFile')
            return async (bytes: Uint8Array) => {
              const wrong = Buffer.from(bytes);
              wrong[100] = (wrong[100] as number) ^ 1;
              await t.writeFile(wrong);
            };
          const v = Reflect.get(t, k);
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    };
    const lines: string[] = [];
    expect(await refreshMaps(packsOf(data), { ...WIN, ...said(lines) })).toEqual([]);
    expect(lines[0]).toMatch(/sonic-tabla_dhec.wav, copied, isn't the file HO\[LO\] pins/);
    expect(existsSync(samples(data, 'strokes/dhec/sonic-tabla_dhec.wav'))).toBe(false);
    expect(mapText(data)).toBe(oldMap);
    expect(leftovers(data)).toEqual([]);
  });

  it('never switches the map while a file it plays is missing', async () => {
    const data = dataDir();
    await install(data, before());
    const oldMap = mapText(data);
    useShippedMaps(pinned(after()));
    // a file both maps play goes while the others move (a cleaner, a disk)
    const lines: string[] = [];
    const placed = () => rmSync(samples(data, 'strokes/ge/tabla_ge.wav'), { force: true });
    expect(await refreshMaps(packsOf(data), { ...said(lines), placed })).toEqual([]);
    expect(lines[0]).toMatch(/strokes\/ge\/tabla_ge.wav went missing/);
    expect(mapText(data)).toBe(oldMap);
    for (const f of RENAMED) expect(existsSync(samples(data, f))).toBe(true);
  });

  it('on Windows, copies each stream to its file, then lets go of the empty file that held them', async () => {
    // On Windows "strokes/tun/sonic:tabla_tun1.wav" is the stream "tabla_tun1.wav" of an empty file
    // "strokes/tun/sonic". Here (no streams) that's a file of that name, and the empty file beside it.
    const data = dataDir();
    await install(data, before());
    const was = await render(data);
    const holders = [...new Set(RENAMED.map((f) => f.slice(0, f.indexOf(':'))))];
    for (const h of holders) writeFileSync(samples(data, h), '');
    useShippedMaps(pinned(after()));
    // a stream has no name to give a second one: none is asked for
    const linked: string[] = [];
    hooks.link = async (s, d) => {
      linked.push(d);
      return realFs.link(s, d);
    };
    const copied: string[] = [];
    expect(await refreshMaps(packsOf(data), { ...WIN, placed: (f) => copied.push(f) })).toEqual([NAME]);
    expect(linked).toEqual([]);
    expect(copied).toHaveLength(4);
    for (const f of NEW_FILES.filter((x) => x.includes('sonic-'))) expect(statSync(samples(data, f)).nlink).toBe(1);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    // the empty files went (on Windows their streams with them)
    for (const h of holders) expect(existsSync(samples(data, h))).toBe(false);
    expect(difference(was, await render(data))).toBe(0);
  });

  it('on Windows, waits for room on its disk before copying, and tries again at the next start', async () => {
    const data = dataDir();
    await install(data, before());
    const oldMap = mapText(data);
    const files = listing(data);
    useShippedMaps(pinned(after()));
    const lines: string[] = [];
    expect(await refreshMaps(packsOf(data), { ...WIN, ...said(lines), free: async () => 1000 })).toEqual([]);
    expect(lines[0]).toMatch(/hasn't room for the copies/);
    expect(mapText(data)).toBe(oldMap);
    expect(listing(data)).toEqual(files);
    // not a refusal: the next start, with room, moves them
    expect(existsSync(join(packsOf(data), ID, RENAMES_REFUSED))).toBe(false);
    expect(await refreshMaps(packsOf(data), { ...WIN, free: async () => 1e12 })).toEqual([NAME]);
  });
});

describe('a rename that is not safe: the pack plays its installed map, and it is said once', () => {
  it("never moves a file that isn't the one pinned, or over another file", async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // one of its files isn't the one HO[LO] pins (edited by its owner, or a disk's error)
    const odd = samples(data, 'strokes/tun/sonic:tabla_tun2.wav');
    writeFileSync(odd, 'not the stroke');
    const oldMap = mapText(data);
    const files = listing(data);
    const lines: string[] = [];
    expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    // nothing moved, nothing made, nothing gone: not even the files that are right
    expect(mapText(data)).toBe(oldMap);
    expect(listing(data)).toEqual(files);
    expect(readFileSync(odd, 'utf8')).toBe('not the stroke');
    expect(lines).toEqual([
      expect.stringMatching(
        /^Tabla, for the tests: its files weren't moved .*no file here is strokes\/tun\/sonic-tabla_tun2.wav's bytes.*pnpm packs install tabla-test/,
      ),
    ]);

    // said once: the next start reads none of its files for it, until its map, the lock or one of its
    // renamed files changes
    const reads: string[] = [];
    hooks.read = (p) => reads.push(p);
    expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(reads).toEqual([]);
    useShippedMaps(pinned({ ...after(), map: { ...after().map, credit: 'A newer credit' } as PackManifest }));
    expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
    expect(lines).toHaveLength(2);
    expect(reads.length).toBeGreaterThan(0);
    // the command line looks again, whatever was found before
    reads.length = 0;
    const again: string[] = [];
    expect(await refreshMaps(packsOf(data), { ...said(again), again: true })).toEqual([]);
    expect(again).toEqual([lines[1]]);
    expect(reads.length).toBeGreaterThan(0);

    // its files right again, but something else under one of the new names: never replaced
    const other = dataDir();
    await install(other, before());
    useShippedMaps(pinned(after()));
    const there = samples(other, 'strokes/na/sonic-tabla_na.wav');
    writeFileSync(there, 'a file of yours');
    const otherFiles = listing(other);
    expect(await refreshMaps(packsOf(other), said(lines))).toEqual([]);
    expect(lines[2]).toMatch(/sonic-tabla_na.wav is there already/);
    expect(listing(other)).toEqual(otherFiles);
    expect(readFileSync(there, 'utf8')).toBe('a file of yours');
  });

  it('leaves a rename only by case, or a source that changed otherwise, as it was', async () => {
    // "Tabla_na.wav" to "tabla_na.wav" is one file where case doesn't count (Windows, macOS)
    const upper = (d: string) => NEW(d).replace(/tabla/, 'Tabla');
    const data = dataDir();
    await install(data, tabla(upper));
    useShippedMaps(pinned(after()));
    const files = listing(data);
    const lines: string[] = [];
    expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
    expect(lines[0]).toMatch(/renamed only by case/);
    expect(listing(data)).toEqual(files);
    expect(installedPack(packsOf(data), ID)).toEqual(tabla(upper).map);

    // what a file is made from changed too: its bytes may have, so it waits for a reinstall
    const a = before().map.source as unknown as { files: Record<string, MixRecipe> };
    const b = structuredClone(after().map.source) as unknown as { files: Record<string, MixRecipe> };
    expect(sameButNames(a as never, b as never)).toBe(true);
    (b.files['strokes/ge/tabla_ge.wav'] as MixRecipe).fadeOut = 32;
    expect(sameButNames(a as never, b as never)).toBe(false);
    const c = structuredClone(after().map.source) as unknown as { files: Record<string, MixRecipe> };
    (c.files['strokes/na/sonic-tabla_na.wav'] as MixRecipe).frames -= 1;
    expect(sameButNames(a as never, c as never)).toBe(false);
    expect(sameButNames({ kind: 'git', url: 'x' } as never, { kind: 'git', url: 'x' } as never)).toBe(false);
  });

  it('a read-only pack folder: nothing changes, and it plays its old map', async () => {
    const data = dataDir();
    await install(data, before());
    const dir = join(packsOf(data), ID);
    const all = [
      dir,
      ...readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => join(e.parentPath, e.name)),
    ];
    for (const d of all) chmodSync(d, 0o555);
    try {
      useShippedMaps(pinned(after()));
      const lines: string[] = [];
      expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
      expect(lines[0]).toMatch(/its folder can't be written/);
      expect(await tidyRenamed(packsOf(data))).toBe(0);
      expect(zoneFiles(data).every((f) => existsSync(samples(data, f)))).toBe(true);
      expect(zoneFiles(data).some((f) => f.includes(':'))).toBe(true);
    } finally {
      for (const d of all) chmodSync(d, 0o755);
    }
  });
});

describe('one HO[LO] at a time on a pack (a second server, a refresh while one starts)', () => {
  it('leaves a pack another HO[LO] is moving to it, and takes over a lock left by one that stopped', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const lock = join(packsOf(data), ID, RENAMES_LOCK);
    const oldMap = mapText(data);
    const lines: string[] = [];
    // held by a HO[LO] that's still going, in another process here
    const going = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
    try {
      writeFileSync(lock, JSON.stringify({ pid: going.pid, host: hostname(), started: Date.now(), run: 'r' }));
      expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
      expect(lines[0]).toMatch(/another HO\[LO\] \(process \d+\) is moving its files/);
      expect(mapText(data)).toBe(oldMap);
    } finally {
      going.kill();
    }
    // on another computer (a container on the same folder), not long ago: still held, even with a
    // process id that's no process here (it means nothing here)
    const gone = spawnSync(process.execPath, ['-e', '']).pid as number;
    writeFileSync(lock, JSON.stringify({ pid: gone, host: 'elsewhere', started: Date.now() }));
    expect(await refreshMaps(packsOf(data))).toEqual([]);
    expect(readFileSync(lock, 'utf8')).toContain('elsewhere');
    // its process gone, here: taken over
    writeFileSync(lock, JSON.stringify({ pid: gone, host: hostname(), started: Date.now() }));
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
    expect(existsSync(lock)).toBe(false);

    // elsewhere and not touched for long (a container that stopped): taken over too
    const other = dataDir();
    await install(other, before());
    useShippedMaps(pinned(after()));
    const stale = join(packsOf(other), ID, RENAMES_LOCK);
    writeFileSync(stale, JSON.stringify({ pid: 1, host: 'elsewhere', started: 0 }));
    utimesSync(stale, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    expect(await refreshMaps(packsOf(other))).toEqual([NAME]);
  });

  it('two at once: one moves the files, the other leaves them, and no installed file is ever written into', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const oldBytes = Object.fromEntries(OLD_FILES.map((f) => [f, readFileSync(samples(data, f))]));
    // every file opened for writing: a new one, never one that's there (another run's second name of an old file)
    const writes: string[] = [];
    hooks.open = async (p, flags) => {
      if (flags !== 'r') writes.push(flags);
      return realFs.open(p, flags);
    };
    // the link step slowed, so the two overlap
    hooks.link = async (s, d) => {
      await new Promise((r) => setTimeout(r, 5));
      return realFs.link(s, d);
    };
    const linesA: string[] = [];
    const linesB: string[] = [];
    const [a, b] = await Promise.all([
      refreshMaps(packsOf(data), { ...WIN, ...said(linesA) }),
      refreshMaps(packsOf(data), said(linesB)),
    ]);
    expect([...a, ...b]).toEqual([NAME]);
    expect([...linesA, ...linesB]).toEqual([expect.stringMatching(/another HO\[LO\] .* is moving its files/)]);
    expect(writes.length).toBeGreaterThan(0);
    expect(new Set(writes)).toEqual(new Set(['wx']));
    for (const f of OLD_FILES) expect(readFileSync(samples(data, f.replace(/:/g, '-')))).toEqual(oldBytes[f]);
    expect(await refreshMaps(packsOf(data))).toEqual([]);
    expect(leftovers(data)).toEqual([]);
  });
});

describe('`pnpm packs refresh`', () => {
  it("never writes a map naming files that aren't here: a pack whose rename was refused plays its old names", async () => {
    const data = dataDir();
    await install(data, before());
    writeFileSync(samples(data, 'strokes/tun/sonic:tabla_tun2.wav'), 'not the stroke');
    useShippedMaps(pinned(after()));
    // what packs-cli.ts does for `refresh`; and refreshPack itself, asked for the new map
    await refreshMaps(packsOf(data));
    await tidyRenamed(packsOf(data));
    expect(refreshPack(packsOf(data), after().map as never)).toBe(false);
    expect(zoneFiles(data).filter((f) => !existsSync(samples(data, f)))).toEqual([]);
    expect(installedPack(packsOf(data), ID)).toEqual(before().map);
    // a map whose samples are the same and all here: written
    const same = { ...before().map, credit: 'A newer credit' } as PackManifest;
    expect(refreshPack(packsOf(data), same as never)).toBe(true);
    // nor one whose samples changed (its source), though every name it plays is here
    const remade = structuredClone(before().map) as unknown as { source: { files: Record<string, MixRecipe> } };
    (remade.source.files['strokes/ge/tabla_ge.wav'] as MixRecipe).fadeOut = 32;
    expect(refreshPack(packsOf(data), remade as never)).toBe(false);
    expect(installedPack(packsOf(data), ID)).toEqual(same);
    // nor one naming a file that's gone, though its source is the same
    rmSync(samples(data, 'strokes/ge/tabla_ge.wav'));
    expect(refreshPack(packsOf(data), before().map as never)).toBe(false);
  });
});

describe('an old name asked for after the update (a studio tab open across it, a server not told)', () => {
  it('is answered with its new file, the same bytes; a new name only once its bytes are checked', async () => {
    const data = dataDir();
    await install(data, before());
    // the server running (its Packs read at start), a tab that read the old instrument map
    const packs = new Packs(packsOf(data));
    const tabMap = zoneFiles(data);
    const oldBytes = Object.fromEntries(tabMap.map((f) => [f, readFileSync(samples(data, f))]));
    expect((await Promise.all(tabMap.map((f) => packs.file(ID, f)))).every((p) => p !== null)).toBe(true);
    // a `pnpm packs refresh` that didn't reach it (another port): its map stays the old one
    useShippedMaps(pinned(after()));
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
    for (const f of RENAMED) expect(existsSync(samples(data, f))).toBe(false);
    // each answered with its new file, its bytes checked (nothing said of a file played as it is)
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const f of tabMap) {
        const path = await packs.file(ID, f);
        expect(path).not.toBeNull();
        expect(readFileSync(path as string)).toEqual(oldBytes[f]);
      }
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
    }
    // and once it reads the new map, the new names
    packs.scan();
    for (const f of NEW_FILES) expect(await packs.file(ID, f)).toBe(samples(data, f));

    // a new file that isn't the bytes moved there, with no old one that is (its owner edited it): played
    // as it is, as a pack that never moved plays its files, and said once
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const edited = new Packs(packsOf(data));
      const na = samples(data, 'strokes/na/sonic-tabla_na.wav');
      writeFileSync(na, 'my own stroke');
      expect(await edited.file(ID, 'strokes/na/sonic-tabla_na.wav')).toBe(na);
      expect(await edited.file(ID, 'strokes/na/sonic:tabla_na.wav')).toBe(na);
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringMatching(/sonic-tabla_na.wav isn't the file HO\[LO\] moved there/),
      ]);
      // nor a name outside the pack, whatever its moves say
      expect(await edited.file(ID, '../../tabla-test/holo-pack.json')).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('a new name that is not right yet is answered with its old file while that is there', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // stopped after the map was switched, before the old names went; then a new file (a copy: Windows)
    // lost its bytes
    await refreshMaps(packsOf(data), {
      ...WIN,
      switched: () => {
        throw new Error('stopped');
      },
    });
    writeFileSync(samples(data, 'strokes/dhec/sonic-tabla_dhec.wav'), 'half');
    const packs = new Packs(packsOf(data));
    expect(await packs.file(ID, 'strokes/dhec/sonic-tabla_dhec.wav')).toBe(
      samples(data, 'strokes/dhec/sonic:tabla_dhec.wav'),
    );
  });
});

/** A pack as a stopped or later state left it: its map naming `plays`, these files, and these moves. */
async function laidOut(files: Record<string, string>, plays: string[], moves: Move[]): Promise<string> {
  const data = dataDir();
  const dir = join(packsOf(data), ID);
  mkdirSync(join(dir, 'samples'), { recursive: true });
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, 'samples', f)), { recursive: true });
    writeFileSync(join(dir, 'samples', f), text);
  }
  const map = {
    format: 'holo-pack',
    version: 1,
    id: ID,
    name: NAME,
    license: 'CC0-1.0',
    credit: 'for the tests',
    source: { kind: 'mix', files: {} },
    root: 'samples',
    instruments: [{ name: 'strokes', zones: plays.map((file) => ({ file })) }],
  };
  writeFileSync(join(dir, 'holo-pack.json'), `${JSON.stringify(map)}\n`);
  await writeMoves(dir, moves);
  return data;
}
const S = (text: string) => sha256(Buffer.from(text));
const there = (data: string, f: string) => existsSync(samples(data, f));

describe('the old names, once the map plays the new ones: each goes only where that is safe', () => {
  it('goes when the map plays its new name, holding its bytes', async () => {
    const data = await laidOut(
      { 'a/old.wav': 'A', 'a/new.wav': 'A' },
      ['a/new.wav'],
      [['a/old.wav', 'a/new.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(data))).toBe(1);
    expect(there(data, 'a/old.wav')).toBe(false);
  });

  it('stays while the map plays it', async () => {
    const data = await laidOut(
      { 'a/old.wav': 'A', 'a/new.wav': 'A' },
      ['a/old.wav', 'a/new.wav'],
      [['a/old.wav', 'a/new.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(there(data, 'a/old.wav')).toBe(true);
  });

  it("stays while the map doesn't play its new name", async () => {
    const data = await laidOut(
      { 'a/old.wav': 'A', 'a/new.wav': 'A', 'a/third.wav': 'A' },
      ['a/third.wav'],
      [['a/old.wav', 'a/new.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(there(data, 'a/old.wav')).toBe(true);
  });

  it('stays when its new name is it but for case, or the map plays another name it is where case does not count', async () => {
    const byCase = await laidOut(
      { 'a/Old.wav': 'A', 'a/old.wav': 'A' },
      ['a/old.wav'],
      [['a/Old.wav', 'a/old.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(byCase))).toBe(0);
    expect(there(byCase, 'a/Old.wav')).toBe(true);
    const twin = await laidOut(
      { 'a/x.wav': 'A', 'a/new.wav': 'A', 'a/X.wav': 'B' },
      ['a/new.wav', 'a/X.wav'],
      [['a/x.wav', 'a/new.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(twin))).toBe(0);
    expect(there(twin, 'a/x.wav')).toBe(true);
  });

  it("stays when it isn't the bytes moved (its owner put another file there)", async () => {
    const data = await laidOut(
      { 'a/old.wav': 'mine', 'a/new.wav': 'A' },
      ['a/new.wav'],
      [['a/old.wav', 'a/new.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(readFileSync(samples(data, 'a/old.wav'), 'utf8')).toBe('mine');
  });

  it("stays when its new file isn't right and can't be made again from it", async () => {
    const data = await laidOut(
      { 'a/old.wav': 'B', 'a/new.wav': 'C' },
      ['a/new.wav'],
      [['a/old.wav', 'a/new.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(there(data, 'a/old.wav')).toBe(true);
  });

  it("keeps the owner's own files, and a Windows holder that has data of its own", async () => {
    const data = dataDir();
    await install(data, before());
    writeFileSync(samples(data, 'strokes/tun/sonic'), 'my own notes');
    writeFileSync(samples(data, 'strokes/dhec/sonic'), '');
    writeFileSync(samples(data, 'strokes/dhec/my-take.wav'), 'mine');
    writeFileSync(join(packsOf(data), ID, 'README.txt'), 'mine');
    useShippedMaps(pinned(after()));
    expect(await refreshMaps(packsOf(data), WIN)).toEqual([NAME]);
    expect(readFileSync(samples(data, 'strokes/tun/sonic'), 'utf8')).toBe('my own notes');
    expect(existsSync(samples(data, 'strokes/dhec/sonic'))).toBe(false);
    expect(readFileSync(samples(data, 'strokes/dhec/my-take.wav'), 'utf8')).toBe('mine');
    expect(readFileSync(join(packsOf(data), ID, 'README.txt'), 'utf8')).toBe('mine');
  });

  it('on Windows, keeps a holder the map plays, or plays a stream of; lets go of one whose streams all moved', async () => {
    const plays = await laidOut(
      { 'a/sp': '', 'a/sp:x.wav': 'A', 'a/sp-x.wav': 'A' },
      ['a/sp-x.wav', 'a/sp'],
      [['a/sp:x.wav', 'a/sp-x.wav', S('A')]],
    );
    await tidyRenamed(packsOf(plays), WIN);
    expect(there(plays, 'a/sp')).toBe(true);
    const stream = await laidOut(
      { 'a/sp': '', 'a/sp:x.wav': 'A', 'a/sp-x.wav': 'A', 'a/sp:y.wav': 'B' },
      ['a/sp-x.wav', 'a/sp:y.wav'],
      [['a/sp:x.wav', 'a/sp-x.wav', S('A')]],
    );
    await tidyRenamed(packsOf(stream), WIN);
    expect(there(stream, 'a/sp')).toBe(true);
    const done = await laidOut(
      { 'a/sp': '', 'a/sp:x.wav': 'A', 'a/sp-x.wav': 'A' },
      ['a/sp-x.wav'],
      [['a/sp:x.wav', 'a/sp-x.wav', S('A')]],
    );
    expect(await tidyRenamed(packsOf(done), WIN)).toBe(1);
    expect(there(done, 'a/sp')).toBe(false);
  });

  it("on Windows, keeps a holder one of whose streams isn't under its new name", async () => {
    const data = await laidOut(
      { 'a/sp': '', 'a/sp:x.wav': 'A', 'a/sp-x.wav': 'A', 'a/sp:y.wav': 'B', 'a/sp-y.wav': 'C' },
      ['a/sp-x.wav', 'a/sp-y.wav'],
      [
        ['a/sp:x.wav', 'a/sp-x.wav', S('A')],
        ['a/sp:y.wav', 'a/sp-y.wav', S('Y')],
      ],
    );
    expect(await tidyRenamed(packsOf(data), WIN)).toBe(0);
    expect(there(data, 'a/sp')).toBe(true);
  });
});

describe('the pack installed from scratch', () => {
  it('gets the new names, and plays as the moved one does', async () => {
    const moved = dataDir();
    await install(moved, before());
    useShippedMaps(pinned(after()));
    await refreshMaps(packsOf(moved));

    const fresh = dataDir();
    await install(fresh, after());
    expect(listing(fresh)).toEqual(AS_FILES);
    expect(listing(fresh).some((f) => f.includes(':'))).toBe(false);
    expect(installedPack(packsOf(fresh), ID)).toEqual(after().map);
    expect(difference(await render(moved), await render(fresh))).toBe(0);
    for (const f of NEW_FILES) expect(readFileSync(samples(fresh, f))).toEqual(readFileSync(samples(moved, f)));
  });
});

describe('the details that keep it right (each fails without its guard)', () => {
  it('looks again at a refusal it found reading a file it could not', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // one old file can't be read at this start (another program holds it, a disk's hiccup)
    const f = samples(data, 'strokes/tun/sonic:tabla_tun2.wav');
    chmodSync(f, 0o000);
    const lines: string[] = [];
    try {
      expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
    } finally {
      chmodSync(f, 0o644);
    }
    expect(lines.join('\n')).toMatch(/couldn't be read/);
    // not kept: the next start looks, and moves them
    expect(existsSync(join(packsOf(data), ID, RENAMES_REFUSED))).toBe(false);
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
  });

  it('keeps a refusal for a file that is not the one pinned only until that file is put right', async () => {
    // a file that isn't the one pinned: kept, until that file is put right
    const other = dataDir();
    await install(other, before());
    useShippedMaps(pinned(after()));
    const odd = samples(other, 'strokes/tun/sonic:tabla_tun2.wav');
    const right = readFileSync(odd);
    writeFileSync(odd, 'not the stroke');
    expect(await refreshMaps(packsOf(other))).toEqual([]);
    expect(existsSync(join(packsOf(other), ID, RENAMES_REFUSED))).toBe(true);
    writeFileSync(odd, right);
    expect(await refreshMaps(packsOf(other))).toEqual([NAME]);
  });

  it("keeps a refusal for an old file that isn't there until it's back, reading and saying nothing till then", async () => {
    const third = dataDir();
    await install(third, before());
    useShippedMaps(pinned(after()));
    const dhec = samples(third, 'strokes/dhec/sonic:tabla_dhec.wav');
    const aside = `${dhec}.kept`;
    copyFileSync(dhec, aside);
    rmSync(dhec);
    const why: string[] = [];
    expect(await refreshMaps(packsOf(third), said(why))).toEqual([]);
    expect(why[0]).toMatch(/strokes\/dhec\/sonic:tabla_dhec.wav isn't here/);
    expect(existsSync(join(packsOf(third), ID, RENAMES_REFUSED))).toBe(true);
    const reads: string[] = [];
    hooks.read = (p) => reads.push(p);
    expect(await refreshMaps(packsOf(third), said(why))).toEqual([]);
    expect(why).toHaveLength(1);
    expect(reads).toEqual([]);
    // back: the next start looks, and moves them
    copyFileSync(aside, dhec);
    rmSync(aside);
    expect(await refreshMaps(packsOf(third))).toEqual([NAME]);
  });

  it("keeps a refusal for a file both maps play that isn't there until it's back", async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const ge = samples(data, 'strokes/ge/tabla_ge.wav');
    const bytes = readFileSync(ge);
    rmSync(ge);
    const why: string[] = [];
    expect(await refreshMaps(packsOf(data), said(why))).toEqual([]);
    expect(why[0]).toMatch(/1 of its files aren't here, e.g. strokes\/ge\/tabla_ge.wav/);
    expect(await refreshMaps(packsOf(data), said(why))).toEqual([]);
    expect(why).toHaveLength(1);
    writeFileSync(ge, bytes);
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
  });

  it('looks again at a file put right from a backup that keeps its old size and times', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const f = samples(data, 'strokes/tun/sonic:tabla_tun2.wav');
    const good = readFileSync(f);
    // (its times whole seconds, as a backup keeps them)
    const t = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    utimesSync(f, t, t);
    const st = statSync(f);
    // damaged in place: the same size, the same time (a disk's bit rot)
    const bad = Buffer.from(good);
    bad[100] = (bad[100] as number) ^ 0xff;
    writeFileSync(f, bad);
    utimesSync(f, st.atime, st.mtime);
    expect(await refreshMaps(packsOf(data))).toEqual([]);
    expect(existsSync(join(packsOf(data), ID, RENAMES_REFUSED))).toBe(true);
    // put right from a backup that keeps times (cp -p, rsync): its change time is the restore's
    const restored = `${f}.restored`;
    writeFileSync(restored, good);
    utimesSync(restored, st.atime, st.mtime);
    rmSync(f);
    linkSync(restored, f);
    rmSync(restored);
    expect(statSync(f).size).toBe(st.size);
    expect(statSync(f).mtimeMs).toBe(st.mtimeMs);
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
  });

  it("takes over a lock with this process's id that none of its runs holds (a restarted container)", async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // left by the server before this one, killed part way: the same computer's name, the same process id
    writeFileSync(
      join(packsOf(data), ID, RENAMES_LOCK),
      JSON.stringify({ pid: process.pid, host: hostname(), started: Date.now() - 5000, run: 'a-run-that-stopped' }),
    );
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
  });

  it('takes over a stale lock only if what it moved aside is the one it read', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const lock = join(packsOf(data), ID, RENAMES_LOCK);
    writeFileSync(lock, JSON.stringify({ pid: 1, host: 'elsewhere', started: 0 }));
    utimesSync(lock, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    // between reading the stale lock and moving it aside, another HO[LO] took it over and holds it
    const fresh = JSON.stringify({ pid: 1, host: 'elsewhere-too', started: Date.now() });
    hooks.rename = async (a, b) => {
      if (a === lock && b.endsWith('.moving')) {
        delete hooks.rename;
        writeFileSync(lock, fresh);
      }
      return realFs.rename(a, b);
    };
    const lines: string[] = [];
    expect(await refreshMaps(packsOf(data), said(lines))).toEqual([]);
    expect(lines[0]).toMatch(/another HO\[LO\] is moving its files/);
    // its lock put back as it was
    expect(readFileSync(lock, 'utf8')).toBe(fresh);
    for (const f of RENAMED) expect(existsSync(samples(data, f))).toBe(true);
  });

  it('lets go only of its own lock, and says it is still at it as each file moves', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const lock = join(packsOf(data), ID, RENAMES_LOCK);
    const touched: number[] = [];
    let placed = 0;
    const theirs = JSON.stringify({ pid: 1, host: 'elsewhere', started: Date.now() });
    const opts: RenameOptions = {
      placed: () => {
        placed++;
        touched.push(statSync(lock).mtimeMs);
        // as if not touched for long
        utimesSync(lock, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
        // the last file: another HO[LO] took the lock over meanwhile (a clock behind, say)
        if (placed === 4) writeFileSync(lock, theirs);
      },
    };
    expect(await refreshMaps(packsOf(data), opts)).toEqual([NAME]);
    // each file moved said so (the lock touched since it was made old)
    for (const t of touched.slice(1)) expect(Date.now() - t).toBeLessThan(60_000);
    // and the lock that isn't its own is left
    expect(readFileSync(lock, 'utf8')).toBe(theirs);
  });

  it("sweeps what stopped runs left (theirs gone, this process's, or old), never a running one's", async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const going = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
    try {
      const gone = spawnSync(process.execPath, ['-e', '']).pid as number;
      const at = (pid: number, hex: string) => `${samples(data, 'strokes/na/sonic-tabla_na.wav')}.${pid}-${hex}.moving`;
      const dead = at(gone, 'a1a1a1a1a1a1');
      const ours = at(process.pid, 'b2b2b2b2b2b2');
      const old = at(going.pid as number, 'c3c3c3c3c3c3');
      const live = at(going.pid as number, 'd4d4d4d4d4d4');
      const mine = `${samples(data, 'strokes/na/my-take.wav')}`;
      for (const f of [dead, ours, old, live, mine]) writeFileSync(f, 'half a copy');
      utimesSync(old, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
      expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
      expect([dead, ours, old].filter((f) => existsSync(f))).toEqual([]);
      expect(existsSync(live)).toBe(true);
      expect(readFileSync(mine, 'utf8')).toBe('half a copy');
    } finally {
      going.kill();
    }
  });

  it('keeps the moves made before when it writes new ones, and reads the record again when it changes', async () => {
    const data = await laidOut({ 'a/c.wav': 'A' }, ['a/c.wav'], [['a/a.wav', 'a/b.wav', S('A')]]);
    const dir = join(packsOf(data), ID);
    const root = join(dir, 'samples');
    const moved = new MovedFiles();
    // read once: a's moves to b (not here) say nothing of c yet
    expect(await moved.file(dir, root, 'a/b.wav')).toBeNull();
    // a second update moved b to c: written beside the first
    await writeMoves(dir, [['a/b.wav', 'a/c.wav', S('A')]]);
    expect(movesIn(dir)).toEqual([
      ['a/a.wav', 'a/b.wav', S('A')],
      ['a/b.wav', 'a/c.wav', S('A')],
    ]);
    // the record read again: a tab from before both, and one from between them
    expect(await moved.file(dir, root, 'a/a.wav')).toBe(join(root, 'a/c.wav'));
    expect(await moved.file(dir, root, 'a/b.wav')).toBe(join(root, 'a/c.wav'));
  });

  it('never answers with a file outside the pack, whatever its moves say', async () => {
    const data = await laidOut({}, [], []);
    const dir = join(packsOf(data), ID);
    const root = join(dir, 'samples');
    writeFileSync(join(dir, 'outside.txt'), 'A');
    writeFileSync(
      join(dir, RENAMES_FILE),
      `${JSON.stringify({
        moves: [
          ['a/x.wav', '../outside.txt', S('A')],
          ['../outside.txt', 'a/y.wav', S('A')],
        ],
      })}\n`,
    );
    const moved = new MovedFiles();
    expect(await moved.file(dir, root, 'a/x.wav')).toBeNull();
    expect(await moved.file(dir, root, '../outside.txt')).toBeNull();
  });
});

describe('a HO[LO] that waited for the lock', () => {
  it('reads the map again once it has it: moved meanwhile by another, there is nothing for it to do', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // what this one read before the other HO[LO] moved the files and let the lock go
    const was = installedPack(packsOf(data), ID) as never;
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
    const record = readFileSync(join(packsOf(data), ID, RENAMES_FILE), 'utf8');
    const switched = vi.fn();
    const r = await upgradePack(join(packsOf(data), ID), was, after().map as never, after().sums, 'pin', {
      switched,
    });
    expect(r).toEqual({ current: true });
    // the studio told all the same: this one may have read the old map before the other switched it
    expect(switched).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(packsOf(data), ID, RENAMES_FILE), 'utf8')).toBe(record);
    expect(existsSync(join(packsOf(data), ID, RENAMES_REFUSED))).toBe(false);
  });
});

describe('the sweep, and an edited file', () => {
  it('sweeps only the folders a run writes in: never a file outside the pack, through a link', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const dir = join(packsOf(data), ID);
    const outside = mkdtempSync(join(work, 'outside-'));
    const dead = spawnSync(process.execPath, ['-e', '']).pid as number;
    const put = (p: string, age = 0) => {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, 'x');
      if (age) utimesSync(p, new Date(Date.now() - age), new Date(Date.now() - age));
    };
    // the owner's files, some with names near a run's own
    const mine = [
      samples(data, 'strokes/dhec/my-take.wav'),
      samples(data, 'strokes/dhec/my-take.wav.moving'),
      samples(data, 'strokes/dhec/my-take.1-ABCDEFABCDEF.moving'),
      samples(data, 'strokes/dhec/my-take.1-abcdefabcde.moving'),
      join(dir, 'notes.txt'),
    ];
    for (const p of mine) put(p);
    // a stopped run's (its process gone), and one long untouched
    const left = [
      samples(data, `strokes/na/sonic-tabla_na.wav.${dead}-0123456789ab.moving`),
      join(dir, `holo-pack.json.${dead}-0123456789ab.moving`),
      join(dir, `${RENAMES_FILE}.${process.ppid}-0123456789ab.moving`),
    ];
    put(left[0] as string);
    put(left[1] as string);
    put(left[2] as string, 3600_000);
    // outside the pack, through links in it (a folder elsewhere, and a folder of it): never looked at
    const far = join(outside, `keep.${dead}-0123456789ab.moving`);
    put(far);
    // (a link with a run's kind of name is no run's: runs make no links)
    const named = samples(data, `strokes/na/x.wav.${dead}-0123456789ab.moving`);
    symlinkSync(far, named);
    symlinkSync(outside, samples(data, 'strokes/linked'));
    symlinkSync(outside, join(dir, 'linked'));
    // nor a folder its map plays from that is a link out of the pack
    const elsewhere = mkdtempSync(join(work, 'elsewhere-'));
    copyFileSync(samples(data, 'strokes/ge/tabla_ge.wav'), join(elsewhere, 'tabla_ge.wav'));
    rmSync(samples(data, 'strokes/ge'), { recursive: true });
    symlinkSync(elsewhere, samples(data, 'strokes/ge'));
    const there = join(elsewhere, `tabla_ge.wav.${dead}-0123456789ab.moving`);
    put(there);
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
    for (const p of mine) expect(existsSync(p)).toBe(true);
    for (const p of left) expect(existsSync(p)).toBe(false);
    expect(existsSync(far)).toBe(true);
    expect(existsSync(named)).toBe(true);
    expect(existsSync(there)).toBe(true);
  });

  it('finishes at once when a pack has links back into itself', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    const dir = join(packsOf(data), ID);
    for (const at of [dir, samples(data, 'strokes/na')]) {
      symlinkSync('.', join(at, 'a'));
      symlinkSync('.', join(at, 'b'));
    }
    const started = Date.now();
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
    expect(await tidyRenamed(packsOf(data))).toBe(0);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('reads an edited file once, and again only once it changes', async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    expect(await refreshMaps(packsOf(data))).toEqual([NAME]);
    const na = samples(data, 'strokes/na/sonic-tabla_na.wav');
    writeFileSync(na, 'my own stroke');
    const packs = new Packs(packsOf(data));
    // (read off the server's thread, by the request hash worker: each read counted as it's asked of it)
    const reads: string[] = [];
    const onThread: string[] = [];
    hooks.readWhole = (p) => {
      if (p === na) onThread.push(p);
    };
    const whole = packs.hasher.whole.bind(packs.hasher);
    const spy = vi.spyOn(packs.hasher, 'whole').mockImplementation((p) => {
      if (p === na) reads.push(p);
      return whole(p);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (let i = 0; i < 3; i++) expect(await packs.file(ID, 'strokes/na/sonic-tabla_na.wav')).toBe(na);
      expect(reads).toHaveLength(1);
      // edited again: read again
      writeFileSync(na, 'my own stroke, longer');
      expect(await packs.file(ID, 'strokes/na/sonic-tabla_na.wav')).toBe(na);
      expect(reads).toHaveLength(2);
      // (never read whole on the server's thread)
      expect(spy).toHaveBeenCalled();
      expect(onThread).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
