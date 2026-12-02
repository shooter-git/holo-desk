/**
 * The runner's part in Settings › Other devices: it looks when asked, says a change is under way, passes
 * on the link Tailscale waits on, can stop waiting, keeps why a change didn't happen until the next one,
 * takes one change at a time, and ends a change under way as it stops. Once it's on, it asks for the
 * tailnet address itself (so Tailscale gets the certificate before a device's first visit waits for it),
 * saying so until that's answered, never failing the turning on. What a runner says is checked on its
 * way to the studio.
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type TailnetReport, type TailnetRunnerOptions, tailnetRunner } from '../src/tailnet-runner.ts';
import { tailnetChange } from '../src/tailnet-state.ts';
import { type Said, type Tailscale, tailscale, warmCertificate } from '../src/tailscale.ts';
import { removeTemp } from './made-up.ts';

const HOST = 'studio.example.ts.net';
const URL_ = `https://${HOST}:47801`;
const SERVE_ON = 'serve --bg --https=47801 http://127.0.0.1:47800';
const ok = (stdout: string): Said => ({ code: 0, stdout, stderr: '' });
const status = (certs = true) =>
  JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${HOST}.` }, CertDomains: certs ? [HOST] : null });
const served = (on: boolean) =>
  on
    ? JSON.stringify({
        TCP: { '47801': { HTTPS: true } },
        Web: { [`${HOST}:47801`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:47800' } } } },
      })
    : '{}';
const tick = () => new Promise((r) => setTimeout(r, 5));
/** Waits until `ok()`, at most two seconds. */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
};

/** A first request to the tailnet address, stood in for: it waits until answered, or stopped. */
interface Warmed {
  url: string;
  signal: AbortSignal;
  answer: (answered: boolean) => void;
}

/**
 * A runner on a stand-in Tailscale: `serve` answers turning on (it may wait, given `wait`); its first
 * request to the tailnet address, once on, is `warm`'s (else one in `warmed`, waiting to be answered).
 */
function setup(
  o: {
    certs?: boolean;
    serve?: (opts: Parameters<Tailscale>[1]) => Promise<Said>;
    warm?: TailnetRunnerOptions['warm'];
  } = {},
) {
  const said: TailnetReport[] = [];
  const warmed: Warmed[] = [];
  let on = false;
  let certs = o.certs ?? true;
  const run: Tailscale = async (args, opts) => {
    const key = args.join(' ');
    if (key === 'status --json') return ok(status(certs));
    if (key === 'serve status --json') return ok(served(on));
    if (key === SERVE_ON) {
      const r = o.serve ? await o.serve(opts) : ok('');
      if (r.code === 0) {
        on = true;
        certs = true;
      }
      return r;
    }
    if (key === 'serve --https=47801 off') {
      on = false;
      return ok('');
    }
    return { code: 1, stdout: '', stderr: `unexpected ${key}` };
  };
  const runner = tailnetRunner((m) => said.push(m), {
    env: { HOLO_PORT: '47800', HOLO_TAILNET_HTTPS: '47801' },
    platform: 'linux',
    find: () => '/stand-in/tailscale',
    run: () => run,
    warm:
      o.warm ??
      ((url, signal) =>
        new Promise((answer) => {
          warmed.push({ url, signal, answer });
          signal.addEventListener('abort', () => answer(false));
        })),
  });
  return { runner, said, warmed };
}

