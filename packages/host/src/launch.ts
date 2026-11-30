/**
 * How a version is started: its loader, the Node flags it needs, its server's and runner's entry points,
 * and what's loaded once before switching to it. A version says so in its release.json (`launch`,
 * written by tools/bundle.mjs), so a later version can move them without the supervisor running now
 * (an older one) needing to know; what a release.json leaves out is as here. Paths are relative to the
 * version's folder, and never leave it. Only Node's own modules here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Launch {
  loader: string;
  node: string[];
  server: string[];
  runner: string[];
  preflight: string[];
}

export const LAUNCH: Launch = {
  loader: 'packages/host/src/loader.cjs',
  node: ['--disable-warning=ExperimentalWarning'],
  server: ['apps/server/src/main.ts'],
  runner: ['packages/cli/src/main.ts', 'runner'],
  preflight: ['packages/host/src/supervisor.ts', 'apps/server/src/app.ts', 'packages/cli/src/runner.ts'],
};

/** A path inside a version's folder: relative, no `..`, no drive. */
const inside = (p: unknown): p is string =>
  typeof p === 'string' && p.length > 0 && !/^([a-zA-Z]:|[\\/])/.test(p) && !p.split(/[\\/]/).includes('..');
const strings = (a: unknown): a is string[] => Array.isArray(a) && a.every((x) => typeof x === 'string');

/** A version's launch, from its release.json; what's missing or not well formed, as LAUNCH. */
export function launchOf(dir: string): Launch {
  let raw: Partial<Record<keyof Launch, unknown>> = {};
  try {
    const r = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')) as { launch?: unknown };
    if (r.launch && typeof r.launch === 'object') raw = r.launch as typeof raw;
  } catch {
    // none: as LAUNCH
  }
  const entry = (v: unknown, d: string[]) => (strings(v) && v.length > 0 && inside(v[0]) ? v : d);
  return {
    loader: inside(raw.loader) ? raw.loader : LAUNCH.loader,
    node: strings(raw.node) && raw.node.every((f) => f.startsWith('--')) ? raw.node : LAUNCH.node,
    server: entry(raw.server, LAUNCH.server),
    runner: entry(raw.runner, LAUNCH.runner),
    preflight: strings(raw.preflight) && raw.preflight.every(inside) ? raw.preflight : LAUNCH.preflight,
  };
}
