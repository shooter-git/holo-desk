// `node tools/bundle-check.mjs <bundle folder>`: run a release bundle (tools/bundle.mjs) with nothing
// but this Node and the bundle's own loader, as an installed copy runs it, on Linux, macOS or
// Windows: no pnpm, no links, no checkout. It checks:
//   - the server answers (/api/health: its version, the engine stamp; the studio page, cross-origin
//     isolated);
//   - a host bounce finishes (the server forks a child, which starts render Workers);
//   - HO[LO]'s MCP server answers, started with exactly the arguments mcpServer() gives a harness;
//   - the runner connects with the server's key.
// Exits 1 if any fails. Uses only Node's own modules, so it runs from a checkout with nothing installed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = resolve(process.argv[2] ?? '');
const loader = join(dir, 'packages', 'host', 'src', 'loader.cjs');
if (!process.argv[2] || !existsSync(loader)) {
  console.error('Usage: node tools/bundle-check.mjs <bundle folder> (one with packages/host/src/loader.cjs)');
  process.exit(2);
}
const release = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8'));
const node = process.execPath;
const flags = ['--require', loader, '--disable-warning=ExperimentalWarning'];
const data = mkdtempSync(join(tmpdir(), 'holo-bundle-check-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
let failed = 0;

const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
  return ok;
};

/** A free port on this computer. */
const freePort = () =>
  new Promise((done, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/** A bundle process, its output kept (shown if a check fails). */
function start(args, env = {}) {
  const child = spawn(node, [...flags, ...args], {
    cwd: dir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.out = '';
  child.stdout.on('data', (d) => (child.out += d));
  child.stderr.on('data', (d) => (child.out += d));
  children.push(child);
  return child;
}

/** Ask `fn` until it gives something truthy, for up to `ms`. */
async function until(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      // not yet
    }
    await sleep(500);
  }
  return null;
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = {
  HOLO_DATA_DIR: data,
  HOLO_CREATIONS_DIR: join(data, 'creations'),
  HOLO_WEB_DIR: join(dir, 'apps', 'web', 'dist'),
  HOLO_PORT: String(port),
  HOLO_HOST: '127.0.0.1',
  HOLO_OMR_URL: '',
};
const json = async (path, init) => {
  const r = await fetch(base + path, init);
  return r.json();
};

try {
  console.log(
    `Checking HO[LO] ${release.version} (${release.commit.slice(0, 12)}) in ${dir} with Node ${process.versions.node}`,
  );

  // the server
  const server = start([join(dir, 'apps', 'server', 'src', 'main.ts')], env);
  const health = await until(() => json('/api/health'), 90_000);
  if (!check(health?.ok === true, `the server answers (${health ? `version ${health.version}` : 'no answer'})`)) {
    throw new Error(server.out.slice(-2000));
  }
  check(health.version === release.version, `its version is the bundle's (${release.version})`);
  check(
    Boolean(health.engine?.commit),
    `it knows its engine's commit from the stamp (${health.engine?.commit?.slice(0, 12) ?? 'none'})`,
  );
  const page = await fetch(`${base}/`);
  check(
    page.status === 200 && page.headers.get('cross-origin-embedder-policy') === 'require-corp',
    `the studio page, cross-origin isolated (HTTP ${page.status})`,
  );

  // a host bounce: the server forks host-bounce-child.ts, which starts render Workers
  const song = await json('/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Bundle check' }),
  });
  const doc = await json(`/api/projects/${song.id}`);
  const job = await json(`/api/projects/${song.id}/bounces/host`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ doc, from: 0, to: 7680, tail: 1 }),
  });
  const bounce = await until(async () => {
    const b = await json(`/api/bounce-jobs/${job.id}`);
    return b.state === 'done' || b.state === 'error' ? b : null;
  }, 120_000);
  check(
    bounce?.state === 'done',
    `a host bounce finishes (a fork and its Workers): ${bounce?.state ?? 'no answer'} ${bounce?.error ?? ''}`.trim(),
  );

  // the MCP server, started as a harness starts it (the arguments from the bundle's own mcpServer())
  const argsOf = start(
    [
      '--input-type=module',
      '-e',
      `const { mcpServer } = await import(${JSON.stringify(pathToFileURL(join(dir, 'packages', 'agent', 'src', 'harness', 'workspace.ts')).href)});
console.log(JSON.stringify(mcpServer({ node: process.execPath, repo: ${JSON.stringify(dir)}, base: ${JSON.stringify(base)}, job: 'job_check', workspace: ${JSON.stringify(data)}, middleC: 'C4', nodeFlags: ['--require', ${JSON.stringify(loader)}] })));`,
    ],
    env,
  );
  await new Promise((r) => argsOf.once('exit', r));
  const target = JSON.parse(argsOf.out.trim().split('\n').pop());
  // the job's token, where the runner leaves it for a job's tools (a made-up one: listing tools needs no job)
  writeFileSync(target.env.HOLO_JOB_TOKEN_FILE, 'bundle-check');
  const mcp = spawn(target.command, target.args, {
    cwd: tmpdir(),
    env: { ...process.env, ...target.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(mcp);
  let mcpOut = '';
  let mcpErr = '';
  mcp.stdout.on('data', (d) => (mcpOut += d));
  mcp.stderr.on('data', (d) => (mcpErr += d));
  const send = (m) => mcp.stdin.write(`${JSON.stringify(m)}\n`);
  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bundle-check', version: '0' } },
  });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools = await until(() => {
    const lines = mcpOut
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    return lines.find((l) => l.id === 2)?.result?.tools;
  }, 30_000);
  if (
    !check(
      Array.isArray(tools) && tools.length > 0,
      `HO[LO]'s MCP server answers, as a harness starts it (${tools?.length ?? 0} tools)`,
    )
  ) {
    console.log((mcpErr || mcpOut).slice(-1500));
  }

  // the runner, with the server's key from the data folder
  start([join(dir, 'packages', 'cli', 'src', 'main.ts'), 'runner'], { ...env, HOLO_URL: base });
  const runner = await until(async () => {
    const r = (await json('/api/agent')).runner;
    return r?.keyed ? r : null;
  }, 30_000);
  check(runner?.keyed === true, `the runner connects with its key (${runner?.state ?? 'not connected'})`);
} catch (err) {
  check(false, `stopped: ${err instanceof Error ? err.message : err}`);
} finally {
  for (const c of children) if (c.exitCode === null) c.kill();
  await sleep(1500);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
