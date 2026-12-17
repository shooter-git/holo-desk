/**
 * Installing HO[LO] here: holo.env kept as the person left it, a port of its own when 47800 is taken, a
 * re-install over an earlier version keeping that one on trial, the icon, the PATH entry added and taken
 * off, what the entry in Installed apps says, and the installer script itself (ASCII, no exit: it runs in
 * the person's own window). On Windows, the sign-in task, a Start menu entry, the Installed apps entry
 * and PATH are made and removed for real, under names of the tests' own.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  choosePort,
  envLine,
  envValue,
  icoFromPngs,
  makeCurrent,
  mergeEnv,
  refreshIcon,
  writeEnv,
  writeIcon,
  writeWrappers,
} from '../src/install/common.ts';
import {
  changeUserPath,
  powershell,
  REMOVE_WAIT_S,
  readUninstall,
  registerTask,
  registerUninstall,
  removeAfterExit,
  removerCommand,
  removeShortcut,
  removeTask,
  removeUninstall,
  taskAction,
  taskXml,
  uninstallValues,
  withoutPathEntry,
  withPathEntry,
  writeShortcut,
} from '../src/install/windows.ts';
import { layout, readPointer } from '../src/layout.ts';
import { entryStarts } from '../src/os.ts';
import { windowsPowerShellEnv } from '../src/powershell.ts';
import { readState } from '../src/update.ts';
import { cleanUp, standIn, tempDir, win } from './made-up.ts';

afterAll(cleanUp);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits until `ok()`, at most `ms`. */
const until = async (ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await sleep(250);
};

