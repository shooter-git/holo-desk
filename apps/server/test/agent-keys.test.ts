/**
 * API keys beside plans: a key added from Settings › Agent (or `holo agent key`) is handed once to the
 * runner that has the harness, never kept here; each harness has its plan or its key ("Uses"); a song may
 * choose either; a request runs on what it's billed to, and its usage is kept by it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { monthStart } from '../src/agent/jobs.ts';
import { agentApp, auth, CLAUDE, type FakeSocket, type Msg, waitFor } from './agent-fakes.ts';

type App = Awaited<ReturnType<typeof agentApp>>;
const open: App[] = [];
afterEach(async () => {
  for (const t of open.splice(0)) await t.close().catch(() => undefined);
});

// made up, built from parts (no file of the repository holds one whole)
const KEY = ['sk-ant-api03', 'k'.repeat(24), 'Qx4F'].join('-');
const CODEX = { id: 'codex', name: 'Codex', found: true, sealed: true, signedIn: true, version: '0.170.0' };
const HERE = { host: '127.0.0.1:47899', origin: 'http://127.0.0.1:47899' };

/** A runner that takes keys (or, `keys: false`, one from before them), with the harnesses given. */
function keyRunner(t: App, harnesses: Msg[], keys = true, extra: Msg = {}): FakeSocket {
  const ws = t.connect({
    role: 'runner',
    name: 'runner',
    key: t.key,
    caps: { render: true, agent: true, keys, keyRuns: keys },
  });
  ws.say({ type: 'harnesses', list: harnesses, ...extra });
  return ws;
}

async function world(harnesses: Msg[] = [CLAUDE, CODEX], keys = true, extra: Msg = {}) {
  const t = await agentApp();
  open.push(t);
  const run = keyRunner(t, harnesses, keys, extra);
  const { token } = await t.pair(run);
  const s = await t.song('Lantern Sketch');
  const desk = t.studio(token, s.id, 'desk');
  return { t, run, token, s, desk };
}
type World = Awaited<ReturnType<typeof world>>;

const putKey = (w: World, harness: string, key: string, headers: Record<string, string> = HERE) =>
  w.t.app.inject({
    method: 'PUT',
    url: `/api/agent/harnesses/${harness}/key`,
    headers: { ...auth(w.token), ...headers },
    payload: { key },
  });
const ask = async (w: World, text = 'A bass under it') => {
  const res = await w.t.app.inject({
    method: 'POST',
    url: '/api/agent/requests',
    headers: auth(w.token),
    payload: { project: w.s.id, text },
  });
  return res;
};
const sentFor = (run: FakeSocket, job: string) =>
  run.got('agent-run').find((m) => m.job === job) as Msg & { token: string; prompt: string; session?: string };
const settings = async (w: World) =>
  (await w.t.app.inject({ method: 'GET', url: '/api/agent/settings', headers: auth(w.token) })).json() as Msg & {
    auths: Record<string, string>;
    usage: { keys?: { since: number; rows: Msg[] } };
    envKeys?: string[];
  };

