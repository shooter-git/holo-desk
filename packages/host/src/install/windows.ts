/**
 * Installing HO[LO] for one person on Windows, with no administrator: what `holo host install` and
 * `holo host uninstall` set up and take down.
 *
 *   - a sign-in task (Task Scheduler, this user, an interactive token: runs while they're signed in)
 *     starting bin\holo-host.cmd through a console host with no window;
 *   - Start menu entries: "HO[LO] Desk" (`holo host open`: started if it isn't, then the studio in an
 *     Edge app window) and "HO[LO] Engine";
 *   - an entry in Settings > Apps > Installed apps (its Uninstall runs `holo host uninstall`);
 *   - bin\ on the user's PATH, so `holo` works in a new terminal.
 *
 * The task and the menu entry run `cmd /c .\holo-host.cmd` from bin\ rather than the wrapper's full path:
 * the console host (conhost --headless) loses the quotes around a path, so a folder with a space in its
 * name (a user folder like Jane Doe's) would stop it. Each PowerShell script gets what it needs from the
 * environment, never in its own text. Only Node's own modules here.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { windowsPowerShellEnv } from '../powershell.ts';

/** The names this install is known by to Windows (tests use their own). */
export interface WindowsNames {
  task: string;
  desk: string;
  engine: string;
  uninstallKey: string;
}

export const NAMES: WindowsNames = {
  // (os.ts's WINDOWS_TASK: what holo host start runs)
  task: 'HOLO Desk',
  desk: 'HO[LO] Desk',
  engine: 'HO[LO] Engine',
  uninstallKey: 'HOLO-Desk',
};

const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\';
const systemRoot = () => process.env.SystemRoot ?? 'C:\\Windows';
export const conhost = () => win32.join(systemRoot(), 'System32', 'conhost.exe');

/** A PowerShell script run with values given in the environment: whether it worked, and what it said. */
export function powershell(
  script: string,
  env: Record<string, string> = {},
  timeoutMs = 60_000,
): { ok: boolean; out: string; err: string } {
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-OutputFormat',
      'Text',
      '-EncodedCommand',
      // an error said as one plain line (not PowerShell's serialized form), and a non-zero exit
      Buffer.from(
        `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
try {
${script}
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`,
        'utf16le',
      ).toString('base64'),
    ],
    {
      encoding: 'utf8',
      env: windowsPowerShellEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      windowsHide: true,
    },
  );
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr || r.error?.message || '').trim() };
}

function must(what: string, r: { ok: boolean; err: string }): void {
  if (!r.ok) throw new Error(`${what}: ${r.err.split('\n')[0] || 'PowerShell failed'}`);
}

/** What the sign-in task runs, and where: a console host with no window, cmd, and the wrapper from bin\. */
export function taskAction(home: string): { path: string; args: string; dir: string } {
  return { path: conhost(), args: '--headless cmd.exe /d /c .\\holo-host.cmd', dir: win32.join(home, 'bin') };
}

/** The sign-in task: at this user's sign-in, while they're signed in, as long as it runs, never twice. */
export function registerTask(home: string, names: WindowsNames = NAMES): void {
  registerSignInTask({
    name: names.task,
    description: 'Starts HO[LO] Desk when you sign in (holo host status, holo host stop).',
    ...taskAction(home),
  });
}

