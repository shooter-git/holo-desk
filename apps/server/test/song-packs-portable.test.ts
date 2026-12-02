/**
 * Whatever pack of your own this HO[LO]'s importer makes, a song playing it goes into a song file and
 * plays the same, to the sample, on the computer that takes it in: every kind of pack the importer
 * makes (SFZ, EXS, kits, microphones, BFD, folders of notes), and those whose names or numbers no other
 * computer would have kept as they are (a folder called Aux, a name ending in a space or with a `?`, a
 * long title or license, a root far from the keys, a level of -144 dB). A pack made before its paths
 * were made portable still goes, its paths made portable in the file only.
 */
import { createHash } from 'node:crypto';
import {
  cpSync,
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
import { join, relative, resolve } from 'node:path';
import { encodeWav, renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { packPaths } from '@holo/music';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import {
  ensureOwnUid,
  importBfd,
  importFolder,
  importPrograms,
  isPortablePath,
  portablePaths,
} from '../src/pack-import.ts';
import type { Pack } from '../src/packs.ts';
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
  expect(shared).toEqual([]);
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-song-packs-portable-'));
  made.push(dir);
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  return data;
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

/** A note ringing down, its own pitch: each sample of a pack sounds different from the others. */
const tone = (hz: number, seconds = 0.3) =>
  Buffer.from(
    encodeWav(
      [
        Float32Array.from(
          { length: Math.round(48000 * seconds) },
          (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / 48000) * Math.exp(-i / 6000),
        ),
      ],
      48000,
    ),
  );
const put = (path: string, data: Buffer | string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, data);
};
let pitch = 90;
/** Files of samples (each its own pitch) and programs, under a folder. */
const folder = (root: string, files: Record<string, string | null>) => {
  for (const [rel, text] of Object.entries(files)) {
    pitch += 17;
    put(join(root, rel), text ?? tone(pitch));
  }
  return root;
};

interface ExsSpec {
  groups: { name: string; volume?: number; release?: boolean; select?: [number, number, number, number] }[];
  zones: {
    key: number;
    lo?: number;
    hi?: number;
    vel?: [number, number];
    opts?: number;
    volume?: number;
    pan?: number;
    coarse?: number;
    fine?: number;
    group: number;
    sample: number;
  }[];
  samples: { file: string; folder: string }[];
}

/** A small EXS instrument, laid out as the format has it (as pack-import.test.ts writes them). */
function exs(path: string, spec: ExsSpec): void {
  const out: Buffer[] = [];
  const s8 = (v: number) => (v < 0 ? v + 256 : v);
  const chunk = (kind: number, name: string, d: Buffer) => {
    const h = Buffer.alloc(84);
    h.writeUInt32LE(((kind << 24) | 0x0101) >>> 0, 0);
    h.writeUInt32LE(d.length, 4);
    h.write('TBOS', 16, 'latin1');
    h.write(name, 20, 'latin1');
    out.push(h, d);
  };
  chunk(0, 'Test', Buffer.alloc(40));
  for (const [i, z] of spec.zones.entries()) {
    const d = Buffer.alloc(108);
    d[0] = z.opts ?? 0x08;
    d[1] = z.key;
    d[2] = s8(z.fine ?? 0);
    d[3] = s8(z.pan ?? 0);
    d[4] = s8(z.volume ?? 0);
    d[6] = z.lo ?? z.key;
    d[7] = z.hi ?? z.key;
    d[9] = z.vel?.[0] ?? 0;
    d[10] = z.vel?.[1] ?? 127;
    d.writeUInt32LE(4410, 16);
    d[80] = s8(z.coarse ?? 0);
    d.writeUInt32LE(z.group >>> 0, 88);
    d.writeUInt32LE(z.sample, 92);
    chunk(1, `Zone #${i + 1}`, d);
  }
  for (const g of spec.groups) {
    const d = Buffer.alloc(120);
    d[0] = s8(g.volume ?? 0);
    d[6] = 127;
    d[73] = g.release ? 1 : 0;
    d.writeUInt32LE(0xffffffff, 80);
    const [type, cc, lo, hi] = g.select ?? [0, 0, 0, 127];
    d.set([type, cc, lo, hi], 84);
    chunk(2, g.name, d);
  }
  for (const s of spec.samples) {
    const d = Buffer.alloc(592);
    d.writeUInt32LE(44, 0);
    d.writeUInt32LE(4410, 4);
    d.writeUInt32LE(48000, 8);
    d.writeUInt32LE(16, 12);
    d.writeUInt32LE(1, 16);
    d.write(s.folder, 80, 'latin1');
    d.write(s.file, 336, 'latin1');
    chunk(3, s.file, d);
  }
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, Buffer.concat(out));
}

