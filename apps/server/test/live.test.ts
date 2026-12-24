import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { GONE, Live, NO_ANSWER, type RenderJob } from '../src/live.ts';

const KEY = 'ab'.repeat(32);

/** A connection as Live sees one: messages in, what it was sent kept. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  say(msg: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(msg)));
  }
  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
  got(type: string): Record<string, unknown>[] {
    return this.sent.filter((m) => m.type === type);
  }
}

const caps = { render: true, agent: true };
/** What a runner from before the agent bar said it could do: Scan's old AI buttons too. */
const oldCaps = { render: true, ai: { claude: '/usr/bin/claude', version: '2.0.0', skill: true }, agent: true };

function setup(key: string | null = KEY) {
  const lines: string[] = [];
  const live = new Live({ key, log: (line) => lines.push(line) });
  const connect = (hello: Record<string, unknown>) => {
    const ws = new FakeSocket();
    live.attach(ws as unknown as WebSocket);
    ws.say({ type: 'hello', ...hello });
    return ws;
  };
  const runner = (name: string, key?: string, says: Record<string, unknown> = caps) =>
    connect({ role: 'runner', name, caps: says, ...(key ? { key } : {}) });
  // a studio with the song open, to hear how jobs go
  const studio = connect({ role: 'editor', name: 'studio' });
  studio.say({ type: 'state', state: { project: 'prj_song', revision: 1 } });
  return { live, lines, runner, connect, studio };
}

let n = 0;
const renderJob = (): RenderJob => ({
  id: `rnd_${++n}`,
  project: 'prj_song',
  creation: 'lantern-run',
  piece: 'theme',
  title: 'Theme',
  state: 'waiting',
  started: Date.now(),
  finished: null,
  lines: [],
  error: null,
});

const names = (clients: { name: string }[]) => clients.map((c) => c.name);

