/**
 * What the agent's tests share: HO[LO]'s server in a scratch data folder, and fake connections on its
 * live channel (a keyed runner that has a harness, studios on allowed devices) that answer as the real
 * ones do.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject, type Project } from '@holo/session';
import { expect } from 'vitest';
import type { WebSocket } from 'ws';
import { runnerKey } from '../src/agent/keys.ts';
import { type AppOptions, buildApp } from '../src/app.ts';

export type Msg = Record<string, unknown>;

/** A connection as Live sees one: messages in, what it was sent kept, and an answer for what asks one. */
export class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: Msg[] = [];
  /** Answers a message that wants one (an ack); null: none. */
  answer: ((msg: Msg) => Msg | Promise<Msg> | null) | null = null;
  send(data: string): void {
    const msg = JSON.parse(data) as Msg;
    this.sent.push(msg);
    const answer = this.answer;
    if (answer && typeof msg.id === 'string') {
      void Promise.resolve()
        .then(() => answer(msg))
        .then((reply) => {
          if (reply) this.say({ type: 'ack', id: msg.id, ...reply });
        });
    }
  }
  say(msg: Msg): void {
    this.emit('message', Buffer.from(JSON.stringify(msg)));
  }
  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
  terminate(): void {
    this.close();
  }
  got(type: string): Msg[] {
    return this.sent.filter((m) => m.type === type);
  }
}

export const CLAUDE = {
  id: 'claude',
  name: 'Claude Code',
  found: true,
  sealed: true,
  signedIn: true,
  version: '2.1.0',
};

