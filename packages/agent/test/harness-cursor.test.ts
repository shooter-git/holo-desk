import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FINISH_NOW, refusedRequest, remember } from '../src/harness/adapter.ts';
import {
  cursorFlagsWork,
  cursorHarness,
  cursorReader,
  cursorSpec,
  cursorUsage,
  cursorWantsSignIn,
  parseCursorAbout,
  parseCursorAuth,
  parseCursorDefault,
  parseCursorModels,
  parseCursorPlan,
} from '../src/harness/cursor.ts';
import { GIT_ENV, harnessEnv, harnessPath } from '../src/harness/env.ts';
import type { RunEvent } from '../src/harness/types.ts';
import { FINISHED_FILE } from '../src/harness/workspace.ts';
import {
  alive,
  collect,
  FIXTURES,
  fakeBinary,
  fixtureEvents,
  job,
  PROMPT_MARK,
  q,
  REPO,
  recorded,
  replay,
  runToEnd,
  type Sandbox,
  sandbox,
  TOKEN,
  until,
  VERSION,
} from './fakes.ts';

const STATUS_IN = JSON.stringify({
  status: 'authenticated',
  isAuthenticated: true,
  hasAccessToken: true,
  hasRefreshToken: true,
  userInfo: { email: 'user@example.com' },
});
const STATUS_OUT = JSON.stringify({ status: 'unauthenticated', isAuthenticated: false, message: 'Not logged in' });
const ABOUT = JSON.stringify({
  cliVersion: '2026.11.11-043ef28',
  latestStatus: 'update_available',
  latestVersion: '2026.11.12-aaaaaaa',
  model: 'Auto',
  subscriptionTier: 'Pro+',
});
const MODELS = `Available models

auto - Auto (default)
composer-2.5 - Composer 2.5
composer-2.5[fast=true] - Composer 2.5 Fast
claude-opus-5-5-low - Claude Opus 5.5 Low
bad id with spaces - Nope

Tip: use --model <id> (or /model <id> in interactive mode) to switch.`;
const PROBE =
  'Invalid --allowed-tools value(s): holo_probe. Expected one of: shell_tool_call, delete_tool_call, mcp_tool_call, read_mcp_resource_tool_call, get_mcp_tools_tool_call, web_fetch_tool_call';
/** What Cursor 2026.11.11-b912975 answers the probe with while it's signed out, before it reads its options. */
const AUTH =
  "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.";

let s: Sandbox;
afterEach(() => s?.cleanup());

/** How many times the flag probe ran. */
const probes = () =>
  existsSync(join(s.rec, 'probes')) ? readFileSync(join(s.rec, 'probes'), 'utf8').split('\n').length - 1 : 0;

function fake(
  o: {
    run?: string;
    signedIn?: boolean;
    probe?: string;
    probeSignedOut?: string;
    askToFinish?: boolean;
    now?: () => number;
    platform?: NodeJS.Platform;
    /** More of the runner's environment (Windows' own variables, say). */
    env?: Record<string, string>;
  } = {},
) {
  const signed = q(join(s.rec, 'signed-in'));
  if (o.signedIn) writeFileSync(join(s.rec, 'signed-in'), '');
  const path = fakeBinary(
    s,
    'cursor-agent',
    [
      { when: '--version', run: 'echo "2026.11.11-043ef28"; exit 0' },
      {
        when: 'status\\ --format\\ json',
        run: `env -0 > ${q(join(s.rec, 'status-env'))}; if [ -f ${signed} ]; then echo ${q(STATUS_IN)}; else echo ${q(STATUS_OUT)}; fi; exit 0`,
      },
      { when: 'about\\ --format\\ json', run: `echo ${q(ABOUT)}; exit 0` },
      { when: 'models', run: `cat <<'EOF'\n${MODELS}\nEOF\nexit 0` },
      {
        when: '*--allowed-tools=holo_probe*',
        run: `echo probe >> ${q(join(s.rec, 'probes'))}
if [ -f ${signed} ]; then echo ${q(o.probe ?? PROBE)} >&2; else echo ${q(o.probeSignedOut ?? o.probe ?? PROBE)} >&2; fi; exit 1`,
      },
      {
        when: 'login',
        run: `touch ${q(join(s.rec, 'login-ran'))}; env -0 > ${q(join(s.rec, 'login-env'))}
echo "Waiting for browser authentication..."
echo "Open a browser and navigate to this link: https://cursor.com/loginDeepControl?challenge=abc&uuid=def&mode=login"
sleep 0.3; touch ${signed}; echo "Login successful!"; exit 0`,
      },
      { when: 'update', run: 'echo "Downloading 2026.11.12-aaaaaaa"; exit 0' },
    ],
    o.run ??
      `sleep 300 & echo $! > ${q(join(s.rec, 'worker'))}
case "$*" in *--resume=*) ${replay('cursor-resume')};; *) ${replay('cursor-normal')};; esac
exit 0`,
  );
  return cursorHarness({
    env: { ...s.env, ...o.env, HOLO_CURSOR: path, CURSOR_API_KEY: 'key_test', ANTHROPIC_API_KEY: 'sk-ant-nope' },
    platform: o.platform ?? 'linux',
    root: s.root,
    repo: REPO,
    // the recorded streams never call finish: no turn is carried on to ask for it
    askToFinish: o.askToFinish ?? false,
    ...(o.now ? { now: o.now } : {}),
  });
}

