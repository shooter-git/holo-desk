import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type ExperienceManifest, manifestFile, readManifest, readState, sha256, writeManifest } from '@holo/music';
import { newProject, newRegion, newTrack, PPQ } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { init, makePrivate, updateEngine } from '../src/experience.ts';
import { commitMusic, experienceCommand, git, privateProblems } from '../src/private-music.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const work = mkdtempSync(join(tmpdir(), 'holo-private-cli-'));
const AUTHOR = 'Test Writer <test@example.com>';
// git here knows no one: commits name the author they're told, never a real address
const savedEnv = { ...process.env };
beforeAll(() => {
  const empty = join(work, 'gitconfig');
  writeFileSync(empty, '');
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
});
afterAll(() => {
  process.env = savedEnv;
  rmSync(work, { recursive: true, force: true });
});

const sh = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  }).trim();

/** An experience's folder: a git repository with one commit. */
function experience(name: string): string {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'main.js'), 'console.log("an app")\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', 'the app');
  return dir;
}

/** A song of one synth note, which builds with no samples. */
function synthSong(title: string): string {
  const p = newProject(title);
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }, '#fff');
  pad.regions = [{ ...newRegion(0, PPQ * 4, ''), notes: [{ t: 0, d: PPQ * 2, p: 57, v: 90 }] }];
  p.tracks = [pad];
  return JSON.stringify(p);
}

const lines: string[] = [];
const log = (l: string) => lines.push(l);

describe('holo init: a private project', () => {
  it('ignores .holo/ first, keeps the sources in a repository of their own, and gives the experience only the music', async () => {
    const dir = experience('salt-pans');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('/.holo/\n');
    expect(git(dir, ['check-ignore', '-q', '.holo/holo.creation.json']).ok).toBe(true);
    expect(manifestFile(dir)).toBe(join(dir, '.holo/holo.creation.json'));
    const m = readManifest(dir);
    expect(m).toMatchObject({
      layout: 'private',
      name: 'salt-pans',
      sessions: '.holo/sessions',
      build: {
        out: 'assets/music',
        format: 'wav24',
        state: '.holo/build-state.json',
        cues: true,
        loopPoints: true,
        readme: true,
      },
    });
    expect(m.id).toMatch(/^exp_[0-9a-f]{16}$/);
    expect(m.engine?.file).toBe('.holo/engine/holo-music.mjs');
    expect(existsSync(join(dir, '.holo/engine/holo-music.mjs'))).toBe(true);
    expect(existsSync(join(dir, 'assets/music/README.md'))).toBe(true);
    expect(readFileSync(join(dir, 'assets/music/README.md'), 'utf8')).not.toMatch(/HO\[LO\]|holo/i);
    // its own repository, one commit, by the author it was told
    expect(sh(join(dir, '.holo'), 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(sh(join(dir, '.holo'), 'log', '-1', '--format=%an <%ae>')).toBe(AUTHOR);
    // the experience's repository sees none of it, and gets no music script
    expect(sh(dir, 'status', '--porcelain')).not.toMatch(/\.holo/);
    expect(existsSync(join(dir, 'package.json'))).toBe(false);
    expect(privateProblems(dir).problems).toEqual([]);
  }, 60_000);

  it('builds FLACs when set up so: its cues say where a loop is, as a FLAC has no loop points', async () => {
    const dir = experience('flac-flats');
    await expect(init(REPO, dir, { private: true, author: AUTHOR, noLfs: true, format: 'mp3' }, log)).rejects.toThrow(
      /--format is wav24 \(24-bit PCM\), wav \(32-bit float\) or flac24 \(24-bit FLAC\)/,
    );
    expect(existsSync(join(dir, '.holo'))).toBe(false);
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true, format: 'flac24' }, log);
    expect(readManifest(dir).build).toMatchObject({ format: 'flac24', cues: true, loopPoints: false });
  }, 60_000);

  it('can leave no trace of .holo/ in the project at all', async () => {
    const dir = experience('hidden-cove');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true, noTrace: true }, log);
    expect(existsSync(join(dir, '.gitignore'))).toBe(false);
    expect(readFileSync(join(dir, '.git/info/exclude'), 'utf8')).toContain('/.holo/');
    expect(git(dir, ['check-ignore', '-q', '.holo/holo.creation.json']).ok).toBe(true);
    expect(readManifest(dir).trace).toBe(false);
  }, 60_000);

  it("won't start without knowing who commits, and writes nothing then", async () => {
    const dir = experience('nobody');
    await expect(init(REPO, dir, { private: true, noLfs: true }, log)).rejects.toThrow(/doesn't know who you are/);
    expect(existsSync(join(dir, '.holo'))).toBe(false);
    expect(existsSync(join(dir, '.gitignore'))).toBe(false);
  });

  it('keeps the old layout with --public, and is private when neither is said', async () => {
    const dir = experience('open-music');
    await init(REPO, dir, { public: true }, log);
    expect(existsSync(join(dir, 'holo.creation.json'))).toBe(true);
    expect(existsSync(join(dir, '.holo'))).toBe(false);
    expect(readManifest(dir).layout).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts.music).toBe(
      'node music/holo/holo-music.mjs build',
    );
    // without either, private
    const plain = experience('plain-music');
    await init(REPO, plain, { author: AUTHOR, noLfs: true }, log);
    expect(existsSync(join(plain, '.holo/holo.creation.json'))).toBe(true);
    expect(existsSync(join(plain, 'holo.creation.json'))).toBe(false);
    await expect(init(REPO, experience('both'), { private: true, public: true }, log)).rejects.toThrow(/not both/);
  }, 60_000);
});

