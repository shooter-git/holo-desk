/**
 * Installing HO[LO] for one person on Linux, with no administrator: what `holo host install` and
 * `holo host uninstall` set up and take down.
 *
 *   - a systemd user unit, holo-desk.service (Docker's runner has its own, holo-runner.service),
 *     enabled for the user's own session: HO[LO] runs while they're signed in (no lingering);
 *   - entries in the apps menu: "HO[LO] Desk" (`holo host open`: started if it isn't, then the studio
 *     in a Chrome, Chromium, Edge or Brave app window, else the default browser) and "HO[LO] Engine";
 *   - ~/.local/bin/holo, a link to bin/holo, so `holo` works in a terminal (Ubuntu and most others put
 *     ~/.local/bin on PATH at sign-in when it's there);
 *   - when ~/.local/bin isn't on the PATH yet (it wasn't there at sign-in), two marked lines in ~/.bashrc
 *     (and ~/.zshrc) that add it, so a new terminal finds `holo` without signing in again.
 *
 * Folders follow the XDG settings (XDG_CONFIG_HOME, XDG_DATA_HOME). Paths in the unit and the menu
 * entries are quoted as each format wants, so a folder can be named anything. Only Node's own modules here.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { layout, writeAtomic } from '../layout.ts';

/** Where this install's files go for the person's own session (tests give their own). */
export interface LinuxPlaces {
  /** systemd's user units. */
  units: string;
  /** The apps menu's entries. */
  applications: string;
  /** Where the `holo` link goes. */
  bin: string;
  /** The shells' startup files that may get the lines putting `bin` on the PATH (bash's, then zsh's). */
  shells: string[];
}

export function linuxPlaces(env: NodeJS.ProcessEnv = process.env): LinuxPlaces {
  const home = env.HOME || homedir();
  const config = env.XDG_CONFIG_HOME || join(home, '.config');
  const data = env.XDG_DATA_HOME || join(home, '.local', 'share');
  return {
    units: join(config, 'systemd', 'user'),
    applications: join(data, 'applications'),
    bin: join(home, '.local', 'bin'),
    shells: [join(home, '.bashrc'), join(home, '.zshrc')],
  };
}

/** The names this install is known by (os.ts's LINUX_UNIT: what holo host start starts). */
export const LINUX_NAMES = {
  unit: 'holo-desk.service',
  desk: 'holo-desk.desktop',
  engine: 'holo-engine.desktop',
} as const;

/**
 * A path as one word of a unit's ExecStart: in double quotes, its backslashes and quotes escaped, and
 * systemd's own % (specifiers) and $ (variables) doubled.
 */
export function unitWord(s: string): string {
  return `"${s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/%/g, '%%')
    .replace(/\$/g, '$$$$')}"`;
}

/** A path as a unit's WorkingDirectory= (no quotes there: only its specifiers escaped). */
const unitPath = (s: string) => s.replace(/%/g, '%%');

/**
 * holo-desk.service: bin/holo-host, which runs the supervisor and starts it again after an update. Only
 * the wrapper is signalled to stop (it passes the signal on, and the supervisor stops what it started);
 * whatever is left a while later is ended. Not started again by systemd: the wrapper does that itself.
 */
