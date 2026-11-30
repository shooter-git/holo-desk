/**
 * The PATH the runner gets, so it finds the harnesses the person installed: this Node's folder first,
 * then the PATH their sign-in would give a new terminal (Windows: the user's and the machine's Path from
 * the registry, which an installer just changed; elsewhere: their login shell's), then the current one.
 * Only Node's own modules here.
 */
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/** `%NAME%` in a registry value, from `env`. */
export const expandWindows = (value: string, env: NodeJS.ProcessEnv): string =>
  value.replace(/%([^%]+)%/g, (whole, name: string) => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
    return key ? (env[key] ?? whole) : whole;
  });

/** A `reg query … /v Path` answer's value, or ''. */
export function regValue(output: string): string {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(output);
  return m?.[1]?.trim() ?? '';
}

/** The user's and the machine's Path, as a new sign-in would see them now. */
export function registryPath(env: NodeJS.ProcessEnv = process.env): string[] {
  const read = (key: string) =>
    regValue(spawnSync('reg', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true }).stdout ?? '');
  const machine = read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment');
  const user = read('HKCU\\Environment');
  return [machine, user]
    .filter(Boolean)
    .flatMap((v) => expandWindows(v, env).split(';'))
    .filter(Boolean);
}

/** The PATH a login shell sets up (`$SHELL -lc`), or nothing when it doesn't answer quickly. */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env): string[] {
  const shell = env.SHELL || '/bin/sh';
  const r = spawnSync(shell, ['-lc', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 5000, env });
  return r.status === 0 && r.stdout ? r.stdout.split(':').filter(Boolean) : [];
}

/** The runner's PATH: Node's folder, the sign-in's PATH, the current one, ~/.local/bin; each once. */
export function runnerPath(
  node: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const current = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
  const signIn = platform === 'win32' ? registryPath(env) : loginShellPath(env);
  const local = join(env.HOME || env.USERPROFILE || homedir(), '.local', 'bin');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of [dirname(node), ...signIn, ...current, local]) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out.join(platform === 'win32' ? ';' : ':');
}
