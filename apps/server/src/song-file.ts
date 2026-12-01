/**
 * A song as one file, to take it to another computer (`.holo`): a ZIP holding `song.json` (the song,
 * its artist and album, and what made the file) and the song's own audio files, `audio/<id>.<ext>` (its
 * recordings, the audio it imported, a Sampler's files: what it lists in `files` and names anywhere
 * else by id). Nothing else goes in: no bounces, no history, no conversations with the agent.
 *
 * Importing one makes a new song, whatever is on this computer already: a new id (its audio files keep
 * theirs, in the new song's own folder), no creation (that link is the other computer's). Packs it plays
 * that aren't installed here are said in the studio, which offers to install them.
 *
 * A file comes from anyone, so reading one is careful: its size, how many entries it has, and how much
 * the entries it takes unpack to are capped before any is unpacked; an entry is never unpacked past the
 * size the archive says; a name that points outside the archive's own folder refuses the whole file; only
 * the entries the song names are taken, each one of the audio files HO[LO] keeps (WAV, MP3, OGG, M4A,
 * AAC), a WAV checked as one; the song is checked as every song is (parseProject).
 */
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { ZipWriter } from '@holo/music';
import { newId, type Project, parseProject } from '@holo/session';
import type { FastifyInstance } from 'fastify';
import type { SongDetails, Store } from './db.ts';
import { audioInfo } from './pack-import.ts';
import { extractEntry, openZip, type ZipEntry, type ZipFile, zipEntries } from './zip-read.ts';

/** What a song file says it is. */
export const SONG_FORMAT = 'holo-song';
/** Its layout's version: a newer one is refused (made by a newer HO[LO]), an older one read as it was. */
export const SONG_FORMAT_VERSION = 1;

export interface SongFileLimits {
  /** The file itself. */
  bytes: number;
  /** Entries in it. */
  entries: number;
  /** What the entries taken unpack to, together. */
  unpacked: number;
  /** song.json. */
  songJson: number;
}

/** Long recordings are big (as an upload's 4 GB); a song's own text is never near 32 MB. */
export const SONG_FILE_LIMITS: SongFileLimits = {
  bytes: 4 * 1024 ** 3,
  entries: 10_000,
  unpacked: 8 * 1024 ** 3,
  songJson: 32 * 1024 ** 2,
};

/** The audio files a host keeps under a song (FLAC and AIFF are made WAV as they come). */
const KEPT = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac']);
const AUDIO_ID = /^aud_[a-z0-9]+$/;

/** song.json: the song, and around it. */
export interface SongFileHeader {
  format: typeof SONG_FORMAT;
  version: number;
  /** What wrote it ("HO[LO] Desk 0.13.5"). */
  app: string;
  /** When (ISO). */
  exported: string;
  /** The library's artist and album (not in the song itself). */
  details?: SongDetails;
  /** Audio files the song names that the computer it came from no longer had: it plays silence there. */
  missing?: string[];
  song: Project;
}

/** The audio files a song plays: those it lists, and any other of its ids it names (a Sampler's, a drift curve). */
export function songAudioIds(project: Project): string[] {
  const ids = new Set((project.files ?? []).map((f) => f.id));
  JSON.stringify(project, (_k, v: unknown) => {
    if (typeof v === 'string' && AUDIO_ID.test(v)) ids.add(v);
    return v;
  });
  return [...ids].sort();
}

/** One of a song's audio files as the host keeps it (`<id>.<ext>`), or null. */
function keptFile(dir: string, id: string): string | null {
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir).find((f) => f.startsWith(`${id}.`) && KEPT.has(f.slice(id.length).toLowerCase()));
  return found ? join(dir, found) : null;
}

/**
 * A song's file written to `out`: song.json first, then each audio file it plays that's here (one at a
 * time, stored: a recording hardly packs). What it names and isn't here is said in `missing`.
 */
export function writeSongFile(
  out: string,
  project: Project,
  o: { audioDir: string; app: string; details?: SongDetails; now?: Date },
): { files: number; missing: string[] } {
  const now = o.now ?? new Date();
  const present: [string, string][] = [];
  const missing: string[] = [];
  for (const id of songAudioIds(project)) {
    const path = keptFile(o.audioDir, id);
    if (path) present.push([id, path]);
    else missing.push(id);
  }
  const header: SongFileHeader = {
    format: SONG_FORMAT,
    version: SONG_FORMAT_VERSION,
    app: o.app,
    exported: now.toISOString(),
    ...(o.details && (o.details.artist || o.details.album) ? { details: o.details } : {}),
    ...(missing.length ? { missing } : {}),
    song: project,
  };
  const zip = new ZipWriter(out);
  try {
    zip.add('song.json', new TextEncoder().encode(`${JSON.stringify(header, null, 1)}\n`), now);
    for (const [id, path] of present)
      zip.add(`audio/${id}${path.slice(path.lastIndexOf('.')).toLowerCase()}`, readFileSync(path), now);
  } finally {
    zip.close();
  }
  return { files: present.length, missing };
}

