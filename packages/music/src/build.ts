/**
 * Building an experience's music: each song in its sessions folder rendered by the pinned engine,
 * exactly as HO[LO] renders it headless (`holo render-audio`: the same rate, tail, finish and loop),
 * into lossless files. A song is built again only when something it is made of changed: its file,
 * its audio files, the engine, the Node.js that runs it or the build's settings.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, normalize, relative, resolve, sep } from 'node:path';
import { encodeWav, renderSession } from '@holo/engine';
import { type Project, parseProject, projectEnd, thawed } from '@holo/session';
import { carriedPacks, carriedPrint, carriedPrintWhole, OWN_PACKS } from './carried.ts';
import { headCommit, songCues, withLoopPoints } from './cues.ts';
import { type FetchOptions, fetchFiles, sha256 } from './fetch.ts';
import { encodeFlac, type FlacOptions } from './flac-encode.ts';
import {
  type BuildSettings,
  DEFAULT_BUILD,
  type ExperienceManifest,
  MANIFEST,
  manifestFile,
  NAME,
  type PinnedEngine,
  PRIVATE_DIR,
  readManifest,
  slug,
} from './manifest.ts';
import { packSha256 } from './pack-lock.ts';
import { type PinnedPacks, parsePinnedPacks, songFiles, songPacks } from './packs.ts';
import type { PinnedSelf } from './pinned.ts';
import { musicReadme, README } from './readme.ts';
import { biggestFirst, sideBySide, songsAtOnce } from './side-by-side.ts';
import { audioFolder, experienceSource } from './source.ts';
import { stemSongs } from './stems.ts';

export interface Experience {
  root: string;
  manifest: ExperienceManifest;
  engine: PinnedEngine;
  build: BuildSettings;
  /** Absolute folders. */
  sessions: string;
  out: string;
  /** The file the build keeps what it has built in. */
  state: string;
  packs: PinnedPacks;
  /** Every pack the engine knows (absent for engines pinned before the lock). */
  catalog?: Record<string, string>;
}

const inside = (root: string, rel: string, what: string) => {
  const path = normalize(resolve(root, rel));
  if (path !== root && !path.startsWith(root + sep)) throw new Error(`${what} (${rel}) is outside the project`);
  return path;
};

/**
 * The project around a folder: the nearest folder at or above it with a holo.creation.json, or a
 * private project's .holo/holo.creation.json (the project is the folder holding .holo/, so a build
 * run from inside .holo/ finds it too).
 */
export function findRoot(from: string): string {
  let dir = resolve(from);
  for (;;) {
    // inside a private project's .holo/: the project is the folder holding it
    if (basename(dir) === PRIVATE_DIR && existsSync(join(dir, MANIFEST))) return resolve(dir, '..');
    if (manifestFile(dir)) return dir;
    const up = resolve(dir, '..');
    if (up === dir)
      throw new Error(
        `No ${MANIFEST} (or ${PRIVATE_DIR}/${MANIFEST}) here or above (${from}): set the project up with \`holo init\``,
      );
    dir = up;
  }
}

/**
 * An experience as its manifest pins it. `self` is the engine reading it: a pinned renderer checks
 * that it is the one the manifest names, and that the pinned libraries are the ones it was made with.
 */
