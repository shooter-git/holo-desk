/**
 * Installing HO[LO] on Linux: the systemd user unit and the apps menu's entries quoted so a folder can be
 * named anything, the `holo` link (never over something else), HO[LO] Engine out of its zip with Node's own
 * zlib, a whole install and uninstall with a stand-in systemctl (songs kept, the rest gone), and the
 * installer script itself (POSIX sh, reading nothing from its input). All but the zip are Linux's own,
 * tested on Linux.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { holoOwn, installHost, linuxInstalled, uninstallHost } from '../src/install/host.ts';
import {
  addToShellPath,
  appBrowser,
  desktopEntry,
  execWord,
  inShellPath,
  type LinuxPlaces,
  linkCommand,
  pathLines,
  refreshPngIcons,
  removeFromShellPath,
  type Systemctl,
  unitText,
  unitWord,
  unlinkCommand,
  windowCommand,
  writeEntries,
} from '../src/install/linux.ts';
import { unzipAll, unzipOne } from '../src/install/unzip.ts';
import { layout, writePointer } from '../src/layout.ts';
import { entryStarts } from '../src/os.ts';
import { addNode, cleanUp, tempDir } from './made-up.ts';

afterAll(cleanUp);

const REPO = join(import.meta.dirname, '..', '..', '..');
// (Linux's own parts, which run only there, are tested there: their paths are Linux's)
const win = process.platform === 'win32';
const places = (root: string): LinuxPlaces => ({
  units: join(root, 'config', 'systemd', 'user'),
  applications: join(root, 'share', 'applications'),
  bin: join(root, 'local', 'bin'),
  shells: [join(root, '.bashrc'), join(root, '.zshrc')],
});

/** A stand-in systemctl --user: notes what it was asked; `fails` makes each call fail. */
function standInSystemctl(fails = false) {
  const asked: string[] = [];
  const run: Systemctl = (args) => {
    // (whether it runs: never, here; nothing was started)
    if (args[0] === 'is-active') return { ok: false, out: '', err: '' };
    asked.push(args.join(' '));
    return fails
      ? { ok: false, out: '', err: 'Failed to connect to bus: No medium found' }
      : { ok: true, out: '', err: '' };
  };
  return { run, asked };
}

/** A zip of one file, as `zip -9` makes it (deflated), or stored. */
function zipOf(name: string, data: Buffer, method: 0 | 8 = 8): Buffer {
  const body = method === 8 ? deflateRawSync(data) : data;
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([local, n, body, central, n, end]);
}

describe.skipIf(win)('the systemd user unit', () => {
  it('runs bin/holo-host, quoted as systemd wants, whatever the folder is called', () => {
    const home = '/srv/Zoë & "co" $HOME 100%/holo';
    const unit = unitText(home);
    expect(unit).toContain(`ExecStart=/bin/sh "/srv/Zoë & \\"co\\" $$HOME 100%%/holo/bin/holo-host"`);
    expect(unit).toContain('WorkingDirectory=/srv/Zoë & "co" $HOME 100%%/holo');
    expect(unit).toContain('KillMode=mixed');
    expect(unit).toContain('WantedBy=default.target');
    expect(unitWord('a\\b')).toBe('"a\\\\b"');
    expect(unitWord('a\nb')).toBe('"a\\nb"');
    // read back, the unit is this copy's (holo host start then starts it through systemd), and no other's
    expect(entryStarts(unit, home, 'linux')).toBe(true);
    expect(entryStarts(unitText('/srv/holo'), '/srv/holo', 'linux')).toBe(true);
    expect(entryStarts(unit, '/srv/holo', 'linux')).toBe(false);
  });
});