describe('the runner’s part', () => {
  it('looks when asked, and leaves other messages alone', async () => {
    const { runner, said } = setup();
    expect(runner.caps).toEqual({ tailnet: true, tailnetLogin: true });
    expect(runner.handle({ type: 'render' })).toBe(false);
    expect(runner.handle({ type: 'host-tailnet', action: 'look' })).toBe(true);
    await tick();
    expect(said).toEqual([
      {
        type: 'host-tailnet-state',
        state: { state: 'off', url: URL_ },
        problem: null,
        link: null,
        working: null,
        gettingCertificate: false,
        platform: 'linux',
      },
    ]);
  });

  it('says a change is under way, then where it ended; one change at a time', async () => {
    let release: (s: Said) => void = () => undefined;
    const { runner, said } = setup({ serve: () => new Promise((r) => (release = r)) });
    runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'off' }, working: 'on' });
    // asked again meanwhile: where it is, and the same change still going
    runner.handle({ type: 'host-tailnet', action: 'off' });
    await tick();
    expect(said.at(-1)).toMatchObject({ working: 'on' });
    release(ok(''));
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'on', url: URL_ }, working: null, problem: null });
    runner.handle({ type: 'host-tailnet', action: 'off' });
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'off' }, working: null });
  });

  it('passes on the link Tailscale waits on, and stops waiting when asked', async () => {
    const { runner, said } = setup({
      certs: false,
      serve: (opts) =>
        new Promise((done) => {
          opts?.onOutput?.('\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nEXAMPLE1\n');
          opts?.signal?.addEventListener('abort', () => done({ code: null, stdout: '', stderr: '' }));
        }),
    });
    runner.handle({ type: 'host-tailnet', action: 'look' });
    await tick();
    expect(said.at(-1)?.state).toEqual({ state: 'no-https', host: HOST });
    runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    expect(said.at(-1)).toMatchObject({
      state: { state: 'no-https' },
      working: 'on',
      link: 'https://login.tailscale.com/f/serve?node=nEXAMPLE1',
    });
    runner.handle({ type: 'host-tailnet', action: 'cancel' });
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'no-https' }, working: null, link: null, problem: null });
  });

  it('keeps why a change didn’t happen until the next one', async () => {
    let refuse = true;
    const { runner, said } = setup({
      serve: async () =>
        refuse
          ? {
              code: 1,
              stdout: '',
              stderr:
                "Access denied: serve config denied\n\nUse 'sudo tailscale serve'.\nTo not require root, use 'sudo tailscale set --operator=$USER' once.",
            }
          : ok(''),
    });
    runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    expect(said.at(-1)).toMatchObject({
      state: { state: 'off' },
      problem: { state: 'operator', command: 'sudo tailscale set --operator=$USER' },
    });
    runner.handle({ type: 'host-tailnet', action: 'look' });
    await tick();
    expect(said.at(-1)?.problem).toMatchObject({ state: 'operator' });
    refuse = false;
    runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'on' }, problem: null });
  });

  it('says Tailscale isn’t installed, looked for again each time', async () => {
    const said: TailnetReport[] = [];
    let installed = false;
    const runner = tailnetRunner((m) => said.push(m), {
      env: {},
      platform: 'win32',
      find: () => (installed ? '/stand-in/tailscale' : null),
      run: () => async () => ok(status()),
    });
    runner.handle({ type: 'host-tailnet', action: 'look' });
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'not-installed' }, platform: 'win32' });
    installed = true;
    runner.handle({ type: 'host-tailnet', action: 'look' });
    await tick();
    expect(said.at(-1)?.state.state).not.toBe('not-installed');
  });
});

