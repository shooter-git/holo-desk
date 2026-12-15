// `node tools/host-smoke.mjs --release DIR`: a release's files (holo-release.json and its bundle, as
// tools/release-manifest.mjs writes them) installed and run on this computer as a person's would be, in
// a folder whose name has a space, served from here as the release would be:
//
//   1. installed by the one-line installer itself (--installer: install.ps1 on Windows, install.sh on
//      Linux), or as it does: Node downloaded from nodejs.org and checked, the bundle unpacked, bin/holo
//      and bin/holo-host written from the bundle's own wrappers;
//   2. `holo host start`: the server answers as an installed copy, the runner connects; `holo init` sets up an
//      experience with the engine the release pinned (an installed copy has no git), its one-bar song builds
//      as `npm run music` builds it, `holo update-engine` finds it on that engine, and --ref is refused;
//   3. `holo host update` to a copy of the bundle marked as a newer version: it switches;
//   4. `holo host update` to a copy whose server ends at once: it goes back, and says so;
//   5. `holo host rollback`: back to the release's version;
//   6. `holo host uninstall` (--installer: the songs kept, nothing else left; on Windows with its Node
//      kept running a while after, as when its window waits to be read) or `holo host stop`: nothing of
//      it left running.
//
// The release workflow runs it on Linux, Windows and macOS before a release becomes the latest, with the
// description it attached (whose urls name the release's own files on GitHub: those are what's installed
// first); CI runs it on each pull request with the bundle it built, everything served from here.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import * as linuxParts from '../packages/host/src/install/linux.ts';
import * as windows from '../packages/host/src/install/windows.ts';
import { layout, readPointer, writePointer } from '../packages/host/src/layout.ts';
import { parseManifest } from '../packages/host/src/manifest.ts';
import { cmdLine, entryStarts, hostProcesses } from '../packages/host/src/os.ts';
import { windowsPowerShellEnv } from '../packages/host/src/powershell.ts';
import { prepare, readState } from '../packages/host/src/update.ts';
import { newProject, newRegion, newTrack, PPQ } from '../packages/session/src/index.ts';

const { values } = parseArgs({
  options: { release: { type: 'string' }, keep: { type: 'boolean' }, installer: { type: 'boolean' } },
});
if (!values.release) {
  console.error('Usage: node tools/host-smoke.mjs --release DIR [--installer]');
  process.exit(2);
}
const win = process.platform === 'win32';
const linux = process.platform === 'linux';
// --installer: installed by the one-line installer, deploy/installer/install.ps1 as `irm … | iex` runs it
// (Windows) or install.sh as `curl … | sh` does (Linux), and uninstalled at the end. What it registers
// (Windows: the sign-in task, Start menu entries, the entry in Installed apps, PATH; Linux: the systemd
// user unit, the apps menu's entries, ~/.local/bin/holo) is this user's, so it runs only on a computer of
// CI's own.
if (values.installer && (!(win || linux) || !(process.env.CI || process.env.HOLO_SMOKE_INSTALLER))) {
  console.error(
    win || linux
      ? '--installer registers HO[LO] for this user, over any install here: on CI only (or HOLO_SMOKE_INSTALLER=1)'
      : '--installer is for Windows and Linux for now',
  );
  process.exit(2);
}
const tar = win ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
let failed = false;
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed = true;
  return ok;
};

// the release, served from here (an installed copy fetches plain http only from this computer)
const served = mkdtempSync(join(tmpdir(), 'holo-release-'));
for (const f of readdirSync(values.release)) copyFileSync(join(values.release, f), join(served, f));
const first = JSON.parse(readFileSync(join(served, 'holo-release.json'), 'utf8'));
const server = createServer((req, res) => {
  const f = join(served, decodeURIComponent((req.url ?? '/').slice(1)));
  if (!existsSync(f)) {
    res.statusCode = 404;
    return res.end();
  }
  createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const port = await new Promise((r) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});

// (installed by the installer: a folder named with # (holo.env's comments), & (cmd's commands) and a
// letter outside ASCII (cmd's code page), as a person's user folder can be)
const home = mkdtempSync(join(tmpdir(), values.installer ? 'holo smoke #1 & Zo\u00eb ' : 'holo smoke '));
const L = layout(home);
// an experience's project, outside the copy (as its own repository is)
const projects = mkdtempSync(join(tmpdir(), 'holo smoke experience '));
/**
 * A `holo` command, run as a person would (not blocking this process: it serves the release too), with
 * `env` added to this one's.
 */
const holoWith = (env, ...args) =>
  new Promise((resolve) => {
    const options = { env: { ...process.env, ...env } };
    const child = win
      ? spawn('cmd.exe', [cmdLine(join(L.bin, 'holo.cmd'), args)], { ...options, windowsVerbatimArguments: true })
      : spawn(join(L.bin, 'holo'), args, options);
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      console.log(out.trim().replace(/^/gm, '     | '));
      resolve({ code, out });
    });
  });
