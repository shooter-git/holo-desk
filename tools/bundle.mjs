// `node tools/bundle.mjs [--out DIR]`: the release bundle an installed copy of HO[LO] runs, as
// `holo-desk-<version>.tar.gz` (and its .sha256) in DIR (the system's temp folder by default).
//
// It's what the Docker image carries, run by any Node 24 with no pnpm, git or links:
//   - the tracked files of apps/server, packages, packs.lock.json, package.json, LICENSE and CREDITS.md
//     (no tests, no engine bench, no stand-in harness), the built studio (apps/web/dist) and the engine
//     stamp, as they are: the server reads its engine's sources as text (their fingerprint), and it
//     starts .ts files itself;
//   - HO[LO]'s engine pinned for experiences at this commit, as a checkout pins it (packages/music/shipped:
//     packages/cli/src/shipped.ts), since an installed copy has no git or rolldown to pin it itself;
//   - the production dependencies of the server and the CLI, hoisted into ordinary folders, trimmed of
//     what never runs (tests, examples, docs, type declarations, source maps), licences kept;
//   - no links at all: HO[LO]'s own packages are found by packages/host/src/loader.cjs
//     (`node --require …/loader.cjs`), since a standard Windows user can't make symbolic links and
//     junctions aren't followed from an SSH sign-in;
//   - release.json: its version, commit and the Node it was built with.
// It checks what an installed copy needs (no links; short, ASCII names, none differing only by case,
// for Windows; no native modules; the engine's fingerprint unchanged), then runs it
// (tools/bundle-check.mjs) before packing it.
//
// Built on Linux only (CI's bundle job): a Windows checkout may change line endings, and with them
// the engine's fingerprint. Run `pnpm build` and `node tools/engine-stamp.mjs` first.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { SHIPPED_DIR, shipEngine } from '../packages/cli/src/shipped.ts';
import { LAUNCH } from '../packages/host/src/launch.ts';
import { engineLabel, engineSource, STAMP_FILE } from '../packages/music/src/identity.ts';

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = resolve(flag('--out') ?? join(tmpdir(), 'holo-bundle'));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const stage = join(out, `holo-desk-${version}`);
const archive = join(out, `holo-desk-${version}.tar.gz`);

/** At most this long (from the bundle's root): Windows' 260-character limit, less a user's folders. */
const MAX_PATH = 150;
/** Folders inside node_modules that never run. */
const TRIM_DIRS = new Set([
  'test',
  'tests',
  '__tests__',
  'example',
  'examples',
  'docs',
  'benchmark',
  'benchmarks',
  '.github',
]);
/** Files inside node_modules that never run (licences are kept). */
const TRIM_FILE = /\.(d\.ts|d\.mts|d\.cts|map|md|markdown)$/i;
const KEEP_FILE = /^(licen[cs]e|notice|copying)/i;
/** Tracked files left out: tests, the engine's bench, the harness stand-in (HO[LO]'s own checks only). */
const LEAVE = [
  /^apps\/server\/test\//,
  /^packages\/[^/]+\/test\//,
  /^packages\/engine\/bench\//,
  /^packages\/agent\/stand-in\//,
];

const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const fail = (why) => {
  console.error(`bundle: ${why}`);
  process.exit(1);
};

/** Every path under `dir`, depth first, as [absolute path, lstat]. */
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    yield [path, st];
    if (st.isDirectory()) yield* walk(path);
  }
}

/** Remove empty folders under `dir` (deepest first); `dir` itself too when `self`. */
function pruneEmpty(dir, self = false) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (lstatSync(path).isDirectory()) pruneEmpty(path, true);
  }
  if (self && readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
}

if (process.platform === 'win32') fail('build the bundle on Linux (line endings change the engine fingerprint)');
for (const [file, what] of [
  ['apps/web/dist/index.html', 'the built studio: run `pnpm build` first'],
  [STAMP_FILE, 'the engine stamp: run `node tools/engine-stamp.mjs` first'],
]) {
  if (!existsSync(join(root, file))) fail(`missing ${file} (${what})`);
}

// 1. the tracked files, the built studio and the engine stamp (nothing untracked, nothing local)
rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const tracked = git(
  'ls-files',
  '-z',
  '--',
  'apps/server',
  'packages',
  'packs.lock.json',
  'package.json',
  'pnpm-lock.yaml',
  'LICENSE',
  'CREDITS.md',
)
  .split('\0')
  .filter((f) => f && !LEAVE.some((re) => re.test(f)));
for (const file of tracked) {
  mkdirSync(dirname(join(stage, file)), { recursive: true });
  copyFileSync(join(root, file), join(stage, file));
}
cpSync(join(root, 'apps/web/dist'), join(stage, 'apps/web/dist'), { recursive: true });
copyFileSync(join(root, STAMP_FILE), join(stage, STAMP_FILE));
// the engine an experience pins from an installed copy: this commit's, pinned as a checkout pins it
const shipped = await shipEngine({ repo: root, dir: join(stage, SHIPPED_DIR) });
console.log(`bundle: engine ${engineLabel(shipped.engine)} pinned for experiences (${SHIPPED_DIR})`);

