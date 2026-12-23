/**
 * A song as one file, to take it to another computer (`.holo`): a ZIP holding `song.json` (the song,
 * its artist and album, and what made the file), the song's own audio files, `audio/<id>.<ext>` (its
 * recordings, the audio it imported, a Sampler's files: what it lists in `files` and names anywhere
 * else by id), and of the packs of your own it plays, what it plays (`packs/<id>/`: song-packs.ts), all
 * stored as they are. Nothing else goes in: no bounces, no history, no conversations with the agent, no
 * pack HO[LO] pins. A song whose audio and samples come to more than a song file carries isn't written
 * as one.
 *
 * Importing one makes a new song, whatever is on this computer already: a new id, its audio files new
 * ids too (the song's references to them made the same), no creation (that link, the song's and its
 * tracks', is the other computer's). The packs of your own it carries are installed as yours (or found
 * here already); HO[LO]'s packs it plays that aren't installed here are said in the studio, which offers
 * to install them.
 *
 * A file comes from anyone, so reading one is careful. Before anything is unpacked: the file is at most
 * 4 GB (said before it's sent, too), its list of entries is of a bounded size, no two entries share
 * bytes, the audio files it takes are stored (so they unpack to no more than the file is) and the
 * computer has room for them. A name that points outside the archive's own folder (`..`, a `/` or a
 * drive at the start, any `\`) refuses the whole file, as a pack's map naming a file outside the pack
 * does (song-packs.ts checks each map). song.json is read at its own size only and must
 * match its CRC, as every audio file it takes must; only the audio files the song names are taken, each
 * one of the kinds HO[LO] keeps (WAV, MP3, OGG, M4A, AAC, by its name's ending). Their bytes aren't
 * judged beyond that: an audio file is taken as a song's upload is (whatever HO[LO] took and wrote
 * into a song file comes back in), and what plays it reads it as it would there. The song is checked
 * as every song is (parseProject). Everything is unpacked in a folder of its own and moved in place
 * only as the song is saved: a refused or interrupted import leaves nothing behind.
 */
import { randomBytes } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { SONG_FILE_MAX_BYTES, songFileSize, songFileTooBig } from '@holo/host/song-file';
import { ZipWriter } from '@holo/music';
import { type Instrument, newId, type Project, parseProject } from '@holo/session';
import type { FastifyInstance } from 'fastify';
import { cleanDetail, DETAIL_MAX, type SongDetails, type Store } from './db.ts';
import { clearClaims, type HashedHere, isUpload, keepOwnUid, ownUid } from './pack-import.ts';
import { shippedMaps } from './pack-install.ts';
import { packIdsNamed, withPackIds } from './pack-refs.ts';
import type { Packs } from './packs.ts';
import {
  MOVING,
  moveInto,
  NO_ROOM,
  NOT_A_SONG,
  packsTurn,
  pointsOutside,
  readJsonEntry,
  SongFileError,
} from './song-file-shared.ts';
import {
  type CarriedContents,
  type CarriedPack,
  lookAtCarriedPacks,
  type OwnPack,
  type PackPlacement,
  type PackPlan,
  type PlaceOptions,
  placeCarriedPacks,
  planOwnPacks,
  readCarriedPacks,
  unpackCarriedPacks,
} from './song-packs.ts';
import { extractEntry, openZip, type ZipEntry, type ZipFile, zipEntries } from './zip-read.ts';

export { pointsOutside, SongFileError };

/** What a song file says it is. */
export const SONG_FORMAT = 'holo-song';
/** Its layout's version: a newer one is refused (made by a newer HO[LO]), an older one read as it was. */
export const SONG_FORMAT_VERSION = 1;

export interface SongFileLimits {
  /** The file itself (what's taken, and what's written). */
  bytes: number;
  /** Entries in it. */
  entries: number;
  /** Its list of entries (the ZIP's central directory). */
  directory: number;
  /** song.json. */
  songJson: number;
  /** A carried pack's map. */
  packMap: number;
  /** All the carried packs' maps together. */
  packMaps: number;
  /** Packs of your own carried. */
  packs: number;
}

/** Long recordings are big (as an upload's 4 GB); a song's own text is never near 32 MB. */
export const SONG_FILE_LIMITS: SongFileLimits = {
  bytes: SONG_FILE_MAX_BYTES,
  entries: 10_000,
  directory: 32 * 1024 ** 2,
  songJson: 32 * 1024 ** 2,
  packMap: 32 * 1024 ** 2,
  packMaps: 32 * 1024 ** 2,
  packs: 100,
};