const holo = (...args) => holoWith({}, ...args);
const health = async () => {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) })).json();
  } catch {
    return null;
  }
};
const until = async (f, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await f();
    if (v) return v;
    await sleep(1000);
  }
  return null;
};

/** A copy of the release's bundle marked as `version`, its server's main replaced when `main` is given. */
function copyAs(version, main) {
  const dir = mkdtempSync(join(tmpdir(), 'holo-copy-'));
  // the release's bundle, here (named in the description by its name, or by a whole url ending in it)
  const bundle = join(served, basename(new URL(first.bundle.url, 'http://x/').pathname));
  if (spawnSync(tar, ['-xzf', bundle, '-C', dir]).status !== 0) throw new Error(`couldn't unpack ${bundle}`);
  const app = join(dir, 'apps', 'server', 'src', 'app.ts');
  const text = readFileSync(app, 'utf8');
  if (!/const version = '[^']+';/.test(text)) throw new Error("the server's version isn't where this expects it");
  writeFileSync(app, text.replace(/const version = '[^']+';/, `const version = '${version}';`));
  const release = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8'));
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ ...release, version }));
  if (main) writeFileSync(join(dir, 'apps', 'server', 'src', 'main.ts'), main);
  const name = `holo-desk-${version}.tar.gz`;
  if (spawnSync(tar, ['-czf', join(served, name), '-C', dir, '.']).status !== 0)
    throw new Error(`couldn't pack ${name}`);
  rmSync(dir, { recursive: true, force: true });
  writeFileSync(
    join(served, 'holo-release.json'),
    JSON.stringify({ ...first, version, bundle: { url: name, sha256: sha256(join(served, name)) } }),
  );
}

/**
 * What makes a `holo` command's Node keep running `seconds` once it's done, before it exits (NODE_OPTIONS:
 * a module it loads first, whose exit handler waits), and in use all that time. (The module is kept with
 * the release's files, removed at the end.)
 */
function lingering(seconds) {
  const file = join(served, 'linger.cjs');
  writeFileSync(
    file,
    `process.on('exit', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${seconds * 1000}));\n`,
  );
  // (in NODE_OPTIONS' quotes, a backslash escapes the character after it)
  return { NODE_OPTIONS: `--require "${file.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"` };
}

/** The user's own Path, as stored. */
const userPath = () =>
  Buffer.from(
    windows
      .powershell(
        `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)))`,
      )
      .out.trim(),
    'base64',
  ).toString('utf8');
const pathHasBin = () =>
  userPath()
    .split(';')
    .some((d) => d.replace(/\\+$/, '').toLowerCase() === L.bin.toLowerCase());

/** The installer run as the one-liner runs it, given the release served here: its exit code. */
const runInstaller = () =>
  new Promise((resolve) => {
    const settings = { HOLO_HOME: home, HOLO_RELEASE_BASE: base, HOLO_INSTALL_NO_OPEN: '1' };
    const child = win
      ? spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `irm '${base}install.ps1' | iex; exit $LASTEXITCODE`,
          ],
          // (as a person's Windows PowerShell has it: not PowerShell 7's module path, which CI's steps pass on)
          { env: windowsPowerShellEnv(settings) },
        )
      : // (curl, or wget where there's no curl: a fresh Ubuntu desktop has only wget)
        spawn(
          'sh',
          [
            '-c',
            'if command -v curl >/dev/null; then curl -fsSL "$0"; else wget -qO- "$0"; fi | sh',
            `${base}install.sh`,
          ],
          { env: { ...process.env, ...settings } },
        );
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.on('close', (code) => {
      console.log(out.trim().replace(/^/gm, '     | '));
      resolve(code);
    });
  });

