/**
 * Installing the sample packs HO[LO] pins (packs.lock.json: a commit of the packs repository and
 * every pack's hash), from their pinned source (a sparse git checkout at the pinned commit, notes cut
 * from published downloads, files decoded or mixed from a published archive), or from a folder you
 * already have; each file is checked against the pack's checksums. A pack's map comes from the packs
 * repository at the locked commit, checked against the lock and kept in the data folder. The command
 * line (`pnpm packs install`) and the studio's Library both use this.
 */
import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  fetchFiles,
  manifestOf,
  mapsDir,
  type PackManifest,
  PackMaps,
  type PinnedPack,
  packPaths,
  readLock,
  SampleCache,
  sha256,
  withRequired,
} from '@holo/music';
import { PRIVATE_PREFIX } from './pack-import.ts';
import { RENAMES_FILE, type RenameOptions, tidyPack, upgradePack } from './pack-renames.ts';
import { folderBytes, type Pack } from './packs.ts';

const run = promisify(execFile);

export type Manifest = Pack & { format: string; version: number; hlLibrary?: string };

const repo = resolve(import.meta.dirname, '../../..');

let maps: PackMaps | null | undefined;
let chosen = false;

/** The packs HO[LO] pins, their maps fetched once and kept in the data folder (null without a lock). */
export function shippedMaps(): PackMaps | null {
  if (maps === undefined) {
    const lock = readLock(repo);
    maps = lock ? new PackMaps(lock, mapsDir(repo)) : null;
  }
  return maps;
}

/** Keep the maps in this data folder (the server's), unless other maps were chosen. */
export function useDataDir(dataDir: string): void {
  if (chosen) return;
  const lock = readLock(repo);
  maps = lock ? new PackMaps(lock, join(dataDir, 'pack-maps')) : null;
}

/** Use other maps (tests: a lock and maps of their own; null for none; undefined for HO[LO]'s own). */
export function useShippedMaps(next: PackMaps | null | undefined): void {
  maps = next;
  chosen = next !== undefined;
}

/** The packs HO[LO] pins, by name (their maps fetched from the packs repository the first time). */
export async function availablePacks(): Promise<Manifest[]> {
  const m = shippedMaps();
  if (!m) return [];
  return (await m.all()).map((p) => manifestOf(p) as unknown as Manifest).sort((a, b) => a.name.localeCompare(b.name));
}

/** What an installed pinned pack's map was found to be, by its id and its map's text (null: none of these). */
const installedFrom = new Map<
  string,
  { found: { files: Record<string, string>; digest: string } | null; at: number }
>();
/**
 * The maps in the maps' folder, by the hash of the map an install of each writes (`manifestOf`): each read
 * once (a map is kept under its own hash, so a name is always the same map), new ones as they come.
 */
const byInstalled = new Map<string, { files: Record<string, string>; digest: string }>();
const indexed = new Set<string>();
/** How many maps have been read into it: a pack not found before may be found once more are. */
let mapsRead = 0;
function indexMaps(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (indexed.has(name) || !/^[0-9a-f]{64}\.json$/.test(name)) continue;
    indexed.add(name);
    try {
      const text = readFileSync(join(dir, name), 'utf8');
      if (sha256(Buffer.from(text)) !== name.slice(0, 64)) continue;
      const p = JSON.parse(text) as PinnedPack;
      const installed = `${JSON.stringify(manifestOf(p))}\n`;
      byInstalled.set(`${p.id}\0${sha256(Buffer.from(installed))}`, { files: p.files, digest: name.slice(0, 64) });
      mapsRead++;
    } catch {
      // (a map that can't be read: not one an install was written from)
    }
  }
}

/**
 * An installed pinned pack's files' sha256, as the pinned map it was installed from has them (its map
 * is that map's, as installPack and refreshPack write it): the lock's own, or an older lock's kept in
 * the maps' folder (a pack not installed again since an update changed its files). The map's hash says
 * which. Null when neither is here (its files' sha256 are then worked out from their bytes instead).
 * What's found, or not, is kept: the maps' folder is read through once, then only for maps new to it.
 */