/**
 * What `?packs=only` hands a runner or a link carrying a song's packs into a private project: never
 * imported as a song, so not held to a song file's size or count of files (a song playing several big
 * sampled kits is many gigabytes and many thousands of samples), only to the room on the disk; its maps
 * keep their limits.
 */
export function packCarryLimits(limits: SongFileLimits): SongFileLimits {
  return {
    ...limits,
    bytes: Number.MAX_SAFE_INTEGER,
    entries: Math.max(limits.entries, 1_000_000),
    directory: Math.max(limits.directory, 512 * 1024 ** 2),
  };
}

/** Songs' text worked out at once, at most, by the background pass over songs saved before their packs (or lengths) were kept. */
const INDEX_TURN = 2 * 1024 * 1024;

/** Room left over on the computer once a song's audio is in, at least. */
const SPARE_BYTES = 64 * 1024 * 1024;

/** The audio files a host keeps under a song (FLAC and AIFF are made WAV as they come). */
const KEPT = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.hpst']);
/** A song's own file: an audio file (aud_…), or an installed plugin's saved state (pst_…). */
const AUDIO_ID = /^(aud|pst)_[a-z0-9]+$/;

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
  /** The packs of your own it carries (song-packs.ts): each one's map and files under `packs/<id>/`. */
  packs?: CarriedPack[];
  song: Project;
}

/**
 * Every place a song names one of its audio files, each with the way to change it: its list of files,
 * an audio region's clip, a Sampler (a track's, or an articulation's), a Wow & Flutter's drift curve (on
 * any channel: the engine's pluginClips). Only ids shaped as HO[LO] makes them (`aud_…`): nothing else
 * can be a file of the song's. A new place for an audio file's id goes here too, or an imported song
 * loses that file.
 */
function audioRefs(project: Project): { id: string; set: (id: string) => void }[] {
  const refs: { id: string; set: (id: string) => void }[] = [];
  for (const f of project.files ?? [])
    refs.push({
      id: f.id,
      set: (id) => {
        f.id = id;
      },
    });
  const sample = (i: Instrument) => {
    if (i.type === 'sample')
      refs.push({
        id: i.file,
        set: (id) => {
          i.file = id;
        },
      });
  };
  for (const t of project.tracks) {
    for (const r of t.regions) {
      const clip = r.audio;
      if (clip)
        refs.push({
          id: clip.file,
          set: (id) => {
            clip.file = id;
          },
        });
    }
    sample(t.instrument);
    for (const a of t.articulations ?? []) sample(a.instrument);
    // (a frozen track's render, and its plugin's other outputs')
    const frozen = t.frozen;
    if (frozen)
      refs.push({
        id: frozen.file,
        set: (id) => {
          frozen.file = id;
        },
      });
    for (const o of frozen?.outputs ?? [])
      refs.push({
        id: o.file,
        set: (id) => {
          o.file = id;
        },
      });
  }
  // installed plugins' saved states (the instrument's, a MIDI effect's, an insert's)
  const state = (h: { state?: { file: string } } | undefined) => {
    const s = h?.state;
    if (s)
      refs.push({
        id: s.file,
        set: (id) => {
          s.file = id;
        },
      });
  };
  for (const t of project.tracks) {
    if (t.instrument.type === 'plugin') state(t.instrument);
    for (const p of t.midiFx) if (p.type === 'hosted') state(p.hosted);
  }
  for (const c of [project.master, ...project.buses.map((b) => b.channel), ...project.tracks.map((t) => t.channel)])
    for (const p of c.inserts ?? []) {
      if (p.type === 'hosted') state(p.hosted);
      const settings = p.settings;
      if (p.type === 'wow' && settings?.curve)
        refs.push({
          id: settings.curve,
          set: (id) => {
            settings.curve = id;
          },
        });
    }
  return refs.filter((r) => typeof r.id === 'string' && AUDIO_ID.test(r.id));
}

/** The audio files a song plays: those it lists, and those it names anywhere else (a region, a Sampler, a drift curve). */
export function songAudioIds(project: Project): string[] {
  return [...new Set(audioRefs(project).map((r) => r.id))].sort();
}

