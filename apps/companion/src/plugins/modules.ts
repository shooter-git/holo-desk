/**
 * Format modules: plugin formats the helper doesn't host itself, each a program of its own that speaks
 * the helper protocol (docs/plugins.md), found in HO[LO] Engine's add-ons folders. Each module is a
 * folder with a `module.json`:
 *
 *   { "format": "vst2", "name": "VST2", "protocol": 1, "os": "win32", "arch": "x64",
 *     "exe": "holo-vst2.exe", "args": [], "ext": [".dll"], "folders": ["%PROGRAMFILES%\\VSTPlugins"] }
 *
 * `format` is its own id (lower case letters, digits and -); `exe` is beside module.json; `ext` says
 * which files are its plugins; `folders` where they are (%VAR%, $VAR and ~ are expanded). A module is
 * refused, said in the log, when its protocol's major version isn't this Engine's, it's for another
 * system, or it names a format the helper hosts already.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { FormatFolders } from './catalog.ts';
import { HP } from './layout.ts';

export interface FormatModule extends FormatFolders {
  /** How people know the format ("VST2"). */
  name: string;
  exe: string;
  args: string[];
  /** Where it was found. */
  dir: string;
}

const FORMAT = /^[a-z0-9-]{1,16}$/;

/** A folder with %VAR%, $VAR / ${VAR} and a leading ~ filled in. */
export function expandFolder(dir: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return dir
    .replace(/%([A-Za-z0-9_]+)%/g, (_, v: string) => env[v] ?? env[v.toUpperCase()] ?? '')
    .replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_, v: string) => env[v] ?? '')
    .replace(/^~(?=$|[\\/])/, home);
}

/** The add-ons folders: HO[LO] Engine's settings folder's, beside the Engine, and HOLO_ENGINE_ADDONS. */
export function addonFolders(settingsDir: string | null, env: NodeJS.ProcessEnv = process.env): string[] {
  const list = (env.HOLO_ENGINE_ADDONS ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  return [
    ...list,
    ...(settingsDir ? [join(settingsDir, 'addons')] : []),
    join(resolve(process.execPath, '..'), 'holo-addons'),
  ];
}

/** Every format module in those folders this Engine can use (`builtIn`: the helper's own formats). */
export function findModules(
  folders: string[],
  builtIn: string[],
  log: (line: string) => void = () => {},
  env: NodeJS.ProcessEnv = process.env,
): FormatModule[] {
  const out: FormatModule[] = [];
  const taken = new Set(builtIn);
  for (const root of new Set(folders)) {
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const dir = join(root, name);
      const file = join(dir, 'module.json');
      if (!existsSync(file)) continue;
      const refuse = (why: string) => log(`The plugin format module in ${dir} isn’t used: ${why}`);
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      } catch (err) {
        refuse(`its module.json can't be read (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      const format = typeof m.format === 'string' ? m.format : '';
      if (!FORMAT.test(format)) {
        refuse('its "format" isn’t lower case letters, digits and - (at most 16)');
        continue;
      }
      if (taken.has(format)) {
        refuse(`${format} is hosted already`);
        continue;
      }
      const major = Math.floor(Number(m.protocol));
      if (major !== HP.VERSION_MAJOR) {
        refuse(`it speaks the helper protocol ${m.protocol ?? '(none said)'}, and this Engine ${HP.VERSION_MAJOR}`);
        continue;
      }
      if (m.os !== undefined && m.os !== process.platform) {
        refuse(`it's for ${String(m.os)}`);
        continue;
      }
      if (m.arch !== undefined && m.arch !== process.arch) {
        refuse(`it's for ${String(m.arch)} processors`);
        continue;
      }
      const exe = typeof m.exe === 'string' ? resolve(dir, expandFolder(m.exe, env)) : '';
      // (its program is the module's own, beside it, or one it names outright)
      if (!exe || !existsSync(exe) || !statSync(exe).isFile()) {
        refuse(`its program ${m.exe ? `"${String(m.exe)}" ` : ''}isn't there`);
        continue;
      }
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
      const ext = strings(m.ext)[0] ?? '';
      if (!ext) {
        refuse('it names no "ext" (which files are its plugins)');
        continue;
      }
      taken.add(format);
      out.push({
        format,
        name: typeof m.name === 'string' && m.name ? m.name.slice(0, 40) : format.toUpperCase(),
        exe,
        args: strings(m.args),
        ext,
        dirs: strings(m.folders)
          .map((d) => expandFolder(d, env))
          .filter((d) => d && !d.endsWith(sep + sep)),
        dir,
      });
      log(`Plugin format module: ${typeof m.name === 'string' ? m.name : format} (${dir})`);
    }
  }
  return out;
}