const LONG_TITLE = 'Grand Piano Soft Felt Close Microphones Una Corda '.repeat(5).trim();
const LONG_LICENSE = 'Permission is hereby granted, free of charge, to any person obtaining a copy. '.repeat(40);

/** Every kind of pack the importer makes (as its own tests make them), and those other computers wouldn't keep as they are. */
const KINDS: { what: string; make: (src: string, dataDir: string) => Pack }[] = [
  {
    what: 'an SFZ: keys, center, tuning, loop mode',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          'samples/a.wav': null,
          'samples/b.wav': null,
          'Bells.sfz': `<control> default_path=samples/
<group> loop_mode=one_shot ampeg_release=1.2
<region> sample=a.wav lokey=c4 hikey=e4 pitch_keycenter=d4
<region> sample=b.wav key=g4 tune=-50 lovel=64`,
        }),
        join(dataDir, 'packs'),
        { name: 'Bells' },
      ),
  },
  {
    what: 'an SFZ piano: release and pedal samples, microphones by their controllers',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          ...Object.fromEntries(
            ['c4_p', 'c4_f', 'rel_c4', 'knock', 'pedal_down', 'pedal_up'].map((f) => [`${f}.wav`, null]),
          ),
          'Piano.sfz': `<group> ampeg_release=0.8
<region> sample=c4_p.wav key=60 hivel=63
<region> sample=c4_f.wav key=60 lovel=64
<group> trigger=release rt_decay=6 volume=-12
<region> sample=rel_c4.wav lokey=59 hikey=61 pitch_keycenter=60
<group> trigger=release pitch_keytrack=0 volume=-20
<region> sample=knock.wav lokey=59 hikey=61
<group> on_locc64=64 on_hicc64=127
<region> sample=pedal_down.wav
<group> on_hicc64=63
<region> sample=pedal_up.wav`,
          'Miked.sfz': `<control> label_cc20=Close label_cc21=Room
<global> amplitude_oncc7=100
<group> amplitude_oncc20=100
<region> sample=c4_p.wav key=60
<group> amplitude_oncc21=100
<region> sample=c4_f.wav key=60`,
        }),
        join(dataDir, 'packs'),
        { name: 'Piano' },
      ),
  },
  {
    what: 'an SFZ kit: microphones, choke groups, random round robins',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          ...Object.fromEntries(
            ['hh_cl_a', 'hh_cl_b', 'hh_oh_a', 'hh_oh_b', 'ho_cl', 'ho_oh'].map((f) => [`${f}.wav`, null]),
          ),
          'Hats.sfz': `<control> label_cc20=Close label_cc21=Overheads set_cc20=127 set_cc21=64
<global> amplitude_oncc7=100
<group> key=42 group=5 amplitude_oncc20=100
<region> sample=hh_cl_a.wav lorand=0 hirand=0.5
<region> sample=hh_cl_b.wav lorand=0.5 hirand=1
<group> key=42 group=6 amplitude_oncc21=100
<region> sample=hh_oh_b.wav lorand=0.5 hirand=1
<region> sample=hh_oh_a.wav lorand=0 hirand=0.5
<group> key=46 group=7 off_by=5 amplitude_oncc20=100
<region> sample=ho_cl.wav
<group> key=46 group=8 off_by=6 amplitude_oncc21=100
<region> sample=ho_oh.wav`,
        }),
        join(dataDir, 'packs'),
        { name: 'SFZ Hats' },
      ),
  },
  {
    what: 'an EXS piano: groups by the pedal, release samples, tuning and pan, samples found where they are now',
    make: (src, dataDir) => {
      folder(
        src,
        Object.fromEntries(['up/c4_p', 'up/c4_f', 'up/c7', 'release/rel'].map((f) => [`samples/${f}.wav`, null])),
      );
      exs(join(src, 'Instruments', 'Grand.exs'), {
        groups: [
          { name: 'pedal down', select: [3, 64, 64, 127] },
          { name: 'pedal up', select: [3, 64, 0, 63] },
          { name: 'release', release: true, volume: -19 },
        ],
        samples: [
          { file: 'c4_p.wav', folder: 'Macintosh HD:Library:Sampler Instruments:Piano:samples:up' },
          { file: 'c4_f.wav', folder: '/Library/Sampler Instruments/Piano/samples/up' },
          { file: 'c7.wav', folder: 'C:\\Samples\\Piano\\samples\\up' },
          { file: 'rel.wav', folder: '/Volumes/Library/Piano/samples/release' },
        ],
        zones: [
          { key: 60, vel: [0, 63], opts: 0x0a, group: 1, sample: 0 },
          { key: 60, vel: [64, 127], opts: 0x0a, pan: 32, group: 1, sample: 1 },
          { key: 96, lo: 95, hi: 97, opts: 0x00, coarse: 1, fine: -50, group: 1, sample: 2 },
          { key: 60, lo: 59, hi: 61, opts: 0x0b, volume: -2, group: 2, sample: 3 },
        ],
      });
      return importPrograms([join(src, 'Instruments', 'Grand.exs')], join(dataDir, 'packs'), { name: 'EXS Grand' });
    },
  },
  {
    what: 'EXS programs from two perspectives, as one instrument on two microphones',
    make: (src, dataDir) => {
      const perspective = (dir: string, tag: string, layers: [number, number][]) => {
        const files = [...layers.map((_, i) => `${tag}_${i}.wav`), `${tag}_rel.wav`];
        folder(join(src, dir, 'samples'), Object.fromEntries(files.map((f) => [f, null])));
        const path = join(src, dir, 'Instruments', `Grand ${tag.toUpperCase()}.exs`);
        exs(path, {
          groups: [{ name: 'notes' }, { name: 'release', release: true }],
          samples: files.map((file) => ({ file, folder: `/Volumes/Library/Grand/${dir}/samples` })),
          zones: [
            ...layers.map((vel, i) => ({ key: 60, vel, opts: 0x0a, group: 0, sample: i })),
            { key: 60, opts: 0x0b, group: 1, sample: layers.length },
          ],
        });
        return path;
      };
      const near = perspective('P1 player perspective', 'p1', [
        [0, 63],
        [64, 127],
      ]);
      const far = perspective('P3 room perspective', 'p3', [[0, 127]]);
      return importPrograms([near, far], join(dataDir, 'packs'), { name: 'Perspectives', mics: true });
    },
  },
  {
    what: 'a kit of unnamed hits, on General MIDI keys',
    make: (src, dataDir) =>
      importFolder(
        folder(src, Object.fromEntries(['Kick', 'Snare', 'Closed Hat', 'Thing'].map((n) => [`My Kit/${n}.wav`, null]))),
        join(dataDir, 'packs'),
        { name: 'Kit Pack' },
      ),
  },
  {
    what: 'a kit on several microphones, in folders of their own and named in the files',
    make: (src, dataDir) => {
      const files: Record<string, null> = {};
      for (const v of [1, 2])
        for (const m of ['Close', 'OH', 'Room']) {
          files[`Studio Kit/Kick/${m}/Kick_v${v}.wav`] = null;
          files[`Studio Kit/Tom 1/${m}/Tom_v${v}.wav`] = null;
        }
      for (const v of [1, 2])
        for (const m of ['Top', 'OH', 'Room']) files[`Studio Kit/Snare/Snare_${m}_v${v}.wav`] = null;
      return importFolder(folder(src, files), join(dataDir, 'packs'), { name: 'Studio' });
    },
  },
  {
    what: 'hi-hats, the closed and pedal ones choking the open ones',
    make: (src, dataDir) => {
      const files: Record<string, null> = {};
      for (const piece of ['Hi-Hat Closed', 'Hi-Hat Open', 'Hi-Hat Pedal', 'Kick'])
        for (const v of [1, 2]) files[`Hats/${piece}/hh_v${v}.wav`] = null;
      return importFolder(folder(src, files), join(dataDir, 'packs'), { name: 'Hats' });
    },
  },
  {
    what: 'BFD: plain WAV files in a folder for each piece',
    make: (src, dataDir) => {
      const files: Record<string, null> = {};
      for (const piece of ['Kick', 'Snare'])
        for (const m of ['Direct', 'OH', 'Amb']) files[`${piece}/${m}/${piece} v1.wav`] = null;
      const r = importBfd(folder(src, files), dataDir, { name: 'Studio BFD' });
      if (!r.pack) throw new Error(r.reason);
      return r.pack;
    },
  },
  {
    what: 'folders of notes and of numbered takes',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          ...Object.fromEntries(['01', '02', '03'].map((n) => [`Snare/Snare ${n}.wav`, null])),
          ...Object.fromEntries(['060', '064', '067'].map((n) => [`Keys/Keys ${n}.wav`, null])),
        }),
        join(dataDir, 'packs'),
        { name: 'Numbers' },
      ),
  },
  // what no other computer would have kept as the importer found it
  {
    what: 'a kit with a microphone folder called Aux (a Windows device)',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          'Kit/Close/Kick_v1.wav': null,
          'Kit/Close/Snare_v1.wav': null,
          'Kit/Aux/Kick_v1.wav': null,
          'Kit/Aux/Snare_v1.wav': null,
        }),
        join(dataDir, 'packs'),
        { name: 'Aux Kit' },
      ),
  },
  {
    what: 'a kit of pieces, each on a Close and an Aux microphone',
    make: (src, dataDir) => {
      const files: Record<string, null> = {};
      for (const piece of ['Kick', 'Snare'])
        for (const m of ['Close', 'Aux']) files[`Aux Kit/${piece}/${m}/${piece}_v1.wav`] = null;
      return importFolder(folder(src, files), join(dataDir, 'packs'), { name: 'Aux Mics' });
    },
  },
  {
    what: 'a folder whose name ends in a space',
    make: (src, dataDir) =>
      importFolder(
        folder(src, { 'Strings /Strings C4.wav': null, 'Strings /Strings G4.wav': null }),
        join(dataDir, 'packs'),
        {
          name: 'Trailing Space',
        },
      ),
  },
  {
    what: 'file names with a question mark, and one with every character Windows refuses',
    make: (src, dataDir) =>
      importFolder(
        folder(src, { 'FX/Riser?.wav': null, 'FX/Hit?.wav': null, 'FX/Odd <a|b> "c" *d:.wav': null }),
        join(dataDir, 'packs'),
        { name: 'Questions' },
      ),
  },
  {
    what: 'an SFZ titled with more than 200 characters',
    make: (src, dataDir) =>
      importFolder(
        folder(src, { 'Keys/c.wav': null, [`Keys/${LONG_TITLE}.sfz`]: '<region> sample=c.wav pitch_keycenter=60\n' }),
        join(dataDir, 'packs'),
        { name: 'Long Title' },
      ),
  },
  {
    what: 'a license of more than 2000 characters',
    make: (src, dataDir) =>
      importFolder(folder(src, { 'Keys/Keys C4.wav': null }), join(dataDir, 'packs'), {
        name: 'Long License',
        license: LONG_LICENSE,
      }),
  },
  {
    what: 'an SFZ three octaves down from key 127 (its root 163)',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          'Bass/a.wav': null,
          'Bass/bass.sfz': '<region> sample=a.wav pitch_keycenter=127 transpose=-36\n',
        }),
        join(dataDir, 'packs'),
        { name: 'Down Low' },
      ),
  },
  {
    what: 'an SFZ at a volume of -144 dB',
    make: (src, dataDir) =>
      importFolder(
        folder(src, { 'Pad/a.wav': null, 'Pad/pad.sfz': '<region> sample=a.wav pitch_keycenter=57 volume=-144\n' }),
        join(dataDir, 'packs'),
        { name: 'Very Quiet' },
      ),
  },
  {
    what: 'two files one file on Windows and macOS (names that differ only by case), and device names',
    make: (src, dataDir) =>
      importFolder(
        folder(src, {
          'Keys/Keys C4.wav': null,
          'Keys/keys c4.wav': null,
          'Keys/NUL.wav': null,
          'Keys/com1.x.wav': null,
        }),
        join(dataDir, 'packs'),
        { name: 'Twins' },
      ),
  },
];

