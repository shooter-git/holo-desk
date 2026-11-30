/**
 * The bin/ wrappers, run for real in a made-up installed copy (sh here, cmd on Windows): `holo` passes
 * its arguments and holo.env to the current version's CLI; `holo-host` starts the supervisor again on
 * exit 75, puts the old version back when a new one on trial crashes, and ends on 0.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cmdLine } from '../src/os.ts';
import { wrappers } from '../src/wrappers.ts';

const win = process.platform === 'win32';
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A made-up installed copy: Node as `24`, and versions whose supervisor exits with the codes given. */
function install(versions: Record<string, number[]>, current: string): string {
  const home = mkdtempSync(join(tmpdir(), 'holo wrapper ')); // a space in the path, as Windows user folders have
  dirs.push(home);
  mkdirSync(join(home, 'bin'));
  for (const [name, text] of Object.entries(wrappers())) {
    writeFileSync(join(home, 'bin', name), text);
    if (!win) chmodSync(join(home, 'bin', name), 0o755);
  }
  const node = win ? join(home, 'node', '24', 'node.exe') : join(home, 'node', '24', 'bin', 'node');
  mkdirSync(join(node, '..'), { recursive: true });
  if (win) {
    try {
      linkSync(process.execPath, node);
    } catch {
      copyFileSync(process.execPath, node);
    }
  } else symlinkSync(process.execPath, node);
  for (const [v, codes] of Object.entries(versions)) {
    const src = join(home, 'versions', v, 'packages', 'host', 'src');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'loader.cjs'), '');
    // each run appends its version to `ran` and exits with the next code
    writeFileSync(
      join(src, 'main.ts'),
      `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const ran = ${JSON.stringify(join(home, 'ran'))};
const n = existsSync(ran) ? readFileSync(ran, 'utf8').split(' ').filter((r) => r === '${v}').length : 0;
appendFileSync(ran, '${v} ');
process.exit(${JSON.stringify(codes)}[n] ?? 0);
`,
    );
    const cli = join(home, 'versions', v, 'packages', 'cli', 'src');
    mkdirSync(cli, { recursive: true });
    writeFileSync(
      join(cli, 'main.ts'),
      `console.log(JSON.stringify({ args: process.argv.slice(2), x: process.env.HOLO_X ?? null, v: '${v}' }));\n`,
    );
  }
  writeFileSync(join(home, 'current'), `${current} 24\n`);
  writeFileSync(join(home, 'holo.env'), 'HOLO_X=from holo.env\n');
  return home;
}

const run = (home: string, name: 'holo' | 'holo-host', args: string[] = []) =>
  win
    ? // as HO[LO] starts a .cmd itself (cmdLine): a path with spaces and quoted arguments survive cmd's rules
      spawnSync('cmd.exe', [cmdLine(join(home, 'bin', `${name}.cmd`), args)], {
        encoding: 'utf8',
        timeout: 60_000,
        windowsVerbatimArguments: true,
      })
    : spawnSync('/bin/sh', [join(home, 'bin', name), ...args], { encoding: 'utf8', timeout: 60_000 });

describe(`the bin/ wrappers (${win ? 'cmd' : 'sh'})`, () => {
  it('holo runs the current version’s CLI with its arguments and holo.env', () => {
    const home = install({ '1.0.0': [] }, '1.0.0');
    const r = run(home, 'holo', ['status', 'a b']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({ args: ['status', 'a b'], x: 'from holo.env', v: '1.0.0' });
  }, 60_000);

  it('holo-host starts the supervisor again on exit 75, and ends on 0', () => {
    const home = install({ '1.0.0': [75, 75, 0] }, '1.0.0');
    const r = run(home, 'holo-host');
    expect(r.status).toBe(0);
    expect(readFileSync(join(home, 'ran'), 'utf8').trim()).toBe('1.0.0 1.0.0 1.0.0');
  }, 60_000);

  it('holo-host puts the old version back when a new one on trial crashes', () => {
    const home = install({ '1.0.0': [0], '2.0.0': [1] }, '2.0.0');
    writeFileSync(join(home, 'trial'), '1.0.0 24\n');
    const r = run(home, 'holo-host');
    expect(r.status).toBe(0);
    expect(readFileSync(join(home, 'ran'), 'utf8').trim()).toBe('2.0.0 1.0.0');
    expect(readFileSync(join(home, 'current'), 'utf8').trim()).toBe('1.0.0 24');
    expect(existsSync(join(home, 'trial'))).toBe(false);
  }, 60_000);

  it('holo-host passes a crash on when nothing is on trial', () => {
    const home = install({ '1.0.0': [3] }, '1.0.0');
    expect(run(home, 'holo-host').status).toBe(3);
  }, 60_000);
});

describe('a command line for cmd.exe', () => {
  it('quotes the file and any argument cmd would split or act on', () => {
    expect(cmdLine('C:\\Users\\Tom & Jerry\\HOLO\\bin\\holo.cmd', ['host', 'a b', '(x)', ''])).toBe(
      '/d /s /c ""C:\\Users\\Tom & Jerry\\HOLO\\bin\\holo.cmd" host "a b" "(x)" """',
    );
  });
});
