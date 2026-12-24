/**
 * `holo host install | uninstall | open`: HO[LO] set up on this computer for this person (the one-line
 * installer puts Node and a version in place, then runs `holo host install`), taken off it again, and
 * opened. Windows and Linux (each system's own part: install/windows.ts, install/linux.ts); macOS
 * follows. Only Node's own modules here.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { killTree } from '../keeper.ts';
import { holoHome, layout, readEnvFile, readPointer } from '../layout.ts';
import { linkServiceOf, removeLinkService } from '../link-service.ts';
import { processesUnder } from '../os.ts';
import { bringUp } from '../start.ts';
import { stopHost } from '../stop.ts';
import { copyHere, type Here, health, hereOf } from '../update.ts';
import {
  envValue,
  folderSize,
  makeCurrent,
  PORT,
  wrappersCurrent,
  writeEnv,
  writeIcon,
  writeWrappers,
} from './common.ts';
import {
  addToShellPath,
  enginePath,
  inShellPath,
  type LinuxPlaces,
  linkCommand,
  linuxPlaces,
  onPath,
  openWindow as openLinuxWindow,
  registerUnit,
  removeEntries,
  removeFromShellPath,
  removeUnit,
  type Systemctl,
  systemctl,
  unitRunning,
  unlinkCommand,
  writeEntries,
  writePngIcon,
} from './linux.ts';
import { unzipOne } from './unzip.ts';
import {
  changeUserPath,
  NAMES,
  openWindow,
  registerTask,
  registerUninstall,
  removeAfterExit,
  removeShortcut,
  removeTask,
  removeUninstall,
  taskRunning,
  uninstallValues,
  type WindowsNames,
  withoutPathEntry,
  withPathEntry,
  writeShortcuts,
} from './windows.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface InstallOptions {
  version: string;
  node: string;
  /** Start it now, and open the studio once it answers. */
  start?: boolean;
  open?: boolean;
  /** HO[LO] Engine as the installer downloaded it, zipped (Linux): put in place from it. */
  engineZip?: string;
  say?: (line: string) => void;
  names?: WindowsNames;
  /** Linux: where its unit, menu entries and `holo` link go, and how systemd is asked (tests). */
  places?: LinuxPlaces;
  systemctl?: Systemctl;
  platform?: NodeJS.Platform;
}

/** The systems `holo host install` sets HO[LO] up on, so far. */
const SYSTEMS: readonly NodeJS.Platform[] = ['win32', 'linux'];

/**
 * Each system's own part of an install: registering it (each step a name and what it does), whether
 * what it registered still runs, the studio opened in its own window, taking it all down, and what to
 * tell the person.
 */
interface System {
  steps(home: string, version: string): [string, () => void][];
  stillRunning(): boolean;
  open(url: string): void;
  unregister(home: string, say: (line: string) => void): void;
  /** Said once it's set up (after the steps: what they did can change it). */
  installed(): string[];
}

function systemOf(platform: NodeJS.Platform, o: { names?: WindowsNames; places?: LinuxPlaces; systemctl?: Systemctl }) {
  if (platform === 'win32') {
    const names = o.names ?? NAMES;
    return {
      steps: (home, version) => {
        const L = layout(home);
        const icon = writeIcon(home, version);
        return [
          ['Starting when you sign in', () => registerTask(home, names)],
          ['The Start menu', () => void writeShortcuts(home, icon, names)],
          [
            'Installed apps',
            () => registerUninstall(uninstallValues(home, version, folderSize(home) / 1024, icon), names),
          ],
          ['The holo command', () => changeUserPath((raw) => withPathEntry(raw, L.bin))],
        ];
      },
      stillRunning: () => taskRunning(names),
      open: openWindow,
      unregister: (home, say) => {
        removeTask(names);
        removeShortcut(names.desk);
        removeShortcut(names.engine);
        removeUninstall(names);
        try {
          changeUserPath((raw) => withoutPathEntry(raw, layout(home).bin));
        } catch (err) {
          say(`Your PATH still has ${layout(home).bin}: ${said(err)}`);
        }
      },
      // (the installer puts bin\ on the PATH of the window it ran in too, not only of new ones)
      installed: () => [
        '  It starts when you sign in. Open it from the Start menu: HO[LO] Desk.',
        '  In this terminal or a new one: holo host status, holo host stop, holo host update. Your songs stay on this computer.',
      ],
    } satisfies System;
  }
  const places = o.places ?? linuxPlaces();
  const run = o.systemctl ?? systemctl;
  return {
    steps: (home, version) => {
      const icon = writePngIcon(home, version);
      const engineIcon = writePngIcon(home, version, 'engine') ?? icon;
      return [
        ['Starting when you sign in', () => registerUnit(home, places, run)],
        ['The apps menu', () => void writeEntries(home, icon, places, engineIcon)],
        ['The holo command', () => linkCommand(home, places)],
        ['The holo command in new terminals', () => void addToShellPath(places)],
      ];
    },
    stillRunning: () => unitRunning(run),
    open: openLinuxWindow,
    unregister: (home) => {
      removeUnit(places, run);
      removeEntries(places);
      unlinkCommand(home, places);
      removeFromShellPath(places);
    },
    installed: () => linuxInstalled(places.bin, process.env, inShellPath(places)),
  } satisfies System;
}

