/**
 * Finding the harnesses on Windows: Windows' own `Path` reaches them (names there ignore case), the PATH
 * a new sign-in would have is looked through (an installer's folder, found without a restart), each
 * vendor's Windows folder is looked in, a launcher that can't be resolved doesn't hide a program
 * further on, and npm's and Cursor's .cmd launchers are run as what they start, never through cmd.
 * The launchers' texts are the vendors' own, as their Windows installers write them. A private home
 * there is USERPROFILE and its kin, replacing the runner's whatever their capitals.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { antigravitySpec } from '../src/harness/antigravity.ts';
import { claudeSpec } from '../src/harness/claude.ts';
import { codexSpec } from '../src/harness/codex.ts';
import { cursorSpec } from '../src/harness/cursor.ts';
import { allowed, harnessEnv, homeEnv } from '../src/harness/env.ts';
import { candidates, findBinary, pathOf, resolveShim, signInPath, windowsDir } from '../src/harness/process.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-win-harness-'));
  dirs.push(d);
  return d;
};
const file = (path: string, text = 'x') => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
};

/** Cursor's cursor-agent.cmd, as its Windows installer writes it. */
const CURSOR_CMD = `@echo off
rem cursor-agent-promote-staged
if exist "%~dp0versions\\promote-staged.cmd" call "%~dp0versions\\promote-staged.cmd"
if errorlevel 1 exit /b 1
@echo off
setlocal enabledelayedexpansion
set "CURSOR_INVOKED_AS=%~nx0"

REM Get the directory of this script
set "SCRIPT_DIR=%~dp0"
REM Remove trailing backslash
if "%SCRIPT_DIR:~-1%"=="\\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"

%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\\cursor-agent.ps1" %*
`;