export function openExperience(root: string, self?: PinnedSelf | null): Experience {
  const manifest = readManifest(root);
  const engine = manifest.engine;
  if (!engine) throw new Error(`${MANIFEST} pins no engine: set the project up with \`holo init\``);
  if (self && self.source !== engine.source) {
    throw new Error(
      `${MANIFEST} pins engine ${engine.commit?.slice(0, 7) ?? engine.source.slice(0, 7)}, but this renderer is ` +
        `${self.commit?.slice(0, 7) ?? self.source.slice(0, 7)}: \`holo update-engine\` pins both together`,
    );
  }
  const packsFile = inside(root, engine.packs, 'The pinned libraries');
  const text = readFileSync(packsFile);
  const got = sha256(text);
  // the file the manifest names (the studio rewrites both when it adds a pack); an engine from before
  // the lock plays only the one file it was pinned with
  if (got !== engine.packsSha256 || (self?.packsSha256 !== undefined && self.packsSha256 !== got)) {
    throw new Error(`${engine.packs} isn't the file the engine was pinned with: restore it, or \`holo update-engine\``);
  }
  const packs = parsePinnedPacks(text.toString('utf8'));
  // each pack only as the map the engine pins: none edited, none from another engine
  const catalog = self?.catalog ?? engine.catalog;
  if (catalog) {
    for (const p of packs.packs) {
      const want = catalog[p.id];
      if (!want || packSha256(p) !== want) {
        throw new Error(
          `${engine.packs}: ${p.id} ${want ? "isn't the map" : "isn't one of the packs"} this engine pins: ` +
            `restore the file, or \`holo update-engine\``,
        );
      }
    }
  }
  // a private project's packs of your own, carried with it (none of them is pinned: they're its own)
  if (manifest.layout === 'private') {
    const own = carriedPacks(inside(root, manifest.build?.ownPacks ?? OWN_PACKS, 'The carried packs'));
    const pinnedIds = new Set(packs.packs.map((p) => p.id));
    packs.packs.push(...own.filter((p) => !pinnedIds.has(p.id)));
  }
  const build = { ...DEFAULT_BUILD, ...manifest.build };
  if (!isBuildFormat(build.format))
    throw new Error(
      `build.format is "wav" (32-bit float), "wav24" (24-bit PCM) or "flac24" (24-bit FLAC), not "${build.format}"`,
    );
  // (a FLAC has no smpl chunk: its loop is in its cues)
  if (build.format === 'flac24' && build.loopPoints)
    throw new Error(
      'build.loopPoints marks a WAV\'s loop (its smpl chunk), which a FLAC has no place for: use "wav24" for loop points, or "cues" for where the loop is',
    );
  const out = inside(root, build.out, 'The build folder');
  return {
    root,
    manifest,
    engine,
    build,
    sessions: inside(root, manifest.sessions, 'The sessions folder'),
    out,
    state: build.state ? inside(root, build.state, 'The build state') : join(out, STATE_FILE),
    packs,
    ...(catalog ? { catalog } : {}),
  };
}

/**
 * What would let a private project's sources into its own repository, or null when nothing would:
 * its git must ignore .holo/ and track nothing in it. A project that isn't in a git repository (or a
 * computer without git) has nothing to leak into. Asked before anything is written.
 */