/**
 * What a Linux install says once it's in place. `bin` (~/.local/bin, where the `holo` link is) joins the
 * PATH at sign-in, and only when it was there then (Ubuntu's ~/.profile). Until then a terminal wouldn't
 * find `holo`, and would offer other commands instead. `shells`: a shell's startup file has the lines that
 * put it on the PATH (addToShellPath), so a new terminal finds it, and only this one needs its full name.
 */
export function linuxInstalled(bin: string, env: NodeJS.ProcessEnv = process.env, shells = false): string[] {
  const open = '  It starts when you sign in. Open it from your apps: HO[LO] Desk.';
  const commands = 'holo host status, holo host stop, holo host update. Your songs stay on this computer.';
  if (onPath(bin, env)) return [open, `  In a terminal: ${commands}`];
  const full = posix.join(bin, 'holo');
  const home = (env.HOME || homedir()).replace(/\/+$/, '');
  const said = full.startsWith(`${home}/`)
    ? `~/${full.slice(home.length + 1)}`
    : /[^\w./-]/.test(full)
      ? `'${full.replaceAll("'", `'\\''`)}'`
      : full;
  return shells
    ? [open, `  In a new terminal: ${commands}`, `  In this one, type holo with its folder: ${said} host status`]
    : [
        open,
        `  In a terminal: ${commands}`,
        `  Until you sign in again, type holo with its folder: ${said} host status`,
      ];
}

/** HO[LO] Engine put in place from its zip (Linux), whole or not at all; one running now is replaced as it runs. */
function placeEngine(home: string, zip: string): void {
  const { data } = unzipOne(readFileSync(zip));
  const file = enginePath(home);
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.part`;
  writeFileSync(part, data);
  chmodSync(part, 0o755);
  renameSync(part, file);
}

/** Where an installed copy's server answers, as its holo.env says (read as the server reads it). */
function hereOfHome(home: string): Here {
  return hereOf(readEnvFile(layout(home).env));
}

/** The studio's address, for a browser here. */
const urlOf = (h: Here) => `http://${h.host.includes(':') ? `[${h.host}]` : h.host}:${h.port}/`;

/**
 * The address for the studio's window on this computer: with a ticket in its fragment (which no server
 * sees), asked for with the runner key, so the browser it opens in may use the agent with no code
 * (apps/server/src/agent/auth.ts). Only whoever can read HO[LO]'s data folder has that key. The plain
 * address if there's no ticket (no key yet, a HO[LO] from before tickets).
 */
export async function windowUrl(home: string, url: string): Promise<string> {
  const L = layout(home);
  try {
    const dataDir = readEnvFile(L.env).HOLO_DATA_DIR || L.data;
    const key = readFileSync(join(dataDir, 'runner.key'), 'utf8').trim();
    const res = await fetch(`${url}api/agent/here-ticket`, {
      method: 'POST',
      headers: { 'x-holo-runner-key': key },
      signal: AbortSignal.timeout(5000),
    });
    const { ticket } = (await res.json()) as { ticket?: unknown };
    return res.ok && typeof ticket === 'string' && /^[\w-]{43}$/.test(ticket) ? `${url}#agent-here=${ticket}` : url;
  } catch {
    return url;
  }
}

/** Started (through what the installer registered, if it isn't running) and answering: whether it did. */
async function running(home: string, ms: number): Promise<boolean> {
  if (!(await bringUp(home))) return false;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await health(hereOfHome(home)))?.ok) return true;
    await sleep(1000);
  }
  return false;
}

/** HO[LO] stopped for good before its files change: false (said why) when it couldn't be. */
async function stoppedForGood(home: string, say: (line: string) => void, system: System): Promise<boolean> {
  const r = await stopHost(home);
  if (r.result === 'stuck') {
    say(
      `HO[LO] is running (pid ${r.pid}) and couldn't be stopped from here: stop it on the computer itself (holo host stop), or sign out and in, then try again`,
    );
    return false;
  }
  // the wrapper it ran in ends a moment after it: its file isn't rewritten while cmd still reads it
  const end = Date.now() + 15_000;
  while (Date.now() < end && system.stillRunning()) await sleep(500);
  await sleep(1000);
  return true;
}