/** A PNG's first bytes, enough for its header: a w x h image. */
const png = (w: number, h: number) => {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

describe('holo.env', () => {
  it('gets what it lacks, and keeps what the person set', () => {
    const text = '# mine\nHOLO_PORT=47999\nexport MY_THING="a b"\n';
    const merged = mergeEnv(text, { HOLO_PORT: '47800', HOLO_INSTALL: 'installer' });
    expect(merged).toBe('# mine\nHOLO_PORT=47999\nexport MY_THING="a b"\nHOLO_INSTALL=`installer`\n');
    expect(mergeEnv(merged, { HOLO_INSTALL: 'installer' })).toBe(merged);
    expect(mergeEnv('A=1', { B: '2' })).toBe('A=1\nB=`2`\n');
    expect(envValue(merged, 'HOLO_PORT')).toBe('47999');
    expect(envValue(merged, 'MY_THING')).toBe('a b');
    expect(envValue(merged, 'NONE')).toBeUndefined();
    // read as the server reads it: a comment after a value isn't part of it
    expect(envValue('HOLO_PORT=47810 # mine\n', 'HOLO_PORT')).toBe('47810');
  });

  it('keeps a folder named with #, an apostrophe, \\n or a backtick whole, as node --env-file reads it', () => {
    const folders = [
      'C:\\Users\\C#dev\\AppData\\Local\\HOLO\\data',
      "C:\\Users\\O'Brien #1\\AppData\\Local\\HOLO\\data",
      'C:\\Users\\nina\\AppData\\Local\\HOLO\\data',
      'D:\\Music `live` #2\\HOLO\\data',
      'C:\\Users\\Zoë & 100%\\AppData\\Local\\HOLO\\data',
    ];
    const dir = tempDir('holo-env-quoting-');
    const file = join(dir, 'holo.env');
    writeFileSync(file, folders.map((f, i) => envLine(`F${i}`, f)).join('\n'));
    const text = readFileSync(file, 'utf8');
    for (const [i, f] of folders.entries()) expect(envValue(text, `F${i}`)).toBe(f);
    const keys = folders.map((_, i) => `F${i}`);
    const r = spawnSync(
      process.execPath,
      [`--env-file=${file}`, '-e', `console.log(JSON.stringify(${JSON.stringify(keys)}.map((k) => process.env[k])))`],
      { encoding: 'utf8' },
    );
    expect(JSON.parse(r.stdout)).toEqual(folders);
  });

  it('names a port of its own when 47800 is taken, and keeps one it has', async () => {
    expect(await choosePort(undefined, async () => true)).toBe(47800);
    expect(await choosePort(undefined, async (p) => p !== 47800 && p !== 47810)).toBe(47811);
    expect(await choosePort('47999', async () => false)).toBe(47999);
  });

  it('is written with the copy’s own folders, and the folders made', async () => {
    const home = tempDir('holo-install-env-');
    const L = layout(home);
    expect(await writeEnv(home, async () => true)).toEqual({ port: 47800, moved: false });
    const text = readFileSync(L.env, 'utf8');
    expect(envValue(text, 'HOLO_INSTALL')).toBe('installer');
    expect(envValue(text, 'HOLO_DATA_DIR')).toBe(L.data);
    expect(envValue(text, 'HOLO_CREATIONS_DIR')).toBe(L.creations);
    for (const d of [L.data, L.creations, L.logs]) expect(existsSync(d)).toBe(true);
    // the agent's workspaces in the copy's own folder, so uninstalling takes them
    expect(envValue(text, 'HOLO_AGENT_DIR')).toBe(L.agent);
  });

  it('leaves the agent’s workspaces where they are for a copy installed before there was a folder for them', async () => {
    const home = tempDir('holo-install-env-');
    const L = layout(home);
    // installed before: its holo.env has no HOLO_AGENT_DIR (its conversations' workspaces are in the user's cache)
    writeFileSync(L.env, `HOLO_INSTALL=installer\nHOLO_DATA_DIR=${L.data}\nHOLO_PORT=47800\n`);
    await writeEnv(home, async () => true);
    expect(envValue(readFileSync(L.env, 'utf8'), 'HOLO_AGENT_DIR')).toBeUndefined();
    // one that has it keeps it
    writeFileSync(L.env, `HOLO_INSTALL=installer\nHOLO_AGENT_DIR=${L.agent}\nHOLO_PORT=47800\n`);
    await writeEnv(home, async () => true);
    expect(envValue(readFileSync(L.env, 'utf8'), 'HOLO_AGENT_DIR')).toBe(L.agent);
  });
});

describe('the version an install puts in place', () => {
  it('is current; over an earlier one, that one is kept on trial', () => {
    const home = tempDir('holo-install-current-');
    const L = layout(home);
    expect(makeCurrent(home, { version: '1.0.0', node: '24' })).toBe('new');
    expect(existsSync(L.trial)).toBe(false);
    expect(makeCurrent(home, { version: '1.0.0', node: '24' })).toBe('same');
    standIn(L.version('1.0.0'), '1.0.0');
    expect(makeCurrent(home, { version: '2.0.0', node: '24' })).toBe('switched');
    expect(readPointer(L.current)?.version).toBe('2.0.0');
    expect(readPointer(L.trial)?.version).toBe('1.0.0');
    expect(readState(L.state)).toMatchObject({ trying: '2.0.0', previous: { version: '1.0.0', node: '24' } });
  });

  it('gets the bin/ wrappers for this system', () => {
    const home = tempDir('holo-install-bin-');
    writeWrappers(home, 'win32');
    expect(readFileSync(join(home, 'bin', 'holo-host.cmd'), 'utf8')).toMatch(/^@echo off\r\n/);
    writeWrappers(home, 'linux');
    expect(readFileSync(join(home, 'bin', 'holo'), 'utf8')).toMatch(/^#!\/bin\/sh\n/);
  });
});

describe('the icon', () => {
  it('is an .ico of the studio’s PNG icons', () => {
    const ico = icoFromPngs([png(32, 32), png(256, 256)]);
    expect(ico.readUInt16LE(2)).toBe(1); // an icon
    expect(ico.readUInt16LE(4)).toBe(2);
    expect(ico.readUInt8(6)).toBe(32);
    expect(ico.readUInt8(6 + 16)).toBe(0); // 256 is written as 0
    expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32); // the first image right after the entries
    expect(() => icoFromPngs([Buffer.from('not a png at all, nope')])).toThrow();
  });

  it('is made from the version’s own icons, when it has them', () => {
    const home = tempDir('holo-install-icon-');
    expect(writeIcon(home, '1.0.0')).toBeNull();
    const icons = join(layout(home).version('1.0.0'), 'apps', 'web', 'dist', 'icons');
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, 'icon-192.png'), png(192, 192));
    const file = writeIcon(home, '1.0.0');
    expect(file && readFileSync(file).readUInt8(6)).toBe(192);
  });

  it('is kept to the copy that runs, only where it was installed', () => {
    const home = tempDir('holo-install-icon-');
    const icons = join(layout(home).version('1.0.0'), 'apps', 'web', 'dist', 'icons');
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, 'icon-192.png'), png(192, 192));
    refreshIcon(home, '1.0.0');
    expect(existsSync(join(home, 'holo.ico'))).toBe(false);
    writeFileSync(join(home, 'holo.ico'), 'an older one');
    refreshIcon(home, '1.0.0');
    expect(readFileSync(join(home, 'holo.ico')).readUInt8(6)).toBe(192);
  });
});

