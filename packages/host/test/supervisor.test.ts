/**
 * The supervisor end to end, in a made-up installed copy: it forks the version's server and runner
 * (stand-ins that behave as the real ones do: they print, and stop on 'stop' or a closed channel),
 * answers on its control channel, starts a child again when it ends, restarts both when asked, leaves a
 * second supervisor nothing to do, and stops everything on `stop`.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { askHost } from '../src/control.ts';
import type { Delays } from '../src/keeper.ts';
import { type HostStatus, runSupervisor } from '../src/supervisor.ts';
import { addNode } from './made-up.ts';

const home = mkdtempSync(join(tmpdir(), 'holo-host-test-'));
afterAll(async () => {
  // a test that failed part way leaves nothing running
  await askHost(home, 'stop');
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const fast: Delays = { backoff: [100], storm: 1000, portBusy: 1000, settled: 60_000, stopGrace: 3000, abandon: 3000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const standIn = (
  name: string,
) => `console.log('${name} up', process.env.HOLO_INSTALL, process.env.HOLO_WINS, process.argv.slice(2).join(' '));
setInterval(() => {}, 1000);
process.on('message', (m) => m === 'stop' && process.exit(0));
process.once('disconnect', () => process.exit(0));
`;
const v = join(home, 'versions', '1.0.0');
mkdirSync(join(v, 'apps', 'server', 'src'), { recursive: true });
mkdirSync(join(v, 'packages', 'cli', 'src'), { recursive: true });
writeFileSync(join(v, 'apps', 'server', 'src', 'main.ts'), standIn('server'));
writeFileSync(join(v, 'packages', 'cli', 'src', 'main.ts'), standIn('runner'));
// its Node, and its loader (the children are forked with both)
mkdirSync(join(v, 'packages', 'host', 'src'), { recursive: true });
writeFileSync(join(v, 'packages', 'host', 'src', 'loader.cjs'), '');
addNode(home, '24.0.0');
writeFileSync(join(home, 'current'), '1.0.0 24.0.0\n');
writeFileSync(join(home, 'holo.env'), 'HOLO_INSTALL=installer\nHOLO_WINS=holo.env\n');
// as with node --env-file: what the environment already has wins over holo.env
process.env.HOLO_WINS = 'environment';

async function until<T>(f: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await f();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('timed out');
}
const status = () => askHost(home, 'status') as Promise<HostStatus | null>;
const both = async () => {
  const s = await status();
  return s?.children.every((c) => c.running) ? s : null;
};

describe('the supervisor of an installed copy', () => {
  it('runs the server and the runner, keeps them running, and stops them', async () => {
    // a stop marker a forced stop left (no bin/holo-host read it) is cleared by a supervisor that starts
    writeFileSync(join(home, 'stopping'), '1\n');
    const running = runSupervisor({ home, delays: fast, updates: false });
    const first = await until(both);
    expect(first).toMatchObject({ version: '1.0.0', node: '24.0.0', pid: process.pid });
    expect(existsSync(join(home, 'stopping'))).toBe(false);
    expect(first.children.map((c) => c.name)).toEqual(['server', 'runner']);
    expect(JSON.parse(readFileSync(join(home, 'host.json'), 'utf8'))).toMatchObject({ version: '1.0.0' });

    // their output in their logs, with holo.env's settings and the runner's argument (each written once
    // its process says it: waited for, both)
    const logged = (name: string, text: string) =>
      until(async () => readFileSync(join(home, 'logs', `${name}.log`), 'utf8').includes(text));
    await logged('runner', 'runner up installer environment runner');
    await logged('server', 'server up installer environment');

    // a child that ends is started again
    const server = first.children[0]?.pid as number;
    process.kill(server, 'SIGKILL');
    const again = await until(async () => {
      const s = await both();
      return s && s.children[0]?.pid !== server ? s : null;
    });
    expect(again.children[0]?.restarts).toBe(1);

    // restart: both, new processes
    const restarted = (await askHost(home, 'restart', 30_000)) as HostStatus;
    expect(restarted.children[1]?.pid).not.toBe(again.children[1]?.pid);

    // a second supervisor finds the first and leaves it be
    expect(await runSupervisor({ home, delays: fast, updates: false })).toBe(0);

    // stop: everything, and host.json goes
    const pids = restarted.children.map((c) => c.pid as number);
    expect(await askHost(home, 'stop')).toMatchObject({ ok: true });
    expect(await running).toBe(0);
    expect(existsSync(join(home, 'host.json'))).toBe(false);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
    expect(await status()).toBeNull();
    expect(readFileSync(join(home, 'logs', 'host.log'), 'utf8')).toMatch(/server ended .*starting it again/);
  }, 60_000);

  it('refuses a token it didn’t give out', async () => {
    const running = runSupervisor({ home, delays: fast, updates: false });
    await until(both);
    const host = JSON.parse(readFileSync(join(home, 'host.json'), 'utf8'));
    const { ask } = await import('../src/control.ts');
    expect(await ask(host.control, 'not the token', 'stop')).toEqual({ error: 'not allowed' });
    expect(await status()).not.toBeNull();
    await askHost(home, 'stop');
    expect(await running).toBe(0);
  }, 60_000);
});