/** `holo host install`: the exit code. */
export async function installHost(home: string, o: InstallOptions): Promise<number> {
  const say = o.say ?? console.log;
  const platform = o.platform ?? process.platform;
  if (!SYSTEMS.includes(platform)) {
    say('holo host install sets HO[LO] up on Windows and Linux for now: on this computer, see the README');
    return 1;
  }
  const system = systemOf(platform, o);
  const L = layout(home);
  if (!existsSync(L.version(o.version)) || !existsSync(L.node(o.node, platform))) {
    say(`HO[LO] ${o.version} on Node ${o.node} isn't in ${home}: run the installer`);
    return 1;
  }
  // a copy running now stops first: its wrappers may be written again, and Windows reads a .cmd as it
  // runs it, line by line from where it was
  if (existsSync(L.host) || !wrappersCurrent(home, platform)) {
    if (existsSync(L.host)) say('Stopping the HO[LO] running now');
    if (!(await stoppedForGood(home, say, system))) return 1;
  }
  // over another version: the songs' database copied first, as every update does
  const before = readPointer(L.current);
  if (before && before.version !== o.version && existsSync(L.env)) {
    const copy = await copyHere(envValue(readFileSync(L.env, 'utf8'), 'HOLO_DATA_DIR') || L.data);
    if (copy) say(copy);
  }
  const how = makeCurrent(home, { version: o.version, node: o.node });
  writeWrappers(home, platform);
  const { port, moved } = await writeEnv(home);
  if (moved) say(`Port ${PORT} is taken (another HO[LO]?): this one uses ${port}`);

  const warnings: string[] = [];
  const step = (what: string, f: () => void) => {
    try {
      f();
    } catch (err) {
      warnings.push(`${what}: ${said(err)}`);
    }
  };
  if (o.engineZip) step('HO[LO] Engine', () => placeEngine(home, o.engineZip as string));
  for (const [what, f] of system.steps(home, o.version)) step(what, f);
  for (const w of warnings) say(`Not set up: ${w}`);

  say(
    how === 'switched'
      ? `HO[LO] Desk ${o.version} is installed, over the version that was here (which comes back if this one doesn't start)`
      : `HO[LO] Desk ${o.version} is installed in ${home}`,
  );
  for (const line of system.installed()) say(line);
  if (o.start === false) return warnings.length ? 2 : 0;
  say('Starting HO[LO]…');
  const up = await running(home, 180_000);
  if (!up) {
    // installed all the same: it may be slow to start the first time
    say(`HO[LO] hasn't answered yet: holo host logs host says why (${join(L.logs, 'host.log')})`);
    return 2;
  }
  const url = urlOf(hereOfHome(home));
  say(`HO[LO] Desk is running: ${url}`);
  if (o.open !== false) system.open(await windowUrl(home, url));
  return warnings.length ? 2 : 0;
}

/** `holo host open`: started if it isn't, then the studio in its own window. The exit code. */
export async function openHost(home: string, platform: NodeJS.Platform = process.platform): Promise<number> {
  if (!readPointer(layout(home).current)) {
    console.log(`HO[LO] isn't installed in ${home}`);
    return 1;
  }
  const up = await running(home, 180_000);
  const url = urlOf(hereOfHome(home));
  // opened either way: a page that can't be reached says more than nothing happening
  if (SYSTEMS.includes(platform)) systemOf(platform, {}).open(up ? await windowUrl(home, url) : url);
  else console.log(url);
  return up ? 0 : 1;
}

/**
 * What HO[LO] keeps in its folder (layout.ts, the updater's downloads, the icons, the agent's API keys,
 * files on their way). install.sh's `holo_folder` has the same list.
 */
const OWN = new Set([
  'bin',
  'node',
  'versions',
  'engine',
  'agent',
  'agent-keys.json',
  'logs',
  'downloads',
  'data',
  'creations',
  'current',
  'trial',
  'state.json',
  'host.json',
  'host.sock',
  'stopping',
  'settled',
  'holo.env',
  'holo.ico',
  'holo.png',
  'holo-engine.png',
]);
export const holoOwn = (name: string) => OWN.has(name) || /\.\d+\.tmp$/.test(name);

