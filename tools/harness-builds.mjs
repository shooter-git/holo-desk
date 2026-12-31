// The newest versions of the agent's harnesses, and their programs for Linux x64, from where each vendor's own
// installer (or npm) gets them. For .github/workflows/harness-check.yml, which tries each with HO[LO].
//
//   node tools/harness-builds.mjs list [harness[@version]]   prints them as JSON, a line
//   node tools/harness-builds.mjs fetch <one of them> <new folder>   prints the program's path
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const VERSION = /^\d+(\.\d+)+(-[0-9A-Za-z.]+)?$/;
const ANTIGRAVITY = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json';
const cursorUrl = (version) => `https://downloads.cursor.com/lab/${version}/linux/x64/agent-cli-package.tar.gz`;

async function get(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res;
}
const text = async (url) => (await get(url)).text();
/** What npm has of a package: its tags and its versions. */
const npm = async (name) =>
  (await get(`https://registry.npmjs.org/${name}`, { accept: 'application/vnd.npm.install-v1+json' })).json();

const numbers = (v) => v.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
/** Later versions last; of two that differ only in their test build, the later build. */
export function byVersion(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Codex's newest release and, when it's ahead of that, its newest test build. */
export function codexVersions({ 'dist-tags': tags, versions }) {
  const release = tags.latest;
  const test = Object.keys(versions)
    .filter((v) => /^\d+\.\d+\.\d+-alpha\.[\d.]+$/.test(v))
    .sort(byVersion)
    .at(-1);
  const ahead = test && byVersion(test.split('-')[0], release) > 0;
  return [
    { harness: 'codex', version: release, channel: 'release' },
    ...(ahead ? [{ harness: 'codex', version: test, channel: 'test build' }] : []),
  ];
}

/** Claude Code's two channels (one when they're the same version). */
export function claudeVersions({ 'dist-tags': tags }) {
  return [
    { harness: 'claude', version: tags.latest, channel: 'latest' },
    ...(tags.stable && tags.stable !== tags.latest
      ? [{ harness: 'claude', version: tags.stable, channel: 'stable' }]
      : []),
  ];
}

/** The version Cursor's installer gets. */
export function cursorVersion(script) {
  const version = /downloads\.cursor\.com\/lab\/([\w.-]+)\//.exec(script)?.[1];
  if (!version) throw new Error('Cursor’s installer names no version');
  return { harness: 'cursor', version, channel: 'release' };
}

const NEWEST = {
  codex: async () => codexVersions(await npm('@openai/codex')),
  claude: async () => claudeVersions(await npm('@anthropic-ai/claude-code')),
  cursor: async () => [cursorVersion(await text('https://cursor.com/install'))],
  antigravity: async () => {
    const { version, url, sha512 } = JSON.parse(await text(ANTIGRAVITY));
    return [{ harness: 'antigravity', version, channel: 'release', url, sha512 }];
  },
};

/** What to check: the newest of each, of one harness, or the version asked for. */
async function list(asked = '') {
  const [harness, version] = asked.split('@');
  if (harness && !NEWEST[harness]) throw new Error(`Not a harness: ${harness}`);
  if (version) {
    if (!VERSION.test(version)) throw new Error(`Not a version: ${version}`);
    if (harness === 'antigravity') throw new Error('Antigravity gives only its newest version');
    return [{ harness, version, channel: 'asked for' }];
  }
  // one vendor's site that doesn't answer leaves the others checked
  const found = await Promise.allSettled((harness ? [harness] : Object.keys(NEWEST)).map((id) => NEWEST[id]()));
  for (const f of found) if (f.status === 'rejected') console.error(`::warning::${f.reason?.message ?? f.reason}`);
  const builds = found.flatMap((f) => (f.status === 'fulfilled' ? f.value : []));
  if (!builds.length) throw new Error('No version was found');
  for (const b of builds) if (!VERSION.test(b.version)) throw new Error(`Not a version: ${b.version}`);
  return builds;
}

function run(command, args, cwd) {
  const out = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (out.status !== 0) throw new Error(`${command}: ${out.stderr || out.error?.message}`);
}

/** From npm, without running the package's install scripts. */
function fromNpm(spec, dir) {
  run('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--prefix', dir, spec], dir);
}

async function fromArchive(url, dir, sha512) {
  const bytes = Buffer.from(await (await get(url)).arrayBuffer());
  if (sha512 && createHash('sha512').update(bytes).digest('hex') !== sha512)
    throw new Error(`${url}: not its checksum`);
  const file = join(dir, 'download.tar.gz');
  writeFileSync(file, bytes);
  run('tar', ['-xzf', file, '-C', dir], dir);
}

/** Put a version's program in `dir` (made here, new): its path. */
async function fetchBuild(build, dir) {
  if (!NEWEST[build.harness] || !VERSION.test(build.version)) throw new Error('Not one of the versions listed');
  mkdirSync(dir, { recursive: false });
  switch (build.harness) {
    case 'codex':
      fromNpm(`@openai/codex@${build.version}`, dir);
      return join(dir, 'node_modules', '.bin', 'codex');
    case 'claude':
      // the program itself, which the package's install script would put in place
      fromNpm(`@anthropic-ai/claude-code-linux-x64@${build.version}`, dir);
      return join(dir, 'node_modules', '@anthropic-ai', 'claude-code-linux-x64', 'claude');
    case 'cursor':
      await fromArchive(cursorUrl(build.version), dir);
      return join(dir, 'dist-package', 'cursor-agent');
    case 'antigravity':
      await fromArchive(build.url, dir, build.sha512);
      return join(dir, 'antigravity');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [what, a, b] = process.argv.slice(2);
  if (what === 'list') console.log(JSON.stringify(await list(a)));
  else if (what === 'fetch' && a && b) console.log(await fetchBuild(JSON.parse(a), resolve(b)));
  else {
    console.error('Usage: node tools/harness-builds.mjs list [harness[@version]] | fetch <build> <new folder>');
    process.exit(2);
  }
}
