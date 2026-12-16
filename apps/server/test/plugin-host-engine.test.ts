/**
 * A plugin host for real: HO[LO] Engine's --serve (apps/companion/src/plugins/serve.ts), with its
 * plugin helper and HO[LO]'s test synth, against this server listening on a port: it asks to be
 * linked, is approved, says what's installed, answers what its plugin is asked, and renders a track's
 * freeze through it, the track frozen to the render. Skipped where the native pieces aren't built.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { decodeWav } from '@holo/engine';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nativeName } from '../../companion/src/native.ts';
import { PluginCatalog } from '../../companion/src/plugins/catalog.ts';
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

const work = mkdtempSync(join(tmpdir(), 'holo-plugin-host-'));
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
  const address = app.app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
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

async function until<T>(get: () => T | undefined | Promise<T | undefined>, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await get();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 50));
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

describe.skipIf(!built)('HO[LO] Engine as a plugin host (--serve)', () => {
  it('pairs, says what it has, answers its plugin, and freezes a track through it', async () => {
    const catalog = new PluginCatalog({
      exe: helper,
      file: null,
      formats: () => [{ format: 'clap', ext: '.clap', dirs: [plugins] }],
    });
    await catalog.scan();
    const host = { id: 'hst_0123456789abcdef', name: 'Plugin PC', platform: process.platform };
    const lines: string[] = [];
    const served = serve({
      base,
      host,
      catalog,
      exe: helper,
      addon,
      thread: (workerData) =>
        new Worker(new URL('../../companion/src/plugins/render-job-thread.ts', import.meta.url), { workerData }),
      settingsDir: join(work, 'engine'),
      windows: false,
      log: (l) => lines.push(l),
    });
    try {
      // it asks, a device approves, and it connects
      const asked = await until(async () => {
        const r = await json<{ requests: { id: string; code: string }[] }>('GET', '/api/links', undefined, {
          authorization: `Bearer ${device}`,
        });
        return r.body.requests?.[0];
      }, 'its request');
      expect(lines.join('\n')).toContain(asked.code);
      expect(
        (await json('POST', `/api/links/requests/${asked.id}/approve`, {}, { authorization: `Bearer ${device}` }))
          .status,
      ).toBe(200);
      const installed = await until(async () => {
        const r = await json<{ hosts: { host: { id: string }; plugins: { name: string }[] }[] }>(
          'GET',
          '/api/plugins/installed',
        );
        return r.body.hosts.find((h) => h.host.id === host.id);
      }, 'its plugins');
      expect(installed.plugins.map((p) => p.name)).toContain('HO[LO] Test Synth');
      // its token is kept, for its owner only
      expect(JSON.parse(readFileSync(join(work, 'engine', 'plugin-hosts.json'), 'utf8'))[base].token).toMatch(
        /^\S{43}$/,
      );

      // a song with a track playing its synth
      const p = newProject('Served');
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
      t.regions = [{ ...newRegion(0, PPQ * 4), notes: [{ t: 0, d: PPQ, p: 69, v: 100 }] }];
      p.tracks = [t];
      const made = await json<{ id: string }>('POST', '/api/projects', { doc: p });
      const song = (await json<Project>('GET', `/api/projects/${made.body.id}`)).body;

      // a studio has it load the song's plugin there, and its parameters are asked for
      const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/live`);
      await new Promise((r) => ws.addEventListener('open', r, { once: true }));
      ws.send(JSON.stringify({ type: 'hello', role: 'editor', name: 'Laptop' }));
      ws.send(
        JSON.stringify({
          type: 'plugin-sync',
          host: host.id,
          project: song.id,
          instances: [
            {
              key: 't:trk_lead',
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
      const params = await until(async () => {
        const r = await json<{ result?: { params?: { name: string }[] } }>('POST', '/api/plugins/command', {
          host: host.id,
          key: 't:trk_lead',
          op: 'params',
        });
        return r.status === 200 && r.body.result?.params?.length ? r.body.result.params : undefined;
      }, 'its parameters');
      expect(params.map((x) => x.name)).toContain('Preset');
      ws.close();

      // frozen there: the render is its sine
      const started = await json<{ jobs: { id: string }[] }>('POST', `/api/projects/${song.id}/freeze`, {
        doc: song,
        tracks: ['trk_lead'],
      });
      expect(started.status).toBe(202);
      const job = started.body.jobs[0]?.id as string;
      const done = await until(
        async () => {
          const r = await json<{ state: string; error?: string }>('GET', `/api/bounce-jobs/${job}`);
          return r.body.state === 'done' || r.body.state === 'failed' ? r.body : undefined;
        },
        'the freeze',
        60_000,
      );
      expect(done.error ?? null).toBeNull();
      const frozen = await until(async () => {
        const r = await json<Project>('GET', `/api/projects/${song.id}`);
        return r.body.tracks[0]?.frozen ? r.body : undefined;
      }, 'the frozen track');
      const file = frozen.tracks[0]?.frozen?.file as string;
      const wav = decodeWav(readFileSync(join(work, 'data', 'audio', song.id, `${file}.wav`)) as unknown as Uint8Array);
      // the note held half a second, then let go: its render ends there
      expect(wav.channels[0]?.length).toBeGreaterThan(24000 - 256);
      expect(wav.channels[0]?.length).toBeLessThan(24000 + 4800);
      expect(Math.max(...(wav.channels[0] as Float32Array).subarray(0, 4800).map(Math.abs))).toBeGreaterThan(0.2);
    } finally {
      await served.close();
    }
  }, 120_000);
});
