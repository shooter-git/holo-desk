/**
 * A song as one file (`.holo`): exported with its audio files, imported on another computer as a new song,
 * the same song with the same recordings, byte for byte; and a file that isn't one, or is made to harm,
 * refused with nothing left behind, the server standing.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { crc32, deflateRawSync } from 'node:zlib';
import { encodeWav } from '@holo/engine';
import { songFileSize } from '@holo/host/song-file';
import { newAudioTrack, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { audioInfo } from '../src/pack-import.ts';
import {
  packCarryLimits,
  planSongFile,
  pointsOutside,
  readSongFile,
  SONG_FILE_LIMITS,
  type SongFileLimits,
  saveCapped,
  songAudioIds,
  songFileRoutes,
  withAudioIds,
} from '../src/song-file.ts';
import { openZip, zipEntries } from '../src/zip-read.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'holo-song-file-'));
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

interface Made {
  name: string;
  data: Uint8Array;
  method?: 0 | 8 | 12;
  /** The unpacked size it says (a lie, for a bomb). */
  declared?: number;
  crc?: number;
  /** Another name for an earlier entry's bytes (its index): one piece of the file, listed twice. */
  sameAs?: number;
}

/** A ZIP made by hand: each entry as it's given (a name that escapes, a size that lies, a way it's packed, one listed twice). */
function zipOf(entries: Made[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const placed: { at: number; method: number; packed: number; length: number; crc: number }[] = [];
  let at = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    let where: (typeof placed)[number];
    if (e.sameAs !== undefined) where = placed[e.sameAs] as (typeof placed)[number];
    else {
      const method = e.method ?? 0;
      const packed = method === 8 ? deflateRawSync(e.data) : Buffer.from(e.data);
      const crc = e.crc ?? crc32(e.data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(crc >>> 0, 14);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(e.declared ?? e.data.length, 22);
      local.writeUInt16LE(name.length, 26);
      locals.push(local, name, packed);
      where = { at, method, packed: packed.length, length: e.declared ?? e.data.length, crc };
      at += 30 + name.length + packed.length;
    }
    placed.push(where);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(where.method, 10);
    central.writeUInt32LE(where.crc >>> 0, 16);
    central.writeUInt32LE(where.packed, 20);
    central.writeUInt32LE(where.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(where.at, 42);
    centrals.push(central, name);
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

const text = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

/** A song with a recording on an audio track and a Sampler playing a second file, each track from a creation. */
function song(files: { take: string; hit: string }): Project {
  const p = newProject('Take Five, with “quotes” — and ümlauts');
  const vox = newAudioTrack('Vocal');
  vox.regions = [
    {
      ...newRegion(0, PPQ * 8, 'Vocal #01'),
      audio: { file: files.take, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    },
  ];
  vox.origin = { voice: 'vocal', edited: false };
  const sampler = newTrack('Hits', { type: 'sample', file: files.hit });
  p.tracks = [vox, sampler];
  p.files = [
    { id: files.take, name: 'Vocal #01.wav', seconds: 1, rate: 48000, channels: 1 },
    { id: files.hit, name: 'Hit.wav', seconds: 0.25, rate: 48000, channels: 1 },
  ];
  p.origin = { creation: 'some-film', piece: 'title', exportedAt: '2026-12-01T00:00:00.000Z' };
  // (its MIDI controls go with it)
  p.midiMap = [
    { port: '*', channel: 0, message: 'cc', number: 7, target: vox.id, param: 'volume', pickup: true },
    { port: 'Pads', channel: 10, message: 'note', number: 36, target: sampler.id, param: 'mute', button: 'toggle' },
  ];
  return p;
}

/**
 * A song naming audio files in every place one can be (song() and an articulation's Sampler, a drift
 * curve on the master and on a bus), with a file listed under an id HO[LO] never makes ("Bass", gone)
 * and tracks named as both.
 */
function everyPlace(): Project {
  const p = song({ take: 'aud_take1', hit: 'aud_hit1' });
  p.files = [...(p.files ?? []), { id: 'Bass', name: 'Bass.wav', seconds: 1, rate: 48000, channels: 1 }];
  const [vox, hits] = p.tracks as [Project['tracks'][number], Project['tracks'][number]];
  vox.name = 'Bass';
  hits.name = 'aud_take1';
  hits.articulations = [{ id: 'soft', name: 'Soft', instrument: { type: 'sample', file: 'aud_art1' } }];
  const wow = (curve: string) => ({ id: `plg_${curve}`, type: 'wow', bypass: false, params: {}, settings: { curve } });
  p.master.inserts = [wow('aud_curve1')];
  p.buses = [
    { id: 'bus_room', name: 'Room', color: '#888888', channel: { ...vox.channel, inserts: [wow('aud_curve2')] } },
  ];
  return p;
}

/** Without what each copy makes its own (its id, revision, times, creation links). */
const content = (p: Project) => {
  const { id: _id, revision: _r, created: _c, modified: _m, origin: _o, ...rest } = p;
  return { ...rest, tracks: rest.tracks.map(({ origin: _t, ...t }) => t) };
};

const wav = Buffer.from(encodeWav([new Float32Array(4800).fill(0.1)], 48000));

describe('a song as one file', () => {
  it('goes to another computer as a new song, its recordings byte for byte under new ids', async () => {
    const hereDir = scratch();
    const thereDir = scratch();
    const here = await buildApp(config(hereDir));
    const there = await buildApp(config(thereDir));
    try {
      const made = (
        await here.app.inject({ method: 'POST', url: '/api/projects', payload: { title: 'x' } })
      ).json() as {
        id: string;
      };
      const upload = async (name: string, seconds: number) => {
        const tone = Float32Array.from({ length: 48000 * seconds }, (_, i) => 0.2 * Math.sin(i / 7));
        const res = await here.app.inject({
          method: 'POST',
          url: `/api/projects/${made.id}/files?name=${name}`,
          headers: { 'content-type': 'application/x-holo-audio' },
          payload: Buffer.from(encodeWav([tone], 48000)),
        });
        return (res.json() as { id: string }).id;
      };
      const files = { take: await upload('Vocal.wav', 1), hit: await upload('Hit.wav', 0.25) };
      const original = { ...song(files), id: made.id, revision: 0 };
      const put = await here.app.inject({
        method: 'PUT',
        url: `/api/projects/${made.id}`,
        payload: { doc: original, baseRevision: 0 },
      });
      expect(put.statusCode).toBe(200);
      here.services.store.setDetails(made.id, { artist: 'The Quartet', album: 'Time Out' });
      const saved = here.services.store.get(made.id) as Project;

      const check = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song/check` });
      expect(check.statusCode).toBe(200);
      const exported = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song` });
      expect(exported.statusCode).toBe(200);
      expect(exported.headers['content-type']).toBe('application/x-holo-song');
      expect(exported.headers['content-disposition']).toContain('filename="Take Five with quotes  and mlauts.holo"');
      expect(exported.headers['content-disposition']).toContain(
        `filename*=UTF-8''${encodeURIComponent('Take Five, with “quotes” — and ümlauts.holo')}`,
      );
      const file = exported.rawPayload;
      // the size the check said is the file's, to the byte
      expect((check.json() as { bytes: number }).bytes).toBe(file.length);
      // nothing left of the export once it's been sent
      await vi.waitFor(() => expect(readdirSync(join(hereDir, '.song-files'))).toEqual([]));

      const imported = await there.app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: file,
      });
      expect(imported.statusCode).toBe(201);
      const got = imported.json() as Project;
      expect(got.id).not.toBe(made.id);
      expect(got.revision).toBe(0);
      expect(got.origin).toBeNull();
      // where its tracks came from is the other computer's too
      expect(got.tracks.every((t) => t.origin === undefined)).toBe(true);
      // its audio files have new ids, and the song names them wherever it did
      const ids = new Map((saved.files ?? []).map((f, i) => [f.id, got.files?.[i]?.id ?? '']));
      for (const [from, to] of ids) {
        expect(to).toMatch(/^aud_[a-z0-9]+$/);
        expect(to).not.toBe(from);
      }
      expect(got.tracks[0]?.regions[0]?.audio?.file).toBe(ids.get(files.take));
      expect(got.tracks[1]?.instrument).toMatchObject({ type: 'sample', file: ids.get(files.hit) });
      expect(content(got)).toEqual(content(withAudioIds(saved, ids)));
      expect(got.midiMap).toEqual(saved.midiMap);
      expect(got.midiMap).toHaveLength(2);
      // the recordings, byte for byte, under the new song and their new ids
      for (const [from, to] of ids) {
        const a = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/files/${from}` });
        const b = await there.app.inject({ method: 'GET', url: `/api/projects/${got.id}/files/${to}` });
        expect(b.statusCode).toBe(200);
        expect(Buffer.compare(a.rawPayload, b.rawPayload)).toBe(0);
      }
      expect(there.services.store.row(got.id)).toMatchObject({ artist: 'The Quartet', album: 'Time Out' });
      // imported twice: two songs, each with its own files (no id is ever shared)
      const again = (
        await there.app.inject({
          method: 'POST',
          url: '/api/import/song',
          headers: { 'content-type': 'application/zip' },
          payload: file,
        })
      ).json() as Project;
      expect(again.id).not.toBe(got.id);
      expect(again.files?.map((f) => f.id)).not.toEqual(got.files?.map((f) => f.id));
      expect(readdirSync(join(thereDir, '.song-files'))).toEqual([]);
    } finally {
      await here.app.close();
      await there.app.close();
    }
  }, 30_000);

  it('names every audio file a song plays, wherever it plays it, and changes them there alone', () => {
    const p = everyPlace();
    expect(songAudioIds(p)).toEqual(['aud_art1', 'aud_curve1', 'aud_curve2', 'aud_hit1', 'aud_take1']);
    const ids = new Map([
      ['aud_take1', 'aud_new1'],
      ['aud_hit1', 'aud_new2'],
      ['aud_art1', 'aud_new3'],
      ['aud_curve1', 'aud_new4'],
      ['aud_curve2', 'aud_new5'],
      // (what a crafted file's list could make of a name)
      ['Bass', 'aud_new6'],
    ]);
    const moved = withAudioIds(p, ids);
    expect(songAudioIds(moved)).toEqual(['aud_new1', 'aud_new2', 'aud_new3', 'aud_new4', 'aud_new5']);
    expect(moved.tracks[1]?.articulations[0]?.instrument).toMatchObject({ file: 'aud_new3' });
    expect(moved.master.inserts[0]?.settings?.curve).toBe('aud_new4');
    expect(moved.buses[0]?.channel.inserts[0]?.settings?.curve).toBe('aud_new5');
    // a track named as a file is, or a file listed under a name, is left as it was
    expect(moved.tracks.map((t) => t.name)).toEqual(['Bass', 'aud_take1']);
    expect(moved.files?.map((f) => f.id)).toEqual(['aud_new1', 'aud_new2', 'Bass']);
    // and the song it came from is as it was
    expect(songAudioIds(p)).toEqual(['aud_art1', 'aud_curve1', 'aud_curve2', 'aud_hit1', 'aud_take1']);
  });

  it('says what the computer it came from no longer had, and is taken all the same', async () => {
    const hereDir = scratch();
    const here = await buildApp(config(hereDir));
    const there = await buildApp(config(scratch()));
    try {
      const doc = song({ take: 'aud_gone1', hit: 'aud_gone2' });
      const made = (
        await here.app.inject({ method: 'POST', url: '/api/projects', payload: { doc } })
      ).json() as Project;
      const exported = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song` });
      const zip = join(hereDir, 'got.holo');
      writeFileSync(zip, exported.rawPayload);
      const z = openZip(zip);
      expect(readSongFile(z).header.missing).toEqual(['aud_gone1', 'aud_gone2']);
      z.close();
      const imported = await there.app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: exported.rawPayload,
      });
      expect(imported.statusCode).toBe(201);
    } finally {
      await here.app.close();
      await there.app.close();
    }
  });

  it('isn’t written for a song whose audio is more than a song file carries (it could never be imported)', async () => {
    const dataDir = scratch();
    const audioDir = join(dataDir, 'audio', 'prj_big');
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, 'aud_take1.wav'), wav);
    writeFileSync(join(audioDir, 'aud_hit1.wav'), wav);
    const p = { ...song({ take: 'aud_take1', hit: 'aud_hit1' }), id: 'prj_big' };
    const limits: SongFileLimits = { ...SONG_FILE_LIMITS, bytes: wav.length + 4000 };
    // by how much, and the limit: two numbers that differ (once "4.0 GB … (4.0 GB)", from rounding)
    const over = (() => {
      try {
        planSongFile(p, { audioDir, app: 'test', limits });
      } catch (err) {
        return (err as Error).message;
      }
      return '';
    })();
    const [, by, cap] = /^This song is (.+) more than a song file carries \((.+)\)$/.exec(over) ?? [];
    expect(cap).toBe(songFileSize(limits.bytes));
    expect(by).toMatch(/^\d+(\.\d)? (bytes|KB)$/);
    expect(by).not.toBe(cap);
    // the routes say so, before and instead of a file
    const store = new Store(dataDir);
    store.save(p, null, 'test');
    const app = Fastify();
    songFileRoutes(app, { store, dataDir, audioDir: (id) => join(dataDir, 'audio', id), version: 'test', limits });
    try {
      for (const url of ['/api/projects/prj_big/song/check', '/api/projects/prj_big/song']) {
        const r = await app.inject({ method: 'GET', url });
        expect(r.statusCode, url).toBe(413);
        expect((r.json() as { error: string }).error).toMatch(/more than a song file carries/);
      }
      // (refused before any file was made: no work folder at all)
      expect(existsSync(join(dataDir, '.song-files'))).toBe(false);
      // what a runner or a link carries (the packs alone) holds none of its recordings, so they don't count
      const packs = await app.inject({ method: 'GET', url: '/api/projects/prj_big/song?packs=only' });
      expect(packs.statusCode).toBe(200);
      const file = join(dataDir, 'packs-only.holo');
      writeFileSync(file, packs.rawPayload);
      const z = openZip(file);
      try {
        expect(zipEntries(z).map((e) => e.name)).toEqual(['song.json']);
      } finally {
        z.close();
      }
    } finally {
      await app.close();
      store.close();
    }
  });

  it('carries packs past what a song file holds (its maps still held to theirs)', () => {
    const carry = packCarryLimits(SONG_FILE_LIMITS);
    expect(carry.bytes).toBeGreaterThan(64 * 1024 ** 4);
    expect(carry.entries).toBeGreaterThanOrEqual(1_000_000);
    expect(carry.directory).toBeGreaterThan(SONG_FILE_LIMITS.directory);
    expect({ ...carry, bytes: 0, entries: 0, directory: 0 }).toEqual({
      ...SONG_FILE_LIMITS,
      bytes: 0,
      entries: 0,
      directory: 0,
    });
  });
});