export function installedPinnedFiles(
  id: string,
  mapText: string,
): { files: Record<string, string>; digest: string } | null {
  const m = shippedMaps();
  if (!m) return null;
  const textHash = sha256(Buffer.from(mapText));
  // (what the lock pins of it, and its map: a later lock may say other files for the same map)
  const key = `${id}\0${m.lock.packs[id] ?? ''}\0${textHash}`;
  const had = installedFrom.get(key);
  if (had?.found) return had.found;
  const current = m.cached(id);
  if (current && `${JSON.stringify(manifestOf(current))}\n` === mapText) {
    const found = { files: current.files, digest: m.lock.packs[id] as string };
    installedFrom.set(key, { found, at: mapsRead });
    return found;
  }
  if (m.dir && existsSync(m.dir)) indexMaps(m.dir);
  // (not found when the folder was last read, and no map has come since: not found)
  if (had && had.at === mapsRead) return null;
  const found = byInstalled.get(`${id}\0${textHash}`) ?? null;
  installedFrom.set(key, { found, at: mapsRead });
  return found;
}

/** One of the packs HO[LO] pins, or null when it pins none by that id. */
export async function availablePack(id: string): Promise<Manifest | null> {
  const m = shippedMaps();
  if (!m?.lock.packs[id]) return null;
  return manifestOf(await m.get(id)) as unknown as Manifest;
}

export function installedPack(packsDir: string, id: string): Manifest | null {
  const p = join(packsDir, id, 'holo-pack.json');
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Manifest) : null;
}

export function packFiles(pack: Pack): string[] {
  return packPaths(pack as unknown as PackManifest);
}

/** A pinned pack's checksums, once its map is here (null for a pack HO[LO] doesn't pin). */
export function packChecksums(id: string): Record<string, string> | null {
  return shippedMaps()?.cached(id)?.files ?? null;
}

const samplesDir = (packsDir: string, pack: Pack) => join(packsDir, pack.id, pack.root || 'samples');

/** Files that aren't the ones HO[LO] pins (an experience's build would refuse them). */
export function mismatchedFiles(packsDir: string, pack: Pack): string[] {
  const sums = packChecksums(pack.id);
  if (!sums) return [];
  const root = samplesDir(packsDir, pack);
  return packFiles(pack).filter((f) => {
    const path = join(root, f);
    return existsSync(path) && sums[f] !== undefined && sha256(readFileSync(path)) !== sums[f];
  });
}

export function presentFiles(packsDir: string, pack: Pack): number {
  const root = samplesDir(packsDir, pack);
  return packFiles(pack).filter((f) => existsSync(join(root, f))).length;
}

function place(src: string, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true });
  if (existsSync(dest)) return;
  try {
    linkSync(src, dest);
  } catch {
    copyFileSync(src, dest);
  }
}

function fromFolder(packsDir: string, pack: Manifest, from: string, log: (line: string) => void): number {
  const root = samplesDir(packsDir, pack);
  let n = 0;
  const missing: string[] = [];
  for (const f of packFiles(pack)) {
    const candidates = [join(from, f), ...(pack.hlLibrary ? [join(from, pack.hlLibrary, f)] : [])];
    const src = candidates.find((c) => existsSync(c));
    if (src) {
      place(src, join(root, f));
      n++;
    } else missing.push(f);
  }
  if (missing.length) log(`${missing.length} sample(s) not found under ${from}, e.g. ${missing[0]}`);
  return n;
}

/**
 * Files made from the downloads the pack's recipe names (notes cut from runs, FLAC decoded from an
 * archive, hits mixed from their microphones), each checked, into the pack's folder.
 */
async function fromRecipe(packsDir: string, pack: Manifest, log: (line: string) => void): Promise<void> {
  const pinned = shippedMaps()?.cached(pack.id);
  if (!pinned) throw new Error(`${pack.name} has no checksums: it isn't one of the packs HO[LO] pins`);
  // fetched beside the packs (in Docker the data folder is what's writable), then linked into place
  const cache = new SampleCache(mkdtempSync(join(packsDir, '.fetch-')));
  const root = samplesDir(packsDir, pack);
  try {
    const want = packFiles(pack).map((path) => ({ pack: pinned, path, sha256: pinned.files[path] as string }));
    await fetchFiles(want, { cache, log });
    for (const f of want) place(cache.path(f.sha256, extname(f.path)), join(root, f.path));
  } finally {
    rmSync(cache.dir, { recursive: true, force: true });
  }
}

