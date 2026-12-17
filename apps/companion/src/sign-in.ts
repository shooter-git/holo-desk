/**
 * HO[LO] Engine starting when you sign in (`--start-at-sign-in`), as a computer that serves its plugins
 * to a studio elsewhere wants it (`holo-engine --serve URL --start-at-sign-in`): the downloaded Engine
 * writes what starts it, with the other arguments it was given, then starts it that way now and exits.
 * `--no-start-at-sign-in` takes it away. What it writes, for this user alone:
 *
 *   Windows  a command file in the Start menu's Startup folder starting a script beside the Engine's
 *            settings, minimized: the Engine, its output appended to holo-engine.log in its settings folder
 *   macOS    a LaunchAgent (~/Library/LaunchAgents/org.holo-desk.engine.plist), started again if it
 *            stops on an error; its output to the same log
 *   Linux    an autostart entry (~/.config/autostart/holo-engine.desktop) for the desktop session (plugin
 *            windows need one), running a small script beside the Engine's settings
 *
 * It runs in the desktop session on purpose: a plugin's window needs one. Only the downloaded Engine
 * does this (from the repository it would start Node, not the Engine).
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { memoryPath } from './memory.ts';

/** The flags that ask for it, never written into what starts it. */
export const SIGN_IN_FLAGS = ['--start-at-sign-in', '--no-start-at-sign-in'];

export interface SignInPlaces {
  /** The file that starts it (and, on Linux, the script that entry runs). */
  entry: string;
  script?: string;
  /** Where its output goes. */
  log: string;
}

/** Where it goes on this computer. */
export function signInPlaces(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): SignInPlaces {
  const settings = dirname(memoryPath(platform, env));
  const log = join(settings, 'holo-engine.log');
  if (platform === 'win32') {
    const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    return {
      entry: join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'HOLO Engine.cmd'),
      script: join(settings, 'start-at-sign-in.cmd'),
      log,
    };
  }
  if (platform === 'darwin') return { entry: join(home, 'Library', 'LaunchAgents', 'org.holo-desk.engine.plist'), log };
  const config = env.XDG_CONFIG_HOME ?? join(home, '.config');
  return {
    entry: join(config, 'autostart', 'holo-engine.desktop'),
    script: join(settings, 'start-at-sign-in.sh'),
    log,
  };
}

/** A word for a Windows command file, quoted (a % doubled, so it stays itself). */
const cmdWord = (s: string) => `"${s.replace(/"/g, '').replace(/%/g, '%%')}"`;
/** A word for sh, quoted. */
const shWord = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A desktop entry's Exec argument, quoted as its spec asks. */
const execWord = (s: string) => `"${s.replace(/(["`$\\])/g, '\\$1')}"`;

/** What to write: each file and its contents (no flag of its own among the arguments). */
export function signInFiles(
  exe: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  places: SignInPlaces = signInPlaces(platform),
): { file: string; text: string; executable?: boolean }[] {
  const kept = args.filter((a) => !SIGN_IN_FLAGS.includes(a));
  if (platform === 'win32') {
    const note = 'rem HO[LO] Engine, started when you sign in (holo-engine --no-start-at-sign-in takes this away)';
    const script = places.script as string;
    return [
      {
        file: script,
        text: [
          '@echo off',
          note,
          `cd /d ${cmdWord(dirname(exe))}`,
          `${[exe, ...kept].map(cmdWord).join(' ')} >> ${cmdWord(places.log)} 2>&1`,
          '',
        ].join('\r\n'),
      },
      {
        file: places.entry,
        text: ['@echo off', note, `start "HO[LO] Engine" /min cmd /d /c call ${cmdWord(script)}`, ''].join('\r\n'),
      },
    ];
  }
  if (platform === 'darwin') {
    return [
      {
        file: places.entry,
        text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- HO[LO] Engine, started when you sign in (holo-engine --no-start-at-sign-in takes this away) -->
<plist version="1.0"><dict>
<key>Label</key><string>org.holo-desk.engine</string>
<key>ProgramArguments</key><array>${[exe, ...kept].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ProcessType</key><string>Interactive</string>
<key>StandardOutPath</key><string>${xml(places.log)}</string>
<key>StandardErrorPath</key><string>${xml(places.log)}</string>
</dict></plist>
`,
      },
    ];
  }
  const script = places.script as string;
  return [
    {
      file: script,
      text: `#!/bin/sh
# HO[LO] Engine, started when you sign in (holo-engine --no-start-at-sign-in takes this away)
exec ${[exe, ...kept].map(shWord).join(' ')} >>${shWord(places.log)} 2>&1
`,
      executable: true,
    },
    {
      file: places.entry,
      text: `[Desktop Entry]
Type=Application
Name=HO[LO] Engine
Comment=HO[LO] Engine, started when you sign in (holo-engine --no-start-at-sign-in takes this away)
Exec=/bin/sh ${execWord(script)}
Terminal=false
X-GNOME-Autostart-enabled=true
`,
    },
  ];
}

/** Start what was written now, as signing in would (and not wait for it). */
function startNow(platform: NodeJS.Platform, places: SignInPlaces): void {
  if (platform === 'win32') {
    spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', places.entry], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } else if (platform === 'darwin') {
    const uid = process.getuid?.() ?? 0;
    spawnSync('launchctl', ['bootout', `gui/${uid}`, places.entry], { stdio: 'ignore' });
    spawnSync('launchctl', ['bootstrap', `gui/${uid}`, places.entry], { stdio: 'ignore' });
  } else {
    spawn('/bin/sh', [places.script as string], { detached: true, stdio: 'ignore' }).unref();
  }
}

/**
 * Have this Engine start when you sign in, with these arguments; and start it so now. What it said is
 * returned to print.
 */
export function startAtSignIn(
  exe: string,
  args: string[],
  o: { platform?: NodeJS.Platform; places?: SignInPlaces; start?: boolean } = {},
): string[] {
  const platform = o.platform ?? process.platform;
  const places = o.places ?? signInPlaces(platform);
  mkdirSync(dirname(places.log), { recursive: true });
  for (const f of signInFiles(exe, args, platform, places)) {
    mkdirSync(dirname(f.file), { recursive: true });
    writeFileSync(f.file, f.text);
    if (f.executable) chmodSync(f.file, 0o755);
  }
  if (o.start !== false) startNow(platform, places);
  const serve = args[args.indexOf('--serve') + 1];
  return [
    `HO[LO] Engine starts when you sign in (${places.entry}), and it's started now.`,
    `What it says goes to ${places.log}.`,
    ...(args.includes('--serve') && serve
      ? [
          `It offers this computer's plugins to ${serve}: the first time, approve it there in Settings › Other devices (the code it shows is in that log).`,
        ]
      : []),
  ];
}

/** Have it no longer start when you sign in (what's running now keeps running). */
export function stopAtSignIn(o: { platform?: NodeJS.Platform; places?: SignInPlaces } = {}): string[] {
  const platform = o.platform ?? process.platform;
  const places = o.places ?? signInPlaces(platform);
  if (!existsSync(places.entry)) return ['HO[LO] Engine wasn’t starting when you sign in.'];
  if (platform === 'darwin')
    spawnSync('launchctl', ['bootout', `gui/${process.getuid?.() ?? 0}`, places.entry], { stdio: 'ignore' });
  rmSync(places.entry, { force: true });
  if (places.script) rmSync(places.script, { force: true });
  return [
    `HO[LO] Engine no longer starts when you sign in.${platform === 'darwin' ? '' : ' One running now keeps running until you quit it.'}`,
  ];
}
