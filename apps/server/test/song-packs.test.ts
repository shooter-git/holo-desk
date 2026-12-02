/**
 * A song file carries the packs of your own its song plays (only what it plays of them), and another
 * computer installs them, finds them there already, or installs them under another id when its own
 * pack of that id is a different one; the song plays there exactly as it did, to the sample. HO[LO]'s
 * own packs never go in. A file made to harm is refused with nothing left behind.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { encodeWav, renderSession } from '@holo/engine';
import { dataFolderSource } from '@holo/engine/node';
import { newPlugin, newProject, newRegion, newTrack, PPQ, type Project, SPACE_FILE } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { importFolder } from '../src/pack-import.ts';
import { Packs } from '../src/packs.ts';
import { planSongFile, readSongFile, SONG_FILE_LIMITS, songFileRoutes } from '../src/song-file.ts';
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
  const dir = mkdtempSync(join(tmpdir(), 'holo-song-packs-'));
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
/** One of the packs HO[LO] pins (packs.lock.json): never carried. */
const CATALOG_ID = Object.keys(
  (
    JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../packs.lock.json'), 'utf8')) as {
      packs: Record<string, string>;
    }
  ).packs,
)[0] as string;

/** A note, ringing down: a sample of a pack, or a space's response (two channels). */
const tone = (hz: number, seconds = 0.4, channels = 1) =>
  Buffer.from(
    encodeWav(
      Array.from({ length: channels }, (_, c) =>
        Float32Array.from(
          { length: Math.round(48000 * seconds) },
          (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / 48000 + c) * Math.exp(-i / 9000),
        ),
      ),
      48000,
    ),
  );

interface OwnPackNames {
  id: string;
  dir: string;
  keys: string;
  lead: string;
  kit: string;
  spare: string;
}

/**
 * A pack of your own, made as the Library's import makes one (a folder of keys, an SFZ, a drum kit, and
 * an instrument no song here plays), with a space of its own put in by hand, as a pack made by hand has.
 */
function ownPack(dataDir: string, name = 'Test Pack'): OwnPackNames {
  const src = mkdtempSync(join(dataDir, '..', 'src-'));
  const put = (rel: string, bytes: Buffer | string) => {
    mkdirSync(join(src, rel, '..'), { recursive: true });
    writeFileSync(join(src, rel), bytes);
  };
  put('Keys/Keys C4.wav', tone(261.63));
  put('Keys/Keys G4.wav', tone(392));
  put('Lead/a.wav', tone(440, 0.3));
  put('Lead/lead.sfz', '<region> sample=a.wav pitch_keycenter=69 lokey=60 hikey=84\n');
  put('Kit/Kick/Kick 1.wav', tone(60, 0.3));
  put('Kit/Snare/Snare 1.wav', tone(200, 0.2));
  put('Spare/Spare C3.wav', tone(130.81));
  const packsDir = join(dataDir, 'packs');
  mkdirSync(packsDir, { recursive: true });
  const pack = importFolder(src, packsDir, { name });
  const dir = join(packsDir, pack.id);
  mkdirSync(join(dir, 'samples', 'Spaces'), { recursive: true });
  writeFileSync(join(dir, 'samples', 'Spaces', 'Hall.wav'), tone(90, 0.3, 2));
  const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8')) as {
    instruments: { name: string; zones: { file: string }[] }[];
    impulses?: unknown[];
  };
  map.impulses = [{ name: 'Hall', file: 'Spaces/Hall.wav' }];
  writeFileSync(join(dir, 'holo-pack.json'), `${JSON.stringify(map, null, 1)}\n`);
  const named = (folder: string) => map.instruments.find((i) => i.zones[0]?.file.startsWith(folder))?.name ?? '';
  return { id: pack.id, dir, keys: named('Keys/'), lead: named('Lead/'), kit: named('Kit/'), spare: named('Spare/') };
}

/**
 * A song playing a pack of your own every way a song can: an instrument, an articulation's, a drum kit
 * (and a Drum Replacer's), a Convolution Reverb's response; with effects and automation; and, if asked, one
 * of HO[LO]'s packs too.
 */
