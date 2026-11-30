/**
 * The loader, from a folder outside the repository, where pnpm's links can't help: HO[LO]'s packages
 * are found through it alone, in the process, in a Worker it starts, and in a child it forks with
 * `preloadFlags()`, as an installed copy runs them. Without it, the same script can't find them.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const LOADER = join(import.meta.dirname, '..', 'src', 'loader.cjs');
const dir = mkdtempSync(join(tmpdir(), 'holo-loader-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

writeFileSync(
  join(dir, 'child.mjs'),
  `const { secondsToTick } = await import('@holo/session');
process.send({ child: typeof secondsToTick });
`,
);
writeFileSync(
  join(dir, 'probe.mjs'),
  `import { fork } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { secondsToTick } from '@holo/session';
import * as engineNode from '@holo/engine/node';
import { preloadFlags } from '@holo/host/node-flags';

const worker = await new Promise((resolve, reject) => {
  const w = new Worker("import('@holo/session').then((m) => require('node:worker_threads').parentPort.postMessage(typeof m.secondsToTick))", { eval: true });
  w.once('message', resolve);
  w.once('error', reject);
});
const child = await new Promise((resolve, reject) => {
  const c = fork(new URL('./child.mjs', import.meta.url), [], { execArgv: [...preloadFlags(), '--disable-warning=ExperimentalWarning'] });
  c.once('message', (m) => { resolve(m.child); c.kill(); });
  c.once('error', reject);
  c.once('exit', (code) => code && reject(new Error('child exited ' + code)));
});
console.log(JSON.stringify({ session: typeof secondsToTick, engineNode: Object.keys(engineNode).length > 0, worker, child }));
`,
);

const run = (flags: string[]) =>
  spawnSync(process.execPath, [...flags, '--disable-warning=ExperimentalWarning', join(dir, 'probe.mjs')], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
  });

describe('finding HO[LO]’s packages without links', () => {
  it('resolves them through the loader, in the process, a Worker and a forked child', () => {
    const r = run(['--require', LOADER]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({
      session: 'function',
      engineNode: true,
      worker: 'function',
      child: 'function',
    });
  });

  it('can’t find them without it (so the test proves the loader, not a link)', () => {
    const r = run([]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Cannot find package '@holo\/(session|engine|host)'/);
  });
});