describe.skipIf(win)('the apps menu', () => {
  it('quotes what needs it in Exec, and doubles every %', () => {
    expect(execWord('/srv/holo/bin/holo')).toBe('/srv/holo/bin/holo');
    expect(execWord('/srv/Jane Doe/holo')).toBe('"/srv/Jane Doe/holo"');
    expect(execWord('/srv/a"b`c$d\\e')).toBe('"/srv/a\\"b\\`c\\$d\\\\e"');
    expect(execWord('/srv/100%')).toBe('/srv/100%%');
    const entry = desktopEntry({ name: 'HO[LO] Desk', comment: 'x', exec: ['/srv/a b/holo', 'host', 'open'] });
    expect(entry).toContain('Exec="/srv/a b/holo" host open');
    // a backslash in a quoted word: escaped for the quotes, then as any string value is (four in all)
    expect(desktopEntry({ name: 'x', comment: 'x', exec: ['/srv/a b\\c'] })).toContain('Exec="/srv/a b\\\\\\\\c"');
    expect(entry).toContain('Terminal=false');
  });

  it('has HO[LO] Desk, and HO[LO] Engine in a terminal once it’s installed', () => {
    const root = tempDir('holo-linux-menu-');
    const home = join(root, 'Jane Doe', 'holo');
    const p = places(root);
    expect(writeEntries(home, null, p).map((f) => f.split('/').pop())).toEqual(['holo-desk.desktop']);
    const desk = readFileSync(join(p.applications, 'holo-desk.desktop'), 'utf8');
    expect(desk).toContain(`Exec="${home}/bin/holo" host open`);
    mkdirSync(join(home, 'engine'), { recursive: true });
    writeFileSync(join(home, 'engine', 'holo-engine'), '');
    writeEntries(home, `${home}/holo.png`, p, `${home}/holo-engine.png`);
    const engine = readFileSync(join(p.applications, 'holo-engine.desktop'), 'utf8');
    expect(engine).toContain('Terminal=true');
    expect(engine).toContain(`Icon=${home}/holo-engine.png`);
    expect(readFileSync(join(p.applications, 'holo-desk.desktop'), 'utf8')).toContain(`Icon=${home}/holo.png`);
  });

  it('moves an install made before HO[LO] Engine had its own icon onto it, at the next start', () => {
    const root = tempDir('holo-linux-icons-');
    const home = join(root, 'Jane Doe', 'holo');
    const p = places(root);
    const icons = join(layout(home).version('1.0.0'), 'apps', 'web', 'dist', 'icons');
    mkdirSync(join(home, 'engine'), { recursive: true });
    writeFileSync(join(home, 'engine', 'holo-engine'), '');
    // not installed (no holo.png): nothing is written
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, 'icon-512.png'), 'desk');
    writeFileSync(join(icons, 'engine-512.png'), 'engine');
    refreshPngIcons(home, '1.0.0', p);
    expect(existsSync(join(home, 'holo-engine.png'))).toBe(false);
    // installed by a copy whose Engine entry had the Desk's icon
    writeFileSync(join(home, 'holo.png'), 'old desk');
    writeEntries(home, `${home}/holo.png`, p);
    refreshPngIcons(home, '1.0.0', p);
    expect(readFileSync(join(home, 'holo.png'), 'utf8')).toBe('desk');
    expect(readFileSync(join(home, 'holo-engine.png'), 'utf8')).toBe('engine');
    const engine = readFileSync(join(p.applications, 'holo-engine.desktop'), 'utf8');
    expect(engine).toContain(`Icon=${home}/holo-engine.png\n`);
    expect(engine).not.toContain('holo.png');
    expect(readFileSync(join(p.applications, 'holo-desk.desktop'), 'utf8')).toContain(`Icon=${home}/holo.png\n`);
  });

  it('opens the studio in an app window where a Chromium browser is', () => {
    const at =
      (...paths: string[]) =>
      (p: string) =>
        paths.includes(p);
    expect(appBrowser({ PATH: '/usr/bin' }, at('/usr/bin/chromium'))).toBe('/usr/bin/chromium');
    expect(appBrowser({ PATH: '/usr/bin' }, at('/snap/bin/chromium'))).toBe('/snap/bin/chromium');
    expect(appBrowser({ PATH: '/usr/bin' }, at('/usr/bin/firefox'))).toBeNull();
    const url = 'http://127.0.0.1:47800/';
    expect(windowCommand(url, { PATH: '/usr/bin' }, at('/usr/bin/chromium', '/usr/bin/firefox'))).toEqual([
      '/usr/bin/chromium',
      [`--app=${url}`],
    ]);
    // a fresh Ubuntu: Firefox, but no browser set for links yet (xdg-open would open the page's text)
    expect(windowCommand(url, { PATH: '/usr/bin' }, at('/usr/bin/firefox'))).toEqual([
      '/usr/bin/firefox',
      ['--new-window', url],
    ]);
    expect(windowCommand(url, { PATH: '/usr/bin' }, at())).toEqual(['xdg-open', [url]]);
  });
});