describe('Windows’ part, as written', () => {
  it('adds bin\\ to PATH once, and takes it off, leaving the rest as it was', () => {
    const raw = '%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Tools;';
    const dir = 'C:\\Users\\Jane Doe\\AppData\\Local\\HOLO\\bin';
    const added = withPathEntry(raw, dir);
    expect(added).toBe(`%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Tools;${dir}`);
    expect(withPathEntry(added, `${dir.toLowerCase()}\\`)).toBe(added);
    expect(withoutPathEntry(added, dir)).toBe('%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Tools');
    expect(withPathEntry('', dir)).toBe(dir);
  });

  it('starts the wrapper from bin\\ by name: no path for the console host to lose', () => {
    const home = 'C:\\Users\\Tom & Jerry\\AppData\\Local\\HOLO';
    const a = taskAction(home);
    expect(a.args).toBe('--headless cmd.exe /d /c .\\holo-host.cmd');
    expect(a.dir).toBe(`${home}\\bin`);
    expect(a.path).toMatch(/conhost\.exe$/i);
    // and it's known for this copy's own: its working directory is this copy's bin\
    const xml = `<Exec><Command>${a.path}</Command><Arguments>${a.args}</Arguments><WorkingDirectory>${a.dir.replace('&', '&amp;')}</WorkingDirectory></Exec>`;
    expect(entryStarts(xml, home, 'win32')).toBe(true);
    expect(entryStarts(xml, `${home}-test`, 'win32')).toBe(false);
  });

  it('lists it in Installed apps with its version, size, and an uninstall that asks about songs', () => {
    const v = uninstallValues('C:\\Users\\Jane Doe\\AppData\\Local\\HOLO', '0.13.0', 412_345.6, null);
    expect(v).toMatchObject({
      DisplayName: 'HO[LO] Desk',
      DisplayVersion: '0.13.0',
      InstallLocation: 'C:\\Users\\Jane Doe\\AppData\\Local\\HOLO',
      UninstallString: '"C:\\Users\\Jane Doe\\AppData\\Local\\HOLO\\bin\\holo.cmd" host uninstall --pause',
      QuietUninstallString: '"C:\\Users\\Jane Doe\\AppData\\Local\\HOLO\\bin\\holo.cmd" host uninstall --yes',
      NoModify: 1,
      NoRepair: 1,
      EstimatedSize: 412_346,
    });
    expect(v.DisplayIcon).toBeUndefined();
  });

  it('removes what’s left once the uninstall’s Node has ended, however long its window waits', () => {
    const home = 'C:\\Users\\Zoë & 100%\\AppData\\Local\\HOLO';
    const dirs = [`${home}\\node`, `${home}\\bin`];
    const { line, env } = removerCommand(dirs, home, 4321);
    expect(env).toEqual({
      HOLO_RM_1: dirs[0],
      HOLO_RM_2: dirs[1],
      HOLO_RM_HOME: home,
      HOLO_RM_PID: '4321',
      HOLO_RM_WAIT_S: String(REMOVE_WAIT_S),
    });
    // the paths and the pid only in its environment: the line is the same for any (cmd reads its text in
    // the console's code page, and expands a % in it), and plain ASCII
    expect(removerCommand(['D:\\x\\node', 'D:\\x\\bin'], 'D:\\x', 1).line).toBe(line);
    expect(line).toMatch(/^[ -~]+$/);
    // first the wait: Windows PowerShell's, its script given as base64 (UTF-16), started by full path
    const wait =
      /^"%SystemRoot%\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe" -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+=*) & /.exec(
        line,
      );
    expect(wait).not.toBeNull();
    const script = Buffer.from(wait?.[1] ?? '', 'base64').toString('utf16le');
    expect(script).toContain('Get-Process -Id ([int]$env:HOLO_RM_PID) -ErrorAction Stop');
    expect(script).toContain('Wait-Process -InputObject $p -Timeout ([int]$env:HOLO_RM_WAIT_S)');
    // never a process given that pid after the uninstall's ended (one started after the wait did)
    expect(script).toContain('$t -lt (Get-Process -Id $PID).StartTime');
    // and whatever goes wrong there, the removal goes on
    expect(script).toMatch(/^\$ErrorActionPreference = 'SilentlyContinue'\ntry \{[\s\S]*\} catch \{ \}$/);
    // capped: a few hours, within what Wait-Process takes (32767 s)
    expect(REMOVE_WAIT_S).toBeGreaterThanOrEqual(3600);
    expect(REMOVE_WAIT_S).toBeLessThanOrEqual(32767);
    // then a moment for the cmd running holo.cmd to read its end, each folder in order (ten tries,
    // a second apart), and the folder itself last, if it's empty
    const at = (s: string) => line.indexOf(s);
    expect(at('ping -n 3 127.0.0.1 >nul')).toBeGreaterThan(at('-EncodedCommand'));
    expect(at('rmdir /s /q "%HOLO_RM_1%"')).toBeGreaterThan(at('ping -n 3 127.0.0.1 >nul'));
    expect(at('rmdir /s /q "%HOLO_RM_2%"')).toBeGreaterThan(at('rmdir /s /q "%HOLO_RM_1%"'));
    expect(line.endsWith(' & rmdir "%HOLO_RM_HOME%" 2>nul')).toBe(true);
    expect(
      line.match(
        /for \/l %i in \(1,1,10\) do \(if exist "%HOLO_RM_\d%" \(rmdir \/s \/q "%HOLO_RM_\d%" 2>nul & if exist "%HOLO_RM_\d%" ping -n 2 127\.0\.0\.1 >nul\)\)/g,
      ),
    ).toHaveLength(2);
  });
});