describe('an API key added from Settings › Agent', () => {
  it('is handed once to the runner that has the harness, from this computer or over https, and kept nowhere here', async () => {
    const w = await world();
    const res = await putKey(w, 'claude', `  ${KEY}\n`);
    expect(res.statusCode, res.body).toBe(200);
    expect(w.run.got('agent-key')).toEqual([{ type: 'agent-key', harness: 'claude', key: KEY }]);
    // over https too (a page HO[LO] serves there, as Tailscale's does), and from *.localhost
    for (const origin of ['https://127.0.0.1:47899', 'http://studio.localhost:47899']) {
      const ok = await putKey(w, 'codex', ['sk-proj', 'y'.repeat(24)].join('-'), { host: '127.0.0.1:47899', origin });
      expect(ok.statusCode, `${origin} ${ok.body}`).toBe(200);
    }
    // never in the database's files (its write-ahead log included), nor what the studio reads
    const files = readdirSync(w.t.dataDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    expect(files.length).toBeGreaterThan(0);
    for (const f of files)
      expect(readFileSync(join(f.parentPath, f.name)).includes(KEY.slice(8, 30)), f.name).toBe(false);
    expect(JSON.stringify(await settings(w))).not.toContain(KEY.slice(8, 30));
  });

  it('is refused over plain http across a network, from a page that isn’t one, for Cursor, and by a runner before keys', async () => {
    const w = await world([CLAUDE, CODEX, { id: 'cursor', name: 'Cursor', found: true, sealed: true, signedIn: true }]);
    const lan = await putKey(w, 'claude', KEY, { host: '192.168.1.20:47899', origin: 'http://192.168.1.20:47899' });
    expect(lan.statusCode).toBe(403);
    expect(lan.json()).toMatchObject({ reason: 'not-secure' });
    // (no page at all: not a page's, so not sure)
    expect((await putKey(w, 'claude', KEY, { host: '127.0.0.1:47899' })).statusCode).toBe(403);
    // Cursor: its own key is another sign-in to its plan
    const cursor = await putKey(w, 'cursor', KEY);
    expect(cursor.statusCode).toBe(409);
    expect(cursor.json()).toMatchObject({ reason: 'no-key' });
    // nothing that isn't one line of a key's characters; a harness that isn't one
    expect((await putKey(w, 'claude', 'two words')).statusCode).toBe(400);
    expect((await putKey(w, 'gemini-cli', KEY)).statusCode).toBe(404);
    expect(w.run.got('agent-key')).toEqual([]);
    // a runner from before keys can't keep one
    const old = await world([CLAUDE], false);
    const refused = await putKey(old, 'claude', KEY);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ reason: 'old-runner' });
  });

  it('is forgotten on every runner that keeps keys, from any page, with the agent off too', async () => {
    const w = await world([{ ...CLAUDE, key: { ends: 'Qx4F' } }]);
    const off = await w.t.app.inject({
      method: 'PUT',
      url: '/api/agent/settings',
      headers: auth(w.token),
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    const gone = await w.t.app.inject({
      method: 'DELETE',
      url: '/api/agent/harnesses/claude/key',
      headers: { ...auth(w.token), host: '192.168.1.20:47899', origin: 'http://192.168.1.20:47899' },
    });
    expect(gone.statusCode, gone.body).toBe(200);
    expect(w.run.got('agent-key').at(-1)).toEqual({ type: 'agent-key', harness: 'claude', key: null });
  });

  it('becomes what a harness that isn’t signed in uses, once its runner has kept it; and stops when it’s gone', async () => {
    const w = await world([{ ...CLAUDE, signedIn: false }]);
    expect((await settings(w)).auths).toEqual({});
    await putKey(w, 'claude', KEY);
    // (not before the runner says it kept it: a key it refused changes nothing)
    expect((await settings(w)).auths).toEqual({});
    w.run.say({ type: 'agent-harness', harness: 'claude', kind: 'key', state: 'done' });
    await waitFor(() => w.desk.got('agent-settings').some((m) => (m.auths as Msg | undefined)?.claude === 'key'));
    expect((await settings(w)).auths).toEqual({ claude: 'key' });
    // removed: no longer said to use it
    await w.t.app.inject({
      method: 'DELETE',
      url: '/api/agent/harnesses/claude/key',
      headers: { ...auth(w.token), ...HERE },
    });
    w.run.say({ type: 'agent-harness', harness: 'claude', kind: 'key', state: 'done' });
    await waitFor(() => w.desk.got('agent-settings').some((m) => JSON.stringify(m.auths) === '{}'));
    // one signed in keeps what it had
    const signed = await world();
    await putKey(signed, 'claude', KEY);
    signed.run.say({ type: 'agent-harness', harness: 'claude', kind: 'key', state: 'done' });
    await new Promise((r) => setTimeout(r, 20));
    expect((await settings(signed)).auths).toEqual({});
  });

  it('goes to the runner that keeps keys, with two; and a key’s request to the one that runs on it', async () => {
    const t = await agentApp();
    open.push(t);
    // an older runner, signed in, joined first; one that keeps keys and runs on them, with Claude Code's
    const old = t.connect({ role: 'runner', name: 'old', key: t.key, caps: { render: true, agent: true } });
    old.say({ type: 'harnesses', list: [CLAUDE] });
    const keyed = keyRunner(t, [{ ...CLAUDE, signedIn: false, key: { ends: 'Qx4F' } }]);
    const { token } = await t.pair(old);
    const s = await t.song('Lantern Sketch');
    t.studio(token, s.id, 'desk');
    const w = { t, run: keyed, token, s, desk: t.studio(token, s.id, 'desk2') } as unknown as World;
    expect((await putKey(w, 'claude', KEY)).statusCode).toBe(200);
    expect(keyed.got('agent-key')).toHaveLength(1);
    expect(old.got('agent-key')).toEqual([]);
    const choose = await t.app.inject({
      method: 'PUT',
      url: `/api/agent/threads/${s.id}/choice`,
      headers: auth(token),
      payload: { harness: 'claude', model: '', effort: '', auth: 'key' },
    });
    expect(choose.statusCode, choose.body).toBe(200);
    const job = ((await ask(w)).json() as { job: string }).job;
    expect(sentFor(keyed, job)).toMatchObject({ auth: 'key' });
    expect(old.got('agent-run')).toEqual([]);
  });
});

describe('a request on a plan or a key', () => {
  it('runs on the key of a harness that has only a key, and says so', async () => {
    const w = await world([{ ...CLAUDE, signedIn: false, key: { ends: 'Qx4F' } }]);
    const res = await ask(w);
    expect(res.statusCode, res.body).toBe(200);
    const job = (res.json() as { job: string }).job;
    expect(sentFor(w.run, job)).toMatchObject({ harness: 'claude', auth: 'key' });
    expect(w.t.services.jobs.get(job)?.view).toMatchObject({ harness: 'claude', auth: 'key' });
  });

  it('never spends a key nobody chose: Settings’ plan, signed out, is refused, saying to use the key', async () => {
    const w = await world([{ ...CLAUDE, signedIn: false, key: { ends: 'Qx4F' } }]);
    await w.t.app.inject({
      method: 'PUT',
      url: '/api/agent/settings',
      headers: auth(w.token),
      payload: { auths: { claude: 'plan' } },
    });
    const refused = await ask(w);
    expect(refused.statusCode).toBe(409);
    // (naming the harness: Settings may say none, "whichever is ready", as a first install's does)
    expect(refused.json()).toMatchObject({
      reason: 'signed-out',
      harness: 'claude',
      error: 'Claude Code is signed out: sign in, or use its API key, in Settings › Agent',
    });
    expect(w.run.got('agent-run')).toEqual([]);
  });

  it('runs on the plan unless Settings says the key', async () => {
    const w = await world([{ ...CLAUDE, key: { ends: 'Qx4F' } }]);
    const first = (await ask(w)).json() as { job: string };
    expect(sentFor(w.run, first.job).auth).toBeUndefined();
    w.run.say({ type: 'agent-failed', job: first.job, error: 'stopped' });
    await waitFor(() => w.t.services.jobs.get(first.job)?.view.state === 'failed');
    const set = await w.t.app.inject({
      method: 'PUT',
      url: '/api/agent/settings',
      headers: auth(w.token),
      payload: { auths: { claude: 'key' } },
    });
    expect(set.statusCode, set.body).toBe(200);
    const second = (await ask(w, 'Again')).json() as { job: string };
    expect(sentFor(w.run, second.job).auth).toBe('key');
    // Cursor takes none
    const cursor = await w.t.app.inject({
      method: 'PUT',
      url: '/api/agent/settings',
      headers: auth(w.token),
      payload: { auths: { cursor: 'key' } },
    });
    expect(cursor.statusCode).toBe(400);
  });

  it('says what’s missing: neither signed in nor a key; a key the song chose that isn’t there; a runner before keys', async () => {
    const out = await world([{ ...CLAUDE, signedIn: false }]);
    const refused = await ask(out);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      reason: 'signed-out',
      error: 'Claude Code is signed out: sign in, or add an API key, in Settings › Agent',
    });
    const w = await world();
    const choose = await w.t.app.inject({
      method: 'PUT',
      url: `/api/agent/threads/${w.s.id}/choice`,
      headers: auth(w.token),
      payload: { harness: 'claude', model: '', effort: '', auth: 'key' },
    });
    expect(choose.statusCode).toBe(409);
    expect(choose.json()).toMatchObject({ reason: 'no-key' });
    const old = await world([{ ...CLAUDE, key: { ends: 'Qx4F' } }], false);
    const oldChoice = await old.t.app.inject({
      method: 'PUT',
      url: `/api/agent/threads/${old.s.id}/choice`,
      headers: auth(old.token),
      payload: { harness: 'claude', model: '', effort: '', auth: 'key' },
    });
    expect(oldChoice.json()).toMatchObject({ reason: 'old-runner' });
  });

  it('isn’t handed to a runner that keeps keys but doesn’t say it runs on them: update it', async () => {
    const t = await agentApp();
    open.push(t);
    const run = t.connect({
      role: 'runner',
      name: 'runner',
      key: t.key,
      caps: { render: true, agent: true, keys: true },
    });
    run.say({ type: 'harnesses', list: [{ ...CLAUDE, signedIn: false, key: { ends: 'Qx4F' } }] });
    const { token } = await t.pair(run);
    const s = await t.song('Lantern Sketch');
    t.studio(token, s.id, 'desk');
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/agent/requests',
      headers: auth(token),
      payload: { project: s.id, text: 'A bass under it' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ reason: 'old-runner' });
    expect(run.got('agent-run')).toEqual([]);
  });

  it('carries a song’s choice of the key, and its line says so', async () => {
    const w = await world([{ ...CLAUDE, key: { ends: 'Qx4F' } }]);
    const set = await w.t.app.inject({
      method: 'PUT',
      url: `/api/agent/threads/${w.s.id}/choice`,
      headers: auth(w.token),
      payload: { harness: 'claude', model: 'opus', effort: 'high', auth: 'key' },
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({
      choice: { harness: 'claude', model: 'opus', effort: 'high', auth: 'key' },
      runsWith: { harness: 'claude', auth: 'key' },
    });
    const job = ((await ask(w)).json() as { job: string }).job;
    expect(sentFor(w.run, job).auth).toBe('key');
  });

  it('starts a new conversation on a harness that can’t take its session from plan to key over; Claude Code carries on', async () => {
    for (const [harness, keeps] of [
      ['codex', false],
      ['claude', true],
    ] as const) {
      const w = await world([
        { ...CLAUDE, key: { ends: 'Qx4F' } },
        { ...CODEX, key: { ends: 'b9Zk' } },
      ]);
      const choose = (auth: string) =>
        w.t.app.inject({
          method: 'PUT',
          url: `/api/agent/threads/${w.s.id}/choice`,
          headers: { ...{ authorization: `Bearer ${w.token}` } },
          payload: { harness, model: '', effort: '', auth },
        });
      expect((await choose('plan')).statusCode).toBe(200);
      const first = ((await ask(w)).json() as { job: string }).job;
      w.run.say({ type: 'agent-session', job: first, session: `${harness}-session-1` });
      await w.t.app.inject({
        method: 'POST',
        url: `/api/agent/jobs/${first}/finish`,
        headers: auth(sentFor(w.run, first).token),
        payload: { label: 'Done', reply: 'Done.' },
      });
      w.run.say({ type: 'agent-done', job: first });
      await waitFor(() => w.t.services.jobs.get(first)?.view.state === 'done');
      expect((await choose('key')).statusCode).toBe(200);
      const second = ((await ask(w, 'And a counter-line')).json() as { job: string }).job;
      const sent = sentFor(w.run, second);
      expect(sent.auth).toBe('key');
      if (keeps) expect(sent.session, harness).toBe(`${harness}-session-1`);
      else {
        expect(sent.session, harness).toBeUndefined();
        // told the conversation so far, as a new one is
        expect(sent.prompt).toContain('A bass under it');
      }
    }
  });
});