describe.skipIf(win)('the holo command', () => {
  it('is a link in ~/.local/bin, made again for a new copy, never over something else', () => {
    const root = tempDir('holo-linux-link-');
    const p = places(root);
    const home = join(root, 'holo');
    linkCommand(home, p);
    expect(readlinkSync(join(p.bin, 'holo'))).toBe(join(home, 'bin', 'holo'));
    linkCommand(home, p);
    // another installed copy's link: replaced
    const other = join(root, 'other');
    linkCommand(other, p);
    expect(readlinkSync(join(p.bin, 'holo'))).toBe(join(other, 'bin', 'holo'));
    // removed only when it's this copy's
    unlinkCommand(home, p);
    expect(lstatSync(join(p.bin, 'holo')).isSymbolicLink()).toBe(true);
    unlinkCommand(other, p);
    expect(existsSync(join(p.bin, 'holo'))).toBe(false);
    // a script of the person's own: left, and said
    writeFileSync(join(p.bin, 'holo'), '#!/bin/sh\necho mine\n');
    expect(() => linkCommand(home, p)).toThrow(/something else already/);
    expect(readFileSync(join(p.bin, 'holo'), 'utf8')).toContain('mine');
    rmSync(join(p.bin, 'holo'));
    // another program called holo, linked from a bin of its own: not HO[LO]'s
    const tool = join(root, 'tools', 'mybin', 'holo');
    mkdirSync(dirname(tool), { recursive: true });
    writeFileSync(tool, '');
    symlinkSync(tool, join(p.bin, 'holo'));
    expect(() => linkCommand(home, p)).toThrow(/something else already/);
    rmSync(join(p.bin, 'holo'));
    const sbin = join(root, 'usr', 'bin', 'holo');
    mkdirSync(dirname(sbin), { recursive: true });
    writeFileSync(sbin, '');
    symlinkSync(sbin, join(p.bin, 'holo'));
    expect(() => linkCommand(home, p)).toThrow(/something else already/);
    rmSync(join(p.bin, 'holo'));
    // a link to a copy that's gone: replaced
    symlinkSync(join(root, 'gone', 'bin', 'holo'), join(p.bin, 'holo'));
    linkCommand(home, p);
    expect(readlinkSync(join(p.bin, 'holo'))).toBe(join(home, 'bin', 'holo'));
  });
});