describe('holo update-engine', () => {
  it('refuses to go back to an older engine unless told', async () => {
    const dir = experience('ahead');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    const file = join(dir, '.holo/holo.creation.json');
    const m = JSON.parse(readFileSync(file, 'utf8'));
    m.engine.date = '2099-01-01T00:00:00.000Z';
    writeFileSync(file, JSON.stringify(m));
    await expect(updateEngine(REPO, dir, {}, log)).rejects.toThrow(/pinned to a newer engine.*--older/);
    await expect(updateEngine(REPO, dir, { older: true }, log)).resolves.toBeUndefined();
  }, 60_000);

  it('builds every song with the new engine, rendering with the old one only those changed since their build', async () => {
    const dir = experience('estuary');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    const holo = join(dir, '.holo');
    for (const piece of ['calm', 'storm', 'theme'])
      writeFileSync(join(holo, `sessions/${piece}.holo.json`), synthSong(piece));
    // the engine it has made another one: the same code under another fingerprint
    const m = readManifest(dir);
    const engine = m.engine as NonNullable<ExperienceManifest['engine']>;
    const renderer = join(dir, engine.file);
    const another = 'a'.repeat(64);
    writeFileSync(renderer, readFileSync(renderer, 'utf8').replaceAll(engine.source, another));
    writeManifest(dir, {
      ...m,
      engine: { ...engine, source: another, sha256: sha256(readFileSync(renderer)), date: '2026-01-01T00:00:00.000Z' },
    });
    execFileSync(process.execPath, [renderer, 'build', '--root', dir], { stdio: 'ignore' });
    writeFileSync(join(holo, 'sessions/storm.holo.json'), synthSong('Storm, changed'));
    commitMusic(dir, 'three songs', log);
    // (a temporary folder of its own, to see that nothing is left in it)
    const temporary = join(work, 'temporary');
    mkdirSync(temporary);
    Object.assign(process.env, { TMPDIR: temporary, TEMP: temporary, TMP: temporary });
    lines.length = 0;
    await updateEngine(REPO, dir, { jobs: 2 }, log);
    const said = lines.join('\n');
    expect(said).toMatch(/Rendering 1 song with the old engine, to compare; the last build of 2 more is as it is now/);
    expect(said).toMatch(/storm: rendered \(1 of 1\)/);
    for (const piece of ['calm', 'storm', 'theme']) expect(said).toContain(`  ${piece}: identical, sample for sample`);
    expect(readManifest(dir).engine?.source).toBe(engine.source);
    const built = readState(join(holo, 'build-state.json')).songs;
    expect(Object.keys(built)).toEqual(['calm', 'storm', 'theme']);
    for (const b of Object.values(built)) expect(b.engine).toBe(engine.source);
    expect(sh(holo, 'log', '-1', '--format=%s')).toMatch(/^HO\[LO\]: engine .* pinned; 3 song\(s\) built again$/);
    expect(sh(holo, 'status', '--porcelain')).toBe('');

    // every song changed since: all of them with the old engine, side by side
    writeFileSync(renderer, readFileSync(renderer, 'utf8').replaceAll(engine.source, another));
    const now = readManifest(dir);
    writeManifest(dir, {
      ...now,
      engine: {
        ...(now.engine as NonNullable<ExperienceManifest['engine']>),
        source: another,
        sha256: sha256(readFileSync(renderer)),
      },
    });
    lines.length = 0;
    await updateEngine(REPO, dir, { jobs: 2 }, log);
    expect(lines.join('\n')).toMatch(/Rendering 3 songs with the old engine, to compare \(2 at once\)…/);
    expect(lines.filter((l) => l.endsWith(': identical, sample for sample'))).toHaveLength(3);
    expect(readdirSync(temporary).filter((f) => f.startsWith('holo-update-'))).toEqual([]);
    for (const k of ['TMPDIR', 'TEMP', 'TMP']) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }, 180_000);
});