describe('Windows PowerShell started from HO[LO]', () => {
  it('gets this environment without PowerShell 7’s module path, whatever its case', () => {
    const env = windowsPowerShellEnv(
      { HOLO_X: 'x' },
      { PSModulePath: 'C:\\pwsh7\\Modules', PSMODULEPATH: 'y', Path: 'C:\\Windows' },
    );
    expect(env).toEqual({ Path: 'C:\\Windows', HOLO_X: 'x' });
  });
});

describe('the installer script', () => {
  const script = readFileSync(
    join(import.meta.dirname, '..', '..', '..', 'deploy', 'installer', 'install.ps1'),
    'utf8',
  );

  it('is plain ASCII (Windows PowerShell 5.1 reads it in the console’s code page)', () => {
    expect([...script].filter((c) => c.charCodeAt(0) > 126 && c !== '\n')).toEqual([]);
  });

  it('runs as one block and never exits (it runs in the person’s own window, through iex)', () => {
    const code = script
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n')
      .trim();
    expect(code.startsWith('& {')).toBe(true);
    expect(code.endsWith('}')).toBe(true);
    expect(code).not.toMatch(/\bexit\b/i);
    // PowerShell's own variables, never reused (names ignore case: $home is $HOME)
    expect(code).not.toMatch(/\$(home|args|input|host|error|pid|profile|pwd|matches|this)\s*=/i);
    expect(code).not.toMatch(/foreach\s*\(\s*\$(home|args|input|host|error|pid|matches|this)\b/i);
    expect(code).not.toMatch(/\[[a-z]+\]\s*\$(home|args|input|host|error|pid)\b/i); // a parameter
  });
});

describe.runIf(win)('Windows’ part, for real', () => {
  const id = `${process.pid}-${Date.now()}`;
  const names = {
    task: `HOLO Desk test ${id}`,
    desk: `HO[LO] Desk test ${id}`,
    engine: `HO[LO] Engine test ${id}`,
    uninstallKey: `HOLO-Desk-test-${id}`,
  };
  afterAll(() => {
    removeTask(names);
    removeShortcut(names.desk);
    removeUninstall(names);
  });

  it('registers the sign-in task: this user, while signed in, as long as it runs, never twice', () => {
    const home = tempDir('holo install task ');
    registerTask(home, names);
    const xml = taskXml(names);
    expect(xml).toMatch(/<LogonTrigger>/);
    expect(xml).toMatch(/<LogonType>InteractiveToken<\/LogonType>/);
    expect(xml).toMatch(/<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
    expect(xml).toMatch(/<Priority>4<\/Priority>/);
    expect(xml).toMatch(/<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
    expect(xml).toMatch(/<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/);
    expect(entryStarts(xml, home, 'win32')).toBe(true);
    removeTask(names);
    expect(taskXml(names)).toBe('');
  }, 60_000);

  it('makes a Start menu entry with brackets in its name, and removes it', () => {
    const file = writeShortcut({
      name: names.desk,
      target: 'C:\\Windows\\notepad.exe',
      dir: 'C:\\Windows',
      description: 'test',
    });
    expect(file).toMatch(/Start Menu\\Programs\\HO\[LO\] Desk test/);
    expect(existsSync(file)).toBe(true);
    removeShortcut(names.desk);
    expect(existsSync(file)).toBe(false);
  }, 60_000);

  it('lists it in Installed apps, and removes it', () => {
    registerUninstall(uninstallValues('C:\\x', '9.9.9', 1234, null), names);
    expect(readUninstall(names)).toMatchObject({
      DisplayName: 'HO[LO] Desk',
      DisplayVersion: '9.9.9',
      NoModify: 1,
      EstimatedSize: 1234,
    });
    removeUninstall(names);
    expect(readUninstall(names)).toBeNull();
  }, 60_000);

  it('adds to the user’s PATH as stored, %NAME%s unexpanded, and takes it off', () => {
    const dir = tempDir('holo path ');
    const raw = () =>
      Buffer.from(
        powershell(
          `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)))`,
        ).out.trim(),
        'base64',
      ).toString('utf8');
    const before = raw();
    changeUserPath((r) => withPathEntry(r, dir));
    expect(raw()).toBe(withPathEntry(before, dir));
    changeUserPath((r) => withoutPathEntry(r, dir));
    expect(raw()).toBe(withoutPathEntry(withPathEntry(before, dir), dir));
  }, 60_000);

  it('removes what’s left only once the uninstall’s Node has ended, however long that takes', async () => {
    const home = tempDir('holo remove after Zo\u00eb & 100% ');
    const node = join(home, 'node', 'v0', 'node.exe');
    mkdirSync(join(node, '..'), { recursive: true });
    // (a copy, not a link: a link is the same file as the Node running these tests, which stays in use)
    copyFileSync(process.execPath, node);
    mkdirSync(join(home, 'bin'));
    writeFileSync(join(home, 'bin', 'holo.cmd'), '@echo off\r\n');
    // the uninstall's own Node, its node.exe in use until it ends 20 s on (its window waiting for Enter)
    const child = spawn(node, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
    const ended = new Promise((r) => child.on('exit', r));
    removeAfterExit([join(home, 'node'), join(home, 'bin')], home, child.pid as number);
    // well past what it waited before (3 s, then ten tries a second apart): nothing gone while it runs
    await sleep(16_000);
    expect(existsSync(join(home, 'bin'))).toBe(true);
    expect(existsSync(node)).toBe(true);
    await ended;
    // then all of it, and the folder
    await until(() => !existsSync(home), 30_000);
    expect(existsSync(home)).toBe(false);
  }, 90_000);

  it('removes what’s left at once when the uninstall’s Node has already ended', async () => {
    const home = tempDir('holo remove after ');
    mkdirSync(join(home, 'bin'));
    writeFileSync(join(home, 'bin', 'holo.cmd'), '@echo off\r\n');
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((r) => child.on('exit', r));
    removeAfterExit([join(home, 'bin')], home, child.pid as number);
    await until(() => !existsSync(home), 20_000);
    expect(existsSync(home)).toBe(false);
  }, 60_000);
});
