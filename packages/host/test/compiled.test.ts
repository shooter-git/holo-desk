/**
 * What Node compiles of HO[LO], kept between starts (compiled.cjs): the folder it's in, what a child is told of
 * it, and programs that keep it, as an installed copy's, a checkout's `holo` command's and the server's own
 * children do. Whatever is wrong with it, a program runs and prints as it would without.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { compiledFolder } from '../src/compiled.cjs';
import { compiledEnv } from '../src/node-flags.ts';
import { cleanUp, tempDir, win } from './made-up.ts';

const SRC = join(import.meta.dirname, '..', 'src');
const { version } = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as { version: string };
const LOADER = Symbol.for('holo.loader');
const global = globalThis as Record<symbol, unknown>;
afterEach(() => {
  delete global[LOADER];
});
afterAll(cleanUp);

/** The files kept under a folder (none: it isn't there). */
const kept = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
    : [];

describe('the folder it’s kept in', () => {
  it('is this user’s alone, named by HO[LO]’s version, and the same the next time', () => {
    const parent = tempDir('holo compiled é ');
    const folder = compiledFolder(parent) as string;
    expect(folder).toBe(join(parent, '.compiled', version));
    if (!win) for (const d of [folder, join(folder, '..')]) expect(statSync(d).mode & 0o777).toBe(0o700);
    writeFileSync(join(folder, 'kept'), '');
    // (opened to others since: closed again)
    if (!win) chmodSync(folder, 0o777);
    expect(compiledFolder(parent)).toBe(folder);
    if (!win) expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder)).toEqual(['kept']);
  });

  it('takes the place of other versions’', () => {
    const parent = tempDir('holo-compiled-');
    mkdirSync(join(parent, '.compiled', '0.1.0', 'v24'), { recursive: true });
    writeFileSync(join(parent, '.compiled', '0.1.0', 'v24', 'x'), '');
    mkdirSync(join(parent, 'data'));
    compiledFolder(parent);
    expect(readdirSync(join(parent, '.compiled'))).toEqual([version]);
    expect(existsSync(join(parent, 'data'))).toBe(true);
  });

  it('is none where there can’t be one: nothing is said, and nothing made elsewhere', () => {
    const parent = tempDir('holo-compiled-');
    // not a whole path ('.' is there on every system; Windows has no relative path to another drive), or not there
    expect(compiledFolder('.')).toBeUndefined();
    expect(existsSync('.compiled')).toBe(false);
    expect(compiledFolder('')).toBeUndefined();
    expect(compiledFolder(join(parent, 'nowhere'))).toBeUndefined();
    expect(readdirSync(parent)).toEqual([]);
    // a file in the way
    writeFileSync(join(parent, '.compiled'), 'mine');
    expect(compiledFolder(parent)).toBeUndefined();
    expect(readFileSync(join(parent, '.compiled'), 'utf8')).toBe('mine');
    if (win) return;
    // a link, even to a folder of the user's: what's run from there might be anyone's
    const other = tempDir('holo-compiled-');
    symlinkSync(parent, join(other, '.compiled'));
    expect(compiledFolder(other)).toBeUndefined();
    // a folder that can't be written (root can, whatever its mode)
    if (process.getuid?.() === 0) return;
    const shut = tempDir('holo-compiled-');
    chmodSync(shut, 0o500);
    expect(compiledFolder(shut)).toBeUndefined();
    chmodSync(shut, 0o700);
  });
});

describe('what a child of HO[LO]’s is told of it', () => {
  it('is the folder, unless Node’s own variables are set or an installed copy’s loader sees to it', () => {
    const parent = tempDir('holo-compiled-');
    expect(compiledEnv(parent, { NODE_COMPILE_CACHE: '/mine' })).toEqual({});
    expect(compiledEnv(parent, { NODE_DISABLE_COMPILE_CACHE: '1' })).toEqual({});
    global[LOADER] = '/h/loader.cjs';
    expect(compiledEnv(parent, {})).toEqual({});
    expect(readdirSync(parent)).toEqual([]);
    delete global[LOADER];
    expect(compiledEnv(parent, {})).toEqual({ NODE_COMPILE_CACHE: join(parent, '.compiled', version) });
    expect(compiledEnv(join(parent, 'nowhere'), {})).toEqual({});
  });
});

/** The environment without Node's own variables for it, however these tests are run. */
const env = (more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
  const { NODE_COMPILE_CACHE: _, NODE_DISABLE_COMPILE_CACHE: __, ...rest } = process.env;
  return { ...rest, ...more };
};

/** A program of two TypeScript files, one read by a Worker too, that says where what it compiles is kept. */
function program(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'words.ts'), "export const words: string = 'first';\n");
  writeFileSync(
    join(dir, 'main.ts'),
    `import { getCompileCacheDir } from 'node:module';
import { Worker } from 'node:worker_threads';
import { words } from './words.ts';
const inWorker: string = await new Promise((said) =>
  new Worker(new URL('./worker.ts', import.meta.url)).once('message', said));
process.stdout.write(JSON.stringify({ words, inWorker, kept: getCompileCacheDir() ?? null, passedOn: process.env.NODE_COMPILE_CACHE ?? null }));
`,
  );
  writeFileSync(
    join(dir, 'worker.ts'),
    `import { getCompileCacheDir } from 'node:module';
import { parentPort } from 'node:worker_threads';
import { words } from './words.ts';
parentPort?.postMessage(words + (getCompileCacheDir() ? ', kept' : ''));
`,
  );
  return join(dir, 'main.ts');
}

const run = (args: string[], more: NodeJS.ProcessEnv = {}) => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], {
    env: env(more),
    encoding: 'utf8',
    timeout: 60_000,
  });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  return JSON.parse(r.stdout) as { words: string; inWorker: string; kept: string | null; passedOn: string | null };
};

