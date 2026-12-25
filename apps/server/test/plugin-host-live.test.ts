/**
 * Playing a plugin on a networked plugin host live (net.ts): this server, a plugin host (HO[LO] Engine's
 * --serve, with its helper and HO[LO]'s test synth) and, in this process, what a studio's Engine does: a
 * ticket asked of the server, a connection to the host, the plugin's channel, and an engine playing a
 * song in real time through it. The song's note comes back on its frame (its events went a lead
 * ahead); a note played live comes back a lead late. A block that isn't back in time is silence, and the
 * lead deepens (net.ts), so where the computer was too busy just as the note was due, it's played again.
 * Skipped where the native pieces aren't built.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { compileGraph, compileTempo, compileTrack, EngineCore, type HostedBridge, meterTicks } from '@holo/engine';
import { newProject, newRegion, newTrack, PPQ } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nativeName } from '../../companion/src/native.ts';
import { PluginCatalog } from '../../companion/src/plugins/catalog.ts';
import { NET_SLOTS, NetBridge, NetChannel, NetClient, SplitBridge } from '../../companion/src/plugins/net.ts';
import { serve } from '../../companion/src/plugins/serve.ts';
import { runnerKey } from '../src/agent/keys.ts';
import { buildApp } from '../src/app.ts';

const companion = resolve(import.meta.dirname, '../../companion');
const target = `${process.platform}-${process.arch}`;
const addon = join(companion, 'native', 'build', nativeName());
const helper = join(
  companion,
  'native',
  'build',
  `holo-plugins-${target}${process.platform === 'win32' ? '.exe' : ''}`,
);
const plugins = join(companion, 'native', 'build', 'test-plugins', target);
const built = existsSync(addon) && existsSync(helper) && existsSync(join(plugins, 'holo-test.clap'));

const SR = 48000;
const BLOCK = 128;
const work = mkdtempSync(join(tmpdir(), 'holo-plugin-live-'));
let app: Awaited<ReturnType<typeof buildApp>>;
let base = '';
let device = '';

beforeAll(async () => {
  if (!built) return;
  app = await buildApp(
    {
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: join(work, 'creations'),
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    },
    { computerName: '0f1e2d3c4b5a' },
  );
  await app.app.listen({ port: 0, host: '127.0.0.1' });
  const a = app.app.server.address();
  base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  const started = await app.app.inject({
    method: 'POST',
    url: '/api/agent/pairing',
    headers: { 'x-holo-runner-key': runnerKey(join(work, 'data')) },
  });
  const { code } = started.json() as { code: string };
  const paired = await app.app.inject({ method: 'POST', url: '/api/agent/pair', payload: { code, name: 'Desk' } });
  device = (paired.json() as { token: string }).token;
}, 30_000);
afterAll(async () => {
  await app?.app.close();
  rmSync(work, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Waits for a time to the millisecond, the connection's messages heard meanwhile: a timer can be late
 * by a whole tick of the system's clock (about 15 ms on Windows), longer than a lead of a few blocks.
 */
async function until_(due: number): Promise<void> {
  while (performance.now() < due) await new Promise((r) => setImmediate(r));
}
async function until<T>(get: () => T | undefined | Promise<T | undefined>, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await get();
    if (v !== undefined) return v;
    await sleep(50);
  }
  throw new Error(`no ${what} came`);
}
const json = async <T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as T };
};

/** Nothing plays here (every plugin of the song is on the host). */
const none: HostedBridge = {
  ready: () => false,
  latency: () => 0,
  setTransport: () => {},
  start: () => false,
  finish: () => false,
  sleeping: () => true,
};

