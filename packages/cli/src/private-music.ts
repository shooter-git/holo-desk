/**
 * A project's music kept private: its sources (the songs, their recordings, the pinned engine) in a
 * .holo/ folder that the project's own repository ignores and that is a git repository of its own,
 * which HO[LO] commits to as the music changes. The project's repository gets only the built music,
 * its cues and a README. `holo init` sets a project up this way unless told `--public`.
 *
 * git is run here only inside .holo/ for anything that writes (never in the project's own
 * repository, which it only reads, to check that .holo/ stays out of it), with hooks, the
 * file-system monitor and commit signing switched off, so nothing can hang or run on its behalf.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { removePieceFiles } from '@holo/agent/creation-files';
import {
  BUILD_FORMATS,
  DEFAULT_BUILD,
  type ExperienceManifest,
  findRoot,
  MANIFEST,
  manifestFile,
  musicReadme,
  NAME,
  openExperience,
  PRIVATE_DIR,
  privateLeak,
  README,
  readManifest,
  sha256,
  slug,
  titleOf,
  writeManifest,
} from '@holo/music';

type Log = (line: string) => void;

/** Where a private project keeps its pinned engine and its songs, under .holo/. */
export const PRIVATE_PIN_DIR = `${PRIVATE_DIR}/engine`;
export const PRIVATE_SESSIONS = `${PRIVATE_DIR}/sessions`;
/** The folder a private project's built music goes into (the one its repository commits). */
export const PRIVATE_OUT = 'assets/music';
export const PRIVATE_STATE = `${PRIVATE_DIR}/build-state.json`;

/** A new project's id: what tells it from another of the same name. */
export const newExperienceId = () => `exp_${randomBytes(8).toString('hex')}`;

/** An empty folder to point git's hooks at: none of them runs. */
function noHooks(): string {
  const dir = join(tmpdir(), 'holo-no-git-hooks');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
}

/** git in `dir`, with nothing of its own allowed to run: no hooks, no monitor, no signing prompt. */
export function git(dir: string, args: string[], env: Record<string, string> = {}): GitResult {
  try {
    const out = execFileSync(
      'git',
      ['-c', `core.hooksPath=${noHooks()}`, '-c', 'core.fsmonitor=', '-c', 'commit.gpgsign=false', ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...env },
      },
    );
    return { ok: true, out: out.trim(), err: '' };
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, out: String(x.stdout ?? '').trim(), err: String(x.stderr ?? x.message ?? '').trim() };
  }
}

const hasGit = () => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/** Git LFS is installed here. */
export const lfsHere = (dir: string) => git(dir, ['lfs', 'version']).ok;
const hasLfs = lfsHere;

/** The identity commits are made as: `--author`'s, else git's own (user.name and user.email). */
export function identityOf(dir: string, author?: string): { name: string; email: string } | null {
  if (author) {
    const m = /^\s*(.+?)\s*<([^>]+)>\s*$/.exec(author);
    if (!m?.[1] || !m[2]) throw new Error(`--author is "Name <email>", not "${author}"`);
    return { name: m[1], email: m[2] };
  }
  const name = git(dir, ['config', '--get', 'user.name']);
  const email = git(dir, ['config', '--get', 'user.email']);
  return name.ok && email.ok && name.out && email.out ? { name: name.out, email: email.out } : null;
}

/** The project's own git repository's top folder, or null when the project isn't in one. */
function projectRepo(root: string): string | null {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  return top.ok && top.out ? resolve(top.out) : null;
}

/**
 * Makes sure the project's own git ignores .holo/, before anything is written into it: a line in its
 * .gitignore, or (with `noTrace`) in .git/info/exclude, which is never committed. Then asks git
 * whether it's ignored, and stops if it isn't (a rule further on can take it back in).
 */