/** The song with its audio files' ids changed as `ids` says, in the places audioRefs knows (nowhere else). */
export function withAudioIds(project: Project, ids: ReadonlyMap<string, string>): Project {
  const copy = structuredClone(project);
  for (const r of audioRefs(copy)) {
    const to = ids.get(r.id);
    if (to) r.set(to);
  }
  return copy;
}

/** One of a song's audio files as the host keeps it (`<id>.<ext>`), or null. */
function keptFile(dir: string, id: string): string | null {
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir).find((f) => f.startsWith(`${id}.`) && KEPT.has(f.slice(id.length).toLowerCase()));
  return found ? join(dir, found) : null;
}

/** What a song's file would hold: its audio files that are here (and their sizes), those that aren't, the packs of your own it carries, and its size. */
export interface SongFilePlan {
  header: SongFileHeader;
  json: Uint8Array;
  present: { id: string; path: string; name: string; size: number }[];
  missing: string[];
  packs: PackPlan;
  bytes: number;
}

/**
 * What a song's file would hold, and how big it would be: refused (413) when that's more than a song
 * file carries, since it could never be imported.
 */
export function planSongFile(
  project: Project,
  o: {
    audioDir: string;
    app: string;
    details?: SongDetails;
    now?: Date;
    limits?: SongFileLimits;
    /** An installed pack of your own (not one of HO[LO]'s), or null: what it carries of the packs the song plays. */
    own?: (id: string) => OwnPack | null;
    /** The uids worked out for those whose maps have none (by id). */
    uids?: ReadonlyMap<string, string>;
    /** False: none of its recordings (its takes and frozen tracks' renders), neither held nor counted. */
    audio?: boolean;
  },
): SongFilePlan {
  const limits = o.limits ?? SONG_FILE_LIMITS;
  const present: SongFilePlan['present'] = [];
  const missing: string[] = [];
  for (const id of o.audio === false ? [] : songAudioIds(project)) {
    const path = keptFile(o.audioDir, id);
    if (path)
      present.push({
        id,
        path,
        name: `audio/${id}${path.slice(path.lastIndexOf('.')).toLowerCase()}`,
        size: statSync(path).size,
      });
    else missing.push(id);
  }
  const packs = planOwnPacks(project, o.own ?? (() => null), o.uids);
  const header: SongFileHeader = {
    format: SONG_FORMAT,
    version: SONG_FORMAT_VERSION,
    app: o.app,
    exported: (o.now ?? new Date()).toISOString(),
    ...(o.details && (o.details.artist || o.details.album) ? { details: o.details } : {}),
    ...(missing.length ? { missing } : {}),
    ...(packs.carried.length ? { packs: packs.carried } : {}),
    song: project,
  };
  const json = new TextEncoder().encode(`${JSON.stringify(header, null, 1)}\n`);
  // each entry's two headers (its name in each), and the directory's end
  const entry = (name: string, size: number) => size + 30 + 46 + 2 * new TextEncoder().encode(name).length;
  const bytes = [...present, ...packs.maps.map((m) => ({ name: m.name, size: m.json.length })), ...packs.files].reduce(
    (sum, f) => sum + entry(f.name, f.size),
    entry('song.json', json.length) + 22,
  );
  if (json.length > limits.songJson) throw new SongFileError('This song is too big to be written as a song file', 413);
  // what an import refuses, refused here instead (with why): a file HO[LO] writes is one HO[LO] reads
  const tooBig = (why: string) => new SongFileError(`This song can’t be written as a song file: ${why}`, 413);
  if (packs.carried.length > limits.packs)
    throw tooBig(
      `it plays ${packs.carried.length === 1 ? 'a pack' : `${packs.carried.length} packs`} of your own, and a song file carries ${limits.packs} at most`,
    );
  for (const m of packs.maps)
    if (m.json.length > limits.packMap) throw tooBig(`the map of your pack ${m.pack} is too big for one`);
  const maps = packs.maps.reduce((sum, m) => sum + m.json.length, 0);
  if (maps > limits.packMaps)
    throw tooBig(
      `the maps of your packs it plays come to ${songFileSize(maps)}, and a song file carries ${songFileSize(limits.packMaps)} of them at most`,
    );
  const names = [
    'song.json',
    ...present.map((f) => f.name),
    ...packs.maps.map((m) => m.name),
    ...packs.files.map((f) => f.name),
  ];
  if (names.length > limits.entries)
    throw tooBig(`it and what it plays come to ${names.length} files, and a song file holds ${limits.entries} at most`);
  // (the archive's list of its files: each one's entry, a ZIP64 note's room counted for each)
  const directory = names.reduce((sum, n) => sum + 46 + 12 + new TextEncoder().encode(n).length, 0);
  if (directory > limits.directory) throw tooBig('the list of what it holds is too long for one');
  if (bytes > limits.bytes)
    throw new SongFileError(
      `This song is ${songFileSize(bytes - limits.bytes)} more than a song file carries (${songFileSize(limits.bytes)})`,
      413,
    );
  return { header, json, present, missing, packs, bytes };
}

