/**
 * Keeping this computer's experiences shared (`holo link`) with no window open: what starts
 * `holo link run` when you sign in, and again if it ends on an error. For this user alone, with no
 * administrator:
 *
 *   Linux    a systemd user unit, holo-link.service
 *   macOS    a LaunchAgent, ~/Library/LaunchAgents/holo-desk.link.plist
 *   Windows  a sign-in task, "HOLO Link", running a small script beside links.json with no window
 *
 * It exits 0 when it's asked to stop (and stays stopped), 75 to be started again as a newer version. An
 * installed copy is started through its bin/holo, which finds the version it has now; a checkout
 * through the Node and the folder it has now. Only Node's own modules here: uninstalling uses it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { linuxPlaces, type Systemctl, systemctl, unitWord } from './install/linux.ts';
import { conhost, registerSignInTask, removeTask, startTask, taskXml } from './install/windows.ts';
import { writeAtomic } from './layout.ts';

export const LINK_UNIT = 'holo-link.service';
export const LINK_LABEL = 'holo-desk.link';
export const LINK_TASK = 'HOLO Link';
const SCRIPT = 'links-run.cmd';

/** What's run: a program and its arguments. */
export interface LinkCommand {
  exe: string;
  args: string[];
}

/** The unit: started at sign-in, and again a few seconds after any end that isn't a stop. */
export const linkUnit = (c: LinkCommand): string =>
  [
    '# HO[LO] Desk: keeps the experiences this computer shares connected (written by holo link; holo link off removes it)',
    '[Unit]',
    'Description=HO[LO] Desk: the experiences this computer shares',
    'StartLimitIntervalSec=0',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${[c.exe, ...c.args].map(unitWord).join(' ')}`,
    'Restart=on-failure',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const linkPlist = (c: LinkCommand): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- HO[LO] Desk: keeps the experiences this computer shares connected (holo link off removes this) -->
<plist version="1.0"><dict>
<key>Label</key><string>${LINK_LABEL}</string>
<key>ProgramArguments</key><array>${[c.exe, ...c.args].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ProcessType</key><string>Background</string>
</dict></plist>
`;

/** A word for a Windows command file, quoted (a % doubled, so it stays itself). */
const cmdWord = (s: string) => `"${s.replace(/"/g, '').replace(/%/g, '%%')}"`;

/** (in UTF-8, said first: a folder named in any language survives) */
export const linkCmd = (c: LinkCommand): string =>
  [
    '@echo off',
    'rem HO[LO] Desk: keeps the experiences this computer shares connected (holo link off removes this)',
    'chcp 65001 >nul',
    ':run',
    `call ${[c.exe, ...c.args].map(cmdWord).join(' ')}`,
    'if "%errorlevel%"=="0" exit /b 0',
    'ping -n 4 127.0.0.1 >nul',
    'goto run',
    '',
  ].join('\r\n');

export interface LinkServiceOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  systemctl?: Systemctl;
}

/** The file that starts it (Windows: the task's script, in `data`, beside links.json). */
export function linkEntry(data: string, o: LinkServiceOptions = {}): string {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  if (platform === 'win32') return join(data, SCRIPT);
  if (platform === 'darwin') return join(env.HOME || homedir(), 'Library', 'LaunchAgents', `${LINK_LABEL}.plist`);
  return join(linuxPlaces(env).units, LINK_UNIT);
}

/** Whether this computer can keep it going in the background (Linux without systemd for you can't). */
export function linkServiceWorks(o: LinkServiceOptions = {}): boolean {
  const platform = o.platform ?? process.platform;
  if (platform === 'win32' || platform === 'darwin') return true;
  return platform === 'linux' && (o.systemctl ?? systemctl)(['show-environment']).ok;
}

/** Whether it starts at sign-in now. */
export function linkServiceOn(data: string, o: LinkServiceOptions = {}): boolean {
  if (!existsSync(linkEntry(data, o))) return false;
  return (o.platform ?? process.platform) !== 'win32' || taskXml({ task: LINK_TASK }).includes(SCRIPT);
}

const launchd = () => `gui/${process.getuid?.() ?? 0}`;
const quiet = (cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: 'ignore', timeout: 30_000 }).status === 0;
function must(what: string, r: { ok: boolean; err: string }): void {
  if (!r.ok) throw new Error(`${what}: ${r.err.split('\n')[0] || 'it couldn’t be set up'}`);
}

/** Written, set to start at sign-in, and started now. One that runs already is started again only when `again`. */
export function startLinkService(c: LinkCommand, data: string, again: boolean, o: LinkServiceOptions = {}): void {
  const platform = o.platform ?? process.platform;
  const entry = linkEntry(data, o);
  if (platform === 'win32') {
    writeAtomic(entry, linkCmd(c));
    registerSignInTask({
      name: LINK_TASK,
      description: 'Keeps the experiences this computer shares with HO[LO] connected (holo link off removes this).',
      path: conhost(),
      args: `--headless cmd.exe /d /c .\\${SCRIPT}`,
      dir: dirname(entry),
    });
    startTask({ task: LINK_TASK });
    return;
  }
  if (platform === 'darwin') {
    writeAtomic(entry, linkPlist(c));
    if (again) quiet('launchctl', ['bootout', `${launchd()}/${LINK_LABEL}`]);
    // (there already: kicked, which starts it if it isn't running)
    if (!quiet('launchctl', ['bootstrap', launchd(), entry]))
      must('launchd', { ok: quiet('launchctl', ['kickstart', `${launchd()}/${LINK_LABEL}`]), err: '' });
    return;
  }
  const run = o.systemctl ?? systemctl;
  writeAtomic(entry, linkUnit(c));
  must('systemd', run(['daemon-reload']));
  must('systemd', run(['enable', LINK_UNIT]));
  must('systemd', run([again ? 'restart' : 'start', LINK_UNIT]));
}

/** Not started at sign-in any more, and stopped where the system does that (Windows: links.ts asks it to). */
export function removeLinkService(data: string, o: LinkServiceOptions = {}): void {
  const platform = o.platform ?? process.platform;
  const entry = linkEntry(data, o);
  if (platform === 'win32') removeTask({ task: LINK_TASK });
  else if (platform === 'darwin') quiet('launchctl', ['bootout', `${launchd()}/${LINK_LABEL}`]);
  else {
    const run = o.systemctl ?? systemctl;
    run(['disable', '--now', LINK_UNIT]);
  }
  rmSync(entry, { force: true });
  if (platform === 'linux') (o.systemctl ?? systemctl)(['daemon-reload']);
}

/** Whether what starts it is this installed copy's own (another's, or a checkout's, is left as it is). */
export function linkServiceOf(home: string, data: string, o: LinkServiceOptions = {}): boolean {
  try {
    const text = readFileSync(linkEntry(data, o), 'utf8');
    const holo = join(home, 'bin', 'holo');
    return [holo, unitWord(holo).slice(1, -1), xml(holo), holo.replace(/%/g, '%%')].some((s) => text.includes(s));
  } catch {
    return false;
  }
}

/** On Linux, what's true once you sign out: null when it keeps going (or it can't be told). */
export function lingerHint(platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'linux') return null;
  const { username } = userInfo();
  const r = spawnSync('loginctl', ['show-user', username, '--property=Linger', '--value'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === 'no'
    ? `On a computer nobody stays signed in to (a server), it stops when you sign out. To keep it going there: sudo loginctl enable-linger ${username}`
    : null;
}