export function ignorePrivate(root: string, noTrace: boolean, log: Log): void {
  const top = projectRepo(root);
  if (!top) {
    log(
      `  (${root} isn't in a git repository: when it becomes one, its .gitignore needs /${PRIVATE_DIR}/; ` +
        '`holo experience check` says so)',
    );
    return;
  }
  const already = git(root, ['check-ignore', '-q', `${PRIVATE_DIR}/${MANIFEST}`]).ok;
  if (!already) {
    if (noTrace) {
      const gitDir = git(root, ['rev-parse', '--absolute-git-dir']).out;
      const rel = relative(top, root).split(sep).join('/');
      const file = join(gitDir, 'info', 'exclude');
      mkdirSync(dirname(file), { recursive: true });
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}/${rel ? `${rel}/` : ''}${PRIVATE_DIR}/\n`);
    } else {
      const file = join(root, '.gitignore');
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      appendFileSync(
        file,
        `${text && !text.endsWith('\n') ? '\n' : ''}# the music's sources: a private repository of their own\n/${PRIVATE_DIR}/\n`,
      );
    }
  }
  if (!git(root, ['check-ignore', '-q', `${PRIVATE_DIR}/${MANIFEST}`]).ok)
    throw new Error(
      `${PRIVATE_DIR}/ still isn't ignored by this project's git (a rule in its ignore files takes it back in): ` +
        'nothing was written into it. Fix the rule, then run this again.',
    );
}

/** git is here and knows who commits (or `author` says): who that is, `given` when `author` said it. */
export function prepareGit(root: string, author?: string): { name: string; email: string; given: boolean } {
  if (!hasGit())
    throw new Error(
      "Keeping a project's music private and versioned needs git, which isn't installed here: install it, " +
        'or set the project up with `holo init --public` (its music kept in its own repository)',
    );
  mkdirSync(root, { recursive: true });
  const who = identityOf(root, author);
  if (!who)
    throw new Error(
      "HO[LO] commits the music's sources as you, and git doesn't know who you are here: " +
        'set `git config --global user.name` and `user.email`, or pass --author "Name <email>"',
    );
  return { ...who, given: !!author };
}