export function unitText(home: string): string {
  const L = layout(home);
  return [
    '# HO[LO] Desk: started when you sign in (written by its installer; holo host uninstall removes it)',
    '[Unit]',
    'Description=HO[LO] Desk',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=/bin/sh ${unitWord(join(L.bin, 'holo-host'))}`,
    `WorkingDirectory=${unitPath(home)}`,
    'KillMode=mixed',
    'TimeoutStopSec=40',
    'Restart=no',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** systemctl --user, run quietly: whether it worked, and what it said. */
export type Systemctl = (args: string[]) => { ok: boolean; out: string; err: string };

export const systemctl: Systemctl = (args) => {
  const r = spawnSync('systemctl', ['--user', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr || r.error?.message || '').trim() };
};

function must(what: string, r: { ok: boolean; err: string }): void {
  if (!r.ok) throw new Error(`${what}: ${r.err.split('\n')[0] || 'systemctl failed'}`);
}

/** The unit written and enabled for the user's session (started by holo host start, or at sign-in). */
export function registerUnit(home: string, places = linuxPlaces(), run: Systemctl = systemctl): void {
  writeAtomic(join(places.units, LINUX_NAMES.unit), unitText(home));
  must('systemd', run(['daemon-reload']));
  must('systemd', run(['enable', LINUX_NAMES.unit]));
}

/** The unit disabled and removed. */
export function removeUnit(places = linuxPlaces(), run: Systemctl = systemctl): void {
  run(['disable', LINUX_NAMES.unit]);
  rmSync(join(places.units, LINUX_NAMES.unit), { force: true });
  run(['daemon-reload']);
}

/** Whether the unit runs now (its wrapper still going, a moment after the supervisor stopped). */
export function unitRunning(run: Systemctl = systemctl): boolean {
  return run(['is-active', '--quiet', LINUX_NAMES.unit]).ok;
}

/**
 * One argument of a menu entry's Exec= (the Desktop Entry Specification): as it is when it has nothing
 * special in it, else in double quotes with " ` $ \ escaped; a % doubled either way.
 */
export function execWord(s: string): string {
  const plain = s.replace(/%/g, '%%');
  if (/^[\w@+=:,./%-]+$/.test(s)) return plain;
  return `"${plain.replace(/(["`$\\])/g, '\\$1')}"`;
}

/** A value of a menu entry (a string: its backslashes and line breaks escaped). */
const entryValue = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');

export function desktopEntry(o: {
  name: string;
  comment: string;
  exec: string[];
  icon?: string | null;
  terminal?: boolean;
  dir?: string;
}): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    `Name=${entryValue(o.name)}`,
    `Comment=${entryValue(o.comment)}`,
    // (quoted, then escaped as any string value is: a backslash in a quoted word ends up as four)
    `Exec=${entryValue(o.exec.map(execWord).join(' '))}`,
    ...(o.dir ? [`Path=${entryValue(o.dir)}`] : []),
    ...(o.icon ? [`Icon=${entryValue(o.icon)}`] : []),
    `Terminal=${o.terminal ? 'true' : 'false'}`,
    'Categories=AudioVideo;Audio;Music;',
    '',
  ].join('\n');
}

/** HO[LO] Engine's program in an installed copy. */
export const enginePath = (home: string) => join(home, 'engine', 'holo-engine');

/**
 * The menu entries: HO[LO] Desk (`holo host open`) and, when it's installed, HO[LO] Engine (in a terminal:
 * its window is a terminal's, which says it's waiting for the studio, and closing it stops it).
 */
export function writeEntries(
  home: string,
  icon: string | null,
  places = linuxPlaces(),
  engineIcon: string | null = icon,
): string[] {
  const L = layout(home);
  const made: string[] = [];
  const desk = join(places.applications, LINUX_NAMES.desk);
  writeAtomic(
    desk,
    desktopEntry({
      name: 'HO[LO] Desk',
      comment: 'Open HO[LO] Desk (it starts if it isn’t running)',
      exec: [join(L.bin, 'holo'), 'host', 'open'],
      icon,
    }),
  );
  made.push(desk);
  const engine = enginePath(home);
  const engineEntry = join(places.applications, LINUX_NAMES.engine);
  if (existsSync(engine)) {
    writeAtomic(
      engineEntry,
      desktopEntry({
        name: 'HO[LO] Engine',
        comment: 'Low-latency audio and MIDI for HO[LO] Desk',
        exec: [engine],
        dir: dirname(engine),
        icon: engineIcon,
        terminal: true,
      }),
    );
    made.push(engineEntry);
  } else rmSync(engineEntry, { force: true });
  return made;
}

export function removeEntries(places = linuxPlaces()): void {
  for (const name of [LINUX_NAMES.desk, LINUX_NAMES.engine]) rmSync(join(places.applications, name), { force: true });
}

