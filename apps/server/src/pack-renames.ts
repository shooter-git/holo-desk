/**
 * A pinned pack whose files the packs repository renamed, their bytes the same, brought up to date where
 * it's installed with no download: each file the new map names that isn't here is the installed file
 * with its sha256, under the name the installed map gives it, moved to its new name. (Six packs named
 * files after their downloads, "sonic:tabla_dhec.wav": on Windows that is a hidden stream of an empty
 * file "sonic", which plays but is lost on any copy of the folder. They are "sonic-tabla_dhec.wav" now.)
 *
 * Nothing is lost on the way, wherever it stops:
 * 1. every new name is matched to an installed file by its sha256 before anything is written; where one
 *    isn't found, nothing is done, and the pack plays its installed map as before (a reinstall brings
 *    the new one);
 * 2. the moves are written down, in the pack's folder (.holo-renames.json);
 * 3. each new file is made beside its old one (a second name for it, or a copy where there can't be one:
 *    a Windows stream), checked against its sha256, and only then given its name;
 * 4. the new map takes the old one's place;
 * 5. then (`tidyRenamed`, once the studio reads the new map) the old names go, each only while its bytes
 *    are under its new name, which the map plays. On Windows a stream goes with the empty file holding it.
 * Stopped before 4, the installed map still plays its old names, all there, and the next start does it
 * again (the new files there already are checked, not made again). Stopped after 4, the next start does
 * 5, making a new file again from its old one first if it isn't right.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { link, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type PackManifest, packPaths } from '@holo/music';
import type { Pack } from './packs.ts';

/** Where a pack folder keeps the moves it's making (or made, until its old names have gone). */
export const RENAMES_FILE = '.holo-renames.json';

/** A move: the file's old name, its new one (both under the pack's root), and its sha256. */
export type Move = [from: string, to: string, sha256: string];

export interface RenameOptions {
  /** The computer whose file names these are (tests: Windows's streams, on any computer). */
  platform?: NodeJS.Platform;
  /** Called once each new file is in place (tests: where a move can be stopped). */
  placed?: (file: string) => void;
}

/** A pack's map, as much of it as its files' names need. */
type PackMap = Pick<Pack, 'id' | 'root' | 'source' | 'instruments' | 'impulses'>;

const files = (m: PackMap) => packPaths(m as unknown as PackManifest);
const rootOf = (packDir: string, m: PackMap) => join(packDir, m.root || 'samples');
/** The same name where case and Unicode's forms don't count (Windows, macOS): one file there. */
const folded = (name: string) => name.normalize('NFC').toLowerCase();

/** What each kind of source a file is made from keeps for each file, by its name. */
const PER_FILE: Record<string, string> = { mix: 'files', cut: 'cuts', archive: 'entries' };

/**
 * Whether two sources are the same but for their files' names: everything but the files the same, a
 * file named in both made the same way, and the others each made as one under the other's names. (A
 * git source names no files of its own: its files are its repository's, renamed only by a new commit.)
 */
export function sameButNames(a: PackMap['source'], b: PackMap['source']): boolean {
  const key = PER_FILE[a.kind];
  if (!key || a.kind !== b.kind) return false;
  const { [key]: was, ...restA } = a as unknown as Record<string, unknown>;
  const { [key]: now, ...restB } = b as unknown as Record<string, unknown>;
  if (JSON.stringify(restA) !== JSON.stringify(restB)) return false;
  if (!was || !now || typeof was !== 'object' || typeof now !== 'object') return false;
  const from = was as Record<string, unknown>;
  const to = now as Record<string, unknown>;
  const gone: string[] = [];
  const fresh: string[] = [];
  for (const [name, how] of Object.entries(from)) {
    if (!(name in to)) gone.push(JSON.stringify(how));
    else if (JSON.stringify(how) !== JSON.stringify(to[name])) return false;
  }
  for (const [name, how] of Object.entries(to)) if (!(name in from)) fresh.push(JSON.stringify(how));
  return gone.sort().join('\n') === fresh.sort().join('\n');
}