/** A song's file written to `out` as planned: song.json first, then each audio file streamed in, then its packs. */
export async function writeSongFile(out: string, plan: SongFilePlan, now = new Date()): Promise<void> {
  const zip = new ZipWriter(out);
  try {
    zip.add('song.json', plan.json, now);
    for (const f of plan.present) await zip.addFile(f.name, f.path, now);
    for (const m of plan.packs.maps) zip.add(m.name, m.json, now);
    for (const f of plan.packs.files) await zip.addFile(f.name, f.path, now);
  } finally {
    zip.close();
  }
}

/** What a song file holds, once it's been checked: the song, the archive's entry for each audio file, and the packs it carries. */
export interface SongFileContents {
  header: SongFileHeader;
  project: Project;
  audio: Map<string, ZipEntry>;
  packs: CarriedContents[];
}

/** A song file read and checked (nothing unpacked yet but song.json): refused with a SongFileError. */
export function readSongFile(zip: ZipFile, limits: SongFileLimits = SONG_FILE_LIMITS): SongFileContents {
  let entries: ZipEntry[];
  try {
    entries = zipEntries(zip, { maxEntries: limits.entries, maxDirectory: limits.directory });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new SongFileError(/Too many|too big/.test(why) ? `${NOT_A_SONG}: ${why}` : NOT_A_SONG);
  }
  for (const e of entries)
    if (pointsOutside(e.name)) throw new SongFileError(`${NOT_A_SONG}: ${e.name} points outside it`);
  // no two entries share bytes (a file of many names for one piece of it, to be unpacked many times)
  const spans = entries.map((e) => [e.headerAt, e.dataAt + e.compressed] as const).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++)
    if ((spans[i]?.[0] ?? 0) < (spans[i - 1]?.[1] ?? 0)) throw new SongFileError(`${NOT_A_SONG}: its entries overlap`);
  const songEntry = entries.find((e) => e.name === 'song.json');
  if (!songEntry) throw new SongFileError(NOT_A_SONG);
  const header = readJsonEntry(zip, songEntry, limits.songJson, 'song.json') as SongFileHeader;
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
    const m = /^audio\/((?:aud|pst)_[a-z0-9]+)(\.[a-z0-9]+)$/.exec(e.name);
    if (m?.[1] && m[2] && KEPT.has(m[2]) && !byId.has(m[1])) byId.set(m[1], e);
  }
  const audio = new Map<string, ZipEntry>();
  // (song.json is read on its own, at its own size, above: what's counted here is what's unpacked to disk)
  let unpacked = 0;
  for (const id of songAudioIds(project)) {
    const e = byId.get(id);
    if (!e) {
      if (missing.has(id)) continue;
      const name = project.files?.find((f) => f.id === id)?.name ?? id;
      throw new SongFileError(`This song file is missing one of its recordings (${name})`);
    }
    // stored, as HO[LO] writes them: what's unpacked is no more than what the file is
    if (e.method !== 0 || e.compressed !== e.length)
      throw new SongFileError(`${NOT_A_SONG}: its recordings are packed, as HO[LO]’s never are (${e.name})`);
    unpacked += e.length;
    audio.set(id, e);
  }
  const packs = readCarriedPacks(zip, entries, header.packs, project, limits);
  for (const p of packs) for (const e of p.files.values()) unpacked += e.length;
  if (unpacked > zip.size) throw new SongFileError(`${NOT_A_SONG}: it says it holds more than it does`);
  return { header, project, audio, packs };
}