/** A song playing every instrument of a pack: each piece of a kit, each key a zone starts at, loud and soft. */
function songOf(pack: Pack): Project {
  const song = newProject(pack.name);
  song.tracks = pack.instruments.map((inst) => {
    const t = newTrack(inst.title.slice(0, 40) || inst.name, { type: 'sampler', pack: pack.id, name: inst.name });
    const keys = inst.pads?.length
      ? inst.pads.map((p) => p.key)
      : [...new Set(inst.zones.filter((z) => !z.trigger).map((z) => Math.min(Math.max(60, z.lo), z.hi)))];
    t.regions = [
      {
        ...newRegion(0, PPQ * 8),
        notes: keys.slice(0, 6).flatMap((p, i) => [
          { t: i * PPQ, d: PPQ / 2, p, v: 110 },
          { t: i * PPQ + PPQ / 2, d: PPQ / 4, p, v: 40 },
        ]),
      },
    ];
    return t;
  });
  return song;
}

/** The song as it sounds from a data folder's packs: every sample of every channel. */
async function render(dataDir: string, song: Project): Promise<Float32Array[]> {
  const out = await renderSession(song, dataFolderSource(dataDir, song.id), { sampleRate: 48000, tail: 1 });
  expect(out.errors).toEqual([]);
  return out.channels;
}
/** The largest difference between two renders, sample by sample (0: the same to the bit). */
function difference(a: Float32Array[], b: Float32Array[]): number {
  expect(b.map((c) => c.length)).toEqual(a.map((c) => c.length));
  let most = 0;
  for (const [i, ch] of a.entries()) {
    const other = b[i] as Float32Array;
    for (let n = 0; n < ch.length; n++) most = Math.max(most, Math.abs((ch[n] as number) - (other[n] as number)));
  }
  return most;
}
const loudest = (chs: Float32Array[]) => Math.max(...chs.map((c) => c.reduce((m, x) => Math.max(m, Math.abs(x)), 0)));