describe('HO[LO] Engine out of its zip', () => {
  it('reads a deflated or stored file, checked', () => {
    const data = Buffer.from('#!/bin/sh\necho engine\n'.repeat(50));
    expect(unzipOne(zipOf('holo-engine-linux-x64', data)).data.equals(data)).toBe(true);
    expect(unzipAll(zipOf('module.json', data))).toEqual([{ name: 'module.json', data }]);
    expect(() => unzipAll(zipOf('../outside', data))).toThrow(/outside itself/);
    expect(() => unzipAll(zipOf('/etc/passwd', data))).toThrow(/outside itself/);
    expect(unzipOne(zipOf('holo-engine-linux-x64', data, 0))).toMatchObject({ name: 'holo-engine-linux-x64' });
    const damaged = zipOf('holo-engine-linux-x64', data, 0);
    // a byte of the file itself (after the local header and the name)
    const at = 30 + 'holo-engine-linux-x64'.length + 5;
    damaged.writeUInt8(damaged.readUInt8(at) ^ 0xff, at);
    expect(() => unzipOne(damaged)).toThrow(/damaged/);
    expect(() => unzipOne(Buffer.from('not a zip at all, not even close to one'))).toThrow(/Not a zip/);
    // cut short, or saying its file is somewhere it isn't
    const whole = zipOf('holo-engine-linux-x64', data);
    expect(() => unzipOne(whole.subarray(0, whole.length - 30))).toThrow();
    const lying = Buffer.from(whole);
    lying.writeUInt32LE(whole.length + 1000, lying.length - 22 - 46 - 'holo-engine-linux-x64'.length + 42);
    expect(() => unzipOne(lying)).toThrow(/damaged/);
    const bigger = Buffer.from(whole);
    bigger.writeUInt32LE(5, bigger.length - 22 - 46 - 'holo-engine-linux-x64'.length + 24);
    expect(() => unzipOne(bigger)).toThrow();
  });

  // a real zip, as `zip -9` makes them, where there's zip here
  it.skipIf(spawnSync('zip', ['-v']).status !== 0)('reads what zip -9 makes', () => {
    const dir = tempDir('holo-zip-');
    writeFileSync(join(dir, 'holo-engine-linux-x64'), Buffer.alloc(100_000, 7));
    expect(spawnSync('zip', ['-q', '-9', 'e.zip', 'holo-engine-linux-x64'], { cwd: dir }).status).toBe(0);
    expect(unzipOne(readFileSync(join(dir, 'e.zip'))).data.length).toBe(100_000);
  });
});

