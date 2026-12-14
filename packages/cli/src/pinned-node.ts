/**
 * The Node.js a project's music builds with: exactly the version its engine pins, so a build is the
 * same on any computer. Found as the Node.js running this, or one that nvm, fnm or volta installed; never
 * another version in its place.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where nvm, fnm and volta keep a version's node, on this kind of computer. */
export function nodePlaces(
  version: string,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
): string[] {
  const v = `v${version}`;
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    const roaming = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    return [
      join(env.NVM_HOME ?? join(roaming, 'nvm'), v, 'node.exe'),
      join(env.FNM_DIR ?? join(roaming, 'fnm'), 'node-versions', v, 'installation', 'node.exe'),
      join(env.VOLTA_HOME ?? join(local, 'Volta'), 'tools', 'image', 'node', version, 'node.exe'),
    ];
  }
  const fnm = [
    env.FNM_DIR,
    env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, 'fnm') : undefined,
    join(home, '.local', 'share', 'fnm'),
    join(home, 'Library', 'Application Support', 'fnm'),
    join(home, '.fnm'),
  ].filter((d): d is string => !!d);
  return [
    join(env.NVM_DIR ?? join(home, '.nvm'), 'versions', 'node', v, 'bin', 'node'),
    ...fnm.map((d) => join(d, 'node-versions', v, 'installation', 'bin', 'node')),
    join(env.VOLTA_HOME ?? join(home, '.volta'), 'tools', 'image', 'node', version, 'bin', 'node'),
  ];
}

/** The node of exactly `version` on this computer, or null: this one, or one nvm, fnm or volta installed. */
export function pinnedNode(version: string, opts: { env?: NodeJS.ProcessEnv; home?: string } = {}): string | null {
  if (process.versions.node === version) return process.execPath;
  for (const file of nodePlaces(version, opts.env, opts.home)) {
    if (!existsSync(file)) continue;
    try {
      // (it says which it is: a folder named for one version could hold another)
      if (execFileSync(file, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim() === `v${version}`)
        return file;
    } catch {
      // not one that runs
    }
  }
  return null;
}

/** How to get that version, said when it isn't here. */
export const installNode = (version: string) =>
  `nvm install ${version} (or fnm install ${version}, or volta install node@${version})`;