/** .holo/'s own files: its build script, what it ignores, and (with LFS) where its recordings go. */
export function writeHoloFiles(root: string, name: string, lfs: boolean): void {
  const holo = join(root, PRIVATE_DIR);
  mkdirSync(holo, { recursive: true });
  writeFileSync(
    join(holo, 'package.json'),
    `${JSON.stringify(
      {
        name: `${name}-music`,
        private: true,
        scripts: { music: `node ${relative(PRIVATE_DIR, PRIVATE_PIN_DIR)}/holo-music.mjs build` },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(holo, '.gitignore'), '# what the build keeps track of: made, not written\nbuild-state.json\n');
  if (lfs) writeFileSync(join(holo, '.gitattributes'), 'sessions/*.audio/** filter=lfs diff=lfs merge=lfs -text\n');
}

/**
 * .holo/ made a repository of its own, everything in it its first commit; with a remote if given. An
 * identity `--author` gave is kept in its own git config (on this computer, never committed), so every
 * commit after the first is by it too.
 */
export function startHoloRepo(
  root: string,
  who: { name: string; email: string; given?: boolean },
  message: string,
  lfs: boolean,
  remote?: string,
): void {
  const holo = join(root, PRIVATE_DIR);
  must(git(holo, ['init', '-q', '-b', 'main']), `git init in ${PRIVATE_DIR}/`);
  if (who.given) {
    must(git(holo, ['config', 'user.name', who.name]), 'git config user.name');
    must(git(holo, ['config', 'user.email', who.email]), 'git config user.email');
  }
  if (lfs) must(git(holo, ['lfs', 'install', '--local']), 'git lfs install');
  must(git(holo, ['add', '-A']), 'git add');
  must(
    git(holo, [
      '-c',
      `user.name=${who.name}`,
      '-c',
      `user.email=${who.email}`,
      'commit',
      '-q',
      '-m',
      `HO[LO]: ${message}`,
    ]),
    'the first commit',
  );
  if (remote) must(git(holo, ['remote', 'add', 'origin', remote]), 'git remote add');
}

export interface PrivateInitOptions {
  name?: string;
  title?: string;
  out?: string;
  format?: string;
  ref?: string;
  remote?: string;
  author?: string;
  noLfs?: boolean;
  noTrace?: boolean;
}

/** The setup `init` hands a private project: its pinned engine goes in `pinDir`. */
export interface PrivateSetup {
  root: string;
  manifest: ExperienceManifest;
}

/**
 * Sets a project up with its music private. `pinInto` pins the engine into a folder and returns the
 * manifest's engine and render settings (the experience module does that for both layouts).
 */
export async function initPrivate(
  dir: string,
  opts: PrivateInitOptions,
  pinInto: (into: string) => Promise<{ engine: ExperienceManifest['engine']; render: ExperienceManifest['render'] }>,
  log: Log,
): Promise<PrivateSetup> {
  const root = resolve(dir);
  if (manifestFile(root))
    throw new Error(`${root} is set up already: \`holo update-engine\` moves it to this HO[LO]'s engine`);
  const name = opts.name ?? slug(basename(root));
  if (!NAME.test(name)) throw new Error(`"${name}" can't be a name: lower case letters, digits, - and _ (--name)`);
  const format = (opts.format ?? 'wav24') as (typeof BUILD_FORMATS)[number];
  if (!BUILD_FORMATS.includes(format))
    throw new Error('--format is wav24 (24-bit PCM), wav (32-bit float) or flac24 (24-bit FLAC)');
  const out = opts.out ?? PRIVATE_OUT;
  if (out.split(/[\\/]/)[0] === PRIVATE_DIR)
    throw new Error(`--out is where the built music goes for the project to commit: not inside ${PRIVATE_DIR}/`);
  const who = prepareGit(root, opts.author);

  // first of all, the project's own git learns to leave .holo/ alone
  ignorePrivate(root, opts.noTrace === true, log);

  mkdirSync(join(root, PRIVATE_SESSIONS), { recursive: true });
  writeFileSync(join(root, PRIVATE_SESSIONS, '.gitkeep'), '');
  const pinned = await pinInto(join(root, PRIVATE_PIN_DIR));
  const lfs = !opts.noLfs && hasLfs(root);
  const manifest: ExperienceManifest = {
    format: 'holo-creation',
    version: 1,
    id: newExperienceId(),
    layout: 'private',
    ...(lfs ? { lfs: true } : {}),
    ...(opts.noTrace ? { trace: false } : {}),
    name,
    title: opts.title ?? titleOf(name),
    sessions: PRIVATE_SESSIONS,
    renderHelp: `npm run music --prefix ${PRIVATE_DIR} (or holo build) builds every song whose file changed into ${out}`,
    ...(pinned.render ? { render: pinned.render } : {}),
    ...(pinned.engine ? { engine: pinned.engine } : {}),
    // (a WAV's loop marked in it; a FLAC has no place for that, and its cues say where the loop is)
    build: {
      ...DEFAULT_BUILD,
      out,
      format,
      state: PRIVATE_STATE,
      cues: true,
      loopPoints: format !== 'flac24',
      readme: true,
    },
  };
  writeManifest(root, manifest);
  writeHoloFiles(root, name, lfs);
  const outDir = join(root, out);
  mkdirSync(outDir, { recursive: true });
  if (!existsSync(join(outDir, README))) writeFileSync(join(outDir, README), musicReadme(manifest.title, null, []));

  // .holo/ becomes a repository of its own
  startHoloRepo(root, who, `set up the music of ${manifest.title}`, lfs, opts.remote);

  log(`The music of "${manifest.title}" (${name}) is set up in ${root}, its sources private:`);
  log(`  ${PRIVATE_DIR}/              ignored by this project's git, a repository of its own (one commit so far)`);
  log(`    ${MANIFEST}   its name, songs, engine and build`);
  log(`    engine/            HO[LO]'s engine, pinned`);
  log(`    sessions/          its songs${lfs ? ' (their recordings in Git LFS)' : ''}`);
  log(`  ${out}/       what the project commits: each song's WAV and cues, and a README with the credits`);
  log(`  npm run music --prefix ${PRIVATE_DIR}   (or holo build) builds the songs whose files changed`);
  if (opts.noTrace)
    log('  Nothing in the project names .holo/: it is ignored by .git/info/exclude, on this computer only.');
  if (opts.remote) log(`\nPush the music's history: holo experience push   (to ${opts.remote})`);
  else
    log(
      '\nIts sources are versioned, but only on this computer: add a private remote with\n' +
        `  git -C ${join(root, PRIVATE_DIR)} remote add origin <a private repository's URL>\nthen holo experience push.`,
    );
  log(`\nNext: holo new "Theme" --for ${name}`);
  return { root, manifest };
}

