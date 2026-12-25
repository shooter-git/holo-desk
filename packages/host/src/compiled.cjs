/**
 * Where Node keeps what it made of HO[LO]'s TypeScript (each file with its types stripped, and compiled),
 * so a program's next start reads that instead of making it again: well over half of a start's work. Node
 * checks what it kept against the source, so an edited file is made afresh.
 *
 * What's kept is run as it stands, so its folder is this user's alone: `<parent>/.compiled/<version>`, for
 * a parent that is too (never the system's shared temporary folder). Anything in the way (a read-only
 * folder, someone else's, a link), and a program starts as it would have without.
 *
 * CommonJS, and only Node's own modules: it runs before anything is kept (loader.cjs), so as TypeScript it
 * would be stripped afresh at every start, close to a tenth of a second for this file alone.
 */
'use strict';

const { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } = require('node:fs');
const { enableCompileCache } = require('node:module');
const { isAbsolute, join } = require('node:path');

/** A folder of this user's alone, in one that's there; whether it was made now. Throws when it can't be one. */
function own(path) {
  let made = true;
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    made = false;
  }
  const st = lstatSync(path);
  if (!st.isDirectory()) throw new Error(`${path} isn't a folder`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid())
    throw new Error(`${path} belongs to someone else`);
  if (process.platform !== 'win32' && (st.mode & 0o777) !== 0o700) chmodSync(path, 0o700);
  return made;
}

/**
 * The folder for this version of HO[LO] in `parent` (an absolute path, there already), made if need be and
 * the other versions' then removed; undefined when there can't be one.
 */
function compiledFolder(parent) {
  try {
    if (!isAbsolute(parent)) return undefined;
    const { version } = require('../package.json');
    const all = join(parent, '.compiled');
    own(all);
    const folder = join(all, version);
    if (own(folder))
      for (const name of readdirSync(all))
        if (name !== version) rmSync(join(all, name), { recursive: true, force: true });
    return folder;
  } catch {
    return undefined;
  }
}

/**
 * This program keeps what it compiles from here on in `parent` (compiledFolder), unless whoever started it
 * set Node's own variables for it, or `parent` is another user's (run once with sudo, it would leave a folder
 * its owner can't use, or remove). Said to Node here rather than with NODE_COMPILE_CACHE, which every program
 * it starts would be handed too.
 */
function keepCompiled(parent) {
  if (process.env.NODE_COMPILE_CACHE || process.env.NODE_DISABLE_COMPILE_CACHE) return;
  if (typeof process.getuid === 'function' && statSync(parent).uid !== process.getuid()) return;
  const folder = compiledFolder(parent);
  // (it says so rather than throw when it can't)
  if (folder) enableCompileCache(folder);
}

module.exports = { compiledFolder, keepCompiled };