describe('an installed copy', () => {
  /** A version's folder, as one is laid out, with the loader and a program in it. */
  function version1(home: string, folder = join('versions', '1.0.0')) {
    const root = join(home, folder);
    const host = join(root, 'packages', 'host');
    mkdirSync(join(host, 'src'), { recursive: true });
    for (const f of ['loader.cjs', 'compiled.cjs']) copyFileSync(join(SRC, f), join(host, 'src', f));
    writeFileSync(join(host, 'package.json'), JSON.stringify({ name: '@holo/host', version: '1.0.0', exports: {} }));
    return { root, args: ['--require', join(host, 'src', 'loader.cjs'), program(join(root, 'app'))] };
  }

  it('keeps it in its version’s own folder, whatever that’s called, its Workers’ too, and hands no program it on', () => {
    const { root, args } = version1(join(tempDir('holo-installed-'), 'HO LO é 音'));
    const first = run(args);
    expect(first).toMatchObject({ words: 'first', inWorker: 'first, kept', passedOn: null });
    expect(
      relative(root, first.kept ?? '')
        .split(/[\\/]/)
        .slice(0, 2),
    ).toEqual(['.compiled', '1.0.0']);
    // (main.ts, words.ts and worker.ts at least)
    const files = kept(join(root, '.compiled'));
    expect(files.length).toBeGreaterThanOrEqual(3);
    expect(run(args)).toEqual(first);
    // an edited file is read afresh, by both
    writeFileSync(join(root, 'app', 'words.ts'), "export const words: string = 'other';\n");
    expect(run(args)).toEqual({ ...first, words: 'other', inWorker: 'other, kept' });
    // of the same size and time as before: it's the text that counts
    const { atime, mtime } = statSync(join(root, 'app', 'words.ts'));
    writeFileSync(join(root, 'app', 'words.ts'), "export const words: string = 'third';\n");
    utimesSync(join(root, 'app', 'words.ts'), atime, mtime);
    expect(run(args)).toEqual({ ...first, words: 'third', inWorker: 'third, kept' });
  }, 120_000);

  it('starts as it would without where it can’t be kept, or Node’s own variables say', () => {
    const home = tempDir('holo-installed-');
    const { root, args } = version1(home);
    writeFileSync(join(root, '.compiled'), 'in the way');
    const without = { words: 'first', inWorker: 'first', kept: null, passedOn: null };
    expect(run(args)).toEqual(without);
    const other = version1(join(home, 'other'));
    expect(run(other.args, { NODE_DISABLE_COMPILE_CACHE: '1' })).toEqual(without);
    const mine = join(home, 'mine');
    expect(run(other.args, { NODE_COMPILE_CACHE: mine }).kept?.startsWith(mine)).toBe(true);
    expect(existsSync(join(other.root, '.compiled'))).toBe(false);
    // what's kept there spoiled: compiled again
    expect(run(other.args)).toMatchObject({ words: 'first', inWorker: 'first, kept' });
    const compiled = join(other.root, '.compiled', '1.0.0');
    for (const dir of readdirSync(compiled))
      for (const f of readdirSync(join(compiled, dir))) writeFileSync(join(compiled, dir, f), 'spoiled');
    expect(run(other.args)).toMatchObject({ words: 'first', inWorker: 'first, kept' });
  }, 120_000);

  it('is the only one that does: HO[LO]’s folder run from elsewhere keeps nothing', () => {
    const { root, args } = version1(tempDir('holo-installed-'), 'bundle');
    expect(run(args)).toEqual({ words: 'first', inWorker: 'first', kept: null, passedOn: null });
    expect(existsSync(join(root, '.compiled'))).toBe(false);
  }, 60_000);

  it('may have several programs starting at once', async () => {
    const { root, args } = version1(tempDir('holo-installed-'));
    const said = await Promise.all(
      Array.from(
        { length: 4 },
        () =>
          new Promise<string>((done, fail) => {
            const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { env: env() });
            let out = '';
            c.stdout.on('data', (d) => {
              out += d;
            });
            c.stderr.on('data', (d) => {
              out += d;
            });
            c.on('error', fail);
            c.on('close', () => done(out));
          }),
      ),
    );
    for (const s of said) expect(JSON.parse(s)).toMatchObject({ words: 'first', inWorker: 'first, kept' });
    expect(kept(join(root, '.compiled')).length).toBeGreaterThanOrEqual(3);
  }, 60_000);
});

// (Windows has no signals: a program ended there is always ended so)
describe('a program ended by a signal', () => {
  it('keeps what it had compiled when it says so in time (flushCompiled), busy from then on or not', async () => {
    const dir = tempDir('holo-compiled-');
    const flags = JSON.stringify(pathToFileURL(join(SRC, 'node-flags.ts')).href);
    program(dir);
    const ended = async (name: string, flush: string) => {
      const file = join(dir, `${name}.ts`);
      writeFileSync(
        file,
        // (as a render on one thread can be: not a turn of its loop between its start and its end)
        `import { writeSync } from 'node:fs';
import { flushCompiled } from ${flags};
import { words } from './words.ts';
${flush}
writeSync(1, words as string);
for (;;);
`,
      );
      const parent = join(dir, name);
      mkdirSync(parent);
      const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', file], {
        env: env(compiledEnv(parent, {})),
      });
      await new Promise((said) => c.stdout.once('data', said));
      c.kill('SIGKILL');
      await new Promise((gone) => c.once('close', gone));
      return kept(join(parent, '.compiled')).length;
    };
    expect(await ended('silent', '')).toBe(0);
    expect(await ended('flushed', 'flushCompiled();')).toBeGreaterThanOrEqual(3);
  }, 60_000);
});
