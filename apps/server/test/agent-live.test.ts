import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND, METERS_AWAY } from '../src/agent/jobs.ts';
import { agentApp, agentWorld, auth, type Msg, note, settle, until, waitFor } from './agent-fakes.ts';

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await close?.();
  close = null;
});

async function setup() {
  const w = await agentWorld();
  close = w.close;
  return w;
}

/** A pending answer, and whether it has come. */
function pending<T>(p: Promise<T>) {
  const out = { done: false, value: null as T | null, promise: p };
  void p.then((v) => {
    out.done = true;
    out.value = v;
  });
  return out;
}

describe('the song’s conversation after a reload', () => {
  it('keeps what each turn asked, its brief and why it stopped, with the job running or waiting', async () => {
    const { app, start, tool, run, s, token, desk, status } = await setup();
    const thread = async () =>
      (await app.inject({ method: 'GET', url: `/api/agent/threads/${s.id}`, headers: auth(token) })).json() as {
        thread: { turns: Msg[] };
        job: Msg | null;
      };

    const first = await start({ project: s.id, text: 'Make the mixer wider' });
    expect((await thread()).job).toMatchObject({ id: first.job, state: 'waiting', request: 'Make the mixer wider' });
    await tool(first.job, first.token, 'POST', '/handoff', { brief: 'Widen the mixer.\nRun `pnpm test`.' });
    await tool(first.job, first.token, 'POST', '/permission', { kind: 'screen', detail: 'To see the mixer' });
    await tool(first.job, first.token, 'POST', '/finish', { label: 'Mixer brief', reply: 'The brief is ready.' });
    run.say({ type: 'agent-done', job: first.job });
    await waitFor(() => status(desk, first.job)?.state === 'awaiting');

    const after = await thread();
    expect(after.job).toMatchObject({
      id: first.job,
      state: 'awaiting',
      permission: { kind: 'screen', detail: 'To see the mixer' },
      brief: 'Widen the mixer.\nRun `pnpm test`.',
      briefWarnings: [{ line: 1, kind: 'command' }],
    });
    expect(after.thread.turns).toEqual([
      {
        job: first.job,
        request: 'Make the mixer wider',
        reply: 'The brief is ready.',
        label: 'Mixer brief',
        state: 'awaiting',
        at: expect.any(Number),
        harness: 'claude',
        permission: { kind: 'screen', detail: 'To see the mixer' },
        brief: 'Widen the mixer.\nRun `pnpm test`.',
        briefWarnings: [{ line: 1, kind: 'command' }],
      },
    ]);

    // a new request passes over the question; Stop says why it ended
    const second = await start({ project: s.id, text: 'A bass line' });
    await app.inject({ method: 'POST', url: `/api/agent/jobs/${second.job}/cancel`, headers: auth(token) });
    const last = await thread();
    expect(last.job).toBeNull();
    expect(last.thread.turns.map((t) => [t.state, t.error ?? null])).toEqual([
      ['done', null],
      ['cancelled', 'Stopped'],
    ]);
  });
});

describe('settings, as they change', () => {
  it('tells every studio whether the agent is on, and allowed devices the rest', async () => {
    const t = await agentApp();
    close = t.close;
    const run = t.runner();
    // a studio open before the first device paired
    const before = t.studio(null, null, 'before');
    const { token } = await t.pair(run);
    expect(before.got('agent-settings')).toEqual([{ type: 'agent-settings', enabled: true }]);

    const desk = t.studio(token, null, 'desk');
    const outsider = t.studio(null, null, 'outsider');
    const put = (payload: Msg) =>
      t.app.inject({ method: 'PUT', url: '/api/agent/settings', headers: auth(token), payload });

    await put({ enabled: false });
    expect(outsider.got('agent-settings')).toEqual([{ type: 'agent-settings', enabled: false }]);
    expect(desk.got('agent-settings')).toEqual([
      {
        type: 'agent-settings',
        enabled: false,
        harness: null,
        model: '',
        playbook: false,
        relays: [],
        effort: '',
        harnesses: [expect.objectContaining({ id: 'claude', found: true })],
        // what the requests used, for Settings › Agent: none yet, on a plan or a key
        usage: { days: 30, rows: [], keys: { since: expect.any(Number), rows: [] } },
        // no harness's plan or key chosen
        auths: {},
      },
    ]);
    await put({ enabled: true });
    expect(outsider.got('agent-settings').at(-1)).toEqual({ type: 'agent-settings', enabled: true });

    // the harness, model or effort: allowed devices alone
    const seen = outsider.got('agent-settings').length;
    await put({ model: 'opus', effort: 'high', harness: 'claude' });
    expect(desk.got('agent-settings').at(-1)).toMatchObject({
      enabled: true,
      harness: 'claude',
      model: 'opus',
      effort: 'high',
    });
    expect(outsider.got('agent-settings')).toHaveLength(seen);
    // nothing changed: nothing said
    const told = desk.got('agent-settings').length;
    await put({ model: 'opus' });
    expect(desk.got('agent-settings')).toHaveLength(told);
  });

  it('sends allowed devices the harnesses as the runners report them', async () => {
    const { runner, desk, studio } = await setup();
    const outsider = studio(null, null, 'outsider');
    const codex = runner([{ id: 'codex', name: 'Codex', found: true, sealed: true, version: '0.50.0' }], 'second');
    const last = desk.got('agent-settings').at(-1) as { harnesses: Msg[] };
    expect(last.harnesses.map((h) => h.id)).toEqual(['claude', 'codex']);
    codex.say({
      type: 'harnesses',
      list: [{ id: 'codex', name: 'Codex', found: true, sealed: true, version: '0.51.0' }],
    });
    expect(desk.got('agent-settings').at(-1)).toMatchObject({
      harnesses: [
        expect.objectContaining({ id: 'claude' }),
        expect.objectContaining({ id: 'codex', version: '0.51.0' }),
      ],
    });
    // its runner gone, so are its harnesses
    codex.close();
    expect((desk.got('agent-settings').at(-1) as { harnesses: Msg[] }).harnesses.map((h) => h.id)).toEqual(['claude']);
    expect(outsider.got('agent-settings')).toEqual([]);
  });
});

