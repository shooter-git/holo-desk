/**
 * Starting HO[LO] the way the system does at sign-in (so it's never a child of a terminal), and finding
 * every process of an installed copy (to stop them all, for an update or uninstalling).
 */
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

/** What the installer registers with each system. */
export const WINDOWS_TASK = 'HOLO Desk';
export const LINUX_UNIT = 'holo-desk.service';
export const MAC_LABEL = 'holo-desk.host';

const quiet = { stdio: 'ignore', windowsHide: true } as const;

/** Start HO[LO] installed in `home`: through what the installer registered, else its wrapper directly. */
export function startHost(home: string, platform: NodeJS.Platform = process.platform): 'system' | 'direct' {
  const viaSystem =
    platform === 'win32'
      ? spawnSync('schtasks', ['/Run', '/TN', WINDOWS_TASK], quiet).status === 0
      : platform === 'darwin'
        ? spawnSync('launchctl', ['kickstart', `gui/${process.getuid?.() ?? ''}/${MAC_LABEL}`], quiet).status === 0
        : spawnSync('systemctl', ['--user', 'start', LINUX_UNIT], quiet).status === 0;
  if (viaSystem) return 'system';
  const child =
    platform === 'win32'
      ? spawn('cmd.exe', [cmdLine(join(home, 'bin', 'holo-host.cmd'), [])], {
          detached: true,
          windowsVerbatimArguments: true,
          ...quiet,
        })
      : spawn('/bin/sh', [join(home, 'bin', 'holo-host')], { detached: true, ...quiet });
  child.unref();
  return 'direct';
}

/** Every running process started from an installed copy's Node (its server, runner, children). */
export function hostProcesses(home: string, platform: NodeJS.Platform = process.platform): number[] {
  const nodes = join(home, 'node');
  if (platform === 'win32') {
    // Get-Process reads the user's own processes without WMI (which an SSH sign-in is refused)
    const script = `Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith(${JSON.stringify(`${nodes}\\`)}, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.Id }`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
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
 * once an argument is quoted too).
 */
export function cmdLine(file: string, args: readonly string[]): string {
  const quote = (a: string) => (/[\s&()^|<>"]/.test(a) || a === '' ? `"${a.replace(/"/g, '""')}"` : a);
  return `/d /s /c "${[`"${file}"`, ...args.map(quote)].join(' ')}"`;
}

export const parsePids = (text: string): number[] =>
  text
    .split(/\s+/)
    .filter((t) => /^\d+$/.test(t))
    .map(Number);
