/**
 * HO[LO] Engine starting when you sign in (sign-in.ts): what it writes on each system, quoted so a path
 * or an address with spaces, quotes, % or & stays itself, its own flags never written in; the script it
 * writes for Linux run for real; and taken away again.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/server.ts';
import { signInFiles, signInPlaces, startAtSignIn, stopAtSignIn } from '../src/sign-in.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-sign-in-'));
  dirs.push(d);
  return d;
};
const ARGS = ['--serve', 'https://studio.example:47801/?a=1&b=50%', '--name', 'Plugin PC', '--start-at-sign-in'];

describe('HO[LO] Engine starting when you sign in', () => {
  it('takes the flags', () => {
    expect(parseArgs(['--serve', 'https://s', '--start-at-sign-in'])).toMatchObject({
      signIn: 'start',
      serve: 'https://s',
    });
    expect(parseArgs(['--no-start-at-sign-in'])).toMatchObject({ signIn: 'stop' });
    expect(parseArgs([])).toMatchObject({ signIn: null });
  });

  it('writes a Startup command and a script beside its settings on Windows, % and & kept as they are', () => {
    const places = signInPlaces('win32', { APPDATA: 'C:\\Users\\Jo & Co\\AppData\\Roaming' }, 'C:\\Users\\Jo & Co');
    expect(places.entry).toBe(
      join(
        'C:\\Users\\Jo & Co\\AppData\\Roaming',
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
        'Startup',
        'HOLO Engine.cmd',
      ),
    );
    const [script, entry] = signInFiles('C:\\Users\\Jo & Co\\HOLO\\engine\\holo-engine.exe', ARGS, 'win32', places);
    expect(script?.file).toBe(places.script);
    expect(script?.text.split('\r\n')).toContain(
      `"C:\\Users\\Jo & Co\\HOLO\\engine\\holo-engine.exe" "--serve" "https://studio.example:47801/?a=1&b=50%%" "--name" "Plugin PC" >> "${places.log}" 2>&1`,
    );
    expect(script?.text).not.toContain('start-at-sign-in"');
    expect(entry?.file).toBe(places.entry);
    expect(entry?.text.split('\r\n')).toContain(`start "HO[LO] Engine" /min cmd /d /c call "${places.script}"`);
  });

  it('writes a LaunchAgent on macOS, started again only after an error', () => {
    const places = signInPlaces('darwin', {}, '/opt/holo-test/home');
    expect(places.entry).toBe(join('/opt/holo-test/home', 'Library', 'LaunchAgents', 'org.holo-desk.engine.plist'));
    const [plist] = signInFiles('/opt/holo-test/home/.local/share/holo/engine/holo-engine', ARGS, 'darwin', places);
    expect(plist?.text).toContain(
      '<array><string>/opt/holo-test/home/.local/share/holo/engine/holo-engine</string><string>--serve</string><string>https://studio.example:47801/?a=1&amp;b=50%</string><string>--name</string><string>Plugin PC</string></array>',
    );
    expect(plist?.text).toContain('<key>SuccessfulExit</key><false/>');
    expect(plist?.text).toContain(`<key>StandardOutPath</key><string>${places.log}</string>`);
  });

  it('writes an autostart entry and a script on Linux, which starts the Engine with its arguments whole', () => {
    const home = temp();
    const places = signInPlaces('linux', { XDG_CONFIG_HOME: join(home, "it's config") }, home);
    // a stand-in Engine: says what it was given, one argument a line
    // (quotes where a file's name may have them: not on Windows)
    const exe = join(home, process.platform === 'win32' ? "an engine's here" : 'an "engine" here');
    writeFileSync(exe, '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n');
    spawnSync('chmod', ['755', exe]);
    const said = startAtSignIn(exe, ARGS, { platform: 'linux', places, start: false });
    expect(said[0]).toContain(places.entry);
    expect(said.join(' ')).toContain('approve it there in Settings › Other devices');
    const desktop = readFileSync(places.entry, 'utf8');
    expect(desktop).toContain(`Exec=/bin/sh "${(places.script as string).replace(/(["`$\\])/g, '\\$1')}"`);
    expect(desktop).toContain('X-GNOME-Autostart-enabled=true');
    if (process.platform !== 'win32') {
      expect(spawnSync('/bin/sh', [places.script as string]).status).toBe(0);
      expect(readFileSync(places.log, 'utf8').split('\n')).toEqual([
        '--serve',
        'https://studio.example:47801/?a=1&b=50%',
        '--name',
        'Plugin PC',
        '',
      ]);
    }
    expect(stopAtSignIn({ platform: 'linux', places })[0]).toBe(
      'HO[LO] Engine no longer starts when you sign in. One running now keeps running until you quit it.',
    );
    expect(existsSync(places.entry)).toBe(false);
    expect(existsSync(places.script as string)).toBe(false);
    expect(stopAtSignIn({ platform: 'linux', places })[0]).toBe('HO[LO] Engine wasn’t starting when you sign in.');
  });
});
