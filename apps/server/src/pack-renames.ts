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
import { createReadStream, type Dirent, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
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
  /** Look again at a pack whose files were found not to move at an earlier start (the command line). */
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

/** A file looked at: its sha256, or that it isn't there, or that it couldn't be read. */
type Look = { sha256: string } | { missing: true } | { unread: string };

async function look(path: string): Promise<Look> {
  try {
    if (!statSync(path).isFile()) return { missing: true };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { missing: true } : { unread: (err as Error).message };
  }
  try {
    return { sha256: await hashFile(path) };
  } catch (err) {
    return { unread: (err as Error).message };
  }
}

/**
 * Why a pack's files can't be moved. `kept`: it was found reading every file it read cleanly (the maps,
 * a file's real bytes, a file that isn't there), so it holds until they change: it's remembered, and not
 * looked into again until then. One found with a file that couldn't be read is never remembered: the
 * next start looks.
 */
export type Refusal = { why: string; kept: boolean };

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
): Promise<{ moves: Move[] } | Refusal> {
  const kept = (why: string): Refusal => ({ why, kept: true });
  const looked = (why: string): Refusal => ({ why, kept: false });
  if ((have.root || 'samples') !== (m.root || 'samples')) return kept('its files are in another folder now');
  if (!sameButNames(have.source, m.source)) return kept('its files changed, not only their names');
  const { gone, fresh, now, was } = renamesOf(have, m);
  if (!gone.length || !fresh.length) return kept('no file of it was renamed');
  const nowFolded = new Set(now.map(folded));
  const twin = gone.find((f) => nowFolded.has(folded(f)));
  if (twin !== undefined) return kept(`${twin} is renamed only by case, one name where case doesn't count`);
  if (platform === 'win32' && gone.some((f) => f.slice(0, Math.max(0, f.lastIndexOf('/'))).includes(':')))
    return kept('a folder of it has a ":" in its name');
  const root = rootOf(packDir, m);
  const lost = now.filter((f) => was.has(f) && !existsSync(join(root, f)));
  if (lost.length) return kept(`${lost.length} of its files aren't here, e.g. ${lost[0]}`);
  const looks = new Map<string, Look>();
  const lookAt = async (f: string) => {
    let l = looks.get(f);
    if (!l) {
      l = await look(join(root, f));
      looks.set(f, l);
    }
    return l;
  };
  const moves: Move[] = [];
  for (const to of fresh) {
    const sha256 = sums[to];
    if (!sha256) return kept(`${to} has no checksum`);
    let from: string | undefined;
    for (const f of gone) {
      const l = await lookAt(f);
      if ('sha256' in l && l.sha256 === sha256) {
        from = f;
        break;
      }
    }
    const there = await look(join(root, to));
    if (from !== undefined) {
      // something else under the new name is never replaced
      if ('sha256' in there && there.sha256 !== sha256)
        return kept(`${to} is there already, and isn't the file HO[LO] pins`);
      if ('unread' in there) return looked(`${to} is there already, and couldn't be read (${there.unread})`);
      moves.push([from, to, sha256]);
      continue;
    }
    if ('sha256' in there && there.sha256 === sha256) continue;
    // no file here is its bytes: for good only if every old file was read, and was there
    const unread = [...looks.entries()].find(([, l]) => 'unread' in l);
    if (unread) return looked(`${unread[0]} couldn't be read (${(unread[1] as { unread: string }).unread})`);
    if ('unread' in there) return looked(`${to} couldn't be read (${there.unread})`);
    const missing = gone.find((f) => 'missing' in (looks.get(f) ?? {}));
    if (missing) return kept(`no file here is ${to}'s bytes: ${missing} isn't here`);
    return kept(`no file here is ${to}'s bytes (one was changed)`);
  }
  return { moves };
}