describe('listening', () => {
  it('hears only the requester’s studio, and ends on a quiet spell after a note', async () => {
    const { start, tool, s, token, desk, admit, studio } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const outsider = studio(null, s.id, 'outsider');
    const { job, token: jobToken } = await start({ project: s.id, text: 'Write down what I play' });
    expect((await tool(job, jobToken, 'POST', '/listen', { maxMs: 50_000, quietMs: 1000 })).statusCode).toBe(400);
    expect((await tool(job, jobToken, 'POST', '/listen', { maxMs: 10_000, quietMs: 100 })).statusCode).toBe(400);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const heard = pending(tool(job, jobToken, 'POST', '/listen', { maxMs: 45_000, quietMs: 1000 }));
    await until(() => desk.got('agent-listen').length > 0);
    expect(desk.got('agent-listen')).toEqual([{ type: 'agent-listen', job, state: 'on' }]);
    expect(phoneStudio.got('agent-listen')).toEqual([]);
    expect((await tool(job, jobToken, 'POST', '/listen', { maxMs: 1000, quietMs: 500 })).statusCode).toBe(409);

    // quiet before any note doesn't end it
    await vi.advanceTimersByTimeAsync(5000);
    expect(heard.done).toBe(false);
    desk.say({ type: 'played', events: [note(60, true)] });
    phoneStudio.say({ type: 'played', events: [note(64, true), note(64, false)] });
    outsider.say({ type: 'played', events: [note(67, true), note(67, false)] });
    // a held note isn't quiet
    await vi.advanceTimersByTimeAsync(3000);
    expect(heard.done).toBe(false);
    desk.say({ type: 'played', events: [note(60, false), note(62, true, 80), note(62, false)] });
    await vi.advanceTimersByTimeAsync(999);
    expect(heard.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => heard.done);
    const res = heard.value as Awaited<ReturnType<typeof tool>>;
    expect(res.json()).toEqual({
      done: true,
      part: 1,
      pending: 0,
      notes: [
        { tick: null, time: expect.any(Number), pitch: 60, velocity: 100, length: expect.any(Number), port: 'Keys' },
        { tick: null, time: expect.any(Number), pitch: 62, velocity: 80, length: expect.any(Number), port: 'Keys' },
      ],
    });
    expect(desk.got('agent-listen').at(-1)).toEqual({ type: 'agent-listen', job, state: 'off' });
  });

  it('ends when the user presses Done, and only the device that asked can', async () => {
    const { start, tool, s, token, desk, admit, app } = await setup();
    const phone = await admit(token);
    const { job, token: jobToken } = await start({ project: s.id, text: 'Listen' });
    const heard = pending(tool(job, jobToken, 'POST', '/listen', { maxMs: 45_000, quietMs: 2000 }));
    await until(() => desk.got('agent-listen').length > 0);
    desk.say({ type: 'played', events: [note(60, true)] });
    const done = (as: string) =>
      app.inject({ method: 'POST', url: `/api/agent/jobs/${job}/done-listening`, headers: auth(as) });
    expect((await done(phone.token)).statusCode).toBe(403);
    expect((await done(token)).json()).toEqual({ ok: true });
    await until(() => heard.done);
    expect((heard.value as Awaited<ReturnType<typeof tool>>).json()).toMatchObject({
      done: true,
      notes: [{ pitch: 60, length: null }],
    });
    expect(desk.got('agent-listen').map((m) => m.state)).toEqual(['on', 'off']);
  });

  it('comes back at maxMs not done, keeps showing it listens between parts, and Done in between ends the next', async () => {
    const { start, tool, s, token, desk, app } = await setup();
    const { job, token: jobToken } = await start({ project: s.id, text: 'Listen' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const part = () => pending(tool(job, jobToken, 'POST', '/listen', { maxMs: 2000, quietMs: 1000 }));

    const first = await part();
    await until(() => desk.got('agent-listen').length > 0);
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => first.done);
    expect((first.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({
      notes: [],
      done: false,
      part: 1,
      pending: 0,
    });
    // still listening, as far as the studio shows
    expect(desk.got('agent-listen').map((m) => m.state)).toEqual(['on']);

    const second = await part();
    await vi.advanceTimersByTimeAsync(10);
    expect(desk.got('agent-listen').map((m) => m.state)).toEqual(['on']);
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => second.done);
    expect((second.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({
      notes: [],
      done: false,
      part: 2,
      pending: 0,
    });
    // Done between two parts: the next one ends at once
    await app.inject({ method: 'POST', url: `/api/agent/jobs/${job}/done-listening`, headers: auth(token) });
    const third = part();
    await until(() => third.done);
    expect((third.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({
      notes: [],
      done: true,
      part: 3,
      pending: 0,
    });
    expect(desk.got('agent-listen').map((m) => m.state)).toEqual(['on', 'off']);

    // no next part: after a few seconds the studio stops showing it
    const fourth = part();
    await until(() => desk.got('agent-listen').length === 3);
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => fourth.done);
    // (a listen of its own: the one before ended)
    expect((fourth.value as Awaited<ReturnType<typeof tool>>).json()).toMatchObject({ done: false, part: 1 });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(desk.got('agent-listen').map((m) => m.state)).toEqual(['on', 'off', 'on']);
    await vi.advanceTimersByTimeAsync(1);
    expect(desk.got('agent-listen').map((m) => m.state)).toEqual(['on', 'off', 'on', 'off']);
  });

  it('stops when the job ends', async () => {
    const { start, tool, s, desk, run, status } = await setup();
    const { job, token: jobToken } = await start({ project: s.id, text: 'Listen' });
    const heard = pending(tool(job, jobToken, 'POST', '/listen', { maxMs: 45_000, quietMs: 2000 }));
    await until(() => desk.got('agent-listen').length > 0);
    run.say({ type: 'agent-failed', job, error: 'Cursor stopped' });
    await until(() => heard.done);
    expect((heard.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({
      notes: [],
      done: true,
      part: 1,
      pending: 0,
    });
    expect(desk.got('agent-listen').at(-1)).toEqual({ type: 'agent-listen', job, state: 'off' });
    expect(status(desk, job)).toMatchObject({ state: 'failed' });
  });

  describe('across parts', () => {
    /** A listen's parts, two seconds each (a quiet spell long enough not to end one), on fake time. */
    async function parts() {
      const w = await setup();
      const { job, token: jobToken } = await w.start({ project: w.s.id, text: 'Write down what I play' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      /** A part asked for, once the server has it (the call takes a few turns of the event loop to arrive). */
      const part = async (body: Msg = {}) => {
        const p = pending(w.tool(job, jobToken, 'POST', '/listen', { maxMs: 2000, quietMs: 5000, ...body }));
        for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r));
        return p;
      };
      const answer = async (p: Awaited<ReturnType<typeof part>>) => {
        await until(() => p.done);
        return (p.value as Awaited<ReturnType<typeof w.tool>>).json() as {
          notes: { pitch: number; time: number; length: number | null }[];
          done: boolean;
          part: number;
          pending: number;
        };
      };
      /** A key down at `at` ms from now, up `length` ms later. */
      const play = async (pitch: number, at: number, length: number) => {
        await vi.advanceTimersByTimeAsync(at);
        w.desk.say({ type: 'played', events: [note(pitch, true)] });
        await vi.advanceTimersByTimeAsync(length);
        w.desk.say({ type: 'played', events: [note(pitch, false)] });
      };
      const states = () => w.desk.got('agent-listen').map((m) => m.state);
      return { ...w, job, part, answer, play, states };
    }
    const brief = (notes: { pitch: number; time: number; length: number | null }[]) =>
      notes.map((n) => [n.pitch, n.time, n.length]);

    it('hands what was played between two parts to the next, its times running on from the first', async () => {
      const { part, answer, play, states } = await parts();
      const first = await part();
      await until(() => states().length > 0);
      await play(60, 500, 300);
      await vi.advanceTimersByTimeAsync(1200);
      const one = await answer(first);
      expect(one).toMatchObject({ done: false, part: 1, pending: 0 });
      expect(brief(one.notes)).toEqual([[60, 500, 300]]);
      // between the parts (the model is reading the answer): still heard
      await play(62, 500, 200);
      await vi.advanceTimersByTimeAsync(300);
      const second = await part();
      await play(64, 200, 200);
      await vi.advanceTimersByTimeAsync(1600);
      const two = await answer(second);
      expect(two).toMatchObject({ done: false, part: 2, pending: 0 });
      expect(brief(two.notes)).toEqual([
        [62, 2500, 200],
        [64, 3200, 200],
      ]);
      // the studio showed it listening throughout
      expect(states()).toEqual(['on']);
    });

    it('keeps a note held over the end of a part whole: a later part hands it on', async () => {
      const { part, answer, play, desk } = await parts();
      const first = await part();
      await play(60, 200, 200);
      await vi.advanceTimersByTimeAsync(1100);
      desk.say({ type: 'played', events: [note(67, true)] });
      await vi.advanceTimersByTimeAsync(500);
      // the part ends with the key down: nothing handed out yet, two notes kept
      expect(await answer(first)).toEqual({ notes: [], done: false, part: 1, pending: 2 });
      await vi.advanceTimersByTimeAsync(400);
      desk.say({ type: 'played', events: [note(67, false)] });
      const second = await part({ last: true });
      await vi.advanceTimersByTimeAsync(2000);
      const two = await answer(second);
      expect(two).toMatchObject({ done: true, part: 2, pending: 0 });
      expect(brief(two.notes)).toEqual([
        [60, 200, 200],
        [67, 1500, 900],
      ]);
    });

    it('lets what came after a part go when no next part comes within the grace', async () => {
      const { part, answer, play, states } = await parts();
      const first = await part();
      await play(60, 500, 300);
      await vi.advanceTimersByTimeAsync(1200);
      expect(brief((await answer(first)).notes)).toEqual([[60, 500, 300]]);
      await play(62, 1000, 200);
      await vi.advanceTimersByTimeAsync(13_800);
      expect(states()).toEqual(['on', 'off']);
      // the next call is a listen of its own: the note played after the last part is gone
      const again = await part();
      await play(64, 100, 100);
      await vi.advanceTimersByTimeAsync(1800);
      const two = await answer(again);
      expect(two).toMatchObject({ done: false, part: 1 });
      expect(brief(two.notes)).toEqual([[64, 100, 100]]);
      expect(states()).toEqual(['on', 'off', 'on']);
    });

    it('ends the next part at once when Done is pressed between two, with what was played up to Done', async () => {
      const { part, answer, play, app, job, token, desk, states } = await parts();
      const first = await part();
      await play(60, 500, 300);
      await vi.advanceTimersByTimeAsync(1200);
      await answer(first);
      await play(62, 500, 200);
      await app.inject({ method: 'POST', url: `/api/agent/jobs/${job}/done-listening`, headers: auth(token) });
      // after Done: not part of the listen
      desk.say({ type: 'played', events: [note(64, true), note(64, false)] });
      await vi.advanceTimersByTimeAsync(1000);
      const two = await answer(await part());
      expect(two).toMatchObject({ done: true, part: 2, pending: 0 });
      expect(brief(two.notes)).toEqual([[62, 2500, 200]]);
      expect(states()).toEqual(['on', 'off']);
    });

    it('ends the part the tool says is the last when its time is up, as done', async () => {
      const { part, answer, play, states } = await parts();
      const first = await part({ last: true });
      await play(60, 500, 300);
      await vi.advanceTimersByTimeAsync(1200);
      const one = await answer(first);
      expect(one).toMatchObject({ done: true, part: 1, pending: 0 });
      expect(brief(one.notes)).toEqual([[60, 500, 300]]);
      expect(states()).toEqual(['on', 'off']);
    });
  });
});

describe('what was just played', () => {
  it('asks the requester’s studio for its memory of it, and says so when it has none', async () => {
    const { start, tool, s, token, desk, admit, studio } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const { job, token: jobToken } = await start({ project: s.id, text: 'What did I play?' });
    desk.answer = (msg) =>
      msg.type === 'agent-played'
        ? {
            ok: true,
            notes: [
              { tick: 1920, time: 0, pitch: 60, velocity: 90, length: 240, port: 'Keys' },
              { pitch: 'C4' },
              { tick: null, time: 300, pitch: 64, velocity: 70, length: null, port: 'Keys' },
            ],
          }
        : { ok: true };
    const res = await tool(job, jobToken, 'GET', '/played?seconds=10');
    expect(res.json()).toEqual({
      notes: [
        { tick: 1920, time: 0, pitch: 60, velocity: 90, length: 240, port: 'Keys' },
        { tick: null, time: 300, pitch: 64, velocity: 70, length: null, port: 'Keys' },
      ],
    });
    expect(desk.got('agent-played')).toEqual([{ type: 'agent-played', id: expect.any(String), seconds: 10 }]);
    expect(phoneStudio.got('agent-played')).toEqual([]);
    expect((await tool(job, jobToken, 'GET', '/played?seconds=61')).statusCode).toBe(400);
    expect((await tool(job, jobToken, 'GET', '/played?seconds=x')).statusCode).toBe(400);

    // a studio that can't say yet
    desk.answer = (msg) => (msg.type === 'agent-played' ? { ok: false, error: 'No memory' } : { ok: true });
    const none = await tool(job, jobToken, 'GET', '/played?seconds=5');
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ error: 'No memory' });
    desk.answer = (msg) => (msg.type === 'agent-played' ? null : { ok: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const silent = pending(tool(job, jobToken, 'GET', '/played?seconds=5'));
    await until(() => desk.got('agent-played').length === 3);
    await vi.advanceTimersByTimeAsync(3000);
    await until(() => silent.done);
    expect((silent.value as Awaited<ReturnType<typeof tool>>).statusCode).toBe(504);
  });

  it('asks the requester’s studio what Capture would keep, and passes on only regions', async () => {
    const { start, tool, s, token, desk, admit, studio } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const { job, token: jobToken } = await start({ project: s.id, text: 'Keep that' });
    const region = { id: 'rgn_c', name: 'Captured', start: 0, length: 3840, muted: false, notes: [], cc: {} };
    desk.answer = (msg) =>
      msg.type === 'agent-capture'
        ? {
            ok: true,
            ops: [{ op: 'addRegion', track: 'trk_a', region }, { op: 'removeTrack', track: 'trk_a' }, 'nonsense'],
            notes: 3,
            tracks: ['Keys', 7],
            regions: ['Captured'],
          }
        : { ok: true };
    const res = await tool(job, jobToken, 'POST', '/capture', {});
    expect(res.json()).toEqual({
      ops: [{ op: 'addRegion', track: 'trk_a', region }],
      notes: 3,
      tracks: ['Keys'],
      regions: ['Captured'],
    });
    expect(desk.got('agent-capture')).toEqual([{ type: 'agent-capture', id: expect.any(String) }]);
    expect(phoneStudio.got('agent-capture')).toEqual([]);
    // nothing played, and a studio that can't
    desk.answer = (msg) =>
      msg.type === 'agent-capture' ? { ok: true, nothing: 'Nothing was played to keep' } : { ok: true };
    expect((await tool(job, jobToken, 'POST', '/capture', {})).json()).toEqual({
      nothing: 'Nothing was played to keep',
    });
    desk.answer = (msg) => (msg.type === 'agent-capture' ? { ok: false, error: 'No memory' } : { ok: true });
    const none = await tool(job, jobToken, 'POST', '/capture', {});
    expect([none.statusCode, none.json()]).toEqual([409, { error: 'No memory' }]);
  });
});

describe('A/B', () => {
  it('asks the requester’s studio alone to play before and after, and answers once it has', async () => {
    const { start, tool, s, token, desk, admit, studio } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const { job, token: jobToken } = await start({ project: s.id, text: 'Compare' });
    const res = await tool(job, jobToken, 'POST', '/compare', { from: 9, to: 17 });
    expect(res.json()).toEqual({ ok: true });
    expect(desk.got('agent-compare')).toEqual([
      { type: 'agent-compare', id: expect.any(String), job, from: 9, to: 17 },
    ]);
    expect(phoneStudio.got('agent-compare')).toEqual([]);
    expect((await tool(job, jobToken, 'POST', '/compare', { from: 9, to: 9 })).statusCode).toBe(400);
    expect((await tool(job, jobToken, 'POST', '/compare', { from: 0, to: 4 })).statusCode).toBe(400);
    desk.answer = (msg) =>
      msg.type === 'agent-compare' ? { ok: false, error: 'Nothing to compare yet' } : { ok: true };
    const refused = await tool(job, jobToken, 'POST', '/compare', { from: 1, to: 3 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'Nothing to compare yet' });
  });
});

describe('the studio that asked, away a moment', () => {
  it('a tool waits for it to come back (a reload), goes on there, and the job runs on', async () => {
    const { start, tool, s, token, desk, admit, studio, status } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const { job, token: jobToken } = await start({ project: s.id, text: 'Play it' });
    await tool(job, jobToken, 'POST', '/progress', { line: 'Writing the bass' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    desk.close();
    const played = pending(tool(job, jobToken, 'POST', '/transport', { action: 'play' }));
    // the other devices with the song open see why it waits
    await until(() => status(phoneStudio, job)?.line === 'Waiting for the studio that asked to come back');
    await vi.advanceTimersByTimeAsync(5000);
    expect(played.done).toBe(false);

    // the page reloaded: the same device's studio, the song open again
    const back = studio(token, s.id, 'desk');
    await until(() => played.done);
    expect((played.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({ ok: true });
    expect(back.got('transport')).toHaveLength(1);
    expect(status(phoneStudio, job)).toMatchObject({ state: 'running', line: 'Writing the bass' });
    // and its changes go there
    const ops = [{ op: 'setProject', patch: { title: 'After the reload' } }];
    expect((await tool(job, jobToken, 'POST', '/ops', { ops, label: 'Title', batch: 'b1' })).json()).toMatchObject({
      ok: true,
    });
    expect(back.got('agent-ops')).toHaveLength(1);
  });

  it('a change waits a moment for it (a reload), then is saved here; after that moment nothing waits', async () => {
    const { start, tool, s, token, desk, admit, studio, status, services } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const { job, token: jobToken } = await start({ project: s.id, text: 'Change it' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    desk.close();
    const waiting = () => status(phoneStudio, job)?.line === 'Waiting for the studio that asked to come back';
    const ops = [{ op: 'setProject', patch: { title: 'Later' } }];
    const first = pending(tool(job, jobToken, 'POST', '/ops', { ops, label: 'Title', batch: 'b1' }));
    await until(waiting);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(first.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => first.done);
    const saved = first.value as Awaited<ReturnType<typeof tool>>;
    expect(saved.statusCode).toBe(200);
    expect(services.store.get(s.id)?.title).toBe('Later');
    // the moment's over: the next change is saved at once, and what needs the studio says it's away
    const next = await tool(job, jobToken, 'POST', '/ops', {
      ops: [{ op: 'setProject', patch: { title: 'Later still' } }],
      label: 'Title',
      batch: 'b2',
    });
    expect(next.statusCode).toBe(200);
    expect(services.store.get(s.id)?.title).toBe('Later still');
    const play = await tool(job, jobToken, 'POST', '/transport', { action: 'play' });
    expect(play.statusCode).toBe(409);
    expect(play.json()).toMatchObject({ reason: 'away', error: expect.stringContaining('still land') });
  });

  it('isn’t waited for when its page was hidden as it went: changes are saved here, once each, for it to pick up', async () => {
    const { start, tool, s, token, desk, admit, studio, app, run, status, services, save } = await setup();
    const phone = await admit(token);
    // (the studio saved it once already)
    await save(services.store.get(s.id) as Parameters<typeof save>[0]);
    const R = (services.store.get(s.id) as { revision: number }).revision;
    const { job, token: jobToken } = await start({ project: s.id, text: 'Brighter chorus' });
    const before = (services.store.get(s.id) as { revision: number }).revision;
    // the phone is switched to another app: its page says it's hidden, then its connection goes
    desk.say({
      type: 'state',
      state: {
        project: s.id,
        revision: R,
        tick: 960,
        position: '1.2.1',
        selection: { track: null, regions: ['rgn_a'], notes: 0 },
        hidden: true,
      },
    });
    desk.close();

    const title = (t: string) => [{ op: 'setProject', patch: { title: t } }];
    const one = await tool(job, jobToken, 'POST', '/ops', { ops: title('One'), label: 'Chorus', batch: 'b1' });
    expect(one.json()).toEqual({ ok: true, revision: before + 1 });
    // the same batch again (its answer lost) isn't applied twice
    expect(
      (await tool(job, jobToken, 'POST', '/ops', { ops: title('One'), label: 'Chorus', batch: 'b1' })).json(),
    ).toEqual({
      ok: true,
      revision: before + 1,
    });
    const two = await tool(job, jobToken, 'POST', '/ops', { ops: title('Two'), label: 'Chorus lift', batch: 'b2' });
    expect(two.json()).toEqual({ ok: true, revision: before + 2 });
    expect(services.store.get(s.id)?.title).toBe('Two');
    expect(services.store.history(s.id)[0]).toMatchObject({ author: 'Agent' });
    // the song they were made on is kept (a studio that reloads reads it, for its step's Undo)
    expect(services.store.revision(s.id, before)?.title).toBe('Song');

    // what the studio picks up when it's back: the batches after its revision, for its device alone
    const away = async (from: number, as = token) =>
      (await app.inject({ method: 'GET', url: `/api/agent/away/${s.id}?from=${from}`, headers: auth(as) })).json().away;
    // (with the song as the host has it with them, read at the same time)
    expect(await away(before)).toEqual({
      job,
      label: 'Chorus lift',
      running: true,
      base: before,
      head: before + 2,
      batches: [{ batch: 'b1' }, { batch: 'b2' }],
      song: services.store.get(s.id),
    });
    expect(await away(before + 1)).toMatchObject({
      base: before + 1,
      batches: [{ batch: 'b2' }],
      song: { title: 'Two', revision: before + 2 },
    });
    // from before the run (the studio's save got here, its answer lost), all of it from the run's first
    expect(await away(before - 1)).toMatchObject({ base: before, batches: [{ batch: 'b1' }, { batch: 'b2' }] });
    expect(await away(before + 2)).toBeNull();
    expect(await away(before + 7)).toBeNull();
    expect(await away(before, phone.token)).toBeNull();
    expect(
      (await app.inject({ method: 'GET', url: `/api/agent/away/${s.id}?from=x`, headers: auth(token) })).statusCode,
    ).toBe(400);

    // what needs the studio itself says at once that it's away, and that changes still land
    const refusals = await Promise.all([
      tool(job, jobToken, 'POST', '/transport', { action: 'play' }),
      tool(job, jobToken, 'POST', '/audition', { events: [[0, 0x90, 60, 100]] }),
      tool(job, jobToken, 'POST', '/listen', { maxMs: 1000, quietMs: 500 }),
      tool(job, jobToken, 'GET', '/played?seconds=5'),
      tool(job, jobToken, 'POST', '/compare', { from: 1, to: 3 }),
      tool(job, jobToken, 'GET', '/commands'),
    ]);
    for (const r of refusals) {
      expect(r.statusCode, r.body).toBe(409);
      expect(r.json()).toEqual({ reason: 'away', error: BACKGROUND });
    }
    // the studio's meters too, and that says where levels are to be had without it
    const meters = await tool(job, jobToken, 'POST', '/measure', { what: 'meters' });
    expect([meters.statusCode, meters.json()]).toEqual([409, { reason: 'away', error: METERS_AWAY }]);
    expect(METERS_AWAY).toContain('measure the mix or the tracks instead');
    // what it showed as it went, the song as saved, and a version of it, all still answer
    expect((await tool(job, jobToken, 'GET', '/state')).json()).toMatchObject({
      away: true,
      playhead: 960,
      playing: false,
      selection: { regions: ['rgn_a'] },
      cycle: { on: false },
    });
    expect((await tool(job, jobToken, 'GET', '/song')).json()).toMatchObject({ title: 'Two' });
    expect((await tool(job, jobToken, 'POST', '/version', { name: 'Lifted' })).json()).toEqual({
      ok: true,
      revision: before + 2,
    });
    expect(services.store.history(s.id)[0]).toMatchObject({ revision: before + 2, author: 'Agent: Lifted' });

    // it comes back as it was (an open page whose network returned): the next change waits for it to
    // pick up what was saved here, then goes to it
    const back = studio(token, s.id, 'desk');
    back.say({
      type: 'state',
      state: { project: s.id, revision: R, tick: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    const three = pending(tool(job, jobToken, 'POST', '/ops', { ops: title('Three'), label: 'Chorus', batch: 'b3' }));
    await settle();
    expect(three.done).toBe(false);
    expect(back.got('agent-ops')).toEqual([]);
    back.say({
      type: 'state',
      state: { project: s.id, revision: before + 2, tick: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    await waitFor(() => three.done);
    expect(back.got('agent-ops').map((m) => m.batch)).toEqual(['b3']);
    expect(services.store.get(s.id)?.title).toBe('Two');

    // the turn ends: the run is still there to pick up, with the job's label
    await tool(job, jobToken, 'POST', '/finish', { label: 'Brighter chorus', reply: 'The chorus lifts now.' });
    run.say({ type: 'agent-done', job });
    await waitFor(() => status(back, job)?.state === 'done');
    expect(await away(before)).toMatchObject({ label: 'Brighter chorus', running: false, head: before + 2 });
  });

  it('a hidden page that stops answering is away: its change is saved here after a few seconds, and later ones at once', async () => {
    const { start, tool, s, desk, services } = await setup();
    const { job, token: jobToken } = await start({ project: s.id, text: 'Change it' });
    const R = (services.store.get(s.id) as { revision: number }).revision;
    // its connection is still open, but its browser froze the page
    desk.say({
      type: 'state',
      state: { project: s.id, revision: R, tick: 0, selection: { track: null, regions: [], notes: 0 }, hidden: true },
    });
    desk.answer = (msg) => (msg.type === 'agent-ops' || msg.type === 'agent-flush' ? null : { ok: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const title = (t: string) => [{ op: 'setProject', patch: { title: t } }];
    const one = pending(tool(job, jobToken, 'POST', '/ops', { ops: title('One'), label: 'Title', batch: 'b1' }));
    await until(() => desk.got('agent-ops').length === 1);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(one.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => one.done);
    expect((one.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({ ok: true, revision: R + 1 });
    expect(services.store.get(s.id)?.title).toBe('One');
    const two = await tool(job, jobToken, 'POST', '/ops', { ops: title('Two'), label: 'Title', batch: 'b2' });
    expect(two.json()).toEqual({ ok: true, revision: R + 2 });
    expect(desk.got('agent-ops')).toHaveLength(1);
    expect((await tool(job, jobToken, 'POST', '/transport', { action: 'play' })).json()).toMatchObject({
      reason: 'away',
    });

    // in view again, and caught up: changes go to it again
    desk.answer = () => ({ ok: true, revision: R + 2 });
    desk.say({
      type: 'state',
      state: { project: s.id, revision: R + 2, tick: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    const three = await tool(job, jobToken, 'POST', '/ops', { ops: title('Three'), label: 'Title', batch: 'b3' });
    expect(three.json()).toEqual({ ok: true, revision: R + 2 });
    expect(desk.got('agent-ops').map((m) => m.batch)).toEqual(['b1', 'b3']);
  });

  it('a change sent as it goes hears so at once: to read the song before making it again', async () => {
    const { start, tool, s, desk } = await setup();
    const { job, token: jobToken } = await start({ project: s.id, text: 'Change it' });
    // (it never answers this one)
    desk.answer = (msg) => (msg.type === 'agent-ops' ? null : { ok: true, revision: 0 });
    const ops = [{ op: 'setProject', patch: { title: 'Lost?' } }];
    const sent = pending(tool(job, jobToken, 'POST', '/ops', { ops, label: 'Title', batch: 'b1' }));
    await waitFor(() => desk.got('agent-ops').length === 1);
    desk.close();
    await waitFor(() => sent.done, 1000);
    const went = sent.value as Awaited<ReturnType<typeof tool>>;
    expect(went.statusCode).toBe(409);
    expect(went.json()).toMatchObject({ reason: 'away', error: expect.stringContaining('read the song again') });
  });

  it('reading the song waits for it too, and reads it as saved here if it doesn’t come back', async () => {
    const { start, tool, s, token, desk, admit, studio, status } = await setup();
    const phone = await admit(token);
    const phoneStudio = studio(phone.token, s.id, 'phone');
    const { job, token: jobToken } = await start({ project: s.id, text: 'What key is it in?' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    desk.close();
    const read = pending(tool(job, jobToken, 'GET', '/song'));
    await until(() => status(phoneStudio, job)?.line === 'Waiting for the studio that asked to come back');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read.done).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    await until(() => read.done);
    const song = read.value as Awaited<ReturnType<typeof tool>>;
    expect([song.statusCode, song.json().id]).toEqual([200, s.id]);
  });

  it('keeps the revision a studio that’s back picks up, for a reload of it to read', async () => {
    const { start, tool, s, token, desk, studio, services, save } = await setup();
    await save(services.store.get(s.id) as Parameters<typeof save>[0]);
    const { job, token: jobToken } = await start({ project: s.id, text: 'Change it' });
    const before = (services.store.get(s.id) as { revision: number }).revision;
    desk.say({
      type: 'state',
      state: {
        project: s.id,
        revision: before,
        tick: 0,
        selection: { track: null, regions: [], notes: 0 },
        hidden: true,
      },
    });
    desk.close();
    const title = (t: string) => [{ op: 'setProject', patch: { title: t } }];
    await tool(job, jobToken, 'POST', '/ops', { ops: title('One'), label: 'Title', batch: 'b1' });
    await tool(job, jobToken, 'POST', '/ops', { ops: title('Two'), label: 'Title', batch: 'b2' });
    // the run's first revision is kept; the ones after it aren't, one by one
    expect(services.store.revision(s.id, before)).not.toBeNull();
    expect(services.store.revision(s.id, before + 2)).toBeNull();
    // back, it picks the run up: the revision it's at now is kept
    const back = studio(token, s.id, 'desk');
    back.say({
      type: 'state',
      state: { project: s.id, revision: before + 2, tick: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    await settle();
    expect(services.store.revision(s.id, before + 2)?.title).toBe('Two');
    // one it says it's at after the agent has saved again (it fetched the run, then the next came) too
    back.say({
      type: 'state',
      state: {
        project: s.id,
        revision: before + 2,
        tick: 0,
        selection: { track: null, regions: [], notes: 0 },
        hidden: true,
      },
    });
    back.close();
    await tool(job, jobToken, 'POST', '/ops', { ops: title('Three'), label: 'Title', batch: 'b3' });
    await tool(job, jobToken, 'POST', '/ops', { ops: title('Four'), label: 'Title', batch: 'b4' });
    const again = studio(token, s.id, 'desk');
    again.say({
      type: 'state',
      state: { project: s.id, revision: before + 3, tick: 0, selection: { track: null, regions: [], notes: 0 } },
    });
    await settle();
    expect(services.store.revision(s.id, before + 3)?.title).toBe('Three');
  });

  it('holds no songs once its studio has caught up with the run, nor once the job has ended', async () => {
    const { start, tool, run, s, token, desk, studio, services, save } = await setup();
    await save(services.store.get(s.id) as Parameters<typeof save>[0]);
    const { job, token: jobToken } = await start({ project: s.id, text: 'Change it' });
    const before = (services.store.get(s.id) as { revision: number }).revision;
    const at = (revision: number, hidden = false) => ({
      type: 'state',
      state: { project: s.id, revision, tick: 0, selection: { track: null, regions: [], notes: 0 }, hidden },
    });
    const held = () => services.jobs.get(job)?.away?.recent.length;
    desk.say(at(before, true));
    desk.close();
    const title = (t: string) => [{ op: 'setProject', patch: { title: t } }];
    await tool(job, jobToken, 'POST', '/ops', { ops: title('One'), label: 'Title', batch: 'b1' });
    await tool(job, jobToken, 'POST', '/ops', { ops: title('Two'), label: 'Title', batch: 'b2' });
    expect(held()).toBe(2);
    // back, it picks the run up to its head: none of its songs are needed any more
    const back = studio(token, s.id, 'desk');
    back.say(at(before + 2));
    await settle();
    expect(services.store.revision(s.id, before + 2)?.title).toBe('Two');
    expect(held()).toBe(0);
    // away again, the agent saves twice more, and the job ends before the studio is back
    back.say(at(before + 2, true));
    back.close();
    await tool(job, jobToken, 'POST', '/ops', { ops: title('Three'), label: 'Title', batch: 'b3' });
    await tool(job, jobToken, 'POST', '/ops', { ops: title('Four'), label: 'Title', batch: 'b4' });
    expect(held()).toBe(2);
    await tool(job, jobToken, 'POST', '/finish', { label: 'Titles', reply: 'Retitled.' });
    run.say({ type: 'agent-done', job });
    await waitFor(() => services.jobs.get(job)?.view.state === 'done');
    expect(held()).toBe(0);
    // the run's head, said after the job ended, is still kept: it's the song as it is
    expect(services.store.revision(s.id, before + 4)).toBeNull();
    const again = studio(token, s.id, 'desk');
    again.say(at(before + 4));
    await settle();
    expect(services.store.revision(s.id, before + 4)?.title).toBe('Four');
  });

  it('a page back in view as its change runs out of time isn’t taken as frozen: the next goes to it', async () => {
    const { start, tool, s, desk, services } = await setup();
    const { job, token: jobToken } = await start({ project: s.id, text: 'Change it' });
    const R = (services.store.get(s.id) as { revision: number }).revision;
    const shown = (revision: number, hidden: boolean) =>
      desk.say({
        type: 'state',
        state: { project: s.id, revision, tick: 0, selection: { track: null, regions: [], notes: 0 }, hidden },
      });
    shown(R, true);
    desk.answer = (msg) => (msg.type === 'agent-ops' ? null : { ok: true, revision: R });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const title = (t: string) => [{ op: 'setProject', patch: { title: t } }];
    const one = pending(tool(job, jobToken, 'POST', '/ops', { ops: title('One'), label: 'Title', batch: 'b1' }));
    await until(() => desk.got('agent-ops').length === 1);
    await vi.advanceTimersByTimeAsync(7_000);
    // the user is back: the page says so just before the change it was sent runs out of time
    shown(R, false);
    await vi.advanceTimersByTimeAsync(1_000);
    await until(() => one.done);
    expect((one.value as Awaited<ReturnType<typeof tool>>).json()).toEqual({ ok: true, revision: R + 1 });
    // it's there, before it says anything more
    desk.answer = () => ({ ok: true, revision: R + 1 });
    expect((await tool(job, jobToken, 'POST', '/transport', { action: 'stop' })).json()).toEqual({ ok: true });
    // it picks up what was saved here: the next change goes to it
    shown(R + 1, false);
    const two = await tool(job, jobToken, 'POST', '/ops', { ops: title('Two'), label: 'Title', batch: 'b2' });
    expect(two.json()).toEqual({ ok: true, revision: R + 1 });
    expect(desk.got('agent-ops').map((m) => m.batch)).toEqual(['b1', 'b2']);
  });
});

describe('the host’s time', () => {
  it('comes with each status and with the song’s conversation, for the studio to count a job’s time by', async () => {
    const { app, start, s, token, desk } = await setup();
    const before = Date.now();
    const { job } = await start({ project: s.id, text: 'Lift the chorus' });
    await waitFor(() => desk.got('agent-status').length > 0);
    for (const m of desk.got('agent-status')) {
      expect(m.now).toBeGreaterThanOrEqual(before);
      expect(m.now).toBeLessThanOrEqual(Date.now());
      expect(m.now).toBeGreaterThanOrEqual((m.job as Msg).started as number);
    }
    const r = (await app.inject({ method: 'GET', url: `/api/agent/threads/${s.id}`, headers: auth(token) })).json() as {
      now: number;
      job: Msg | null;
    };
    expect(r.job?.id).toBe(job);
    expect(r.now).toBeGreaterThanOrEqual(r.job?.started as number);
    expect(r.now).toBeLessThanOrEqual(Date.now());
  });
});