/** A task of this user's that runs a program at their sign-in: while they're signed in, as long as it runs, never twice. */
export function registerSignInTask(a: {
  name: string;
  description: string;
  path: string;
  args: string;
  dir: string;
}): void {
  must(
    'The sign-in task',
    powershell(
      `$svc = New-Object -ComObject Schedule.Service; $svc.Connect()
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$def = $svc.NewTask(0)
$def.RegistrationInfo.Description = $env:HOLO_TASK_ABOUT
$t = $def.Triggers.Create(9); $t.UserId = $user
$def.Principal.UserId = $user; $def.Principal.LogonType = 3; $def.Principal.RunLevel = 0
$s = $def.Settings
$s.DisallowStartIfOnBatteries = $false; $s.StopIfGoingOnBatteries = $false
$s.ExecutionTimeLimit = 'PT0S'; $s.Priority = 4; $s.MultipleInstances = 2
$x = $def.Actions.Create(0); $x.Path = $env:HOLO_TASK_PATH; $x.Arguments = $env:HOLO_TASK_ARGS; $x.WorkingDirectory = $env:HOLO_TASK_DIR
$svc.GetFolder('\\').RegisterTaskDefinition($env:HOLO_TASK_NAME, $def, 6, $null, $null, 3) | Out-Null`,
      {
        HOLO_TASK_NAME: a.name,
        HOLO_TASK_ABOUT: a.description,
        HOLO_TASK_PATH: a.path,
        HOLO_TASK_ARGS: a.args,
        HOLO_TASK_DIR: a.dir,
      },
    ),
  );
}

/** A sign-in task started now (one that runs already stays as it is). */
export function startTask(names: Pick<WindowsNames, 'task'>): void {
  must(
    'The sign-in task',
    powershell(
      `$svc = New-Object -ComObject Schedule.Service; $svc.Connect()
$svc.GetFolder('\\').GetTask($env:HOLO_TASK_NAME).Run($null) | Out-Null`,
      { HOLO_TASK_NAME: names.task },
    ),
  );
}

export function removeTask(names: Pick<WindowsNames, 'task'> = NAMES): void {
  powershell(
    `$svc = New-Object -ComObject Schedule.Service; $svc.Connect()
try { $svc.GetFolder('\\').DeleteTask($env:HOLO_TASK_NAME, 0) } catch { }`,
    { HOLO_TASK_NAME: names.task },
  );
}

/** The task as Task Scheduler describes it (its XML), or '' when there's none. */
export function taskXml(names: Pick<WindowsNames, 'task'> = NAMES): string {
  const r = powershell(
    `$svc = New-Object -ComObject Schedule.Service; $svc.Connect()
try { $x = $svc.GetFolder('\\').GetTask($env:HOLO_TASK_NAME).Xml } catch { exit 0 }
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($x))`,
    { HOLO_TASK_NAME: names.task },
  );
  return r.ok ? Buffer.from(r.out.trim(), 'base64').toString('utf8') : '';
}

/** A shortcut in the user's Start menu. Its path. */
export function writeShortcut(o: {
  name: string;
  target: string;
  args?: string;
  dir: string;
  icon?: string;
  description: string;
}): string {
  const r = powershell(
    `$programs = [Environment]::GetFolderPath('Programs')
$file = Join-Path $programs ($env:HOLO_LNK_NAME + '.lnk')
$l = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
$l.TargetPath = $env:HOLO_LNK_TARGET; $l.Arguments = $env:HOLO_LNK_ARGS; $l.WorkingDirectory = $env:HOLO_LNK_DIR
$l.Description = $env:HOLO_LNK_DESC
if ($env:HOLO_LNK_ICON) { $l.IconLocation = $env:HOLO_LNK_ICON + ',0' }
$l.Save()
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($file))`,
    {
      HOLO_LNK_NAME: o.name,
      HOLO_LNK_TARGET: o.target,
      HOLO_LNK_ARGS: o.args ?? '',
      HOLO_LNK_DIR: o.dir,
      HOLO_LNK_ICON: o.icon ?? '',
      HOLO_LNK_DESC: o.description,
    },
  );
  must(`The Start menu entry "${o.name}"`, r);
  return Buffer.from(r.out.trim(), 'base64').toString('utf8');
}

export function removeShortcut(name: string): void {
  powershell(
    `$file = Join-Path ([Environment]::GetFolderPath('Programs')) ($env:HOLO_LNK_NAME + '.lnk')
if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }`,
    { HOLO_LNK_NAME: name },
  );
}

