// Loaded first by a checkout's `holo` command (tools/install-skill.mjs): what Node compiles of it is kept
// in this checkout's node_modules, so the next command starts sooner (packages/host/src/compiled.cjs).
// Whatever is wrong with that, the command starts as it would without.
'use strict';
try {
  require('../packages/host/src/compiled.cjs').keepCompiled(require('node:path').join(__dirname, '..', 'node_modules'));
} catch {
  // compiled as it's read, then
}
