/**
 * A pinned pack whose files the packs repository renamed, their bytes the same, brought up to date where
 * it's installed with no download: each file the new map names that isn't here is the installed file
 * with its sha256, under the name the installed map gives it, moved to its new name. (Six packs named
 * files after their downloads, "sonic:tabla_dhec.wav": on Windows that is a hidden stream of an empty
 * file "sonic", which plays but is lost on any copy of the folder. They are "sonic-tabla_dhec.wav" now.)
 *
 * One pack at a time, and one HO[LO] at a time on a pack (its folder's .holo-renames.lock: a second
 * server, a `pnpm packs refresh` while one starts, two containers on one volume), and nothing is lost on
 * the way, wherever it stops:
 * 1. every new name is matched to an installed file by its sha256 before anything is written; where one
 *    isn't, nothing is done, the pack plays its installed map as before (a reinstall brings the new one),
 *    and that's said once and kept (.holo-renames-refused.json) until its map or the lock changes;
 * 2. the moves are written down, in the pack's folder (.holo-renames.json), and kept: an old name asked
 *    for later (a studio tab open across the update) is answered with its new file (`MovedFiles`);
 * 3. each new file is made beside its old one under a name of this run's own (a second name of the old
 *    file, or a copy where there can't be one: a Windows stream), checked against its sha256, and only
 *    then given its name;
 * 4. the new map takes the old one's place, and the studio reads it;
 * 5. the old names go, each only while its bytes are under its new name, which the map plays. On Windows
 *    a stream goes with the empty file holding it, once every stream in it is under its new name.
 * Stopped before 4, the installed map still plays its old names, all there, and the next start does it
 * again (the new files there already are checked, not made again). Stopped after 4, the next start does
 * 5, making a new file again from its old one first if it isn't right.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { link, mkdir, open, readFile, rename, rm, statfs, utimes } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join, normalize, sep } from 'node:path';
import { type PackManifest, packPaths, sha256 as sha256Of } from '@holo/music';
import type { Pack } from './packs.ts';

/** Where a pack folder keeps the moves made in it (kept: an old name asked for is answered from it). */
export const RENAMES_FILE = '.holo-renames.json';
/** Held while a HO[LO] moves a pack's files (its process, computer and start). */
export const RENAMES_LOCK = '.holo-renames.lock';
/** Why a pack's files weren't moved, for the installed map and the lock it was found with. */
export const RENAMES_REFUSED = '.holo-renames-refused.json';
/** A lock not touched for this long was left by a HO[LO] that stopped (each file moved touches it). */
const STALE_MS = 10 * 60_000;
/** Room left on a disk after a copy, at least. */
const ROOM = 64 * 1024 * 1024;

/** A move: the file's old name, its new one (both under the pack's root), and its sha256. */
export type Move = [from: string, to: string, sha256: string];

export interface RenameOptions {
  /** The computer whose file names these are (tests: Windows's streams, on any computer). */
  platform?: NodeJS.Platform;
  /** Called once each new file is in place (tests: where a move can be stopped). */
  placed?: (file: string) => void;
  /** What happened to a pack, in a line: why its files weren't moved, say. */
  log?: (line: string) => void;
  /** A pack's map was switched: the studio reads it (before its old names go). */
  switched?: (id: string) => void | Promise<void>;
  /** The bytes free on a folder's disk (tests: a full disk). */
  free?: (dir: string) => Promise<number>;
  /** Say a refusal found at an earlier start again (the command line), still reading none of its files. */
  again?: boolean;
}

/** A pack's map, as much of it as its files' names need. */
type PackMap = Pick<Pack, 'id' | 'root' | 'source' | 'instruments' | 'impulses'>;

const files = (m: PackMap) => packPaths(m as unknown as PackManifest);
const rootOf = (packDir: string, m: PackMap) => join(packDir, m.root || 'samples');
/** The same name where case and Unicode's forms don't count (Windows, macOS): one file there. */
const folded = (name: string) => name.normalize('NFC').toLowerCase();
const baseOf = (name: string) => name.slice(name.lastIndexOf('/') + 1);
/** On Windows, a name with a ":" in its file's own name is a stream of the file before the ":". */
const streamOf = (name: string, platform: NodeJS.Platform) =>
  platform === 'win32' && baseOf(name).includes(':')
    ? `${name.slice(0, name.lastIndexOf('/') + 1)}${baseOf(name).slice(0, baseOf(name).indexOf(':'))}`
    : null;