/** The entry in Settings > Apps > Installed apps (and winget's list): its values, as written. */
export function uninstallValues(
  home: string,
  version: string,
  sizeKB: number,
  icon: string | null,
): Record<string, string | number> {
  const holo = `"${win32.join(home, 'bin', 'holo.cmd')}"`;
  return {
    DisplayName: 'HO[LO] Desk',
    DisplayVersion: version,
    Publisher: 'HO[LO] Desk',
    URLInfoAbout: 'https://github.com/shooter-git/holo-desk',
    InstallLocation: home,
    ...(icon ? { DisplayIcon: icon } : {}),
    // (its window closes as it ends: --pause keeps it open until Enter, for what it said to be read)
    UninstallString: `${holo} host uninstall --pause`,
    QuietUninstallString: `${holo} host uninstall --yes`,
    NoModify: 1,
    NoRepair: 1,
    EstimatedSize: Math.max(1, Math.round(sizeKB)),
  };
}

export function registerUninstall(values: Record<string, string | number>, names: WindowsNames = NAMES): void {
  must(
    'The entry in Installed apps',
    powershell(
      `$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:HOLO_KEY)
$v = $env:HOLO_KEY_VALUES | ConvertFrom-Json
foreach ($p in $v.PSObject.Properties) {
  if ($p.Value -is [int] -or $p.Value -is [long]) { $k.SetValue($p.Name, [int]$p.Value, [Microsoft.Win32.RegistryValueKind]::DWord) }
  else { $k.SetValue($p.Name, [string]$p.Value, [Microsoft.Win32.RegistryValueKind]::String) }
}
$k.Close()`,
      { HOLO_KEY: UNINSTALL + names.uninstallKey, HOLO_KEY_VALUES: JSON.stringify(values) },
    ),
  );
}

export function removeUninstall(names: WindowsNames = NAMES): void {
  powershell(`[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($env:HOLO_KEY, $false)`, {
    HOLO_KEY: UNINSTALL + names.uninstallKey,
  });
}

/**
 * The entry in Installed apps kept to the copy that runs: its version, and the commands it runs (so a
 * copy installed before a change to them gets it with its next update). Only when that entry is this
 * copy's (its InstallLocation is `home`), never another install's (or a test's).
 */
export function refreshUninstallEntry(home: string, version: string, names: WindowsNames = NAMES): void {
  const v = uninstallValues(home, version, 0, null);
  powershell(
    `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:HOLO_KEY, $true)
if (-not $k) { exit 0 }
if ([string]$k.GetValue('InstallLocation', '') -ieq $env:HOLO_HOME_DIR) {
  $k.SetValue('DisplayVersion', $env:HOLO_VERSION)
  $k.SetValue('UninstallString', $env:HOLO_UNINSTALL)
  $k.SetValue('QuietUninstallString', $env:HOLO_QUIET_UNINSTALL)
}
$k.Close()`,
    {
      HOLO_KEY: UNINSTALL + names.uninstallKey,
      HOLO_HOME_DIR: home,
      HOLO_VERSION: version,
      HOLO_UNINSTALL: String(v.UninstallString),
      HOLO_QUIET_UNINSTALL: String(v.QuietUninstallString),
    },
  );
}

/** Whether the sign-in task is running now (its console host and the wrapper in it). */
export function taskRunning(names: WindowsNames = NAMES): boolean {
  const r = powershell(
    `$svc = New-Object -ComObject Schedule.Service; $svc.Connect()
try { $t = $svc.GetFolder('\\').GetTask($env:HOLO_TASK_NAME) } catch { 'no'; exit 0 }
if ($t.State -eq 4) { 'running' } else { 'no' }`,
    { HOLO_TASK_NAME: names.task },
  );
  return r.out.trim() === 'running';
}

