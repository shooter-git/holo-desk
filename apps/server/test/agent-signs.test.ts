/**
 * Every device shows the same ring and dot, whichever device asked: each allowed studio hears as a
 * request starts, stops working or ends, is told on connecting how every song stands (`agent-signs`),
 * and hears when a song's reply has been seen on any device (`agent-seen`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { RESTARTED } from '../src/agent/jobs.ts';
import { agentApp, agentWorld, auth, type FakeSocket, type Msg, settle, waitFor } from './agent-fakes.ts';

type World = Awaited<ReturnType<typeof agentWorld>>;
type App = Awaited<ReturnType<typeof agentApp>>;
const open: App[] = [];
afterEach(async () => {
  for (const t of open.splice(0)) await t.close().catch(() => undefined);
});

async function world(): Promise<World> {
  const w = await agentWorld();
  open.push(w);
  return w;
}

type Signs = { jobs: (Msg & { id: string; project: string; device: string; state: string })[]; unseen: string[] };
const signs = (ws: FakeSocket) => ws.got('agent-signs').at(-1) as (Msg & Signs) | undefined;
const states = (ws: FakeSocket, job: string) =>
  ws
    .got('agent-status')
    .map((m) => m.job as Msg)
    .filter((j) => j.id === job)
    .map((j) => j.state);
const seen = (w: World, project: string, as = w.token) =>
  w.app.inject({ method: 'POST', url: '/api/agent/seen', headers: auth(as), payload: { project } });

describe('a request, told to every allowed device', () => {
  it('as it starts, works and ends, whichever song a studio has open; its words only to those that follow it', async () => {
    const w = await world();
    const phone = await w.admit(w.token);
    const other = await w.song('Other');
    const phoneStudio = w.studio(phone.token, other.id, 'phone');
    const outsider = w.studio(null, other.id, 'outsider');
    const { job } = await w.start({ project: w.s.id, text: 'A bass line' });
    w.run.say({ type: 'agent-progress', job, line: 'Writing bars 1–4' });
    w.run.say({ type: 'agent-progress', job, line: 'Writing bars 5–8' });
    await waitFor(() => w.status(w.desk, job)?.line === 'Writing bars 5–8');
    // the asker's studio hears every word; the phone, on another song, each change of how it stands
    expect(states(phoneStudio, job)).toEqual(['waiting', 'running']);
    w.run.say({ type: 'agent-done', job, reply: 'Added.' });
    await waitFor(() => states(phoneStudio, job).length === 3);
    expect(w.status(phoneStudio, job)).toMatchObject({ state: 'done', reply: 'Added.', device: w.device.id });
    // a device not allowed hears nothing of it
    expect(outsider.got('agent-status')).toEqual([]);
    expect(outsider.got('agent-signs')).toEqual([]);
  });
});

describe('how every song stands, told to a studio as it connects', () => {
  it('the requests at work, and the replies no device has seen until one sees them', async () => {
    const w = await world();
    const phone = await w.admit(w.token);
    expect(signs(w.desk)).toMatchObject({ jobs: [], unseen: [] });
    const { job } = await w.start({ project: w.s.id, text: 'A bass line' });
    w.run.say({ type: 'agent-progress', job, line: 'Writing bars 1–4' });
    await waitFor(() => w.status(w.desk, job)?.state === 'running');

    // the phone opens HO[LO] on another song: the desk's request is at work
    const other = await w.song('Other');
    let phoneStudio = w.studio(phone.token, other.id, 'phone');
    expect(signs(phoneStudio)).toMatchObject({
      jobs: [{ id: job, project: w.s.id, device: w.device.id, state: 'running', line: 'Writing bars 1–4' }],
      unseen: [],
      now: expect.any(Number),
    });

    // it ends with no device showing the conversation: its reply waits on every device
    w.run.say({ type: 'agent-done', job, reply: 'Added a bass line.' });
    await waitFor(() => w.status(phoneStudio, job)?.state === 'done');
    phoneStudio.close();
    phoneStudio = w.studio(phone.token, other.id, 'phone');
    expect(signs(phoneStudio)).toMatchObject({
      jobs: [{ id: job, state: 'done', reply: 'Added a bass line.' }],
      unseen: [w.s.id],
    });

    // read on the phone: every allowed studio hears so, and one connecting later is told nothing waits
    expect((await seen(w, w.s.id, phone.token)).statusCode).toBe(200);
    await settle();
    expect(w.desk.got('agent-seen')).toEqual([{ type: 'agent-seen', project: w.s.id }]);
    expect(phoneStudio.got('agent-seen')).toEqual([{ type: 'agent-seen', project: w.s.id }]);
    const later = w.studio(w.token, null, 'laptop');
    expect(signs(later)).toMatchObject({ jobs: [], unseen: [] });
    // (a device not allowed is told nothing)
    const outsider = w.studio(null, w.s.id, 'outsider');
    await settle();
    expect(outsider.got('agent-seen')).toEqual([]);
    expect(outsider.got('agent-signs')).toEqual([]);
  });

  it('none for a request stopped, nor for a song started over or moved to the bin', async () => {
    const w = await world();
    const elsewhere = await w.song('Elsewhere');
    const phone = w.studio(w.token, elsewhere.id, 'phone');
    const stopped = await w.start({ project: w.s.id, text: 'A bass line' });
    await w.app.inject({ method: 'POST', url: `/api/agent/jobs/${stopped.job}/cancel`, headers: auth(w.token) });
    await waitFor(() => w.status(w.desk, stopped.job)?.state === 'cancelled');
    expect(signs(w.studio(w.token, null, 'a'))).toMatchObject({ unseen: [] });

    const replied = await w.start({ project: w.s.id, text: 'Drums' });
    w.run.say({ type: 'agent-done', job: replied.job, reply: 'Done.' });
    await waitFor(() => w.status(w.desk, replied.job)?.state === 'done');
    expect(signs(w.studio(w.token, null, 'b'))).toMatchObject({ unseen: [w.s.id] });
    const reset = await w.app.inject({
      method: 'POST',
      url: `/api/agent/threads/${w.s.id}/reset`,
      headers: auth(w.token),
    });
    expect(reset.statusCode, reset.body).toBe(200);
    expect(w.desk.got('agent-seen')).toEqual([{ type: 'agent-seen', project: w.s.id }]);
    // every studio lets the old conversation's requests go, whichever song it has open
    expect(phone.got('agent-reset')).toEqual([{ type: 'agent-reset', project: w.s.id }]);
    expect(signs(w.studio(w.token, null, 'c'))).toMatchObject({ unseen: [] });

    const again = await w.start({ project: w.s.id, text: 'Strings' });
    w.run.say({ type: 'agent-done', job: again.job, reply: 'Done.' });
    await waitFor(() => w.status(w.desk, again.job)?.state === 'done');
    expect((await w.app.inject({ method: 'DELETE', url: `/api/projects/${w.s.id}` })).statusCode).toBe(200);
    expect(w.desk.got('agent-seen')).toHaveLength(2);
    expect(signs(w.studio(w.token, null, 'd'))).toMatchObject({ unseen: [] });
  });

  it('none for a request whose song went to the bin as it worked: the dot the studios took goes', async () => {
    const w = await world();
    const elsewhere = await w.song('Elsewhere');
    const phone = w.studio(w.token, elsewhere.id, 'phone');
    const { job } = await w.start({ project: w.s.id, text: 'A bass line' });
    expect((await w.app.inject({ method: 'DELETE', url: `/api/projects/${w.s.id}` })).statusCode).toBe(200);
    const before = phone.sent.length;
    w.run.say({ type: 'agent-done', job, reply: 'Done.' });
    await waitFor(() => w.status(phone, job)?.state === 'done');
    await settle();
    expect(phone.sent.slice(before).map((m) => m.type)).toEqual(['agent-status', 'agent-seen']);
    const rows = w.services.store.database.prepare('SELECT job FROM agent_unseen').all();
    expect(rows).toEqual([]);
    expect(signs(w.studio(w.token, null, 'later'))).toMatchObject({ unseen: [] });
  });

  it('none while the agent is off; the open studios are told as it’s turned on again', async () => {
    const w = await world();
    const { job } = await w.start({ project: w.s.id, text: 'A bass line' });
    w.run.say({ type: 'agent-done', job, reply: 'Done.' });
    await waitFor(() => w.status(w.desk, job)?.state === 'done');
    const turn = (enabled: boolean) =>
      w.app.inject({ method: 'PUT', url: '/api/agent/settings', headers: auth(w.token), payload: { enabled } });
    expect((await turn(false)).statusCode).toBe(200);
    const phone = w.studio(w.token, null, 'phone');
    expect(phone.got('agent-signs')).toEqual([]);
    expect((await turn(true)).statusCode).toBe(200);
    expect(signs(phone)).toMatchObject({ jobs: [{ id: job, state: 'done' }], unseen: [w.s.id] });
  });

  it('a request cut short by a restart of HO[LO] waits to be read, told as its conversation kept it', async () => {
    const w = await world();
    const { job } = await w.start({ project: w.s.id, text: 'A bass line' });
    w.run.say({ type: 'agent-progress', job, line: 'Writing bars 1–4' });
    await waitFor(() => w.status(w.desk, job)?.state === 'running');
    // kept before this HO[LO] let them go: a reply of a conversation started over since, one of a song
    // in the bin. They have nowhere to be read, and go as it starts again
    const binned = await w.song('Binned');
    const keep = w.services.store.database.prepare(
      'INSERT INTO agent_unseen (job, device, project, at) VALUES (?, ?, ?, ?)',
    );
    keep.run('agj_00000000dead', w.device.id, w.s.id, 1);
    keep.run('agj_00000000beef', w.device.id, binned.id, 2);
    await w.app.inject({ method: 'DELETE', url: `/api/projects/${binned.id}` });
    await w.stop();
    open.splice(open.indexOf(w), 1);
    const t = await agentApp(w.work);
    open.push(t);
    // (no runner yet: it doesn't carry on by itself meanwhile)
    const phone = t.studio(w.token, null, 'phone');
    expect(signs(phone)).toMatchObject({
      jobs: [
        {
          id: job,
          project: w.s.id,
          device: w.device.id,
          state: 'failed',
          request: 'A bass line',
          error: RESTARTED,
          stop: { why: 'interrupted' },
          title: 'Song',
        },
      ],
      unseen: [w.s.id],
    });
    expect(t.services.store.database.prepare('SELECT job FROM agent_unseen').all()).toEqual([{ job }]);
  });
});