describe('what requests on a key used', () => {
  it('is added up since the month began, with the cost where every one said it', async () => {
    const w = await world([{ ...CLAUDE, signedIn: false, key: { ends: 'Qx4F' } }]);
    const job = ((await ask(w)).json() as { job: string }).job;
    w.run.say({
      type: 'agent-failed',
      job,
      error: 'Credit balance is too low',
      why: 'usage',
      usage: { input: 10, cached: 90, output: 5, cost: 0.25 },
    });
    await waitFor(() => w.t.services.jobs.get(job)?.view.state === 'failed');
    const s = await settings(w);
    expect(s.usage.keys).toEqual({
      since: monthStart(Date.now()),
      rows: [{ harness: 'claude', requests: 1, input: 10, cached: 90, output: 5, cost: 0.25 }],
    });
    expect(w.t.services.jobs.get(job)?.view.stop).toEqual({ why: 'usage' });
  });

  it('says which provider keys a runner has in its environment and doesn’t use, by name', async () => {
    const w = await world([CLAUDE], true, { envKeys: ['ANTHROPIC_API_KEY', 'not a name'] });
    expect((await settings(w)).envKeys).toEqual(['ANTHROPIC_API_KEY']);
  });
});

describe('`holo agent uses`', () => {
  it('reads and sets a harness’s plan or key with the runner key, and nothing else', async () => {
    const w = await world();
    const uses = (method: 'GET' | 'PUT', key: string, payload?: Msg) =>
      w.t.app.inject({
        method,
        url: '/api/agent/uses',
        headers: { 'x-holo-runner-key': key },
        ...(payload ? { payload } : {}),
      });
    expect((await uses('GET', w.t.key)).json()).toEqual({ auths: {} });
    const set = await uses('PUT', w.t.key, { harness: 'claude', auth: 'key' });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toEqual({ auths: { claude: 'key' } });
    expect((await settings(w)).auths).toEqual({ claude: 'key' });
    expect((await uses('PUT', 'not-it', { harness: 'claude', auth: 'plan' })).statusCode).toBe(403);
    expect((await uses('PUT', w.t.key, { harness: 'cursor', auth: 'key' })).statusCode).toBe(400);
  });
});