/** The menu's icons in HO[LO]'s folder, from the studio's own in a version (`dist/icons`): name, sources. */
const PNG_ICONS = {
  desk: { file: 'holo.png', from: ['icon-512.png', 'icon-192.png'] },
  // (HO[LO] Engine's own: versions before it have none, and its entry has the Desk's)
  engine: { file: 'holo-engine.png', from: ['engine-512.png', 'engine-192.png'] },
} as const;

/**
 * holo.png (HO[LO] Desk's) or holo-engine.png (HO[LO] Engine's) in HO[LO]'s folder, from the studio's own
 * icons in `version`: the menu's. Its path, or null when `version` has none.
 */
export function writePngIcon(home: string, version: string, which: keyof typeof PNG_ICONS = 'desk'): string | null {
  const icons = join(layout(home).version(version), 'apps', 'web', 'dist', 'icons');
  const { file: name, from: names } = PNG_ICONS[which];
  const from = names.map((f) => join(icons, f)).find((f) => existsSync(f));
  if (!from) return null;
  const file = join(home, name);
  copyFileSync(from, file);
  return file;
}

/**
 * The menu's icons kept to the copy that runs, for a copy installed before they changed: holo.png and
 * holo-engine.png from `version`, and this install's HO[LO] Engine entry moved onto its own icon from the
 * Desk's. Only for an install that has them (its holo.png), and only this install's entry.
 */
export function refreshPngIcons(home: string, version: string, places = linuxPlaces()): void {
  if (!existsSync(join(home, PNG_ICONS.desk.file))) return;
  writePngIcon(home, version);
  const engineIcon = writePngIcon(home, version, 'engine');
  const entry = join(places.applications, LINUX_NAMES.engine);
  if (!engineIcon || !existsSync(entry)) return;
  const text = readFileSync(entry, 'utf8');
  const was = `Icon=${entryValue(join(home, PNG_ICONS.desk.file))}\n`;
  if (text.includes(was)) writeAtomic(entry, text.replace(was, `Icon=${entryValue(engineIcon)}\n`));
}

/** Where a link points, made absolute; null when `path` isn't a link (or isn't there). */
function linkTarget(path: string): string | null {
  try {
    if (!lstatSync(path).isSymbolicLink()) return null;
    return resolve(dirname(path), readlinkSync(path));
  } catch {
    return null;
  }
}

/**
 * ~/.local/bin/holo, a link to this copy's bin/holo. Something else of that name that isn't a link to an
 * installed HO[LO]'s (a checkout's own script, say) is left, and said.
 */
export function linkCommand(home: string, places = linuxPlaces()): void {
  const link = join(places.bin, 'holo');
  const want = join(layout(home).bin, 'holo');
  const now = linkTarget(link);
  if (now === want) return;
  // an installed HO[LO]'s (bin/holo in a folder with its `current`), or one whose copy is gone
  const ours =
    now !== null &&
    basename(now) === 'holo' &&
    basename(dirname(now)) === 'bin' &&
    (existsSync(join(dirname(dirname(now)), 'current')) || !existsSync(now));
  if (existsSync(link) || now !== null) {
    if (!ours) throw new Error(`${link} is something else already: left as it is (HO[LO]'s is ${want})`);
    rmSync(link, { force: true });
  }
  mkdirSync(places.bin, { recursive: true });
  symlinkSync(want, link);
}

/** ~/.local/bin/holo removed, when it's this copy's link. */
export function unlinkCommand(home: string, places = linuxPlaces()): void {
  const link = join(places.bin, 'holo');
  if (linkTarget(link) === join(layout(home).bin, 'holo')) rmSync(link, { force: true });
}

/** The first of the lines a shell's startup file gets: what they're for, and that uninstalling takes them off. */
const PATH_MARK = '# HO[LO] Desk: the holo command in new terminals (holo host uninstall removes these two lines)';

