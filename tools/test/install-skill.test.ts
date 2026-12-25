/**
 * The `holo` command `pnpm skill:install` writes (tools/install-skill.mjs), for a made-up checkout and HOME:
 * it hands its arguments on as they are, keeps what Node compiles in the checkout's node_modules without
 * telling the programs it starts, and still works at a commit from before it did.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = join(import.meta.dirname, '..', '..');
const work = realpathSync(mkdtempSync(join(tmpdir(), 'holo-skill-test-')));
afterAll(() => rmSync(work, { recursive: true, force: true }));

// (a shell script: there's none of it on Windows)
describe.skipIf(process.platform === 'win32')('the holo command of a checkout', () => {
  const repo = join(work, 'my é checkout');
  const home = join(work, 'home');
  const { NODE_COMPILE_CACHE: _, NODE_DISABLE_COMPILE_CACHE: __, ...env } = { ...process.env, HOME: home };
  const run = (file: string, ...args: string[]) => spawnSync(file, args, { env, encoding: 'utf8', timeout: 60_000 });
  const holo = (...args: string[]) => {
    const r = run(join(home, '.local', 'bin', 'holo'), ...args);
    expect(r.stderr).toBe('');
    return { status: r.status, ...(JSON.parse(r.stdout) as { args: string[]; kept: boolean; child: string }) };
  };

  it('keeps what Node compiles, and works without what does that', () => {
    for (const f of ['tools/install-skill.mjs', 'tools/holo-preload.cjs', 'packages/host/src/compiled.cjs']) {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      copyFileSync(join(REPO, f), join(repo, f));
    }
    writeFileSync(join(repo, 'packages/host/package.json'), JSON.stringify({ version: '1.0.0' }));
    mkdirSync(join(repo, 'node_modules'));
    mkdirSync(join(repo, 'packages/cli/src'), { recursive: true });
    writeFileSync(
      join(repo, 'packages/cli/src/main.ts'),
      `import { spawnSync } from 'node:child_process';
import { getCompileCacheDir } from 'node:module';
const child: string = spawnSync(process.execPath, ['-p', 'String(process.env.NODE_COMPILE_CACHE)'], { encoding: 'utf8' }).stdout;
console.log(JSON.stringify({ args: process.argv.slice(2), kept: !!getCompileCacheDir(), child: child.trim() }));
process.exit(3);
`,
    );
    expect(run(process.execPath, join(repo, 'tools/install-skill.mjs')).stderr).toBe('');

    const args = ['write', '--at', '14.3', 'D5:1 "B5"', '', '$HOME', '--require', '*'];
    const said = { status: 3, args, child: 'undefined' };
    expect(holo(...args)).toEqual({ ...said, kept: true });
    const kept = readdirSync(join(repo, 'node_modules', '.compiled', '1.0.0'), { recursive: true });
    expect(kept.length).toBeGreaterThan(0);
    expect(holo(...args)).toEqual({ ...said, kept: true });
    expect(holo()).toEqual({ ...said, args: [], kept: true });

    // no node_modules to keep it in, then a commit from before any of it
    rmSync(join(repo, 'node_modules'), { recursive: true });
    expect(holo(...args)).toEqual({ ...said, kept: false });
    expect(existsSync(join(repo, 'node_modules'))).toBe(false);
    rmSync(join(repo, 'tools/holo-preload.cjs'));
    rmSync(join(repo, 'packages/host/src/compiled.cjs'));
    expect(holo(...args)).toEqual({ ...said, kept: false });
  }, 60_000);
});
