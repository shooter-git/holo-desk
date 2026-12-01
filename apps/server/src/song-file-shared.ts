/**
 * What a song file's parts share (song-file.ts reads and writes the file, song-packs.ts the packs of
 * your own it carries): why a file is refused, which names point outside it, a JSON entry read with
 * care, and a folder or file moved into place.
 */
import { randomBytes } from 'node:crypto';
import { cpSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import type { ZipEntry, ZipFile } from './zip-read.ts';

/** Why a file isn't taken (or a song isn't written as one): said to whoever asked. */
export class SongFileError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const NOT_A_SONG = 'This isn’t a HO[LO] song file (.holo)';
export const NO_ROOM = 'There isn’t room on this computer for this song';

/** A name that points outside the archive's own folder: `..`, a `/` or a drive at the start, or any `\` (never in a name HO[LO] writes). */
export function pointsOutside(name: string): boolean {
  return name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').includes('..');
}

/**
 * A JSON entry of the file (song.json, a pack's map), read at its own size only (a deflated one hardly
 * bigger than what it unpacks to) and checked against its CRC; refused with `what` named.
 */
export function readJsonEntry(zip: ZipFile, entry: ZipEntry, cap: number, what: string): unknown {
  if (entry.length > cap || entry.compressed > cap + 64 * 1024)
    throw new SongFileError(`${NOT_A_SONG}: its ${what} is too big`);
  try {
    const raw = zip.read(entry.dataAt, entry.compressed);
    const text =
      entry.method === 0
        ? raw
        : entry.method === 8
          ? inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.length) })
          : null;
    if (!text || text.length !== entry.length || crc32(text) >>> 0 !== entry.crc >>> 0) throw new Error('damaged');
    return JSON.parse(text.toString('utf8')) as unknown;
  } catch {
    throw new SongFileError(`${NOT_A_SONG}: its ${what} can’t be read`);
  }
}

/** The name moveInto gives a copy it makes beside where it goes (one a stop cut short is removed at start: song-file.ts). */
export const MOVING = /^\.moving-[0-9a-f]{12}$/;

/**
 * A file or folder moved to where it goes: renamed, or (another disk: a data folder's packs kept
 * elsewhere) copied beside it under a name of its own first, then renamed, so it's never half there.
 * A rename refused for a moment (Windows, while an antivirus or the indexer has the folder open) is
 * tried again for a second or two.
 */
export async function moveInto(
  from: string,
  to: string,
  rename: (a: string, b: string) => void = renameSync,
): Promise<void> {
  for (let wait = 50; ; wait *= 2) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY') && wait <= 800) {
        await new Promise((ok) => setTimeout(ok, wait));
        continue;
      }
      if (code !== 'EXDEV') throw err;
      break;
    }
  }
  const beside = join(dirname(to), `.moving-${randomBytes(6).toString('hex')}`);
  try {
    cpSync(from, beside, { recursive: true });
    rename(beside, to);
  } catch (copying) {
    rmSync(beside, { recursive: true, force: true, maxRetries: 3 });
    throw copying;
  }
  rmSync(from, { recursive: true, force: true, maxRetries: 3 });
}

const turns = new Map<string, Promise<void>>();

/**
 * One at a time, per data folder: what changes its packs (a song file's import, from deciding where its
 * packs go to saving the song; a pack imported or removed in the Library) waits for what came before.
 * Called with the data folder; what it gives back ends the turn.
 */
export async function packsTurn(dataDir: string): Promise<() => void> {
  const key = resolve(dataDir);
  const before = turns.get(key) ?? Promise.resolve();
  let end = () => {};
  const mine = new Promise<void>((ok) => {
    end = ok;
  });
  const queued = before.then(() => mine);
  turns.set(key, queued);
  await before;
  return () => {
    end();
    if (turns.get(key) === queued) turns.delete(key);
  };
}
