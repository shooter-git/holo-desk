/**
 * A song as one file (`.holo`): exported with its audio files, imported on another computer as a new song,
 * the same song with the same recordings, byte for byte; and a file that isn't one, or is made to harm,
 * refused with nothing left behind, the server standing.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { encodeWav } from '@holo/engine';
import { newAudioTrack, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { audioInfo } from '../src/pack-import.ts';
import {
  planSongFile,
  pointsOutside,
  readSongFile,
  SONG_FILE_LIMITS,
  type SongFileLimits,
  songAudioIds,
  songFileRoutes,
  withAudioIds,
} from '../src/song-file.ts';
import { openZip } from '../src/zip-read.ts';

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
  p.origin = { creation: 'some-game', piece: 'title', exportedAt: '2026-12-01T00:00:00.000Z' };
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

  it('names every audio file a song plays, and changes them all', () => {
    const p = song({ take: 'aud_take1', hit: 'aud_hit1' });
    p.files = p.files?.slice(0, 1);
    expect(songAudioIds(p)).toEqual(['aud_hit1', 'aud_take1']);
    const moved = withAudioIds(
      p,
      new Map([
        ['aud_take1', 'aud_new1'],
        ['aud_hit1', 'aud_new2'],
      ]),
    );
    expect(songAudioIds(moved)).toEqual(['aud_new1', 'aud_new2']);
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
    expect(() => planSongFile(p, { audioDir, app: 'test', limits })).toThrow(/more than a song file carries/);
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
    } finally {
      await app.close();
      store.close();
    }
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
    expect(big.error).toMatch(/bigger than HO\[LO\] takes \(4 GB\)/);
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

  it('refuses audio that isn’t what it says it is, a WAV cut short included, with a word and not a crash', async () => {
    // a 52-byte "WAV" whose fmt chunk is cut short: audioInfo used to read past its end
    const short = Buffer.alloc(52);
    short.write('RIFF', 0);
    short.writeUInt32LE(44, 4);
    short.write('WAVE', 8);
    short.write('fmt ', 12);
    short.writeUInt32LE(16, 16);
    short.write('fmt ', 28);
    short.writeUInt32LE(16, 32);
    short.write('fmt ', 44);
    short.writeUInt32LE(16, 48);
    const path = join(scratch(), 'short.wav');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, short);
    expect(() => audioInfo(path)).not.toThrow();
    const files = (song({ take: 'aud_take1', hit: 'aud_hit1' }).files ?? []).map((f) => ({ ...f, name: f.name }));
    const asMp3 = header({
      song: {
        ...song({ take: 'aud_take1', hit: 'aud_hit1' }),
        id: 'prj_abcdefghij',
        files,
      },
    });
    for (const [entries, why] of [
      [
        [
          { name: 'song.json', data: text(withFile()) },
          { name: 'audio/aud_take1.wav', data: short },
          { name: 'audio/aud_hit1.wav', data: wav },
        ],
        /isn’t the audio it says it is/,
      ],
      [
        [
          { name: 'song.json', data: text(asMp3) },
          { name: 'audio/aud_take1.mp3', data: new Uint8Array(64 * 1024) },
          { name: 'audio/aud_hit1.wav', data: wav },
        ],
        /isn’t the audio it says it is/,
      ],
    ] as [Made[], RegExp][]) {
      const r = await tryOn(zipOf(entries));
      expect(r.status).toBe(400);
      expect(r.error).toMatch(why);
      expect(r.left).toEqual(nothingLeft);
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