/** What a song file holds, once it's been checked: the song, and the archive's entry for each audio file. */
export interface SongFileContents {
  header: SongFileHeader;
  project: Project;
  audio: Map<string, ZipEntry>;
}

/** Why a file isn't taken: said to whoever imported it (400, or 413 for one too big). */
export class SongFileError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const NOT_A_SONG = 'This isn’t a HO[LO] song file (.holo)';

/** A song file read and checked (nothing unpacked yet but song.json): refused with a SongFileError. */
export function readSongFile(zip: ZipFile, limits: SongFileLimits = SONG_FILE_LIMITS): SongFileContents {
  let entries: ZipEntry[];
  try {
    entries = zipEntries(zip, limits.entries);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new SongFileError(/Too many/.test(why) ? `${NOT_A_SONG}: ${why}` : NOT_A_SONG);
  }
  for (const e of entries) {
    const parts = e.name.replace(/\\/g, '/').split('/');
    if (e.name.startsWith('/') || /^[a-z]:/i.test(e.name) || parts.includes('..'))
      throw new SongFileError(`${NOT_A_SONG}: ${e.name} points outside it`);
  }
  const songEntry = entries.find((e) => e.name === 'song.json');
  if (!songEntry) throw new SongFileError(NOT_A_SONG);
  if (songEntry.length > limits.songJson) throw new SongFileError(`${NOT_A_SONG}: its song.json is too big`);
  let header: SongFileHeader;
  try {
    const raw = zip.read(songEntry.dataAt, songEntry.compressed);
    const text =
      songEntry.method === 0
        ? raw
        : songEntry.method === 8
          ? inflateRawSync(raw, { maxOutputLength: Math.max(1, songEntry.length) })
          : null;
    if (!text || text.length !== songEntry.length) throw new Error('damaged');
    header = JSON.parse(text.toString('utf8')) as SongFileHeader;
  } catch {
    throw new SongFileError(`${NOT_A_SONG}: its song.json can’t be read`);
  }
  if (!header || typeof header !== 'object' || header.format !== SONG_FORMAT) throw new SongFileError(NOT_A_SONG);
  if (!Number.isInteger(header.version) || header.version < 1) throw new SongFileError(NOT_A_SONG);
  if (header.version > SONG_FORMAT_VERSION)
    throw new SongFileError('This song file was made by a newer HO[LO]: update HO[LO] here first');
  let project: Project;
  try {
    project = parseProject(header.song);
  } catch (err) {
    throw new SongFileError(
      `The song in this file isn’t one HO[LO] reads (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  const missing = new Set(Array.isArray(header.missing) ? header.missing.filter((m) => typeof m === 'string') : []);
  const byId = new Map<string, ZipEntry>();
  for (const e of entries) {
    const m = /^audio\/(aud_[a-z0-9]+)(\.[a-z0-9]+)$/.exec(e.name);
    if (m?.[1] && m[2] && KEPT.has(m[2]) && !byId.has(m[1])) byId.set(m[1], e);
  }
  const audio = new Map<string, ZipEntry>();
  let unpacked = songEntry.length;
  for (const id of songAudioIds(project)) {
    const e = byId.get(id);
    if (!e) {
      if (missing.has(id)) continue;
      const name = project.files?.find((f) => f.id === id)?.name ?? id;
      throw new SongFileError(`This song file is missing one of its recordings (${name})`);
    }
    unpacked += e.length;
    audio.set(id, e);
  }
  if (unpacked > limits.unpacked) throw new SongFileError('This song file unpacks to more than HO[LO] takes');
  return { header, project, audio };
}

/**
 * An upload saved to a file, refused past `max` bytes: what comes after is read and let go (the request
 * isn't cut off, so the refusal can be answered).
 */
function saveCapped(stream: NodeJS.ReadableStream, path: string, max: number): Promise<number> {
  return new Promise((ok, fail) => {
    const out = createWriteStream(path);
    let got = 0;
    let refused = false;
    const refuse = (err: Error) => {
      if (refused) return;
      refused = true;
      out.destroy();
      fail(err);
    };
    stream.on('data', (chunk: Buffer) => {
      if (refused) return;
      got += chunk.length;
      if (got > max) return refuse(new SongFileError('This song file is bigger than HO[LO] takes', 413));
      if (!out.write(chunk)) {
        stream.pause();
        out.once('drain', () => stream.resume());
      }
    });
    stream.on('end', () => {
      if (!refused) out.end(() => ok(got));
    });
    stream.on('error', refuse);
    out.on('error', refuse);
  });
}

export interface SongFileDeps {
  store: Store;
  dataDir: string;
  /** Where a song's audio files are kept (app.ts's audioDir). */
  audioDir: (song: string) => string;
  /** This HO[LO]'s version, said in the files it writes. */
  version: string;
  limits?: SongFileLimits;
}

/**
 * The routes: `GET /api/projects/:id/song` (the song's file, `<title>.holo`) and `POST /api/import/song`
 * (a song file as the body, `application/zip`: the new song, 201). Their files are made and read in a
 * folder of their own in the data folder, removed when they're done.
 */
export function songFileRoutes(app: FastifyInstance, deps: SongFileDeps): void {
  const limits = deps.limits ?? SONG_FILE_LIMITS;
  const root = join(deps.dataDir, '.song-files');
  // what an export or an import stopped part-way through left
  rmSync(root, { recursive: true, force: true });
  const work = () => {
    const dir = join(root, randomBytes(8).toString('hex'));
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  app.get<{ Params: { id: string } }>('/api/projects/:id/song', async (req, reply) => {
    const project = deps.store.get(req.params.id);
    if (!project) return reply.code(404).send({ error: 'No such project' });
    const row = deps.store.row(project.id);
    const dir = work();
    const file = join(dir, 'song.holo');
    try {
      writeSongFile(file, project, {
        audioDir: deps.audioDir(project.id),
        app: `HO[LO] Desk ${deps.version}`,
        details: { artist: row?.artist ?? null, album: row?.album ?? null },
      });
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    const ascii = project.title.replace(/[^\w\- ]+/g, '').trim() || 'song';
    const stream = createReadStream(file);
    stream.on('close', () => rmSync(dir, { recursive: true, force: true }));
    return reply
      .type('application/x-holo-song')
      .header(
        'content-disposition',
        `attachment; filename="${ascii}.holo"; filename*=UTF-8''${encodeURIComponent(`${project.title || 'song'}.holo`)}`,
      )
      .header('cache-control', 'no-store')
      .send(stream);
  });

  app.post('/api/import/song', async (req, reply) => {
    const dir = work();
    const id = newId('prj');
    const audioDir = deps.audioDir(id);
    try {
      const file = join(dir, 'song.holo');
      if (!(await saveCapped(req.body as NodeJS.ReadableStream, file, limits.bytes)))
        throw new SongFileError(NOT_A_SONG);
      const zip = openZip(file);
      let contents: SongFileContents;
      try {
        contents = readSongFile(zip, limits);
      } finally {
        zip.close();
      }
      if (contents.audio.size) mkdirSync(audioDir, { recursive: true });
      for (const [fileId, entry] of contents.audio) {
        const out = join(audioDir, `${fileId}${entry.name.slice(entry.name.lastIndexOf('.'))}`);
        try {
          await extractEntry(file, entry, out);
        } catch {
          throw new SongFileError(`This song file is damaged (${entry.name})`);
        }
        if (out.endsWith('.wav') && !audioInfo(out).frames && entry.length > 44)
          throw new SongFileError(`One of this song file’s recordings isn’t a WAV it says it is (${entry.name})`);
      }
      const now = new Date().toISOString();
      const saved = deps.store.save(
        { ...contents.project, id, origin: null, revision: 0, created: now, modified: now },
        null,
        'import',
      );
      if (!saved) throw new SongFileError('The song couldn’t be saved');
      const details = contents.header.details;
      if (details && (typeof details.artist === 'string' || typeof details.album === 'string'))
        deps.store.setDetails(id, {
          ...(typeof details.artist === 'string' ? { artist: details.artist.slice(0, 200) } : {}),
          ...(typeof details.album === 'string' ? { album: details.album.slice(0, 200) } : {}),
        });
      return reply.code(201).send(saved);
    } catch (err) {
      rmSync(audioDir, { recursive: true, force: true });
      if (err instanceof SongFileError) {
        // (one too big: the rest of it isn't wanted on this connection)
        if (err.status === 413) reply.header('connection', 'close');
        return reply.code(err.status).send({ error: err.message });
      }
      throw err;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