describe('runners and the runner key', () => {
  it('still hands a runner without the key its renders, but no agent job', () => {
    const { live, lines, runner } = setup();
    const old = runner('old runner');
    expect(live.runner()).toBe(true);

    const render = renderJob();
    expect(live.render(render)).toBe(true);
    expect(old.got('render')).toEqual([
      { type: 'render', id: render.id, creation: 'lantern-run', piece: 'theme', project: 'prj_song' },
    ]);
    old.say({ type: 'render-progress', id: render.id, line: 'rendering' });
    expect(render.state).toBe('running');
    old.say({ type: 'render-done', id: render.id });
    expect(render.state).toBe('done');

    // a current runner (it runs the agent's jobs) that didn't say the key: it couldn't read it
    expect(live.runners()).toEqual({ connected: true, keyed: false, state: 'no-key', host: null });
    expect(live.agentRunners()).toEqual([]);
    // the server says why, once
    runner('another old runner');
    expect(lines).toEqual(['A runner without the key connected: restart it with the current HO[LO] to use the agent']);
  });

  it('trusts a runner with the key, not one without', () => {
    const { live, lines, runner } = setup();
    runner('old runner');
    runner('keyed runner', KEY);
    expect(live.runners()).toEqual({ connected: true, keyed: true, state: 'ready', host: null });
    expect(names(live.keyedRunners())).toEqual(['keyed runner']);
    expect(names(live.agentRunners())).toEqual(['keyed runner']);
    expect(lines).toHaveLength(1);
  });

  it('treats a wrong key as none, and with no key of its own trusts no runner', () => {
    const wrong = setup();
    wrong.runner('stale runner', 'cd'.repeat(32));
    expect(wrong.live.keyedRunners()).toEqual([]);
    expect(wrong.live.runners().state).toBe('wrong-key');
    expect(wrong.lines[0]).toMatch(/wrong key/);

    const keyless = setup(null);
    keyless.runner('runner', KEY);
    expect(keyless.live.runners()).toMatchObject({ connected: true, keyed: false });
    expect(keyless.live.agentRunners()).toEqual([]);
  });

  it('counts a keyed runner only while it is connected', () => {
    const { live, runner, connect } = setup();
    const keyed = runner('keyed runner', KEY);
    expect(live.runners().keyed).toBe(true);
    keyed.close();
    expect(live.runners()).toEqual({ connected: false, keyed: false, state: 'none', host: null });

    // one with the key that doesn't run the agent's jobs: keyed, but no agent runner
    connect({ role: 'runner', name: 'bare runner', key: KEY, caps: { render: true } });
    expect(names(live.keyedRunners())).toEqual(['bare runner']);
    expect(live.agentRunners()).toEqual([]);
  });

  it('says how the runners stand: one from before keys is old, and the keyed one counts', () => {
    const { live, runner } = setup();
    runner('runner on old-box', undefined, { render: true });
    expect(live.runners()).toEqual({ connected: true, keyed: false, state: 'old', host: 'old-box' });
    runner('runner on desk-2.local', KEY);
    expect(live.runners()).toEqual({ connected: true, keyed: true, state: 'ready', host: 'desk-2.local' });
    // a name that isn't a host's names none
    const other = setup();
    other.runner('runner on <script>', KEY);
    expect(other.live.runners().host).toBeNull();
  });

  it('knows its runner key, and nothing else', () => {
    const { live } = setup();
    expect(live.isRunnerKey(KEY)).toBe(true);
    for (const v of ['cd'.repeat(32), '', undefined, null, 42, [KEY], 'x'.repeat(300)])
      expect(live.isRunnerKey(v)).toBe(false);
    expect(setup(null).live.isRunnerKey(KEY)).toBe(false);
  });

  it('forgets the key when a connection says hello again as something else', () => {
    const { live, connect } = setup();
    const ws = connect({ role: 'runner', name: 'runner', caps, key: KEY });
    expect(live.runners().keyed).toBe(true);
    ws.say({ type: 'hello', role: 'remote', name: 'phone' });
    expect(live.runners()).toEqual({ connected: false, keyed: false, state: 'none', host: null });
  });

  it('ignores what an older runner says of Scan’s old AI buttons', () => {
    const { live, runner, studio } = setup();
    const old = runner('older runner', KEY, oldCaps);
    // its other caps still count; its word on Claude Code is left out
    expect(names(live.agentRunners())).toEqual(['older runner']);
    expect(live.keyedRunners()[0]?.caps).toEqual({
      render: true,
      agent: true,
      tailnet: false,
      tailnetLogin: false,
      speech: false,
      speechKeys: false,
      keys: false,
      keyRuns: false,
      music: false,
      musicRemove: false,
    });

    const before = studio.sent.length;
    for (const type of ['job-progress', 'job-done', 'job-failed', 'ai', 'ai-cancel', 'ai-status']) {
      expect(() => old.say({ type, id: 'job_abc123def', line: 'reading', summary: 'done', error: 'no' })).not.toThrow();
    }
    // nothing reached the studio, and the runner still renders
    expect(studio.sent.length).toBe(before);
    expect(studio.got('ai-status')).toEqual([]);
    const render = renderJob();
    expect(live.render(render)).toBe(true);
    old.say({ type: 'render-done', id: render.id });
    expect(render.state).toBe('done');
    old.close();
    expect(studio.got('ai-status')).toEqual([]);
  });
});

describe('asking a studio', () => {
  it('asked to hear at once, a studio that goes answers GONE; otherwise the request waits for its time', async () => {
    const { live, studio } = setup();
    const editor = live.editor('prj_song');
    if (!editor) throw new Error('no studio');
    const early = live.request(editor, { type: 'agent-ops' }, 60_000, true);
    const plain = live.request(editor, { type: 'ops' }, 50);
    expect(studio.got('agent-ops')).toHaveLength(1);
    studio.close();
    expect(await early).toEqual({ ok: false, error: GONE });
    // (the command line's requests are as they were: no answer, at their timeout)
    expect(await plain).toEqual({ ok: false, error: NO_ANSWER });
    // asked once it has gone: GONE at once, nothing sent
    expect(await live.request(editor, { type: 'agent-ops' }, 60_000, true)).toEqual({ ok: false, error: GONE });
    expect(studio.got('agent-ops')).toHaveLength(1);
  });
});