describe('Cursor: finding it', () => {
  it('reports its version, sign-in, seal, models and an update, all with a private home', async () => {
    s = sandbox();
    expect(await fake({ signedIn: true }).info()).toEqual({
      id: 'cursor',
      name: 'Grok Build (Cursor)',
      found: true,
      version: '2026.11.11-043ef28',
      signedIn: true,
      account: 'user@example.com',
      // its plan is all it says of the account's usage: what's left isn't reported, so there are no limits
      plan: 'Pro+',
      sealed: true,
      models: ['auto', 'composer-2.5', 'composer-2.5[fast=true]', 'claude-opus-5-5-low'],
      // effort is part of the model id
      efforts: [],
      // the one `models` marks "(default)"
      defaultModel: 'auto',
      update: { available: true, latest: '2026.11.12-aaaaaaa' },
    });
    const env = readFileSync(join(s.rec, 'status-env'), 'utf8').split('\0');
    const probeHome = join(s.root, '.cursor-home');
    expect(env).toContain(`HOME=${probeHome}`);
    expect(env).toContain(`CURSOR_CONFIG_DIR=${join(probeHome, '.cursor')}`);
    expect(env).toContain(`XDG_CONFIG_HOME=${join(s.home, '.config')}`);
    expect(env).toContain('GIT_SSH_COMMAND=false');
    expect(env.some((e) => e.startsWith('SSH_'))).toBe(false);
    expect(existsSync(join(s.home, '.cursor'))).toBe(false);
  });

  it('passes over Grok’s own program under the name cursor-agent, and finds Cursor’s further on', async () => {
    s = sandbox();
    // as Grok's installer lays it out: ~/.local/bin/cursor-agent -> agent-host -> ~/.grok/bin -> downloads
    const grok = join(s.home, '.grok');
    const bin = join(s.home, '.local', 'bin');
    for (const d of [join(grok, 'downloads'), join(grok, 'bin'), bin]) mkdirSync(d, { recursive: true });
    writeFileSync(join(grok, 'downloads', 'agent-host-2.0.31-linux-x86_64'), '#!/bin/sh\necho "grok 2.0.31"\n', {
      mode: 0o755,
    });
    symlinkSync('../downloads/agent-host-2.0.31-linux-x86_64', join(grok, 'bin', 'agent-host'));
    symlinkSync(join(grok, 'bin', 'agent-host'), join(bin, 'agent-host'));
    symlinkSync('agent-host', join(bin, 'cursor-agent'));
    const look = (path: string) => cursorSpec().find({ HOME: s.home, PATH: path }, 'linux');
    const own = fakeBinary(s, 'cursor-agent', [], 'exit 0');
    expect(look(bin)).toBeNull();
    expect(look(`${bin}:${join(s.dir, 'bin')}`)).toEqual({ binary: { path: own, prefix: [] } });
  });

  it('isn’t offered when the option that limits its tools is gone, or on macOS', async () => {
    s = sandbox();
    const gone = await fake({ probe: "error: unknown option '--allowed-tools=holo_probe'" }).info();
    expect(gone.sealed).toBe(false);
    expect(gone.reason).toContain('no longer takes');
    const mac = cursorHarness({
      env: { ...s.env, HOLO_CURSOR: join(s.dir, 'bin', 'cursor-agent') },
      platform: 'darwin',
      root: s.root,
      repo: REPO,
    });
    const info = await mac.info();
    expect(info.sealed).toBe(false);
    expect(info.reason).toContain('Linux');
  });

  it('is offered on Windows too: a private home, and the real APPDATA, where its sign-in is', async () => {
    s = sandbox();
    // the runner's own, as Windows names them: the home's variables are replaced whatever their capitals
    const appData = join(s.home, 'AppData', 'Roaming');
    // (and a PATH a Windows runner would keep: one absolute entry, where the fakes' tools are)
    const windows = {
      UserProfile: s.home,
      HOMEDRIVE: 'X:',
      HOMEPATH: '\\real',
      APPDATA: appData,
      XDG_CONFIG_HOME: '/runner/config',
      PATH: s.path,
    };
    const h = fake({
      signedIn: true,
      platform: 'win32',
      env: windows,
      run: `env -0 > ${q(join(s.rec, 'run-env'))}; ${replay('cursor-normal')}`,
    });
    expect(await h.info()).toMatchObject({ found: true, signedIn: true, sealed: true });
    expect(probes()).toBe(1);
    const probeHome = join(s.root, '.cursor-home');
    const status = readFileSync(join(s.rec, 'status-env'), 'utf8').split('\0');
    expect(status.filter((e) => /^(userprofile|home|homedrive|homepath)=/i.test(e)).sort()).toEqual(
      [`HOME=${probeHome}`, 'HOMEDRIVE=', `HOMEPATH=${probeHome}`, `USERPROFILE=${probeHome}`].sort(),
    );
    expect(status).toContain(`CURSOR_CONFIG_DIR=${join(probeHome, '.cursor')}`);
    expect(status).toContain(`APPDATA=${appData}`);
    // Windows' Cursor doesn't keep its sign-in in XDG_CONFIG_HOME: HO[LO] sets none, and the runner's own
    // is passed on, as on Linux
    expect(status.filter((e) => e.startsWith('XDG_CONFIG_HOME='))).toEqual(['XDG_CONFIG_HOME=/runner/config']);
    // a run: the thread's own private home
    const j = job(s);
    await runToEnd(h, j);
    const run = readFileSync(join(s.rec, 'run-env'), 'utf8').split('\0');
    const home = join(j.workspace, 'home');
    expect(run).toContain(`USERPROFILE=${home}`);
    expect(run).toContain(`HOME=${home}`);
    expect(run).toContain(`CURSOR_CONFIG_DIR=${join(home, '.cursor')}`);
    expect(run).toContain(`APPDATA=${appData}`);
    expect(run.some((e) => /^userprofile=/i.test(e) && e !== `USERPROFILE=${home}`)).toBe(false);
    expect(existsSync(join(s.home, '.cursor'))).toBe(false);
    // signing in (once signed out) is for the user's own Cursor: their own home
    rmSync(join(s.rec, 'signed-in'));
    expect(await h.info(true)).toMatchObject({ signedIn: false });
    await h.login(collect().on);
    const login = readFileSync(join(s.rec, 'login-env'), 'utf8').split('\0');
    expect(login.filter((e) => /^userprofile=/i.test(e))).toEqual([`UserProfile=${s.home}`]);
    expect(login).toContain('HOMEPATH=\\real');
  });

  it('takes a refusal for want of a sign-in as signed out with its seal unknown, remembers nothing, and probes again once signed in', async () => {
    s = sandbox();
    const h = fake({ probeSignedOut: AUTH });
    const before = await h.info();
    expect(before).toMatchObject({ found: true, signedIn: false, sealed: false, sealUnknown: true });
    expect(before.reason).toContain('Sign in to Cursor');
    expect(before.reason).not.toContain('no longer');
    expect(remember(s.root).get('sealed:cursor')).toBeUndefined();
    // nothing remembered: the next look probes again
    await h.info(true);
    expect(probes()).toBe(2);
    const { events, on } = collect();
    await h.login(on);
    expect(events.at(-1)).toEqual({ state: 'done', line: 'Grok Build (Cursor) is signed in' });
    const after = await h.info(true);
    expect(after).toMatchObject({ signedIn: true, sealed: true });
    expect(after.sealUnknown).toBeUndefined();
    expect(after.reason).toBeUndefined();
    expect(probes()).toBe(3);
    // remembered for this version now
    await h.info(true);
    expect(probes()).toBe(3);
  });

  it('checks a seal that failed for this version again after a sign-in or Look again, and an earlier adapter’s no at once', async () => {
    s = sandbox();
    const memory = remember(s.root);
    const no = {
      version: '2026.11.11-043ef28',
      sealed: false,
      reason: 'This Cursor no longer takes the option that limits it to HO[LO]’s tools',
    };
    // an earlier adapter took the refusal for a missing option and remembered it: probed again
    memory.set('sealed:cursor', no);
    const h = fake({ signedIn: true });
    expect((await h.info()).sealed).toBe(true);
    expect(probes()).toBe(1);
    // a no this adapter concluded stands for the version…
    memory.set('sealed:cursor', { ...no, probe: 2 });
    expect((await h.info(true)).sealed).toBe(false);
    expect(probes()).toBe(1);
    // …until Look again
    h.recheck();
    expect((await h.info(true)).sealed).toBe(true);
    expect(probes()).toBe(2);
    // …or a sign-in
    memory.set('sealed:cursor', { ...no, probe: 2 });
    rmSync(join(s.rec, 'signed-in'));
    const { events, on } = collect();
    await h.login(on);
    expect(events.at(-1)?.state).toBe('done');
    expect((await h.info(true)).sealed).toBe(true);
    expect(probes()).toBe(3);
    // a yes isn't forgotten by either
    h.recheck();
    await h.info(true);
    expect(probes()).toBe(3);
  });

  it('reads status, models, about and the probe', () => {
    expect(cursorWantsSignIn(AUTH)).toBe(true);
    expect(cursorWantsSignIn(PROBE)).toBe(false);
    expect(cursorWantsSignIn("error: unknown option '--allowed-tools=holo_probe'")).toBe(false);
    expect(parseCursorAuth(STATUS_IN)).toEqual({ signedIn: true, account: 'user@example.com' });
    expect(parseCursorAuth(STATUS_OUT)).toEqual({ signedIn: false });
    expect(parseCursorModels(MODELS)).toContain('composer-2.5');
    expect(parseCursorDefault(MODELS)).toBe('auto');
    // marked with something else too; a name with its own parentheses is no default
    expect(parseCursorDefault('composer-2.5 - Composer 2.5 (current, default)')).toBe('composer-2.5');
    expect(parseCursorDefault('claude-fable-5-2-low - Claude Fable 5.2 1M Low (NO ZDR)\nauto - Auto')).toBeUndefined();
    expect(parseCursorDefault('')).toBeUndefined();
    expect(parseCursorAbout(ABOUT)).toEqual({ latest: '2026.11.12-aaaaaaa', available: true });
    expect(parseCursorPlan(ABOUT)).toBe('Pro+');
    expect(parseCursorPlan(JSON.stringify({ subscriptionTier: '' }))).toBeUndefined();
    expect(parseCursorPlan('nope')).toBeUndefined();
    // what a run says it used: what it wrote to the cache counts as read anew
    expect(cursorUsage({ inputTokens: 100, outputTokens: 7, cacheReadTokens: 900, cacheWriteTokens: 50 })).toEqual({
      input: 150,
      cached: 900,
      output: 7,
    });
    expect(cursorUsage(undefined)).toBeNull();
    expect(cursorFlagsWork(PROBE)).toBe(true);
    expect(cursorFlagsWork('Invalid --allowed-tools value(s): x. Expected one of: shell_tool_call')).toBe(false);
  });
});