/** Every file under a folder and its sha256. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}
const mapOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8')) as Pack;

/** Every folder under `dir` left empty, removed. */
function prune(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true }))
    if (e.isDirectory()) {
      prune(join(dir, e.name));
      if (!readdirSync(join(dir, e.name)).length) rmSync(join(dir, e.name), { recursive: true });
    }
}

/**
 * A pack as an importer before this one left it: its files at the paths it found (a part made portable
 * taken back to what it was: `Aux_~…` to `Aux`, `Riser_~….wav` to `Riser?.wav`, `Strings~…` to
 * `Strings `), and no uid. Its map, as it is now.
 */
function olden(dir: string): Pack {
  const back = (rel: string) =>
    rel
      .replace(/\/Aux_~[0-9a-f]{8}\//, '/Aux/')
      .replace(/^FX\/(Riser|Hit)_~[0-9a-f]{8}\.wav$/, 'FX/$1?.wav')
      .replace(/^Strings~[0-9a-f]{8}\//, 'Strings /');
  const map = mapOf(dir) as Pack & { uid?: string };
  delete map.uid;
  for (const rel of packPaths(map)) {
    if (back(rel) === rel) continue;
    mkdirSync(join(dir, 'samples', back(rel), '..'), { recursive: true });
    renameSync(join(dir, 'samples', rel), join(dir, 'samples', back(rel)));
  }
  prune(join(dir, 'samples'));
  for (const i of map.instruments) for (const z of i.zones) z.file = back(z.file);
  writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify(map));
  return map;
}

type Server = Awaited<ReturnType<typeof buildApp>>;
/** The song saved on A and exported: its id there, the file (or the refusal), and the maps the file carries. */
async function exportFrom(a: Server, song: Project) {
  const saved = (await a.app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song } })).json() as {
    id: string;
  };
  const res = await a.app.inject({ method: 'GET', url: `/api/projects/${saved.id}/song` });
  const maps: Record<string, string> = {};
  const names: string[] = [];
  if (res.statusCode === 200) {
    const path = join(tmpdir(), `holo-portable-${Math.random().toString(36).slice(2)}.holo`);
    writeFileSync(path, res.rawPayload);
    const zip = openZip(path);
    try {
      for (const e of zipEntries(zip)) {
        names.push(e.name);
        if (e.name.endsWith('/holo-pack.json')) maps[e.name] = zip.read(e.dataAt, e.compressed).toString('utf8');
      }
    } finally {
      zip.close();
      rmSync(path, { force: true });
    }
  }
  return { id: saved.id, res, maps, names };
}
async function importInto(b: Server, file: Buffer) {
  const res = await b.app.inject({
    method: 'POST',
    url: '/api/import/song',
    headers: { 'content-type': 'application/zip' },
    payload: file,
  });
  return { status: res.statusCode, project: res.json() as Project & { error?: string } };
}