/**
 * An upload saved to a file, refused past `max` bytes: what comes after is read and let go (the request
 * isn't cut off, so the refusal can be answered), as it is when the disk refuses it, even while the
 * upload waits for the disk to catch up. Settled only once the file is closed, so its folder may be
 * removed then; a disk that fills is said as such.
 */
export function saveCapped(stream: NodeJS.ReadableStream, path: string, max: number): Promise<number> {
  return new Promise((ok, fail) => {
    const out = createWriteStream(path);
    let got = 0;
    let failed: Error | null = null;
    let ended = false;
    const stop = (err: Error) => {
      if (failed) return;
      failed = err;
      out.destroy();
      // the rest is read and let go: one paused for the disk would otherwise wait for good
      stream.resume();
    };
    out.on('error', (err: NodeJS.ErrnoException) =>
      stop(err.code === 'ENOSPC' ? new SongFileError(NO_ROOM, 507) : err),
    );
    out.on('close', () => (failed ? fail(failed) : ok(got)));
    stream.on('error', stop);
    stream.on('data', (chunk: Buffer) => {
      if (failed) return;
      got += chunk.length;
      if (got > max) return stop(new SongFileError(songFileTooBig(max), 413));
      if (!out.write(chunk)) {
        stream.pause();
        out.once('drain', () => stream.resume());
      }
    });
    stream.on('end', () => {
      ended = true;
      if (!failed) out.end();
    });
    stream.on('close', () => {
      if (!ended) stop(new SongFileError('The song file didn’t all arrive'));
    });
  });
}

export interface SongFileDeps {
  store: Store;
  dataDir: string;
  /** Where a song's audio files are kept (app.ts's audioDir). */
  audioDir: (song: string) => string;
  /** This HO[LO]'s version, said in the files it writes. */
  version: string;
  /** The library: the packs of your own a song file carries go into it (none without it). */
  packs?: Packs;
  /** Whether a pack is one of HO[LO]'s (packs.lock.json): those never go in a song file, and their ids are never taken. */
  catalog?: (id: string) => boolean;
  limits?: SongFileLimits;
  /** The room left on the disk the data folder is on (bytes), for a test. */
  free?: (dir: string) => number;
}

/**
 * The routes: `GET /api/projects/:id/song` (the song's file, `<title>.holo`; 413 when it's more than a
 * song file carries), `GET /api/projects/:id/song/check` (whether it can be written, for the studio to
 * say why not rather than leave the page) and `POST /api/import/song` (a song file as the body,
 * `application/zip`: the new song, 201). Their files are made and read in a folder of their own in the
 * data folder, removed when they're done (and when the server starts, for one a stop cut short).
 */
