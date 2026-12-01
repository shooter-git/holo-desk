/**
 * A pinned pack whose files the packs repository renamed (their bytes the same: "sonic:tabla_dhec.wav",
 * a stream on Windows, is "sonic-tabla_dhec.wav" now): where it's installed, a new HO[LO] moves each
 * file to its new name with no download, and its songs play the same to the bit. Stopped part way, the
 * next start goes on; a file that isn't the one pinned is never moved; anything it can't do safely is
 * left as it was, the installed map playing. An install from scratch gets the new names.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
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
  tidyRenamed,
  useShippedMaps,
} from '../src/pack-install.ts';
import { RENAMES_FILE, sameButNames } from '../src/pack-renames.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-pack-renames-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => {
  useShippedMaps(undefined);
  vi.unstubAllGlobals();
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

/** The pack as the packs repository maps it, its files named by `name`, and their sha256. */
function tabla(name: (download: string) => string): { map: PackManifest; sums: Record<string, string> } {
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
    id: ID,
    name: 'Tabla, for the tests',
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
const before = () => tabla(OLD);
const after = () => tabla(NEW);

/** The packs repository at a commit pinning this map of the pack. */
function pinned({ map, sums }: { map: PackManifest; sums: Record<string, string> }): PackMaps {
  const commit = sha256(Buffer.from(JSON.stringify(map))).slice(0, 40);
  const texts = new Map([
    [`packs/${ID}/pack.json`, `${JSON.stringify(map, null, 1)}\n`],
    [`packs/${ID}/files.sha256`, formatChecksums(sums)],
  ]);
  const lock: PackLock = {
    format: 'holo-packs-lock',
    version: 1,
    repo: 'test/packs',
    commit,
    packs: { [ID]: packSha256(pinPack(map, sums)) },
  };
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
async function install(data: string, pin: ReturnType<typeof tabla>): Promise<void> {
  useShippedMaps(pinned(pin));
  host();
  const r = await installPack(join(data, 'packs'), ID);
  expect(r).toMatchObject({ present: packFiles(pin.map as never).length, checked: true, wrong: [] });
  vi.unstubAllGlobals();
}

/** Every file in the pack's folder, by its path there. */
function listing(data: string): string[] {
  const dir = join(data, 'packs', ID);
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .sort();
}
const samples = (data: string, file: string) => join(data, 'packs', ID, 'samples', file);
const mapText = (data: string) => readFileSync(join(data, 'packs', ID, 'holo-pack.json'), 'utf8');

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

describe('a pack whose files were renamed, installed under its old names', () => {
  it('has them moved to their new names with no download, and plays the same to the bit', async () => {
    const data = dataDir();
    await install(data, before());
    expect(OLD_FILES.filter((f) => f.includes(':'))).toHaveLength(4);
    const was = await render(data);
    expect(loudest(was)).toBeGreaterThan(0.05);
    const oldBytes = Object.fromEntries(OLD_FILES.map((f) => [f, readFileSync(samples(data, f))]));

    useShippedMaps(pinned(after()));
    const asked = host();
    expect(await refreshMaps(join(data, 'packs'))).toEqual(['Tabla, for the tests']);
    // the new map, its files all here: each a second name of its old file (nothing copied), not one download
    expect(installedPack(join(data, 'packs'), ID)).toEqual(after().map);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    const dhec = 'strokes/dhec/sonic-tabla_dhec.wav';
    expect(statSync(samples(data, dhec)).ino).toBe(statSync(samples(data, 'strokes/dhec/sonic:tabla_dhec.wav')).ino);
    expect(asked).toEqual([]);
    // the old names go once the studio reads the new map
    expect(await tidyRenamed(join(data, 'packs'))).toBe(4);
    expect(listing(data)).toEqual(['holo-pack.json', ...NEW_FILES.map((f) => `samples/${f}`)].sort());
    expect(mismatchedFiles(join(data, 'packs'), after().map as never)).toEqual([]);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    // the bytes are the ones it had
    for (const f of OLD_FILES) expect(readFileSync(samples(data, f.replace(/:/g, '-')))).toEqual(oldBytes[f]);
    expect(difference(was, await render(data))).toBe(0);

    // and once current, nothing more to do
    expect(await refreshMaps(join(data, 'packs'))).toEqual([]);
    expect(await tidyRenamed(join(data, 'packs'))).toBe(0);
  });

  it('goes on where it stopped: part way through its files, or after its map before the old names went', async () => {
    const data = dataDir();
    await install(data, before());
    const was = await render(data);
    const oldMap = mapText(data);
    useShippedMaps(pinned(after()));

    // stopped after its second file
    let placed = 0;
    const stop = (file: string) => {
      if (++placed === 2) throw new Error(`stopped at ${file}`);
    };
    expect(await refreshMaps(join(data, 'packs'), { placed: stop })).toEqual([]);
    // the map is the old one, every old name there: it plays as it did
    expect(mapText(data)).toBe(oldMap);
    for (const f of OLD_FILES) expect(existsSync(samples(data, f))).toBe(true);
    expect(NEW_FILES.filter((f) => existsSync(samples(data, f))).length).toBe(3);
    expect(existsSync(join(data, 'packs', ID, RENAMES_FILE))).toBe(true);
    expect(await tidyRenamed(join(data, 'packs'))).toBe(0);
    expect(difference(was, await render(data))).toBe(0);

    // the next start goes on (the two there already are checked)
    expect(await refreshMaps(join(data, 'packs'))).toEqual(['Tabla, for the tests']);
    expect(installedPack(join(data, 'packs'), ID)).toEqual(after().map);

    // stopped after its map, before the old names went; and a disk lost one of the new files
    rmSync(samples(data, 'strokes/na/sonic-tabla_na.wav'));
    expect(existsSync(samples(data, 'strokes/na/sonic:tabla_na.wav'))).toBe(true);
    expect(await tidyRenamed(join(data, 'packs'))).toBe(4);
    // it was made again from its old one before that went
    expect(listing(data)).toEqual(['holo-pack.json', ...NEW_FILES.map((f) => `samples/${f}`)].sort());
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    expect(difference(was, await render(data))).toBe(0);
  });

  it("never moves a file that isn't the one pinned, or over another file: the pack stays as it was", async () => {
    const data = dataDir();
    await install(data, before());
    useShippedMaps(pinned(after()));
    // one of its files isn't the one HO[LO] pins
    const odd = samples(data, 'strokes/tun/sonic:tabla_tun2.wav');
    writeFileSync(odd, 'not the stroke');
    const oldMap = mapText(data);
    const files = listing(data);
    expect(await refreshMaps(join(data, 'packs'))).toEqual([]);
    expect(await tidyRenamed(join(data, 'packs'))).toBe(0);
    // nothing moved, nothing made, nothing gone: not even the files that are right
    expect(mapText(data)).toBe(oldMap);
    expect(listing(data)).toEqual(files);
    expect(readFileSync(odd, 'utf8')).toBe('not the stroke');

    // its files right again, but something else under one of the new names: never replaced
    const other = dataDir();
    await install(other, before());
    useShippedMaps(pinned(after()));
    const there = samples(other, 'strokes/na/sonic-tabla_na.wav');
    writeFileSync(there, 'a file of yours');
    const otherFiles = listing(other);
    expect(await refreshMaps(join(other, 'packs'))).toEqual([]);
    expect(listing(other)).toEqual(otherFiles);
    expect(readFileSync(there, 'utf8')).toBe('a file of yours');
  });

  it('leaves a rename it cannot do safely as it was: names one only by case, or a source that changed', async () => {
    // "Tabla_na.wav" to "tabla_na.wav" is one file where case doesn't count (Windows, macOS)
    const upper = (d: string) => NEW(d).replace(/tabla/, 'Tabla');
    const data = dataDir();
    await install(data, tabla(upper));
    useShippedMaps(pinned(after()));
    const files = listing(data);
    expect(await refreshMaps(join(data, 'packs'))).toEqual([]);
    expect(listing(data)).toEqual(files);
    expect(installedPack(join(data, 'packs'), ID)).toEqual(tabla(upper).map);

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

  it('on Windows, copies each stream to its file, then lets go of the empty file that held them', async () => {
    // On Windows "strokes/tun/sonic:tabla_tun1.wav" is the stream "tabla_tun1.wav" of an empty file
    // "strokes/tun/sonic". Here (no streams) that's a file of that name, and the empty file beside it.
    const data = dataDir();
    await install(data, before());
    const was = await render(data);
    const hosts = [...new Set(OLD_FILES.filter((f) => f.includes(':')).map((f) => f.slice(0, f.indexOf(':'))))];
    for (const h of hosts) writeFileSync(samples(data, h), '');
    useShippedMaps(pinned(after()));
    const win = { platform: 'win32' as const };
    expect(await refreshMaps(join(data, 'packs'), win)).toEqual(['Tabla, for the tests']);
    // a stream has no name to give a second one: its bytes were read, written and checked
    for (const f of NEW_FILES.filter((x) => x.includes('sonic-'))) expect(statSync(samples(data, f)).nlink).toBe(1);
    for (const [f, sha] of Object.entries(after().sums)) expect(sha256(readFileSync(samples(data, f)))).toBe(sha);
    expect(await tidyRenamed(join(data, 'packs'), win)).toBe(4);
    // the empty files went (on Windows their streams with them)
    for (const h of hosts) expect(existsSync(samples(data, h))).toBe(false);
    expect(existsSync(join(data, 'packs', ID, RENAMES_FILE))).toBe(false);
    expect(difference(was, await render(data))).toBe(0);
  });
});

describe('the pack installed from scratch', () => {
  it('gets the new names, and plays as the moved one does', async () => {
    const moved = dataDir();
    await install(moved, before());
    useShippedMaps(pinned(after()));
    await refreshMaps(join(moved, 'packs'));
    await tidyRenamed(join(moved, 'packs'));

    const fresh = dataDir();
    await install(fresh, after());
    expect(listing(fresh)).toEqual(['holo-pack.json', ...NEW_FILES.map((f) => `samples/${f}`)].sort());
    expect(listing(fresh).some((f) => f.includes(':'))).toBe(false);
    expect(installedPack(join(fresh, 'packs'), ID)).toEqual(after().map);
    expect(difference(await render(moved), await render(fresh))).toBe(0);
    for (const f of NEW_FILES) expect(readFileSync(samples(fresh, f))).toEqual(readFileSync(samples(moved, f)));
    // dirname: every file in its piece's folder
    expect(new Set(NEW_FILES.map((f) => dirname(f)))).toEqual(
      new Set(['strokes/na', 'strokes/tun', 'strokes/dhec', 'strokes/ge']),
    );
  });
});