/** A name for a file of this run's own beside `path`: never another run's, never one already there. */
const ownName = (path: string) => `${path}.${process.pid}-${randomBytes(6).toString('hex')}.moving`;
const mb = (bytes: number) => `${Math.ceil(bytes / 1048576)} MB`;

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

/** A new file (never one already there), written whole and on the disk before anything names it. */
async function writeNew(path: string, bytes: Uint8Array | string): Promise<void> {
  const fh = await open(path, 'wx');
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** A file put in place whole: its new text written beside it under a name of this run's, then moved over it. */
export async function replaceFile(path: string, text: string): Promise<void> {
  const part = ownName(path);
  try {
    await writeNew(part, text);
    await rename(part, path);
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
}

/** Throws unless a folder's disk has room for `bytes` more, and some to spare. */
async function roomFor(dir: string, bytes: number, opts: RenameOptions): Promise<void> {
  if (bytes <= 0) return;
  const free = opts.free
    ? await opts.free(dir)
    : await statfs(dir).then(
        (s) => s.bavail * s.bsize,
        () => Number.POSITIVE_INFINITY,
      );
  if (free < bytes + ROOM)
    throw new Error(`its disk hasn't room for the copies: ${mb(bytes)} needed, ${mb(free)} free`);
}

/**
 * A file under its new name: a second name of its old one where it can be (nothing copied), else its
 * bytes read (a Windows stream's too) and written; under a name of this run's own until its sha256 is
 * checked, and only then given its name. What this run left beside it goes if it can't be.
 */
async function place(
  root: string,
  from: string,
  to: string,
  sha256: string,
  platform: NodeJS.Platform,
  opts: RenameOptions,
): Promise<void> {
  const dest = join(root, to);
  if (await holds(dest, sha256)) return;
  const src = join(root, from);
  await mkdir(dirname(dest), { recursive: true });
  // a Windows stream has no name of its own to give a second one: its bytes are copied
  if (!streamOf(from, platform)) {
    const part = ownName(dest);
    try {
      await link(src, part);
      if (await holds(part, sha256)) {
        await rename(part, dest);
        return;
      }
    } catch {
      // no second name here (a disk that has none): a copy
    }
    await rm(part, { force: true });
  }
  const bytes = await readFile(src);
  await roomFor(dirname(dest), bytes.length, opts);
  const part = ownName(dest);
  try {
    await writeNew(part, bytes);
    if (!(await holds(part, sha256))) throw new Error(`${to}, copied, isn't the file HO[LO] pins`);
    await rename(part, dest);
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
}

/**
 * The moves that bring an installed pack's files to the names the new map gives them, or why that
 * can't be done safely (nothing is changed then):
 * - its source is the same but for its files' names, at the same root;
 * - every new name not there yet is an installed old one's sha256 (a file there under its new name
 *   already, from a start that stopped, is checked), and nothing else is under a new name;
 * - no old name is a name of the new map's where case and Unicode's forms don't count (one file there);
 * - on Windows, no old name has a ":" but in its file's own name (a stream of the file before it);
 * - the files both maps name are all here.
 */
export async function planRenames(
  packDir: string,
  have: PackMap,
  m: PackMap,
  sums: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): Promise<{ moves: Move[] } | { why: string }> {
  if ((have.root || 'samples') !== (m.root || 'samples')) return { why: 'its files are in another folder now' };
  if (!sameButNames(have.source, m.source)) return { why: 'its files changed, not only their names' };
  const was = new Set(files(have));
  const now = files(m);
  const kept = new Set(now);
  const gone = [...was].filter((f) => !kept.has(f));
  const fresh = now.filter((f) => !was.has(f));
  if (!gone.length || !fresh.length) return { why: 'no file of it was renamed' };
  const nowFolded = new Set(now.map(folded));
  const twin = gone.find((f) => nowFolded.has(folded(f)));
  if (twin !== undefined) return { why: `${twin} is renamed only by case, one name where case doesn't count` };
  if (platform === 'win32' && gone.some((f) => f.slice(0, Math.max(0, f.lastIndexOf('/'))).includes(':')))
    return { why: 'a folder of it has a ":" in its name' };
  const root = rootOf(packDir, m);
  const lost = now.filter((f) => was.has(f) && !existsSync(join(root, f)));
  if (lost.length) return { why: `${lost.length} of its files aren't here, e.g. ${lost[0]}` };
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
    if (!sha256) return { why: `${to} has no checksum` };
    let from: string | undefined;
    for (const f of gone)
      if ((await hashOf(f)) === sha256) {
        from = f;
        break;
      }
    if (from !== undefined) {
      // something else under the new name is never replaced
      if (existsSync(join(root, to)) && !(await holds(join(root, to), sha256)))
        return { why: `${to} is there already, and isn't the file HO[LO] pins` };
      moves.push([from, to, sha256]);
    } else if (!(await holds(join(root, to), sha256)))
      return { why: `no file here is ${to}'s bytes (one was changed, or is missing)` };
  }
  return { moves };
}

// ---- the moves a pack folder has made ----

/** The moves a pack folder has written down (none when it has none, or they can't be read). */
export function movesIn(packDir: string): Move[] {
  try {
    const { moves } = JSON.parse(readFileSync(join(packDir, RENAMES_FILE), 'utf8')) as { moves: Move[] };
    return Array.isArray(moves) ? moves.filter((x) => Array.isArray(x) && x.length === 3) : [];
  } catch {
    return [];
  }
}

/** The moves written down: those made before kept (their old names still answered), these after. */
export async function writeMoves(packDir: string, moves: Move[]): Promise<void> {
  const fresh = new Set(moves.map(([from]) => from));
  const all = [...movesIn(packDir).filter(([from]) => !fresh.has(from)), ...moves];
  await replaceFile(join(packDir, RENAMES_FILE), `${JSON.stringify({ moves: all })}\n`);
}

// ---- one HO[LO] at a time on a pack ----

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

interface Lock {
  release: () => Promise<void>;
  /** Said again: this HO[LO] is still at it. */
  touch: () => Promise<void>;
}

/**
 * The pack's lock, taken: what lets it go, or why it can't be had (another HO[LO] holds it, or the
 * folder can't be written). One left by a HO[LO] that stopped (not touched for a while, or its process
 * gone on this computer) is taken over.
 */
async function lockPack(packDir: string): Promise<Lock | string> {
  const file = join(packDir, RENAMES_LOCK);
  const mine = JSON.stringify({
    pid: process.pid,
    host: hostname(),
    started: Date.now(),
    run: randomBytes(6).toString('hex'),
  });
  for (let tries = 0; tries < 3; tries++) {
    try {
      await writeNew(file, mine);
      return {
        release: async () => {
          try {
            if (readFileSync(file, 'utf8') === mine) await rm(file, { force: true });
          } catch {
            // gone already
          }
        },
        touch: async () => {
          const now = new Date();
          await utimes(file, now, now).catch(() => undefined);
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST')
        return `its folder can't be written (${(err as Error).message})`;
    }
    // held: by a HO[LO] still at it, or by one that stopped
    let text = '';
    let touched = 0;
    try {
      text = readFileSync(file, 'utf8');
      touched = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    let held: { pid?: number; host?: string } = {};
    try {
      held = JSON.parse(text) as typeof held;
    } catch {
      // being written, or left half written
    }
    const stopped =
      Date.now() - touched > STALE_MS ||
      (held.host === hostname() && typeof held.pid === 'number' && held.pid !== process.pid && !alive(held.pid));
    if (!stopped) return `another HO[LO] (process ${held.pid ?? '?'}) is moving its files`;
    // taken over: moved aside under a name of this run's, and gone only if it's the one read
    const aside = ownName(file);
    try {
      await rename(file, aside);
    } catch {
      continue;
    }
    if (readFileSync(aside, 'utf8') !== text) {
      await rename(aside, file).catch(() => undefined);
      return 'another HO[LO] is moving its files';
    }
    await rm(aside, { force: true });
  }
  return 'another HO[LO] is moving its files';
}

// ---- a refusal, said once ----

const textSha = (path: string) => {
  try {
    return sha256Of(readFileSync(path));
  } catch {
    return '';
  }
};

/** Why the pack's files were found not to move, for this installed map and this pinned one (else null). */
export function refusedBefore(packDir: string, pinned: string): string | null {
  try {
    const r = JSON.parse(readFileSync(join(packDir, RENAMES_REFUSED), 'utf8')) as {
      installed?: string;
      pinned?: string;
      why?: string;
    };
    return r.pinned === pinned && r.installed === textSha(join(packDir, 'holo-pack.json')) ? (r.why ?? '') : null;
  } catch {
    return null;
  }
}

async function markRefused(packDir: string, pinned: string, why: string): Promise<void> {
  const installed = textSha(join(packDir, 'holo-pack.json'));
  await replaceFile(join(packDir, RENAMES_REFUSED), `${JSON.stringify({ installed, pinned, why })}\n`).catch(
    () => undefined,
  );
}

// ---- a pack, start to end ----

export type Upgrade =
  | { moved: number }
  /** Not safe to do (see planRenames): the pack plays the map it was installed with. */
  | { refused: string; before?: true }
  /** Another HO[LO] is at it, or the folder can't be written: the next start tries again. */
  | { busy: string };

/**
 * Bring an installed pack's files to the names its new map gives them, its map switched, and the old
 * names gone (steps 1-5 above), its lock held. `pinned`: the lock's hash of the new map (a refusal is
 * kept until the installed map or this changes, and isn't looked into again till then). Throws when it
 * stops part way (the next start goes on).
 */
export async function upgradePack(
  packDir: string,
  have: PackMap,
  m: PackMap,
  sums: Record<string, string>,
  pinned: string,
  opts: RenameOptions = {},
): Promise<Upgrade> {
  const platform = opts.platform ?? process.platform;
  const before = refusedBefore(packDir, pinned);
  if (before !== null) return { refused: before, before: true };
  const lock = await lockPack(packDir);
  if (typeof lock === 'string') return { busy: lock };
  try {
    const root = rootOf(packDir, m);
    // a Windows stream's bytes are copied (it has no name to give a second one): room for them first
    if (platform === 'win32') {
      const kept = new Set(files(m));
      let bytes = 0;
      for (const f of files(have))
        if (!kept.has(f) && streamOf(f, platform))
          bytes += statSync(join(root, f), { throwIfNoEntry: false })?.size ?? 0;
      await roomFor(root, bytes, opts);
    }
    const plan = await planRenames(packDir, have, m, sums, platform);
    if ('why' in plan) {
      await markRefused(packDir, pinned, plan.why);
      return { refused: plan.why };
    }
    await writeMoves(packDir, plan.moves);
    for (const [from, to, sha256] of plan.moves) {
      await place(root, from, to, sha256, platform, opts);
      await lock.touch();
      opts.placed?.(to);
    }
    // every file the new map plays is here: it plays them
    const lost = files(m).filter((f) => !existsSync(join(root, f)));
    if (lost.length) throw new Error(`${lost[0]} went missing while its files moved`);
    await replaceFile(join(packDir, 'holo-pack.json'), `${JSON.stringify(m)}\n`);
    await rm(join(packDir, RENAMES_REFUSED), { force: true });
    await opts.switched?.(m.id);
    await tidyHeld(packDir, m, platform, opts);
    return { moved: plan.moves.length };
  } finally {
    await lock.release();
  }
}

/**
 * The old names a pack's moves left (step 5), its lock held: each goes only while the map it has now
 * plays its new name and not it (nor another name of it where case doesn't count), and the old file and
 * the new are both its bytes (the new made again from the old first if it isn't). On Windows an old name
 * with a ":" is a stream: the empty file holding it goes, its streams with it, once each of them is
 * under its new name and the map plays nothing in it. Returns how many old names went.
 */
async function tidyHeld(
  packDir: string,
  have: PackMap,
  platform: NodeJS.Platform,
  opts: RenameOptions,
): Promise<number> {
  const moves = movesIn(packDir);
  if (!moves.length) return 0;
  const named = new Set(files(have));
  const root = rootOf(packDir, have);
  const namedFolded = new Map<string, string[]>();
  for (const n of named) namedFolded.set(folded(n), [...(namedFolded.get(folded(n)) ?? []), n]);
  let gone = 0;
  const holders = new Map<string, boolean>();
  for (const [from, to, sha256] of moves) {
    const src = join(root, from);
    // gone already (each start sees the moves made before: nothing is read for them)
    if (!existsSync(src)) continue;
    // the map plays its new name and not it, and no other name it is where case doesn't count
    let safe =
      !named.has(from) &&
      named.has(to) &&
      folded(from) !== folded(to) &&
      !(namedFolded.get(folded(from)) ?? []).some((n) => n !== from && n !== to);
    if (safe && !(await holds(join(root, to), sha256))) {
      // its new file isn't right (a disk that lost it, say): made again from its old one
      if (await holds(src, sha256)) await place(root, from, to, sha256, platform, opts);
      else safe = false;
    }
    const holder = streamOf(from, platform);
    if (holder !== null) {
      holders.set(holder, (holders.get(holder) ?? true) && safe && (await holds(src, sha256)));
      continue;
    }
    if (!safe || !(await holds(src, sha256))) continue;
    await rm(src, { force: true });
    gone++;
  }
  for (const [holder, moved] of holders) {
    const path = join(root, holder);
    // only an empty file (its streams aside) whose every stream moved, and that the map plays nothing of
    if (!moved || named.has(holder) || [...named].some((f) => f.startsWith(`${holder}:`))) continue;
    try {
      if (!statSync(path).isFile() || statSync(path).size !== 0) continue;
    } catch {
      continue;
    }
    await rm(path, { force: true });
    gone += moves.filter(([from]) => from.startsWith(`${holder}:`)).length;
  }
  return gone;
}

/** The old names a pack's moves left (step 5), once its lock can be had. Returns how many went. */
export async function tidyPack(packDir: string, have: PackMap | null, opts: RenameOptions = {}): Promise<number> {
  if (!have || !existsSync(join(packDir, RENAMES_FILE))) return 0;
  const lock = await lockPack(packDir);
  if (typeof lock === 'string') return 0;
  try {
    return await tidyHeld(packDir, have, opts.platform ?? process.platform, opts);
  } finally {
    await lock.release();
  }
}

// ---- what a pack folder answers for a file asked for by name ----

interface MovesRecord {
  touched: number;
  byTo: Map<string, Move>;
  byFrom: Map<string, Move>;
}

/**
 * The files a pack's moves name, as the server answers for them (`Packs.file`): a new name only once
 * its bytes are checked (else its old file, the same bytes, while that's there), and an old name that's
 * gone with its new file (a studio tab that read the old map, or a server a `pnpm packs refresh` didn't
 * reach). Each pack's record is read again when it changes; a file checked is remembered.
 */
export class MovedFiles {
  private readonly records = new Map<string, MovesRecord>();
  private readonly checked = new Set<string>();

  /** The file to answer `rel` with, null for none, or undefined when the pack's moves don't name it. */
  file(packDir: string, root: string, rel: string): string | null | undefined {
    const rec = this.record(packDir);
    if (!rec) return undefined;
    const inside = (r: string) => {
      const p = normalize(join(root, r));
      return p.startsWith(root + sep) ? p : null;
    };
    const asNew = rec.byTo.get(rel);
    if (asNew) {
      const [from, , sha256] = asNew;
      const p = inside(rel);
      if (p && this.ok(p, sha256)) return p;
      const old = inside(from);
      return old && this.ok(old, sha256) ? old : null;
    }
    if (!rec.byFrom.has(rel)) return undefined;
    const here = inside(rel);
    if (here && existsSync(here) && statSync(here).isFile()) return here;
    // gone: its new name (and the next one's, if that was renamed again)
    let name = rel;
    for (let hops = 0; hops < 8; hops++) {
      const move = rec.byFrom.get(name);
      if (!move) return null;
      const p = inside(move[1]);
      if (p && this.ok(p, move[2])) return p;
      name = move[1];
    }
    return null;
  }

  private record(packDir: string): MovesRecord | null {
    let touched = 0;
    try {
      touched = statSync(join(packDir, RENAMES_FILE)).mtimeMs;
    } catch {
      this.records.delete(packDir);
      return null;
    }
    const had = this.records.get(packDir);
    if (had && had.touched === touched) return had;
    const moves = movesIn(packDir);
    const rec = { touched, byTo: new Map(moves.map((x) => [x[1], x])), byFrom: new Map(moves.map((x) => [x[0], x])) };
    this.records.set(packDir, rec);
    return rec;
  }

  /** Whether a file is there with these bytes: read once, then remembered. */
  private ok(path: string, sha256: string): boolean {
    const key = `${sha256}\0${path}`;
    try {
      if (!statSync(path).isFile()) return false;
      if (this.checked.has(key)) return true;
      if (sha256Of(readFileSync(path)) !== sha256) return false;
      this.checked.add(key);
      return true;
    } catch {
      return false;
    }
  }
}