/** The values an entry in Installed apps has (tests, checking by hand). */
export function readUninstall(names: WindowsNames = NAMES): Record<string, unknown> | null {
  const r = powershell(
    `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:HOLO_KEY)
if (-not $k) { exit 0 }
$o = @{}; foreach ($n in $k.GetValueNames()) { $o[$n] = $k.GetValue($n) }
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($o | ConvertTo-Json -Compress)))`,
    { HOLO_KEY: UNINSTALL + names.uninstallKey },
  );
  const text = r.ok ? Buffer.from(r.out.trim(), 'base64').toString('utf8') : '';
  return text ? (JSON.parse(text) as Record<string, unknown>) : null;
}

const sameDir = (a: string, b: string) =>
  a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/** A PATH value (as stored: %NAME%s unexpanded) with `dir` added at its end, unless it's there. */
export function withPathEntry(raw: string, dir: string): string {
  const parts = raw.split(';').filter((p) => p.trim() !== '');
  if (parts.some((p) => sameDir(p.trim(), dir))) return raw;
  return [...parts, dir].join(';');
}

/** A PATH value with `dir` gone; the rest as it was (all of it, when `dir` isn't there). */
export function withoutPathEntry(raw: string, dir: string): string {
  const parts = raw.split(';');
  if (!parts.some((p) => sameDir(p.trim(), dir))) return raw;
  return parts.filter((p) => !sameDir(p.trim(), dir) && p !== '').join(';');
}

/**
 * The user's own Path changed by `change`, stored as it was read (REG_EXPAND_SZ, its %NAME%s unexpanded:
 * never through SetEnvironmentVariable, which would expand and rewrite it), and programs told.
 */
export function changeUserPath(change: (raw: string) => string): void {
  const r = powershell(
    `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
$raw = if ($k) { $k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { '' }
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$raw))`,
  );
  must('Reading your PATH', r);
  const raw = Buffer.from(r.out.trim(), 'base64').toString('utf8');
  const next = change(raw);
  if (next === raw) return;
  must(
    'Changing your PATH',
    powershell(
      `$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$v = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:HOLO_PATH_B64))
# stored as the kind it was (REG_EXPAND_SZ when there was none)
$kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
if ($k.GetValueNames() -contains 'Path') { $kind = $k.GetValueKind('Path') }
$k.SetValue('Path', $v, $kind)
$k.Close()
# tells running programs (Explorer: new terminals) the environment changed, by setting a value of our own
[Environment]::SetEnvironmentVariable('HOLO_DESK_PATH_CHANGED', '1', 'User')
[Environment]::SetEnvironmentVariable('HOLO_DESK_PATH_CHANGED', $null, 'User')`,
      { HOLO_PATH_B64: Buffer.from(next, 'utf8').toString('base64') },
    ),
  );
}