/** The lines themselves: `bin` put on the PATH when it isn't there (quoted as sh, bash and zsh read it). */
export function pathLines(bin: string): string {
  const q = bin.replace(/[\\"$`]/g, '\\$&');
  return `${PATH_MARK}\ncase ":$PATH:" in *":${q}:"*) ;; *) export PATH="${q}:$PATH" ;; esac\n`;
}

/**
 * A new terminal finds `holo` before the next sign-in. ~/.local/bin joins the PATH at sign-in, and only when
 * it was there then (Ubuntu's ~/.profile), so right after a first install it isn't on it, even in a new
 * window. The startup files of bash and zsh that are there get the marked lines; the one of the person's
 * own shell ($SHELL) is made when it's missing. Nothing when `bin` is on the PATH now, or the lines are
 * there already. The files changed.
 */
export function addToShellPath(places: LinuxPlaces, env: NodeJS.ProcessEnv = process.env): string[] {
  if (onPath(places.bin, env)) return [];
  const own = basename(env.SHELL ?? '');
  const changed: string[] = [];
  for (const file of places.shells) {
    const there = existsSync(file);
    if (!there && basename(file) !== `.${own}rc`) continue;
    const text = there ? readFileSync(file, 'utf8') : '';
    if (text.includes(PATH_MARK)) continue;
    appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}\n${pathLines(places.bin)}`);
    changed.push(file);
  }
  return changed;
}

/** Whether one of the shells' startup files has the marked lines (so a new terminal finds `holo`). */
export function inShellPath(places: LinuxPlaces): boolean {
  return places.shells.some((f) => existsSync(f) && readFileSync(f, 'utf8').includes(PATH_MARK));
}

/** The marked lines taken off again, exactly them (and the blank line put before them): nothing else changes. */
export function removeFromShellPath(places: LinuxPlaces): void {
  for (const file of places.shells) {
    if (!existsSync(file)) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    const at = lines.indexOf(PATH_MARK);
    if (at < 0 || !lines[at + 1]?.startsWith('case ":$PATH:" in ')) continue;
    const from = at > 0 && lines[at - 1] === '' ? at - 1 : at;
    lines.splice(from, at + 2 - from);
    writeFileSync(file, lines.join('\n'));
  }
}

/** Whether `dir` is on this PATH (so `holo` works in a terminal now). */
export const onPath = (dir: string, env: NodeJS.ProcessEnv = process.env) =>
  (env.PATH ?? '').split(':').some((d) => d.replace(/\/+$/, '') === dir.replace(/\/+$/, ''));

/** The browsers that open a site as an app window, in order of preference. */
const APP_BROWSERS = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'microsoft-edge',
  'microsoft-edge-stable',
  'brave-browser',
  'brave',
];

/** A browser here that opens a site as an app window (Chrome, Chromium, Edge, Brave), or null. */
export function appBrowser(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const dirs = [...(env.PATH ?? '').split(':').filter(Boolean), '/snap/bin'];
  for (const name of APP_BROWSERS) for (const d of dirs) if (exists(join(d, name))) return join(d, name);
  return null;
}

/** Browsers with no app window, in order: a new window of their own. */
const OTHER_BROWSERS = ['firefox', 'x-www-browser'];

/**
 * How the studio opens in its own window: an app window (Chrome, Chromium, Edge, Brave), else Firefox's
 * own window, else the system's browser, else xdg-open. (A fresh Ubuntu has no browser for links until
 * Firefox has run once: xdg-open there opens the page's text in an editor.)
 */
export function windowCommand(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): [string, string[]] {
  const app = appBrowser(env, exists);
  if (app) return [app, [`--app=${url}`]];
  const dirs = [...(env.PATH ?? '').split(':').filter(Boolean), '/snap/bin'];
  for (const name of OTHER_BROWSERS)
    for (const d of dirs)
      if (exists(join(d, name))) return [join(d, name), name === 'firefox' ? ['--new-window', url] : [url]];
  return ['xdg-open', [url]];
}

/** The studio in its own window, started apart from this. */
export function openWindow(url: string): void {
  const [program, args] = windowCommand(url);
  const child = spawn(program, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}
