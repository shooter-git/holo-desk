/**
 * The bin/ wrappers, run for real in a made-up installed copy (sh here, cmd on Windows): `holo` passes
 * its arguments and holo.env to the current version's CLI; `holo-host` starts the supervisor again on
 * exit 75, puts the old version back when a new one on trial crashes, and ends on 0.
 */
import { spawn, spawnSync } from 'node:child_process';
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
import { cmdLine, entryStarts } from '../src/os.ts';
import { wrappers } from '../src/wrappers.ts';

const win = process.platform === 'win32';
const dirs: string[] = [];
afterAll(() => {
  // Windows may hold a folder a moment after the process in it ended: tried again, and a leftover
  // temporary folder doesn't fail the tests
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // left in the temporary folder
    }
  }
});

/** A made-up installed copy: Node as `24`, and versions whose supervisor exits with the codes given. */
function install(versions: Record<string, number[]>, current: string, settles = false): string {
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
      `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const ran = ${JSON.stringify(join(home, 'ran'))};
const n = existsSync(ran) ? readFileSync(ran, 'utf8').split(' ').filter((r) => r === '${v}').length : 0;
appendFileSync(ran, '${v} ');${settles ? `\nwriteFileSync(${JSON.stringify(join(home, 'settled'))}, '');` : ''}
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

// (a crashed supervisor is started again at once here, not 10 s on)
const env = { ...process.env, HOLO_RESTART_WAIT: '0' };
const run = (home: string, name: 'holo' | 'holo-host', args: string[] = []) =>
  win
    ? // as HO[LO] starts a .cmd itself (cmdLine): a path with spaces and quoted arguments survive cmd's rules
      spawnSync('cmd.exe', [cmdLine(join(home, 'bin', `${name}.cmd`), args)], {
        encoding: 'utf8',
        env,
        timeout: 60_000,
        windowsVerbatimArguments: true,
      })
    : spawnSync('/bin/sh', [join(home, 'bin', name), ...args], { encoding: 'utf8', env, timeout: 60_000 });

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

  it('holo-host starts a crashed supervisor again, 5 times in a row, then passes the crash on', () => {
    const home = install({ '1.0.0': [3, 3, 3, 3, 3, 3, 0] }, '1.0.0');
    expect(run(home, 'holo-host').status).toBe(3);
    expect(readFileSync(join(home, 'ran'), 'utf8').trim().split(' ').length).toBe(6);
  }, 60_000);

  it('holo-host ends, rather than starting it again, when stopped while it waits after a crash', () => {
    const home = install({ '1.0.0': [3, 0] }, '1.0.0');
    // the first run crashes, and a stop comes during the wait that follows (holo host stop's marker)
    const main = join(home, 'versions', '1.0.0', 'packages', 'host', 'src', 'main.ts');
    writeFileSync(
      main,
      `import { spawn } from 'node:child_process';
${readFileSync(main, 'utf8').replace(
  'process.exit(',
  `if (n === 0) spawn(process.execPath, ['-e', "setTimeout(() => require('fs').writeFileSync(${JSON.stringify(JSON.stringify(join(home, 'stopping'))).slice(1, -1)}, ''), 700)"], { detached: true, stdio: 'ignore' }).unref();
process.exit(`,
)}`,
    );
    const r = win
      ? spawnSync('cmd.exe', [cmdLine(join(home, 'bin', 'holo-host.cmd'), [])], {
          encoding: 'utf8',
          env: { ...process.env, HOLO_RESTART_WAIT: '3' },
          timeout: 60_000,
          windowsVerbatimArguments: true,
        })
      : spawnSync('/bin/sh', [join(home, 'bin', 'holo-host')], {
          encoding: 'utf8',
          env: { ...process.env, HOLO_RESTART_WAIT: '3' },
          timeout: 60_000,
        });
    expect(r.status).toBe(0);
    expect(readFileSync(join(home, 'ran'), 'utf8').trim()).toBe('1.0.0');
    expect(existsSync(join(home, 'stopping'))).toBe(false);
  }, 60_000);

  it('holo-host starts the count of crashes over once the supervisor ran a while', () => {
    // each run "ran a while" (it leaves the settled marker), so crashes never add up: it ends on 0
    const home = install({ '1.0.0': [3, 3, 3, 3, 3, 3, 3, 0] }, '1.0.0', true);
    expect(run(home, 'holo-host').status).toBe(0);
    expect(readFileSync(join(home, 'ran'), 'utf8').trim().split(' ').length).toBe(8);
  }, 60_000);

  it('holo-host ends, and puts nothing back, after a stop that ended the supervisor by force', () => {
    const home = install({ '1.0.0': [0], '2.0.0': [1] }, '2.0.0');
    writeFileSync(join(home, 'trial'), '1.0.0 24\n');
    writeFileSync(join(home, 'stopping'), '123\n');
    const r = run(home, 'holo-host');
    expect(r.status).toBe(0);
    expect(readFileSync(join(home, 'ran'), 'utf8').trim()).toBe('2.0.0');
    expect(readFileSync(join(home, 'current'), 'utf8').trim()).toBe('2.0.0 24');
    expect(existsSync(join(home, 'trial'))).toBe(true);
    expect(existsSync(join(home, 'stopping'))).toBe(false);
  }, 60_000);

  it('holo reads a pointer with no newline at its end, and runs with no holo.env', () => {
    const home = install({ '1.0.0': [] }, '1.0.0');
    writeFileSync(join(home, 'current'), '1.0.0 24');
    rmSync(join(home, 'holo.env'));
    const r = run(home, 'holo', ['x']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({ args: ['x'], x: null, v: '1.0.0' });
  }, 60_000);

  it.skipIf(win)(
    'holo works through a link to it (~/.local/bin/holo)',
    () => {
      const home = install({ '1.0.0': [] }, '1.0.0');
      const links = mkdtempSync(join(tmpdir(), 'holo links '));
      dirs.push(links);
      symlinkSync(join(home, 'bin', 'holo'), join(links, 'holo'));
      symlinkSync(join(links, 'holo'), join(links, 'holo-again'));
      const r = spawnSync('/bin/sh', [join(links, 'holo-again'), 'via link'], { encoding: 'utf8', timeout: 60_000 });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout.trim())).toMatchObject({ args: ['via link'], v: '1.0.0' });
    },
    60_000,
  );

  it.skipIf(win)(
    'holo-host passes a stop (TERM) on to the supervisor, and ends once it has',
    async () => {
      const home = install({ '1.0.0': [] }, '1.0.0');
      // a supervisor that takes a moment to stop on TERM, and says so
      writeFileSync(
        join(home, 'versions', '1.0.0', 'packages', 'host', 'src', 'main.ts'),
        `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(home, 'ran'))}, 'up ');
