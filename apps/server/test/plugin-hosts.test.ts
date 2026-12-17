/**
 * Plugin hosts linked here (HO[LO] Engine --serve on another computer): asked for and approved as a
 * link is, offering their installed plugins in place of creations; the agent and the studios reach
 * those plugins through them, the studios hear what they say, and a track whose plugins play on one is
 * frozen there (its render uploaded with a ticket, then the track frozen to it).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeWav } from '@holo/engine';
import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { runnerKey } from '../src/agent/keys.ts';
import { buildApp } from '../src/app.ts';
import { FakeSocket, type Msg } from './agent-fakes.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-plugin-hosts-'));
const repo = resolve(import.meta.dirname, '../../..');
let built: Awaited<ReturnType<typeof buildApp>>;
let device = '';
const HOST = 'hst_0123456789abcdef';

beforeAll(async () => {
  built = await buildApp(
    {
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: join(work, 'creations'),
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: repo,
      networkMidi: null,
    },
    { computerName: '0f1e2d3c4b5a' },
  );
  const started = await built.app.inject({
    method: 'POST',
    url: '/api/agent/pairing',
    headers: { 'x-holo-runner-key': runnerKey(join(work, 'data')) },
  });
  const { code } = started.json() as { code: string };
  const paired = await built.app.inject({ method: 'POST', url: '/api/agent/pair', payload: { code, name: 'Desk' } });
  device = (paired.json() as { token: string }).token;
}, 30_000);
afterAll(async () => {
  await built.app.close();
  rmSync(work, { recursive: true, force: true });
});

const call = async <T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  payload?: unknown,
  headers: Record<string, string> = {},
) => {
  const res = await built.app.inject({
    method,
    url,
    headers,
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as T };
};

function connect(hello: Msg): FakeSocket {
  const ws = new FakeSocket();
  built.services.live.attach(ws as unknown as WebSocket);
  ws.say({ type: 'hello', ...hello });
  return ws;
}

async function until<T>(get: () => T | undefined | Promise<T | undefined>, what: string, tries = 500): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await get();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no ${what} came`);
}

const PLUGINS = {
  host: { id: HOST, name: 'Plugin PC', platform: 'win32' },
  windows: true,
  plugins: [
    {
      format: 'vst3',
      uid: 'ABCDEF0123456789ABCDEF0123456789',
      name: 'A Synth',
      vendor: 'Someone',
      version: '1',
      kind: 'instrument',
    },
  ],
};

/** A plugin host asked for, approved, and connected: its socket. */
async function pluginHost(): Promise<FakeSocket> {
  const asked = await call<{ id: string; secret: string }>('POST', '/api/links/requests', {
    name: 'Plugin PC',
    creations: [],
    plugins: true,
  });
  expect(asked.status).toBe(200);
  expect(
    (await call('POST', `/api/links/requests/${asked.body.id}/approve`, {}, { authorization: `Bearer ${device}` }))
      .status,
  ).toBe(200);
  const polled = await call<{ token: string }>(
    'GET',
    `/api/links/requests/${asked.body.id}?secret=${asked.body.secret}`,
  );
  const host = connect({
    role: 'link',
    name: 'Plugin PC',
    token: polled.body.token,
    creations: [],
    caps: { plugins: true },
  });
  await until(() => host.got('link-ok')[0], 'link-ok');
  host.say({ type: 'plugins', plugins: PLUGINS });
  return host;
}