/** The .holo/ repository of a private project, or null (a public project, or none made yet). */
function holoRepo(root: string): string | null {
  const dir = join(root, PRIVATE_DIR);
  return existsSync(join(dir, '.git')) ? dir : null;
}

/**
 * Commits whatever changed in a private project's .holo/ as one commit, if it's set to (it is unless
 * `autoCommit` is false). Says why when it can't; returns the commit, or null.
 */
export function commitMusic(root: string, message: string, log: Log): string | null {
  let manifest: ExperienceManifest;
  try {
    manifest = readManifest(root);
  } catch {
    return null;
  }
  if (manifest.layout !== 'private' || manifest.autoCommit === false) return null;
  const holo = holoRepo(root);
  if (!holo) return null;
  git(holo, ['add', '-A']);
  if (git(holo, ['diff', '--cached', '--quiet']).ok) return null;
  const who = identityOf(holo);
  if (!who) {
    log(`  (not committed: git doesn't know who you are; set user.name and user.email, then commit ${PRIVATE_DIR}/)`);
    return null;
  }
  const r = git(holo, [
    '-c',
    `user.name=${who.name}`,
    '-c',
    `user.email=${who.email}`,
    'commit',
    '-q',
    '-m',
    `HO[LO]: ${message}`,
  ]);
  if (!r.ok) {
    log(`  (not committed: ${r.err})`);
    return null;
  }
  const sha = git(holo, ['rev-parse', 'HEAD']).out;
  if (manifest.autoPush && !existsSync(pausedFile(holo))) push(root, log);
  return sha;
}

/** A flag in .holo/'s git folder (never committed): automatic pushing waits for a pull. */
const pausedFile = (holo: string) => join(holo, '.git', 'holo-push-paused');

/** Pushes .holo/ to its remote: its LFS files first, then its commits. */
function push(root: string, log: Log): boolean {
  const holo = holoRepo(root);
  if (!holo) throw new Error(`${root} has no ${PRIVATE_DIR}/ repository to push`);
  const remote = git(holo, ['remote']).out.split('\n')[0];
  if (!remote) {
    log(`${PRIVATE_DIR}/ has no remote yet: git -C ${holo} remote add origin <a private repository's URL>`);
    return false;
  }
  const manifest = readManifest(root);
  if (manifest.lfs) {
    const l = git(holo, ['lfs', 'push', remote, 'HEAD']);
    if (!l.ok) {
      log(`Couldn't push the recordings (Git LFS): ${l.err}`);
      return false;
    }
  }
  const r = git(holo, ['push', '-q', '-u', remote, 'HEAD']);
  if (!r.ok) {
    const behind = /rejected|non-fast-forward|fetch first/.test(r.err);
    if (behind && manifest.autoPush) {
      writeFileSync(pausedFile(holo), '');
      log("The remote has music this computer doesn't: automatic pushing waits until you `holo experience pull`.");
    } else
      log(
        behind
          ? "The remote has music this computer doesn't: `holo experience pull` first."
          : `Couldn't push: ${r.err}`,
      );
    return false;
  }
  rmSync(pausedFile(holo), { force: true });
  log(`Pushed the music's history to ${remote}.`);
  return true;
}