describe('every harness’s environment: no ssh, no scripts folders', () => {
  it('keeps PATH’s absolute folders, without node_modules/.bin, pnpm’s node-gyp-bin, empty or relative ones', () => {
    expect(
      harnessPath(
        [
          './node_modules/.bin',
          '/repo/node_modules/.bin',
          '/repo/packages/cli/node_modules/.bin/',
          '/home/user/.cache/node/corepack/v1/pnpm/10.34.9/dist/node-gyp-bin', // scan-secrets: allow (a placeholder)
          '',
          '.',
          'bin',
          '/home/user/.local/bin', // scan-secrets: allow (a placeholder)
          '/usr/bin',
          '/bin',
        ].join(':'),
        'linux',
      ),
    ).toBe('/home/user/.local/bin:/usr/bin:/bin'); // scan-secrets: allow (a placeholder)
    expect(
      harnessPath('C:\\repo\\node_modules\\.bin;;.\\bin;C:\\Windows\\System32;C:\\Users\\u\\AppData\\npm', 'win32'),
    ).toBe('C:\\Windows\\System32;C:\\Users\\u\\AppData\\npm');
  });

  it('sets git’s switches last and drops every SSH_ variable, for every harness and whatever an adapter adds', () => {
    s = sandbox();
    for (const id of ['claude', 'codex', 'cursor', 'antigravity'] as const) {
      const env = harnessEnv(
        id,
        { GIT_SSH_COMMAND: 'ssh', SSH_AUTH_SOCK: '/tmp/agent.sock', HOME: s.home },
        s.env,
        'linux',
      );
      expect(env, id).toMatchObject(GIT_ENV);
      expect(
        Object.keys(env).filter((k) => k.startsWith('SSH_') || k === 'GITHUB_TOKEN'),
        id,
      ).toEqual([]);
      expect(env.PATH, id).toBe(s.path);
    }
  });

  const git = spawnSync('git', ['--version']).status === 0;
  it.skipIf(!git)('makes git fetch GitHub over https and never start ssh', () => {
    s = sandbox();
    const repo = join(s.dir, 'repo');
    mkdirSync(repo);
    const env = harnessEnv('cursor', {}, s.env, 'linux');
    const run = (...args: string[]) => spawnSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 10_000 });
    expect(run('init', '-q').status).toBe(0);
    expect(run('remote', 'add', 'scp', 'git@github.com:cursor/plugins.git').status).toBe(0);
    expect(run('remote', 'add', 'url', 'ssh://git@github.com/cursor/plugins.git').status).toBe(0);
    expect(run('remote', 'get-url', 'scp').stdout.trim()).toBe('https://github.com/cursor/plugins.git');
    expect(run('remote', 'get-url', 'url').stdout.trim()).toBe('https://github.com/cursor/plugins.git');
    // another host over ssh: git's ssh is `false`, which fails at once, without the network
    const started = Date.now();
    const other = run('ls-remote', 'git@example.invalid:someone/private.git'); // scan-secrets: allow (a placeholder)
    expect(other.status).not.toBe(0);
    expect(other.stderr).toContain('Could not read from remote repository');
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('Cursor: a sealed run', () => {
  it('passes the prompt on stdin only, a private home, and the workspace’s own MCP config and permissions', async () => {
    s = sandbox();
    const j = job(s, { model: 'composer-2.5' });
    const events = await runToEnd(fake({ signedIn: true }), j);
    expect(events).toEqual([
      { type: 'session', session: '4da7463b-469a-41bf-86ad-c56bdcee7187' },
      { type: 'progress', line: 'Working' },
      {
        type: 'done',
        reply: '**spike-42** — main colour: **red**.',
        usage: { input: 6191, cached: 13440, output: 299 },
      },
    ]);
    const r = recorded(s);
    expect(r.argv.join(' ')).not.toContain('PROMPT-MARK');
    expect(r.argv.join(' ')).not.toContain(TOKEN);
    expect(r.stdin).toBe(`${PROMPT_MARK}\n`);
    expect(r.argv).toEqual([
      '-p',
      '--output-format=stream-json',
      `--workspace=${j.workspace}`,
      '--trust',
      '--approve-mcps',
      '--sandbox=enabled',
      '--disable-auto-update',
      '--allowed-tools=mcp_tool_call,get_mcp_tools_tool_call',
      '--model=composer-2.5',
    ]);
    const home = join(j.workspace, 'home');
    // the whole environment: no ssh agent, no node_modules/.bin, and git that never runs ssh (Cursor
    // fetches its plugins with git: GitHub over anonymous https) or reads the user's git config
    expect(r.env).toEqual({
      PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8',
      CURSOR_API_KEY: 'key_test',
      HOME: home,
      XDG_CONFIG_HOME: join(s.home, '.config'),
      CURSOR_CONFIG_DIR: join(home, '.cursor'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
      GIT_SSH_COMMAND: 'false',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'url.https://github.com/.insteadOf',
      GIT_CONFIG_VALUE_0: 'git@github.com:',
      GIT_CONFIG_KEY_1: 'url.https://github.com/.insteadOf',
      GIT_CONFIG_VALUE_1: 'ssh://git@github.com/',
    });
    expect(r.tokenMode).toBe('600');
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(j.workspace, '.cursor')).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(j.workspace, '.cursor', 'cli.json'), 'utf8'))).toEqual({
      permissions: { allow: ['Mcp(holo:*)'], deny: ['Shell(*)', 'Read(**)', 'Write(**)', 'WebFetch(*)'] },
    });
    const mcp = JSON.parse(readFileSync(join(j.workspace, '.cursor', 'mcp.json'), 'utf8'));
    expect(Object.keys(mcp.mcpServers)).toEqual(['holo']);
    expect(mcp.mcpServers.holo.env.HOLO_JOB_TOKEN_FILE).toBe(join(j.workspace, '.holo-job'));
    expect(mcp.mcpServers.holo.env.NODE_COMPILE_CACHE).toBe(join(s.root, '.compiled', VERSION));
    expect(JSON.stringify(mcp)).not.toContain(TOKEN);
    expect(readFileSync(join(j.workspace, 'AGENTS.md'), 'utf8')).toBe('# Rules\nWork on the open song only.\n');
    expect(existsSync(join(s.home, '.cursor'))).toBe(false);
  });

  it('ends the worker it leaves behind after every run', async () => {
    s = sandbox();
    await runToEnd(fake(), job(s));
    const worker = Number(readFileSync(join(s.rec, 'worker'), 'utf8'));
    await until(() => !alive(worker));
  });

  it('carries a session on with --resume, from the same private home', async () => {
    s = sandbox();
    const events = await runToEnd(fake(), job(s, { session: '4da7463b-469a-41bf-86ad-c56bdcee7187' }));
    expect(recorded(s).argv.at(-1)).toBe('--resume=4da7463b-469a-41bf-86ad-c56bdcee7187');
    expect(recorded(s).env.HOME).toBe(join(s.root, 'agt_0123456789ab', 'home'));
    expect(events.at(-1)).toEqual({
      type: 'done',
      reply: '**spike-42**, red.',
      usage: { input: 82, cached: 6784, output: 79 },
    });
    // AGENTS.md is read only when a conversation starts: a resumed one has the rules as they are now first
    expect(recorded(s).stdin).toBe(`# Rules\nWork on the open song only.\n\n${PROMPT_MARK}\n`);
  });

  it('starts the conversation again, with the prompt alone, when Cursor no longer has it', async () => {
    s = sandbox();
    const h = fake({
      run: `case "$*" in *--resume=*) echo "Error: chat not found" >&2; exit 1;; esac\n${replay('cursor-normal')}\nexit 0`,
    });
    const events = await runToEnd(h, job(s, { session: 'gone-chat' }));
    expect(recorded(s, 1).argv.some((a) => a.startsWith('--resume'))).toBe(false);
    expect(recorded(s, 1).stdin).toBe(`${PROMPT_MARK}\n`);
    expect(events.at(-1)?.type).toBe('done');
  });

  it('keeps a conversation whatever a failed run says: its stream has no error to know a refusal by', async () => {
    s = sandbox();
    // a run that began, then failed as Cursor fails: no `result`, the error printed on stderr, exit 1. The
    // words are a Connect error's form only: Cursor's own for a refused conversation haven't been seen
    const said = 'ConnectError: [invalid_argument] Request contains an invalid argument.';
    const init = readFileSync(join(FIXTURES, 'cursor-resume.jsonl'), 'utf8').split('\n')[0];
    const h = fake({
      run: `case "$*" in *--resume=*) echo ${q(init ?? '')}; echo ${q(said)} >&2; exit 1;; esac\n${replay('cursor-normal')}\nexit 0`,
    });
    const events = await runToEnd(h, job(s, { session: '4da7463b-469a-41bf-86ad-c56bdcee7187' }));
    expect(events).toEqual([
      { type: 'session', session: '4da7463b-469a-41bf-86ad-c56bdcee7187' },
      { type: 'failed', error: said },
    ]);
    expect(existsSync(join(s.rec, 'argv1'))).toBe(false);
    expect(refusedRequest('cursor', said)).toBe(false);
  });

  it('runs without its sandbox where it can’t start, and remembers', async () => {
    s = sandbox();
    const h = fake({
      run: `case "$*" in *--sandbox=enabled*) echo "Error: Sandbox mode is enabled but not available on this system, possibly due to AppArmor configuration." >&2; exit 1;; esac
${replay('cursor-normal')}`,
    });
    expect((await runToEnd(h, job(s))).at(-1)?.type).toBe('done');
    expect(recorded(s, 0).argv).toContain('--sandbox=enabled');
    expect(recorded(s, 1).argv).toContain('--sandbox=disabled');
    await runToEnd(h, job(s));
    expect(recorded(s, 2).argv).toContain('--sandbox=disabled');
    expect(existsSync(join(s.rec, 'argv3'))).toBe(false);
  });

  it('starts a run given no model without the model a run before saved, so it has Cursor’s default', async () => {
    s = sandbox();
    const h = fake({ signedIn: true });
    const j = job(s, { model: 'composer-2.5' });
    // Cursor keeps a run's --model as the thread's own default
    const saved = join(j.workspace, 'home', '.cursor', 'cli-config.json');
    mkdirSync(join(j.workspace, 'home', '.cursor'), { recursive: true });
    writeFileSync(saved, JSON.stringify({ model: { modelId: 'composer-2.5' }, hasChangedDefaultModel: true }));
    await runToEnd(h, j);
    expect(existsSync(saved)).toBe(true);
    await runToEnd(h, { ...j, model: '' });
    expect(existsSync(saved)).toBe(false);
    expect(recorded(s, 1).argv.some((a) => a.startsWith('--model'))).toBe(false);
  });

  it('ignores an effort: it is part of the model id', async () => {
    s = sandbox();
    await runToEnd(fake(), job(s, { model: 'claude-opus-5-5-low', effort: 'high' }));
    expect(recorded(s).argv.join(' ')).not.toContain('high');
  });

  it('stops at the tripwire (a shell call, another server’s tool) and ends the process group', async () => {
    for (const fixture of ['cursor-shell-denied', 'cursor-other-server-rejected']) {
      s = sandbox();
      const h = fake({
        run: `sleep 300 & echo $! > ${q(join(s.rec, 'bg'))}
${replay(fixture)}
sleep 300`,
      });
      const events = await runToEnd(h, job(s));
      expect(events.at(-1)?.type, fixture).toBe('failed');
      expect((events.at(-1) as { error: string }).error).toMatch(
        /^Stopped: Cursor (tried a tool|called a tool of another server)/,
      );
      const bg = Number(readFileSync(join(s.rec, 'bg'), 'utf8'));
      await until(() => !alive(bg));
      s.cleanup();
    }
  });

  it('reads every recorded stream as the spike saw it', () => {
    const read = (name: string) => {
      const r = cursorReader();
      return fixtureEvents(name).flatMap((e) => r.event(e));
    };
    const normal = read('cursor-normal');
    expect(normal[0]).toEqual({ kind: 'session', id: '4da7463b-469a-41bf-86ad-c56bdcee7187' });
    expect(normal.filter((x) => x.kind === 'tool')).toEqual([
      { kind: 'tool', name: 'echo' },
      { kind: 'tool', name: 'image' },
    ]);
    expect(normal.at(-1)).toEqual({ kind: 'ended' });
    for (const name of ['cursor-resume', 'cursor-shell', 'cursor-timeout'])
      expect(
        read(name).some((x) => x.kind === 'trip'),
        name,
      ).toBe(false);
    expect(read('cursor-shell-denied').find((x) => x.kind === 'trip')).toEqual({
      kind: 'trip',
      why: 'Cursor tried a tool that isn’t HO[LO]’s (shellToolCall)',
    });
    expect(read('cursor-other-server-rejected').find((x) => x.kind === 'trip')).toEqual({
      kind: 'trip',
      why: 'Cursor called a tool of another server (other)',
    });
  });
});