describe('once it’s on', () => {
  it('asks for its tailnet address itself, and says so until that’s answered: on all the while', async () => {
    const { runner, said, warmed } = setup();
    runner.handle({ type: 'host-tailnet', action: 'on', id: 't1' });
    await tick();
    expect(said.at(-1)).toMatchObject({
      state: { state: 'on', url: URL_ },
      working: null,
      gettingCertificate: true,
      problem: null,
    });
    expect(warmed.map((w) => w.url)).toEqual([URL_]);
    // a look meanwhile says so too; and it can be turned off meanwhile (below)
    runner.handle({ type: 'host-tailnet', action: 'look', id: 't2' });
    await tick();
    expect(said.at(-1)).toMatchObject({ answers: 't2', state: { state: 'on' }, gettingCertificate: true });
    warmed[0]?.answer(true);
    await tick();
    expect(said.at(-1)).toMatchObject({ state: { state: 'on', url: URL_ }, gettingCertificate: false, problem: null });
    expect(warmed).toHaveLength(1);
  });

  it('is on all the same when the address doesn’t answer in time, or asking fails', async () => {
    for (const warm of [
      async () => false,
      async () => {
        throw new Error('no network');
      },
    ]) {
      const { runner, said } = setup({ warm });
      runner.handle({ type: 'host-tailnet', action: 'on' });
      await tick();
      await tick();
      expect(said.at(-1)).toMatchObject({
        state: { state: 'on', url: URL_ },
        working: null,
        gettingCertificate: false,
        problem: null,
      });
    }
  });

  it('stops asking when it’s turned off meanwhile, or the runner stops', async () => {
    const a = setup();
    a.runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    a.runner.handle({ type: 'host-tailnet', action: 'off' });
    await tick();
    await tick();
    expect(a.warmed[0]?.signal.aborted).toBe(true);
    expect(a.said.at(-1)).toMatchObject({ state: { state: 'off' }, working: null, gettingCertificate: false });
    const b = setup();
    b.runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    b.runner.stop();
    expect(b.warmed[0]?.signal.aborted).toBe(true);
  });

  it('asks as a device would, waiting as long as Serve’s first answer takes', async () => {
    // a stand-in for Serve at the tailnet address: its first answer held, as while Tailscale gets the certificate
    const asked: string[] = [];
    let answer: () => void = () => undefined;
    const server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      answer = () => res.end('{"ok":true}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const standIn = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const urls: string[] = [];
    try {
      const { runner, said } = setup({
        warm: (url, signal) => {
          urls.push(url);
          return warmCertificate(standIn, { signal });
        },
      });
      runner.handle({ type: 'host-tailnet', action: 'on' });
      await until(() => asked.length > 0);
      await tick();
      expect(urls).toEqual([URL_]);
      expect(asked).toEqual(['GET /api/health']);
      expect(said.at(-1)).toMatchObject({ state: { state: 'on' }, gettingCertificate: true });
      answer();
      await until(() => said.at(-1)?.gettingCertificate === false);
      expect(said.at(-1)).toMatchObject({ state: { state: 'on', url: URL_ }, gettingCertificate: false });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('a sign-in the runner starts', () => {
  const LINK = 'https://login.tailscale.com/a/0123456789ab';
  /**
   * A runner on a stand-in Tailscale on Windows, signed out: `login` prints its link and waits to be
   * followed. `expired`: signed in before (its node key still there), its key expired.
   */
  function signedOut(o: { link?: boolean; expired?: boolean } = {}) {
    const said: TailnetReport[] = [];
    const asked: string[] = [];
    let signingIn = false;
    let signedIn = false;
    let follow: () => void = () => undefined;
    const run: Tailscale = async (args, opts) => {
      const key = args.join(' ');
      asked.push(key);
      if (key === 'status --json')
        return ok(
          signedIn
            ? status()
            : JSON.stringify({
                BackendState: 'NeedsLogin',
                AuthURL: signingIn ? LINK : '',
                Self: { DNSName: '' },
                ...(o.expired ? { HaveNodeKey: true } : {}),
              }),
        );
      if (key === 'serve status --json') return ok(served(false));
      if (key === 'login --timeout=10m')
        return new Promise((done) => {
          if (o.link !== false) {
            signingIn = true;
            // (as Go's fmt prints it, on Windows too: \n)
            opts?.onOutput?.(`\nTo authenticate, visit:\n\n\t${LINK}\n\n`);
          }
          follow = () => {
            signedIn = true;
            done(ok(''));
          };
          opts?.signal?.addEventListener('abort', () => done({ code: null, stdout: '', stderr: '' }));
        });
      return { code: 1, stdout: '', stderr: `unexpected ${key}` };
    };
    const runner = tailnetRunner((m) => said.push(m), {
      env: { HOLO_PORT: '47800', HOLO_TAILNET_HTTPS: '47801' },
      platform: 'win32',
      find: () => 'C:\\Program Files\\Tailscale\\tailscale.exe',
      run: () => run,
    });
    return { runner, said, asked, follow: () => follow() };
  }

  it('says it’s under way, passes on Tailscale’s link, and where things stand once it’s followed', async () => {
    const t = signedOut();
    t.runner.handle({ type: 'host-tailnet', action: 'login', id: 't1' });
    await tick();
    await tick();
    expect(t.said[0]).toMatchObject({ answers: 't1', state: { state: 'signed-out' }, working: 'login' });
    expect(t.said.at(-1)).toMatchObject({
      state: { state: 'signed-out', url: LINK },
      working: 'login',
      link: LINK,
      platform: 'win32',
    });
    // one at a time: asked again meanwhile, where it is
    t.runner.handle({ type: 'host-tailnet', action: 'login' });
    await tick();
    expect(t.said.at(-1)).toMatchObject({ working: 'login' });
    t.follow();
    await tick();
    expect(t.said.at(-1)).toMatchObject({
      state: { state: 'off', url: URL_ },
      working: null,
      link: null,
      problem: null,
    });
  });

  it('stops waiting when asked, Tailscale’s link still in its status', async () => {
    const t = signedOut();
    t.runner.handle({ type: 'host-tailnet', action: 'login' });
    await tick();
    t.runner.handle({ type: 'host-tailnet', action: 'cancel' });
    await tick();
    expect(t.said.at(-1)).toMatchObject({ state: { state: 'signed-out', url: LINK }, working: null, problem: null });
  });

  it('starts none on a computer signed in before, its key expired: Tailscale’s app signs it in again', async () => {
    const t = signedOut({ expired: true });
    t.runner.handle({ type: 'host-tailnet', action: 'login', id: 't1' });
    await tick();
    await tick();
    expect(t.asked.some((a) => a.startsWith('login'))).toBe(false);
    expect(t.said.at(-1)).toMatchObject({
      state: { state: 'signed-out', url: null, expired: true },
      working: null,
      link: null,
      problem: null,
    });
  });
});

describe.skipIf(process.platform === 'win32')('a runner stopping', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) removeTemp(d);
  });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('ends a tailscale login under way, which would otherwise wait on its own', async () => {
    // a stand-in Tailscale, signed out: its login prints a link, then sleeps (as one waits to be followed)
    const dir = mkdtempSync(join(tmpdir(), 'holo-tailnet-stop-'));
    dirs.push(dir);
    const bin = join(dir, 'tailscale');
    writeFileSync(
      bin,
      `#!/bin/sh
case "$*" in
  "status --json") printf '%s' '{"BackendState":"NeedsLogin","AuthURL":"","Self":{"DNSName":""}}' ;;
  "login --timeout=10m") echo $$ >> '${dir}/login.pid'
    printf '\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/0123456789ab\n\n' >&2
    exec sleep 600 ;;
  *) exit 1 ;;
esac
`,
    );
    chmodSync(bin, 0o755);
    const said: TailnetReport[] = [];
    const runner = tailnetRunner((m) => said.push(m), {
      env: { HOLO_PORT: '47800', HOLO_TAILNET_HTTPS: '47801' },
      platform: 'darwin',
      find: () => bin,
      run: tailscale,
    });
    runner.handle({ type: 'host-tailnet', action: 'login', id: 't1' });
    for (let i = 0; i < 250 && !said.some((m) => m.link); i++) await new Promise((r) => setTimeout(r, 20));
    expect(said.at(-1)).toMatchObject({ working: 'login', link: 'https://login.tailscale.com/a/0123456789ab' });
    const pid = Number(readFileSync(join(dir, 'login.pid'), 'utf8'));
    expect(alive(pid)).toBe(true);
    // as the runner stops: at once, since its process exits right after
    runner.stop();
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    expect(alive(pid)).toBe(false);
    // its change ends, and no new one starts
    for (let i = 0; i < 100 && said.at(-1)?.working; i++) await new Promise((r) => setTimeout(r, 20));
    expect(said.at(-1)).toMatchObject({ working: null });
    runner.handle({ type: 'host-tailnet', action: 'login', id: 't2' });
    await new Promise((r) => setTimeout(r, 200));
    expect(said.at(-1)).toMatchObject({ answers: 't2', working: null });
    expect(readFileSync(join(dir, 'login.pid'), 'utf8').trim().split('\n')).toHaveLength(1);
  });
});

describe('the runner’s answers', () => {
  it('name the ask they answer, in the order asked', async () => {
    const { runner, said } = setup();
    runner.handle({ type: 'host-tailnet', action: 'look', id: 't1' });
    runner.handle({ type: 'host-tailnet', action: 'on', id: 't2' });
    await tick();
    await tick();
    // (the look's answer goes once the change has begun: it says so)
    expect(said.map((m) => [m.answers ?? null, m.state.state, m.working])).toEqual([
      ['t1', 'off', 'on'],
      ['t2', 'off', 'on'],
      [null, 'on', null],
    ]);
  });

  it('stop a change asked to stop before Tailscale was even started', async () => {
    let started = false;
    const { runner, said } = setup({
      serve: () => {
        started = true;
        return new Promise(() => undefined);
      },
    });
    runner.handle({ type: 'host-tailnet', action: 'on', id: 't1' });
    runner.handle({ type: 'host-tailnet', action: 'cancel', id: 't2' });
    await tick();
    await tick();
    expect(started).toBe(false);
    expect(said.at(-1)).toMatchObject({ state: { state: 'off' }, working: null });
    expect(said.some((m) => m.answers === 't2')).toBe(true);
  });

  it('answer a stop with nothing to stop at once', async () => {
    const { runner, said } = setup();
    runner.handle({ type: 'host-tailnet', action: 'cancel', id: 't9' });
    await tick();
    expect(said).toMatchObject([{ answers: 't9', state: { state: 'off' }, working: null }]);
  });

  it('let go of why a change didn’t happen once things change', async () => {
    const { runner, said } = setup({
      serve: async () => ({ code: 1, stdout: '', stderr: 'error: something unexpected' }),
    });
    runner.handle({ type: 'host-tailnet', action: 'on' });
    await tick();
    expect(said.at(-1)?.problem).toEqual({ state: 'failed', said: 'error: something unexpected' });
    runner.handle({ type: 'host-tailnet', action: 'look' });
    await tick();
    expect(said.at(-1)?.problem).not.toBeNull();
  });
});

describe('what a runner says, checked', () => {
  it('keeps each state’s own fields, of the kind they should be', () => {
    expect(tailnetChange({ state: 'on', url: URL_, extra: 'dropped' })).toEqual({ state: 'on', url: URL_ });
    expect(tailnetChange({ state: 'signed-out', url: null })).toEqual({ state: 'signed-out', url: null });
    // signed in before, its key expired: said only as true
    expect(tailnetChange({ state: 'signed-out', url: null, expired: true })).toEqual({
      state: 'signed-out',
      url: null,
      expired: true,
    });
    expect(tailnetChange({ state: 'signed-out', url: null, expired: 'yes' })).toEqual({
      state: 'signed-out',
      url: null,
    });
    expect(tailnetChange({ state: 'operator', command: 'rm -rf /' })).toEqual({
      state: 'operator',
      command: 'sudo tailscale set --operator=$USER',
    });
    expect(tailnetChange({ state: 'not-installed', url: 'x' })).toEqual({ state: 'not-installed' });
  });

  it('refuses what isn’t a state, or a link that isn’t https', () => {
    for (const bad of [
      null,
      'on',
      { state: 'sideways' },
      { state: 'on', url: 'javascript:alert(1)' },
      { state: 'on', url: 'http://studio.example.ts.net:47801' },
      { state: 'signed-out', url: 'https://x y' },
      { state: 'port-taken', url: URL_ },
      { state: 'failed', said: 'x'.repeat(5000) },
    ])
      expect(tailnetChange(bad), JSON.stringify(bad)).toBeNull();
  });
});