process.on('SIGTERM', () => setTimeout(() => { appendFileSync(${JSON.stringify(join(home, 'ran'))}, 'stopped'); process.exit(0); }, 300));
setInterval(() => {}, 1000);
`,
      );
      const sh = spawn('/bin/sh', [join(home, 'bin', 'holo-host')], { stdio: 'ignore' });
      const ended = new Promise<number | null>((resolve) => sh.on('exit', (code) => resolve(code)));
      const start = Date.now();
      while (!(existsSync(join(home, 'ran')) && readFileSync(join(home, 'ran'), 'utf8').includes('up'))) {
        if (Date.now() - start > 20_000) throw new Error('the supervisor never started');
        await new Promise((r) => setTimeout(r, 50));
      }
      sh.kill('SIGTERM');
      expect(await ended).toBe(0);
      expect(readFileSync(join(home, 'ran'), 'utf8')).toBe('up stopped');
    },
    60_000,
  );
});

describe('a command line for cmd.exe', () => {
  it('quotes the file and any argument cmd would split or act on', () => {
    expect(cmdLine('C:\\Users\\Tom & Jerry\\HOLO\\bin\\holo.cmd', ['host', 'a b', '(x)', ''])).toBe(
      '/d /s /c ""C:\\Users\\Tom & Jerry\\HOLO\\bin\\holo.cmd" host "a b" "(x)" """',
    );
  });

  it('refuses what cmd would read as a variable, or a line break', () => {
    expect(() => cmdLine('C:\\Users\\100%\\HOLO\\bin\\holo-host.cmd', [])).toThrow(/safely/);
    expect(() => cmdLine('C:\\x\\holo.cmd', ['%PATH%'])).toThrow(/safely/);
    expect(() => cmdLine('C:\\x\\holo.cmd', ['a\nb'])).toThrow(/safely/);
  });
});

describe('the system’s sign-in entry', () => {
  it('is used only when it starts this copy', () => {
    const task = `<Exec><Command>conhost.exe</Command><Arguments>--headless cmd /d /c &quot;C:\\Users\\Tom &amp; Jerry\\AppData\\Local\\HOLO\\bin\\holo-host.cmd&quot;</Arguments></Exec>`;
    expect(entryStarts(task, 'C:\\Users\\Tom & Jerry\\AppData\\Local\\HOLO', 'win32')).toBe(true);
    expect(entryStarts(task, 'c:\\users\\tom & jerry\\appdata\\local\\holo', 'win32')).toBe(true);
    expect(entryStarts(task, 'C:\\Users\\Tom & Jerry\\AppData\\Local\\HOLO-test', 'win32')).toBe(false);
    expect(entryStarts('', 'C:\\Users\\Jane\\AppData\\Local\\HOLO', 'win32')).toBe(false);
    const unit =
      'ExecStart={ path=/srv/jane/.local/share/holo/bin/holo-host ; argv[]=/srv/jane/.local/share/holo/bin/holo-host ; }';
    expect(entryStarts(unit, '/srv/jane/.local/share/holo', 'linux')).toBe(true);
    expect(entryStarts(unit, '/srv/jane/.local/share/holo-other', 'linux')).toBe(false);
    expect(entryStarts('ExecStart=', '/srv/jane/.local/share/holo', 'linux')).toBe(false);
  });
});