function songOf(p: OwnPackNames, o: { catalog?: string } = {}): Project {
  const song = newProject('Own Pack Song');
  const keys = newTrack('Keys', { type: 'sampler', pack: p.id, name: p.keys });
  keys.articulations = [{ id: 'lead', name: 'Lead', instrument: { type: 'sampler', pack: p.id, name: p.lead } }];
  keys.regions = [
    {
      ...newRegion(0, PPQ * 4),
      notes: [
        ...[60, 64, 67, 72].map((pitch, i) => ({ t: (i * PPQ) / 2, d: PPQ / 2, p: pitch, v: 80 + i * 10 })),
        { t: PPQ * 2, d: PPQ, p: 69, v: 100, art: 'lead' },
      ],
    },
  ];
  keys.channel.inserts.push(newPlugin('compressor'), newPlugin('delay'));
  keys.channel.automation = [
    {
      param: 'volume',
      points: [
        [0, -12],
        [PPQ * 4, 0],
      ],
      mode: 'read',
    },
  ];
  const drums = newTrack('Drums', { type: 'sampler', pack: p.id, name: p.kit });
  drums.regions = [
    {
      ...newRegion(0, PPQ * 4),
      notes: [0, 1, 2, 3].map((beat) => ({ t: beat * PPQ, d: PPQ / 4, p: beat % 2 ? 38 : 36, v: 110 })),
    },
  ];
  drums.channel.inserts.push({ ...newPlugin('replacer'), settings: { kit: `${p.id}/${p.kit}` } });
  const space = newPlugin('space', { space: SPACE_FILE });
  space.settings = { ir: `${p.id}/Hall` };
  song.master.inserts.unshift(space);
  song.tracks = [keys, drums];
  if (o.catalog) song.tracks.push(newTrack('Piano', { type: 'sampler', pack: o.catalog, name: 'piano' }));
  return song;
}