export function privateLeak(exp: Pick<Experience, 'root' | 'manifest'>): string | null {
  if (exp.manifest.layout !== 'private') return null;
  // git only reads here: no hooks, no file-system monitor, no locks taken
  const git = (args: string[]) =>
    execFileSync('git', ['-c', 'core.fsmonitor=', '-C', exp.root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
  try {
    git(['rev-parse', '--is-inside-work-tree']);
  } catch {
    return null;
  }
  const tracked = (() => {
    try {
      return git(['ls-files', '--', PRIVATE_DIR]).trim();
    } catch {
      return '';
    }
  })();
  if (tracked)
    return (
      `files in ${PRIVATE_DIR}/ are tracked by this project's git, so its music's sources would be published with it: ` +
      `run \`git rm -r --cached ${PRIVATE_DIR}\`, keep /${PRIVATE_DIR}/ in .gitignore, and commit that`
    );
  try {
    git(['check-ignore', '-q', `${PRIVATE_DIR}/${MANIFEST}`]);
  } catch {
    return (
      `${PRIVATE_DIR}/ isn't ignored by this project's git, so its music's sources would be committed with it: ` +
      `add /${PRIVATE_DIR}/ to .gitignore (or to .git/info/exclude)`
    );
  }
  return null;
}

/** The Node.js the music builds with: exactly the pinned one, unless told otherwise. */
export function checkNode(exp: Experience, anyNode: boolean, warn: (line: string) => void): void {
  const have = process.versions.node;
  if (have === exp.engine.node) return;
  const text = `This project's music builds with Node.js ${exp.engine.node}; this is ${have}.`;
  if (anyNode) {
    warn(`${text} Going on (--any-node): the result may differ from a build with ${exp.engine.node}.`);
    return;
  }
  throw new Error(
    `${text} Run it with that version (nvm install ${exp.engine.node}, then nvm exec ${exp.engine.node} …; ` +
      `fnm and volta work as well), or add --any-node to build with this one.`,
  );
}

export interface Song {
  piece: string;
  file: string;
}

/** The songs: every <piece>.holo.json in the sessions folder. */
export function listSongs(exp: Pick<Experience, 'sessions'>): Song[] {
  if (!existsSync(exp.sessions)) return [];
  return readdirSync(exp.sessions)
    .filter((f) => f.endsWith('.holo.json') && NAME.test(f.slice(0, -'.holo.json'.length)))
    .sort()
    .map((f) => ({ piece: f.slice(0, -'.holo.json'.length), file: join(exp.sessions, f) }));
}

/** The formats a build writes. */
export const BUILD_FORMATS = ['wav', 'wav24', 'flac24'] as const;
export const isBuildFormat = (v: unknown): v is BuildSettings['format'] =>
  (BUILD_FORMATS as readonly unknown[]).includes(v);

/** A built song's file: `<name>.flac` for FLAC, `<name>.wav` for the rest. */
export const builtExt = (build: Pick<BuildSettings, 'format'>) => (build.format === 'flac24' ? 'flac' : 'wav');

/**
 * The build settings this engine reads. A pinned engine says them (`version --json`), so HO[LO] asks
 * one for nothing it would leave out without a word (an engine from before this list read those it had
 * then: not `stems`). "flac24" is a format it writes: an engine from before it refuses a FLAC build.
 */
export const BUILD_READS = [
  'out',
  'format',
  'rate',
  'tail',
  'state',
  'cues',
  'loopPoints',
  'readme',
  'ownPacks',
  'stems',
  'flac24',
] as const;

export interface BuildState {
  format: 'holo-build';
  version: 1;
  songs: Record<
    string,
    {
      /** sha256 of everything the song is made of. */
      input: string;
      output: string;
      bytes: number;
      sha256: string;
      engine: string;
      node: string;
      seconds: number;
      rate: number;
      built: string;
      /** Its layers' files (`build.stems`), as built. */
      layers?: { file: string; bytes: number; sha256: string }[];
    }
  >;
}

export const STATE_FILE = '.holo-build.json';

/** What the build has built, from its state file (none yet: nothing). */
export function readState(file: string): BuildState {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as BuildState;
    if (s.format === 'holo-build' && s.songs) return s;
  } catch {
    // none yet
  }
  return { format: 'holo-build', version: 1, songs: {} };
}

function writeState(file: string, state: BuildState): void {
  const sorted = Object.fromEntries(Object.entries(state.songs).sort(([a], [b]) => a.localeCompare(b)));
  // (whole at once: a song's process reads it while this one keeps it)
  writeAtomic(file, Buffer.from(`${JSON.stringify({ ...state, songs: sorted }, null, 2)}\n`));
}

/** The rate a song is built at. */
export const songRate = (exp: Pick<Experience, 'build'>, project: Project) =>
  exp.build.rate ?? project.sampleRate ?? 48000;

/**
 * What a song is made of, as one fingerprint (built by this Node.js, or the one named; `carried`: how
 * the packs of your own it plays are read into it).
 */
export function songInput(
  exp: Experience,
  bytes: Uint8Array,
  project: Project,
  audioDir: string,
  node = process.versions.node,
  carried: typeof carriedPrint = carriedPrint,
): string {
  const h = createHash('sha256');
  h.update(
    JSON.stringify({
      engine: exp.engine.source,
      node,
      format: exp.build.format,
      rate: songRate(exp, project),
      tail: exp.build.tail,
      // (only when set: a project from before them builds as it always did)
      ...(exp.build.cues ? { cues: true } : {}),
      ...(exp.build.loopPoints ? { loopPoints: true } : {}),
      ...(exp.build.stems ? { stems: exp.build.stems } : {}),
    }),
  );
  h.update(bytes);
  // the packs of your own it plays, carried with the project
  if (exp.packs.packs.some((p) => p.carried)) h.update(carried(exp.packs.packs, project));
  const present = existsSync(audioDir) ? readdirSync(audioDir) : [];
  for (const f of [...(project.files ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
    const found = present.find((name) => name.startsWith(`${f.id}.`));
    h.update(`\0${f.id}\0${found ? sha256(readFileSync(join(audioDir, found))) : 'missing'}`);
  }
  return h.digest('hex');
}

/**
 * Whether a song's last build is still the song as it is now: made by the project's engine from the
 * same file, recordings, packs and settings, and there as it was written. (Read as this engine
 * fingerprints a song and as older ones did: the engine that built it may be either.)
 */
export function isAsBuilt(exp: Experience, song: Song, built: BuildState['songs'][string] | undefined): boolean {
  if (!built || built.engine !== exp.engine.source) return false;
  const file = join(exp.out, built.output);
  if (!existsSync(file)) return false;
  const bytes = new Uint8Array(readFileSync(song.file));
  const project = parseProject(JSON.parse(Buffer.from(bytes).toString('utf8')));
  const audioDir = audioFolder(exp.sessions, song.piece);
  return (
    [carriedPrint, carriedPrintWhole].some(
      (carried) => songInput(exp, bytes, project, audioDir, built.node, carried) === built.input,
    ) && sha256(readFileSync(file)) === built.sha256
  );
}

export interface RenderedSong {
  channels: Float32Array[];
  rate: number;
}

/** One song through the engine, its samples fetched first. */
export async function renderSong(
  exp: Experience,
  project: Project,
  audioDir: string,
  fetch: FetchOptions,
  progress?: (text: string) => void,
  stretch?: { from: number; to: number; whole?: boolean },
): Promise<RenderedSong> {
  const { files, problems } = songFiles(project, exp.packs, exp.catalog);
  if (problems.length) throw new Error(`"${project.title}" can't be built:\n  ${problems.join('\n  ')}`);
  // (a carried pack's files are with the project: nothing to fetch)
  await fetchFiles(
    files.filter((f) => !f.pack.carried),
    fetch,
  );
  const rate = songRate(exp, project);
  const out = await renderSession(project, experienceSource(exp.packs, audioDir, fetch), {
    sampleRate: rate,
    tail: exp.build.tail,
    ...(stretch ? stretch : {}),
    ...(progress ? { onProgress: progress } : {}),
  });
  if (out.errors.length) throw new Error(`The engine stopped on "${project.title}": ${out.errors[0]}`);
  return { channels: out.channels, rate };
}

/**
 * A FLAC build's tags: its title, and the engine that made it; a private project's carries its title
 * alone (no tag or vendor string names the tool, as its README doesn't).
 */
export function buildTags(exp: Pick<Experience, 'manifest' | 'engine'>, title: string): FlacOptions {
  return exp.manifest.layout === 'private'
    ? { tags: { title }, vendor: '' }
    : { tags: { title, encoder: `HO[LO] Desk ${exp.engine.version}` } };
}

/**
 * A song as the build writes it: a WAV (32-bit float, or 24-bit), or with "flac24" a FLAC of the
 * 24-bit WAV's very samples titled `title`. `wav`: a WAV whatever the build's format (the same samples
 * as its FLAC), for a render to listen to or compare.
 */
export function encodeSong(
  exp: Pick<Experience, 'build' | 'manifest' | 'engine'>,
  song: RenderedSong,
  title = '',
  wav = false,
): Uint8Array {
  if (exp.build.format === 'flac24' && !wav) return encodeFlac(song.channels, song.rate, buildTags(exp, title));
  return encodeWav(song.channels, song.rate, exp.build.format === 'wav' ? 'float32' : 'pcm24');
}

export function writeAtomic(file: string, bytes: Uint8Array): void {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.part`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
}

/**
 * A song's layers (`build.stems`), as files beside it: each stack's (its tracks together) and each loose
 * track's, in the song's order, named `<piece>.<layer>.wav` (`.flac` for FLAC), a layer's name made of
 * its stack's or track's.
 */
export function songLayers(
  piece: string,
  project: Project,
  ext: 'wav' | 'flac' = 'wav',
): { name: string; file: string; song: Project }[] {
  const taken = new Set<string>();
  return stemSongs(project, 'stacks').map((stem) => {
    const base = slug(stem.name);
    let layer = base;
    for (let n = 2; taken.has(layer); n++) layer = `${base.slice(0, 60)}-${n}`;
    taken.add(layer);
    return { name: stem.name, file: `${piece}.${layer}.${ext}`, song: stem.song };
  });
}

/** Channels made exactly `frames` long: cut, or followed by silence. */
function fitTo(channels: Float32Array[], frames: number): Float32Array[] {
  return channels.map((c) => {
    if (c.length === frames) return c;
    const out = new Float32Array(frames);
    out.set(c.subarray(0, frames));
    return out;
  });
}

export interface BuildReport {
  built: { piece: string; file: string; seconds: number; took: number; layers?: number }[];
  fresh: string[];
  removed: string[];
}

export interface BuildOptions {
  /** Only these pieces (all by default). */
  only?: string[];
  /** Build them even if nothing changed. */
  force?: boolean;
  fetch: FetchOptions;
  log: (line: string) => void;
  progress?: (text: string) => void;
  /**
   * Songs built side by side, each by `build` in a process of its own: `jobs` at once, or as many as
   * suit this computer. Without it they're built here, one after another.
   */
  apart?: { jobs?: number; build: (piece: string, commit: string | null) => Promise<SongBuild> };
}

/** One song, built: what the state keeps of it, and what the report says. */
export interface SongBuild {
  state: BuildState['songs'][string];
  report: BuildReport['built'][number];
}

/**
 * Build one song into the build folder: its music, its layers and its cues. `was`: what the state has
 * of it, whose files it no longer makes go. (`buildMusic` keeps the state.)
 */
export async function buildSong(
  exp: Experience,
  song: Song,
  was: BuildState['songs'][string] | undefined,
  commit: string | null,
  opts: Pick<BuildOptions, 'fetch' | 'log' | 'progress'>,
): Promise<SongBuild> {
  const bytes = new Uint8Array(readFileSync(song.file));
  const project = parseProject(JSON.parse(Buffer.from(bytes).toString('utf8')));
  const audioDir = audioFolder(exp.sessions, song.piece);
  const input = songInput(exp, bytes, project, audioDir);
  const output = `${song.piece}.${builtExt(exp.build)}`;
  opts.log(`${song.piece}: building "${project.title}"…`);
  const started = Date.now();
  const rendered = await renderSong(exp, project, audioDir, opts.fetch, opts.progress);
  const frames = rendered.channels[0]?.length ?? 0;
  const cues =
    exp.build.cues || exp.build.loopPoints
      ? songCues(song.piece, project, {
          rate: rendered.rate,
          tail: exp.build.tail,
          frames,
          session: sha256(bytes),
          engine: exp.engine,
          commit,
        })
      : null;
  let wav = encodeSong(exp, rendered, project.title);
  if (exp.build.loopPoints && cues?.loop) wav = withLoopPoints(wav, rendered.rate, 0, cues.loop.frames);
  writeAtomic(join(exp.out, output), wav);
  // (built before in another format: that file goes)
  if (was?.output && was.output !== output && /^[a-z0-9][a-z0-9_-]*\.(wav|flac)$/.test(was.output))
    rmSync(join(exp.out, was.output), { force: true });
  // its layers: each rendered over the song's own stretch (a loop's, or the song's to the end of what
  // the song plays), and made the song's length, so they line up with it and with its cues
  const layers: { name: string; file: string; bytes: number; sha256: string }[] = [];
  if (exp.build.stems === 'stacks') {
    const live = thawed(project);
    const stretch = project.loop
      ? undefined
      : { from: 0, to: projectEnd({ ...live, tracks: live.tracks.filter((t) => !t.inactive) }), whole: true };
    for (const layer of songLayers(song.piece, project, builtExt(exp.build))) {
      const r = await renderSong(exp, layer.song, audioDir, opts.fetch, opts.progress, stretch);
      let lw = encodeSong(
        exp,
        { channels: fitTo(r.channels, frames), rate: r.rate },
        `${project.title} (${layer.name})`,
      );
      if (exp.build.loopPoints && cues?.loop) lw = withLoopPoints(lw, r.rate, 0, cues.loop.frames);
      writeAtomic(join(exp.out, layer.file), lw);
      layers.push({ name: layer.name, file: layer.file, bytes: lw.length, sha256: sha256(lw) });
    }
    if (cues) cues.layers = layers.map(({ name, file }) => ({ name, file }));
  }
  // a layer it no longer has (a stack gone or renamed, or layers no longer made) goes
  for (const l of was?.layers ?? [])
    if (!layers.some((n) => n.file === l.file) && /^[a-z0-9][a-z0-9_.-]*\.(wav|flac)$/.test(l.file))
      rmSync(join(exp.out, l.file), { force: true });
  if (exp.build.cues && cues)
    writeAtomic(join(exp.out, `${song.piece}.cues.json`), Buffer.from(`${JSON.stringify(cues, null, 2)}\n`));
  const seconds = frames / rendered.rate;
  return {
    state: {
      input,
      output,
      bytes: wav.length,
      sha256: sha256(wav),
      engine: exp.engine.source,
      node: process.versions.node,
      seconds: Math.round(seconds * 1000) / 1000,
      rate: rendered.rate,
      built: new Date().toISOString(),
      ...(layers.length ? { layers: layers.map(({ file, bytes, sha256 }) => ({ file, bytes, sha256 })) } : {}),
    },
    report: {
      piece: song.piece,
      file: output,
      seconds,
      took: (Date.now() - started) / 1000,
      ...(layers.length ? { layers: layers.length } : {}),
    },
  };
}

/** Whether a song's build is up to date: made of what the song is made of now, its files all there. */
function isFresh(exp: Experience, song: Song, was: BuildState['songs'][string] | undefined): boolean {
  const there = (f: string, bytes: number) => statSync(join(exp.out, f), { throwIfNoEntry: false })?.size === bytes;
  if (!was || !there(`${song.piece}.${builtExt(exp.build)}`, was.bytes)) return false;
  if (!(was.layers ?? []).every((l) => there(l.file, l.bytes))) return false;
  const bytes = new Uint8Array(readFileSync(song.file));
  const project = parseProject(JSON.parse(Buffer.from(bytes).toString('utf8')));
  return was.input === songInput(exp, bytes, project, audioFolder(exp.sessions, song.piece));
}

/** Build every song whose file (or anything else it's made of) changed since it was last built. */
export async function buildMusic(exp: Experience, opts: BuildOptions): Promise<BuildReport> {
  const songs = listSongs(exp);
  const only = opts.only?.length ? new Set(opts.only) : null;
  if (only) {
    const unknown = [...only].filter((p) => !songs.some((s) => s.piece === p));
    if (unknown.length) throw new Error(`No song ${unknown.join(', ')} in ${relative(exp.root, exp.sessions) || '.'}`);
  }
  const leak = privateLeak(exp);
  if (leak) throw new Error(`Not building: ${leak}.`);
  mkdirSync(exp.out, { recursive: true });
  const state = readState(exp.state);
  const commit = exp.build.cues ? headCommit(exp.sessions, exp.root) : null;
  const report: BuildReport = { built: [], fresh: [], removed: [] };
  const todo = songs.filter((song) => {
    if (only && !only.has(song.piece)) return false;
    if (opts.force) return true;
    try {
      if (!isFresh(exp, song, state.songs[song.piece])) return true;
    } catch {
      // a song that doesn't read says so when it's its turn
      return true;
    }
    report.fresh.push(song.piece);
    return false;
  });
  const { apart } = opts;
  const jobs = apart ? songsAtOnce(todo.length, apart.jobs) : 1;
  const saying = () => opts.progress?.(`Building ${jobs} songs at once: ${report.built.length} of ${todo.length} done`);
  // samples are fetched here, for one song after another: two processes fetching the same archive would
  // each download it, and the first through would take it from under the other
  let fetching: Promise<void> = Promise.resolve();
  const fetched = (song: Song): Promise<void> => {
    fetching = fetching.then(async () => {
      const { files } = songFiles(parseProject(JSON.parse(readFileSync(song.file, 'utf8'))), exp.packs, exp.catalog);
      await fetchFiles(
        files.filter((f) => !f.pack.carried),
        opts.fetch,
      );
    });
    return fetching;
  };
  if (jobs > 1) {
    opts.log(`Building ${todo.length} songs, ${jobs} at once…`);
    saying();
  }
  await sideBySide(jobs > 1 ? biggestFirst(todo) : todo, jobs, async (song) => {
    const was = state.songs[song.piece];
    let done: SongBuild;
    if (apart && jobs > 1) {
      await fetched(song);
      done = await apart.build(song.piece, commit);
    } else done = await buildSong(exp, song, was, commit, opts);
    state.songs[song.piece] = done.state;
    writeState(exp.state, state);
    report.built.push(done.report);
    if (jobs > 1) saying();
  });
  // (in the songs' order, whichever was through first)
  report.built.sort((a, b) => todo.findIndex((s) => s.piece === a.piece) - todo.findIndex((s) => s.piece === b.piece));
  // a song that's gone takes its build with it
  if (!only) {
    for (const piece of Object.keys(state.songs)) {
      if (songs.some((s) => s.piece === piece)) continue;
      if (NAME.test(piece)) {
        rmSync(join(exp.out, `${piece}.wav`), { force: true });
        rmSync(join(exp.out, `${piece}.flac`), { force: true });
        rmSync(join(exp.out, `${piece}.cues.json`), { force: true });
        for (const l of state.songs[piece]?.layers ?? [])
          if (l.file.startsWith(`${piece}.`)) rmSync(join(exp.out, l.file), { force: true });
      }
      delete state.songs[piece];
      report.removed.push(piece);
    }
    writeState(exp.state, state);
  }
  if (exp.build.readme) keepReadme(exp, songs);
  return report;
}

/** The build folder's README, its credits those of the libraries the songs play now. */
function keepReadme(exp: Experience, songs: Song[]): void {
  const ids = new Set<string>();
  for (const s of songs) {
    try {
      for (const id of songPacks(parseProject(JSON.parse(readFileSync(s.file, 'utf8'))))) ids.add(id);
    } catch {
      // a song that doesn't read says so when it's built
    }
  }
  const file = join(exp.out, README);
  const was = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const next = musicReadme(
    exp.manifest.title,
    was,
    exp.packs.packs.filter((p) => ids.has(p.id)),
  );
  if (next !== was) writeAtomic(file, Buffer.from(next));
}
