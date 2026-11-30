/**
 * The loader, from a folder outside the repository, where pnpm's links can't help: HO[LO]'s packages
 * are found through it alone, by import and by require, in the process, in a Worker it starts, and in a
 * child it forks with `loaderFlags()`, as an installed copy runs them. Without it, the same script can't
 * find them.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = join(import.meta.dirname, '..', '..', '..');
const LOADER = join(REPO, 'packages', 'host', 'src', 'loader.cjs');
const dir = mkdtempSync(join(tmpdir(), 'holo-loader-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

writeFileSync(
  join(dir, 'child.mjs'),
  `const { secondsToTick } = await import('@holo/session');
process.send({ child: typeof secondsToTick, cwd: process.cwd() });
`,
);
writeFileSync(
  join(dir, 'probe.mjs'),
  `import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { secondsToTick } from '@holo/session';
import * as engineNode from '@holo/engine/node';
import { loaderFlags } from '@holo/host/node-flags';

const require = createRequire(import.meta.url);
const worker = await new Promise((resolve, reject) => {
  const w = new Worker("import('@holo/session').then((m) => require('node:worker_threads').parentPort.postMessage(typeof m.secondsToTick))", { eval: true });
  w.once('message', resolve);
  w.once('error', reject);
});
// started in another folder, as the MCP server is (in a job's workspace): the loader goes by its absolute path
const flags = loaderFlags();
const child = await new Promise((resolve, reject) => {
  const c = fork(new URL('./child.mjs', import.meta.url), [], { cwd: ${JSON.stringify(tmpdir())}, execArgv: [...flags, '--disable-warning=ExperimentalWarning'] });
  c.once('message', (m) => { resolve(m.child); c.kill(); });
  c.once('error', reject);
  c.once('exit', (code) => code && reject(new Error('child exited ' + code)));
});
console.log(JSON.stringify({
  session: typeof secondsToTick,
  engineNode: Object.keys(engineNode).length > 0,
  required: typeof require('@holo/session').secondsToTick,
  requireResolved: require.resolve('@holo/engine/node'),
  worker,
  child,
  flags,
}));
`,
);
writeFileSync(
  join(dir, 'exports.mjs'),
  `// every export of every package resolves through the loader to the file it names
const out = {};
for (const spec of JSON.parse(process.argv[2])) out[spec] = import.meta.resolve(spec);
console.log(JSON.stringify(out));
`,
);

const run = (flags: string[], script: string, args: string[] = [], cwd = dir) =>
  spawnSync(process.execPath, [...flags, '--disable-warning=ExperimentalWarning', join(dir, script), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  });

/** Every `@holo/*` package's exports, as specifier → the file URL it names. */
function allExports(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(REPO, 'packages'))) {
    let pkg: { name: string; exports?: Record<string, string> };
    try {
      pkg = JSON.parse(readFileSync(join(REPO, 'packages', name, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    for (const [sub, target] of Object.entries(pkg.exports ?? {})) {
      out[pkg.name + sub.slice(1)] = pathToFileURL(realpathSync(join(REPO, 'packages', name, target))).href;
    }
  }
  return out;
}

describe('finding HO[LO]’s packages without links', () => {
  it('resolves them through the loader: import and require, a Worker, and a child started elsewhere', () => {
    const r = run(['--require', LOADER], 'probe.mjs');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({
      session: 'function',
      engineNode: true,
      required: 'function',
      requireResolved: realpathSync(join(REPO, 'packages', 'engine', 'src', 'node.ts')),
      worker: 'function',
      child: 'function',
      // only the loader, by its absolute path
      flags: ['--require', realpathSync(LOADER)],
    });
  }, 60_000);

  it('passes on its absolute path when started with a relative one, and no other preload', () => {
    const vitestLike = join(dir, 'other-preload.cjs');
    writeFileSync(vitestLike, '');
    // relative to the repository, where it's started; the child then runs in the temp folder
    const r = run(['--require', './packages/host/src/loader.cjs', '--require', vitestLike], 'probe.mjs', [], REPO);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim()).flags).toEqual(['--require', realpathSync(LOADER)]);
  }, 60_000);

  it('maps every export of every package to the file it names', () => {
    const want = allExports();
    expect(Object.keys(want).length).toBeGreaterThan(10);
    const r = run(['--require', LOADER], 'exports.mjs', [JSON.stringify(Object.keys(want))]);
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout.trim())).toEqual(want);
  }, 60_000);

  it('can’t find them without it (so the tests prove the loader, not a link)', () => {
    const r = run([], 'probe.mjs');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Cannot find package '@holo\/(session|engine|host)'/);
  }, 60_000);

  it('fails loudly on an export it can’t map, rather than only on installed copies', () => {
    const tree = join(dir, 'odd');
    mkdirSync(join(tree, 'packages', 'host', 'src'), { recursive: true });
    mkdirSync(join(tree, 'packages', 'odd'), { recursive: true });
    copyFileSync(LOADER, join(tree, 'packages', 'host', 'src', 'loader.cjs'));
    writeFileSync(
      join(tree, 'packages', 'odd', 'package.json'),
      JSON.stringify({ name: '@holo/odd', exports: { '.': { import: './src/index.ts' } } }),
    );
    const r = spawnSync(
      process.execPath,
      ['--require', join(tree, 'packages', 'host', 'src', 'loader.cjs'), '-e', ''],
      {
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`@holo/odd: the loader can't map its export "."`);
  }, 60_000);
});