try {
  // what the copy runs with: this computer's release, no looks of its own (holo.env: what's there stays)
  mkdirSync(home, { recursive: true });
  writeFileSync(
    L.env,
    [
      `HOLO_PORT=${port}`,
      'HOLO_HOST=127.0.0.1',
      'HOLO_OMR_URL=',
      `HOLO_RELEASE_BASE=${base}`,
      'HOLO_UPDATE=off',
      'HOLO_UPDATE_WAIT_S=60',
      '',
    ].join('\n'),
  );
  if (values.installer && linux) {
    // 1. installed by the installer itself
    check((await runInstaller()) === 0, 'install.sh, as curl | sh runs it');
    check(readPointer(L.current)?.version === first.version, `current names ${first.version}`);
    const places = linuxParts.linuxPlaces();
    const unit = join(places.units, 'holo-desk.service');
    check(
      existsSync(unit) && entryStarts(readFileSync(unit, 'utf8'), home, 'linux'),
      'the systemd unit starts this copy',
    );
    check(
      spawnSync('systemctl', ['--user', 'is-enabled', 'holo-desk.service']).status === 0,
      'it’s enabled for sign-in',
    );
    check(existsSync(join(places.applications, 'holo-desk.desktop')), 'an entry in the apps menu');
    check(
      spawnSync('readlink', [join(places.bin, 'holo')], { encoding: 'utf8' }).stdout.trim() === join(L.bin, 'holo'),
      'holo is linked in ~/.local/bin',
    );
  }
  if (values.installer && win) {
    // 1. installed by the installer itself
    check((await runInstaller()) === 0, 'install.ps1, as irm | iex runs it');
    check(readPointer(L.current)?.version === first.version, `current names ${first.version}`);
    const task = windows.taskXml();
    check(entryStarts(task, home, 'win32'), 'the sign-in task starts this copy');
    check(
      /<LogonType>InteractiveToken<\/LogonType>/.test(task) && /PT0S/.test(task),
      'while signed in, as long as it runs',
    );
    const entry = windows.readUninstall();
    check(entry?.DisplayVersion === first.version, 'listed in Installed apps', JSON.stringify(entry?.DisplayName));
    check(pathHasBin(), 'holo is on the user’s PATH');
    const menu = windows.powershell(
      `Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'HO[LO] Desk.lnk')`,
    ).out;
    check(/True/.test(menu), 'a Start menu entry');
  }
  if (!values.installer) {
    // 1. installed as the installer does
    const m = parseManifest(readFileSync(join(served, 'holo-release.json'), 'utf8'), base);
    const p = await prepare(home, m, { say: (l) => console.log(`     ${l}`) });
    writePointer(L.current, p);
    mkdirSync(L.data, { recursive: true });
    writeFileSync(
      L.env,
      [
        'HOLO_INSTALL=installer',
        `HOLO_DATA_DIR=${L.data}`,
        `HOLO_CREATIONS_DIR=${L.creations}`,
        `HOLO_PORT=${port}`,
        'HOLO_HOST=127.0.0.1',
        'HOLO_OMR_URL=',
        `HOLO_RELEASE_BASE=${base}`,
        'HOLO_UPDATE=off',
        'HOLO_UPDATE_WAIT_S=60',
        '',
      ].join('\n'),
    );
    // the wrappers the bundle itself carries
    const { wrappers } = await import(
      pathToFileURL(join(L.version(p.version), 'packages', 'host', 'src', 'wrappers.ts')).href
    );
    mkdirSync(L.bin, { recursive: true });
    for (const [name, text] of Object.entries(wrappers())) writeFileSync(join(L.bin, name), text, { mode: 0o755 });
    check(existsSync(L.node(p.node)), `installed HO[LO] ${p.version} on Node ${p.node}`, home);
  }

  // 2. started
  check((await holo('host', 'start')).code === 0, 'holo host start');
  const h = await until(async () => {
    const x = await health();
    return x?.ok ? x : null;
  }, 90_000);
  check(
    h?.version === first.version && h?.install === 'installer',
    'the server answers as an installed copy',
    `${h?.version} ${h?.install}`,
  );
  const runner = await until(async () => {
    try {
      const a = await (await fetch(`http://127.0.0.1:${port}/api/agent`)).json();
      return a.runner?.connected ? a.runner : null;
    } catch {
      return null;
    }
  }, 60_000);
  check(!!runner, 'the runner connects', JSON.stringify(runner));
  check((await holo('host', 'status')).code === 0, 'holo host status');

  // an experience's music, from the installed copy: set up with the engine its release pinned, a one-bar
  // song built as `npm run music` builds it (with the copy's own Node, the one the project is pinned with)
  const film = join(projects, 'smoke-film');
  check((await holo('init', film, '--public', '--title', 'Smoke Film')).code === 0, 'holo init --public');
  const pkg = existsSync(join(film, 'package.json'))
    ? JSON.parse(readFileSync(join(film, 'package.json'), 'utf8'))
    : {};
  const music = 'node music/holo/holo-music.mjs build';
  check(pkg.scripts?.music === music, 'npm run music builds with the pinned engine', pkg.scripts?.music);
  const song = newProject('One bar');
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' }, '#fff');
  pad.regions = [{ ...newRegion(0, PPQ * 4, ''), notes: [{ t: 0, d: PPQ * 2, p: 57, v: 90 }] }];
  song.tracks = [pad];
  mkdirSync(join(film, 'music', 'sessions'), { recursive: true });
  writeFileSync(join(film, 'music', 'sessions', 'one-bar.holo.json'), JSON.stringify(song));
  const node = L.node(readPointer(L.current)?.node ?? '');
  const built = spawnSync(node, music.split(' ').slice(1), {
    cwd: film,
    encoding: 'utf8',
    env: { ...process.env, HOLO_MUSIC_CACHE: join(projects, 'cache') },
  });
  console.log(`${built.stdout ?? ''}${built.stderr ?? ''}`.trim().replace(/^/gm, '     | '));
  check(
    built.status === 0 && existsSync(join(film, 'music', 'build', 'one-bar.wav')),
    'its one-bar song builds (music/build/one-bar.wav)',
  );
  const same = await holo('update-engine', film);
  check(same.code === 0 && /nothing to do/.test(same.out), 'holo update-engine: on this engine already');
  const ref = await holo('init', join(projects, 'ref-app'), '--ref', 'HEAD');
  check(ref.code !== 0 && /--ref needs a checkout/.test(ref.out), 'holo init --ref is refused (it needs a checkout)');

  // 3. an update
  const next = `${first.version}-smoke.1`;
  copyAs(next);
  check((await holo('host', 'update')).code === 0, `holo host update to ${next}`);
  check((await health())?.version === next, `the server answers as ${next}`);
  check(!existsSync(L.trial), 'confirmed by its own supervisor (no trial left)');

  // 4. an update whose server ends at once: back where it was
  const broken = `${first.version}-smoke.2`;
  copyAs(broken, 'process.exit(1);\n');
  check((await holo('host', 'update')).code === 1, `holo host update to ${broken}, whose server doesn't start, fails`);
  check(
    (await until(async () => ((await health())?.version === next ? true : null), 60_000)) === true,
    `the server answers as ${next} again`,
  );
  check(readState(L.state).failed.includes(broken), `${broken} is skipped from now on`);

  // 5. back to the release's version
  check((await holo('host', 'rollback')).code === 0, 'holo host rollback');
  check((await health())?.version === first.version, `the server answers as ${first.version}`);
  check(readPointer(L.current)?.version === first.version, `current names ${first.version}`);

  if (values.installer) {
    // 6. uninstalled, the songs kept (as Installed apps' Uninstall does by default): nothing else left.
    // Windows: its Node kept running 20 s once it's done, as when its window waits for Enter (a person
    // reading it); what it runs from (node\, bin\) can only go once it has ended
    const linger = win ? lingering(20) : {};
    check((await holoWith(linger, 'host', 'uninstall', '--yes')).code === 0, 'holo host uninstall');
    if (win) {
      check(windows.taskXml() === '', 'no sign-in task');
      check(windows.readUninstall() === null, 'not in Installed apps');
      check(!pathHasBin(), 'not on the user’s PATH');
    } else {
      const places = linuxParts.linuxPlaces();
      check(!existsSync(join(places.units, 'holo-desk.service')), 'no systemd unit');
      check(!existsSync(join(places.applications, 'holo-desk.desktop')), 'not in the apps menu');
      const linked = (() => {
        try {
          return lstatSync(join(places.bin, 'holo')).isSymbolicLink();
        } catch {
          return false;
        }
      })();
      check(!linked && !existsSync(join(places.bin, 'holo')), 'no holo link');
    }
    const left = () => (existsSync(home) ? readdirSync(home).sort().join(' ') : '');
    check(
      (await until(async () => (left() === 'creations data' ? true : null), 60_000)) === true,
      'only the songs are left (data, creations)',
      left(),
    );
    check(existsSync(join(L.data, 'holo.db')), 'the songs’ database is there');
  } else {
    // 6. stopped, all of it
    check((await holo('host', 'stop')).code === 0, 'holo host stop');
  }
  await sleep(2000);
  const left = hostProcesses(home);
  check(left.length === 0, 'nothing of it left running', left.join(' '));
  check((await health()) === null, 'its port is closed');
} catch (err) {
  check(false, 'the smoke test ran through', err instanceof Error ? err.stack : String(err));
  if (existsSync(L.bin)) await holo('host', 'stop');
} finally {
  server.close();
  for (const f of ['host.log', 'server.log', 'runner.log']) {
    if (failed && existsSync(join(L.logs, f)))
      console.log(`--- ${f}\n${readFileSync(join(L.logs, f), 'utf8').slice(-6000)}`);
  }
  if (!values.keep) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    rmSync(projects, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    rmSync(served, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
console.log(failed ? 'The smoke test FAILED' : 'The smoke test passed');
process.exit(failed ? 1 : 0);