/** npm's shim for a package's script, as npm (cmd-shim) writes it. */
const NPM_CMD = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`;

describe('a harness’s environment on Windows', () => {
  it('keeps Windows’ own Path (its capitals aren’t PATH’s), cleaned as on any computer', () => {
    expect(allowed('codex', 'Path', 'win32')).toBe(true);
    expect(allowed('codex', 'path', 'win32')).toBe(true);
    expect(allowed('codex', 'Path', 'linux')).toBe(false);
    const env = harnessEnv(
      'codex',
      {},
      { Path: 'C:\\Windows\\System32;relative;C:\\repo\\node_modules\\.bin;C:\\Tools', OTHER: 'no' },
      'win32',
    );
    expect(env.Path).toBe('C:\\Windows\\System32;C:\\Tools');
    expect(env.OTHER).toBeUndefined();
  });
});

describe('a private home on Windows', () => {
  it('is USERPROFILE, with HOME, HOMEDRIVE and HOMEPATH to match, on a drive or a share', () => {
    expect(homeEnv('D:\\HOLO\\agent\\home', 'win32')).toEqual({
      USERPROFILE: 'D:\\HOLO\\agent\\home',
      HOME: 'D:\\HOLO\\agent\\home',
      HOMEDRIVE: 'D:',
      HOMEPATH: '\\HOLO\\agent\\home',
    });
    expect(homeEnv('\\\\server\\share\\home', 'win32')).toMatchObject({
      HOMEDRIVE: '\\\\server\\share',
      HOMEPATH: '\\home',
    });
    expect(homeEnv('/srv/home', 'linux')).toEqual({ HOME: '/srv/home' });
  });

  it('replaces the runner’s own whatever their capitals, and leaves APPDATA and LOCALAPPDATA', () => {
    const env = harnessEnv(
      'cursor',
      homeEnv('D:\\private', 'win32'),
      {
        UserProfile: 'D:\\real',
        homedrive: 'D:',
        HomePath: '\\real',
        APPDATA: 'D:\\real\\AppData\\Roaming',
        LOCALAPPDATA: 'D:\\real\\AppData\\Local',
        Path: 'D:\\Tools',
      },
      'win32',
    );
    const home = Object.entries(env).filter(([k]) => /^(userprofile|home|homedrive|homepath)$/i.test(k));
    expect(Object.fromEntries(home)).toEqual({
      USERPROFILE: 'D:\\private',
      HOME: 'D:\\private',
      HOMEDRIVE: 'D:',
      HOMEPATH: '\\private',
    });
    expect(env.APPDATA).toBe('D:\\real\\AppData\\Roaming');
    expect(env.LOCALAPPDATA).toBe('D:\\real\\AppData\\Local');
    // nothing else is touched: Windows' own Path stays, under its own name
    expect(env.Path).toBe('D:\\Tools');
    expect(env.PATH).toBeUndefined();
    // elsewhere, names keep their capitals: nothing is taken for another
    expect(harnessEnv('cursor', { HOME: '/private' }, { home: '/real', HOME: '/real' }, 'linux')).toMatchObject({
      HOME: '/private',
    });
  });
});

describe('where a harness is looked for on Windows', () => {
  it('reads PATH whatever its capitals, then the PATH a new sign-in would have, then the vendor’s folders', () => {
    expect(pathOf({ Path: 'a;b' })).toBe('a;b');
    expect(pathOf({ PATH: 'c' })).toBe('c');
    const list = candidates(['agy'], ['D:\\vendor'], undefined, { Path: 'C:\\one' }, 'win32', () => ['C:\\fresh']);
    expect(list.map((p) => p.replace(/\//g, '\\'))).toEqual([
      'C:\\one\\agy.exe',
      'C:\\one\\agy.cmd',
      'C:\\one\\agy',
      'C:\\fresh\\agy.exe',
      'C:\\fresh\\agy.cmd',
      'C:\\fresh\\agy',
      'D:\\vendor\\agy.exe',
      'D:\\vendor\\agy.cmd',
      'D:\\vendor\\agy',
    ]);
  });

  it('reads the sign-in’s PATH again at most every 30 seconds', () => {
    let reads = 0;
    const read = () => {
      reads++;
      return [`C:\\read${reads}`];
    };
    expect(signInPath({}, read, 1_000_000)).toEqual(['C:\\read1']);
    expect(signInPath({}, read, 1_010_000)).toEqual(['C:\\read1']);
    expect(signInPath({}, read, 1_040_001)).toEqual(['C:\\read2']);
  });

  it('knows each vendor’s Windows folder, from the user’s app data', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\Jane\\AppData\\Local', APPDATA: 'C:\\Users\\Jane\\AppData\\Roaming' };
    expect(windowsDir(env, 'win32', 'LOCALAPPDATA', 'agy', 'bin')).toEqual([
      join('C:\\Users\\Jane\\AppData\\Local', 'agy', 'bin'),
    ]);
    expect(windowsDir({ localappdata: 'C:\\L' }, 'win32', 'LOCALAPPDATA', 'x')).toEqual([join('C:\\L', 'x')]);
    expect(windowsDir(env, 'linux', 'LOCALAPPDATA', 'agy', 'bin')).toEqual([]);
    expect(windowsDir({}, 'win32', 'APPDATA', 'npm')).toEqual([]);
  });

  it('finds each harness where its Windows installer puts it, off PATH', () => {
    const local = temp();
    const roaming = temp();
    const profile = temp();
    const env = { LOCALAPPDATA: local, APPDATA: roaming, USERPROFILE: profile, HOME: profile, Path: '' };
    const codex = file(join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'));
    const agy = file(join(local, 'agy', 'bin', 'agy.exe'));
    const claude = file(join(profile, '.local', 'bin', 'claude.exe'));
    file(join(local, 'cursor-agent', 'cursor-agent.cmd'), CURSOR_CMD);
    const cursorNode = file(join(local, 'cursor-agent', 'versions', '2026.11.22-e9042b2', 'node.exe'));
    const noFresh = { ...env };
    const found = (spec: { find(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): unknown }) =>
      spec.find(noFresh, 'win32') as { binary?: { path: string; prefix: string[]; env?: Record<string, string> } };
    expect(found(codexSpec()).binary?.path).toBe(codex);
    expect(found(antigravitySpec()).binary?.path).toBe(agy);
    expect(found(claudeSpec()).binary?.path).toBe(claude);
    expect(found(cursorSpec()).binary).toEqual({
      path: cursorNode,
      prefix: [join(local, 'cursor-agent', 'versions', '2026.11.22-e9042b2', 'index.js')],
      env: { CURSOR_INVOKED_AS: 'cursor-agent.cmd' },
    });
  });
});

describe('a launcher (.cmd) on Windows', () => {
  it('is run as what it starts: npm’s, quoted or not, as node with its script', () => {
    const dir = temp();
    const script = file(join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'));
    const shim = file(join(dir, 'codex.cmd'), NPM_CMD);
    expect(resolveShim(shim, NPM_CMD, 'C:\\node.exe')).toEqual({ path: 'C:\\node.exe', prefix: [script] });
    const unquoted = NPM_CMD.replace(
      /"%dp0%\\node_modules\\@openai\\codex\\bin\\codex\.js"/,
      '%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js',
    );
    expect(resolveShim(shim, unquoted, 'C:\\node.exe')).toEqual({ path: 'C:\\node.exe', prefix: [script] });
  });

  it('is run as what it starts: Cursor’s, as its newest version’s node with index.js', () => {
    const dir = temp();
    const cmd = file(join(dir, 'cursor-agent.cmd'), CURSOR_CMD);
    const versions = join(dir, 'versions');
    for (const v of ['2026.11.22-e9042b2', '2026.11.30-01-02-03-abc1234', '2026.11.9-0aa']) {
      file(join(versions, v, 'node.exe'));
      file(join(versions, v, 'index.js'));
    }
    // staged and set aside trees, and a folder that isn't a version: never picked
    file(join(versions, '2026.12.01-ffff.new', 'node.exe'));
    file(join(versions, '2026.12.02-eeee.previous', 'node.exe'));
    mkdirSync(join(versions, 'pending-launchers'), { recursive: true });
    expect(resolveShim(cmd, CURSOR_CMD)).toEqual({
      path: join(versions, '2026.11.30-01-02-03-abc1234', 'node.exe'),
      prefix: [join(versions, '2026.11.30-01-02-03-abc1234', 'index.js')],
      env: { CURSOR_INVOKED_AS: 'cursor-agent.cmd' },
    });
    // with none installed, there's nothing to run
    expect(resolveShim(join(temp(), 'cursor-agent.cmd'), CURSOR_CMD)).toBeNull();
  });

  it('that can’t be resolved doesn’t hide a program further on, and is said only when there’s none', () => {
    const a = temp();
    const b = temp();
    const odd = file(join(a, 'agy.cmd'), '@echo off\r\nsomething-else.exe %*\r\n');
    const exe = file(join(b, 'agy.exe'));
    expect(findBinary([odd, exe], 'win32')).toEqual({ binary: { path: exe, prefix: [] } });
    expect(findBinary([odd], 'win32')).toEqual({ unresolved: odd });
    expect(findBinary([join(b, 'none.exe')], 'win32')).toBeNull();
  });
});