/** HO[LO]'s server in a scratch folder of its own, or (given `work`) in one a server before it left: a restart. */
export async function agentApp(
  work: string = mkdtempSync(join(tmpdir(), 'holo-agent-test-')),
  options: AppOptions = {},
) {
  const dataDir = join(work, 'data');
  const { app, services } = await buildApp(
    {
      port: 47899,
      host: '127.0.0.1',
      dataDir,
      creationsDir: null,
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    },
    options,
  );
  const key = runnerKey(dataDir);
  const { live } = services;

  const connect = (hello: Msg) => {
    const ws = new FakeSocket();
    live.attach(ws as unknown as WebSocket);
    ws.say({ type: 'hello', ...hello });
    return ws;
  };

  /** A runner with the key that runs the agent's jobs and has Claude Code (or what's given). */
  const runner = (harnesses: Msg[] = [CLAUDE], name = 'runner') => {
    const ws = connect({ role: 'runner', name, key, caps: { render: true, agent: true } });
    ws.say({ type: 'harnesses', list: harnesses });
    return ws;
  };

  /**
   * A studio on a device (its agent token) with a song open. It applies nothing; it answers each
   * request (a flush with its song's revision as saved, ops and transport with ok), unless told otherwise.
   */
  const studio = (token: string | null, project: string | null, name = 'studio') => {
    const ws = connect({ role: 'editor', name, ...(token ? { agentToken: token } : {}) });
    // (it answers from the first: what waits for a studio asks it as it says which song it has open)
    ws.answer = (msg) => {
      const id = typeof msg.project === 'string' ? msg.project : project;
      const revision = id ? (services.store.get(id)?.revision ?? 0) : 0;
      return { ok: true, revision };
    };
    ws.say({
      type: 'state',
      state: { project, revision: 0, tick: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    return ws;
  };

  /** Pair the first device with the code a keyed runner was sent: its token. */
  const pair = async (via: FakeSocket, name = 'Desk') => {
    const started = await app.inject({ method: 'POST', url: '/api/agent/pairing' });
    if (started.statusCode !== 200) throw new Error(`pairing: ${started.body}`);
    const code = String(via.got('pairing-code').at(-1)?.code);
    const paired = await app.inject({ method: 'POST', url: '/api/agent/pair', payload: { code, name } });
    if (paired.statusCode !== 200) throw new Error(`pair: ${paired.body}`);
    return paired.json() as { token: string; device: { id: string; name: string } };
  };

  /** A later device, asked for and approved by an allowed one: its token. */
  const admit = async (approver: string, name = 'Phone') => {
    const asked = (
      await app.inject({ method: 'POST', url: '/api/agent/devices/requests', payload: { name } })
    ).json() as {
      id: string;
      secret: string;
    };
    await app.inject({
      method: 'POST',
      url: `/api/agent/devices/requests/${asked.id}/approve`,
      headers: auth(approver),
    });
    const polled = await app.inject({
      method: 'GET',
      url: `/api/agent/devices/requests/${asked.id}?secret=${asked.secret}`,
    });
    return polled.json() as { token: string; device: { id: string; name: string } };
  };

  const song = async (title = 'Song'): Promise<Project> => {
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: newProject(title) as object });
    return res.json() as Project;
  };

  /** The studio saves a version of the song, as its own save would. */
  const save = async (project: Project): Promise<Project> => {
    const current = services.store.get(project.id) as Project;
    const res = await app.inject({
      method: 'PUT',
      url: `/api/projects/${project.id}`,
      payload: { doc: project, baseRevision: current.revision },
    });
    if (res.statusCode !== 200) throw new Error(`save: ${res.body}`);
    return services.store.get(project.id) as Project;
  };

  const close = async () => {
    await app.close();
    rmSync(work, { recursive: true, force: true });
  };
  /** HO[LO] stops, its data kept: `agentApp(work)` is it started again. */
  const stop = () => app.close();

  return { app, services, work, dataDir, key, connect, runner, studio, pair, admit, song, save, close, stop };
}

export const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** Let messages sent on a microtask (the fakes' answers) arrive. */
export const settle = () => new Promise((r) => setTimeout(r, 5));

/** Wait until `check` holds (what the server does after a message arrives may take a few turns). */
export async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** HO[LO] with a keyed runner that has Claude Code, a paired device, and a song open in its studio. */
export async function agentWorld(options: AppOptions = {}) {
  const t = await agentApp(undefined, options);
  const run = t.runner();
  const { token, device } = await t.pair(run);
  const s = await t.song();
  const desk = t.studio(token, s.id, 'desk');
  const ask = (body: Msg, as = token) =>
    t.app.inject({ method: 'POST', url: '/api/agent/requests', headers: auth(as), payload: body });
  /** Start a request: its job, and the agent-run the runner was sent for it. */
  const start = async (body: Msg, as = token, runner: FakeSocket = run) => {
    const res = await ask(body, as);
    expect(res.statusCode, res.body).toBe(200);
    const { job } = res.json() as { job: string };
    const sent = runner.got('agent-run').find((m) => m.job === job) as Msg & { token: string; prompt: string };
    expect(sent).toBeDefined();
    return { job, token: sent.token, run: sent };
  };
  /** A call from the job's tools. */
  const tool = (job: string, jobToken: string, method: 'GET' | 'POST' | 'PATCH', path: string, payload?: Msg) =>
    t.app.inject({
      method,
      url: `/api/agent/jobs/${job}${path}`,
      headers: auth(jobToken),
      ...(payload ? { payload } : {}),
    });
  /** The song's current thread, as stored. */
  const thread = (project: string) =>
    t.services.store.database.prepare('SELECT * FROM agent_threads WHERE project = ? AND current = 1').get(project) as {
      id: string;
      session: string | null;
      seen_doc: string | null;
      seen_revision: number | null;
    };
  const status = (ws: FakeSocket, job: string) =>
    ws
      .got('agent-status')
      .map((m) => m.job as Msg)
      .filter((j) => j.id === job)
      .at(-1);
  return { ...t, run, token, device, s, desk, ask, start, tool, thread, status };
}

/** Wait until `check` holds, turn by turn of the event loop (it works while setTimeout is faked). */
export async function until(check: () => boolean, turns = 500): Promise<void> {
  for (let i = 0; i < turns && !check(); i++) await new Promise((r) => setImmediate(r));
  if (!check()) throw new Error('Timed out waiting');
}

/** A note on and off as a studio reports them in a `played` message. */
export const note = (pitch: number, on: boolean, velocity = 100) => ({
  status: on ? 0x90 : 0x80,
  d1: pitch,
  d2: on ? velocity : 0,
  tick: null,
  port: 'Keys',
});
