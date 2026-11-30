/**
 * The control channel on its own: one request per connection (whatever else is sent with it), a
 * connection that sends nothing is closed, the token is checked, and a socket file a dead supervisor
 * left is taken over by one supervisor only, even when two start at once.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ask, type Command, controlPath, listen } from '../src/control.ts';
import { removeTemp } from './made-up.ts';

const win = process.platform === 'win32';
const dir = mkdtempSync(join(tmpdir(), 'holo-control-test-'));
const servers: Server[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  removeTemp(dir);
});

let n = 0;
/** A fresh channel address (a pipe on Windows, a socket file elsewhere). */
const address = () => {
  const home = join(dir, `home-${n++}`);
  mkdirSync(home);
  return controlPath(home);
};

/** Write raw text to a channel; everything it sends back, once it closes. */
function raw(path: string, text: string[], gap = 20): Promise<string> {
  return new Promise((resolve) => {
    let got = '';
    const s = connect(path);
    s.setEncoding('utf8');
    s.on('connect', async () => {
      for (const t of text) {
        s.write(t);
        await new Promise((r) => setTimeout(r, gap));
      }
    });
    s.on('data', (d: string) => {
      got += d;
    });
    s.on('close', () => resolve(got));
    s.on('error', () => undefined);
  });
}

describe('the control channel', () => {
  it('answers one request per connection, whatever else comes with it', async () => {
    const path = address();
    const asked: Command[] = [];
    const server = await listen(path, 'tok', (cmd) => {
      asked.push(cmd);
      return { cmd };
    });
    servers.push(server as Server);
    const got = await raw(path, [
      `${JSON.stringify({ token: 'tok', cmd: 'status' })}\n${JSON.stringify({ token: 'tok', cmd: 'stop' })}\n`,
      'more\n',
      `${JSON.stringify({ token: 'tok', cmd: 'restart' })}\n`,
    ]);
    expect(got).toBe(`${JSON.stringify({ cmd: 'status' })}\n`);
    expect(asked).toEqual(['status']);
  });

  it('takes a request in pieces', async () => {
    const path = address();
    const server = await listen(path, 'tok', (cmd) => ({ cmd }));
    servers.push(server as Server);
    const line = JSON.stringify({ token: 'tok', cmd: 'status' });
    expect(await raw(path, [line.slice(0, 5), line.slice(5), '\n'])).toBe(`${JSON.stringify({ cmd: 'status' })}\n`);
  });

  it('closes a connection that sends nothing', async () => {
    const path = address();
    const server = await listen(path, 'tok', () => ({ ok: true }), 200);
    servers.push(server as Server);
    const start = Date.now();
    expect(await raw(path, [])).toBe('');
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('refuses a wrong token, of any length, and an unknown command', async () => {
    const path = address();
    const asked: Command[] = [];
    const server = await listen(path, 'the-token', (cmd) => {
      asked.push(cmd);
      return { ok: true };
    });
    servers.push(server as Server);
    expect(await ask(path, 'the-tokem', 'stop')).toEqual({ error: 'not allowed' });
    expect(await ask(path, 'short', 'stop')).toEqual({ error: 'not allowed' });
    expect(await ask(path, 'thé-token', 'stop')).toEqual({ error: 'not allowed' });
    expect(await ask(path, 'the-token', 'reboot' as Command)).toEqual({ error: 'no such command: reboot' });
    expect(asked).toEqual([]);
    expect(await ask(path, 'the-token', 'status')).toEqual({ ok: true });
  });

  it('leaves a channel another supervisor answers on', async () => {
    const path = address();
    const first = await listen(path, 'a', () => ({ who: 'first' }));
    servers.push(first as Server);
    expect(await listen(path, 'b', () => ({ who: 'second' }))).toBeNull();
    expect(await ask(path, 'a', 'status')).toEqual({ who: 'first' });
  });

  it.skipIf(win)('takes over a socket file a dead supervisor left, one supervisor only', async () => {
    const path = address();
    writeFileSync(path, ''); // what's left where nothing listens any more
    const both = await Promise.all([
      listen(path, 'a', () => ({ who: 'a' })),
      listen(path, 'b', () => ({ who: 'b' })),
      listen(path, 'c', () => ({ who: 'c' })),
    ]);
    const won = both.filter((s): s is Server => s !== null);
    servers.push(...won);
    expect(won.length).toBe(1);
    const answers = await Promise.all(['a', 'b', 'c'].map((t) => ask(path, t, 'status')));
    expect(answers.filter((a) => a && !(a as { error?: string }).error).length).toBe(1);
  });
});
