/**
 * HO[LO]'s own packages, found without links: loaded with `node --require <absolute path of this file>`.
 *
 * In a checkout or the Docker image, pnpm links each `@holo/*` package into node_modules. An installed
 * copy carries no links (on Windows a standard user can't make symbolic links, and junctions aren't
 * followed from an SSH sign-in), so this hook resolves `@holo/<package>[/<subpath>]` itself: to the file
 * the package's `exports` names, under `packages/`, where Node will strip its TypeScript (it won't under
 * node_modules). It answers `import`, `require()`, `require.resolve()` and `import.meta.resolve()` alike;
 * everything else resolves as it always does.
 *
 * Children inherit it: a Worker re-runs `--require` preloads from its parent's execArgv, and the Node
 * processes HO[LO] starts itself are given `loaderFlags()` (node-flags.ts), which passes on this file, by
 * its absolute path, and nothing else. A checkout or the Docker image never loads it, so nothing changes
 * there.
 */
'use strict';

const { registerHooks } = require('node:module');
const { existsSync, readdirSync, readFileSync, realpathSync } = require('node:fs');
const { basename, dirname, join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const root = resolve(__dirname, '..', '..', '..');
const packages = join(root, 'packages');

// an installed copy (HO[LO]'s folder, versions/<version>) keeps what Node compiles of it in its version's own
// folder, which goes when the version does, so its next start is sooner (compiled.cjs). Whatever is wrong
// with that, it starts as it would without
if (basename(dirname(root)) === 'versions') {
  try {
    require('./compiled.cjs').keepCompiled(root);
  } catch {
    // compiled as it's read, then
  }
}

/** '@holo/engine/node' → the file URL of what packages/engine's exports name for './node'. */
const targets = new Map();
for (const dir of readdirSync(packages)) {
  const manifest = join(packages, dir, 'package.json');
  if (!existsSync(manifest)) continue;
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  if (typeof pkg.name !== 'string' || !pkg.name.startsWith('@holo/') || pkg.exports === undefined) continue;
  const exports = typeof pkg.exports === 'string' ? { '.': pkg.exports } : pkg.exports;
  for (const [subpath, target] of Object.entries(exports)) {
    // only plain './x' → './src/x.ts' exports: anything else would resolve in a checkout (through
    // pnpm's links) but not here, so it fails loudly (CI's bundle check runs this) rather than later
    if (typeof target !== 'string' || subpath.includes('*') || !subpath.startsWith('.')) {
      throw new Error(`${pkg.name}: the loader can't map its export ${JSON.stringify(subpath)}: give it a plain path`);
    }
    // the real path, as Node's own resolution gives it, so a module is never loaded twice
    targets.set(pkg.name + subpath.slice(1), pathToFileURL(realpathSync(join(packages, dir, target))).href);
  }
}

// what node-flags.ts passes on to the Node processes HO[LO] starts (this file, by its absolute path)
globalThis[Symbol.for('holo.loader')] = realpathSync(__filename);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = targets.get(specifier);
    // a file URL answered directly: handing it to Node's own resolver works for import, not require
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
});
