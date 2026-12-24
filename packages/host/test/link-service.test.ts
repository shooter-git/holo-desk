/**
 * What keeps `holo link` going in the background (link-service.ts): what's written on each system, its
 * words quoted so a path with spaces, %, & or $ stays itself; the script it writes for Windows' cmd and
 * the unit's restarts said as they should be; and only an installed copy's own taken away with it.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  linkCmd,
  linkEntry,
  linkPlist,
  linkServiceOf,
  linkServiceOn,
  linkServiceWorks,
  linkUnit,
  removeLinkService,
  startLinkService,
} from '../src/link-service.ts';

const dir = mkdtempSync(join(tmpdir(), 'holo-link-service-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const c = { exe: '/opt/my "HO" & $HOLO/bin/holo', args: ['link', 'run', '--file', '/data/100% mine/links.json'] };

describe('keeping holo link going in the background', () => {
  it('is a unit that starts at sign-in and again after an error, never after a stop', () => {
    const unit = linkUnit(c);
    expect(unit).toContain(
      'ExecStart="/opt/my \\"HO\\" & $$HOLO/bin/holo" "link" "run" "--file" "/data/100%% mine/links.json"\n',
    );
    expect(unit).toContain('Restart=on-failure\n');
    expect(unit).toContain('StartLimitIntervalSec=0\n');
    expect(unit).toContain('WantedBy=default.target\n');
  });

  it('is a LaunchAgent on macOS and a script with no end but a stop on Windows', () => {
    expect(linkPlist(c)).toContain('<string>/opt/my "HO" &amp; $HOLO/bin/holo</string><string>link</string>');
    expect(linkPlist(c)).toContain('<key>SuccessfulExit</key><false/>');
    const cmd = linkCmd({
      exe: 'C:\\Users\\Zoë & Co\\HOLO\\bin\\holo.cmd',
      args: ['link', 'run', '--file', 'C:\\100%\\l.json'],
    });
    expect(cmd.split('\r\n')).toContain(
      'call "C:\\Users\\Zoë & Co\\HOLO\\bin\\holo.cmd" "link" "run" "--file" "C:\\100%%\\l.json"',
    );
    expect(cmd.indexOf('chcp 65001')).toBeLessThan(cmd.indexOf('call '));
    expect(cmd).toContain('if "%errorlevel%"=="0" exit /b 0');
  });

  // (its unit's folder and systemctl a test's own)
  it('is written, enabled and started on Linux, known as its own copy’s, and taken away whole', () => {
    const ran: string[] = [];
    const o = {
      platform: 'linux' as const,
      env: { HOME: dir, XDG_CONFIG_HOME: join(dir, 'config') },
      systemctl: (args: string[]) => {
        ran.push(args.join(' '));
        return { ok: true, out: '', err: '' };
      },
    };
    expect(linkServiceOn('/data', o)).toBe(false);
    const home = join(dir, 'my "holo" 100%');
    startLinkService({ exe: join(home, 'bin', 'holo'), args: ['link', 'run'] }, '/data', false, o);
    expect(ran).toEqual(['daemon-reload', 'enable holo-link.service', 'start holo-link.service']);
    expect(readFileSync(linkEntry('/data', o), 'utf8')).toContain('"link" "run"');
    expect(linkServiceOn('/data', o)).toBe(true);
    expect(linkServiceOf(home, '/data', o)).toBe(true);
    expect(linkServiceOf(join(dir, 'another'), '/data', o)).toBe(false);
    ran.length = 0;
    removeLinkService('/data', o);
    expect(ran).toEqual(['disable --now holo-link.service', 'daemon-reload']);
    expect(existsSync(linkEntry('/data', o))).toBe(false);
  });

  it('isn’t offered on a Linux with no systemd of yours', () => {
    const no = () => ({ ok: false, out: '', err: 'no bus' });
    expect(linkServiceWorks({ platform: 'linux', systemctl: no })).toBe(false);
    expect(linkServiceWorks({ platform: 'win32' })).toBe(true);
  });
});