/** A browser that opens a site as an app window (Edge, which Windows has; else Chrome), or null. */
export function appBrowser(env: NodeJS.ProcessEnv = process.env): string | null {
  const bases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((b): b is string => !!b);
  for (const rel of ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe']) {
    for (const b of bases) {
      const p = win32.join(b, rel);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

/**
 * The studio opened in its own window: an Edge (or Chrome) app window, else the default browser. Started
 * apart from this process, which ends at once (Node would otherwise end it with itself).
 */
export function openWindow(url: string): void {
  const browser = appBrowser();
  const child = browser
    ? spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore' })
    : spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

/** The Start menu entries: HO[LO] Desk (holo host open, with no window of its own) and HO[LO] Engine. */
export function writeShortcuts(home: string, icon: string | null, names: WindowsNames = NAMES): string[] {
  const made = [
    writeShortcut({
      name: names.desk,
      target: conhost(),
      args: '--headless cmd.exe /d /c .\\holo.cmd host open',
      dir: win32.join(home, 'bin'),
      icon: icon ?? undefined,
      description: 'Open HO[LO] Desk (it starts if it isn’t running)',
    }),
  ];
  const engine = win32.join(home, 'engine', 'holo-engine.exe');
  if (existsSync(engine)) {
    made.push(
      writeShortcut({
        name: names.engine,
        target: engine,
        dir: win32.join(home, 'engine'),
        description: 'HO[LO] Engine: low-latency audio and MIDI for HO[LO] Desk',
      }),
    );
  }
  return made;
}

/**
 * How long what's left waits for the command removing HO[LO] to end, at most, in seconds: its window
 * waits for Enter, however long the person takes. Windows may give that pid to another process once it
 * has ended: one started after the wait began is never waited on, and any other only delays the removal.
 */
export const REMOVE_WAIT_S = 4 * 3600;

/**
 * The wait, in Windows PowerShell: until the process HOLO_RM_PID ends, at most HOLO_RM_WAIT_S seconds;
 * none if it has ended, or if that pid is now another process's (one started after this). Cmdlets only,
 * so it works in PowerShell's constrained language too; whatever goes wrong, it ends.
 */
const WAIT_FOR_EXIT = `$ErrorActionPreference = 'SilentlyContinue'
try {
  $p = Get-Process -Id ([int]$env:HOLO_RM_PID) -ErrorAction Stop
  $t = $p.StartTime
  if ($t -and $t -lt (Get-Process -Id $PID).StartTime) { Wait-Process -InputObject $p -Timeout ([int]$env:HOLO_RM_WAIT_S) }
} catch { }`;

/**
 * The cmd line that removes what's left, and the environment it runs with. It waits until the process
 * `pid` has ended (the person pressed Enter, or closed the window), two seconds more (the cmd running
 * holo.cmd reads the script's end once Node has: it keeps no file open, but bin\ waits for it), then
 * tries each of `dirs` up to ten times, a second apart (an antivirus may hold a file a moment), then
 * `home`, if it's empty. Every path goes to cmd in its environment (%HOLO_RM_1%…), never in its text:
 * cmd reads a script in the console's code page (a name in another language wouldn't survive) and
 * expands a % in it. The pid goes the same way: the line is the same for any paths and any pid.
 */
export function removerCommand(
  dirs: string[],
  home: string,
  pid: number,
): { line: string; env: Record<string, string> } {
  const env: Record<string, string> = {
    HOLO_RM_HOME: home,
    HOLO_RM_PID: String(pid),
    HOLO_RM_WAIT_S: String(REMOVE_WAIT_S),
  };
  const steps = dirs.map((d, i) => {
    env[`HOLO_RM_${i + 1}`] = d;
    const v = `"%HOLO_RM_${i + 1}%"`;
    return `for /l %i in (1,1,10) do (if exist ${v} (rmdir /s /q ${v} 2>nul & if exist ${v} ping -n 2 127.0.0.1 >nul))`;
  });
  const powershell = '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"';
  const encoded = Buffer.from(WAIT_FOR_EXIT, 'utf16le').toString('base64');
  const wait = `${powershell} -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
  const line = [wait, 'ping -n 3 127.0.0.1 >nul', ...steps, 'rmdir "%HOLO_RM_HOME%" 2>nul'].join(' & ');
  return { line, env };
}

/**
 * What's left once the command removing HO[LO] ends (its own Node and bin\ are in use until then): removed
 * by a cmd started hidden, apart from it, once that Node (`pid`) has ended (removerCommand). `dirs` in
 * order; `home` last, if empty.
 */
export function removeAfterExit(dirs: string[], home: string, pid: number = process.pid): void {
  const { line, env } = removerCommand(dirs, home, pid);
  // (PowerShell returns once it has started it: hidden, outside HO[LO]'s folder, in a console of its own,
  // so it outlives this command, and the window it ran in, whether that's closed or not)
  spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Start-Process -FilePath $env:HOLO_RM_CMD -ArgumentList $env:HOLO_RM_ARGS -WorkingDirectory $env:SystemRoot -WindowStyle Hidden',
    ],
    {
      env: windowsPowerShellEnv({
        ...env,
        HOLO_RM_CMD: win32.join(systemRoot(), 'System32', 'cmd.exe'),
        HOLO_RM_ARGS: `/d /s /c "${line}"`,
      }),
      stdio: 'ignore',
      timeout: 60_000,
      windowsHide: true,
    },
  );
}