describe.skipIf(!built)('a plugin on a networked host, played live', () => {
  it('plays the song in time through it, and what is played live a lead late', async () => {
    const catalog = new PluginCatalog({
      exe: helper,
      file: null,
      formats: () => [{ format: 'clap', ext: '.clap', dirs: [plugins] }],
    });
    await catalog.scan();
    const host = { id: 'hst_00112233445566aa', name: 'Plugin PC', platform: process.platform };
    const served = serve({
      base,
      host,
      catalog,
      exe: helper,
      addon,
      thread: (workerData) =>
        new Worker(new URL('../../companion/src/plugins/render-job-thread.ts', import.meta.url), { workerData }),
      settingsDir: null,
      windows: false,
      log: () => {},
      netPort: 0,
    });
    const said: { connected: boolean; leadMs: number }[] = [];
    const bridge = new NetBridge();
    let channel: NetChannel | null = null;
    const client = new NetClient({
      rate: () => SR,
      toRender: (m) => {
        if (m.type !== 'netAttach') return bridge.detach(m.key);
        channel = new NetChannel(m.sab);
        bridge.attach(m.key, m.sab);
      },
      said: (_h, connected, leadMs) => said.push({ connected, leadMs }),
      log: () => {},
    });
    try {
      const asked = await until(async () => {
        const r = await json<{ requests: { id: string }[] }>('GET', '/api/links', undefined, {
          authorization: `Bearer ${device}`,
        });
        return r.body.requests?.[0];
      }, 'its request');
      await json('POST', `/api/links/requests/${asked.id}/approve`, {}, { authorization: `Bearer ${device}` });
      // it plays live: the studios hear so
      await until(async () => {
        const r = await json<{ hosts: { host: { id: string } }[] }>('GET', '/api/plugins/installed');
        return r.body.hosts.some((h) => h.host.id === host.id) ? true : undefined;
      }, 'its plugins');

      // the song: a track playing its synth, a note on beat 2 (half a second in)
      const p = newProject('Live');
      p.buses = [];
      p.master.inserts = [];
      const t = newTrack('Lead', {
        type: 'plugin',
        plugin: {
          format: 'clap',
          uid: 'org.holo-desk.test.synth',
          name: 'HO[LO] Test Synth',
          vendor: 'HO[LO] Desk',
          version: '1.0.0',
          kind: 'instrument',
        },
        host: host.id,
        hostName: host.name,
      });
      t.id = 'trk_lead';
      t.channel.sends = [];
      t.regions = [{ ...newRegion(0, PPQ * 8), notes: [{ t: PPQ, d: PPQ, p: 69, v: 100 }] }];
      p.tracks = [t];
      const key = `t:${t.id}`;
      // the studio has the host load it (as it does for the song's plugins there)
      const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/live`);
      await new Promise((r) => ws.addEventListener('open', r, { once: true }));
      ws.send(JSON.stringify({ type: 'hello', role: 'editor', name: 'Laptop' }));
      ws.send(
        JSON.stringify({
          type: 'plugin-sync',
          host: host.id,
          project: p.id,
          instances: [
            {
              key,
              format: 'clap',
              uid: 'org.holo-desk.test.synth',
              name: 'HO[LO] Test Synth',
              vendor: 'HO[LO] Desk',
              version: '1.0.0',
              kind: 'instrument',
            },
          ],
        }),
      );
      await until(async () => {
        const r = await json('POST', '/api/plugins/command', { host: host.id, key, op: 'params' });
        return r.status === 200 ? true : undefined;
      }, 'it loaded there');

      // a ticket, and the connection
      const ticket = await until(async () => {
        const r = await json<{ ticket: string; urls: string[] }>('POST', `/api/plugin-hosts/${host.id}/ticket`);
        return r.status === 200 ? r.body : undefined;
      }, 'a ticket');
      expect(ticket.urls.length).toBeGreaterThan(0);
      await client.connect({ host: host.id, urls: ticket.urls, ticket: ticket.ticket });
      expect(said.at(-1)?.connected).toBe(true);
      // (a ticket is good once)
      const again = new NetClient({
        rate: () => SR,
        toRender: () => {},
        said: (_h, c) => said.push({ connected: c, leadMs: 0 }),
        log: () => {},
      });
      await again.connect({ host: host.id, urls: ticket.urls, ticket: ticket.ticket });
      expect(said.at(-1)?.connected).toBe(false);
      client.sync([{ key, host: host.id }]);
      await sleep(50);
      expect(bridge.ready(key)).toBe(true);
      const lead = bridge.ahead(key);
      expect(lead).toBeGreaterThanOrEqual(2 * BLOCK);

      // the engine, playing it in real time
      const core = new EngineCore(SR, () => {});
      core.hosted = new SplitBridge(none, bridge);
      core.receive({ type: 'init', ring: null, meters: null, transport: null });
      const segments = compileTempo(p, SR);
      core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
      core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
      core.receive({ type: 'sequence', num: 1, events: compileTrack(t, segments) });
      const l = new Float32Array(BLOCK);
      const r = new Float32Array(BLOCK);
      /** Blocks that weren't back in time so far (the channel's header, net.ts). */
      const lates = () => Atomics.load((channel as unknown as NetChannel).h, 3);
      /** `n` blocks in real time (each when the device would want it): the sound, which were late, and the lead of each. */
      const run = async (n: number, frame: (b: number) => number) => {
        const sound = new Float32Array(n * BLOCK);
        const late: boolean[] = [];
        const leads: number[] = [];
        const t0 = performance.now();
        for (let b = 0; b < n; b++) {
          await until_(t0 + ((b * BLOCK) / SR) * 1000);
          const before = lates();
          leads.push(bridge.ahead(key));
          core.process(l, r, undefined, frame(b));
          late.push(lates() !== before);
          sound.set(l, b * BLOCK);
        }
        /** Whether what's heard a block either side of a frame was back in time, at the lead it was asked for with. */
        const kept = (at: number) => {
          const b = Math.floor(at / BLOCK);
          const lead = leads[b] ?? 0;
          const asked = Math.max(0, b - 1 - lead / BLOCK);
          return !late.slice(b - 1, b + 2).includes(true) && leads.slice(asked, b + 2).every((x) => x === lead);
        };
        return { onset: sound.findIndex((x) => Math.abs(x) > 0.01), kept };
      };
      /** Plays it until this computer kept time where it's measured. The lead deepens meanwhile, as it does in a song. */
      const inTime = async (go: () => Promise<number | null>, what: string): Promise<number> => {
        for (let i = 0; i < 10; i++) {
          const onset = await go();
          if (onset !== null) return onset;
        }
        throw new Error(`this computer never kept time while it played ${what}`);
      };

      /** Every block the channel still keeps was answered, however late: only a computer that's behind is played again for. */
      const answered = () =>
        until(
          async () => {
            const c = channel as unknown as NetChannel;
            const last = Atomics.load(c.h, 0);
            for (let k = Math.max(0, last - NET_SLOTS + 1); k <= last; k++)
              if (Atomics.load(c.respK, k % NET_SLOTS) !== k) return undefined;
            return true;
          },
          'answer to every block',
          5000,
        );

      // the song's note on its frame (half a second in), give or take a block
      const at = SR / 2;
      const onset = await inTime(async () => {
        core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
        const song = await run(Math.ceil((SR * 1.2) / BLOCK), (b) => b * BLOCK);
        core.receive({ type: 'stop' });
        await run(Math.ceil(SR / 4 / BLOCK), () => 0);
        await answered();
        return song.kept(at) ? song.onset : null;
      }, 'the song');
      expect(onset).toBeGreaterThanOrEqual(at - BLOCK);
      expect(onset).toBeLessThanOrEqual(at + BLOCK);
      // a note played live (stopped: nothing of the song) comes back a lead late
      let now = lead;
      const live = await inTime(async () => {
        now = bridge.ahead(key);
        core.receive({ type: 'live', events: [0x90, 72, 100, 1] });
        const heard = await run(now / BLOCK + 60, () => 0);
        core.receive({ type: 'live', events: [0x80, 72, 0, 1] });
        await run(Math.ceil(SR / 4 / BLOCK), () => 0);
        return heard.kept(now) ? heard.onset : null;
      }, 'the note played live');
      expect(live).toBeGreaterThanOrEqual(now - BLOCK);
      expect(live).toBeLessThanOrEqual(now + 4 * BLOCK);
      ws.close();
    } finally {
      client.close();
      await served.close();
    }
  }, 120_000);
});