async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Whether a file is there with these bytes (on Windows, a name with a ":" is read as its stream). */
async function holds(path: string, sha256: string): Promise<boolean> {
  try {
    return statSync(path).isFile() && (await hashFile(path)) === sha256;
  } catch {
    return false;
  }
}

/** A file written whole and on the disk before anything names it. */
async function writeDurably(path: string, bytes: Uint8Array | string): Promise<void> {
  const fh = await open(path, 'w');
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * A file under its new name: the old one's second name where it can be (nothing copied), else its bytes
 * read (a Windows stream's too) and written; checked against its sha256 before it takes the name.
 */
async function place(root: string, from: string, to: string, sha256: string, platform: NodeJS.Platform): Promise<void> {
  const dest = join(root, to);
  if (await holds(dest, sha256)) return;
  const src = join(root, from);
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.moving`;
  const ways = [() => link(src, part), async () => writeDurably(part, await readFile(src))];
  // a Windows stream has no name of its own to give a second one: its bytes are copied
  if (platform === 'win32' && from.slice(from.lastIndexOf('/') + 1).includes(':')) ways.shift();
  for (const way of ways) {
    await rm(part, { force: true });
    try {
      await way();
    } catch {
      continue;
    }
    if (await holds(part, sha256)) {
      await rename(part, dest);
      return;
    }
  }
  await rm(part, { force: true });
  throw new Error(`${to} couldn't be made from ${from} as HO[LO] pins it`);
}

/** A file put in place whole: its new text written beside it, then moved over it. */
export async function replaceFile(path: string, text: string): Promise<void> {
  const part = `${path}.moving`;
  await writeDurably(part, text);
  await rename(part, path);
}

/**
 * The moves that bring an installed pack's files to the names the new map gives them, or null when
 * that can't be done safely (nothing is changed then):
 * - its source is the same but for its files' names, at the same root;
 * - every new name not there yet is an installed old one's sha256 (a file there under its new name
 *   already, from a start that stopped, is checked);
 * - no old name is a name of the new map's where case and Unicode's forms don't count (one file there);
 * - on Windows, no old name has a ":" but in its file's own name (a stream of the file before it).
 */
export async function planRenames(
  packDir: string,
  have: PackMap,
  m: PackMap,
  sums: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): Promise<Move[] | null> {
  if ((have.root || 'samples') !== (m.root || 'samples') || !sameButNames(have.source, m.source)) return null;
  const was = new Set(files(have));
  const now = files(m);
  const kept = new Set(now);
  const gone = [...was].filter((f) => !kept.has(f));
  const fresh = now.filter((f) => !was.has(f));
  if (!gone.length || !fresh.length) return null;
  const nowFolded = new Set(now.map(folded));
  if (gone.some((f) => nowFolded.has(folded(f)))) return null;
  if (platform === 'win32' && gone.some((f) => f.slice(0, Math.max(0, f.lastIndexOf('/'))).includes(':'))) return null;
  const root = rootOf(packDir, m);
  // the files both maps name are all here (else it's a reinstall it needs)
  if (!now.every((f) => !was.has(f) || existsSync(join(root, f)))) return null;
  const hashes = new Map<string, string>();
  const hashOf = async (f: string) => {
    let h = hashes.get(f);
    if (h === undefined) {
      try {
        h = statSync(join(root, f)).isFile() ? await hashFile(join(root, f)) : '';
      } catch {
        h = '';
      }
      hashes.set(f, h);
    }
    return h;
  };
  const moves: Move[] = [];
  for (const to of fresh) {
    const sha256 = sums[to];
    if (!sha256) return null;
    let from: string | undefined;
    for (const f of gone)
      if ((await hashOf(f)) === sha256) {
        from = f;
        break;
      }
    if (from !== undefined) {
      // something else under the new name is never replaced
      if (existsSync(join(root, to)) && !(await holds(join(root, to), sha256))) return null;
      moves.push([from, to, sha256]);
    } else if (!(await holds(join(root, to), sha256))) return null;
  }
  return moves;
}

/**
 * Bring an installed pack's files to the names its new map gives them (steps 1-4 above), and write the
 * map. False when it can't be done safely (the pack is then as it was, its installed map playing).
 */
export async function moveRenamed(
  packDir: string,
  have: PackMap,
  m: PackMap,
  sums: Record<string, string>,
  opts: RenameOptions = {},
): Promise<boolean> {
  const platform = opts.platform ?? process.platform;
  const moves = await planRenames(packDir, have, m, sums, platform);
  if (!moves) return false;
  const root = rootOf(packDir, m);
  await replaceFile(join(packDir, RENAMES_FILE), `${JSON.stringify({ moves })}\n`);
  for (const [from, to, sha256] of moves) {
    await place(root, from, to, sha256, platform);
    opts.placed?.(to);
  }
  // every file the new map plays is here: it plays them
  if (!files(m).every((f) => existsSync(join(root, f)))) return false;
  await replaceFile(join(packDir, 'holo-pack.json'), `${JSON.stringify(m)}\n`);
  return true;
}

/** The moves a pack folder has written down (none when it has none, or they can't be read). */
function movesIn(packDir: string): Move[] {
  try {
    const { moves } = JSON.parse(readFileSync(join(packDir, RENAMES_FILE), 'utf8')) as { moves: Move[] };
    return Array.isArray(moves) ? moves : [];
  } catch {
    return [];
  }
}

/**
 * The old names a pack's moves left (step 5), once the map it has now plays the new ones: each goes
 * only while its bytes are under its new name (made again from it first if they aren't). On Windows an
 * old name with a ":" is a stream: the empty file holding it goes, its streams with it, once each of
 * them is under its new name and the map plays nothing in it. Moves its map doesn't play yet (it still
 * names an old name) are left for the next start. Returns how many old names went.
 */
export async function tidyPack(packDir: string, have: PackMap | null, opts: RenameOptions = {}): Promise<number> {
  const file = join(packDir, RENAMES_FILE);
  if (!existsSync(file)) return 0;
  const moves = movesIn(packDir);
  if (!have) return 0;
  const platform = opts.platform ?? process.platform;
  const named = new Set(files(have));
  // still playing an old name: the map isn't the new one yet
  if (moves.some(([from]) => named.has(from))) return 0;
  const root = rootOf(packDir, have);
  const namedFolded = new Set([...named].map(folded));
  let gone = 0;
  const hosts = new Map<string, boolean>();
  for (const [from, to, sha256] of moves) {
    const src = join(root, from);
    // its bytes are under its new name, which the map plays (made again from its old one if they aren't:
    // a disk that lost them, say)
    let safe = named.has(to) && !namedFolded.has(folded(from));
    if (safe && !(await holds(join(root, to), sha256))) {
      if (await holds(src, sha256)) await place(root, from, to, sha256, platform);
      else safe = false;
    }
    const base = from.slice(from.lastIndexOf('/') + 1);
    if (platform === 'win32' && base.includes(':')) {
      // a stream: the file before the ":" holds it, and goes once each of its streams is under its new name
      const host = `${from.slice(0, from.lastIndexOf('/') + 1)}${base.slice(0, base.indexOf(':'))}`;
      hosts.set(host, (hosts.get(host) ?? true) && safe);
      continue;
    }
    if (!safe || !(await holds(src, sha256))) continue;
    await rm(src, { force: true });
    gone++;
  }
  for (const [host, moved] of hosts) {
    const path = join(root, host);
    // only an empty file (its streams aside) that the map plays nothing of
    if (!moved || named.has(host) || [...named].some((f) => f.startsWith(`${host}:`))) continue;
    try {
      if (!statSync(path).isFile() || statSync(path).size !== 0) continue;
    } catch {
      continue;
    }
    await rm(path, { force: true });
    gone += moves.filter(([from]) => from.startsWith(`${host}:`)).length;
  }
  await rm(file, { force: true });
  return gone;
}