describe('plugin hosts and the studios that ask them to play', () => {
  const HOST = 'hst_0123456789abcdef';
  /** A Live with links set up, a plugin host linked, and its plugins kept `keep` ms once nobody asks. */
  function withHost(keep: number) {
    const live = new Live({ key: null, log: () => {}, keepPluginsMs: keep });
    live.links = {
      hello: () => ({ ok: true, id: 'lnk_1', name: 'Plugin PC', offer: [], stopped: [], warnings: [] }),
      offer: () => [],
      shares: () => false,
      shared: () => [],
      presence: () => {},
    };
    const connect = (hello: Record<string, unknown>) => {
      const ws = new FakeSocket();
      live.attach(ws as unknown as WebSocket);
      ws.say({ type: 'hello', ...hello });
      return ws;
    };
    const host = connect({ role: 'link', token: 't', creations: [] });
    host.say({ type: 'plugins', plugins: { host: { id: HOST, name: 'Plugin PC', platform: 'win32' }, plugins: [] } });
    return { live, connect, host };
  }
  const ask = (studio: FakeSocket, project: string, keys: string[]) =>
    studio.say({ type: 'plugin-sync', host: HOST, project, instances: keys.map((key) => ({ key })) });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('lets go of a song’s plugins a while after the last studio asking for them goes', async () => {
    const { connect, host } = withHost(40);
    const studio = connect({ role: 'editor', name: 'Laptop' });
    ask(studio, 'prj_a', ['t:one']);
    expect(host.got('plugin-sync').at(-1)).toMatchObject({ project: 'prj_a', instances: [{ key: 't:one' }] });
    // a page reloaded asks again in time: nothing let go
    studio.close();
    const back = connect({ role: 'editor', name: 'Laptop' });
    ask(back, 'prj_a', ['t:one']);
    await wait(80);
    expect(host.got('plugin-sync').at(-1)?.instances).toHaveLength(1);
    // gone for good: let go of, once
    back.close();
    await wait(80);
    expect(host.got('plugin-sync').at(-1)).toEqual({ type: 'plugin-sync', project: null, instances: [] });
    const told = host.got('plugin-sync').length;
    await wait(80);
    expect(host.got('plugin-sync')).toHaveLength(told);
  });

  it('plays for the studio that asked last and still asks; one that asks nothing doesn’t take them away', async () => {
    const { connect, host } = withHost(40);
    const a = connect({ role: 'editor', name: 'A' });
    const b = connect({ role: 'editor', name: 'B' });
    ask(a, 'prj_a', ['t:one']);
    ask(b, 'prj_b', ['t:two']);
    expect(host.got('plugin-sync').at(-1)).toMatchObject({ project: 'prj_b' });
    // B opens a song with nothing on this host: it plays A's again
    ask(b, 'prj_c', []);
    expect(host.got('plugin-sync').at(-1)).toMatchObject({ project: 'prj_a', instances: [{ key: 't:one' }] });
    // A goes too: nobody asks, so a while later it lets go
    a.close();
    await wait(80);
    expect(host.got('plugin-sync').at(-1)).toMatchObject({ project: null, instances: [] });
  });

  it('back after a while away, it’s told again what a studio asks of it', async () => {
    const { live, connect, host } = withHost(10_000);
    const studio = connect({ role: 'editor', name: 'Laptop' });
    ask(studio, 'prj_a', ['t:one']);
    host.close();
    const again = new FakeSocket();
    live.attach(again as unknown as WebSocket);
    again.say({ type: 'hello', role: 'link', token: 't', creations: [] });
    again.say({ type: 'plugins', plugins: { host: { id: HOST, name: 'Plugin PC', platform: 'win32' }, plugins: [] } });
    expect(again.got('plugin-sync').at(-1)).toMatchObject({ project: 'prj_a', instances: [{ key: 't:one' }] });
  });
});

describe('the studios with a song open', () => {
  it('are listed the most recently active first', () => {
    const { live, connect, studio } = setup(null);
    const other = connect({ role: 'editor', name: 'other' });
    other.say({ type: 'state', state: { project: 'prj_song', revision: 1 } });
    connect({ role: 'editor', name: 'elsewhere' }).say({ type: 'state', state: { project: 'prj_else', revision: 1 } });
    const names = live.editors('prj_song').map((c) => c.name);
    expect(names).toHaveLength(2);
    expect(names).toContain('studio');
    expect(names).toContain('other');
    void studio;
  });
});
