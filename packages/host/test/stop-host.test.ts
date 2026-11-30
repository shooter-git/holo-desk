/**
 * `holo host stop` with real processes: it finds what runs from an installed copy's Node, it never
 * ends a process host.json names unless that's the supervisor (a supervisor that died leaves a pid
 * that may be anyone's by now), and a supervisor that won't stop is ended, with the marker that tells
 * bin/holo-host not to start it again.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stopHost } from '../src/cli.ts';
import { newToken } from '../src/control.ts';
import { layout } from '../src/layout.ts';
import { hostProcesses } from '../src/os.ts';

const win = process.platform === 'win32';
const dirs: string[] = [];
const started: ChildProcess[] = [];
afterAll(() => {
  for (const c of started) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A made-up installed copy with this Node in it, as node/<version>/. */
function home(): string {
  const h = realpathSync.native(mkdtempSync(join(tmpdir(), 'holo stop ')));
  dirs.push(h);
  const node = win ? join(h, 'node', '24', 'node.exe') : join(h, 'node', '24', 'bin', 'node');
  mkdirSync(join(node, '..'), { recursive: true });
  if (win) {
    try {
      linkSync(process.execPath, node);
    } catch {
      copyFileSync(process.execPath, node);
    }
  } else symlinkSync(process.execPath, node);
  return h;
}
const nodeOf = (h: string) => (win ? join(h, 'node', '24', 'node.exe') : join(h, 'node', '24', 'bin', 'node'));

/** A process that runs until ended (it ignores what a polite stop would send). */
function sleeper(node: string): ChildProcess {
  const c = spawn(node, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {
    stdio: 'ignore',
    windowsHide: true,
  });
  started.push(c);
  return c;
}
const alive = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;
async function until(f: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await sleep(100);
}

describe('stopping an installed copy', () => {
  it('finds the processes that run from its Node, and only those', async () => {
    const h = home();
    const ours = sleeper(nodeOf(h));
    const other = sleeper(process.execPath);
    await sleep(500);
    const found = hostProcesses(h);
    expect(found).toContain(ours.pid);
    expect(found).not.toContain(other.pid);
    expect(found).not.toContain(process.pid);
  }, 30_000);

  it('leaves alone a process a stale host.json names, and removes that host.json', async () => {
    const h = home();
    const L = layout(h);
    const unrelated = sleeper(process.execPath);
    await sleep(300);
    writeFileSync(
      L.host,
      JSON.stringify({
        pid: unrelated.pid,
        started: 0,
        control: join(h, 'nothing-listens-here'),
        token: newToken(),
        version: '1.0.0',
        node: '24',
      }),
    );
    expect(await stopHost(h, { grace: 500 })).toEqual({ result: 'not running', pid: null });
    await sleep(300);
    expect(alive(unrelated)).toBe(true);
    expect(existsSync(L.host)).toBe(false);
    // its supervisor died: bin/holo-host, if it waits to start it again, ends instead
    expect(existsSync(L.stopping)).toBe(true);
  }, 30_000);

  it('ends a supervisor that doesn’t answer or stop, and marks the stop for bin/holo-host', async () => {
    const h = home();
    const L = layout(h);
    const stuck = sleeper(nodeOf(h));
    await sleep(500);
    writeFileSync(
      L.host,
      JSON.stringify({
        pid: stuck.pid,
        started: 0,
        control: join(h, 'nothing-listens-here'),
        token: newToken(),
        version: '1.0.0',
        node: '24',
      }),
    );
    expect(await stopHost(h, { grace: 500 })).toEqual({ result: 'stopped', pid: null });
    await until(() => !alive(stuck));
    expect(alive(stuck)).toBe(false);
    expect(existsSync(L.host)).toBe(false);
    // bin/holo-host reads it and ends; here no wrapper did, so it's still there
    expect(existsSync(L.stopping)).toBe(true);
  }, 30_000);

  it('ends everything else run from its Node only when asked to sweep', async () => {
    const h = home();
    const terminal = sleeper(nodeOf(h));
    await sleep(500);
    await stopHost(h, { grace: 500 });
    await sleep(300);
    expect(alive(terminal)).toBe(true);
    await stopHost(h, { grace: 500, sweep: true });
    await until(() => !alive(terminal));
    expect(alive(terminal)).toBe(false);
  }, 30_000);
});