describe.skipIf(win)('installed and taken off again on Linux', () => {
  /** A made-up copy: this Node as node/24, a version with the studio's icons and nothing else it needs. */
  function madeUp() {
    const root = tempDir('holo linux install ');
    const home = join(root, 'Jane Doe', 'holo');
    addNode(home, '24');
    const v = layout(home).version('0.13.0');
    mkdirSync(join(v, 'apps', 'web', 'dist', 'icons'), { recursive: true });
    writeFileSync(join(v, 'apps', 'web', 'dist', 'icons', 'icon-512.png'), 'png');
    writeFileSync(join(v, 'apps', 'web', 'dist', 'icons', 'engine-512.png'), 'engine png');
    return { root, home, p: places(root) };
  }

  it('sets up the unit, the menu, the command and the Engine, then takes them off, keeping the songs', async () => {
    const { home, p } = madeUp();
    const sc = standInSystemctl();
    const lines: string[] = [];
    const engine = Buffer.from('#!/bin/sh\necho engine\n');
    const zip = join(home, '..', 'engine.zip');
    writeFileSync(zip, zipOf('holo-engine-linux-x64', engine));
    const code = await installHost(home, {
      version: '0.13.0',
      node: '24',
      start: false,
      engineZip: zip,
      platform: 'linux',
      places: p,
      systemctl: sc.run,
      say: (l) => lines.push(l),
    });
    expect(code, lines.join('\n')).toBe(0);
    expect(sc.asked).toEqual(['daemon-reload', 'enable holo-desk.service']);
    expect(readFileSync(join(p.units, 'holo-desk.service'), 'utf8')).toContain(`${home}/bin/holo-host`);
    expect(existsSync(join(p.applications, 'holo-desk.desktop'))).toBe(true);
    expect(existsSync(join(p.applications, 'holo-engine.desktop'))).toBe(true);
    expect(readlinkSync(join(p.bin, 'holo'))).toBe(join(home, 'bin', 'holo'));
    const placed = join(home, 'engine', 'holo-engine');
    expect(readFileSync(placed).equals(engine)).toBe(true);
    expect(statSync(placed).mode & 0o111).not.toBe(0);
    expect(existsSync(join(home, 'holo.png'))).toBe(true);
    expect(readFileSync(join(home, 'holo-engine.png'), 'utf8')).toBe('engine png');
    expect(readFileSync(join(p.applications, 'holo-engine.desktop'), 'utf8')).toContain(`${home}/holo-engine.png`);
    expect(lines.join('\n')).toContain('Open it from your apps: HO[LO] Desk');
    // a song, a conversation's workspace, the agent's API keys (one on its way too) and HO[LO] Engine's
    // unpacked module, then uninstalled: the keys go with it, the songs stay
    writeFileSync(join(layout(home).data, 'holo.db'), 'songs');
    mkdirSync(join(layout(home).agent, 'thr_000000000001'), { recursive: true });
    writeFileSync(join(home, 'agent-keys.json'), '{}');
    writeFileSync(join(home, 'agent-keys.json.4242.tmp'), '{}');
    const engineCache = join(home, '..', 'cache', 'holo-engine');
    mkdirSync(engineCache, { recursive: true });
    writeFileSync(join(engineCache, 'holo_native-0123456789abcdef.node'), 'native');
    const out = await uninstallHost(home, {
      yes: true,
      // (no terminal here: it doesn't wait)
      pause: true,
      platform: 'linux',
      places: p,
      systemctl: sc.run,
      engineCache,
      say: () => undefined,
    });
    expect(out).toBe(0);
    expect(sc.asked.slice(2)).toEqual(['disable holo-desk.service', 'daemon-reload']);
    for (const f of [
      join(p.units, 'holo-desk.service'),
      join(p.applications, 'holo-desk.desktop'),
      join(p.bin, 'holo'),
    ])
      expect(existsSync(f), f).toBe(false);
    expect(readdirSync(home).sort()).toEqual(['creations', 'data']);
    expect(readFileSync(join(layout(home).data, 'holo.db'), 'utf8')).toBe('songs');
    expect(existsSync(engineCache)).toBe(false);
  }, 30_000);

  it('still installs where systemd has no user session for it, saying so', async () => {
    const { home, p } = madeUp();
    const lines: string[] = [];
    const code = await installHost(home, {
      version: '0.13.0',
      node: '24',
      start: false,
      platform: 'linux',
      places: p,
      systemctl: standInSystemctl(true).run,
      say: (l) => lines.push(l),
    });
    expect(code).toBe(2);
    expect(lines.join('\n')).toContain('Not set up: Starting when you sign in: systemd: Failed to connect to bus');
    expect(existsSync(join(p.applications, 'holo-desk.desktop'))).toBe(true);
    // with everything removed, the folder too
    const out = await uninstallHost(home, {
      deleteData: true,
      platform: 'linux',
      places: p,
      systemctl: standInSystemctl(true).run,
      say: () => undefined,
    });
    expect(out).toBe(0);
    expect(existsSync(home)).toBe(false);
  }, 30_000);

  it('takes only what’s HO[LO]’s out of its folder, whatever else is there', async () => {
    const { home, p } = madeUp();
    const sc = standInSystemctl();
    await installHost(home, {
      version: '0.13.0',
      node: '24',
      start: false,
      platform: 'linux',
      places: p,
      systemctl: sc.run,
      say: () => undefined,
    });
    // (as if HOLO_HOME had named a folder of the person's own)
    writeFileSync(join(home, 'notes.txt'), 'mine');
    mkdirSync(join(home, 'photos'));
    writeFileSync(join(home, 'holo.env.12.tmp'), '');
    expect(
      await uninstallHost(home, {
        deleteData: true,
        platform: 'linux',
        places: p,
        systemctl: sc.run,
        say: () => undefined,
      }),
    ).toBe(0);
    expect(readdirSync(home).sort()).toEqual(['notes.txt', 'photos']);
  }, 30_000);

  it('isn’t offered on macOS yet', async () => {
    const { home } = madeUp();
    writePointer(layout(home).current, { version: '0.13.0', node: '24' });
    const lines: string[] = [];
    expect(
      await installHost(home, { version: '0.13.0', node: '24', platform: 'darwin', say: (l) => lines.push(l) }),
    ).toBe(1);
    expect(lines[0]).toContain('Windows and Linux');
  });
});