export interface UninstallOptions {
  /** Remove the songs, packs and keys too (else asked, at a terminal; kept by default). */
  deleteData?: boolean;
  /** Ask nothing: songs are kept unless deleteData. */
  yes?: boolean;
  /**
   * Wait for Enter before ending, at a terminal: Windows' Installed apps runs the uninstall in a window
   * that closes the moment it ends, and what it said (where the songs stay) would go unread.
   */
  pause?: boolean;
  /** HO[LO] Engine's cache of the native module it unpacks (engineCache), for tests. */
  engineCache?: string;
  say?: (line: string) => void;
  names?: WindowsNames;
  places?: LinuxPlaces;
  systemctl?: Systemctl;
  platform?: NodeJS.Platform;
}

/**
 * Where HO[LO] Engine unpacks its native module when it starts (apps/companion/src/sea.ts's cacheDir, kept
 * the same): a cache any HO[LO] Engine makes again, so uninstalling removes it.
 */
export function engineCache(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'HOLO Engine');
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'HOLO Engine');
  return join(env.XDG_CACHE_HOME ?? join(home, '.cache'), 'holo-engine');
}

/** `holo host uninstall`: the exit code. With `pause`, at a terminal, it waits for Enter before ending. */
export async function uninstallHost(home: string, o: UninstallOptions = {}): Promise<number> {
  const code = await uninstallNow(home, o);
  if (o.pause && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question('Press Enter to close this window. ');
    rl.close();
  }
  return code;
}

async function uninstallNow(home: string, o: UninstallOptions): Promise<number> {
  const say = o.say ?? console.log;
  const platform = o.platform ?? process.platform;
  const L = layout(home);
  if (!SYSTEMS.includes(platform)) {
    say('holo host uninstall is for Windows and Linux for now: on this computer, see the README');
    return 1;
  }
  const system = systemOf(platform, o);
  if (!existsSync(home)) {
    say(`HO[LO] isn't installed in ${home}`);
    return 1;
  }
  let deleteData = o.deleteData ?? false;
  if (o.deleteData === undefined && !o.yes && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Keep your songs, packs and settings (in ${L.data})? [Y/n] `);
    rl.close();
    deleteData = /^n/i.test(answer.trim());
  }
  // what keeps this computer's experiences shared, first: it would start again what's stopped below
  const data = readEnvFile(L.env).HOLO_DATA_DIR || L.data;
  if (linkServiceOf(home, data, { platform })) {
    removeLinkService(data, { platform });
    say('What this computer shared with other studios is shared no more');
  }
  say('Stopping HO[LO]');
  const stopped = await stopHost(home, { sweep: true });
  if (stopped.result === 'stuck') {
    say(
      `HO[LO] is running (pid ${stopped.pid}) and couldn't be stopped from here: stop it on the computer itself (holo host stop), or sign out and in, then uninstall again. Nothing was removed.`,
    );
    return 1;
  }
  // and anything else run from its folder (HO[LO] Engine, say), but not this command
  for (const pid of processesUnder(home, platform)) if (pid !== process.pid) killTree(pid, platform);

  system.unregister(home, say);
  // HO[LO] Engine's unpacked native module: a cache, made again by any HO[LO] Engine that starts. Only for
  // the copy in the system's own place (never a test's, or one in a folder of HOLO_HOME's)
  const cache =
    o.engineCache ??
    (resolve(home) === resolve(holoHome({ ...process.env, HOLO_HOME: '' }, platform)) ? engineCache(platform) : null);
  if (cache) {
    try {
      rmSync(cache, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      // in use: left, and harmless
    }
  }

  // HO[LO]'s own files only (a folder given as HOLO_HOME may hold others): all but what this command
  // runs from (Windows: removed once it ends) and, unless asked, the songs
  const win = platform === 'win32';
  const later = win ? [join(home, 'node'), L.bin] : [];
  const keep = new Set([...(win ? ['node', 'bin'] : []), ...(deleteData ? [] : ['data', 'creations'])]);
  for (const name of readdirSync(home)) {
    if (keep.has(name) || !holoOwn(name)) continue;
    try {
      rmSync(join(home, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      later.push(join(home, name));
    }
  }
  // (once this command's own Node has ended: its window may wait for Enter a long while, or be closed)
  if (win) removeAfterExit(later, home, process.pid);
  // (elsewhere a running program's files can go: what was left is removed now, and the folder if empty)
  else {
    const left: string[] = [];
    for (const d of later) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        left.push(d);
      }
    }
    if (left.length) say(`Not removed (remove them yourself): ${left.join(', ')}`);
    if (existsSync(home) && readdirSync(home).length === 0) rmSync(home, { recursive: true, force: true });
  }
  say(
    deleteData
      ? 'HO[LO] Desk is uninstalled, and everything of it removed'
      : `HO[LO] Desk is uninstalled. Your songs, packs and settings stay in ${L.data}: installing HO[LO] again finds them.`,
  );
  return 0;
}
