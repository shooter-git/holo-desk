/**
 * A plugin host asking to be linked (serve.ts) keeps asking until it's answered: one started at sign-in
 * may ask before anyone's there to approve it, or before the network's up. Against a stand-in HO[LO]
 * that can't take the first request, lets the next lapse unapproved and denies the one after.
 * Skipped where the native pieces aren't built.
 */
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, describe, expect, it } from 'vitest';
import { nativeName } from '../src/native.ts';
import { PluginCatalog } from '../src/plugins/catalog.ts';
import { serve } from '../src/plugins/serve.ts';

const here = fileURLToPath(new URL('..', import.meta.url));
const target = `${process.platform}-${process.arch}`;
const addon = join(here, 'native', 'build', nativeName());
const helperExe = join(here, 'native', 'build', `holo-plugins-${target}${process.platform === 'win32' ? '.exe' : ''}`);
const built = existsSync(addon) && existsSync(helperExe);

let server: Server | null = null;
afterAll(() => {
  server?.close();
});

describe.skipIf(!built)('a plugin host asking to be linked', () => {
  it('asks again when it can’t be taken and when a request lapses, and stops only when denied', async () => {
    // the stand-in: busy, then a request that lapses (its poll answers 404), then one denied
    let asked = 0;
    server = createServer((req, res) => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && req.url === '/api/links/requests') {
        asked++;
        if (asked === 1) return reply(503, { error: 'Not now' });
        return reply(200, { id: `lkr_${asked}`, secret: `s${asked}`, code: asked === 2 ? 'AAAA' : 'BBBB' });
      }
      if (req.method === 'GET' && req.url?.startsWith('/api/links/requests/lkr_2')) return reply(404, {});
      if (req.method === 'GET' && req.url?.startsWith('/api/links/requests/lkr_3'))
        return reply(200, { state: 'denied' });
      reply(404, {});
    });
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    const a = server.address();
    const base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;

    const said: string[] = [];
    const served = serve({
      base,
      host: { id: 'hst_00112233445566bb', name: 'Plugin PC', platform: process.platform },
      catalog: new PluginCatalog({ exe: helperExe, file: null, formats: () => [] }),
      exe: helperExe,
      addon,
      thread: (workerData) =>
        new Worker(new URL('../src/plugins/render-job-thread.ts', import.meta.url), { workerData }),
      settingsDir: null,
      windows: false,
      log: (l) => said.push(l),
      netPort: 0,
      askAgainMs: 50,
    });
    try {
      const end = Date.now() + 20_000;
      while (!said.some((l) => /denied/.test(l)) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      const text = said.join('\n');
      expect(text).toMatch(/didn't take the request to serve its plugins \(Not now\): asking again/);
      expect(text).toMatch(/where it shows AAAA/);
      expect(text).toMatch(/lapsed before it was approved: asking again/);
      expect(text).toMatch(/where it shows BBBB/);
      expect(text).toMatch(/denied this plugin host/);
      // (denied: it asks no more)
      const after = asked;
      await new Promise((r) => setTimeout(r, 300));
      expect(asked).toBe(after);
      expect(asked).toBe(3);
    } finally {
      await served.close();
    }
  }, 30_000);
});
