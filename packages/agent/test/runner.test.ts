import { existsSync, mkdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeHarness } from '../src/harness/claude.ts';
import type { Harness, HarnessEvent, HarnessId, HarnessInfo, Job, RunEvent } from '../src/harness/types.ts';
import type { HarnessLimits } from '../src/limits.ts';
import { parseRun, readInstructions, startAgentRunner, withoutInstructions } from '../src/runner.ts';
import { fakeBinary, REPO, recorded, replay, type Sandbox, sandbox, until } from './fakes.ts';

const TOKEN = 'runner-test-token-abcdefghijklmnopqrstuvwxyz0123';
const SECRET_WORDS = 'SECRET-REQUEST-WORDS';

let s: Sandbox;
afterEach(() => s?.cleanup());

/** A harness whose runs the test drives by hand. */
function stub(
  id: HarnessId,
  o: {
    delayInfo?: number;
    missing?: boolean;
    limits?: () => { limits: HarnessLimits | null; plan?: string } | null;
  } = {},
) {
  const runs: { job: Job; on: (e: RunEvent) => void; finish: () => void; cancelled: boolean }[] = [];
  const logins: ((e: HarnessEvent) => void)[] = [];
  const codes: string[] = [];
  let infoCalls = 0;
  let rechecks = 0;
  let installed = !o.missing;
  const h: Harness = {
    id,
    name: { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', antigravity: 'Antigravity' }[id],
    detect: async () => ({ path: `/bin/${id}`, prefix: [] }),
    async info(): Promise<HarnessInfo> {
      infoCalls++;
      if (o.delayInfo) await new Promise((ok) => setTimeout(ok, o.delayInfo));
      if (!installed) return { id, name: h.name, found: false, sealed: false, installer: `install ${id}` };
      return { id, name: h.name, found: true, sealed: true, version: `1.${infoCalls}` };
    },
    authStatus: async () => ({ signedIn: false }),
    login(on) {
      logins.push(on);
      on({ state: 'running', url: 'https://example.com/login', ask: 'code' });
      // the user hasn't finished signing in yet
      return new Promise<void>(() => undefined);
    },
    loginCode(code) {
      if (!logins.length) return false;
      codes.push(code);
      return true;
    },
    checkUpdate: async () => null,
    async update(onLine) {
      onLine('updating…');
    },
    async install(onLine) {
      if (installed) throw new Error(`${h.name} is installed already`);
      onLine('downloading…');
      installed = true;
    },
    recheck() {
      rechecks++;
    },
    limits: async () => o.limits?.() ?? null,
    models: async () => [],
    efforts: async () => [],
    run(job, on) {
      let finish: () => void = () => undefined;
      const done = new Promise<void>((ok) => {
        finish = ok;
      });
      const r = { job, on, finish, cancelled: false };
      runs.push(r);
      return {
        done,
        cancel() {
          r.cancelled = true;
          finish();
        },
      };
    },
  };
  return { h, runs, codes, infoCalls: () => infoCalls, rechecks: () => rechecks };
}

type Limits = () => { limits: HarnessLimits | null; plan?: string } | null;

function runner(
  over: {
    delayInfo?: number;
    missing?: HarnessId[];
    codexLimits?: Limits;
    env?: Record<string, string>;
    base?: string;
  } = {},
) {
  const sent: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const claude = stub('claude', { ...over, missing: over.missing?.includes('claude') });
  const codex = stub('codex', {
    ...over,
    missing: over.missing?.includes('codex'),
    ...(over.codexLimits ? { limits: over.codexLimits } : {}),
  });
  const cursor = stub('cursor', { ...over, missing: over.missing?.includes('cursor') });
  const antigravity = stub('antigravity', { ...over, missing: over.missing?.includes('antigravity') });
  const r = startAgentRunner({
    base: over.base ?? 'http://127.0.0.1:47998',
    send: (m) => sent.push(m),
    repo: REPO,
    log: (l) => logs.push(l),
    harnesses: { claude: claude.h, codex: codex.h, cursor: cursor.h, antigravity: antigravity.h },
    root: s.root,
    env: { ...s.env, ...over.env },
    keysFile: join(s.dir, 'holo', 'agent-keys.json'),
    middleC: async () => 'C4',
    host: 'studio-host',
  });
  return { r, sent, logs, claude, codex, cursor, antigravity };
}

const run = (n: number, over: Record<string, unknown> = {}) => ({
  type: 'agent-run',
  job: `agj_00000000000${n}`,
  thread: `agt_00000000000${n}`,
  harness: 'claude',
  model: 'haiku',
  effort: 'low',
  prompt: `${SECRET_WORDS} ${n}`,
  token: TOKEN,
  workspace: `agt_00000000000${n}`,
  base: 'http://elsewhere.example:1',
  ...over,
});

describe('the agent runner', () => {
  it('says once, by name only, that the keys in its own environment aren’t passed on', () => {
    s = sandbox();
    const { logs } = runner({
      env: { ANTHROPIC_API_KEY: 'sk-ant-in-a-dotenv', CODEX_API_KEY: 'sk-codex-in-a-dotenv' },
    });
    expect(logs.filter((l) => l.includes('not passed on'))).toEqual([
      'ANTHROPIC_API_KEY, CODEX_API_KEY are set here, and not passed on: a harness runs on its own sign-in',
    ]);
    expect(logs.join('\n')).not.toContain('in-a-dotenv');
    expect(runner().logs.some((l) => l.includes('not passed on'))).toBe(false);
  });

  it('keeps an API key added from Settings › Agent, says only its end, and refuses what it can’t keep', async () => {
    s = sandbox();
    const key = ['sk-ant-api03', 'k'.repeat(24), 'Qx4F'].join('-');
    const { r, sent, logs } = runner();
    expect(r.caps).toEqual({ agent: true, keys: true, keyRuns: true });
    r.handle({ type: 'agent-on' });
    await until(() => sent.length > 0);
    const said = (kind: string) => sent.filter((m) => m.type === 'agent-harness' && m.kind === kind);
    const lists = () => sent.filter((m) => m.type === 'harnesses') as { list: HarnessInfo[] }[];
    expect(r.handle({ type: 'agent-key', harness: 'claude', key: ` ${key}\n` })).toBe(true);
    expect(said('key').at(-1)).toEqual({ type: 'agent-harness', harness: 'claude', kind: 'key', state: 'done' });
    // the list said again, with the key's last four characters and nothing else of it
    expect(
      lists()
        .at(-1)
        ?.list.find((h) => h.id === 'claude')?.key,
    ).toEqual({ ends: 'Qx4F' });
    expect(
      lists()
        .at(-1)
        ?.list.find((h) => h.id === 'codex')?.key,
    ).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain(key.slice(8, 30));
    expect(logs.join('\n')).not.toContain(key.slice(8, 30));
    expect(logs).toContain('An API key was added for Claude Code');
    if (process.platform !== 'win32') expect(statSync(join(s.dir, 'holo', 'agent-keys.json')).mode & 0o777).toBe(0o600);
    // what isn't kept: Cursor's (it takes none), a key that isn't one
    r.handle({ type: 'agent-key', harness: 'cursor', key });
    expect(said('key').at(-1)).toMatchObject({
      harness: 'cursor',
      state: 'failed',
      error: 'Cursor takes no API key: it runs on its own plan',
    });
    r.handle({ type: 'agent-key', harness: 'codex', key: 42 });
    expect(said('key').at(-1)).toMatchObject({ harness: 'codex', state: 'failed', error: 'That isn’t an API key' });
    r.handle({ type: 'agent-key', harness: 'codex', key });
    expect(said('key').at(-1)).toMatchObject({
      harness: 'codex',
      state: 'failed',
      error: 'That doesn’t look like an OpenAI API key',
    });
    // removed: said without it
    r.handle({ type: 'agent-key', harness: 'claude', key: null });
    expect(said('key').at(-1)).toMatchObject({ harness: 'claude', state: 'done' });
    expect(
      lists()
        .at(-1)
        ?.list.find((h) => h.id === 'claude')?.key,
    ).toBeUndefined();
    expect(existsSync(join(s.dir, 'holo', 'agent-keys.json'))).toBe(false);
  });

  it('takes no key over plain http across a network, and says it can’t', async () => {
    s = sandbox();
    const { r, sent } = runner({ base: 'http://192.168.1.20:47800' });
    expect(r.caps).toEqual({ agent: true });
    r.handle({ type: 'agent-key', harness: 'claude', key: ['sk-ant-api03', 'k'.repeat(24), 'Qx4F'].join('-') });
    expect(sent.at(-1)).toMatchObject({ type: 'agent-harness', harness: 'claude', kind: 'key', state: 'failed' });
    expect(existsSync(join(s.dir, 'holo', 'agent-keys.json'))).toBe(false);
  });

  it('prints the pairing code clearly, and nothing for a code that isn’t one', () => {
    s = sandbox();
    const { r, logs } = runner();
    expect(r.handle({ type: 'pairing-code', code: '123456', expires: Date.now() + 10 * 60_000 })).toBe(true);
    expect(logs).toEqual(['Agent pairing code: 123456 (enter it in Settings › Agent; valid for 10 minutes)']);
    r.handle({ type: 'pairing-code', code: '12; rm -rf ~', expires: 0 });
    expect(logs).toHaveLength(1);
    expect(r.handle({ type: 'render', id: 'x' })).toBe(false);
  });

  it('looks for the harnesses only once the agent is on, without holding up the socket, and says it again from memory on reconnecting', async () => {
    s = sandbox();
    const { r, sent, claude } = runner({ delayInfo: 50 });
    // connected with the agent off: no harness is run, nothing is fetched or said
    r.connected();
    await new Promise((done) => setTimeout(done, 80));
    expect(sent).toEqual([]);
    expect(claude.infoCalls()).toBe(0);
    // the server says the agent is on: nothing yet, the look goes on in the background
    expect(r.handle({ type: 'agent-on' })).toBe(true);
    expect(sent).toEqual([]);
    await until(() => sent.length > 0);
    // each with the computer it's on
    expect(sent[0]).toMatchObject({
      type: 'harnesses',
      list: [
        { id: 'claude', host: 'studio-host' },
        { id: 'codex', host: 'studio-host' },
        { id: 'cursor', host: 'studio-host' },
        { id: 'antigravity', host: 'studio-host' },
      ],
    });
    r.connected();
    expect(sent).toHaveLength(2);
    expect(claude.infoCalls()).toBe(1);
    // asked to look again: a fresh look (a failed seal checked again), and each harness says it's done
    r.handle({ type: 'agent-refresh' });
    expect(claude.rechecks()).toBe(1);
    await until(() => sent.filter((m) => m.type === 'agent-harness').length === 4);
    expect(claude.infoCalls()).toBe(2);
    expect(sent.filter((m) => m.type === 'agent-harness')[0]).toEqual({
      type: 'agent-harness',
      harness: 'claude',
      kind: 'refresh',
      state: 'done',
    });
  });

  it('runs a job and reports it: progress, session, done; the token in the workspace only while it runs', async () => {
    s = sandbox();
    const { r, sent, logs, claude } = runner();
    r.handle(run(1));
    await until(() => claude.runs.length === 1);
    const { job, on, finish } = claude.runs[0] as (typeof claude.runs)[0];
    expect(job).toMatchObject({
      id: 'agj_000000000001',
      thread: 'agt_000000000001',
      model: 'haiku',
      effort: 'low',
      prompt: `${SECRET_WORDS} 1`,
      // the job's tools reach the server the runner is connected to, not one a message names
      base: 'http://127.0.0.1:47998',
      middleC: 'C4',
    });
    expect(job.workspace).toBe(join(s.root, 'agt_000000000001'));
    expect(statSync(job.workspace).mode & 0o777).toBe(0o700);
    expect(statSync(join(job.workspace, '.holo-job')).mode & 0o777).toBe(0o600);
    on({ type: 'session', session: 'sess-1' });
    on({ type: 'progress', line: 'x'.repeat(300) });
    // its last words go with done: the reply, if it never called finish
    on({ type: 'done', reply: 'Wrote a counter-line.' });
    finish();
    await until(() => r.busy().running === 0);
    expect(sent.filter((m) => m.type !== 'harnesses')).toEqual([
      { type: 'agent-session', job: 'agj_000000000001', session: 'sess-1' },
      { type: 'agent-progress', job: 'agj_000000000001', line: 'x'.repeat(200) },
      { type: 'agent-done', job: 'agj_000000000001', reply: 'Wrote a counter-line.' },
    ]);
    expect(existsSync(join(job.workspace, '.holo-job'))).toBe(false);
    // neither the token nor the request is ever printed
    expect(logs.join('\n')).not.toContain(TOKEN);
    expect(logs.join('\n')).not.toContain(SECRET_WORDS);
  });

  it('says the list again at once when a run said what an alias stood for, with no second look', async () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    r.handle({ type: 'agent-on' });
    await until(() => sent.some((m) => m.type === 'harnesses'));
    r.handle(run(1));
    await until(() => claude.runs.length === 1);
    const { on, finish } = claude.runs[0] as (typeof claude.runs)[0];
    const aliases = { opus: 'claude-opus-test' };
    on({ type: 'aliases', aliases });
    on({ type: 'done' });
    finish();
    await until(() => r.busy().running === 0);
    const reports = sent.filter((m) => m.type === 'harnesses');
    const lists = reports.map((m) => m.list as HarnessInfo[]);
    expect(lists).toHaveLength(2);
    // said again, not looked at again: the server keeps its clock for the next look
    expect(reports.map((m) => m.from)).toEqual([undefined, 'run']);
    expect(lists[1]?.[0]).toEqual({ ...lists[0]?.[0], aliases });
    expect(lists[1]?.slice(1)).toEqual(lists[0]?.slice(1));
    expect(claude.infoCalls()).toBe(1);
    // nothing about it goes to the job's thread
    expect(sent.filter((m) => m.type !== 'harnesses')).toEqual([{ type: 'agent-done', job: 'agj_000000000001' }]);
  });

  it('passes on what a turn used with its end, and what the account has left as soon as a run says', async () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    r.handle({ type: 'agent-on' });
    await until(() => sent.some((m) => m.type === 'harnesses'));
    const week = { at: Date.now(), groups: [{ windows: [{ minutes: 10080, used: 0.71 }] }] };
    r.handle(run(1));
    await until(() => claude.runs.length === 1);
    const looks = claude.infoCalls();
    claude.runs[0]?.on({ type: 'limits', limits: week, plan: 'max' });
    // the list said again at once, with no look: Settings shows it now
    const said = sent.filter((m) => m.type === 'harnesses').at(-1) as { from?: string; list: HarnessInfo[] };
    expect(said.from).toBe('run');
    expect(said.list.find((h) => h.id === 'claude')).toMatchObject({ limits: week, plan: 'max' });
    expect(said.list.find((h) => h.id === 'codex')?.limits).toBeUndefined();
    expect(claude.infoCalls()).toBe(looks);
    const usage = { input: 317, cached: 8636, output: 107 };
    claude.runs[0]?.on({ type: 'done', reply: 'Done.', usage });
    claude.runs[0]?.finish();
    await until(() => sent.some((m) => m.type === 'agent-done'));
    expect(sent.find((m) => m.type === 'agent-done')).toEqual({
      type: 'agent-done',
      job: 'agj_000000000001',
      reply: 'Done.',
      usage,
    });
    // a failed turn's, too; one that says none sends none
    r.handle(run(2));
    await until(() => claude.runs.length === 2);
    claude.runs[1]?.on({ type: 'failed', error: 'It stopped', usage });
    claude.runs[1]?.finish();
    r.handle(run(3));
    await until(() => claude.runs.length === 3);
    claude.runs[2]?.on({ type: 'done' });
    claude.runs[2]?.finish();
    await until(() => sent.filter((m) => m.type === 'agent-done').length === 2);
    expect(sent.find((m) => m.type === 'agent-failed')).toMatchObject({ error: 'It stopped', usage });
    expect(sent.filter((m) => m.type === 'agent-done').at(-1)).toEqual({ type: 'agent-done', job: 'agj_000000000003' });
  });

  it('asks the harnesses what their accounts have left when Settings › Agent is opened, and looks at nothing else', async () => {
    s = sandbox();
    let left = 0.4;
    const { r, sent, claude, codex } = runner({
      codexLimits: () => ({
        limits: { at: Date.now(), groups: [{ windows: [{ minutes: 10080, used: left }] }] },
        plan: 'plus',
      }),
    });
    // nothing is known yet: nothing to ask
    expect(r.handle({ type: 'agent-limits' })).toBe(true);
    await new Promise((ok) => setTimeout(ok, 20));
    expect(sent).toEqual([]);
    r.handle({ type: 'agent-on' });
    await until(() => sent.some((m) => m.type === 'harnesses'));
    const looks = [claude.infoCalls(), codex.infoCalls()];
    const lists = () => sent.filter((m) => m.type === 'harnesses') as { from?: string; list: HarnessInfo[] }[];
    r.handle({ type: 'agent-limits' });
    await until(() => lists().length === 2);
    expect(lists()[1]?.from).toBe('run');
    expect(lists()[1]?.list.find((h) => h.id === 'codex')).toMatchObject({
      plan: 'plus',
      limits: { groups: [{ windows: [{ minutes: 10080, used: 0.4 }] }] },
    });
    // one with nothing to say keeps what's known of it
    expect(lists()[1]?.list.find((h) => h.id === 'claude')?.limits).toBeUndefined();
    left = 0.9;
    r.handle({ type: 'agent-limits' });
    await until(() => lists().length === 3);
    expect(lists()[2]?.list.find((h) => h.id === 'codex')?.limits?.groups[0]?.windows[0]?.used).toBe(0.9);
    expect([claude.infoCalls(), codex.infoCalls()]).toEqual(looks);
  });

  it('refuses a job HO[LO] couldn’t have made', () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    const bad = [
      run(1, { token: 'short' }),
      run(2, { workspace: '../../etc' }),
      run(3, { thread: '../x' }),
      run(4, { model: 'haiku --dangerously-skip-permissions' }),
      run(5, { effort: '$(rm -rf ~)' }),
      run(6, { harness: 'bash' }),
      run(7, { session: '--tools=Bash' }),
      run(8, { prompt: '' }),
    ];
    for (const m of bad) r.handle(m);
    expect(claude.runs).toHaveLength(0);
    expect(sent.map((m) => m.type)).toEqual(Array(bad.length).fill('agent-failed'));
    expect(parseRun(run(9, { workspace: undefined }))).toMatchObject({ job: 'agj_000000000009' });
  });

  it('runs a job on its harness’s API key when the server says, handing it the key kept here and saying nothing of it', async () => {
    s = sandbox();
    const key = ['sk-ant-api03', 'k'.repeat(24), 'Qx4F'].join('-');
    const { r, claude, logs } = runner();
    r.handle({ type: 'agent-key', harness: 'claude', key });
    r.handle(run(1, { auth: 'key' }));
    await until(() => claude.runs.length === 1);
    expect(claude.runs[0]?.job).toMatchObject({ auth: 'key', key });
    expect(logs.some((l) => l.includes('Claude Code on its API key'))).toBe(true);
    expect(logs.join('\n')).not.toContain(key.slice(8, 30));
    claude.runs[0]?.finish();
    // on its plan (anything but the key is the plan): no key handed
    for (const [n, over] of [
      [2, {}],
      [3, { auth: 'plan' }],
    ] as const) {
      r.handle(run(n, over));
      await until(() => claude.runs.length === n);
      expect(claude.runs[n - 1]?.job.auth).toBeUndefined();
      expect(claude.runs[n - 1]?.job.key).toBeUndefined();
      claude.runs[n - 1]?.finish();
    }
    expect(parseRun(run(4, { auth: 'card' }))).not.toHaveProperty('auth');
    // on the key with none kept: handed none, and the adapter says to add one
    r.handle({ type: 'agent-key', harness: 'claude', key: null });
    r.handle(run(5, { auth: 'key' }));
    await until(() => claude.runs.length === 4);
    expect(claude.runs[3]?.job).toMatchObject({ auth: 'key' });
    expect(claude.runs[3]?.job.key).toBeUndefined();
    claude.runs[3]?.finish();
  });

  it('hands the harness the server’s ceiling for the job; one that isn’t a number of ms is left out', async () => {
    s = sandbox();
    const { r, claude } = runner();
    r.handle(run(1, { limitMs: 2 * 3_600_000 }));
    await until(() => claude.runs.length === 1);
    expect(claude.runs[0]?.job.limitMs).toBe(2 * 3_600_000);
    for (const limitMs of ['7200000', -1, 0, Number.NaN, null])
      expect(parseRun(run(2, { limitMs })), String(limitMs)).not.toHaveProperty('limitMs');
    // (a day at most)
    expect(parseRun(run(3, { limitMs: 1e12 }))).toMatchObject({ limitMs: 86_400_000 });
    // an older server says none: the adapter's own limit applies
    expect(parseRun(run(4))).not.toHaveProperty('limitMs');
  });

  it('takes the prompt for a conversation started over, its rules off as the turn’s own; one that isn’t a prompt is left out', async () => {
    s = sandbox();
    const { r, claude } = runner();
    // (as the server sends it: the agent's rules first, which the harness is given its own way)
    const rules = readInstructions(REPO) ?? '';
    expect(rules.length).toBeGreaterThan(100);
    r.handle(
      run(1, { freshPrompt: `${rules}\n\n## The conversation so far\nA record.\n\n## The request\nCarry on\n` }),
    );
    await until(() => claude.runs.length === 1);
    expect(claude.runs[0]?.job.freshPrompt).toBe('## The conversation so far\nA record.\n\n## The request\nCarry on\n');
    for (const freshPrompt of [7, '', '   ', 'x'.repeat(400_001), null])
      expect(parseRun(run(2, { freshPrompt })), String(freshPrompt).slice(0, 12)).not.toHaveProperty('freshPrompt');
    // (an older server gives none: the turn's own prompt stands for it)
    expect(parseRun(run(3))).not.toHaveProperty('freshPrompt');
    // the conversation's folder is named for the thread and the harness, as the server names it
    expect(
      parseRun(run(4, { thread: 'agt_0123456789ab_antigravity', workspace: 'agt_0123456789ab_antigravity' })),
    ).toMatchObject({
      thread: 'agt_0123456789ab_antigravity',
    });
  });

  it('says what it’s still at as its connection opens again, before its harnesses', async () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    r.handle(run(1));
    // (the same conversation's: held until the first is done)
    r.handle(run(2, { thread: 'agt_000000000001', workspace: 'agt_000000000001' }));
    await until(() => claude.runs.length === 1);
    sent.length = 0;
    // the connection dropped and is back: the server gives a job whose runner went a little while
    r.connected();
    expect(sent.filter((m) => m.type !== 'harnesses').map((m) => [m.type, m.job])).toEqual([
      ['agent-started', 'agj_000000000001'],
      ['agent-queued', 'agj_000000000002'],
    ]);
    claude.runs[0]?.finish();
    await until(() => claude.runs.length === 2);
    claude.runs[1]?.finish();
  });

  it('says nothing of jobs as its connection opens with none at work', () => {
    s = sandbox();
    const { r, sent } = runner();
    r.connected();
    expect(sent.filter((m) => m.type === 'agent-started' || m.type === 'agent-queued')).toEqual([]);
  });

  it('runs at most two jobs at once, one per thread; the rest wait their turn, and the server hears so', async () => {
    s = sandbox();
    const { r, sent, claude, codex } = runner();
    /** What the server was told of jobs held and started, in order. */
    const turns = () =>
      sent.filter((m) => m.type === 'agent-queued' || m.type === 'agent-started').map((m) => [m.type, m.job]);
    r.handle(run(1));
    r.handle(run(2, { thread: 'agt_000000000001', workspace: 'agt_000000000001' }));
    r.handle(run(3, { harness: 'codex' }));
    r.handle(run(4));
    await until(() => claude.runs.length + codex.runs.length === 2);
    expect(r.busy()).toEqual({ running: 2, waiting: 2 });
    // job 2 waits for its thread even when a slot frees
    expect(claude.runs.map((x) => x.job.id)).toEqual(['agj_000000000001']);
    expect(codex.runs.map((x) => x.job.id)).toEqual(['agj_000000000003']);
    // the two that are held are said at once (the server lets them wait); those that started aren't
    expect(turns()).toEqual([
      ['agent-queued', 'agj_000000000002'],
      ['agent-queued', 'agj_000000000004'],
    ]);
    codex.runs[0]?.finish();
    await until(() => claude.runs.length === 2);
    expect(claude.runs.map((x) => x.job.id)).toEqual(['agj_000000000001', 'agj_000000000004']);
    expect(turns().at(-1)).toEqual(['agent-started', 'agj_000000000004']);
    claude.runs[0]?.finish();
    await until(() => claude.runs.length === 3);
    expect(claude.runs[2]?.job.id).toBe('agj_000000000002');
    expect(turns()).toEqual([
      ['agent-queued', 'agj_000000000002'],
      ['agent-queued', 'agj_000000000004'],
      ['agent-started', 'agj_000000000004'],
      ['agent-started', 'agj_000000000002'],
    ]);
  });

  it('stops a job when the server cancels it, and drops one still waiting, without a word back', async () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    r.handle(run(1));
    r.handle(run(2));
    r.handle(run(3));
    await until(() => claude.runs.length === 2);
    r.handle({ type: 'agent-cancel', job: 'agj_000000000003' });
    r.handle({ type: 'agent-cancel', job: 'agj_000000000001' });
    await until(() => r.busy().running === 1);
    expect(claude.runs[0]?.cancelled).toBe(true);
    expect(r.busy()).toEqual({ running: 1, waiting: 0 });
    expect(sent.filter((m) => m.type === 'agent-failed')).toEqual([]);
    // (the one dropped while it was held is never said to have started)
    expect(sent.filter((m) => m.type === 'agent-queued').map((m) => m.job)).toEqual(['agj_000000000003']);
    expect(sent.filter((m) => m.type === 'agent-started')).toEqual([]);
  });

  it('relays a sign-in and its pasted code; refuses one while the harness works', async () => {
    s = sandbox();
    const { r, sent, claude, codex } = runner();
    r.handle({ type: 'agent-login', harness: 'codex' });
    await until(() => sent.some((m) => m.type === 'agent-harness'));
    expect(sent.find((m) => m.type === 'agent-harness')).toEqual({
      type: 'agent-harness',
      harness: 'codex',
      kind: 'login',
      state: 'running',
      url: 'https://example.com/login',
      ask: 'code',
    });
    r.handle({ type: 'agent-login-code', harness: 'codex', code: ' abc#def ' });
    expect(codex.codes).toEqual(['abc#def']);
    // no sign-in waits on Cursor
    r.handle({ type: 'agent-login-code', harness: 'cursor', code: 'x' });
    expect(sent.at(-1)).toEqual({
      type: 'agent-harness',
      harness: 'cursor',
      kind: 'login',
      state: 'failed',
      error: 'No sign-in is waiting for a code',
    });
    r.handle(run(1));
    await until(() => claude.runs.length === 1);
    r.handle({ type: 'agent-login', harness: 'claude' });
    await until(() => sent.at(-1)?.state === 'failed');
    expect(sent.at(-1)).toMatchObject({
      harness: 'claude',
      kind: 'login',
      error: 'Claude Code is busy: try once it’s done',
    });
  });

  it('runs an update only when asked, and says it’s done once it has looked again', async () => {
    s = sandbox();
    const { r, sent } = runner();
    r.handle({ type: 'agent-update', harness: 'cursor' });
    await until(() => sent.some((m) => m.type === 'agent-harness' && m.state === 'done'));
    expect(sent.filter((m) => m.type === 'agent-harness').map((m) => [m.state, m.line ?? ''])).toEqual([
      ['running', 'Updating Cursor'],
      ['running', 'updating…'],
      ['done', ''],
    ]);
    // the new version's models and efforts were reported before the studio hears it's done
    const order = sent.map((m) => (m.type === 'agent-harness' ? `${m.kind}:${m.state}` : m.type));
    expect(order.indexOf('harnesses')).toBeLessThan(order.indexOf('update:done'));
  });

  it('installs a harness only when asked, then looks again and says what it found', async () => {
    s = sandbox();
    const { r, sent, cursor, logs } = runner({ missing: ['cursor'] });
    r.handle({ type: 'agent-install', harness: 'cursor' });
    await until(() => sent.some((m) => m.type === 'agent-harness' && m.state !== 'running'));
    expect(sent.filter((m) => m.type === 'agent-harness')).toEqual([
      {
        type: 'agent-harness',
        harness: 'cursor',
        kind: 'install',
        state: 'running',
        line: 'Installing Cursor on studio-host',
      },
      { type: 'agent-harness', harness: 'cursor', kind: 'install', state: 'running', line: 'downloading…' },
      { type: 'agent-harness', harness: 'cursor', kind: 'install', state: 'done', line: 'Cursor 1.1 is installed' },
    ]);
    // the fresh look came first: Settings shows its version and Sign in when it hears it's done
    const report = sent.find((m) => m.type === 'harnesses') as { list: HarnessInfo[] };
    expect(report.list.find((h) => h.id === 'cursor')).toMatchObject({ found: true, version: '1.1' });
    expect(logs.join('\n')).toContain('official installer');
    expect(cursor.infoCalls()).toBe(1);
    // a second click finds it installed
    r.handle({ type: 'agent-install', harness: 'cursor' });
    await until(() => sent.filter((m) => m.type === 'agent-harness' && m.state === 'failed').length === 1);
    expect(sent.filter((m) => m.type === 'agent-harness').at(-1)).toMatchObject({
      kind: 'install',
      state: 'failed',
      error: 'Cursor is installed already',
    });
  });

  it('never installs while the harness is busy', async () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    r.handle(run(1));
    await until(() => claude.runs.length === 1);
    r.handle({ type: 'agent-install', harness: 'claude' });
    expect(sent.filter((m) => m.type === 'agent-harness')).toEqual([
      {
        type: 'agent-harness',
        harness: 'claude',
        kind: 'install',
        state: 'failed',
        error: 'Claude Code is busy: try once it’s done',
      },
    ]);
    r.handle({ type: 'agent-install', harness: 'bash' });
    expect(sent.filter((m) => m.type === 'agent-harness')).toHaveLength(1);
  });

  it('looks quietly when Settings › Agent is opened (a light refresh): no seal checked again, nothing said but the list', async () => {
    s = sandbox();
    const { r, sent, claude } = runner();
    r.handle({ type: 'agent-refresh', light: true });
    await until(() => sent.some((m) => m.type === 'harnesses'));
    expect(claude.infoCalls()).toBe(1);
    expect(claude.rechecks()).toBe(0);
    expect(sent.map((m) => m.type)).toEqual(['harnesses']);
  });
});