/** Pieces whose session file differs between two commits. */
function changedPieces(holo: string, from: string, to: string): string[] {
  const r = git(holo, ['diff', '--name-only', from, to, '--', 'sessions']);
  const out = new Set<string>();
  for (const f of r.out.split('\n')) {
    const m = /^sessions\/([a-z0-9][a-z0-9_-]{0,63})(\.holo\.json|\.audio\/)/.exec(f);
    if (m?.[1]) out.add(m[1]);
  }
  return [...out].sort();
}

/** What a private project's `holo experience check` finds wrong, or [] when nothing is. */
export function privateProblems(root: string): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  const exp = openExperience(root);
  const m = exp.manifest;
  if (m.layout !== 'private') return { problems, notes: ['public layout: its music is kept in its own repository'] };
  const leak = privateLeak(exp);
  if (leak) problems.push(leak);
  const top = projectRepo(root);
  if (!top) problems.push(`${root} isn't in a git repository: when it becomes one, ignore /${PRIVATE_DIR}/ in it`);
  // tracked files of the project naming .holo/ (its ignore files may: that's how it's ignored)
  if (top && m.trace !== false) {
    const hits = git(root, ['grep', '-l', '-F', `${PRIVATE_DIR}/`, '--', '.', ':!*.gitignore']).out;
    for (const f of hits.split('\n').filter(Boolean))
      notes.push(`${f} names ${PRIVATE_DIR}/ (check it says nothing you'd keep private)`);
  }
  if (top && m.trace === false) {
    const hits = git(root, ['grep', '-l', '-F', `${PRIVATE_DIR}/`, '--', '.']).out;
    for (const f of hits.split('\n').filter(Boolean))
      problems.push(`${f} names ${PRIVATE_DIR}/, which this project keeps out of sight`);
  }
  // other ways the folder could ship
  const has = (f: string) => existsSync(join(root, f));
  const mentions = (f: string) => has(f) && readFileSync(join(root, f), 'utf8').includes(PRIVATE_DIR);
  if (has('Dockerfile') && !mentions('.dockerignore'))
    problems.push(
      `a Dockerfile, and no ${PRIVATE_DIR} in .dockerignore: an image built here could take the music's sources in`,
    );
  if (has('.npmignore') && !mentions('.npmignore'))
    problems.push(
      `an .npmignore without ${PRIVATE_DIR}: npm reads it instead of .gitignore, so a package would take ${PRIVATE_DIR}/ in`,
    );
  if (m.trace === false && has('package.json') && !has('.npmignore')) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { private?: boolean; files?: string[] };
    if (!pkg.private && !pkg.files)
      problems.push(
        `npm doesn't read .git/info/exclude: a package made here would take ${PRIVATE_DIR}/ in (add "files" to package.json)`,
      );
  }
  if (has('package.json')) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files?: string[] };
    if (pkg.files?.some((f) => f === PRIVATE_DIR || f.startsWith(`${PRIVATE_DIR}/`)))
      problems.push(`package.json's "files" names ${PRIVATE_DIR}: a package would take the music's sources in`);
  }
  // its own repository
  const holo = holoRepo(root);
  if (!holo) problems.push(`${PRIVATE_DIR}/ isn't a git repository: its music has no history`);
  else {
    if (m.lfs && !hasLfs(holo))
      problems.push(`${PRIVATE_DIR}/ keeps its recordings in Git LFS, which isn't installed here`);
    const remote = git(holo, ['remote']).out.split('\n')[0];
    if (!remote) notes.push(`${PRIVATE_DIR}/ has no remote: its history is only on this computer`);
    else {
      const counts = git(holo, ['rev-list', '--left-right', '--count', '@{u}...HEAD']);
      if (counts.ok) {
        const [behind = '0', ahead = '0'] = counts.out.split(/\s+/);
        if (ahead !== '0') notes.push(`${ahead} commit(s) not pushed yet: holo experience push`);
        if (behind !== '0')
          notes.push(`the remote has ${behind} commit(s) this computer doesn't: holo experience pull`);
      } else notes.push(`${PRIVATE_DIR}/ hasn't been pushed to ${remote} yet: holo experience push`);
    }
    if (git(holo, ['status', '--porcelain']).out) notes.push(`${PRIVATE_DIR}/ has changes not committed yet`);
  }
  // the folder the project commits: the music, its cues, the README, and a game engine's own files
  if (existsSync(exp.out)) {
    for (const f of readdirSync(exp.out)) {
      const piece = f.replace(/\.(wav|flac|cues\.json)$/, '');
      // (a song's WAV or FLAC and cues, and its layers: <piece>.<layer>.wav or .flac)
      const layer = /^([a-z0-9][a-z0-9_-]{0,63})\.[a-z0-9][a-z0-9-]*\.(wav|flac)$/.exec(f);
      const ours = (/\.(wav|flac|cues\.json)$/.test(f) && NAME.test(piece)) || !!layer;
      const sidecar = /\.(import|meta)$/.test(f);
      if (!ours && !sidecar && f !== README && !f.startsWith('.'))
        notes.push(`${relative(root, exp.out)}/${f} isn't the build's: check it belongs there`);
      // a song whose sources moved on since it was built
      if (f.endsWith('.cues.json') && NAME.test(piece)) {
        try {
          const cues = JSON.parse(readFileSync(join(exp.out, f), 'utf8')) as { from?: { session?: string } };
          const src = join(exp.sessions, `${piece}.holo.json`);
          if (existsSync(src) && cues.from?.session && cues.from.session !== sha256(readFileSync(src)))
            notes.push(`${piece}: its built music is older than its song: build again`);
        } catch {
          // a cues file of another shape
        }
      }
    }
  }
  return { problems, notes };
}

