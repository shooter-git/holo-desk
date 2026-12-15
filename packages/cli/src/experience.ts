/**
 * Music for an experience: a new project (a game, an app, a film, an installation) whose music is
 * composed in HO[LO]. `holo init` sets one up to build its songs itself with a pinned copy of HO[LO]'s engine;
 * `holo update-engine` moves it to this HO[LO]'s engine, and says how far each song moved. A checkout
 * pins its engine from git; an installed copy or the studio's image, the one its release pinned
 * (shipped.ts).
 */
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  audioFolder,
  BUILD_FORMATS,
  DEFAULT_BUILD,
  decodeBuilt,
  describeDistance,
  distance,
  type Experience,
  type ExperienceManifest,
  engineLabel,
  experiencePacks,
  findRoot,
  listSongs,
  MANIFEST,
  NAME,
  openExperience,
  type PinnedEngine,
  PRIVATE_DIR,
  readManifest,
  readState,
  sha256,
  slug,
  songInput,
  titleOf,
  writeManifest,
} from '@holo/music';
import { PACKS, type Pin, RENDERER } from '@holo/music/pin';
import { parseProject } from '@holo/session';
import { pinReads } from './pin-reads.ts';
import {
  commitMusic,
  ignorePrivate,
  initPrivate,
  lfsHere,
  newExperienceId,
  PRIVATE_PIN_DIR,
  PRIVATE_SESSIONS,
  PRIVATE_STATE,
  prepareGit,
  startHoloRepo,
  writeHoloFiles,
} from './private-music.ts';
import { isCheckout, pinnerFor, readShipped } from './shipped.ts';

/** Where the pinned engine lives in a project. */
const PIN_DIR = 'music/holo';
const SCRIPT = `node ${PIN_DIR}/${RENDERER} build`;

type Log = (line: string) => void;

function pinned(pin: Pin, dir = PIN_DIR): PinnedEngine {
  return {
    ...pin.identity,
    node: process.versions.node,
    file: `${dir}/${RENDERER}`,
    sha256: pin.sha256,
    packs: `${dir}/${PACKS}`,
    packsSha256: pin.packsSha256,
    ...(pin.catalog ? { catalog: pin.catalog, pinned: pin.pinned } : {}),
    ...(pin.packsAt ? { packsAt: pin.packsAt } : {}),
  };
}

/** What a pin couldn't pin, in a line for each reason. */
function unpinnedNote(pin: Pin, log: Log): void {
  if (pin.unpinned.length)
    log(
      `  not pinned: ${pin.unpinned.join(', ')} (packs of your own, or newer than this engine): ` +
        `a song that plays one says so when it's built`,
    );
}

/** A piece's built music in a build folder: its FLAC or its WAV (null: neither). */
function builtFile(dir: string, piece: string): string | null {
  return [`${piece}.flac`, `${piece}.wav`].map((f) => join(dir, f)).find((f) => existsSync(f)) ?? null;
}

/** The studio's "Hear it as…": the experience renders the song with its own pinned engine. */
const renderSpec = (dir = PIN_DIR) => ({
  command: [
    'node',
    `${dir}/${RENDERER}`,
    'render',
    '{piece}',
    '--sessions',
    '{sessions}',
    '--out',
    '{out}/{piece}.wav',
  ],
  output: '{out}/{piece}.wav',
});
const RENDER = renderSpec();

/**
 * The commit a studio's engine is at (its /api/health says), to pin a project to the engine that studio
 * plays: so an experience whose music is made in that studio, from another computer, is never newer than it
 * (its Sends would be refused). A HO[LO] checkout pins it from that commit (`ref`); an installed copy
 * pins the engine its release shipped (`ref` null), when that's the studio's.
 */