describe('a pack of your own as this HO[LO] imports one, in a song file', () => {
  it('goes, every kind the importer makes, and plays on another computer exactly as here', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const packs = KINDS.map((k) => {
      const src = mkdtempSync(join(aDir, '..', 'src-'));
      return { what: k.what, pack: k.make(src, aDir) };
    });
    // (two files that differ only by case: both there only where names keep their case, as here)
    const a = await buildApp(config(aDir));
    const b = await buildApp(config(bDir));
    const out: string[] = [];
    try {
      for (const { what, pack } of packs) {
        // the importer wrote paths every computer keeps
        for (const rel of packPaths(pack)) expect(isPortablePath(rel), `${what}: ${rel}`).toBe(true);
        const { id, res, maps } = await exportFrom(a, songOf(pack));
        expect(res.statusCode, `${what}: ${res.body.slice(0, 300)}`).toBe(200);
        const r = await importInto(b, res.rawPayload);
        expect([r.status, r.project.error ?? ''], what).toEqual([201, '']);
        const onA = await render(aDir, a.services.store.get(id) as Project);
        const onB = await render(bDir, r.project);
        const diff = difference(onA, onB);
        out.push(
          `${what}: ${pack.instruments.length} instrument(s), loudest ${loudest(onA).toExponential(2)}, difference ${diff}`,
        );
        expect(diff, what).toBe(0);
        // what it carried: its map written compact, its words what a map holds
        const map = maps[`packs/${pack.id}/holo-pack.json`] as string;
        expect(map.includes('\n'), what).toBe(false);
        const carried = JSON.parse(map) as Pack;
        expect(carried.uid, what).toBe(pack.uid);
        expect(carried.license.length, what).toBeLessThanOrEqual(2000);
        for (const i of carried.instruments) expect(i.title.length, what).toBeLessThanOrEqual(200);
      }
      // most of them sound (one is at -144 dB)
      expect(out.filter((l) => /loudest 0\.00e\+0/.test(l)).length).toBeLessThanOrEqual(1);
      console.log(out.join('\n'));
      // the words cut to fit are cut on the way, not here
      const titled = packs.find((p) => p.what.includes('200 characters'))?.pack as Pack;
      expect(mapOf(join(aDir, 'packs', titled.id)).instruments[0]?.title).toBe(LONG_TITLE);
      const there = mapOf(join(bDir, 'packs', titled.id)).instruments[0]?.title as string;
      expect([there.length, there.endsWith('…'), LONG_TITLE.startsWith(there.slice(0, -1))]).toEqual([200, true, true]);
      const licensed = packs.find((p) => p.what.includes('2000 characters'))?.pack as Pack;
      expect(mapOf(join(bDir, 'packs', licensed.id)).license).toHaveLength(2000);
    } finally {
      await a.app.close();
      await b.app.close();
    }
  }, 180_000);

  it('makes the paths no other computer would keep ones every computer keeps, each from its own path', () => {
    const LONG = `Keys/${'鍵'.repeat(100)}.wav`;
    const paths = [
      'Kit/Aux/Kick_v1.wav',
      'Kit/Aux/Snare_v1.wav',
      'Strings /Strings C4.wav',
      'FX/Riser?.wav',
      'FX/Riser_.wav',
      'Keys./k.wav',
      'Keys/A.wav',
      'Keys/a.wav',
      'Keys/a-2.wav',
      'Keys/nul.wav',
      'Keys/COM1.x.wav',
      'Keys/x:y.wav',
      'Keys/tab\there.wav',
      LONG,
      `Deep/${'Folder/'.repeat(200)}k.wav`,
      'Keys/ok.wav',
    ];
    const got = portablePaths(paths);
    const h = '[0-9a-f]{8}';
    const want: Record<string, RegExp> = {
      // a part no other computer keeps: made one that is, with a hash of the path up to it
      'Kit/Aux/Kick_v1.wav': new RegExp(`^Kit/Aux_~(${h})/Kick_v1\\.wav$`),
      'Strings /Strings C4.wav': new RegExp(`^Strings~${h}/Strings C4\\.wav$`),
      'FX/Riser?.wav': new RegExp(`^FX/Riser_~${h}\\.wav$`),
      'Keys./k.wav': new RegExp(`^Keys~${h}/k\\.wav$`),
      'Keys/nul.wav': new RegExp(`^Keys/nul_~${h}\\.wav$`),
      'Keys/COM1.x.wav': new RegExp(`^Keys/COM1_\\.x~${h}\\.wav$`),
      'Keys/x:y.wav': new RegExp(`^Keys/x_y~${h}\\.wav$`),
      'Keys/tab\there.wav': new RegExp(`^Keys/tab_here~${h}\\.wav$`),
      // one past 255 bytes (100 characters of 3 bytes each) made short, the same way
      [LONG]: new RegExp(`^Keys/鍵+~${h}\\.wav$`),
      // of two that are one file on Windows and macOS, the first in order keeps its name
      'Keys/a.wav': new RegExp(`^Keys/a~${h}\\.wav$`),
      [`Deep/${'Folder/'.repeat(200)}k.wav`]: /^long\/[0-9a-f]{24}\.wav$/,
    };
    for (const [from, to] of Object.entries(want)) expect(got.get(from), from).toMatch(to);
    // (both files of a folder in one folder)
    expect(got.get('Kit/Aux/Snare_v1.wav')?.split('/')[1]).toBe(got.get('Kit/Aux/Kick_v1.wav')?.split('/')[1]);
    for (const kept of ['FX/Riser_.wav', 'Keys/A.wav', 'Keys/a-2.wav', 'Keys/ok.wav']) expect(got.get(kept)).toBe(kept);
    expect(Buffer.byteLength(got.get(LONG)?.split('/')[1] ?? '')).toBeLessThanOrEqual(255);
    for (const to of got.values()) expect(isPortablePath(to), to).toBe(true);
    expect(isPortablePath(LONG)).toBe(false);
    expect(new Set([...got.values()].map((p) => p.toLowerCase())).size).toBe(paths.length);
    expect(portablePaths([...paths].reverse())).toEqual(got);
    // a path's name is its own: the same in any other pack, beside any other files
    for (const p of paths.filter((x) => !isPortablePath(x) && x !== 'Keys/a.wav'))
      expect(portablePaths([p, 'Other/o.wav']).get(p), p).toBe(got.get(p));
  });

  /** Paths made of parts no other computer keeps as they are, or that are one file there. */
  const rnd = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const PARTS = [
    'A',
    'a',
    'Kick',
    'kick',
    'Aux',
    'aux',
    'nul',
    'CON',
    'x?',
    'x_',
    'x:',
    'Hit.',
    'Hit',
    'é',
    'é',
    'Riser?',
    'Riser_',
    'a-2',
    'A-2',
    'lpt1',
    'Lpt1_',
    'Snare ',
    '鍵'.repeat(90),
  ];
  const randomPath = (r: () => number) =>
    `${Array.from({ length: 1 + Math.floor(r() * 3) }, () => PARTS[Math.floor(r() * PARTS.length)]).join('/')}${r() < 0.5 ? '.wav' : '.WAV'}`;
  const key = (p: string) => p.normalize('NFC').toLowerCase();

  it('maps the same paths the same way in any order, never two to one file, always to ones kept everywhere, and leaves those alone', () => {
    const problems: string[] = [];
    for (let t = 0; t < 3000; t++) {
      const r = rnd(t + 1);
      const paths = [...new Set(Array.from({ length: 2 + Math.floor(r() * 12) }, () => randomPath(r)))];
      const m = portablePaths(paths);
      const reversed = portablePaths([...paths].reverse());
      for (const p of paths) if (m.get(p) !== reversed.get(p)) problems.push(`order: ${p}`);
      const outs = [...m.values()];
      if (new Set(outs.map(key)).size !== outs.length) problems.push(`one file for two: ${JSON.stringify([...m])}`);
      for (const o of outs) if (!isPortablePath(o)) problems.push(`not portable: ${o}`);
      if (paths.every(isPortablePath) && new Set(paths.map(key)).size === paths.length)
        for (const p of paths) if (m.get(p) !== p) problems.push(`portable renamed: ${p}`);
    }
    expect(problems.slice(0, 5)).toEqual([]);
  });

  it('moves no file a pack had when it gains files, but one a twin added later comes before', () => {
    const changed: string[] = [];
    let twins = 0;
    for (let t = 0; t < 3000; t++) {
      const r = rnd(t + 7);
      const paths = [...new Set(Array.from({ length: 2 + Math.floor(r() * 8) }, () => randomPath(r)))];
      const before = portablePaths(paths);
      // what a pack gains: what's carried (paths every computer keeps), or anything a pack made by hand has
      const added = randomPath(r);
      if (paths.includes(added)) continue;
      const after = portablePaths([...paths, added]);
      for (const p of paths) {
        if (before.get(p) === after.get(p)) continue;
        // only a twin of the one added (one file with it on Windows and macOS), which comes before it
        if (key(p) === key(added) && added < p) twins++;
        else changed.push(`${p}: ${before.get(p)} → ${after.get(p)} (added ${added})`);
      }
    }
    expect(changed.slice(0, 3)).toEqual([]);
    expect(twins).toBeGreaterThan(0);
  });

  it('goes when it was made before its paths were made portable: they are made so in the file, the pack here untouched', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const src = mkdtempSync(join(aDir, '..', 'src-'));
    folder(src, {
      'Kit/Close/Kick_v1.wav': null,
      'Kit/Close/Snare_v1.wav': null,
      'Kit/Aux/Kick_v1.wav': null,
      'Kit/Aux/Snare_v1.wav': null,
      'FX/Riser?.wav': null,
      'FX/Hit?.wav': null,
      'Strings /Strings C4.wav': null,
    });
    const made = importFolder(src, join(aDir, 'packs'), { name: 'Old Install' });
    const dir = join(aDir, 'packs', made.id);
    const map = olden(dir);
    expect(packPaths(map).filter((p) => !isPortablePath(p)).length).toBe(5);
    const had = snapshot(dir);
    const a = await buildApp(config(aDir));
    const b = await buildApp(config(bDir));
    try {
      const song = songOf({ ...map, id: made.id });
      const unchanged = await render(aDir, song);
      const first = await exportFrom(a, song);
      expect(first.res.statusCode, first.res.body.slice(0, 300)).toBe(200);
      // every name in the file one every computer keeps, the map's and the entries' alike
      const carried = JSON.parse(first.maps[`packs/${made.id}/holo-pack.json`] as string) as Pack & { uid: string };
      for (const rel of packPaths(carried)) {
        expect(isPortablePath(rel), rel).toBe(true);
        expect(first.names).toContain(`packs/${made.id}/files/${rel}`);
      }
      expect(packPaths(carried).some((p) => /^Kit\/Aux_~[0-9a-f]{8}\/Kick_v1\.wav$/.test(p))).toBe(true);
      // which pack it is: given a uid at its first song file, written into its map (that only), kept since
      expect(carried.uid).toMatch(/^[0-9a-f]{32}$/);
      const now = snapshot(dir);
      expect(Object.keys(now)).toEqual(Object.keys(had));
      for (const [rel, sha] of Object.entries(had)) if (rel !== 'holo-pack.json') expect(now[rel], rel).toBe(sha);
      expect(mapOf(dir)).toEqual({ ...map, uid: carried.uid });
      expect(difference(unchanged, await render(aDir, song))).toBe(0);
      const again = await exportFrom(a, song);
      expect(again.maps).toEqual(first.maps);
      const r = await importInto(b, first.res.rawPayload);
      expect([r.status, r.project.error ?? '']).toEqual([201, '']);
      expect(
        difference(await render(aDir, a.services.store.get(first.id) as Project), await render(bDir, r.project)),
      ).toBe(0);
      expect(mapOf(join(bDir, 'packs', made.id)).uid).toBe(carried.uid);
      // the data folder moved or restored elsewhere: the same pack, its song files found on B as it
      const moved = scratch();
      rmSync(moved, { recursive: true });
      cpSync(aDir, moved, { recursive: true });
      const m = await buildApp(config(moved));
      try {
        const there = await exportFrom(m, song);
        expect(JSON.parse(there.maps[`packs/${made.id}/holo-pack.json`] as string).uid).toBe(carried.uid);
        const into = await importInto(b, there.res.rawPayload);
        expect(into.project.tracks.map((t) => (t.instrument as { pack: string }).pack)).toEqual(
          song.tracks.map(() => made.id),
        );
      } finally {
        await m.app.close();
      }
    } finally {
      await a.app.close();
      await b.app.close();
    }
  }, 60_000);

  it('gives a pack made before uids the same uid in a copy of its folder made before its first song file', async () => {
    const aDir = scratch();
    const src = mkdtempSync(join(aDir, '..', 'src-'));
    folder(src, { 'Keys/Keys C4.wav': null, 'Keys/Keys G4.wav': null });
    const made = importFolder(src, join(aDir, 'packs'), { name: 'Copied' });
    olden(join(aDir, 'packs', made.id));
    const copy = scratch();
    rmSync(copy, { recursive: true });
    cpSync(aDir, copy, { recursive: true });
    const uids: string[] = [];
    for (const dataDir of [aDir, copy]) {
      const a = await buildApp(config(dataDir));
      try {
        const out = await exportFrom(a, songOf({ ...made, uid: undefined } as Pack));
        uids.push(JSON.parse(out.maps[`packs/${made.id}/holo-pack.json`] as string).uid);
      } finally {
        await a.app.close();
      }
    }
    expect(uids[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(uids[1]).toBe(uids[0]);
    // (another pack's is another)
    expect(await ensureOwnUid(join(aDir, 'packs'), made.id)).toBe(uids[0]);
  }, 60_000);
});