/**
 * `holo experience pull`: the remote's new music in .holo/, moving forward only (when both sides have
 * new music it stops and changes nothing), and which songs changed. 0 when it's up to date after.
 */
export function pullMusic(root: string, log: Log): number {
  const holo = holoRepo(root);
  if (!holo) throw new Error(`${root} has no ${PRIVATE_DIR}/ history`);
  if (git(holo, ['status', '--porcelain']).out)
    throw new Error(`${PRIVATE_DIR}/ has changes not committed: commit them (or send again) before pulling`);
  const before = git(holo, ['rev-parse', 'HEAD']).out;
  const f = git(holo, ['fetch', '-q']);
  if (!f.ok) throw new Error(`Couldn't fetch: ${f.err}`);
  const m = git(holo, ['merge', '--ff-only', '-q', '@{u}']);
  if (!m.ok) {
    log(
      "Both this computer and the remote have new music, so it can't simply move forward: merge them in " +
        `${holo} with git (git merge @{u}, then resolve each song), or keep one side. Nothing was changed.`,
    );
    return 1;
  }
  const manifest = readManifest(root);
  if (manifest.lfs) git(holo, ['lfs', 'pull']);
  const after = git(holo, ['rev-parse', 'HEAD']).out;
  if (after === before) {
    log('Already up to date.');
    return 0;
  }
  // a push that waited for this pull can go on
  rmSync(pausedFile(holo), { force: true });
  const pieces = changedPieces(holo, before, after);
  log(`Brought in ${git(holo, ['rev-list', '--count', `${before}..${after}`]).out} commit(s).`);
  if (pieces.length)
    log(`Songs that changed: ${pieces.join(', ')}. Open them again in the studio: holo pull ${manifest.name} PIECE`);
  return 0;
}

/** A piece's song file, its recordings and its built music, where a project keeps them. */
function pieceFiles(root: string, piece: string) {
  const exp = openExperience(root);
  const src = join(exp.sessions, `${piece}.holo.json`);
  if (!existsSync(src)) throw new Error(`No song ${piece} in ${relative(root, exp.sessions)}`);
  return {
    exp,
    src,
    audio: join(exp.sessions, `${piece}.audio`),
    built: [join(exp.out, `${piece}.wav`), join(exp.out, `${piece}.flac`), join(exp.out, `${piece}.cues.json`)],
  };
}