export function songFileRoutes(app: FastifyInstance, deps: SongFileDeps): void {
  const limits = deps.limits ?? SONG_FILE_LIMITS;
  const free = deps.free ?? ((dir: string) => Number(statfsSync(dir).bavail) * Number(statfsSync(dir).bsize));
  const root = join(deps.dataDir, '.song-files');
  rmSync(root, { recursive: true, force: true });
  // a pack's copy a stop cut short on its way in (another disk's: moveInto), left beside the packs
  const packsDir = join(deps.dataDir, 'packs');
  if (existsSync(packsDir))
    for (const name of readdirSync(packsDir))
      if (MOVING.test(name)) rmSync(join(packsDir, name), { recursive: true, force: true, maxRetries: 3 });
  // and a pack's folder taken for one that was never put in (its map never written): it would hold its id
  clearClaims(packsDir);
  // the packs each song saved before the store kept them names, worked out in the background a little
  // at a time, the server answering between (what an import asks of the songs here: Store.namesPack);
  // then, the same way, their lengths and tracks (what Songs says of them)
  const index = () => {
    try {
      if (deps.store.indexPacks(INDEX_TURN) > 0 || deps.store.indexStats(INDEX_TURN) > 0) setTimeout(index, 5).unref();
    } catch {
      // (the store closed: the server is stopping)
    }
  };
  setTimeout(index, 5).unref();
  const catalog = deps.catalog ?? ((id: string) => Boolean(shippedMaps()?.lock.packs[id]));
  const library = deps.packs;
  const own = (id: string): OwnPack | null => (library && !catalog(id) ? library.loaded(id) : null);
  const work = () => {
    const dir = join(root, randomBytes(8).toString('hex'));
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  // (the files of packs hashed for their uids, kept for the next song file: a pack that can't keep its
  // uid has it worked out again)
  const hashedHere: HashedHere = new Map();
  // (packsOnly: the packs alone, as `?packs=only` carries them: see packCarryLimits)
  const plan = async (id: string, packsOnly = false) => {
    const project = deps.store.get(id);
    if (!project) return null;
    const row = deps.store.row(project.id);
    // which pack each of your own it plays is: one made before there were uids has one worked out (its
    // files hashed, outside the packs' turn), then kept in its map in the turn (no import adds to that map
    // meanwhile), never one another pack here has
    const uids = new Map<string, string>();
    const toKeep: [string, OwnPack][] = [];
    for (const pack of packIdsNamed(project)) {
      const found = own(pack);
      if (!found) continue;
      try {
        const got = await ownUid(dirname(found.dir), basename(found.dir), hashedHere);
        uids.set(pack, got.uid);
        if (!got.kept) toKeep.push([pack, found]);
      } catch {
        // (a map that can't be read: the plan says why)
      }
    }
    if (hashedHere.size > 200_000) hashedHere.clear();
    if (toKeep.length && library) {
      const endTurn = await packsTurn(deps.dataDir);
      try {
        // (another pack's: this one's own, kept nowhere where its map can't be written, is its)
        const taken = library.uids();
        for (const [pack, found] of toKeep) {
          const other = (u: string) => (taken.get(u) ?? pack) !== pack;
          const uid = keepOwnUid(dirname(found.dir), basename(found.dir), uids.get(pack) as string, other);
          uids.set(pack, uid);
          taken.set(uid, pack);
          library.keptUid(pack, uid);
        }
      } finally {
        endTurn();
      }
    }
    return {
      project,
      plan: planSongFile(project, {
        audioDir: deps.audioDir(project.id),
        app: `HO[LO] Desk ${deps.version}`,
        details: { artist: row?.artist ?? null, album: row?.album ?? null },
        limits: packsOnly ? packCarryLimits(limits) : limits,
        own,
        uids,
        audio: !packsOnly,
      }),
    };
  };

  app.get<{ Params: { id: string } }>('/api/projects/:id/song/check', async (req, reply) => {
    try {
      const got = await plan(req.params.id);
      if (!got) return reply.code(404).send({ error: 'No such project' });
      return { bytes: got.plan.bytes, missing: got.plan.missing.length, packs: got.plan.packs.carried.length };
    } catch (err) {
      if (err instanceof SongFileError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  app.get<{ Params: { id: string }; Querystring: { packs?: string } }>('/api/projects/:id/song', async (req, reply) => {
    // `?packs=only`: the song and the packs of your own it plays, without its recordings (what a runner
    // carries into a private project: its recordings go with each Send already), and so neither sized
    // nor counted with them: frozen tracks' renders take nothing from what the packs may be
    const packsOnly = req.query.packs === 'only';
    let got: Awaited<ReturnType<typeof plan>>;
    try {
      got = await plan(req.params.id, packsOnly);
    } catch (err) {
      if (err instanceof SongFileError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
    if (!got) return reply.code(404).send({ error: 'No such project' });
    const { project } = got;
    const dir = work();
    const file = join(dir, 'song.holo');
    try {
      if (free(deps.dataDir) < got.plan.bytes + SPARE_BYTES) throw new SongFileError(NO_ROOM, 507);
      await writeSongFile(file, got.plan);
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC')
        return reply.code(507).send({ error: 'There isn’t room on this computer to make the song’s file' });
      if (err instanceof SongFileError) return reply.code(err.status).send({ error: err.message });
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
    // (a body of another kind isn't streamed here: refused before anything is made)
    if (!isUpload(req.body)) return reply.code(415).send({ error: 'A song file is sent as application/zip' });
    const dir = work();
    const id = newId('prj');
    const audioDir = deps.audioDir(id);
    let saved = false;
    let uploading = true;
    let placed: PackPlacement | null = null;
    let endTurn: (() => void) | null = null;
    try {
      const file = join(dir, 'song.holo');
      const got = await saveCapped(req.body, file, limits.bytes);
      uploading = false;
      if (!got) throw new SongFileError(NOT_A_SONG);
      const zip = openZip(file);
      let contents: SongFileContents;
      try {
        contents = readSongFile(zip, limits);
      } finally {
        zip.close();
      }
      // room for its audio and its packs' samples, and some to spare, before any of it is unpacked
      const need = [...contents.audio.values(), ...contents.packs.flatMap((p) => [...p.files.values()])].reduce(
        (sum, e) => sum + e.length,
        0,
      );
      if (free(deps.dataDir) < need + SPARE_BYTES) throw new SongFileError(`${NO_ROOM} (${songFileSize(need)})`, 507);
      // its audio files, new ids: unpacked beside the upload, then moved in as the song is saved
      const ids = new Map(
        songAudioIds(contents.project).map((old) => [old, newId(old.startsWith('pst_') ? 'pst' : 'aud')]),
      );
      const staged = join(dir, 'audio');
      mkdirSync(staged, { recursive: true });
      for (const [old, entry] of contents.audio) {
        const ext = entry.name.slice(entry.name.lastIndexOf('.'));
        const out = join(staged, `${ids.get(old)}${ext}`);
        try {
          await extractEntry(file, entry, out);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new SongFileError(NO_ROOM, 507);
          throw new SongFileError(`This song file is damaged (${entry.name})`);
        }
      }
      // its packs of your own: unpacked and hashed beside it too, before the packs here are looked at
      if (contents.packs.length && !library)
        throw new SongFileError('This HO[LO] can’t take the packs this song carries');
      const carried = library ? await unpackCarriedPacks(file, contents.packs, dir) : [];
      let placing: PackPlacement | null = null;
      if (library && carried.length) {
        const hashed: HashedHere = new Map();
        const choose: PlaceOptions = {
          packsDir,
          packs: library,
          catalog,
          namedBySong: packIdsNamed(contents.project),
          // the songs here naming it: what the store keeps of each song's packs (none read whole)
          namedHere: (pack) => deps.store.namesPack(pack),
          hashed,
        };
        // a first look (the files here it compares hashed now), then the packs' turn, from deciding where
        // its packs go (the folder looked at again: it may have changed) to saving its song
        await lookAtCarriedPacks(carried, choose);
        endTurn = await packsTurn(deps.dataDir);
        // (a folder another run's stop left taken, cleared here as at start: a container started again
        // sees its last run's only now)
        clearClaims(packsDir);
        placing = await placeCarriedPacks(carried, choose);
        placed = placing;
      }
      const now = new Date().toISOString();
      const renamed = withPackIds(withAudioIds(contents.project, ids), placing?.renamed ?? new Map());
      const project = parseProject({
        ...renamed,
        id,
        origin: null,
        revision: 0,
        created: now,
        modified: now,
        // (where a track came from is the other computer's creation too)
        tracks: renamed.tracks.map(({ origin: _o, ...t }) => t),
      });
      // put in place only now, the packs first: the song that plays them is saved right after
      await placing?.commit();
      if (contents.audio.size) {
        mkdirSync(dirname(audioDir), { recursive: true });
        await moveInto(staged, audioDir);
      }
      const done = deps.store.save(project, null, 'import');
      if (!done) throw new SongFileError('The song couldn’t be saved');
      saved = true;
      endTurn?.();
      endTurn = null;
      // the artist and album it carried, as any are kept (nothing undoes the song now if they can't be)
      const details = contents.header.details;
      const detail = (v: unknown) =>
        typeof v === 'string' ? (cleanDetail(v)?.slice(0, DETAIL_MAX) ?? null) : undefined;
      try {
        const artist = detail(details?.artist);
        const album = detail(details?.album);
        if (artist || album) deps.store.setDetails(id, { ...(artist ? { artist } : {}), ...(album ? { album } : {}) });
      } catch {
        // the song stands without them
      }
      // (how many packs of your own it brought: said by the studio and the command line)
      return reply
        .code(201)
        .header('holo-own-packs', String(placing?.count ?? 0))
        .send(done);
    } catch (err) {
      if (!saved) {
        rmSync(audioDir, { recursive: true, force: true, maxRetries: 3 });
        await placed?.undo();
      }
      // (refused while it was still arriving: too big, no room, cut short. The rest of it isn't wanted on
      // this connection, and the one sending learns now rather than once it's all sent)
      if (uploading) reply.header('connection', 'close');
      if (err instanceof SongFileError) return reply.code(err.status).send({ error: err.message });
      throw err;
    } finally {
      endTurn?.();
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
