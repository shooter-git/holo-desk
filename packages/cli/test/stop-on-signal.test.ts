import { fork, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const helper = pathToFileURL(join(import.meta.dirname, '../src/stop-on-signal.ts')).href;

/** A process using stopOnSignal, sent `signal` once it's ready: how it ended, and what it printed. */
function endWith(signal: NodeJS.Signals, extra = '') {
  const code = `
    import { stopOnSignal } from ${JSON.stringify(helper)};
    stopOnSignal(() => console.log('stopped'));
    ${extra}
    setInterval(() => {}, 1000);
    console.log('ready');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d: Buffer) => {
    out += d;
    if (out.includes('ready') && !child.killed) child.kill(signal);
  });
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string }>((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal, out })),
  );
}

describe.skipIf(process.platform === 'win32')('stopping on a signal', () => {
  it('stops, then ends by SIGTERM itself, which systemd counts as a clean stop (not exit 143)', async () => {
    const ended = await endWith('SIGTERM');
    expect(ended.out).toContain('stopped');
    expect(ended).toMatchObject({ code: null, signal: 'SIGTERM' });
  });

  it('ends by SIGINT on Ctrl C', async () => {
    const ended = await endWith('SIGINT');
    expect(ended.out).toContain('stopped');
    expect(ended).toMatchObject({ code: null, signal: 'SIGINT' });
  });

  it('still exits, with 143, when something else keeps listening for the signal', async () => {
    const ended = await endWith('SIGTERM', "process.on('SIGTERM', () => {});");
    expect(ended.out).toContain('stopped');
    expect(ended).toMatchObject({ code: 143, signal: null });
  });
});

/** A process using stopOnSignal, forked with a channel (as a supervisor starts it); then `end` it. */
function forked(end: 'message' | 'disconnect') {
  const dir = mkdtempSync(join(tmpdir(), 'holo-stop-test-'));
  const file = join(dir, 'child.mjs');
  writeFileSync(
    file,
    `import { stopOnSignal } from ${JSON.stringify(helper)};
stopOnSignal(() => console.log('stopped'));
setInterval(() => {}, 1000);
process.send('ready');
`,
  );
  const child = fork(file, [], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  let out = '';
  child.stdout?.on('data', (d: Buffer) => {
    out += d;
  });
  child.once('message', () => (end === 'message' ? child.send('stop') : child.disconnect()));
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string }>((resolve) =>
    child.on('exit', (code, signal) => {
      rmSync(dir, { recursive: true, force: true });
      resolve({ code, signal, out });
    }),
  );
}

// a channel, not signals: this is how a supervisor stops it on Windows too
describe('stopping when a supervisor asks, or is gone', () => {
  it('stops and exits 0 when asked with stop', async () => {
    const ended = await forked('message');
    expect(ended.out).toContain('stopped');
    expect(ended).toMatchObject({ code: 0, signal: null });
  });

  it('stops and exits 0 when the channel closes (the supervisor is gone)', async () => {
    const ended = await forked('disconnect');
    expect(ended.out).toContain('stopped');
    expect(ended).toMatchObject({ code: 0, signal: null });
  });
});