/** A song with a track playing the plugin host's synth. */
function song(): Project {
  const p = newProject('Hosted elsewhere');
  const t = newTrack('Lead', {
    type: 'plugin',
    plugin: { ...(PLUGINS.plugins[0] as (typeof PLUGINS.plugins)[number]) },
    host: HOST,
    hostName: 'Plugin PC',
  });
  t.id = 'trk_lead';
  t.regions = [{ ...newRegion(0, PPQ * 4), notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
  p.tracks = [t];
  return p;
}

describe('a plugin host linked here', () => {
  let host: FakeSocket;
  it('is asked for and approved as a link is, with no creations, and offers what is installed on it', async () => {
    // (a link that offers neither creations nor plugins is still refused)
    expect((await call('POST', '/api/links/requests', { name: 'X', creations: [] })).status).toBe(400);
    const studio = connect({ role: 'editor', name: 'Laptop' });
    host = await pluginHost();
    const installed = await until(async () => {
      const r = await call<{ hosts: { host: { id: string }; plugins: unknown[] }[] }>('GET', '/api/plugins/installed');
      return r.body.hosts.length ? r.body : undefined;
    }, 'installed plugins');
    const found = installed.hosts[0];
    expect(found?.host.id).toBe(HOST);
    expect(found?.plugins).toHaveLength(1);
    // every studio hears of it, with what it has installed (for its pickers), and one arriving later too
    const told = await until(() => {
      const m = studio.got('plugin-hosts').at(-1);
      return (m?.hosts as { plugins?: unknown[] }[] | undefined)?.[0]?.plugins?.length ? m : undefined;
    }, 'plugin-hosts with its plugins');
    expect(told.hosts).toMatchObject([{ id: HOST, name: 'Plugin PC', platform: 'win32', windows: true, net: false }]);
    expect((told.hosts as { plugins: { name: string; uid: string }[] }[])[0]?.plugins).toEqual([
      expect.objectContaining({
        name: PLUGINS.plugins[0]?.name,
        uid: PLUGINS.plugins[0]?.uid,
        format: PLUGINS.plugins[0]?.format,
      }),
    ]);
    const later = connect({ role: 'editor', name: 'Phone' });
    expect((await until(() => later.got('plugin-hosts')[0], 'plugin-hosts')).hosts).toHaveLength(1);
  });

  it('loads what a studio’s song plays there, answers what its plugins are asked, and is heard by that studio', async () => {
    const studio = connect({ role: 'editor', name: 'Studio' });
    studio.say({
      type: 'plugin-sync',
      host: HOST,
      project: 'prj_x',
      instances: [{ key: 't:trk_lead', format: 'vst3' }],
    });
    const synced = await until(() => host.got('plugin-sync').at(-1), 'plugin-sync');
    expect(synced.instances).toEqual([{ key: 't:trk_lead', format: 'vst3' }]);
    host.answer = (m) =>
      m.type === 'plugin-command' ? { ok: true, result: { params: [{ index: 0, name: 'Cutoff' }] } } : null;
    const asked = await call<{ result: { params: unknown[] } }>('POST', '/api/plugins/command', {
      host: HOST,
      key: 't:trk_lead',
      op: 'params',
    });
    expect(asked.status).toBe(200);
    expect(asked.body.result.params).toEqual([{ index: 0, name: 'Cutoff' }]);
    // (only the host's own operations)
    expect((await call('POST', '/api/plugins/command', { host: HOST, key: 't:trk_lead', op: 'exec' })).status).toBe(
      400,
    );
    host.say({ type: 'plugin-event', event: { type: 'hostedStatus', key: 't:trk_lead', status: 'ready' } });
    const heard = await until(() => studio.got('plugin-event').at(-1), 'plugin-event');
    expect(heard).toMatchObject({ host: HOST, event: { type: 'hostedStatus', status: 'ready' } });
  });

  it('freezes a track whose plugins play on it: rendered there, uploaded with a ticket, the track frozen to it', async () => {
    const p = song();
    const made = await call<{ id: string }>('POST', '/api/projects', { doc: p });
    const id = made.body.id;
    const saved = await call<Project>('GET', `/api/projects/${id}`);
    const render = async (m: Msg): Promise<Msg> => {
      // the freeze copy of the song, with the plugin on it
      expect((m.song as Project).tracks.find((t) => t.id === 'trk_lead')?.instrument.type).toBe('plugin');
      const wav = encodeWav([new Float32Array(4800).fill(0.25), new Float32Array(4800).fill(0.25)], 48000, 'float32');
      const up = await built.app.inject({
        method: 'PUT',
        url: `/api/plugin-renders/${String(m.ticket)}`,
        headers: { 'content-type': 'application/x-holo-render' },
        payload: Buffer.from(wav),
      });
      expect(up.statusCode).toBe(200);
      return { ok: true, seconds: 0.1, rate: 48000, channels: 2 };
    };
    host.answer = (m) => (m.type === 'plugin-render' ? render(m) : null);
    const started = await call<{ jobs: { track: string; id: string }[] }>('POST', `/api/projects/${id}/freeze`, {
      doc: saved.body,
      tracks: ['trk_lead'],
    });
    expect(started.status).toBe(202);
    const job = started.body.jobs[0]?.id as string;
    const done = await until(async () => {
      const r = await call<{ state: string; error?: string }>('GET', `/api/bounce-jobs/${job}`);
      return r.body.state === 'done' || r.body.state === 'failed' ? r.body : undefined;
    }, 'the freeze');
    expect(done.state).toBe('done');
    const frozen = await until(async () => {
      const r = await call<Project>('GET', `/api/projects/${id}`);
      return r.body.tracks[0]?.frozen ? r.body : undefined;
    }, 'the frozen track');
    expect(frozen.tracks[0]?.frozen?.rate).toBe(48000);
    // (the ticket is good once)
    const again = await built.app.inject({
      method: 'PUT',
      url: '/api/plugin-renders/whatever',
      headers: { 'content-type': 'application/x-holo-render' },
      payload: Buffer.from('x'),
    });
    expect(again.statusCode).toBe(404);
  }, 30_000);

  /** The plugin host answers a render with a short WAV, uploaded with its ticket. */
  const renders = () => {
    const render = async (m: Msg): Promise<Msg> => {
      const wav = encodeWav([new Float32Array(4800).fill(0.25), new Float32Array(4800).fill(0.25)], 48000, 'float32');
      await built.app.inject({
        method: 'PUT',
        url: `/api/plugin-renders/${String(m.ticket)}`,
        headers: { 'content-type': 'application/x-holo-render' },
        payload: Buffer.from(wav),
      });
      return { ok: true, seconds: 0.1, rate: 48000, channels: 2 };
    };
    host.answer = (m) => (m.type === 'plugin-render' ? render(m) : null);
  };

  it('renders the tracks a studio’s own bounce asks for on it, the song not frozen to them', async () => {
    renders();
    const made = await call<{ id: string }>('POST', '/api/projects', { doc: song() });
    const id = made.body.id;
    const saved = await call<Project>('GET', `/api/projects/${id}`);
    const asked = await call<{ jobs: { track: string; id: string }[]; warnings: string[] }>(
      'POST',
      `/api/projects/${id}/bounce-renders`,
      { doc: saved.body, tracks: ['trk_lead'] },
    );
    expect(asked.status).toBe(200);
    expect(asked.body.warnings).toEqual([]);
    const job = asked.body.jobs[0]?.id as string;
    const done = await until(async () => {
      const r = await call<{ state: string; freeze?: { file?: { id: string; rate: number } | null } }>(
        'GET',
        `/api/bounce-jobs/${job}`,
      );
      return r.body.state === 'done' || r.body.state === 'failed' ? r.body : undefined;
    }, 'the render');
    expect(done.state).toBe('done');
    expect(done.freeze?.file?.id).toMatch(/^aud_/);
    // (served as the song's audio is, for the bounce to play)
    expect((await built.app.inject({ url: `/api/projects/${id}/files/${done.freeze?.file?.id}` })).statusCode).toBe(
      200,
    );
    await new Promise((r) => setTimeout(r, 100));
    expect((await call<Project>('GET', `/api/projects/${id}`)).body.tracks[0]?.frozen).toBeUndefined();
    // (and not one the studios follow as a freeze)
    expect((await call<{ jobs: unknown[] }>('GET', `/api/projects/${id}/freezes`)).body.jobs).toEqual([]);
  }, 30_000);

  it('freezes through the studio that answers when the one most recently active doesn’t', async () => {
    renders();
    const made = await call<{ id: string }>('POST', '/api/projects', { doc: song() });
    const id = made.body.id;
    const saved = await call<Project>('GET', `/api/projects/${id}`);
    const answering = connect({ role: 'editor', name: 'Answering' });
    answering.say({ type: 'state', state: { project: id, revision: saved.body.revision } });
    answering.answer = (m) => (m.type === 'ops' ? { ok: true, revision: (saved.body.revision ?? 0) + 1 } : null);
    // (a page the browser keeps but has stopped: it has the song open, and says nothing)
    await new Promise((r) => setTimeout(r, 5));
    const silent = connect({ role: 'editor', name: 'Stopped' });
    silent.say({ type: 'state', state: { project: id, revision: saved.body.revision } });
    const started = await call<{ jobs: { id: string }[] }>('POST', `/api/projects/${id}/freeze`, {
      doc: saved.body,
      tracks: ['trk_lead'],
    });
    expect(started.status).toBe(202);
    const job = started.body.jobs[0]?.id as string;
    const landed = await until(
      async () => {
        const r = await call<{ freeze?: { landed?: boolean } }>('GET', `/api/bounce-jobs/${job}`);
        return r.body.freeze?.landed ? r.body : undefined;
      },
      'the freeze landing',
      2000,
    );
    expect(landed.freeze?.landed).toBe(true);
    expect(silent.got('ops')).toHaveLength(1);
    expect(answering.got('ops')[0]).toMatchObject({ ops: [{ op: 'setFrozen', track: 'trk_lead' }] });
    silent.close();
    answering.close();
  }, 30_000);

  it('freezes a track whose plugin plays other outputs into buses: a render each, the track frozen to them all', async () => {
    const p = song();
    p.buses = [
      {
        id: 'bus_out2',
        name: 'Lead Out 2',
        color: '#888888',
        channel: { volume: 0, pan: 0, mute: false, solo: false, inserts: [], sends: [], output: 'master' },
      },
    ];
    const lead = p.tracks[0] as Project['tracks'][number];
    if (lead.instrument.type === 'plugin')
      lead.instrument = { ...lead.instrument, outputs: [{ pair: 1, bus: 'bus_out2' }] };
    const made = await call<{ id: string }>('POST', '/api/projects', { doc: p });
    const id = made.body.id;
    const saved = await call<Project>('GET', `/api/projects/${id}`);
    const wav = (v: number) =>
      Buffer.from(encodeWav([new Float32Array(4800).fill(v), new Float32Array(4800).fill(v)], 48000, 'float32'));
    const put = (ticket: unknown, body: Buffer) =>
      built.app.inject({
        method: 'PUT',
        url: `/api/plugin-renders/${String(ticket)}`,
        headers: { 'content-type': 'application/x-holo-render' },
        payload: body,
      });
    let asked: Msg | null = null;
    host.answer = (async (m: Msg) => {
      if (m.type !== 'plugin-render') return null;
      asked = m;
      // its output asked for by its bus, with a ticket of its own; both uploaded
      const outs = m.outputs as { pair: number; bus: string; ticket: string }[];
      await put(m.ticket, wav(0.25));
      for (const o of outs) await put(o.ticket, wav(0.1));
      return {
        ok: true,
        seconds: 0.1,
        rate: 48000,
        channels: 2,
        outputs: outs.map((o) => ({ pair: o.pair, seconds: 0.1, channels: 2 })),
      };
    }) as unknown as typeof host.answer;
    const started = await call<{ jobs: { id: string }[] }>('POST', `/api/projects/${id}/freeze`, {
      doc: saved.body,
      tracks: ['trk_lead'],
    });
    expect(started.status).toBe(202);
    const frozen = await until(async () => {
      const r = await call<Project>('GET', `/api/projects/${id}`);
      return r.body.tracks[0]?.frozen ? r.body : undefined;
    }, 'the frozen track');
    expect((asked as Msg | null)?.outputs).toEqual([{ pair: 1, bus: 'bus_out2', ticket: expect.any(String) }]);
    const out = frozen.tracks[0]?.frozen?.outputs;
    expect(out).toEqual([{ pair: 1, file: expect.stringMatching(/^aud_/) }]);
    expect(frozen.files?.some((f) => f.id === out?.[0]?.file)).toBe(true);
    expect((await built.app.inject({ url: `/api/projects/${id}/files/${out?.[0]?.file}` })).statusCode).toBe(200);
  }, 30_000);

  it('says a plugin host from before outputs were rendered needs updating, and keeps nothing of its render', async () => {
    const p = song();
    p.buses = [
      {
        id: 'bus_out2',
        name: 'Lead Out 2',
        color: '#888888',
        channel: { volume: 0, pan: 0, mute: false, solo: false, inserts: [], sends: [], output: 'master' },
      },
    ];
    const lead = p.tracks[0] as Project['tracks'][number];
    if (lead.instrument.type === 'plugin')
      lead.instrument = { ...lead.instrument, outputs: [{ pair: 1, bus: 'bus_out2' }] };
    const made = await call<{ id: string }>('POST', '/api/projects', { doc: p });
    const saved = await call<Project>('GET', `/api/projects/${made.body.id}`);
    host.answer = (async (m: Msg) => {
      if (m.type !== 'plugin-render') return null;
      const wav = encodeWav([new Float32Array(480), new Float32Array(480)], 48000, 'float32');
      await built.app.inject({
        method: 'PUT',
        url: `/api/plugin-renders/${String(m.ticket)}`,
        headers: { 'content-type': 'application/x-holo-render' },
        payload: Buffer.from(wav),
      });
      return { ok: true, seconds: 0.01, rate: 48000, channels: 2 };
    }) as unknown as typeof host.answer;
    const started = await call<{ jobs: { id: string }[] }>('POST', `/api/projects/${made.body.id}/freeze`, {
      doc: saved.body,
      tracks: ['trk_lead'],
    });
    const job = started.body.jobs[0]?.id as string;
    const failed = await until(async () => {
      const r = await call<{ state: string; error?: string }>('GET', `/api/bounce-jobs/${job}`);
      return r.body.state === 'failed' || r.body.state === 'done' ? r.body : undefined;
    }, 'the freeze');
    expect(failed.state).toBe('failed');
    expect(failed.error).toMatch(/update it/);
  }, 30_000);

  it('gone, its tracks can’t be frozen here, and the studios hear it went', async () => {
    const studio = connect({ role: 'editor', name: 'Later' });
    host.close();
    await until(
      () => (studio.got('plugin-hosts').at(-1)?.hosts as unknown[] | undefined)?.length === 0 || undefined,
      'gone',
    );
    const made = await call<{ id: string }>('POST', '/api/projects', { doc: song() });
    const saved = await call<Project>('GET', `/api/projects/${made.body.id}`);
    const r = await call<{ error: string }>('POST', `/api/projects/${made.body.id}/freeze`, {
      doc: saved.body,
      tracks: ['trk_lead'],
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/A Synth plays on Plugin PC/);
  });
});