export async function studioRef(
  repo: string,
  url: string,
): Promise<{ ref: string | null; version: string; label: string }> {
  const at = url.replace(/\/+$/, '');
  let health: { version?: string; engine?: { commit?: string | null; label?: string; source?: string } };
  try {
    const res = await fetch(`${at}/api/health`);
    if (!res.ok) throw new Error(String(res.status));
    health = (await res.json()) as typeof health;
  } catch {
    throw new Error(`The studio at ${at} isn't answering: is that HO[LO]'s address?`);
  }
  const version = health.version ?? 'unknown';
  if (!isCheckout(repo)) {
    // an installed copy has the one engine its release shipped: the studio's, or not
    const shipped = readShipped(repo);
    if (!health.engine?.source || shipped.engine.source !== health.engine.source)
      throw new Error(
        `The studio at ${at} plays another engine (HO[LO] ${version}, ${health.engine?.label ?? 'unknown'}) than this installed HO[LO] has: install HO[LO] ${version} here, or update the studio`,
      );
    return { ref: null, version, label: health.engine.label ?? health.engine.source.slice(0, 7) };
  }
  const commit = health.engine?.commit;
  if (!commit || !/^[0-9a-f]{7,64}$/.test(commit))
    throw new Error(
      `The studio at ${at} doesn't say which commit its engine is at (${health.engine?.label ?? 'no label'}): pin with --ref instead`,
    );
  try {
    execFileSync('git', ['-C', repo, 'cat-file', '-e', `${commit}^{commit}`], { stdio: 'ignore' });
  } catch {
    throw new Error(
      `This HO[LO] checkout hasn't got the studio's engine (HO[LO] ${version}, commit ${commit.slice(0, 12)}): run git fetch in it (${repo}), then this again`,
    );
  }
  return { ref: commit, version, label: health.engine?.label ?? commit.slice(0, 7) };
}

/** Where the studio looks for experiences, if this computer says. */
function creationsDir(repo: string): string | null {
  const dir = process.env.HOLO_CREATIONS_DIR;
  return dir ? resolve(repo, dir) : null;
}

export interface InitOptions {
  name?: string;
  title?: string;
  sessions?: string;
  out?: string;
  format?: string;
  ref?: string;
  /** The music's sources in .holo/, a repository of their own, out of the project's. */
  private?: boolean;
  /** The music kept in the project's own repository, as before: not private. */
  public?: boolean;
  remote?: string;
  author?: string;
  noLfs?: boolean;
  noTrace?: boolean;
}

/** Whether a project is set up private when neither `--private` nor `--public` is said. */
export const PRIVATE_BY_DEFAULT = true;

/**
 * Sets a project up. With `private`, its music's sources go in .holo/, a repository of its own that
 * the project's ignores (private-music.ts); otherwise (`public`) the layout from before, unchanged.
 */