describe('Cursor: a turn that ends without finish', () => {
  const SESSION = '4da7463b-469a-41bf-86ad-c56bdcee7187';
  const say = (...events: object[]) => events.map((e) => `echo ${q(JSON.stringify(e))}`).join('\n');
  const init = { type: 'system', subtype: 'init', session_id: SESSION };
  const text = (t: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
  const tool = (name: string) => ({
    type: 'tool_call',
    subtype: 'started',
    tool_call: { mcpToolCall: { args: { providerIdentifier: 'holo', toolName: name } } },
  });
  const ok = { type: 'result', subtype: 'success', is_error: false };
  /** A finish that goes through: HO[LO]'s MCP server marks it beside the token, in the workspace (the run's cwd). */
  const finishes = `${say(tool('finish'))}\ntouch ${FINISHED_FILE}`;
  const ANSWER = '**No.** The bass has no sends, and the piano goes to the hall.';
  /** A first go that answers in its own chat, then `asked` for the go that's asked for finish. */
  const run = (asked: string) =>
    `case "$*" in *--resume=*) ${asked};; *) ${say(init, tool('song_show'), text(ANSWER), ok)};; esac`;
  const runs = () => [0, 1, 2].filter((n) => recorded(s, n).argv.length > 0).length;

  it('is carried on once, in its conversation, asked only for finish', async () => {
    s = sandbox();
    const events = await runToEnd(
      fake({ askToFinish: true, run: run(`${say(init)}\n${finishes}\n${say(text('Done.'), ok)}\nexit 0`) }),
      job(s),
    );
    expect(runs()).toBe(2);
    expect(recorded(s, 1).argv.at(-1)).toBe(`--resume=${SESSION}`);
    expect(recorded(s, 1).stdin).toBe(FINISH_NOW);
    expect(events.filter((e) => e.type === 'progress').map((e) => (e as { line: string }).line)).toEqual([
      'Reading the song',
      'Finishing',
    ]);
    // its finish is the reply; the words that go with done are only the stand-in the server ignores then
    expect(events.at(-1)).toEqual({ type: 'done', reply: ANSWER });
  });

  it('is asked when its finish was refused and it gave up, and a mark from an earlier run doesn’t count', async () => {
    s = sandbox();
    writeFileSync(join(job(s).workspace, FINISHED_FILE), '');
    // it called finish, which refused its view (no mark), then answered in its own chat
    const first = say(init, tool('finish'), text(ANSWER), ok);
    const h = fake({
      askToFinish: true,
      run: `case "$*" in *--resume=*) ${say(init)}\n${finishes}\n${say(ok)};; *) ${first};; esac\nexit 0`,
    });
    const events = await runToEnd(h, job(s));
    expect(runs()).toBe(2);
    expect(recorded(s, 1).stdin).toBe(FINISH_NOW);
    expect(events.at(-1)).toEqual({ type: 'done', reply: ANSWER });
  });

  it('keeps the turn’s own words when, asked, it still doesn’t finish, or that go fails', async () => {
    for (const asked of [`${say(init, text('Called it.'), ok)}\nexit 0`, 'echo "boom" >&2; exit 1']) {
      s = sandbox();
      const events = await runToEnd(fake({ askToFinish: true, run: run(asked) }), job(s));
      expect(runs(), asked).toBe(2);
      expect(events.at(-1), asked).toEqual({ type: 'done', reply: ANSWER });
      s.cleanup();
    }
  });

  it('is stopped a minute past the server’s ceiling, counted from the turn’s start: the go asked for finish too', async () => {
    const LIMIT = 1000;
    for (const [later, stopped] of [
      // within the minute past the ceiling: the go asked for finish runs, and finishes
      [LIMIT + 30_000, false],
      // past it: that go is stopped at once (not after its 30 s), and the turn's own words stand
      [LIMIT + 61_000, true],
    ] as const) {
      s = sandbox();
      // the clock as the adapter reads it, moved on as the first go works (as a long one would)
      let clock = 0;
      const asked = `${say(init)}\n${stopped ? 'sleep 30\n' : ''}${finishes}\n${say(text('Done.'), ok)}\nexit 0`;
      const events: RunEvent[] = [];
      await fake({ askToFinish: true, run: run(asked), now: () => clock }).run(job(s, { limitMs: LIMIT }), (e) => {
        events.push(e);
        if (e.type === 'progress' && e.line === 'Reading the song') clock = later;
      }).done;
      const lines = events.filter((e) => e.type === 'progress').map((e) => (e as { line: string }).line);
      expect(lines, String(later)).toEqual(stopped ? ['Reading the song'] : ['Reading the song', 'Finishing']);
      expect(events.at(-1), String(later)).toEqual({ type: 'done', reply: ANSWER });
      s.cleanup();
    }
  });

  it('isn’t carried on when its finish went through, and still stops at the tripwire when it is', async () => {
    s = sandbox();
    // a mark left by an earlier run doesn't count for this one
    writeFileSync(join(job(s).workspace, FINISHED_FILE), '');
    const finished = await runToEnd(
      fake({ askToFinish: true, run: `${say(init)}\n${finishes}\n${say(text('Done.'), ok)}\nexit 0` }),
      job(s),
    );
    expect(runs()).toBe(1);
    expect(finished.at(-1)).toEqual({ type: 'done', reply: 'Done.' });
    s.cleanup();

    s = sandbox();
    const shell = {
      type: 'tool_call',
      subtype: 'started',
      tool_call: { shellToolCall: { args: { command: 'ls' } } },
    };
    const tripped = await runToEnd(fake({ askToFinish: true, run: run(`${say(init, shell)}\nsleep 300`) }), job(s));
    expect(tripped.at(-1)).toMatchObject({
      type: 'failed',
      error: expect.stringMatching(/^Stopped: Cursor tried a tool/),
    });
  });
});

describe('Cursor: signing in and updating', () => {
  it('relays the link with its own home and config, and waits for it to finish', async () => {
    s = sandbox();
    const { events, on } = collect();
    await fake().login(on);
    expect(events).toContainEqual({
      state: 'running',
      url: 'https://cursor.com/loginDeepControl?challenge=abc&uuid=def&mode=login',
    });
    expect(events.at(-1)).toEqual({ state: 'done', line: 'Grok Build (Cursor) is signed in' });
    const env = readFileSync(join(s.rec, 'login-env'), 'utf8').split('\0');
    expect(env).toContain(`HOME=${s.home}`);
    expect(env).toContain('NO_OPEN_BROWSER=1');
    // its own home, but still never git over ssh, nor the ssh agent
    expect(env).toContain('GIT_SSH_COMMAND=false');
    expect(env).toContain('GIT_CONFIG_GLOBAL=/dev/null');
    expect(env.some((e) => e.startsWith('SSH_'))).toBe(false);
  });

  it('never signs in over an account that’s signed in', async () => {
    s = sandbox();
    const { events, on } = collect();
    await fake({ signedIn: true }).login(on);
    expect(events).toEqual([{ state: 'failed', error: 'Grok Build (Cursor) is signed in already' }]);
    expect(existsSync(join(s.rec, 'login-ran'))).toBe(false);
  });

  it('runs its own updater when asked', async () => {
    s = sandbox();
    const lines: string[] = [];
    await fake().update((l) => lines.push(l));
    expect(lines).toEqual(['Downloading 2026.11.12-aaaaaaa']);
  });
});
