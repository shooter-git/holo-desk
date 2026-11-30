/**
 * The address `holo host open` opens the studio at: with a ticket asked for with the runner key (from the
 * data folder holo.env names), so that window's browser may use the agent with no code; the plain address
 * whenever there's none.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { windowUrl } from '../src/install/host.ts';
import { cleanUp, tempDir } from './made-up.ts';

const KEY = 'a'.repeat(64);
const TICKET = 'Ab_-0123456789abcdefghijklmnopqrstuvwxyzABC';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});
afterAll(cleanUp);

/** A HO[LO] answering `here-ticket` as `answer` says: its address, and the keys it was asked with. */
async function holo(answer: (key: string | undefined) => [number, unknown]): Promise<{ url: string; keys: unknown[] }> {
  const keys: unknown[] = [];
  server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/agent/here-ticket') {
      res.writeHead(404).end();
      return;
    }
    const key = req.headers['x-holo-runner-key'] as string | undefined;
    keys.push(key);
    const [status, body] = answer(key);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((ok) => server?.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, keys };
}

/** An installed copy's folder, its data folder elsewhere (as holo.env may say), with a runner key or not. */
function home(key: string | null): string {
  const h = tempDir('holo-window-url-');
  const data = join(h, 'songs here');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(h, 'holo.env'), `HOLO_INSTALL=installer\nHOLO_DATA_DIR=${data}\n`);
  if (key) writeFileSync(join(data, 'runner.key'), `${key}\n`);
  return h;
}

describe('the address holo host open opens', () => {
  it('carries a ticket, asked for with the runner key in the data folder holo.env names', async () => {
    const h = await holo((key) => (key === KEY ? [200, { ticket: TICKET, expires: 1 }] : [403, { error: 'no' }]));
    expect(await windowUrl(home(KEY), h.url)).toBe(`${h.url}#agent-here=${TICKET}`);
    expect(h.keys).toEqual([KEY]);
  });

  it('is the plain address without a key, with a key refused, from a HO[LO] without tickets, or one not answering', async () => {
    const refused = await holo(() => [403, { error: 'That isn’t this HO[LO]’s runner key' }]);
    expect(await windowUrl(home(KEY), refused.url)).toBe(refused.url);
    // no key: nothing is asked
    expect(await windowUrl(home(null), refused.url)).toBe(refused.url);
    expect(refused.keys).toHaveLength(1);
    server?.close();

    const older = await holo(() => [404, { error: 'Not Found' }]);
    expect(await windowUrl(home(KEY), older.url)).toBe(older.url);
    server?.close();

    const odd = await holo(() => [200, { ticket: 'not one of ours' }]);
    expect(await windowUrl(home(KEY), odd.url)).toBe(odd.url);
    server?.close();
    server = null;

    expect(await windowUrl(home(KEY), odd.url)).toBe(odd.url);
  });
});
