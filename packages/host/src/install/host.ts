/**
 * `holo host install | uninstall | open`: HO[LO] set up on this computer for this person (the one-line
 * installer puts Node and a version in place, then runs `holo host install`), taken off it again, and
 * opened. Windows for now; Linux and macOS follow. Only Node's own modules here.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { killTree } from '../keeper.ts';
import { layout, readEnvFile, readPointer } from '../layout.ts';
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
  say?: (line: string) => void;
  names?: WindowsNames;
  platform?: NodeJS.Platform;
}

/** Where an installed copy's server answers, as its holo.env says (read as the server reads it). */
function hereOfHome(home: string): Here {
  return hereOf(readEnvFile(layout(home).env));
}

/** The studio's address, for a browser here. */
const urlOf = (h: Here) => `http://${h.host.includes(':') ? `[${h.host}]` : h.host}:${h.port}/`;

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
async function stoppedForGood(home: string, say: (line: string) => void, names: WindowsNames): Promise<boolean> {
  const r = await stopHost(home);
  if (r.result === 'stuck') {
    say(
      `HO[LO] is running (pid ${r.pid}) and couldn't be stopped from here: stop it on the computer itself (holo host stop), or sign out and in, then try again`,
    );
    return false;
  }
  // the wrapper it ran in ends a moment after it: its file isn't rewritten while cmd still reads it
  const end = Date.now() + 15_000;
  while (Date.now() < end && taskRunning(names)) await sleep(500);
  await sleep(1000);
  return true;
}

/** `holo host install`: the exit code. */
export async function installHost(home: string, o: InstallOptions): Promise<number> {
  const say = o.say ?? console.log;
  const platform = o.platform ?? process.platform;
  const names = o.names ?? NAMES;
  if (platform !== 'win32') {
    say('holo host install sets HO[LO] up on Windows for now: on this computer, see the README');
    return 1;
  }
  const L = layout(home);
  if (!existsSync(L.version(o.version)) || !existsSync(L.node(o.node, platform))) {
    say(`HO[LO] ${o.version} on Node ${o.node} isn't in ${home}: run the installer`);
    return 1;
  }
  // a copy running now stops first: its wrappers may be written again, and Windows reads a .cmd as it
  // runs it, line by line from where it was
  if (existsSync(L.host) || !wrappersCurrent(home, platform)) {
    if (existsSync(L.host)) say('Stopping the HO[LO] running now');
    if (!(await stoppedForGood(home, say, names))) return 1;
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
  const icon = writeIcon(home, o.version);

  const warnings: string[] = [];
  const step = (what: string, f: () => void) => {
    try {
      f();
    } catch (err) {
      warnings.push(`${what}: ${said(err)}`);
    }
  };
  step('Starting when you sign in', () => registerTask(home, names));
  step('The Start menu', () => void writeShortcuts(home, icon, names));
  step('Installed apps', () =>
    registerUninstall(uninstallValues(home, o.version, folderSize(home) / 1024, icon), names),
  );
  step('The holo command', () => changeUserPath((raw) => withPathEntry(raw, L.bin)));
  for (const w of warnings) say(`Not set up: ${w}`);

  say(
    how === 'switched'
      ? `HO[LO] Desk ${o.version} is installed, over the version that was here (which comes back if this one doesn't start)`
      : `HO[LO] Desk ${o.version} is installed in ${home}`,
  );
  say('  It starts when you sign in. Open it from the Start menu: HO[LO] Desk.');
  say('  In a new terminal: holo host status, holo host stop, holo host update. Your songs stay on this computer.');
  if (o.start === false) return warnings.length ? 2 : 0;
  say('Starting HO[LO]…');
  const up = await running(home, 180_000);
  if (!up) {
    say(`HO[LO] hasn't answered yet: holo host logs host says why (${join(L.logs, 'host.log')})`);
    return 1;
  }
  const url = urlOf(hereOfHome(home));
  say(`HO[LO] Desk is running: ${url}`);
  if (o.open !== false) openWindow(url);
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
  if (platform === 'win32') openWindow(url);
  else console.log(url);
  return up ? 0 : 1;
}

export interface UninstallOptions {
  /** Remove the songs, packs and keys too (else asked, at a terminal; kept by default). */
  deleteData?: boolean;
  /** Ask nothing: songs are kept unless deleteData. */
  yes?: boolean;
  say?: (line: string) => void;
  names?: WindowsNames;
  platform?: NodeJS.Platform;
}

/** `holo host uninstall`: the exit code. */
export async function uninstallHost(home: string, o: UninstallOptions = {}): Promise<number> {
  const say = o.say ?? console.log;
  const platform = o.platform ?? process.platform;
  const names = o.names ?? NAMES;
  const L = layout(home);
  if (platform !== 'win32') {
    say('holo host uninstall is for Windows for now: on this computer, see the README');
    return 1;
  }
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

  removeTask(names);
  removeShortcut(names.desk);
  removeShortcut(names.engine);
  removeUninstall(names);
  try {
    changeUserPath((raw) => withoutPathEntry(raw, L.bin));
  } catch (err) {
    say(`Your PATH still has ${L.bin}: ${said(err)}`);
  }

  // all but what this command runs from (removed once it ends) and, unless asked, the songs
  const later = [join(home, 'node'), L.bin];
  const keep = new Set(['node', 'bin', ...(deleteData ? [] : ['data', 'creations'])]);
  for (const name of readdirSync(home)) {
    if (keep.has(name)) continue;
    try {
      rmSync(join(home, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      later.push(join(home, name));
    }
  }
  removeAfterExit(later, home);
  say(
    deleteData
      ? 'HO[LO] Desk is uninstalled, and everything of it removed'
      : `HO[LO] Desk is uninstalled. Your songs, packs and settings stay in ${L.data}: installing HO[LO] again finds them.`,
  );
  return 0;
}
