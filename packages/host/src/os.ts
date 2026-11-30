/**
 * Starting HO[LO] the way the system does at sign-in (so it's never a child of a terminal), and finding
 * every process of an installed copy (to stop them all, for an update or uninstalling).
 */
import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';

/** What the installer registers with each system. */
export const WINDOWS_TASK = 'HOLO Desk';
export const LINUX_UNIT = 'holo-desk.service';
export const MAC_LABEL = 'holo-desk.host';

const quiet = { stdio: 'ignore', windowsHide: true } as const;

/** Start cmd hidden with the arguments given, as they are, the HOLO_START_* settings gone from its environment. */
const HIDDEN_START =
  '$f = $env:HOLO_START_FILE; $a = $env:HOLO_START_ARGS; $d = $env:HOLO_START_DIR; Remove-Item Env:HOLO_START_FILE, Env:HOLO_START_ARGS, Env:HOLO_START_DIR; Start-Process -FilePath $f -ArgumentList $a -WorkingDirectory $d -WindowStyle Hidden';

/** How the system describes its sign-in entry for HO[LO] (what it runs), or '' when there's none. */
function systemEntry(platform: NodeJS.Platform): string {
  const read = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, windowsHide: true })
      .stdout ?? '';
  if (platform === 'win32') return read('schtasks', ['/Query', '/TN', WINDOWS_TASK, '/XML']);
  if (platform === 'darwin') return read('launchctl', ['print', `gui/${process.getuid?.() ?? ''}/${MAC_LABEL}`]);
  return read('systemctl', ['--user', 'show', '--property=ExecStart', LINUX_UNIT]);
}

/**
 * Whether the system's sign-in entry (as systemEntry describes it) starts HO[LO] installed in `home`:
 * an entry another copy registered (a second install, a test) is never the one to start. When the
 * system writes the path in a way this can't match (a code page that loses letters), HO[LO] is started
 * directly instead, which works as well.
 */
export function entryStarts(entry: string, home: string, platform: NodeJS.Platform = process.platform): boolean {
  const text = entry
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  const homes = [home];
  try {
    homes.push(realpathSync.native(home));
  } catch {
    // not there: as given
  }
  return homes.some((h) =>
    platform === 'win32'
      ? text.toLowerCase().includes(win32.join(h, 'bin', 'holo-host.cmd').toLowerCase())
      : text.includes(posix.join(h, 'bin', 'holo-host')),
  );
}

/** Start HO[LO] installed in `home`: through what the installer registered, else its wrapper directly. */
export function startHost(home: string, platform: NodeJS.Platform = process.platform): 'system' | 'direct' {
  const viaSystem =
    entryStarts(systemEntry(platform), home, platform) &&
    (platform === 'win32'
      ? spawnSync('schtasks', ['/Run', '/TN', WINDOWS_TASK], quiet).status === 0
      : platform === 'darwin'
        ? spawnSync('launchctl', ['kickstart', `gui/${process.getuid?.() ?? ''}/${MAC_LABEL}`], quiet).status === 0
        : spawnSync('systemctl', ['--user', 'start', LINUX_UNIT], quiet).status === 0);
  if (viaSystem) return 'system';
  // Windows: through PowerShell's Start-Process, hidden. Node ends a child it didn't start detached when
  // it exits (and only that child, not what the child started), so cmd started from here directly would
  // go with this command, leaving a supervisor nothing starts again; and cmd started detached has no
  // console, so the Node it starts would open a window. Started by PowerShell, cmd has a hidden console
  // of its own and outlives this. The paths go in by the environment, never inside the script's text.
  const child =
    platform === 'win32'
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', HIDDEN_START], {
          cwd: home,
          env: {
            ...process.env,
            HOLO_START_FILE: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
            HOLO_START_ARGS: cmdLine(join(home, 'bin', 'holo-host.cmd'), []),
            HOLO_START_DIR: home,
          },
          ...quiet,
        })
      : spawn('/bin/sh', [join(home, 'bin', 'holo-host')], { cwd: home, detached: true, ...quiet });
  child.unref();
  return 'direct';
}

/** Every running process started from an installed copy's Node (its supervisor, server, runner, children). */
export function hostProcesses(home: string, platform: NodeJS.Platform = process.platform): number[] {
  let real = home;
  try {
    real = realpathSync.native(home);
  } catch {
    // not there (any more): its spelling as given
  }
  const nodes = join(real, 'node');
  if (platform === 'win32') {
    // Get-Process reads the user's own processes without WMI (which an SSH sign-in is refused); the
    // folder goes in by the environment, never inside the script's text
    const script =
      "$n = $env:HOLO_NODES + '\\'; Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($n, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.Id }";
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      env: { ...process.env, HOLO_NODES: nodes },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      windowsHide: true,
    });
    return parsePids(r.stdout ?? '');
  }
  const r = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  return (r.stdout ?? '')
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m && m[2]?.startsWith(`${nodes}/`) === true)
    .map((m) => Number(m[1]));
}

/**
 * A command line for `cmd.exe` running a .cmd file with arguments, given verbatim: `/s /c ""file" args"`,
 * so a path with spaces, `&` or `(` survives cmd's own quote rules (plain `/c` loses it at the first space
 * once an argument is quoted too). A `%` is refused: cmd would read it as a variable, quoted or not.
 */
export function cmdLine(file: string, args: readonly string[]): string {
  const unsafe = [file, ...args].find((a) => /[%\r\n]/.test(a)) ?? (file.includes('"') ? file : undefined);
  if (unsafe !== undefined) throw new Error(`cmd can't be given this safely: ${unsafe}`);
  const quote = (a: string) => (/[\s&()^|<>"]/.test(a) || a === '' ? `"${a.replace(/"/g, '""')}"` : a);
  return `/d /s /c "${[`"${file}"`, ...args.map(quote)].join(' ')}"`;
}

export const parsePids = (text: string): number[] =>
  text
    .split(/\s+/)
    .filter((t) => /^\d+$/.test(t))
    .map(Number);