describe('what a POST of another kind does (it once crashed the server)', () => {
  it('is refused before anything is made, as many times as it’s sent, and the server stands', async () => {
    const dataDir = scratch();
    const { app } = await buildApp(config(dataDir));
    try {
      const song = (await app.inject({ method: 'POST', url: '/api/projects', payload: { title: 'x' } })).json() as {
        id: string;
      };
      const urls = ['/api/import/song', '/api/packs/import', `/api/projects/${song.id}/files?name=Take.wav`];
      for (let round = 0; round < 40; round++)
        for (const url of urls)
          for (const type of ['text/plain', 'application/octet-stream']) {
            const r = await app.inject({
              method: 'POST',
              url,
              headers: { 'content-type': type },
              payload: 'not a file',
            });
            expect(r.statusCode, `${url} ${type}`).toBe(415);
          }
      // nothing made: no work folder of the song files, no pack upload, no audio file
      const work = join(dataDir, '.song-files');
      expect(existsSync(work) ? readdirSync(work) : []).toEqual([]);
      const packs = join(dataDir, 'packs');
      expect(existsSync(packs) ? readdirSync(packs).filter((n) => n.startsWith('.upload-')) : []).toEqual([]);
      const audio = join(dataDir, 'audio', song.id);
      expect(existsSync(audio) ? readdirSync(audio) : []).toEqual([]);
      // and it still answers
      expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  }, 60_000);
});

describe('an upload the disk refuses (it once waited for good)', () => {
  // (/dev/full: a file every write to fails as a full disk's does)
  it.skipIf(!existsSync('/dev/full'))(
    'is said to be out of room, and the rest of it read and let go, even when it was waiting for the disk',
    async () => {
      let sent = 0;
      const upload = new Readable({
        read() {
          // pieces bigger than a file stream takes at once: the upload waits for the disk after the first
          this.push(sent++ < 16 ? Buffer.alloc(256 * 1024, 1) : null);
        },
      });
      await expect(saveCapped(upload, '/dev/full', 1024 ** 3)).rejects.toMatchObject({ status: 507 });
      await vi.waitFor(() => expect(upload.readableEnded).toBe(true), { timeout: 3000 });
      expect(sent).toBe(17);
    },
  );
});

describe('a song file that isn’t one, or is made to harm', () => {
  const header = (o: Partial<Record<string, unknown>> = {}) => ({
    format: 'holo-song',
    version: 1,
    app: 'HO[LO] Desk test',
    exported: '2026-12-01T00:00:00.000Z',
    song: { ...newProject('Song'), id: 'prj_abcdefghij' },
    ...o,
  });
  const withFile = (o: Partial<Record<string, unknown>> = {}) => {
    const p = song({ take: 'aud_take1', hit: 'aud_hit1' });
    return header({ song: { ...p, id: 'prj_abcdefghij' }, ...o });
  };

  /** A small app with only the song file routes (and a store that may fail), to try a file on. */
  async function tryOn(
    body: Buffer,
    o: { limits?: SongFileLimits; free?: number; failDetails?: boolean; failSave?: boolean } = {},
  ) {
    const dataDir = scratch();
    mkdirSync(dataDir, { recursive: true });
    const store = new Store(dataDir);
    if (o.failDetails)
      store.setDetails = () => {
        throw new Error('the database is busy');
      };
    if (o.failSave)
      store.save = () => {
        throw new Error('the database is busy');
      };
    const app = Fastify();
    app.addContentTypeParser('application/zip', (_r, payload, done) => done(null, payload));
    const audioDir = (id: string) => join(dataDir, 'audio', id);
    songFileRoutes(app, {
      store,
      dataDir,
      audioDir,
      version: 'test',
      ...(o.limits ? { limits: o.limits } : {}),
      ...(o.free !== undefined ? { free: () => o.free as number } : {}),
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: body,
      });
      const left = {
        songs: store.list().length,
        audio: existsSync(join(dataDir, 'audio')) ? readdirSync(join(dataDir, 'audio')) : [],
        work: readdirSync(join(dataDir, '.song-files')),
      };
      return { status: res.statusCode, error: (res.json() as { error?: string }).error ?? '', left, dataDir, store };
    } finally {
      await app.close();
      store.close();
    }
  }
  const nothingLeft = { songs: 0, audio: [], work: [] };
  const good = () =>
    zipOf([
      { name: 'song.json', data: text(withFile()) },
      { name: 'audio/aud_take1.wav', data: wav },
      { name: 'audio/aud_hit1.wav', data: wav },
    ]);

  it('refuses what isn’t a song file: not a ZIP, no song.json, not HO[LO]’s, from a newer HO[LO], not a song', async () => {
    const tries: [Buffer, RegExp][] = [
      [Buffer.from('just some bytes, not a zip at all'), /isn’t a HO\[LO\] song file/],
      [Buffer.alloc(0), /isn’t a HO\[LO\] song file/],
      [zipOf([{ name: 'readme.txt', data: text('hi') }]), /isn’t a HO\[LO\] song file/],
      [zipOf([{ name: 'song.json', data: text({ format: 'something-else' }) }]), /isn’t a HO\[LO\] song file/],
      [zipOf([{ name: 'song.json', data: new TextEncoder().encode('{ not json') }]), /song\.json can’t be read/],
      [zipOf([{ name: 'song.json', data: text(header({ version: 2 })) }]), /newer HO\[LO\]/],
      [zipOf([{ name: 'song.json', data: text(header({ song: { title: 3 } })) }]), /isn’t one HO\[LO\] reads/],
      // song.json whose bytes aren't the ones its CRC says
      [zipOf([{ name: 'song.json', data: text(header()), crc: 99 }]), /song\.json can’t be read/],
    ];
    for (const [body, why] of tries) {
      const r = await tryOn(body);
      expect(r.status, String(why)).toBe(400);
      expect(r.error).toMatch(why);
      expect(r.left).toEqual(nothingLeft);
    }
  });

  it('refuses a name that points outside it, as its doc says, and writes nothing there', async () => {
    const names = [
      '../evil.wav',
      'audio/../../evil.wav',
      '/etc/evil.wav',
      'C:/evil.wav',
      'audio\\..\\..\\evil.wav',
      '\\\\server\\share\\evil.wav',
      'audio\\x.wav',
    ];
    for (const name of names) {
      expect(pointsOutside(name), name).toBe(true);
      const r = await tryOn(
        zipOf([
          { name: 'song.json', data: text(withFile()) },
          { name: 'audio/aud_take1.wav', data: wav },
          { name: 'audio/aud_hit1.wav', data: wav },
          { name, data: wav },
        ]),
      );
      expect(r.status, name).toBe(400);
      expect(r.error).toMatch(/points outside it/);
      expect(r.left).toEqual(nothingLeft);
      expect(existsSync(join(r.dataDir, '..', 'evil.wav'))).toBe(false);
    }
    for (const name of ['song.json', 'audio/aud_x1.wav', 'a..b/c.wav']) expect(pointsOutside(name), name).toBe(false);
  });

  it('refuses one missing a recording the song plays', async () => {
    const r = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav },
      ]),
    );
    expect(r.status).toBe(400);
    expect(r.error).toMatch(/missing one of its recordings \(Hit\.wav\)/);
    expect(r.left).toEqual(nothingLeft);
  });

  it('refuses one too big, with too many entries or too big a list of them, or a song.json read past its size', async () => {
    const ok = good();
    const big = await tryOn(ok, { limits: { ...SONG_FILE_LIMITS, bytes: ok.length - 1 } });
    expect(big.status).toBe(413);
    // (the cap it's over, as it is: a test's is a few kilobytes, not 4 GB)
    expect(big.error).toBe(`This song file is bigger than HO[LO] takes (${songFileSize(ok.length - 1)})`);
    expect(big.left).toEqual(nothingLeft);
    const many = await tryOn(ok, { limits: { ...SONG_FILE_LIMITS, entries: 2 } });
    expect(many.error).toMatch(/Too many files/);
    expect(many.left).toEqual(nothingLeft);
    const directory = await tryOn(ok, { limits: { ...SONG_FILE_LIMITS, directory: 100 } });
    expect(directory.error).toMatch(/list of files is too big/);
    expect(directory.left).toEqual(nothingLeft);
    // a song.json said to be small unpacked, but stored as a lot more: never read whole
    const json = text(withFile());
    const sly = await tryOn(
      zipOf([
        { name: 'song.json', data: json },
        { name: 'audio/aud_take1.wav', data: wav },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
      { limits: { ...SONG_FILE_LIMITS, songJson: json.length - 1 } },
    );
    expect(sly.error).toMatch(/song\.json is too big/);
    expect(sly.left).toEqual(nothingLeft);
    // what's left of a file that fits: taken
    expect((await tryOn(ok)).status).toBe(201);
  });

  it('refuses audio packed (a ZIP bomb, or anything but stored), entries that share bytes, and a wrong CRC', async () => {
    const zeros = new Uint8Array(20 * 1024 * 1024);
    const bomb = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: zeros, method: 8, declared: 1000 },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(bomb.status).toBe(400);
    expect(bomb.error).toMatch(/recordings are packed/);
    expect(bomb.left).toEqual(nothingLeft);
    const deflated = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav, method: 8 },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(deflated.error).toMatch(/recordings are packed/);
    expect(deflated.left).toEqual(nothingLeft);
    // one piece of the file under three names: unpacked three times, were it taken
    const shared = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav },
        { name: 'audio/aud_hit1.wav', data: wav, sameAs: 1 },
      ]),
    );
    expect(shared.error).toMatch(/entries overlap/);
    expect(shared.left).toEqual(nothingLeft);
    const wrong = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav, crc: 12345 },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(wrong.error).toMatch(/damaged/);
    expect(wrong.left).toEqual(nothingLeft);
  });

  it('takes back every audio file HO[LO] took and wrote into it, whatever its first bytes', async () => {
    // RIFF chunks, each as given (a pad byte after an odd one)
    const riff = (chunks: [string, Buffer][]) => {
      const body = Buffer.concat(
        chunks.flatMap(([id, data]) => {
          const head = Buffer.alloc(8);
          head.write(id, 0, 'latin1');
          head.writeUInt32LE(data.length, 4);
          return [head, data, Buffer.alloc(data.length & 1)];
        }),
      );
      const head = Buffer.alloc(12);
      head.write('RIFF', 0);
      head.writeUInt32LE(4 + body.length, 4);
      head.write('WAVE', 8);
      return Buffer.concat([head, body]);
    };
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1, 0);
    fmt.writeUInt16LE(1, 2);
    fmt.writeUInt32LE(48000, 4);
    fmt.writeUInt32LE(96000, 8);
    fmt.writeUInt16LE(2, 12);
    fmt.writeUInt16LE(16, 14);
    // a 52-byte "WAV" whose fmt chunk is cut short: audioInfo once read past its end
    const short = Buffer.alloc(52);
    short.write('RIFF', 0);
    short.writeUInt32LE(44, 4);
    short.write('WAVE', 8);
    for (const at of [12, 28, 44]) {
      short.write('fmt ', at);
      short.writeUInt32LE(16, at + 4);
    }
    const kinds: [string, Buffer][] = [
      // a WAV with 100 KB of tags before its sound (audioInfo reads its first 64 KB: no frames found there)
      [
        'Tagged.wav',
        riff([
          ['fmt ', fmt],
          ['LIST', Buffer.alloc(100 * 1024, 0x20)],
          ['data', Buffer.alloc(9600, 1)],
        ]),
      ],
      // a WAV of no length (44 bytes)
      [
        'Empty.wav',
        riff([
          ['fmt ', fmt],
          ['data', Buffer.alloc(0)],
        ]),
      ],
      ['Short.wav', short],
      // an MP3 named .wav (a browser plays it by what it is)
      ['Renamed.wav', Buffer.concat([Buffer.from('ID3\u0004\0\0\0\0\0\0', 'latin1'), Buffer.alloc(400, 0xff)])],
      // AAC after an ID3 tag; an M4A whose first box isn't ftyp; an Ogg file of anything
      [
        'Loop.aac',
        Buffer.concat([Buffer.from('ID3\u0004\0\0\0\0\0\0', 'latin1'), Buffer.from([0xff, 0xf1, 0x50, 0x80])]),
      ],
      [
        'Take.m4a',
        Buffer.concat([
          Buffer.from([0, 0, 0, 8]),
          Buffer.from('free'),
          Buffer.from([0, 0, 0, 12]),
          Buffer.from('ftypM4A '),
        ]),
      ],
      ['Room.ogg', Buffer.from('not what an Ogg file starts with')],
    ];
    const path = join(scratch(), 'short.wav');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, short);
    expect(() => audioInfo(path)).not.toThrow();

    const here = await buildApp(config(scratch()));
    const there = await buildApp(config(scratch()));
    try {
      const made = (
        await here.app.inject({ method: 'POST', url: '/api/projects', payload: { title: 'Kinds' } })
      ).json() as { id: string };
      const files: NonNullable<Project['files']> = [];
      for (const [name, bytes] of kinds) {
        const up = await here.app.inject({
          method: 'POST',
          url: `/api/projects/${made.id}/files?name=${name}`,
          headers: { 'content-type': 'application/x-holo-audio' },
          payload: bytes,
        });
        // the host takes each one
        expect(up.statusCode, name).toBe(201);
        files.push({ id: (up.json() as { id: string }).id, name, seconds: 1, rate: 48000, channels: 1 });
      }
      const doc = { ...newProject('Kinds'), id: made.id, revision: 0, files };
      const put = await here.app.inject({
        method: 'PUT',
        url: `/api/projects/${made.id}`,
        payload: { doc, baseRevision: 0 },
      });
      expect(put.statusCode).toBe(200);
      const exported = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/song` });
      expect(exported.statusCode).toBe(200);
      const imported = await there.app.inject({
        method: 'POST',
        url: '/api/import/song',
        headers: { 'content-type': 'application/zip' },
        payload: exported.rawPayload,
      });
      expect(imported.json()).not.toHaveProperty('error');
      expect(imported.statusCode).toBe(201);
      const got = imported.json() as Project;
      for (const [i, f] of files.entries()) {
        const a = await here.app.inject({ method: 'GET', url: `/api/projects/${made.id}/files/${f.id}` });
        const b = await there.app.inject({ method: 'GET', url: `/api/projects/${got.id}/files/${got.files?.[i]?.id}` });
        expect(b.statusCode, f.name).toBe(200);
        expect(Buffer.compare(a.rawPayload, b.rawPayload), f.name).toBe(0);
      }
    } finally {
      await here.app.close();
      await there.app.close();
    }
  }, 30_000);

  it('takes a song.json packed bigger than the whole file unpacked (its recordings stored, as always)', async () => {
    // song.json with a lot of room in it (JSON allows spaces at its end): deflated to almost nothing
    const json = new TextEncoder().encode(`${JSON.stringify(withFile())}${' '.repeat(400 * 1024)}`);
    const body = zipOf([
      { name: 'song.json', data: json, method: 8 },
      { name: 'audio/aud_take1.wav', data: wav },
      { name: 'audio/aud_hit1.wav', data: wav },
    ]);
    expect(json.length).toBeGreaterThan(body.length);
    const r = await tryOn(body);
    expect(r.error).toBe('');
    expect(r.status).toBe(201);
  });

  it('changes only its audio files’ ids, where the song plays them: a track named as one keeps its name', async () => {
    const p = everyPlace();
    const r = await tryOn(
      zipOf([
        { name: 'song.json', data: text(header({ song: { ...p, id: 'prj_abcdefghij' }, missing: ['Bass'] })) },
        ...['aud_take1', 'aud_hit1', 'aud_art1', 'aud_curve1', 'aud_curve2'].map((id) => ({
          name: `audio/${id}.wav`,
          data: wav,
        })),
      ]),
    );
    expect(r.status).toBe(201);
    const store = new Store(r.dataDir);
    try {
      const got = store.get(store.list()[0]?.id as string) as Project;
      expect(got.tracks.map((t) => t.name)).toEqual(['Bass', 'aud_take1']);
      expect(got.files?.[2]?.id).toBe('Bass');
      // every place it plays a file: the file's new id, and that file here
      const played = [
        got.tracks[0]?.regions[0]?.audio?.file,
        (got.tracks[1]?.instrument as { file?: string } | undefined)?.file,
        (got.tracks[1]?.articulations[0]?.instrument as { file?: string } | undefined)?.file,
        got.master.inserts[0]?.settings?.curve,
        got.buses[0]?.channel.inserts[0]?.settings?.curve,
      ];
      const kept = readdirSync(join(r.dataDir, 'audio', got.id)).map((f) => f.replace(/\.wav$/, ''));
      expect(played.every((id) => id && kept.includes(id))).toBe(true);
      expect(new Set(played).size).toBe(5);
      expect(
        played.some((id) => ['aud_take1', 'aud_hit1', 'aud_art1', 'aud_curve1', 'aud_curve2'].includes(id ?? '')),
      ).toBe(false);
    } finally {
      store.close();
    }
  });

  it('says there’s no room when there isn’t, before unpacking anything', async () => {
    const r = await tryOn(good(), { free: 1024 });
    expect(r.status).toBe(507);
    expect(r.error).toMatch(/isn’t room on this computer/);
    expect(r.left).toEqual(nothingLeft);
  });

  it('leaves no audio behind when the song can’t be saved, and keeps the song when its details can’t', async () => {
    const failed = await tryOn(good(), { failSave: true });
    expect(failed.status).toBe(500);
    expect(failed.left).toEqual(nothingLeft);
    // (a file with an artist, so its details are set after the song is saved)
    const withDetails = zipOf([
      { name: 'song.json', data: text(withFile({ details: { artist: 'The Quartet' } })) },
      { name: 'audio/aud_take1.wav', data: wav },
      { name: 'audio/aud_hit1.wav', data: wav },
    ]);
    const kept = await tryOn(withDetails, { failDetails: true });
    expect(kept.status).toBe(201);
    expect(kept.left.songs).toBe(1);
    expect(kept.left.audio).toHaveLength(1);
    expect(readdirSync(join(kept.dataDir, 'audio', kept.left.audio[0] as string))).toHaveLength(2);
  });

  it('keeps an artist and album as Details does: trimmed, spaces made one, empty none, 120 characters', async () => {
    const r = await tryOn(
      zipOf([
        {
          name: 'song.json',
          data: text(withFile({ details: { artist: '  The   Quartet  ', album: `${'a'.repeat(200)}` } })),
        },
        { name: 'audio/aud_take1.wav', data: wav },
        { name: 'audio/aud_hit1.wav', data: wav },
      ]),
    );
    expect(r.status).toBe(201);
    const store = new Store(r.dataDir);
    try {
      const row = store.list()[0];
      expect(row?.artist).toBe('The Quartet');
      expect(row?.album).toBe('a'.repeat(120));
    } finally {
      store.close();
    }
  });

  it('takes only what the song names (other entries let go)', async () => {
    const extra = await tryOn(
      zipOf([
        { name: 'song.json', data: text(withFile()) },
        { name: 'audio/aud_take1.wav', data: wav },
        { name: 'audio/aud_hit1.wav', data: wav },
        { name: 'audio/aud_other1.wav', data: wav },
        { name: 'notes.txt', data: text('hello') },
        { name: 'audio/aud_take1.exe', data: wav },
      ]),
    );
    expect(extra.status).toBe(201);
    expect(extra.left.songs).toBe(1);
    const dir = join(extra.dataDir, 'audio', extra.left.audio[0] as string);
    expect(readdirSync(dir)).toHaveLength(2);
  });
});