// 2. the server's and the CLI's production dependencies, hoisted into ordinary folders. The
// workspace is the server and the packages only: hoisting otherwise brings the studio's own
// dependencies along. The lock may only lose what that leaves out, never gain or change a version.
// the repo's own workspace file with fewer apps: its overrides (security fixes) hold here too
const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
if (!workspace.includes('  - apps/*\n')) fail('pnpm-workspace.yaml no longer lists apps/*');
writeFileSync(join(stage, 'pnpm-workspace.yaml'), workspace.replace('  - apps/*\n', '  - apps/server\n'));
execFileSync(
  'pnpm',
  ['install', '--prod', '--no-frozen-lockfile', '--prefer-offline', '--ignore-scripts', '--config.node-linker=hoisted'],
  { cwd: stage, stdio: ['ignore', 'ignore', 'inherit'] },
);
const locked = new Set(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8').split('\n'));
const gained = readFileSync(join(stage, 'pnpm-lock.yaml'), 'utf8')
  .split('\n')
  .filter((line) => !locked.has(line));
if (gained.length) fail(`installing changed the lock:\n  ${gained.slice(0, 10).join('\n  ')}`);
rmSync(join(stage, 'pnpm-lock.yaml'));
rmSync(join(stage, 'pnpm-workspace.yaml'));

// 3. no links (HO[LO]'s packages are the loader's to find), and none of pnpm's own bookkeeping
for (const [path, st] of [...walk(stage)]) if (st.isSymbolicLink()) rmSync(path);
for (const name of ['.bin', '@holo', '.modules.yaml', '.pnpm', '.pnpm-workspace-state-v1.json']) {
  rmSync(join(stage, 'node_modules', name), { recursive: true, force: true });
}

// 4. what never runs, inside node_modules only (HO[LO]'s own files are kept as they are)
let trimmed = 0;
const trim = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.isDirectory() ? TRIM_DIRS.has(name) : TRIM_FILE.test(name) && !KEEP_FILE.test(name)) {
      rmSync(path, { recursive: true });
      trimmed++;
    } else if (st.isDirectory()) trim(path);
  }
};
trim(join(stage, 'node_modules'));
pruneEmpty(stage);

// 5. what an installed copy needs
const problems = [];
const seen = new Map();
let files = 0;
let bytes = 0;
for (const [path, st] of walk(stage)) {
  const rel = relative(stage, path).split('\\').join('/');
  if (st.isSymbolicLink()) problems.push(`a link: ${rel}`);
  if (!/^[\x20-\x7e]+$/.test(rel)) problems.push(`not a plain ASCII name: ${rel}`);
  if (rel.length > MAX_PATH) problems.push(`longer than ${MAX_PATH} characters: ${rel}`);
  const folded = rel.toLowerCase();
  if (seen.has(folded)) problems.push(`differs only by case: ${rel} and ${seen.get(folded)}`);
  seen.set(folded, rel);
  if (st.isFile()) {
    files++;
    bytes += st.size;
    if (rel.endsWith('.node')) problems.push(`a native module: ${rel}`);
  }
}
const source = engineSource(stage);
if (source !== engineSource(root))
  problems.push(`the engine's fingerprint changed in the bundle (${source.slice(0, 12)})`);
if (shipped.engine.source !== source)
  problems.push(
    `the engine pinned for experiences (the last commit's) isn't the one it carries: commit the engine's changes first`,
  );
if (problems.length) fail(`not fit to install:\n  ${problems.slice(0, 20).join('\n  ')}`);

// 6. what it is
const commit = git('rev-parse', 'HEAD');
const date = git('log', '-1', '--format=%cI');
writeFileSync(
  join(stage, 'release.json'),
  // launch: how an installed copy's supervisor starts this version (packages/host/src/launch.ts)
  `${JSON.stringify({ format: 'holo-bundle', version, commit, date, node: process.versions.node, engine: source, launch: LAUNCH }, null, 2)}\n`,
);

// 7. it runs: the server, a host bounce (a fork and its Workers), the MCP server, the runner
execFileSync(process.execPath, [join(root, 'tools/bundle-check.mjs'), stage], { stdio: 'inherit' });

// 8. packed the same way every time (names sorted, one date, no owners), no top folder
const epoch = Math.floor(new Date(date).getTime() / 1000);
execFileSync(
  'sh',
  [
    '-c',
    'tar --sort=name --mtime="@$EPOCH" --owner=0 --group=0 --numeric-owner --format=gnu -C "$STAGE" -cf - . | gzip -n -9 > "$ARCHIVE"',
  ],
  { env: { ...process.env, EPOCH: String(epoch), STAGE: stage, ARCHIVE: archive }, stdio: 'inherit' },
);
const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
writeFileSync(`${archive}.sha256`, `${sha}  holo-desk-${version}.tar.gz\n`);
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
console.log(
  `bundle: holo-desk-${version}.tar.gz, ${mb(statSync(archive).size)} (${files} files, ${mb(bytes)} unpacked, ${trimmed} trimmed), sha256 ${sha}`,
);
console.log(`bundle: in ${out}`);