/** A piece renamed in its project (its song, recordings and built music), as one commit. */
export function renamePiece(root: string, piece: string, to: string | undefined, log: Log): string | null {
  const { exp, src, audio, built } = pieceFiles(root, piece);
  if (!to || !NAME.test(to)) throw new Error('A piece is named with lower case letters, digits, - and _');
  if (existsSync(join(exp.sessions, `${to}.holo.json`))) throw new Error(`There's a song ${to} already`);
  renameSync(src, join(exp.sessions, `${to}.holo.json`));
  if (existsSync(audio)) renameSync(audio, join(exp.sessions, `${to}.audio`));
  for (const f of built) if (existsSync(f)) renameSync(f, f.replace(`${sep}${piece}.`, `${sep}${to}.`));
  const sha = commitMusic(root, `rename ${piece} to ${to}`, log);
  log(`Renamed ${piece} to ${to}${sha ? ` (${sha.slice(0, 7)})` : ''}.`);
  return sha;
}

/** A piece removed from its project (its song, recordings and built music), as one commit. */
export function removePiece(root: string, piece: string, log: Log): string | null {
  const { exp } = pieceFiles(root, piece);
  // (as every route takes a piece out: the studio's, through a runner or a link, too)
  removePieceFiles({ sessions: exp.sessions, piece, out: exp.out });
  const sha = commitMusic(root, `remove ${piece}`, log);
  log(`Removed ${piece}${sha ? ` (${sha.slice(0, 7)})` : ''}.`);
  return sha;
}