describe('the agent runner with a real adapter', () => {
  it('runs Claude Code in the thread’s workspace with the instructions there, not twice in the prompt', async () => {
    s = sandbox();
    const instructions = readInstructions(REPO);
    expect(instructions).toContain('HO[LO] Desk');
    const path = fakeBinary(
      s,
      'claude',
      [
        { when: '--version', run: 'echo "2.1.322 (Claude Code)"; exit 0' },
        { when: '--help', run: 'exit 0' },
      ],
      `${replay('claude-normal')}\nexit 0`,
    );
    const env = { ...s.env, HOLO_CLAUDE: path };
    const sent: Record<string, unknown>[] = [];
    const harnesses = {
      // the recorded stream never calls finish: no turn is carried on to ask for it
      claude: claudeHarness({ env, root: s.root, repo: REPO, askToFinish: false }),
    } as unknown as Record<HarnessId, Harness>;
    const r = startAgentRunner({
      base: 'http://127.0.0.1:47998',
      send: (m) => sent.push(m),
      repo: REPO,
      log: () => undefined,
      harnesses,
      root: s.root,
      env,
      keysFile: join(s.dir, 'holo', 'agent-keys.json'),
      middleC: async () => 'C3',
    });
    const request = `## The request\n${SECRET_WORDS}: add a marker at bar 3\n`;
    r.handle(run(1, { prompt: `${instructions}\n\n${request}` }));
    await until(() => sent.some((m) => m.type === 'agent-done' || m.type === 'agent-failed'));
    expect(sent.map((m) => m.type)).toEqual(['agent-session', 'agent-progress', 'agent-done']);
    const rec = recorded(s);
    expect(rec.stdin).toBe(request);
    expect(rec.tokenMode).toBe('600');
    expect(rec.token).toBe(TOKEN);
    expect(rec.argv.join(' ')).not.toContain(TOKEN);
    expect(rec.argv.join(' ')).not.toContain(SECRET_WORDS);
    const ws = join(s.root, 'agt_000000000001');
    expect(rec.argv).toContain(`--append-system-prompt-file=${join(ws, 'instructions.md')}`);
    await until(() => !existsSync(join(ws, '.holo-job')));
  });

  it('leaves a prompt whose instructions differ as it is', () => {
    expect(withoutInstructions('Rules A\n\n## The request\nhi', 'Rules A')).toBe('## The request\nhi');
    expect(withoutInstructions('Rules B\n\n## The request\nhi', 'Rules A')).toBe('Rules B\n\n## The request\nhi');
    expect(withoutInstructions('## The request\nhi', null)).toBe('## The request\nhi');
  });

  it('refuses a workspace that’s a link to somewhere else', async () => {
    s = sandbox();
    const { r, sent } = runner();
    mkdirSync(s.root, { recursive: true });
    const elsewhere = join(s.dir, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(s.root, 'agt_000000000001'));
    r.handle(run(1));
    await until(() => sent.some((m) => m.type === 'agent-failed'));
    expect(existsSync(join(elsewhere, '.holo-job'))).toBe(false);
  });
});