/** What two maps of a pack name: the files only the old one names, only the new one, all the new one's. */
function renamesOf(have: PackMap, m: PackMap) {
  const was = new Set(files(have));
  const now = files(m);
  const kept = new Set(now);
  return { was, now, gone: [...was].filter((f) => !kept.has(f)), fresh: now.filter((f) => !was.has(f)) };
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
 * The locks this process holds now, by their run. A lock with this process's id that isn't one of them
 * was left by an earlier process with the same id (in Docker the server is always process 1, and a
 * container restarted after a crash has the same computer's name too): it stopped.
 */
const runs = new Set<string>();

/**
 * The pack's lock, taken: what lets it go, or why it can't be had (another HO[LO] holds it, or the
 * folder can't be written). One left by a HO[LO] that stopped (not touched for a while, or its process
 * gone on this computer) is taken over.
 */
async function lockPack(packDir: string, folders: string[]): Promise<Lock | string> {
  const file = join(packDir, RENAMES_LOCK);
  const run = randomBytes(6).toString('hex');
  const mine = JSON.stringify({ pid: process.pid, host: hostname(), started: Date.now(), run });
  for (let tries = 0; tries < 3; tries++) {
    // (known as this process's before the lock says so: another of its runs reading it then sees it held)
    runs.add(run);
    try {
      await writeNew(file, mine);
      await sweep(packDir, folders);
      return {
        release: async () => {
          runs.delete(run);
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
      runs.delete(run);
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
    let held: { pid?: number; host?: string; run?: string } = {};
    try {
      held = JSON.parse(text) as typeof held;
    } catch {
      // being written, or left half written
    }
    // (a process id means something only on the computer it's on)
    const here = held.host === hostname() && typeof held.pid === 'number';
    const stopped =
      Date.now() - touched > STALE_MS ||
      (here && held.pid === process.pid && !runs.has(held.run ?? '')) ||
      (here && held.pid !== process.pid && !alive(held.pid as number));
    if (!stopped) return `another HO[LO] (process ${held.pid ?? '?'}) is moving its files`;
    // taken over: moved aside under a name of this run's, and gone only if it's the one read
    const aside = ownName(file);
    try {
      await rename(file, aside);
    } catch {
      continue;
    }
    let movedAside = '';
    try {
      movedAside = readFileSync(aside, 'utf8');
    } catch {
      return 'another HO[LO] is moving its files';
    }
    if (movedAside !== text) {
      await rename(aside, file).catch(() => undefined);
      return 'another HO[LO] is moving its files';
    }
    await rm(aside, { force: true });
  }
  return 'another HO[LO] is moving its files';
}

/** A name `ownName` gave: the process that gave it. */
const OWN = /\.(\d+)-[0-9a-f]{12}\.moving$/;

/**
 * The folders a pack's runs write in, where what one left can be: the pack's own (its map, its record),
 * and those its maps' files are in (each file made beside where it goes). No other.
 */
function foldersOf(packDir: string, maps: PackMap[], also: string[] = []): string[] {
  const out = new Set([packDir]);
  for (const m of maps) {
    const root = rootOf(packDir, m);
    for (const f of [...files(m), ...also]) out.add(dirname(join(root, f)));
  }
  return [...out];
}

/**
 * With the pack's lock held: what runs that stopped left in the folders it writes in (a half-written
 * copy, a map or record not put in place). None of it is a run's still going: none holds the lock, and
 * this process's own (its id) are made only while it does. Left by a process still running here, it
 * waits till it's old. Each folder is read alone, never through a link or a junction, and only inside the
 * pack: one that is, or leads, elsewhere is passed over.
 */
async function sweep(packDir: string, folders: string[]): Promise<void> {
  let pack: string;
  try {
    pack = realpathSync(packDir);
  } catch {
    return;
  }
  for (const dir of folders) {
    let entries: Dirent[];
    try {
      const real = realpathSync(dir);
      if (real !== pack && !real.startsWith(pack + sep)) continue;
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      // a file of its own (a link, a folder: never followed)
      const m = e.isFile() ? OWN.exec(e.name) : null;
      if (!m) continue;
      const path = join(dir, e.name);
      const pid = Number(m[1]);
      try {
        const old = Date.now() - statSync(path).mtimeMs > STALE_MS;
        if (pid === process.pid || !alive(pid) || old) await rm(path, { force: true });
      } catch {
        // gone already
      }
    }
  }
}

// ---- a refusal, said once ----

const textSha = (path: string) => {
  try {
    return sha256Of(readFileSync(path));
  } catch {
    return '';
  }
};

/**
 * What a refusal was found with: the installed map, the lock's hash of the new one, each file only one
 * of them names as it was then, and those both name that weren't there. A file is known by its size,
 * when its bytes last changed, when it itself last changed and its inode: a file put right, even from a
 * backup that keeps its old size and times (its change time and inode are the restore's), is looked at.
 */
function refusalKey(packDir: string, pinned: string, have: PackMap, m: PackMap) {
  const root = rootOf(packDir, m);
  const { gone, fresh, now, was } = renamesOf(have, m);
  const lost = now.filter((f) => was.has(f) && !existsSync(join(root, f)));
  const stamps = [...gone, ...fresh, ...lost].sort().map((f) => {
    const st = statSync(join(root, f), { throwIfNoEntry: false });
    return st ? `${f} ${st.size} ${st.mtimeMs} ${st.ctimeMs} ${st.ino}` : `${f} -`;
  });
  return {
    installed: textSha(join(packDir, 'holo-pack.json')),
    pinned,
    files: sha256Of(Buffer.from(stamps.join('\n'))),
  };
}

/** Why the pack's files were found not to move, with all the same as now (else null). */
export function refusedBefore(packDir: string, pinned: string, have: PackMap, m: PackMap): string | null {
  try {
    const r = JSON.parse(readFileSync(join(packDir, RENAMES_REFUSED), 'utf8')) as Record<string, string>;
    const key = refusalKey(packDir, pinned, have, m);
    return r.installed === key.installed && r.pinned === key.pinned && r.files === key.files ? (r.why ?? '') : null;
  } catch {
    return null;
  }
}

async function markRefused(packDir: string, pinned: string, have: PackMap, m: PackMap, why: string): Promise<void> {
  const key = refusalKey(packDir, pinned, have, m);
  await replaceFile(join(packDir, RENAMES_REFUSED), `${JSON.stringify({ ...key, why })}\n`).catch(() => undefined);
}

// ---- a pack, start to end ----

export type Upgrade =
  | { moved: number }
  /** Another HO[LO] moved them while this one waited for the lock. */
  | { current: true }
  /** Not safe to do (see planRenames): the pack plays the map it was installed with. */
  | { refused: string; before?: true }
  /** Another HO[LO] is at it, or the folder can't be written: the next start tries again. */
  | { busy: string };

/**
 * Bring an installed pack's files to the names its new map gives them, its map switched, and the old
 * names gone (steps 1-5 above), its lock held. `pinned`: the lock's hash of the new map (a refusal found
 * reading every file cleanly is kept until the installed map, this, or a file it read changes, and isn't
 * looked into again till then, unless `again`). Throws when it stops part way (the next start goes on).
 */
export async function upgradePack(
  packDir: string,
  installed: PackMap,
  m: PackMap,
  sums: Record<string, string>,
  pinned: string,
  opts: RenameOptions = {},
): Promise<Upgrade> {
  const platform = opts.platform ?? process.platform;
  if (!opts.again) {
    const before = refusedBefore(packDir, pinned, installed, m);
    if (before !== null) return { refused: before, before: true };
  }
  const lock = await lockPack(packDir, foldersOf(packDir, [installed, m]));
  if (typeof lock === 'string') return { busy: lock };
  try {
    // the map as it is now the lock is held (another HO[LO] may have moved them meanwhile)
    const text = readFileSync(join(packDir, 'holo-pack.json'), 'utf8');
    if (text === `${JSON.stringify(m)}\n`) {
      // (the studio reads it: this one may have read the map before the other switched it)
      await opts.switched?.(m.id);
      return { current: true };
    }
    const have = JSON.parse(text) as PackMap;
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
      // only what was found reading every file cleanly holds till something changes
      if (plan.kept) await markRefused(packDir, pinned, have, m, plan.why);
      else await rm(join(packDir, RENAMES_REFUSED), { force: true });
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
  const lock = await lockPack(
    packDir,
    foldersOf(
      packDir,
      [have],
      movesIn(packDir).flatMap(([from, to]) => [from, to]),
    ),
  );
  if (typeof lock === 'string') return 0;
  try {
    return await tidyHeld(packDir, have, opts.platform ?? process.platform, opts);
  } finally {
    await lock.release();
  }
}

// ---- what a pack folder answers for a file asked for by name ----

interface MovesRecord {
  stamp: string;
  byTo: Map<string, Move>;
  byFrom: Map<string, Move>;
}

/**
 * The files a pack's moves name, as the server answers for them (`Packs.file`): a new name once its
 * bytes are checked (else its old file, the same bytes, while that's there), and an old name that's gone
 * with its new file (a studio tab that read the old map, or a server a `pnpm packs refresh` didn't
 * reach), along every rename since (a tab from between two updates asks for the middle name). Where no
 * name holds the bytes moved (its owner edited the file, say), the file there is answered as it is, as
 * any pack's file is, and that's said once: one sample missing would leave a whole instrument silent.
 * Each pack's record is read again when it changes; a file checked is remembered.
 */
export class MovedFiles {
  private readonly records = new Map<string, MovesRecord>();
  private readonly checked = new Set<string>();
  /** Files found not to be the bytes moved there, by how they were then (not read again till they change). */
  private readonly failed = new Map<string, string>();
  private readonly said = new Set<string>();
  private readonly log: (line: string) => void;
  private readonly hash: (path: string) => Promise<string | null>;

  /**
   * `hash`: how a file's sha256 is worked out (the server's: off its thread, ahead of its background;
   * else read through here).
   */
  constructor(
    log: (line: string) => void = () => undefined,
    hash: (path: string) => Promise<string | null> = (path) => hashFile(path).catch(() => null),
  ) {
    this.log = log;
    this.hash = hash;
  }

  /** The file to answer `rel` with, null for none, or undefined when the pack's moves don't name it. */
  async file(packDir: string, root: string, rel: string): Promise<string | null | undefined> {
    const rec = this.record(packDir);
    if (!rec) return undefined;
    const inside = (r: string) => {
      const p = normalize(join(root, r));
      return p.startsWith(root + sep) ? p : null;
    };
    const asNew = rec.byTo.get(rel);
    if (!asNew && !rec.byFrom.has(rel)) return undefined;
    const here = inside(rel);
    if (!here) return null;
    if (asNew) {
      // a new name: its bytes checked first, else its old file's (the same bytes) while that's there
      if (await this.ok(here, asNew[2])) return here;
      const old = inside(asNew[0]);
      if (old && (await this.ok(old, asNew[2]))) return old;
    } else if (isFile(here)) return here;
    // gone, or not its bytes: the names it was moved to since, in turn
    let name = rel;
    let last: string | null = isFile(here) ? here : null;
    for (let hops = 0; hops < 16; hops++) {
      const move = rec.byFrom.get(name);
      if (!move) break;
      const p = inside(move[1]);
      if (!p) break;
      if (await this.ok(p, move[2])) return p;
      if (isFile(p)) last = p;
      name = move[1];
    }
    // no name holds the bytes moved: the file there, as it is
    if (last && !this.said.has(last)) {
      this.said.add(last);
      this.log(`${last} isn't the file HO[LO] moved there (edited, or damaged): it's played as it is`);
    }
    return last;
  }

  private record(packDir: string): MovesRecord | null {
    let stamp = '';
    try {
      const st = statSync(join(packDir, RENAMES_FILE));
      stamp = `${st.mtimeMs} ${st.ino} ${st.size}`;
    } catch {
      this.records.delete(packDir);
      return null;
    }
    const had = this.records.get(packDir);
    if (had && had.stamp === stamp) return had;
    const moves = movesIn(packDir);
    const rec = { stamp, byTo: new Map(moves.map((x) => [x[1], x])), byFrom: new Map(moves.map((x) => [x[0], x])) };
    this.records.set(packDir, rec);
    return rec;
  }

  /**
   * Whether a file is there with these bytes: read once (off the server's thread, as `hash` does it), then
   * remembered (either way, while it's unchanged).
   */
  private async ok(path: string, sha256: string): Promise<boolean> {
    const key = `${sha256}\0${path}`;
    try {
      const st = statSync(path);
      if (!st.isFile()) return false;
      if (this.checked.has(key)) return true;
      const stamp = `${st.size} ${st.mtimeMs} ${st.ctimeMs} ${st.ino}`;
      if (this.failed.get(key) === stamp) return false;
      if ((await this.hash(path)) !== sha256) {
        this.failed.set(key, stamp);
        return false;
      }
      this.failed.delete(key);
      this.checked.add(key);
      return true;
    } catch {
      return false;
    }
  }
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
