/**
 * HO[LO]'s own packages, found without links: loaded with `node --require <this file>`.
 *
 * In a checkout or the Docker image, pnpm links each `@holo/*` package into node_modules. An installed
 * copy carries no links (on Windows a standard user can't make symbolic links, and junctions aren't
 * followed from an SSH sign-in), so this hook resolves `@holo/<package>[/<subpath>]` itself: to the file
 * the package's `exports` names, under `packages/`, where Node will strip its TypeScript (it won't under
 * node_modules). Everything else resolves as it always does.
 *
 * Children inherit it: a Worker re-runs `--require` preloads from its parent's execArgv, and the
 * processes HO[LO] forks or spawns pass it on (`preloadFlags` in node-flags.ts). A checkout or the
 * Docker image never loads this file, so nothing changes there.
 */
'use strict';

const { registerHooks } = require('node:module');
const { existsSync, readdirSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const root = resolve(__dirname, '..', '..', '..');
const packages = join(root, 'packages');

/** '@holo/engine/node' → the file URL of what packages/engine's exports name for './node'. */
const targets = new Map();
for (const dir of readdirSync(packages)) {
  const manifest = join(packages, dir, 'package.json');
  if (!existsSync(manifest)) continue;
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  if (typeof pkg.name !== 'string' || !pkg.name.startsWith('@holo/') || !pkg.exports) continue;
  const exports = typeof pkg.exports === 'string' ? { '.': pkg.exports } : pkg.exports;
  for (const [subpath, target] of Object.entries(exports)) {
    if (typeof target !== 'string') continue;
    targets.set(pkg.name + subpath.slice(1), pathToFileURL(join(packages, dir, target)).href);
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(targets.get(specifier) ?? specifier, context);
  },
});