/** The song as it sounds from a data folder's packs and audio: every sample of every channel. */
async function render(dataDir: string, song: Project): Promise<Float32Array[]> {
  const made = await renderSession(song, dataFolderSource(dataDir, song.id), { sampleRate: 48000, tail: 1 });
  expect(made.errors).toEqual([]);
  return made.channels;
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

/** Every file under a folder, and its sha256 (what's there, to see it's untouched). */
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

type Server = Awaited<ReturnType<typeof buildApp>>;

async function exportFrom(server: Server, song: Project): Promise<{ id: string; file: Buffer }> {
  const made = (await server.app.inject({ method: 'POST', url: '/api/projects', payload: { doc: song } })).json() as {
    id: string;
  };
  const res = await server.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song` });
  expect(res.statusCode).toBe(200);
  return { id: made.id, file: res.rawPayload };
}

async function importInto(server: Server, file: Buffer): Promise<{ project: Project; packs: string }> {
  const res = await server.app.inject({
    method: 'POST',
    url: '/api/import/song',
    headers: { 'content-type': 'application/zip' },
    payload: file,
  });
  expect(res.json()).not.toHaveProperty('error');
  expect(res.statusCode).toBe(201);
  return { project: res.json() as Project, packs: String(res.headers['holo-own-packs']) };
}

/** What a song file holds, by entry name, and what its song.json says. */
function inside(file: Buffer, dir: string) {
  const path = join(dir, `${randomName()}.holo`);
  writeFileSync(path, file);
  const zip = openZip(path);
  try {
    return { names: zipEntries(zip).map((e) => e.name), header: readSongFile(zip).header };
  } finally {
    zip.close();
  }
}
const randomName = () => Math.random().toString(36).slice(2);

const mapOf = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8')) as {
    id: string;
    instruments: { name: string }[];
    impulses?: { name: string }[];
  };

describe('a song file and the packs of your own its song plays', () => {
  it('carries what the song plays of them, and another computer installs them: the song plays the same, to the sample', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const pack = ownPack(aDir);
    const a = await buildApp(config(aDir));
    const b = await buildApp(config(bDir));
    try {
      const song = songOf(pack);
      const { id, file } = await exportFrom(a, song);
      const check = (await a.app.inject({ method: 'GET', url: `/api/projects/${id}/song/check` })).json() as {
        bytes: number;
        packs: number;
      };
      // its size said to the byte, the pack counted
      expect(check).toMatchObject({ bytes: file.length, packs: 1 });

      const { names, header } = inside(file, aDir);
      expect(header.packs).toEqual([
        {
          id: pack.id,
          name: 'Test Pack',
          instruments: expect.arrayContaining([pack.keys, pack.lead, pack.kit]),
          impulses: ['Hall'],
        },
      ]);
      expect(header.packs?.[0]?.instruments).toHaveLength(3);
      const carried = names.filter((n) => n.startsWith('packs/')).sort();
      // exactly the files those instruments and the space name: not the instrument the song doesn't play
      const map = mapOf(pack.dir) as unknown as { instruments: { name: string; zones: { file: string }[] }[] };
      const wanted = [
        ...map.instruments.filter((i) => i.name !== pack.spare).flatMap((i) => i.zones.map((z) => z.file)),
        'Spaces/Hall.wav',
      ];
      expect(carried).toEqual(
        [`packs/${pack.id}/holo-pack.json`, ...new Set(wanted)]
          .map((f) => (f.startsWith('packs/') ? f : `packs/${pack.id}/files/${f}`))
          .sort(),
      );
      expect(carried.some((n) => n.includes('Spare'))).toBe(false);

      const { project: got, packs } = await importInto(b, file);
      expect(packs).toBe('1');
      // installed under its own id: the song names it as it did
      const there = join(bDir, 'packs', pack.id);
      const installed = mapOf(there);
      expect(installed.id).toBe(pack.id);
      expect(installed.instruments.map((i) => i.name).sort()).toEqual([pack.keys, pack.lead, pack.kit].sort());
      expect(installed.impulses?.map((r) => r.name)).toEqual(['Hall']);
      // each instrument mapped as it was there, each file the same
      const before = mapOf(pack.dir);
      for (const inst of installed.instruments)
        expect(inst).toEqual(before.instruments.find((i) => i.name === inst.name));
      const mine = snapshot(join(pack.dir, 'samples'));
      for (const [rel, sha] of Object.entries(snapshot(join(there, 'samples')))) expect(mine[rel], rel).toBe(sha);
      // the Library has it
      const library = (await b.app.inject({ method: 'GET', url: '/api/packs' })).json() as {
        id: string;
        source: { kind: string };
        instruments: { name: string }[];
      }[];
      const listed = library.find((p) => p.id === pack.id);
      expect(listed?.source.kind).toBe('imported');
      expect(listed?.instruments).toHaveLength(3);
      expect(got.tracks[0]?.instrument).toEqual({ type: 'sampler', pack: pack.id, name: pack.keys });

      // and it plays exactly as it did
      const onA = await render(aDir, a.services.store.get(id) as Project);
      const onB = await render(bDir, b.services.store.get(got.id) as Project);
      expect(loudest(onA)).toBeGreaterThan(0.01);
      expect(difference(onA, onB)).toBe(0);
      // nothing left of the work
      expect(readdirSync(join(bDir, '.song-files'))).toEqual([]);
    } finally {
      await a.app.close();
      await b.app.close();
    }
  }, 60_000);

  it('adds to the same pack when it’s here already (what it lacks, nothing else touched), and again changes nothing', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const pack = ownPack(aDir);
    // B has the same pack, but only its keys and the instrument the song doesn't play (and no space)
    const theirs = join(bDir, 'packs', pack.id);
    cpSync(pack.dir, theirs, { recursive: true });
    const trimmed = JSON.parse(readFileSync(join(theirs, 'holo-pack.json'), 'utf8')) as {
      instruments: { name: string; zones: { file: string }[] }[];
      impulses?: unknown;
    };
    trimmed.instruments = trimmed.instruments.filter((i) => i.name === pack.keys || i.name === pack.spare);
    delete trimmed.impulses;
    writeFileSync(join(theirs, 'holo-pack.json'), `${JSON.stringify(trimmed, null, 1)}\n`);
    rmSync(join(theirs, 'samples', 'Lead'), { recursive: true });
    rmSync(join(theirs, 'samples', 'Kit'), { recursive: true });
    rmSync(join(theirs, 'samples', 'Spaces'), { recursive: true });
    const had = snapshot(theirs);
    const a = await buildApp(config(aDir));
    const b = await buildApp(config(bDir));
    try {
      const { id, file } = await exportFrom(a, songOf(pack));
      const { project: got, packs } = await importInto(b, file);
      expect(packs).toBe('1');
      // no other pack: the song plays the one that's here
      expect(readdirSync(join(bDir, 'packs')).filter((n) => !n.startsWith('.'))).toEqual([pack.id]);
      expect(got.tracks[0]?.instrument).toMatchObject({ pack: pack.id });
      // what it had, as it was (but its map, which now lists what was added)
      const now = snapshot(theirs);
      for (const [rel, sha] of Object.entries(had)) if (rel !== 'holo-pack.json') expect(now[rel], rel).toBe(sha);
      const map = mapOf(theirs);
      // (added in the order they're in there)
      const added = mapOf(pack.dir)
        .instruments.map((i) => i.name)
        .filter((n) => n === pack.lead || n === pack.kit);
      expect(map.instruments.map((i) => i.name)).toEqual([...trimmed.instruments.map((i) => i.name), ...added]);
      expect(map.instruments.slice(0, 2)).toEqual(trimmed.instruments);
      expect(map.impulses?.map((r) => r.name)).toEqual(['Hall']);
      expect(difference(await render(aDir, a.services.store.get(id) as Project), await render(bDir, got))).toBe(0);
      // a second time: nothing more to add
      const settled = snapshot(theirs);
      await importInto(b, file);
      expect(snapshot(theirs)).toEqual(settled);
      expect(readdirSync(join(bDir, 'packs')).filter((n) => !n.startsWith('.'))).toEqual([pack.id]);
    } finally {
      await a.app.close();
      await b.app.close();
    }
  }, 60_000);

  it('installs it under another id when the pack here of its id is a different one, the song made to name that', async () => {
    const aDir = scratch();
    const pack = ownPack(aDir);
    const a = await buildApp(config(aDir));
    try {
      const { id, file } = await exportFrom(a, songOf(pack));
      const onA = await render(aDir, a.services.store.get(id) as Project);
      // two ways another computer's pack of that id differs: a sample's sound, or how an instrument is mapped
      const differ: ((dir: string) => void)[] = [
        (dir) => writeFileSync(join(dir, 'samples', 'Keys', 'Keys C4.wav'), tone(250)),
        (dir) => {
          const map = JSON.parse(readFileSync(join(dir, 'holo-pack.json'), 'utf8')) as {
            instruments: { name: string; zones: { gain: number }[] }[];
          };
          const keys = map.instruments.find((i) => i.name === pack.keys);
          if (keys?.zones[0]) keys.zones[0].gain += 3;
          writeFileSync(join(dir, 'holo-pack.json'), JSON.stringify(map));
        },
      ];
      for (const change of differ) {
        const bDir = scratch();
        const theirs = join(bDir, 'packs', pack.id);
        cpSync(pack.dir, theirs, { recursive: true });
        change(theirs);
        const had = snapshot(theirs);
        const b = await buildApp(config(bDir));
        try {
          const { project: got, packs } = await importInto(b, file);
          expect(packs).toBe('1');
          const other = `${pack.id}-2`;
          // theirs untouched, to the byte
          expect(snapshot(theirs)).toEqual(had);
          expect(mapOf(join(bDir, 'packs', other)).id).toBe(other);
          // every place the song names the pack: its new id
          const keys = got.tracks[0];
          const drums = got.tracks[1];
          expect(keys?.instrument).toEqual({ type: 'sampler', pack: other, name: pack.keys });
          expect(keys?.articulations[0]?.instrument).toEqual({ type: 'sampler', pack: other, name: pack.lead });
          expect(drums?.instrument).toEqual({ type: 'sampler', pack: other, name: pack.kit });
          expect(drums?.channel.inserts.find((p) => p.type === 'replacer')?.settings?.kit).toBe(`${other}/${pack.kit}`);
          expect(got.master.inserts.find((p) => p.type === 'space')?.settings?.ir).toBe(`${other}/Hall`);
          expect(JSON.stringify(got)).not.toContain(`"${pack.id}"`);
          // and it plays as it did there, not as their pack would
          expect(difference(onA, await render(bDir, got))).toBe(0);
          // a second time: the pack it installed is found, not a third
          const again = await importInto(b, file);
          expect(again.project.tracks[0]?.instrument).toMatchObject({ pack: other });
          expect(
            readdirSync(join(bDir, 'packs'))
              .filter((n) => !n.startsWith('.'))
              .sort(),
          ).toEqual([pack.id, other]);
        } finally {
          await b.app.close();
        }
      }
    } finally {
      await a.app.close();
    }
  }, 90_000);

  it('never carries one of HO[LO]’s packs (the studio offers to install those), installed or not', async () => {
    const aDir = scratch();
    const bDir = scratch();
    const pack = ownPack(aDir);
    // one of HO[LO]'s packs, installed here (its map as small as can be)
    const pinned = join(aDir, 'packs', CATALOG_ID);
    mkdirSync(join(pinned, 'samples'), { recursive: true });
    writeFileSync(join(pinned, 'samples', 'p.wav'), tone(300));
    writeFileSync(
      join(pinned, 'holo-pack.json'),
      JSON.stringify({
        format: 'holo-pack',
        version: 1,
        id: CATALOG_ID,
        name: 'Pinned',
        license: '',
        credit: '',
        source: { kind: 'git', url: 'x' },
        root: 'samples',
        instruments: [
          {
            ...(mapOf(pack.dir).instruments[0] as object),
            name: 'piano',
          },
        ],
      }),
    );
    const a = await buildApp(config(aDir));
    const b = await buildApp(config(bDir));
    try {
      const song = songOf(pack, { catalog: CATALOG_ID });
      const { file } = await exportFrom(a, song);
      const { names, header } = inside(file, aDir);
      expect(header.packs?.map((p) => p.id)).toEqual([pack.id]);
      expect(names.some((n) => n.startsWith(`packs/${CATALOG_ID}/`))).toBe(false);
      const { project: got, packs } = await importInto(b, file);
      expect(packs).toBe('1');
      expect(got.tracks[2]?.instrument).toEqual({ type: 'sampler', pack: CATALOG_ID, name: 'piano' });
      expect(readdirSync(join(bDir, 'packs')).filter((n) => !n.startsWith('.'))).toEqual([pack.id]);
    } finally {
      await a.app.close();
      await b.app.close();
    }
  }, 60_000);

  it('refuses, with why, to carry a pack of yours that another computer couldn’t read back', async () => {
    const aDir = scratch();
    const pack = ownPack(aDir);
    const map = JSON.parse(readFileSync(join(pack.dir, 'holo-pack.json'), 'utf8')) as {
      instruments: { name: string; zones: { file: string }[] }[];
    };
    const keys = map.instruments.find((i) => i.name === pack.keys);
    if (keys?.zones[0]) keys.zones[0].file = '../elsewhere.wav';
    writeFileSync(join(pack.dir, 'holo-pack.json'), JSON.stringify(map));
    const a = await buildApp(config(aDir));
    try {
      const made = (
        await a.app.inject({ method: 'POST', url: '/api/projects', payload: { doc: songOf(pack) } })
      ).json() as { id: string };
      for (const url of [`/api/projects/${made.id}/song/check`, `/api/projects/${made.id}/song`]) {
        const r = await a.app.inject({ method: 'GET', url });
        expect(r.statusCode, url).toBe(409);
        expect((r.json() as { error: string }).error).toBe(
          `Your pack Test Pack can’t go in a song file: its instrument ${pack.keys}’s zone 1 isn’t a file inside the pack that every computer can keep (../elsewhere.wav)`,
        );
      }
    } finally {
      await a.app.close();
    }
  });

  it('counts its packs in the size a song file may be', async () => {
    const aDir = scratch();
    const pack = ownPack(aDir);
    const packs = new Packs(join(aDir, 'packs'));
    const own = (id: string) => packs.loaded(id);
    const song = songOf(pack);
    const audioDir = join(aDir, 'audio', song.id);
    const plan = planSongFile(song, { audioDir, app: 'test', own });
    const without = planSongFile(song, { audioDir, app: 'test' });
    expect(plan.bytes).toBeGreaterThan(without.bytes + 100_000);
    expect(() =>
      planSongFile(song, { audioDir, app: 'test', own, limits: { ...SONG_FILE_LIMITS, bytes: plan.bytes - 1 } }),
    ).toThrow(/more than a song file carries/);
  });
});

// ---- files made to harm ----

interface Made {
  name: string;
  data: Uint8Array;
  method?: 0 | 8;
  crc?: number;
}

/** A ZIP made by hand, each entry as it's given. */
function zipOf(entries: Made[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const method = e.method ?? 0;
    const packed = method === 8 ? deflateRawSync(e.data) : Buffer.from(e.data);
    const crc = e.crc ?? crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    at += 30 + name.length + packed.length;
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

describe('a song file whose packs are made to harm, or can’t be read', () => {
  const ID = 'mine-x';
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
  const map = (o: Record<string, unknown> = {}) => ({
    format: 'holo-pack',
    version: 1,
    id: ID,
    name: 'X',
    license: '',
    credit: '',
    source: { kind: 'imported', from: 'x' },
    root: 'samples',
    instruments: [instrument()],
    ...o,
  });
  const song = () => {
    const p = newProject('Harm');
    const t = newTrack('Keys', { type: 'sampler', pack: ID, name: 'keys' });
    t.regions = [{ ...newRegion(0, PPQ), notes: [{ t: 0, d: PPQ, p: 60, v: 100 }] }];
    p.tracks = [t];
    return p;
  };
  const header = (packs: unknown = [{ id: ID, name: 'X', instruments: ['keys'] }]) => ({
    format: 'holo-song',
    version: 1,
    app: 'HO[LO] Desk test',
    exported: '2026-12-01T00:00:00.000Z',
    packs,
    song: song(),
  });
  const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const fileOf = (o: { header?: unknown; map?: Uint8Array | null; files?: Made[] } = {}) =>
    zipOf([
      { name: 'song.json', data: json(o.header ?? header()) },
      ...(o.map === null ? [] : [{ name: `packs/${ID}/holo-pack.json`, data: o.map ?? json(map()) }]),
      ...(o.files ?? [{ name: `packs/${ID}/files/Keys/k.wav`, data: tone(261.63) }]),
    ]);

  /** A small app with only the song file routes and a library (and a store that may fail), to try a file on. */
  async function tryOn(body: Buffer, o: { dataDir?: string; failSave?: boolean } = {}) {
    const dataDir = o.dataDir ?? scratch();
    const store = new Store(dataDir);
    if (o.failSave)
      store.save = () => {
        throw new Error('the database is busy');
      };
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
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: body,
      });
      return {
        status: res.statusCode,
        error: (res.json() as { error?: string }).error ?? '',
        songs: store.list().length,
        packs: existsSync(join(dataDir, 'packs')) ? readdirSync(join(dataDir, 'packs')) : [],
        work: readdirSync(join(dataDir, '.song-files')),
        dataDir,
      };
    } finally {
      await app.close();
      store.close();
    }
  }

  it('takes one made well (what the rest are made from)', async () => {
    const r = await tryOn(fileOf());
    expect(r.error).toBe('');
    expect(r.status).toBe(201);
    expect(r.packs).toEqual([ID]);
    expect(readFileSync(join(r.dataDir, 'packs', ID, 'samples', 'Keys', 'k.wav'))).toEqual(tone(261.63));
  });

  it('refuses a map that can’t be read, or names a file outside its pack or of another kind, with a plain word and nothing left', async () => {
    const raw = (text: string) => new TextEncoder().encode(text);
    const tries: [Uint8Array | null, RegExp][] = [
      [raw('{ not json'), /map of the pack mine-x can’t be read/],
      [json({ ...map(), format: 'something-else' }), /isn’t one HO\[LO\] reads \(mine-x: it isn’t a pack’s map\)/],
      [json(map({ id: 'mine-y' })), /it’s the map of another pack/],
      [json(map({ instruments: 'none' })), /its instruments aren’t a list/],
      [json(map({ instruments: [instrument(), instrument()] })), /two of its instruments have the same name/],
      [
        json(map({ instruments: [instrument({ zones: [zone({ file: '../../evil.wav' })] })] })),
        /isn’t a file inside the pack/,
      ],
      [
        json(map({ instruments: [instrument({ zones: [zone({ file: '/etc/evil.wav' })] })] })),
        /isn’t a file inside the pack/,
      ],
      [
        json(map({ instruments: [instrument({ zones: [zone({ file: 'C:/evil.wav' })] })] })),
        /isn’t a file inside the pack/,
      ],
      [
        json(map({ instruments: [instrument({ zones: [zone({ file: 'Keys\\..\\..\\evil.wav' })] })] })),
        /isn’t a file inside the pack/,
      ],
      [
        json(map({ instruments: [instrument({ zones: [zone({ file: 'Keys/./k.wav' })] })] })),
        /isn’t a file inside the pack/,
      ],
      [
        json(map({ instruments: [instrument({ zones: [zone({ file: 'Keys/k.exe' })] })] })),
        /isn’t a sample HO\[LO\] plays/,
      ],
      [json(map({ instruments: [instrument({ zones: [zone({ rate: '48000' })] })] })), /its rate isn’t a number/],
      [json(map({ instruments: [instrument({ zones: [zone({ partials: true })] })] })), /partial set, not a sample/],
      [json(map({ instruments: [instrument({ oneShot: 'no' })] })), /whether it’s one-shot isn’t said/],
      [
        json(map({ instruments: [instrument({ performance: { files: ['../x.wav'] } })] })),
        /isn’t a file inside the pack/,
      ],
      [json(map({ impulses: [{ name: 'Hall', file: '../../hall.wav' }] })), /isn’t a file inside the pack/],
      // a number JSON can't be (1e999 reads as Infinity)
      [raw(JSON.stringify(map()).replace('"root":60', '"root":1e999')), /isn’t a number/],
      [null, /missing the map of one of its packs \(mine-x\)/],
    ];
    for (const [m, why] of tries) {
      const r = await tryOn(fileOf({ map: m }));
      expect(r.status, String(why)).toBe(400);
      expect(r.error).toMatch(why);
      expect(r.songs).toBe(0);
      expect(r.packs).toEqual([]);
      expect(r.work).toEqual([]);
    }
  }, 30_000);

  it('refuses a list of packs that can’t be read, a sample missing, packed or damaged, or a name outside it', async () => {
    const k = (o: Partial<Made> = {}): Made => ({ name: `packs/${ID}/files/Keys/k.wav`, data: tone(261.63), ...o });
    const tries: [Buffer, RegExp][] = [
      [fileOf({ header: header('not a list') }), /list of packs can’t be read/],
      [
        fileOf({ header: header([{ id: '../evil', name: 'X', instruments: ['keys'] }]) }),
        /list of packs can’t be read/,
      ],
      [fileOf({ header: header([{ id: ID }, { id: ID }]) }), /list of packs can’t be read/],
      [fileOf({ files: [] }), /missing one of its packs’ samples \(mine-x: Keys\/k\.wav\)/],
      [fileOf({ files: [k({ method: 8 })] }), /samples are packed/],
      [fileOf({ files: [k({ crc: 1234 })] }), /damaged/],
      [fileOf({ files: [k(), { name: `packs/${ID}/files/../../../evil.wav`, data: tone(100) }] }), /points outside it/],
    ];
    for (const [body, why] of tries) {
      const r = await tryOn(body);
      expect(r.status, String(why)).toBe(400);
      expect(r.error).toMatch(why);
      expect(r.songs).toBe(0);
      expect(r.packs).toEqual([]);
      expect(r.work).toEqual([]);
    }
  }, 30_000);

  it('takes a file its map names that the computer it came from didn’t have, and lets go of what the song doesn’t play', async () => {
    const r = await tryOn(
      fileOf({
        header: header([
          { id: ID, name: 'X', instruments: ['keys'], missing: ['Keys/gone.wav'] },
          { id: 'mine-unplayed', name: 'Unplayed', instruments: ['keys'] },
        ]),
        map: json(
          map({
            instruments: [
              instrument({ zones: [zone(), zone({ file: 'Keys/gone.wav' })] }),
              instrument({ name: 'other' }),
            ],
          }),
        ),
      }),
    );
    expect(r.status).toBe(201);
    // the song's pack, with only the instrument it plays; not the pack it doesn't
    expect(r.packs).toEqual([ID]);
    expect(mapOf(join(r.dataDir, 'packs', ID)).instruments.map((i) => i.name)).toEqual(['keys']);
  });

  it('takes no id of HO[LO]’s packs: one of yours called so is installed as one of your own', async () => {
    const id = CATALOG_ID;
    const body = zipOf([
      {
        name: 'song.json',
        data: json({
          ...header([{ id, name: 'X', instruments: ['keys'] }]),
          song: (() => {
            const p = song();
            (p.tracks[0] as { instrument: unknown }).instrument = { type: 'sampler', pack: id, name: 'keys' };
            return p;
          })(),
        }),
      },
      { name: `packs/${id}/holo-pack.json`, data: json(map({ id })) },
      { name: `packs/${id}/files/Keys/k.wav`, data: tone(261.63) },
    ]);
    const r = await tryOn(body);
    expect(r.status).toBe(201);
    expect(r.packs).toEqual([`mine-${id}`]);
  });

  it('leaves nothing behind when the song can’t be saved: a pack it installed taken away, one it added to as it was', async () => {
    const fresh = await tryOn(fileOf(), { failSave: true });
    expect(fresh.status).toBe(500);
    expect(fresh.songs).toBe(0);
    expect(fresh.packs).toEqual([]);
    expect(fresh.work).toEqual([]);
    // a pack here already, the same (its uid) but for the instrument the song plays: added to, then put back
    const uid = 'c'.repeat(32);
    const dataDir = scratch();
    const theirs = join(dataDir, 'packs', ID);
    mkdirSync(join(theirs, 'samples', 'Other'), { recursive: true });
    writeFileSync(join(theirs, 'samples', 'Other', 'o.wav'), tone(500));
    writeFileSync(
      join(theirs, 'holo-pack.json'),
      JSON.stringify(
        map({ uid, instruments: [instrument({ name: 'other', zones: [zone({ file: 'Other/o.wav' })] })] }),
      ),
    );
    const had = snapshot(theirs);
    const same = () => fileOf({ map: json(map({ uid })) });
    const added = await tryOn(same(), { dataDir, failSave: true });
    expect(added.status).toBe(500);
    expect(added.songs).toBe(0);
    expect(snapshot(theirs)).toEqual(had);
    expect(existsSync(join(theirs, 'samples', 'Keys'))).toBe(false);
    // and saved, it's added to: its own instrument as it was
    const kept = await tryOn(same(), { dataDir });
    expect(kept.status).toBe(201);
    expect(mapOf(theirs).instruments.map((i) => i.name)).toEqual(['other', 'keys']);
    expect(readFileSync(join(theirs, 'samples', 'Other', 'o.wav'))).toEqual(tone(500));
  });
});