describe("a private project's history", () => {
  it('commits what changed, as one commit, with no hook of its own allowed to run', async () => {
    const dir = experience('tidal-flats');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    const holo = join(dir, '.holo');
    // a hook that would refuse every commit: it never runs
    writeFileSync(join(holo, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(holo, '.git/hooks/pre-commit'), 0o755);
    sh(holo, 'config', 'user.name', 'Test Writer');
    sh(holo, 'config', 'user.email', 'test@example.com');
    expect(commitMusic(dir, 'nothing', log)).toBeNull();
    writeFileSync(join(holo, 'sessions/theme.holo.json'), synthSong('Theme'));
    const sha = commitMusic(dir, 'send theme', log);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(sh(holo, 'log', '-1', '--format=%s')).toBe('HO[LO]: send theme');
    expect(commitMusic(dir, 'again', log)).toBeNull();
  }, 60_000);

  it("commits every later change as --author says, where git knows no one, without touching the project's git", async () => {
    const dir = experience('mudflats');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    const holo = join(dir, '.holo');
    // (no user.name or user.email set by hand: git here knows no one)
    writeFileSync(join(holo, 'sessions/theme.holo.json'), synthSong('Theme'));
    lines.length = 0;
    expect(commitMusic(dir, 'send theme', log)).toMatch(/^[0-9a-f]{40}$/);
    expect(lines.join('\n')).not.toContain('not committed');
    expect(git(holo, ['log', '--format=%an <%ae>|%s']).out.split('\n')).toEqual([
      `${AUTHOR}|HO[LO]: send theme`,
      `${AUTHOR}|HO[LO]: set up the music of Mudflats`,
    ]);
    // kept in .holo/'s own git config, never in the project's
    expect(git(dir, ['config', '--local', '--get', 'user.email']).ok).toBe(false);
  }, 60_000);

  it('renames, removes and restores songs as commits, and pulls only forward', async () => {
    const dir = experience('reef');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    const holo = join(dir, '.holo');
    sh(holo, 'config', 'user.name', 'Test Writer');
    sh(holo, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(holo, 'sessions/theme.holo.json'), synthSong('Theme'));
    commitMusic(dir, 'send theme', log);
    const first = sh(holo, 'rev-parse', 'HEAD');
    const run = (sub: string, words: string[], flags: Record<string, string | true> = {}) =>
      experienceCommand(
        sub,
        words,
        (k) => (typeof flags[k] === 'string' ? (flags[k] as string) : k === 'root' ? dir : undefined),
        (k) => k in flags,
        log,
        { makePrivate: async () => undefined },
      );
    expect(await run('rename', ['theme', 'main-theme'])).toBe(0);
    expect(existsSync(join(holo, 'sessions/main-theme.holo.json'))).toBe(true);
    await expect(run('remove', ['main-theme'])).rejects.toThrow(/--confirm/);
    expect(await run('remove', ['main-theme'], { confirm: true })).toBe(0);
    expect(existsSync(join(holo, 'sessions/main-theme.holo.json'))).toBe(false);
    expect(await run('restore', ['theme'], { at: first })).toBe(0);
    expect(readFileSync(join(holo, 'sessions/theme.holo.json'), 'utf8')).toContain('"Theme"');
    expect(sh(holo, 'log', '-1', '--format=%s')).toMatch(/^HO\[LO\]: restore theme as it was at/);

    // a remote, a second computer's copy, and pulling forward only
    const remote = join(work, 'reef-remote.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    sh(holo, 'remote', 'add', 'origin', remote);
    expect(await run('push', [])).toBe(0);
    const other = experience('reef-elsewhere');
    expect(
      await experienceCommand(
        'clone',
        [remote],
        (k) => (k === 'root' ? other : undefined),
        () => false,
        log,
        {
          makePrivate: async () => undefined,
        },
      ),
    ).toBe(0);
    expect(git(other, ['check-ignore', '-q', '.holo/holo.creation.json']).ok).toBe(true);
    // new music on the first computer, pulled on the second
    writeFileSync(join(holo, 'sessions/storm.holo.json'), synthSong('Storm'));
    commitMusic(dir, 'send storm', log);
    expect(await run('push', [])).toBe(0);
    lines.length = 0;
    const pull = (root: string) =>
      experienceCommand(
        'pull',
        [],
        (k) => (k === 'root' ? root : undefined),
        () => false,
        log,
        {
          makePrivate: async () => undefined,
        },
      );
    expect(await pull(other)).toBe(0);
    expect(lines.join('\n')).toMatch(/Songs that changed: storm/);
    // both sides moving: it stops and changes nothing
    const otherHolo = join(other, '.holo');
    sh(otherHolo, 'config', 'user.name', 'Test Writer');
    sh(otherHolo, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(otherHolo, 'sessions/calm.holo.json'), synthSong('Calm'));
    commitMusic(other, 'send calm', log);
    writeFileSync(join(holo, 'sessions/wind.holo.json'), synthSong('Wind'));
    commitMusic(dir, 'send wind', log);
    expect(await run('push', [])).toBe(0);
    const before = sh(otherHolo, 'rev-parse', 'HEAD');
    expect(await pull(other)).toBe(1);
    expect(sh(otherHolo, 'rev-parse', 'HEAD')).toBe(before);
  }, 120_000);
});

describe('holo experience check', () => {
  it('says what would let the sources out', async () => {
    const dir = experience('harbour');
    await init(REPO, dir, { private: true, author: AUTHOR, noLfs: true }, log);
    expect(privateProblems(dir).problems).toEqual([]);
    writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY . .\n');
    expect(privateProblems(dir).problems.join('\n')).toMatch(/Dockerfile, and no \.holo in \.dockerignore/);
    writeFileSync(join(dir, '.dockerignore'), '.holo\n');
    writeFileSync(join(dir, '.npmignore'), 'test/\n');
    expect(privateProblems(dir).problems.join('\n')).toMatch(/an \.npmignore without \.holo/);
    rmSync(join(dir, '.npmignore'));
    // the ignore line gone: the build's own guard says so too
    writeFileSync(join(dir, '.gitignore'), '');
    expect(privateProblems(dir).problems.join('\n')).toMatch(/isn't ignored by this project's git/);
  }, 60_000);
});

describe('holo experience private', () => {
  it('moves a public project into .holo/, builds it again and prints what to untrack', async () => {
    const dir = experience('lighthouse');
    await init(REPO, dir, { public: true }, log);
    writeFileSync(join(dir, 'music/sessions/beam.holo.json'), synthSong('Beam'));
    const m = readManifest(dir) as ExperienceManifest;
    execFileSync(process.execPath, [join(dir, m.engine?.file ?? ''), 'build', '--root', dir], { stdio: 'pipe' });
    lines.length = 0;
    await makePrivate(REPO, dir, { author: AUTHOR }, log);
    // its later commits are by --author too
    writeFileSync(join(dir, '.holo/sessions/beam.holo.json'), synthSong('Beam, longer'));
    expect(commitMusic(dir, 'send beam', log)).toMatch(/^[0-9a-f]{40}$/);
    expect(git(join(dir, '.holo'), ['log', '-1', '--format=%an <%ae>']).out).toBe(AUTHOR);
    const moved = readManifest(dir);
    expect(moved.layout).toBe('private');
    expect(moved.id).toMatch(/^exp_/);
    expect(existsSync(join(dir, 'holo.creation.json'))).toBe(false);
    expect(existsSync(join(dir, 'music/sessions'))).toBe(false);
    expect(existsSync(join(dir, 'music/holo'))).toBe(false);
    expect(existsSync(join(dir, '.holo/sessions/beam.holo.json'))).toBe(true);
    expect(existsSync(join(dir, 'music/build/beam.wav'))).toBe(true);
    expect(existsSync(join(dir, 'music/build/beam.cues.json'))).toBe(true);
    // HO[LO]'s own script and build ignore are gone; .holo/ is ignored
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts?.music).toBeUndefined();
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).not.toContain('/music/build/');
    expect(git(dir, ['check-ignore', '-q', '.holo/holo.creation.json']).ok).toBe(true);
    const said = lines.join('\n');
    expect(said).toMatch(/beam: (identical|the same)/i);
    expect(said).toContain('git rm -r --cached music/sessions music/holo holo.creation.json');
    expect(said).toMatch(/history/);
  }, 120_000);
});
