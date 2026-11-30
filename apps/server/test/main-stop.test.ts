/**
 * The server, forked with a channel as an installed copy's supervisor starts it: it stops (closing as
 * on a signal) and exits 0 when asked with 'stop', and when the channel closes because the supervisor
 * is gone, so no server is left running on its own. These use a channel, not signals, so they run on
 * Windows too.
 */
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const MAIN = join(import.meta.dirname, '..', 'src', 'main.ts');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function serve(end: 'message' | 'disconnect' | 'early') {
  const data = mkdtempSync(join(tmpdir(), 'holo-main-stop-'));
  dirs.push(data);
  const child = fork(MAIN, [], {
    execArgv: ['--disable-warning=ExperimentalWarning'],
    env: { ...process.env, HOLO_DATA_DIR: data, HOLO_PORT: '0', HOLO_HOST: '127.0.0.1', HOLO_OMR_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  // the supervisor gone at once, while the server is still loading
  if (end === 'early') child.disconnect();
  let out = '';
  const started = Date.now();
  child.stdout?.on('data', (d: Buffer) => {
    out += d;
    if (out.includes('HO[LO] Desk on') && child.connected) {
      if (end === 'message') child.send('stop');
      else child.disconnect();
    }
  });
  child.stderr?.on('data', (d: Buffer) => {
    out += d;
  });
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string; ms: number }>((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal, out, ms: Date.now() - started })),
  );
}

describe('the server under a supervisor', () => {
  it('stops and exits 0 when asked with stop', async () => {
    const ended = await serve('message');
    expect(ended.out).toContain('HO[LO] Desk on');
    expect(ended).toMatchObject({ code: 0, signal: null });
  }, 60_000);

  it('stops and exits 0 when its supervisor is gone while it starts', async () => {
    // (whether it got as far as listening depends on how fast this machine starts it: it ends either way,
    // where before, a supervisor gone before it listened left it running on its own)
    const ended = await serve('early');
    expect(ended).toMatchObject({ code: 0, signal: null });
  }, 60_000);

  it('stops and exits 0 when its supervisor is gone', async () => {
    const ended = await serve('disconnect');
    expect(ended.out).toContain('HO[LO] Desk on');
    expect(ended).toMatchObject({ code: 0, signal: null });
  }, 60_000);
});