export async function init(repo: string, dir: string, opts: InitOptions, log: Log): Promise<void> {
  if (opts.private && opts.public) throw new Error('--private or --public, not both');
  if (opts.private ?? (opts.public ? false : PRIVATE_BY_DEFAULT)) {
    if (opts.sessions) throw new Error('--sessions is for --public projects: a private one keeps its songs in .holo/');
    const pinWith = pinnerFor(repo, opts.ref);
    let note: Pin | null = null;
    const { root, manifest } = await initPrivate(
      dir,
      opts,
      async (into) => {
        const sessions = resolve(dir, PRIVATE_SESSIONS);
        const pin = await pinWith({ dir: into, packs: experiencePacks(sessions) });
        note = pin;
        return { engine: pinned(pin, PRIVATE_PIN_DIR), render: renderSpec(PRIVATE_PIN_DIR) };
      },
      log,
    );
    if (note) unpinnedNote(note, log);
    const studio = creationsDir(repo);
    if (studio && !(root + sep).startsWith(studio + sep))
      log(`\nThe studio finds experiences in ${studio}: put the project there (or link it) for its songs to show.`);
    void manifest;
    return;
  }
  const root = resolve(dir);
  if (existsSync(join(root, MANIFEST))) {
    throw new Error(
      `${root} is set up already (it has a ${MANIFEST}): \`holo update-engine\` moves it to this HO[LO]'s engine`,
    );
  }
  const name = opts.name ?? slug(basename(root));
  if (!NAME.test(name)) throw new Error(`"${name}" can't be a name: lower case letters, digits, - and _ (--name)`);
  const format = (opts.format ?? DEFAULT_BUILD.format) as (typeof BUILD_FORMATS)[number];
  if (!BUILD_FORMATS.includes(format))
    throw new Error('--format is wav (32-bit float), wav24 (24-bit PCM) or flac24 (24-bit FLAC)');
  const pinWith = pinnerFor(repo, opts.ref);
  mkdirSync(root, { recursive: true });
  const sessions = opts.sessions ?? 'music/sessions';
  // the packs its songs play: none yet, unless the folder has songs already
  const packs = experiencePacks(resolve(root, sessions));
  const pin = await pinWith({ dir: join(root, PIN_DIR), packs });
  mkdirSync(join(root, sessions), { recursive: true });
  if (!existsSync(join(root, sessions, '.gitkeep'))) writeFileSync(join(root, sessions, '.gitkeep'), '');
  const build = { ...DEFAULT_BUILD, out: opts.out ?? DEFAULT_BUILD.out, format };
  const manifest: ExperienceManifest = {
    format: 'holo-creation',
    version: 1,
    name,
    title: opts.title ?? titleOf(name),
    sessions,
    renderHelp: `npm run music builds every song whose file changed into ${build.out}`,
    render: RENDER,
    engine: pinned(pin),
    build,
  };
  writeManifest(root, manifest);

  // npm run music
  const pkgFile = join(root, 'package.json');
  let script = 'added';
  if (existsSync(pkgFile)) {
    const text = readFileSync(pkgFile, 'utf8');
    const pkg = JSON.parse(text) as { scripts?: Record<string, string> };
    if (pkg.scripts?.music && pkg.scripts.music !== SCRIPT) script = `left as it was ("${pkg.scripts.music}")`;
    else {
      pkg.scripts = { ...pkg.scripts, music: SCRIPT };
      const indent = /^\{\n(\s+)"/.exec(text)?.[1] ?? '  ';
      writeFileSync(pkgFile, `${JSON.stringify(pkg, null, indent)}\n`);
    }
  } else {
    writeFileSync(pkgFile, `${JSON.stringify({ name, private: true, scripts: { music: SCRIPT } }, null, 2)}\n`);
    script = 'in a new package.json';
  }
  // the built songs are made, not written: kept out of git unless the project wants them in
  const ignore = join(root, '.gitignore');
  const line = `/${build.out.replace(/^\/+|\/+$/g, '')}/`;
  const ignored = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
  if (!ignored.split('\n').includes(line))
    appendFileSync(
      ignore,
      `${ignored && !ignored.endsWith('\n') ? '\n' : ''}# its songs, built by npm run music\n${line}\n`,
    );

  const e = manifest.engine as PinnedEngine;
  log(`"${manifest.title}" (${name}) is set up in ${root}:`);
  log(`  ${MANIFEST}   its name, its songs' folder, the engine (${engineLabel(e)}) and Node.js ${e.node}`);
  log(
    `  ${PIN_DIR}/          the pinned engine: ${RENDERER} (the renderer, one file), ${PACKS} ` +
      `(${pin.pinned.length ? `the packs its songs play: ${pin.pinned.join(', ')}` : 'the packs its songs play: none yet'}), LICENSE, README.md`,
  );
  unpinnedNote(pin, log);
  log(`  ${sessions}/      its songs, a <piece>.holo.json each (and <piece>.audio/ for a song's recordings)`);
  log(`  npm run music        builds the songs whose files changed into ${build.out}/ (script ${script})`);
  const studio = creationsDir(repo);
  if (studio && !(root + sep).startsWith(studio + sep))
    log(`\nThe studio finds experiences in ${studio}: put the project there (or link it) for its songs to show.`);
  log(`\nNext: holo new "Theme" --for ${name}   (a song for it, open in the studio)`);
}

/** A song's render by a pinned renderer, into a file (null if it couldn't). */
function renderWith(file: string, root: string, piece: string, out: string): string | null {
  try {
    execFileSync(process.execPath, [file, 'render', piece, '--root', root, '--out', out], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return null;
  } catch (err) {
    const text = (err as { stderr?: Buffer }).stderr?.toString().trim().split('\n').pop();
    return text || (err instanceof Error ? err.message : String(err));
  }
}

export async function updateEngine(
  repo: string,
  dir: string,
  opts: { ref?: string; older?: boolean },
  log: Log,
): Promise<void> {
  const root = findRoot(dir);
  const manifest = readManifest(root);
  const was = manifest.engine;
  if (!was) throw new Error(`${root} pins no engine: \`holo init\` sets it up`);
  const pinWith = pinnerFor(repo, opts.ref);
  const scratch = mkdtempSync(join(tmpdir(), 'holo-update-'));
  try {
    // the packs its songs play, and no others
    const packs = experiencePacks(resolve(root, manifest.sessions));
    const pin = await pinWith({ dir: join(scratch, 'pin'), packs });
    // the engine stays in the folder the project keeps it in (.holo/engine for a private one)
    const pinDir = dirname(was.file).split(sep).join('/');
    const next = pinned(pin, pinDir);
    // never back to an older engine without being told: what a newer one wrote would be lost
    if (!opts.older && was.date && next.date && Date.parse(next.date) < Date.parse(was.date))
      throw new Error(
        `${manifest.title} is pinned to a newer engine (${engineLabel(was)}) than this HO[LO]'s (${engineLabel(next)}): ` +
          'update HO[LO] instead, or pass --older to go back to it on purpose',
      );
    // an engine from before FLAC builds would refuse the build once it's in place: said before anything moves
    if (manifest.build?.format === 'flac24' && !pinReads(join(scratch, 'pin', RENDERER)).has('flac24'))
      throw new Error(
        `${manifest.title} builds FLAC ("flac24"), which engine ${engineLabel(next)} doesn't make (it's older than that): ` +
          'pin a newer one, or set its build\'s "format" to "wav24" first',
      );
    const oldFile = join(root, was.file);
    const intact = existsSync(oldFile) && sha256(readFileSync(oldFile)) === was.sha256;
    const into = join(root, pinDir);
    const privately = manifest.layout === 'private';
    if (next.source === was.source && next.node === was.node && intact) {
      const before = was.pinned ?? null;
      if (was.catalog && before && before.join() === next.pinned?.join()) {
        log(`${manifest.title} is on this engine already (${engineLabel(was)}, Node.js ${was.node}): nothing to do.`);
        unpinnedNote(pin, log);
        return;
      }
      // the same engine: only the packs move to the ones its songs play (the songs sound as they did)
      mkdirSync(into, { recursive: true });
      for (const f of pin.files) copyFileSync(join(scratch, 'pin', f), join(into, f));
      writeManifest(root, { ...manifest, engine: next, render: manifest.render ?? renderSpec(pinDir) });
      const added = pin.pinned.filter((id) => !before?.includes(id));
      const dropped = (before ?? []).filter((id) => !pin.pinned.includes(id));
      log(
        `${manifest.title} stays on engine ${engineLabel(was)}; its ${PACKS} holds the packs its songs play: ` +
          `${pin.pinned.join(', ') || 'none'}${added.length ? ` (added ${added.join(', ')})` : ''}` +
          `${before ? (dropped.length ? ` (dropped ${dropped.join(', ')})` : '') : ' (it held every pack before)'}.`,
      );
      unpinnedNote(pin, log);
      execFileSync(process.execPath, [join(root, next.file), 'build', '--root', root], { stdio: 'inherit' });
      if (privately) commitMusic(root, `the packs its songs play: ${pin.pinned.join(', ') || 'none'}`, log);
      else log(`\nCommit ${MANIFEST} and ${relative(root, into)}/ together.`);
      return;
    }
    const songs = listSongs({ sessions: resolve(root, manifest.sessions) });
    log(
      `${manifest.title}: engine ${engineLabel(was)} → ${engineLabel(next)}` +
        `${was.node !== next.node ? `, Node.js ${was.node} → ${next.node}` : ''}; ${songs.length} song(s)`,
    );
    // each song as the old engine made it: its last build, if that is still the song as it is now,
    // else rendered again by the old renderer (with this Node.js)
    const before = new Map<string, string | null>();
    let old: Experience | null = null;
    try {
      old = openExperience(root);
    } catch {
      // its libraries file changed: render instead
    }
    const state = old ? readState(old.state) : null;
    for (const s of songs) {
      const out = join(scratch, 'before', `${s.piece}.wav`);
      mkdirSync(join(scratch, 'before'), { recursive: true });
      const built = state?.songs[s.piece];
      // (as it was built: a WAV or a FLAC, either read by what it is)
      const file = old ? join(old.out, built?.output ?? `${s.piece}.wav`) : '';
      if (old && built && built.engine === was.source && existsSync(file)) {
        const bytes = new Uint8Array(readFileSync(s.file));
        const project = parseProject(JSON.parse(Buffer.from(bytes).toString('utf8')));
        const input = songInput(old, bytes, project, audioFolder(old.sessions, s.piece), built.node);
        if (built.input === input && sha256(readFileSync(file)) === built.sha256) {
          copyFileSync(file, out);
          before.set(s.piece, out);
          continue;
        }
      }
      const failed = intact ? renderWith(oldFile, root, s.piece, out) : 'the old renderer was missing or changed';
      before.set(s.piece, failed ? null : out);
      if (failed) log(`  ${s.piece}: no render with the old engine (${failed})`);
    }
    // the new engine in its place, then every song built with it
    unpinnedNote(pin, log);
    mkdirSync(into, { recursive: true });
    for (const f of pin.files) copyFileSync(join(scratch, 'pin', f), join(into, f));
    writeManifest(root, { ...manifest, engine: next, render: manifest.render ?? renderSpec(pinDir) });
    execFileSync(process.execPath, [join(root, next.file), 'build', '--force', '--root', root], { stdio: 'inherit' });
    const out = resolve(root, manifest.build?.out ?? DEFAULT_BUILD.out);
    log('\nHow far each song moved:');
    for (const s of songs) {
      const old = before.get(s.piece);
      const now = builtFile(out, s.piece);
      if (!old || !now) {
        log(`  ${s.piece}: built with the new engine (nothing to compare it with)`);
        continue;
      }
      const a = decodeBuilt(new Uint8Array(readFileSync(old)));
      const b = decodeBuilt(new Uint8Array(readFileSync(now)));
      log(
        `  ${s.piece}: ${a.rate === b.rate ? describeDistance(distance(a.channels, b.channels), a.rate) : 'its rate changed'}`,
      );
    }
    if (privately) commitMusic(root, `engine ${engineLabel(next)} pinned; ${songs.length} song(s) built again`, log);
    else log(`\nCommit ${MANIFEST} and ${relative(root, into)}/ together.`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A project set up the old way, its music made private: its songs moved into .holo/, which becomes a
 * repository of its own, and its engine pinned again (the layout needs one that knows it), each song
 * built again and compared with how the old engine made it. What to do in the project's own
 * repository is printed, not done.
 */
export async function makePrivate(
  repo: string,
  dir: string,
  opts: { remote?: string; author?: string; noTrace?: boolean; ref?: string },
  log: Log,
): Promise<void> {
  const root = findRoot(dir);
  const manifest = readManifest(root);
  if (manifest.layout === 'private') throw new Error(`${manifest.title}'s music is private already`);
  const was = manifest.engine;
  if (!was) throw new Error(`${root} pins no engine: \`holo init\` sets it up`);
  const holo = join(root, PRIVATE_DIR);
  if (existsSync(holo)) throw new Error(`${root} has a ${PRIVATE_DIR}/ already`);
  // (before anything moves: an installed HO[LO] with --ref stops here)
  const pinWith = pinnerFor(repo, opts.ref);
  const who = prepareGit(root, opts.author);
  const scratch = mkdtempSync(join(tmpdir(), 'holo-private-'));
  try {
    // each song as the old engine made it, while the old layout is still there
    const oldSessions = resolve(root, manifest.sessions);
    const songs = listSongs({ sessions: oldSessions });
    const oldFile = join(root, was.file);
    const intact = existsSync(oldFile) && sha256(readFileSync(oldFile)) === was.sha256;
    const before = new Map<string, string | null>();
    let old: Experience | null = null;
    try {
      old = openExperience(root);
    } catch {
      // its libraries file changed: render instead
    }
    const state = old ? readState(old.state) : null;
    mkdirSync(join(scratch, 'before'), { recursive: true });
    for (const s of songs) {
      const out = join(scratch, 'before', `${s.piece}.wav`);
      const built = state?.songs[s.piece];
      const file = old ? join(old.out, built?.output ?? `${s.piece}.wav`) : '';
      if (old && built && built.engine === was.source && existsSync(file)) {
        const bytes = new Uint8Array(readFileSync(s.file));
        const project = parseProject(JSON.parse(Buffer.from(bytes).toString('utf8')));
        if (built.input === songInput(old, bytes, project, audioFolder(old.sessions, s.piece), built.node)) {
          copyFileSync(file, out);
          before.set(s.piece, out);
          continue;
        }
      }
      const failed = intact ? renderWith(oldFile, root, s.piece, out) : 'the old renderer was missing or changed';
      before.set(s.piece, failed ? null : out);
      if (failed) log(`  ${s.piece}: no render with the old engine (${failed})`);
    }

    // first, the project's own git learns to leave .holo/ alone
    ignorePrivate(root, opts.noTrace === true, log);
    mkdirSync(join(root, PRIVATE_SESSIONS), { recursive: true });
    cpSync(oldSessions, join(root, PRIVATE_SESSIONS), { recursive: true });
    const pin = await pinWith({
      dir: join(root, PRIVATE_PIN_DIR),
      packs: experiencePacks(join(root, PRIVATE_SESSIONS)),
    });
    unpinnedNote(pin, log);
    const lfs = lfsHere(root);
    const out = (manifest.build?.out ?? DEFAULT_BUILD.out).replace(/^\/+|\/+$/g, '');
    const moved: ExperienceManifest = {
      ...manifest,
      id: manifest.id ?? newExperienceId(),
      layout: 'private',
      ...(lfs ? { lfs: true } : {}),
      ...(opts.noTrace ? { trace: false } : {}),
      sessions: PRIVATE_SESSIONS,
      renderHelp: `npm run music --prefix ${PRIVATE_DIR} (or holo build) builds every song whose file changed into ${out}`,
      render: renderSpec(PRIVATE_PIN_DIR),
      engine: pinned(pin, PRIVATE_PIN_DIR),
      build: {
        ...DEFAULT_BUILD,
        ...manifest.build,
        out,
        state: PRIVATE_STATE,
        cues: true,
        loopPoints: true,
        readme: true,
      },
    };
    rmSync(join(root, MANIFEST));
    writeManifest(root, moved);
    writeHoloFiles(root, moved.name, lfs);
    // the old songs, engine, build record, music script and build ignore go (the script and the ignore
    // only if they're the ones HO[LO] added)
    const oldPin = dirname(was.file);
    rmSync(oldSessions, { recursive: true, force: true });
    rmSync(join(root, oldPin), { recursive: true, force: true });
    rmSync(join(root, out, '.holo-build.json'), { force: true });
    const pkgFile = join(root, 'package.json');
    if (existsSync(pkgFile)) {
      const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { scripts?: Record<string, string> };
      if (pkg.scripts?.music === `node ${oldPin.split(sep).join('/')}/${RENDERER} build`) {
        delete pkg.scripts.music;
        writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
      }
    }
    const ignore = join(root, '.gitignore');
    const ours = `# its songs, built by npm run music\n/${out}/\n`;
    if (existsSync(ignore) && readFileSync(ignore, 'utf8').includes(ours))
      writeFileSync(ignore, readFileSync(ignore, 'utf8').replace(ours, ''));
    startHoloRepo(root, who, `the music of ${moved.title}, made private`, lfs, opts.remote);

    // every song built by the new engine, and how far each moved
    execFileSync(process.execPath, [join(root, moved.engine?.file ?? ''), 'build', '--force', '--root', root], {
      stdio: 'inherit',
    });
    log('\nHow far each song moved:');
    for (const s of songs) {
      const a = before.get(s.piece);
      const now = builtFile(join(root, out), s.piece);
      if (!a || !now) {
        log(`  ${s.piece}: built with the new engine (nothing to compare it with)`);
        continue;
      }
      const x = decodeBuilt(new Uint8Array(readFileSync(a)));
      const y = decodeBuilt(new Uint8Array(readFileSync(now)));
      log(
        `  ${s.piece}: ${x.rate === y.rate ? describeDistance(distance(x.channels, y.channels), x.rate) : 'its rate changed'}`,
      );
    }
    log(`\nThe music of ${moved.title} is private now: its sources are in ${holo}, a repository of its own.`);
    log(`${out}/ is what this project commits now: the built music, its cues and a README.`);
    log("Its old files are still in this project's repository: stop tracking them with");
    log(`  git rm -r --cached ${[manifest.sessions, oldPin.split(sep).join('/'), MANIFEST].join(' ')}`);
    log("and commit that. They stay in the repository's history, in every clone and fork, until its owner");
    log('rewrites that history (git filter-repo, then a force push): until then, treat them as published.');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