/** `holo experience …`: a private project's music and its history. */
export async function experienceCommand(
  sub: string | undefined,
  words: string[],
  flag: (k: string) => string | undefined,
  has: (k: string) => boolean,
  log: Log,
  helpers: {
    makePrivate: (dir: string, opts: { remote?: string; author?: string; noTrace?: boolean }) => Promise<void>;
  },
): Promise<number> {
  const at = flag('root') ?? '.';
  switch (sub) {
    case 'check': {
      const root = findRoot(at);
      const { problems, notes } = privateProblems(root);
      const m = readManifest(root);
      log(`${m.title} (${m.name}): ${m.layout === 'private' ? 'private' : 'public'} music`);
      for (const n of notes) log(`  ${n}`);
      for (const p of problems) log(`  ✗ ${p}`);
      // and what its own engine says of its songs
      const engine = m.engine ? join(root, m.engine.file) : null;
      if (engine && existsSync(engine)) {
        try {
          execFileSync(process.execPath, [engine, 'check', '--root', root, '--any-node'], { stdio: 'inherit' });
        } catch {
          // it said what's wrong
        }
      }
      if (!problems.length) log('  nothing would let its sources out');
      return problems.length ? 1 : 0;
    }
    case 'log': {
      const root = findRoot(at);
      const holo = holoRepo(root);
      if (!holo) throw new Error(`${root} has no ${PRIVATE_DIR}/ history`);
      const r = git(holo, ['log', `-${flag('n') ?? '30'}`, '--format=%h  %ad  %s', '--date=relative']);
      log(r.out || 'No commits yet.');
      return 0;
    }
    case 'push': {
      const root = findRoot(at);
      return push(root, log) ? 0 : 1;
    }
    case 'pull':
      return pullMusic(findRoot(at), log);
    case 'restore': {
      const root = findRoot(at);
      const [piece] = words;
      const commit = flag('at');
      if (!piece || !commit || !NAME.test(piece)) throw new Error('holo experience restore PIECE --at COMMIT');
      const holo = holoRepo(root);
      if (!holo) throw new Error(`${root} has no ${PRIVATE_DIR}/ history`);
      const file = `sessions/${piece}.holo.json`;
      const old = git(holo, ['show', `${commit}:${file}`]);
      if (!old.ok) throw new Error(`${piece} isn't in ${commit}: ${old.err}`);
      writeFileSync(join(holo, file), `${old.out}\n`);
      // its recordings as they were then (the ones it plays)
      git(holo, ['checkout', commit, '--', `sessions/${piece}.audio`]);
      const short = git(holo, ['rev-parse', '--short', commit]).out;
      const sha = commitMusic(root, `restore ${piece} as it was at ${short}`, log);
      log(
        `${piece} is as it was at ${short}${sha ? `, as a new commit (${sha.slice(0, 7)})` : ''}. Open it in the studio: holo pull ${readManifest(root).name} ${piece}`,
      );
      return 0;
    }
    case 'rename':
    case 'remove': {
      const root = findRoot(at);
      // (in the order it always said them: a project it can't read, then how to ask, then a missing song)
      openExperience(root);
      const [piece, to] = words;
      if (!piece || !NAME.test(piece)) throw new Error(`holo experience ${sub} PIECE${sub === 'rename' ? ' NEW' : ''}`);
      pieceFiles(root, piece);
      if (sub === 'remove') {
        if (!has('confirm')) throw new Error(`This removes ${piece}'s song, recordings and built music: add --confirm`);
        removePiece(root, piece, log);
      } else {
        renamePiece(root, piece, to, log);
        log('A song open in the studio still says its old name: open it again with holo pull.');
      }
      return 0;
    }
    case 'clone': {
      const [url] = words;
      if (!url) throw new Error('holo experience clone URL   (in the project, its private music repository)');
      const root = resolve(at);
      if (existsSync(join(root, PRIVATE_DIR))) throw new Error(`${root} has a ${PRIVATE_DIR}/ already`);
      if (!hasGit()) throw new Error('Cloning the music needs git');
      // the ignore before the clone: nothing of it may be taken into the project's repository
      const noTrace = has('no-trace');
      ignorePrivate(root, noTrace, log);
      const r = git(root, ['clone', '-q', url, PRIVATE_DIR]);
      if (!r.ok) throw new Error(`Couldn't clone: ${r.err}`);
      const m = readManifest(root);
      if (m.trace === false && !noTrace) {
        // the project keeps .holo/ out of sight: its ignore belongs in .git/info/exclude
        log('This project keeps .holo/ out of sight: move its line from .gitignore to .git/info/exclude.');
      }
      if (m.lfs) {
        if (!hasLfs(root))
          log(
            `Its recordings are in Git LFS, which isn't installed here: install it, then git -C ${PRIVATE_DIR} lfs pull`,
          );
        else git(join(root, PRIVATE_DIR), ['lfs', 'pull']);
      }
      log(`The music of ${m.title} is in ${join(root, PRIVATE_DIR)}.`);
      const { problems, notes } = privateProblems(root);
      for (const n of notes) log(`  ${n}`);
      for (const p of problems) log(`  ✗ ${p}`);
      return problems.length ? 1 : 0;
    }
    case 'private': {
      await helpers.makePrivate(at, {
        ...(flag('remote') ? { remote: flag('remote') } : {}),
        ...(flag('author') ? { author: flag('author') } : {}),
        noTrace: has('no-trace'),
      });
      return 0;
    }
    default:
      log(EXPERIENCE_HELP);
      return sub ? 1 : 0;
  }
}

export const EXPERIENCE_HELP = `holo experience: a project's music, its sources private in .holo/

  holo experience check              what would let its sources out, what isn't pushed, what's stale
  holo experience log [-n 30]        its music's history
  holo experience push               .holo/ to its remote (its recordings in LFS first)
  holo experience pull               the remote's new music (moving forward only), and which songs changed
  holo experience restore PIECE --at COMMIT   a song as it was, as a new commit
  holo experience rename PIECE NEW | remove PIECE --confirm
  holo experience clone URL [--no-trace]      the music's private repository into this project's .holo/
  holo experience private [--remote URL]      a project set up the old way, its music made private

  --root DIR   the project (else the one around this folder)`;

function must(r: GitResult, what: string): void {
  if (!r.ok) throw new Error(`${what}: ${r.err || r.out}`);
}