/** The git HO[LO] runs: HOLO_GIT when set (the tests' stand-in), else git on PATH. */
const gitProgram = () => process.env.HOLO_GIT?.trim() || 'git';

/** Whether git runs on this computer (a musician's Windows computer usually has none). */
async function hasGit(): Promise<boolean> {
  try {
    await run(gitProgram(), ['--version'], { timeout: 15_000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** A git pack whose files GitHub serves one by one at its pinned commit (raw.githubusercontent.com). */
const onGitHub = (source: Manifest['source']) =>
  source.kind === 'git' &&
  /^https:\/\/github\.com\/[^/]+\/[^/]+?(?:\.git)?\/?$/.test(source.url) &&
  typeof source.commit === 'string' &&
  /^[0-9a-f]{40}$/i.test(source.commit);

async function fromGit(packsDir: string, pack: Manifest, log: (line: string) => void): Promise<void> {
  if (pack.source.kind !== 'git')
    throw new Error(
      `${pack.name} can't be downloaded: install it with --from (${'note' in pack.source ? pack.source.note : ''})`,
    );
  const root = samplesDir(packsDir, pack);
  const dirs = [...new Set(packFiles(pack).map((f) => dirname(f)))].map((d) => `/${d}/`);
  const git = (...args: string[]) => run(gitProgram(), args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const commit = pack.source.commit;
  log('Fetching the samples with git…');
  if (commit) {
    // the commit HO[LO] pins: the files every experience's build checks against
    if (!existsSync(join(root, '.git'))) {
      mkdirSync(root, { recursive: true });
      await git('-C', root, 'init', '-q');
      await git('-C', root, 'remote', 'add', 'origin', pack.source.url);
    }
    await git('-C', root, 'sparse-checkout', 'set', '--no-cone', ...dirs);
    await git('-C', root, 'fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', commit);
    await git('-C', root, 'checkout', '-q', commit);
    return;
  }
  if (!existsSync(join(root, '.git'))) {
    mkdirSync(dirname(root), { recursive: true });
    await git(
      'clone',
      '--filter=blob:none',
      '--no-checkout',
      '--depth',
      '1',
      '--branch',
      pack.source.branch ?? 'master',
      pack.source.url,
      root,
    );
  }
  await git('-C', root, 'sparse-checkout', 'set', '--no-cone', ...dirs);
  await git('-C', root, 'checkout');
}

export interface InstallResult {
  present: number;
  total: number;
  checked: boolean;
  /** Files that aren't the ones HO[LO] pins. */
  wrong: string[];
}

/**
 * A pack of your own in the packs folder under this id (imported, or made on this computer): HO[LO]
 * never installs or refreshes a pinned pack over it.
 */
function ownPack(packsDir: string, id: string): boolean {
  const kind = installedPack(packsDir, id)?.source?.kind;
  return id.startsWith(PRIVATE_PREFIX) || kind === 'imported' || kind === 'local';
}

/**
 * Install one of the shipped libraries (from a folder you have, else its pinned source), and write its
 * map. A pack with no files of its own (a palette) is only its map. With `requires`, the packs it
 * requires that aren't installed yet are installed first, one at a time.
 */
export async function installPack(
  packsDir: string,
  id: string,
  opts: { from?: string; log?: (line: string) => void; requires?: boolean } = {},
): Promise<InstallResult> {
  const log = opts.log ?? (() => undefined);
  if (id.startsWith(PRIVATE_PREFIX)) throw new Error(`${id} is a pack of your own: there's nothing to install`);
  const m = await availablePack(id);
  if (!m) throw new Error(`No pack "${id}". Available: ${shippedMaps()?.ids().join(', ') || 'none'}`);
  if (ownPack(packsDir, m.id))
    throw new Error(
      `${m.id} here is a pack of your own (${installedPack(packsDir, m.id)?.source.kind}): HO[LO] won't install ` +
        `${m.name} over it. Remove it, or import it again (it gets a mine- id), then install.`,
    );
  mkdirSync(packsDir, { recursive: true });
  if (opts.requires) {
    const all = await withRequired([id], async (x) => (await availablePack(x))?.requires);
    for (const other of all.filter((x) => x !== id && !installedPack(packsDir, x))) {
      const name = (await availablePack(other))?.name ?? other;
      log(`${name}, which ${m.name} plays:`);
      const r = await installPack(packsDir, other, {
        ...opts,
        requires: false,
        log: (line) => log(`${name}: ${line}`),
      });
      if (r.wrong.length) throw new Error(`${name}: ${r.wrong.length} file(s) aren't the ones HO[LO] pins`);
    }
  }
  // a pack with no files of its own (a palette) is only its map
  if (packFiles(m).length) {
    if (opts.from) log(`${fromFolder(packsDir, m, resolve(opts.from), log)} sample(s) from ${opts.from}`);
    else if (m.source.kind === 'cut' || m.source.kind === 'archive' || m.source.kind === 'mix')
      await fromRecipe(packsDir, m, log);
    else if (m.source.kind === 'git' && !(await hasGit())) {
      // no git here (an installed copy on Windows, say): GitHub's files one by one at the pinned
      // commit, each checked, as an experience's build fetches them; git, where it is, still comes first
      if (!onGitHub(m.source))
        throw new Error(
          `${m.name} is fetched with git from ${new URL(m.source.url).host}, and git isn't on this computer: install Git (https://git-scm.com/downloads), then try again`,
        );
      log("Fetching the samples from GitHub, one by one (git isn't on this computer)…");
      await fromRecipe(packsDir, m, log);
    } else await fromGit(packsDir, m, log);
  }
  mkdirSync(join(packsDir, m.id), { recursive: true });
  writeFileSync(join(packsDir, m.id, 'holo-pack.json'), `${JSON.stringify(m)}\n`);
  return {
    present: presentFiles(packsDir, m),
    total: packFiles(m).length,
    checked: packChecksums(m.id) !== null,
    wrong: mismatchedFiles(packsDir, m),
  };
}

/** Uninstall a pack (shipped or imported): its folder goes, samples and all. Returns the bytes freed. */
export function removePack(packsDir: string, id: string): number {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id) || !installedPack(packsDir, id)) throw new Error(`No installed pack "${id}"`);
  const dir = join(packsDir, id);
  const bytes = folderBytes(dir);
  rmSync(dir, { recursive: true, force: true });
  return bytes;
}

/**
 * Bring an installed pack's map up to date with the shipped one (no download), only where its samples
 * are the ones the new map plays: the same pinned source, and every file it names here. Never a map
 * naming files that aren't here (its tracks would be silent, and nothing would bring them back): one
 * whose files were renamed is moved by `refreshMaps`, and anything else waits for a reinstall.
 */
export function refreshPack(packsDir: string, m: Manifest): boolean {
  const have = installedPack(packsDir, m.id);
  if (!have || ownPack(packsDir, m.id)) return false;
  if (JSON.stringify(have.source) !== JSON.stringify(m.source)) return false;
  if (presentFiles(packsDir, m) !== packFiles(m).length) return false;
  writeFileSync(join(packsDir, m.id, 'holo-pack.json'), `${JSON.stringify(m)}\n`);
  return true;
}

/**
 * The old names renamed packs' files had, gone where their maps play the new ones (pack-renames.ts):
 * `refreshMaps` does it for each pack it moves, this for any a stopped start left. Returns how many went.
 */
export async function tidyRenamed(packsDir: string, opts: RenameOptions = {}): Promise<number> {
  if (!existsSync(packsDir)) return 0;
  let gone = 0;
  for (const id of readdirSync(packsDir)) {
    if (!existsSync(join(packsDir, id, RENAMES_FILE))) continue;
    try {
      gone += await tidyPack(join(packsDir, id), installedPack(packsDir, id), opts);
    } catch {
      // the next start tries again
    }
  }
  return gone;
}

/**
 * The installed packs whose shipped map changed while their samples didn't (the same pinned source,
 * and every file the new map plays is there), brought up to date: a new HO[LO] brings its packs'
 * fixes (a kit's pad names, say) without a download. One whose files were only renamed (the same
 * bytes under names any computer keeps) has them moved to their new names, still with no download
 * (pack-renames.ts): one pack at a time, each switched (`switched`: the studio reads its new map) and
 * its old names gone before the next. A pack whose samples changed is left as it is, for a reinstall;
 * where a move isn't safe, or stops, `log` says why (a refusal once, until its map or the lock changes).
 * Returns the packs' names.
 */
export async function refreshMaps(packsDir: string, opts: RenameOptions = {}): Promise<string[]> {
  const done: string[] = [];
  const shipped = shippedMaps();
  if (!shipped) return done;
  for (const id of shipped.ids()) {
    // only the packs installed here: no map is fetched for one that isn't
    if (!installedPack(packsDir, id)) continue;
    const pinned = await shipped.get(id);
    const m = manifestOf(pinned) as unknown as Manifest;
    const have = installedPack(packsDir, m.id);
    if (!have || ownPack(packsDir, m.id)) continue;
    // a move stopped after its map was switched: its old names go now
    if (existsSync(join(packsDir, m.id, RENAMES_FILE))) await tidyPack(join(packsDir, m.id), have, opts).catch(() => 0);
    if (JSON.stringify(have) === JSON.stringify(m)) continue;
    if (JSON.stringify(have.source) !== JSON.stringify(m.source)) {
      // its files renamed, their bytes the same: each moved to its new name, checked, then the map
      try {
        const r = await upgradePack(join(packsDir, m.id), have, m, pinned.files, shipped.lock.packs[id] ?? '', opts);
        if ('moved' in r) done.push(m.name);
        else if ('busy' in r) opts.log?.(`${m.name}: its files weren't moved to their new names: ${r.busy}`);
        else if ('refused' in r && !r.before)
          opts.log?.(
            `${m.name}: its files weren't moved to their new names (${r.refused}). It plays the map it was ` +
              `installed with; installing it again brings the new one (pnpm packs install ${m.id}).`,
          );
      } catch (err) {
        opts.log?.(
          `${m.name}: moving its files to their new names stopped (${err instanceof Error ? err.message : String(err)}); ` +
            'the next start goes on.',
        );
      }
      continue;
    }
    if (!refreshPack(packsDir, m)) continue;
    done.push(m.name);
    await opts.switched?.(m.id);
  }
  return done;
}

/**
 * One install at a time, for the studio: what it's doing and how far it has got, for the Library to
 * show while the samples come in.
 */
export interface InstallJob {
  id: string;
  name: string;
  state: 'running' | 'done' | 'error';
  /** The last thing it said ("Samples: 120/480"). */
  line: string;
  done: number;
  total: number;
  error?: string;
}

export class Installer {
  job: InstallJob | null = null;
  private readonly packsDir: string;
  private readonly onDone: () => void;
  constructor(packsDir: string, onDone: () => void) {
    this.packsDir = packsDir;
    this.onDone = onDone;
  }

  /** The pack being installed now, if any. */
  installing(): string | null {
    return this.job?.state === 'running' ? this.job.id : null;
  }

  async start(id: string): Promise<InstallJob> {
    if (this.job?.state === 'running') throw new Error(`${this.job.name} is installing: one pack at a time`);
    const m = await availablePack(id);
    if (!m) throw new Error(`No pack "${id}"`);
    // another may have started while the map came
    if (this.installing()) throw new Error(`${this.job?.name} is installing: one pack at a time`);
    const job: InstallJob = {
      id,
      name: m.name,
      state: 'running',
      line: 'Starting…',
      done: 0,
      total: packFiles(m).length,
    };
    this.job = job;
    void installPack(this.packsDir, id, {
      log: (line) => {
        job.line = line;
        const n = /Samples: (\d+)\/(\d+)/.exec(line);
        if (n) {
          job.done = Number(n[1]);
          job.total = Number(n[2]);
        }
      },
    })
      .then((r) => {
        if (r.wrong.length) {
          job.state = 'error';
          job.error = `${r.wrong.length} file(s) aren't the ones HO[LO] pins, e.g. ${r.wrong[0]}`;
        } else {
          job.state = 'done';
          job.done = r.present;
          job.total = r.total;
          job.line = `Ready: ${r.present}/${r.total} samples${r.checked ? ', checked' : ''}`;
        }
      })
      .catch((err: unknown) => {
        job.state = 'error';
        job.error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => this.onDone());
    return job;
  }
}