describe.skipIf(win)('the installer script for Linux', () => {
  const file = join(REPO, 'deploy', 'installer', 'install.sh');
  const script = readFileSync(file, 'utf8');

  it('is POSIX sh, and plain ASCII', () => {
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect([...script].filter((c) => c.charCodeAt(0) > 126 && c !== '\n')).toEqual([]);
    for (const sh of ['sh', 'dash']) {
      const r = spawnSync(sh, ['-n', file], { encoding: 'utf8' });
      if (r.error) continue;
      expect(r.status, `${sh} -n: ${r.stderr}`).toBe(0);
    }
    // no bash of its own ([[ ]], function, ${x//a/b}, <<<, declare, local)
    const code = script
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\[\[|^\s*function\s|\$\{\w+\/\/|<<<|^\s*(declare|local)\s/m);
  });

  it('reads nothing from its input, which is the script itself under curl | sh', () => {
    const code = script
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/(^|[;&|{(]\s*)read\s/m);
    // the setup it hands over to gets no input either
    expect(code).toMatch(/main\.ts" "\$@" <\/dev\/null/);
  });

  it('downloads over https only, but from this computer itself', () => {
    const allowed = (url: string) =>
      spawnSync('sh', ['-c', `${/allowed\(\) \{[\s\S]*?\n\}/.exec(script)?.[0]}\nallowed "$1"`, 'sh', url]).status ===
      0;
    expect(allowed('https://github.com/x')).toBe(true);
    expect(allowed('http://127.0.0.1:47994/install.sh')).toBe(true);
    expect(allowed('http://localhost:8080/x')).toBe(true);
    expect(allowed('http://[::1]:8080/x')).toBe(true);
    // (by its address and a port, as a folder served here has)
    expect(allowed('http://localhost/x')).toBe(false);
    expect(allowed('http://example.com/x')).toBe(false);
    expect(allowed('http://127.0.0.1.example.com/x')).toBe(false);
    expect(allowed('ftp://127.0.0.1/x')).toBe(false);
    // a user part makes the host what comes after it
    expect(allowed('http://127.0.0.1:47994@example.com/x')).toBe(false);
    expect(allowed('https://user@example.com/x')).toBe(false);
    expect(allowed('http://127.0.0.1:x/x')).toBe(false);
  });

  it('installs only into a folder of HO[LO]’s own', () => {
    const fn = /holo_folder\(\) \{[\s\S]*?\n\}/.exec(script)?.[0];
    const ok = (dir: string) => spawnSync('sh', ['-c', `${fn}\nholo_folder "$1"`, 'sh', dir]).status === 0;
    const root = tempDir('holo-folder-');
    expect(ok(join(root, 'not-there'))).toBe(true);
    mkdirSync(join(root, 'empty'));
    expect(ok(join(root, 'empty'))).toBe(true);
    // what an uninstall that kept the songs leaves, or a copy installed before
    mkdirSync(join(root, 'kept', 'data'), { recursive: true });
    mkdirSync(join(root, 'kept', 'creations'));
    writeFileSync(join(root, 'kept', 'holo.env'), '');
    expect(ok(join(root, 'kept'))).toBe(true);
    // a runner from a checkout keeps its API keys and its workspaces there: the same list as uninstalling's
    mkdirSync(join(root, 'runner', 'agent'), { recursive: true });
    writeFileSync(join(root, 'runner', 'agent-keys.json'), '{}');
    expect(ok(join(root, 'runner'))).toBe(true);
    for (const name of ['agent', 'agent-keys.json', 'holo.env', 'data']) expect(holoOwn(name), name).toBe(true);
    // a home of the person's own
    mkdirSync(join(root, 'person', 'Documents'), { recursive: true });
    writeFileSync(join(root, 'person', '.bashrc'), '');
    expect(ok(join(root, 'person'))).toBe(false);
    mkdirSync(join(root, 'dot'));
    writeFileSync(join(root, 'dot', '.profile'), '');
    expect(ok(join(root, 'dot'))).toBe(false);
  });
});

describe('what a Linux install says last', () => {
  const bin = '/u/jane/.local/bin';

  it('names holo as it is once ~/.local/bin is on the PATH', () => {
    const lines = linuxInstalled(bin, { HOME: '/u/jane', PATH: `/usr/bin:${bin}/` });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^ {2}In a terminal: holo host status/);
  });

  it('until the next sign-in puts it there, says it with its folder', () => {
    const lines = linuxInstalled(bin, { HOME: '/u/jane', PATH: '/usr/bin:/bin' });
    expect(lines[2]).toBe('  Until you sign in again, type holo with its folder: ~/.local/bin/holo host status');
    // a folder outside home, with a space: as a shell takes it
    expect(linuxInstalled('/opt/my bin', { HOME: '/u/jane', PATH: '/usr/bin' })[2]).toMatch(
      /folder: '\/opt\/my bin\/holo' host status$/,
    );
  });
});

describe.skipIf(win)('new terminals finding holo before the next sign-in', () => {
  const PATH = '/usr/bin:/bin';
  /** What a new terminal's PATH would be: the startup file read by sh, as bash and zsh read it. */
  const pathAfter = (file: string, path = PATH) =>
    spawnSync('sh', ['-c', '. "$0"; printf %s "$PATH"', file], { env: { PATH: path }, encoding: 'utf8' }).stdout;

  function made(bashrc: string | null = '# my own settings\nalias ll="ls -l"\n') {
    const root = tempDir('holo shell path ');
    const p = places(root);
    if (bashrc !== null) writeFileSync(join(root, '.bashrc'), bashrc);
    return { root, p, bashrc: join(root, '.bashrc'), zshrc: join(root, '.zshrc') };
  }

  it('adds ~/.local/bin to a new terminal’s PATH, once, and takes exactly its lines off again', () => {
    const { p, bashrc, zshrc } = made();
    const env = { PATH, SHELL: '/bin/bash' };
    expect(addToShellPath(p, env)).toEqual([bashrc]);
    expect(inShellPath(p)).toBe(true);
    // zsh isn't this person's shell and has no startup file: it isn't made
    expect(existsSync(zshrc)).toBe(false);
    expect(pathAfter(bashrc)).toBe(`${p.bin}:${PATH}`);
    // already there in a new terminal (signed in again): not added twice
    expect(pathAfter(bashrc, `${p.bin}:${PATH}`)).toBe(`${p.bin}:${PATH}`);
    // installed again: the lines aren't written twice
    expect(addToShellPath(p, env)).toEqual([]);
    expect(readFileSync(bashrc, 'utf8').split('HO[LO] Desk').length).toBe(2);
    removeFromShellPath(p);
    expect(readFileSync(bashrc, 'utf8')).toBe('# my own settings\nalias ll="ls -l"\n');
    expect(inShellPath(p)).toBe(false);
  });

  it('changes nothing when ~/.local/bin is on the PATH already', () => {
    const { p, bashrc } = made();
    expect(addToShellPath(p, { PATH: `${p.bin}:${PATH}`, SHELL: '/bin/bash' })).toEqual([]);
    expect(readFileSync(bashrc, 'utf8')).toBe('# my own settings\nalias ll="ls -l"\n');
  });

  it('makes the startup file of the person’s own shell when it’s missing, and leaves the other alone', () => {
    const { p, zshrc, bashrc } = made(null);
    expect(addToShellPath(p, { PATH, SHELL: '/usr/bin/zsh' })).toEqual([zshrc]);
    expect(existsSync(bashrc)).toBe(false);
    expect(pathAfter(zshrc)).toBe(`${p.bin}:${PATH}`);
  });

  it('quotes a folder with spaces, quotes and dollars as the shell reads it', () => {
    const { root } = made();
    const odd = join(root, 'a "b" $c `d`', '.local', 'bin');
    const file = join(root, 'rc');
    writeFileSync(file, pathLines(odd));
    expect(pathAfter(file)).toBe(`${odd}:${PATH}`);
  });

  it('says how to type holo in this terminal, and that a new one finds it', () => {
    const lines = linuxInstalled('/u/jane/.local/bin', { HOME: '/u/jane', PATH }, true);
    expect(lines.slice(1)).toEqual([
      '  In a new terminal: holo host status, holo host stop, holo host update. Your songs stay on this computer.',
      '  In this one, type holo with its folder: ~/.local/bin/holo host status',
    ]);
  });
});
