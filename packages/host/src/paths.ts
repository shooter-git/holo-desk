/**
 * The PATH the runner gets, so it finds the harnesses the person installed: this Node's folder first,
 * then the PATH their sign-in would give a new terminal (Windows: the user's and the machine's Path from
 * the registry, which an installer just changed; elsewhere: their login shell's), then the current one.
 * Only Node's own modules here.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { windowsPowerShellEnv } from './powershell.ts';

/** `%NAME%` in a registry value, from `env`. */
export const expandWindows = (value: string, env: NodeJS.ProcessEnv): string =>
  value.replace(/%([^%]+)%/g, (whole, name: string) => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
    return key ? (env[key] ?? whole) : whole;
  });

/**
 * The machine's and the user's Path, joined, as base64 of UTF-8: plain ASCII on the way out, so a folder
 * named in any language survives whatever code page the console has (reg.exe's output doesn't).
 */
const PATH_SCRIPT =
  "$p = @([Environment]::GetEnvironmentVariable('Path','Machine'), [Environment]::GetEnvironmentVariable('Path','User')) -join ';'; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))";

/** PATH_SCRIPT's answer, as folders. */
export function decodePath(output: string, env: NodeJS.ProcessEnv): string[] {
  const text = Buffer.from(output.trim(), 'base64').toString('utf8');
  return text
    .split(';')
    .map((d) => expandWindows(d.trim(), env))
    .filter(Boolean);
}

/** The machine's and the user's Path, as a new sign-in would see them now. */
export function registryPath(env: NodeJS.ProcessEnv = process.env): string[] {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PATH_SCRIPT], {
    encoding: 'utf8',
    env: windowsPowerShellEnv({}, env),
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 30_000,
    windowsHide: true,
  });
  return r.status === 0 ? decodePath(r.stdout ?? '', env) : [];
}

/** The person's shell: $SHELL, else the one their account names, else sh. */
function shellOf(env: NodeJS.ProcessEnv): string {
  if (env.SHELL) return env.SHELL;
  try {
    return userInfo().shell || '/bin/sh';
  } catch {
    return '/bin/sh';
  }
}

/**
 * The PATH a login shell sets up (`$SHELL -lc`), or nothing when it doesn't answer quickly. It writes
 * PATH to a file of its own: whatever the person's profile prints can't mix in, and with no input and
 * nothing to read its output, a profile that waits for either can't hold this up past the timeout.
 */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env, timeoutMs = 5000): string[] {
  let dir: string | null = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'holo-path-'));
    const out = join(dir, 'path');
    spawnSync(shellOf(env), ['-lc', 'printf %s "$PATH" > "$HOLO_PATH_OUT"'], {
      env: { ...env, HOLO_PATH_OUT: out },
      stdio: 'ignore',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    return readFileSync(out, 'utf8').split(':').filter(Boolean);
  } catch {
    return [];
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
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
