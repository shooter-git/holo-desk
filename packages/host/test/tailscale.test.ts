/**
 * Tailscale, as HO[LO] reads and drives it: every state from what Tailscale says (recorded from a fresh
 * install on Ubuntu 24.04, 1.104.7: signed out, refused for want of the operator, its service stopped;
 * a running one's status with documentation-style names, as 1.104 prints it), turning Serve on and off,
 * starting a sign-in (a sign-in under way on Windows, `login-windows.txt` and
 * `status-signing-in-windows.json`: the words Tailscale's CLI prints, with the line ends Go's fmt writes
 * there too, \n, and its status then, made from the recorded signed-out one, not recordings), never over
 * a computer signed in before (`status-expired.json`: its key expired or removed, made from the recorded
 * running one, NeedsLogin with its HaveNodeKey, not a recording), where its command is looked for, what
 * each state tells the person, `pnpm tailnet`'s output, which is as it was, and the first request to
 * HO[LO]'s tailnet address (a stand-in server holding its answer, as Serve does while Tailscale gets the
 * certificate).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { tailnetCommand } from '../src/tailnet-cli.ts';
import {
  findTailscale,
  readTailnet,
  type Said,
  servedAt,
  signInLink,
  TAILSCALE_INSTALL_LINE,
  type TailnetState,
  type Tailscale,
  tailnetLogin,
  tailnetOff,
  tailnetOn,
  tailnetOrigin,
  tailnetSays,
  tailnetState,
  tailscale,
  tailscaleLink,
  WARM_TIMEOUT_MS,
  warmCertificate,
} from '../src/tailscale.ts';
import { removeTemp } from './made-up.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'tailscale');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');
const REPO = resolve(import.meta.dirname, '..', '..', '..');

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) removeTemp(d);
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'holo-tailscale-'));
  dirs.push(d);
  return d;
};

const PORTS = { local: 47800, https: 47801 };
const HOST = 'studio.example.ts.net';
const URL_ = `https://${HOST}:47801`;
const ok = (stdout: string): Said => ({ code: 0, stdout, stderr: '' });
const failed = (stderr: string, code = 1): Said => ({ code, stdout: '', stderr });
const running = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ ...JSON.parse(fixture('status-running.json')), ...over });
/** A running Tailscale's answer to `status --json`. */
const up = (over: Record<string, unknown> = {}) => ok(running(over));
/** Serve's configuration with `proxy` on the tailnet's port `port`, as `tailscale serve status --json` prints it. */
const serving = (proxy: string, port = 47801) =>
  JSON.stringify({
    TCP: { [String(port)]: { HTTPS: true } },
    Web: { [`${HOST}:${port}`]: { Handlers: { '/': { Proxy: proxy } } } },
  });

/** A stand-in for Tailscale: answers by arguments, and notes what it was asked. */
function fake(answers: Record<string, Said | ((o: { onOutput?: (t: string) => void }) => Said)>) {
  const asked: string[] = [];
  const run: Tailscale = async (args, o = {}) => {
    const key = args.join(' ');
    asked.push(key);
    const a = answers[key];
    if (!a) return failed(`no answer for ${key}`);
    return typeof a === 'function' ? a(o) : a;
  };
  return { run, asked };
}

describe('where Tailscale stands', () => {
  const state = (status: Said, serve: Said | null = ok('{}')) => tailnetState(status, serve, PORTS);

  it('reads each of Tailscale’s states', () => {
    // a fresh install, never signed in (recorded)
    expect(state(ok(fixture('status-signed-out.json')))).toEqual({ state: 'signed-out', url: null });
    // signed in before: its key expired, or it was removed from the tailnet (it still has a node key)
    expect(state(ok(fixture('status-expired.json')))).toEqual({ state: 'signed-out', url: null, expired: true });
    // a sign-in under way gives its link
    const signing = JSON.stringify({
      ...JSON.parse(fixture('status-signed-out.json')),
      AuthURL: 'https://login.tailscale.com/a/0123456789ab',
    });
    expect(state(ok(signing))).toEqual({ state: 'signed-out', url: 'https://login.tailscale.com/a/0123456789ab' });
    // its service stopped (recorded): nothing on stdout, exit 1
    expect(state(failed(fixture('status-not-running.txt')))).toEqual({ state: 'not-running' });
    // Windows' words for it (recorded on Windows 11, 1.104.7, its service stopped)
    expect(state(failed(fixture('status-not-running-windows.txt')))).toEqual({ state: 'not-running' });
    expect(state(up({ BackendState: 'Stopped' }))).toEqual({ state: 'stopped' });
    expect(state(up({ BackendState: 'NeedsMachineAuth' }))).toEqual({ state: 'needs-approval' });
    expect(state(up({ BackendState: 'InUseOtherUser' }))).toEqual({ state: 'other-user' });
    expect(state(up({ BackendState: 'Starting' }))).toEqual({ state: 'starting' });
    expect(state(up({ BackendState: 'NoState' }))).toEqual({ state: 'starting' });
  });

  it('needs the tailnet’s HTTPS certificates before it can serve', () => {
    expect(state(up({ CertDomains: null }))).toEqual({ state: 'no-https', host: HOST });
    const noName = JSON.parse(running());
    noName.Self.DNSName = '';
    expect(state(ok(JSON.stringify(noName)))).toEqual({ state: 'no-https', host: '' });
  });

  it('is on only while Serve proxies the tailnet port to this HO[LO]', () => {
    expect(state(up(), ok('{}'))).toEqual({ state: 'off', url: URL_ });
    expect(state(up(), ok(serving('http://127.0.0.1:47800')))).toEqual({ state: 'on', url: URL_ });
    expect(state(up(), ok(serving('http://127.0.0.1:3000')))).toEqual({
      state: 'port-taken',
      url: URL_,
      serves: 'http://127.0.0.1:3000',
    });
    // the port used another way (TCP forwarding, say)
    expect(state(up(), ok(JSON.stringify({ TCP: { '47801': { TCPForward: '127.0.0.1:22' } } })))).toEqual({
      state: 'port-taken',
      url: URL_,
      serves: 'something else',
    });
    // another port served is nobody's business here
    expect(state(up(), ok(serving('http://127.0.0.1:47800', 443)))).toEqual({ state: 'off', url: URL_ });
    expect(servedAt('not json', HOST, 47801)).toBeNull();
  });

  it('asks only what it needs, and knows a computer without Tailscale', async () => {
    expect(await readTailnet(null, PORTS)).toEqual({ state: 'not-installed' });
    const signedOut = fake({ 'status --json': ok(fixture('status-signed-out.json')) });
    expect(await readTailnet(signedOut.run, PORTS)).toMatchObject({ state: 'signed-out' });
    expect(signedOut.asked).toEqual(['status --json']);
    const on = fake({ 'status --json': ok(running()), 'serve status --json': ok(serving('http://127.0.0.1:47800')) });
    expect(await readTailnet(on.run, PORTS)).toEqual({ state: 'on', url: URL_ });
    expect(on.asked).toEqual(['status --json', 'serve status --json']);
    const gone = fake({ 'status --json': { code: null, stdout: '', stderr: 'spawn tailscale ENOENT' } });
    expect(await readTailnet(gone.run, PORTS)).toEqual({ state: 'not-installed' });
  });

  it('links the tailnet address only while it serves this HO[LO] (holo pair)', () => {
    expect(tailnetOrigin(running(), serving('http://127.0.0.1:47800'), 47801, 47800)).toBe(URL_);
    expect(tailnetOrigin(running(), serving('http://127.0.0.1:3000'), 47801, 47800)).toBeNull();
    expect(tailnetOrigin(fixture('status-signed-out.json'), '{}', 47801, 47800)).toBeNull();
  });
});

describe('turning it on and off', () => {
  const SERVE_ON = 'serve --bg --https=47801 http://127.0.0.1:47800';

  it('serves HO[LO] on the tailnet, and takes only its own off again', async () => {
    let serve = '{}';
    const t = fake({
      'status --json': ok(running()),
      'serve status --json': {
        code: 0,
        get stdout() {
          return serve;
        },
        stderr: '',
      } as Said,
      [SERVE_ON]: () => {
        serve = serving('http://127.0.0.1:47800');
        return ok(
          'Available within your tailnet:\n\nhttps://studio.example.ts.net:47801/\n|-- proxy http://127.0.0.1:47800\n',
        );
      },
      'serve --https=47801 off': () => {
        serve = '{}';
        return ok('');
      },
    });
    expect(await tailnetOn(t.run, PORTS)).toEqual({ state: 'on', url: URL_ });
    expect(t.asked).toContain(SERVE_ON);
    // on already: nothing more
    t.asked.length = 0;
    expect(await tailnetOn(t.run, PORTS)).toEqual({ state: 'on', url: URL_ });
    expect(t.asked).not.toContain(SERVE_ON);
    expect(await tailnetOff(t.run, PORTS)).toEqual({ state: 'off', url: URL_ });
    expect(t.asked).toContain('serve --https=47801 off');
  });

  it('leaves another program’s port alone, on or off', async () => {
    const t = fake({ 'status --json': ok(running()), 'serve status --json': ok(serving('http://127.0.0.1:3000')) });
    expect(await tailnetOn(t.run, PORTS)).toMatchObject({ state: 'port-taken' });
    expect(await tailnetOff(t.run, PORTS)).toMatchObject({ state: 'port-taken' });
    expect(t.asked.filter((a) => !a.startsWith('status') && !a.startsWith('serve status'))).toEqual([]);
  });

  it('says when Linux needs the operator set once (recorded refusal)', async () => {
    const t = fake({
      'status --json': ok(running()),
      'serve status --json': ok('{}'),
      [SERVE_ON]: failed(fixture('up-access-denied.txt')),
    });
    expect(await tailnetOn(t.run, PORTS)).toEqual({
      state: 'operator',
      command: 'sudo tailscale set --operator=$USER',
    });
  });

  it('passes on the link that turns the tailnet’s HTTPS on, and serves once it is', async () => {
    let certs: string[] | null = null;
    const links: string[] = [];
    let serve = '{}';
    const t = fake({
      'status --json': {
        code: 0,
        get stdout() {
          return running({ CertDomains: certs });
        },
        stderr: '',
      } as Said,
      'serve status --json': {
        code: 0,
        get stdout() {
          return serve;
        },
        stderr: '',
      } as Said,
      // as Tailscale's CLI prints a feature's link (serve_v2.go): its words, then the link; then it waits
      [SERVE_ON]: (o) => {
        o.onOutput?.('\nServe is not enabled on your tailnet.\nTo enable, visit:\n');
        o.onOutput?.('\n         https://login.tailscale.com/f/serve?node=nEXAMPLE1CNTRL\n\n');
        certs = [HOST];
        serve = serving('http://127.0.0.1:47800');
        return ok('');
      },
    });
    expect(await readTailnet(t.run, PORTS)).toEqual({ state: 'no-https', host: HOST });
    expect(await tailnetOn(t.run, PORTS, { onLink: (u) => links.push(u) })).toEqual({ state: 'on', url: URL_ });
    expect(links).toEqual(['https://login.tailscale.com/f/serve?node=nEXAMPLE1CNTRL']);
    expect(tailscaleLink('To authenticate, visit:\n\n\thttps://login.tailscale.com/a/0123456789ab\n')).toBe(
      'https://login.tailscale.com/a/0123456789ab',
    );
  });

  it('reports a sign-out, a stopped service, or a refusal it doesn’t know as such', async () => {
    const out = fake({ 'status --json': ok(fixture('status-signed-out.json')) });
    expect(await tailnetOn(out.run, PORTS)).toEqual({ state: 'signed-out', url: null });
    const stopped = fake({ 'status --json': failed(fixture('status-not-running.txt')) });
    expect(await tailnetOn(stopped.run, PORTS)).toEqual({ state: 'not-running' });
    expect(await tailnetOff(stopped.run, PORTS)).toEqual({ state: 'not-running' });
    const odd = fake({
      'status --json': ok(running()),
      'serve status --json': ok('{}'),
      [SERVE_ON]: failed('error: something unexpected'),
    });
    expect(await tailnetOn(odd.run, PORTS)).toEqual({ state: 'failed', said: 'error: something unexpected' });
  });
});

describe('the first request to its tailnet address', () => {
  /** A stand-in for Serve: answers each request `ms` later (never, given null). */
  async function serve(ms: number | null) {
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url} ${req.headers.connection}`);
      if (ms !== null) setTimeout(() => res.end('{"ok":true}'), ms);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const close = () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    };
    return { url, asked, close };
  }

  it('waits as long as Tailscale takes to get the certificate, on a connection of its own', async () => {
    const s = await serve(300);
    try {
      const t = Date.now();
      expect(await warmCertificate(s.url, { timeoutMs: 10_000 })).toBe(true);
      expect(Date.now() - t).toBeGreaterThanOrEqual(250);
      // (closed once answered: nothing is kept open)
      expect(s.asked).toEqual(['GET /api/health close']);
    } finally {
      await s.close();
    }
    // generous: well past the 12 s or so Tailscale was seen to take
    expect(WARM_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('gives up after its time, when stopped, or with nothing there; never throwing', async () => {
    const s = await serve(null);
    const t = Date.now();
    expect(await warmCertificate(s.url, { timeoutMs: 200 })).toBe(false);
    expect(Date.now() - t).toBeLessThan(5000);
    const stop = new AbortController();
    const asked = warmCertificate(s.url, { signal: stop.signal });
    setTimeout(() => stop.abort(), 50);
    expect(await asked).toBe(false);
    expect(await warmCertificate(s.url, { signal: AbortSignal.abort() })).toBe(false);
    await s.close();
    expect(await warmCertificate(s.url, { timeoutMs: 10_000 })).toBe(false);
    expect(await warmCertificate(`ftp://${HOST}:47801`)).toBe(false);
    expect(await warmCertificate('not an address')).toBe(false);
  });
});

describe('its command', () => {
  it('is found on PATH, or where its installer puts it', () => {
    const at =
      (...paths: string[]) =>
      (p: string) =>
        paths.includes(p);
    expect(findTailscale({ PATH: '/opt/bin:/usr/bin' }, 'linux', at('/opt/bin/tailscale', '/usr/bin/tailscale'))).toBe(
      '/opt/bin/tailscale',
    );
    // a runner started before Tailscale was installed has an older PATH
    expect(findTailscale({ PATH: '/opt/bin' }, 'linux', at('/usr/sbin/tailscale'))).toBe('/usr/sbin/tailscale');
    expect(findTailscale({ PATH: '' }, 'darwin', at('/Applications/Tailscale.app/Contents/MacOS/Tailscale'))).toBe(
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    );
    const win = findTailscale({ Path: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' }, 'win32', (p) =>
      p.replace(/\\/g, '/').endsWith('Program Files/Tailscale/tailscale.exe'),
    );
    expect(win?.replace(/\\/g, '/')).toBe('C:/Program Files/Tailscale/tailscale.exe');
    expect(findTailscale({ PATH: '/opt/bin' }, 'linux', () => false)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'runs with its output heard as it comes, and is stopped at its time',
    async () => {
      const dir = temp();
      const bin = join(dir, 'tailscale');
      writeFileSync(bin, '#!/bin/sh\necho "first $*"\nsleep 5\necho never\n');
      chmodSync(bin, 0o755);
      const heard: string[] = [];
      const t0 = Date.now();
      const said = await tailscale(bin)(['serve', 'status'], { timeoutMs: 600, onOutput: (t) => heard.push(t) });
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(said.code).toBeNull();
      expect(heard.join('')).toBe('first serve status\n');
      const controller = new AbortController();
      const stopped = tailscale(bin)(['up'], { signal: controller.signal });
      setTimeout(() => controller.abort(), 200);
      expect((await stopped).stdout).toBe('first up\n');
      expect((await tailscale(join(dir, 'missing'))(['status'])).code).toBeNull();
    },
  );
});

describe('what it tells the person', () => {
  const each: TailnetState[] = [
    { state: 'not-installed' },
    { state: 'not-running' },
    { state: 'signed-out', url: null },
    { state: 'needs-approval' },
    { state: 'other-user' },
    { state: 'stopped' },
    { state: 'starting' },
    { state: 'no-https', host: HOST },
    { state: 'port-taken', url: URL_, serves: 'http://127.0.0.1:3000' },
    { state: 'off', url: URL_ },
    { state: 'on', url: URL_ },
  ];

  it('has words for every state, and what to do next', () => {
    for (const s of each) expect(tailnetSays(s, 'linux').length, s.state).toBeGreaterThan(0);
    expect(tailnetSays({ state: 'not-installed' }, 'win32').join('\n')).toContain(
      'https://tailscale.com/download/windows',
    );
    // Linux: the first sign-in needs sudo (an operator alone can't sign in: recorded), and sets the operator too
    expect(tailnetSays({ state: 'signed-out', url: null }, 'linux').join('\n')).toContain(
      'sudo tailscale up --operator=$USER',
    );
    // where it's an app: its own window's buttons don't sign in; the icon's menu does (or tailscale login)
    const windows = tailnetSays({ state: 'signed-out', url: null }, 'win32').join('\n');
    expect(windows).toContain('tailscale login');
    expect(windows).toContain('click the Tailscale icon by the clock (it may be under ^) and choose Log in');
    expect(tailnetSays({ state: 'signed-out', url: null }, 'darwin').join('\n')).toContain('menu bar');
    // signed in before, its key expired: never `tailscale login` (it starts a profile without its settings)
    for (const platform of ['win32', 'darwin'] as const) {
      const expired = tailnetSays({ state: 'signed-out', url: null, expired: true }, platform).join('\n');
      expect(expired, platform).not.toContain('tailscale login');
      expect(expired, platform).toContain('has expired');
      expect(expired, platform).toContain('choose Reauthenticate or Log in');
    }
    expect(tailnetSays({ state: 'signed-out', url: null, expired: true }, 'win32').join('\n')).toContain(
      'by the clock (it may be under ^)',
    );
    expect(tailnetSays({ state: 'signed-out', url: null, expired: true }, 'linux').join('\n')).toContain(
      'sudo tailscale up --operator=$USER',
    );
    // Linux: a line that works with curl or, on a fresh Ubuntu desktop, wget alone
    expect(tailnetSays({ state: 'not-installed' }, 'linux').join('\n')).toContain(TAILSCALE_INSTALL_LINE);
    expect(tailnetSays({ state: 'not-installed' }, 'win32').join('\n')).not.toContain('install.sh');
    expect(tailnetSays({ state: 'signed-out', url: 'https://login.tailscale.com/a/x' }, 'linux').join('\n')).toContain(
      'https://login.tailscale.com/a/x',
    );
    expect(
      tailnetSays({ state: 'operator', command: 'sudo tailscale set --operator=$USER' }, 'linux').join('\n'),
    ).toContain('sudo tailscale set --operator=$USER');
    expect(tailnetSays(each[8] as TailnetState, 'linux', '.env').join('\n')).toContain('HOLO_TAILNET_HTTPS in .env');
  });
});

/** A stand-in `tailscale` on PATH for the scripts: answers from files in `dir`, as Tailscale would. */
function fakeTailscale(dir: string, status: string, serve: string) {
  writeFileSync(join(dir, 'status.json'), status);
  writeFileSync(join(dir, 'serve.json'), serve);
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'tailscale'),
    `#!/bin/sh
case "$*" in
  "status --json") cat '${dir}/status.json' ;;
  "serve status --json") cat '${dir}/serve.json' ;;
  "serve --bg --https=47801 http://127.0.0.1:47800") printf '%s' '${serving('http://127.0.0.1:47800')}' > '${dir}/serve.json' ;;
  "serve --https=47801 off") echo '{}' > '${dir}/serve.json' ;;
  "login --timeout=10m") cat '${dir}/login.txt' >&2; cp '${dir}/signing-in.json' '${dir}/status.json'
    while [ ! -f '${dir}/followed' ]; do sleep 0.05; done
    cp '${dir}/running.json' '${dir}/status.json'; printf 'Success.\n' >&2 ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(join(bin, 'tailscale'), 0o755);
  return bin;
}

describe.skipIf(process.platform === 'win32')('pnpm tailnet, as before', () => {
  const tailnet = (bin: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [join(REPO, 'tools', 'tailnet.mjs'), ...args], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, HOLO_PORT: '47800', HOLO_TAILNET_HTTPS: '47801' },
    });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };

  it('says what it always said, on, off and in between', () => {
    const dir = temp();
    const bin = fakeTailscale(dir, running(), '{}');
    expect(tailnet(bin, 'status')).toEqual({
      code: 0,
      out: `Off (${URL_} would serve http://127.0.0.1:47800)`,
      err: '',
    });
    expect(tailnet(bin, 'on')).toEqual({
      code: 0,
      out: `On: ${URL_}\nOpen it on any device signed in to your Tailscale (with Tailscale on).`,
      err: '',
    });
    expect(tailnet(bin, 'status').out).toBe(`On: ${URL_} → http://127.0.0.1:47800`);
    expect(tailnet(bin, 'off')).toEqual({ code: 0, out: 'Off.', err: '' });
    expect(tailnet(bin, 'off')).toEqual({ code: 0, out: 'Off.', err: '' });
    writeFileSync(join(dir, 'serve.json'), serving('http://127.0.0.1:3000'));
    expect(tailnet(bin, 'status').out).toBe('Port 47801 serves http://127.0.0.1:3000');
    expect(tailnet(bin, 'on')).toEqual({
      code: 1,
      out: '',
      err: 'Tailnet port 47801 already serves http://127.0.0.1:3000. Set HOLO_TAILNET_HTTPS in .env to a free port.',
    });
  });

  it('says Tailscale isn’t connected when it’s signed out, or not there', () => {
    const dir = temp();
    const bin = fakeTailscale(dir, fixture('status-signed-out.json'), '{}');
    for (const c of ['status', 'on', 'off'])
      expect(tailnet(bin, c)).toEqual({
        code: 1,
        out: '',
        err: 'Tailscale is not installed or not connected on this machine.',
      });
  });
});

describe.skipIf(process.platform === 'win32')('holo tailnet', () => {
  /** What `holo tailnet …` printed, and its exit code. */
  async function holo(bin: string, ...args: string[]) {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    try {
      // looked for in `bin` only, never where this computer's own Tailscale may be
      const only = (env: NodeJS.ProcessEnv) => findTailscale(env, 'linux', (p) => p.startsWith(bin) && existsSync(p));
      const code = await tailnetCommand(
        args,
        { PATH: bin, HOLO_PORT: '47800', HOLO_TAILNET_HTTPS: '47801' },
        'holo.env',
        only,
      );
      return { code, out: lines.join('\n') };
    } finally {
      log.mockRestore();
    }
  }

  it('turns HO[LO] on and off on the tailnet, and says where', async () => {
    const dir = temp();
    const bin = fakeTailscale(dir, running(), '{}');
    expect(await holo(bin, 'status')).toEqual({ code: 0, out: `Off. On, your devices open ${URL_}` });
    expect(await holo(bin, 'on')).toEqual({
      code: 0,
      out: `On: ${URL_}\nOpen it on any device signed in to your Tailscale (with Tailscale on).`,
    });
    expect(await holo(bin, 'off')).toEqual({ code: 0, out: 'Off.' });
  });

  it('says what’s in the way, and what to do', async () => {
    const dir = temp();
    const bin = fakeTailscale(dir, fixture('status-signed-out.json'), '{}');
    const said = await holo(bin, 'on');
    expect(said.code).toBe(1);
    expect(said.out).toContain('Tailscale isn’t signed in on this computer.');
    expect((await holo(join(dir, 'nowhere'), 'status')).out).toContain('Tailscale isn’t installed on this computer.');
    expect((await holo(bin, 'sideways')).code).toBe(1);
  });
});

const LOGIN_LINK = 'https://login.tailscale.com/a/0123456789ab';
/** Waits (a little at a time, at most a few seconds) until `done` says so. */
async function until(done: () => boolean) {
  for (let i = 0; i < 250 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
}

describe('signing in, where Tailscale is an app', () => {
  /**
   * A stand-in Tailscale, signed out (`from`: its status): `login` prints `printed` (its link, as on
   * Windows), its status then says `signing`, and it waits until it's followed.
   */
  function signedOut(o: { from?: string; printed?: string; signing?: string } = {}): {
    run: Tailscale;
    asked: string[];
    follow: () => void;
  } {
    let status = ok(o.from ?? fixture('status-signed-out.json'));
    let follow: () => void = () => undefined;
    const asked: string[] = [];
    const run: Tailscale = async (args, opts) => {
      const key = args.join(' ');
      asked.push(key);
      if (key === 'status --json') return status;
      if (key === 'serve status --json') return ok('{}');
      if (args[0] === 'login') {
        opts?.onOutput?.(o.printed ?? fixture('login-windows.txt'));
        status = ok(o.signing ?? fixture('status-signing-in-windows.json'));
        return new Promise((done) => {
          follow = () => {
            status = up();
            done(ok(''));
          };
          opts?.signal?.addEventListener('abort', () => done({ code: null, stdout: '', stderr: '' }));
        });
      }
      return failed(`unexpected ${key}`);
    };
    return { run, asked, follow: () => follow() };
  }

  it('starts tailscale login, passes on its link, and ends where Tailscale is once it’s followed', async () => {
    const t = signedOut();
    const links: string[] = [];
    const going = tailnetLogin(t.run, PORTS, { onLink: (l) => links.push(l) });
    await until(() => links.length > 0);
    expect(links).toEqual([LOGIN_LINK]);
    // (Tailscale's status says it too: what the page shows)
    expect(await readTailnet(t.run, PORTS)).toEqual({ state: 'signed-out', url: LOGIN_LINK });
    // at most ten minutes, by Tailscale's own time (its default waits forever)
    expect(t.asked).toContain('login --timeout=10m');
    t.follow();
    expect(await going).toEqual({ state: 'off', url: URL_ });
  });

  it('never starts tailscale login on a computer signed in before (its key expired, or removed)', async () => {
    // (`login` adds an account: an empty profile, whose settings would replace the computer's)
    const t = signedOut({ from: fixture('status-expired.json') });
    const links: string[] = [];
    expect(await tailnetLogin(t.run, PORTS, { onLink: (l) => links.push(l), linkMs: 30 })).toEqual({
      state: 'signed-out',
      url: null,
      expired: true,
    });
    expect(t.asked).toEqual(['status --json']);
    expect(links).toEqual([]);
  });

  it('passes on a login server’s own link (Headscale, say), as printed or from the status', async () => {
    const own = 'https://headscale.example.com/register/nodekey:0123456789abcdef';
    const signing = JSON.stringify({ ...JSON.parse(fixture('status-signing-in-windows.json')), AuthURL: own });
    // printed as Tailscale prints any login server's
    const printed = signedOut({ printed: `\nTo authenticate, visit:\n\n\t${own}\n\n`, signing });
    const links: string[] = [];
    const going = tailnetLogin(printed.run, PORTS, { onLink: (l) => links.push(l), linkMs: 30 });
    await until(() => links.length > 0);
    await new Promise((r) => setTimeout(r, 80));
    expect(links).toEqual([own]);
    printed.follow();
    expect(await going).toEqual({ state: 'off', url: URL_ });
    // nothing printed it knows, but Tailscale's status has it: kept waiting, not stopped
    const quiet = signedOut({ printed: 'Some other words\n', signing });
    const heard: string[] = [];
    const waiting = tailnetLogin(quiet.run, PORTS, { onLink: (l) => heard.push(l), linkMs: 30 });
    await until(() => heard.length > 0);
    expect(heard).toEqual([own]);
    quiet.follow();
    expect(await waiting).toEqual({ state: 'off', url: URL_ });
    // a link only half printed isn't taken
    expect(signInLink('To authenticate, visit:\n\n\thttps://login.tail')).toBeNull();
    expect(signInLink('To authenticate, visit:\n\n\thttp://plain.example.com/a/1\n')).toBeNull();
  });

  it('starts nothing once it’s signed in, and stops when asked, its link still Tailscale’s', async () => {
    const signedIn = fake({ 'status --json': up(), 'serve status --json': ok('{}') });
    expect(await tailnetLogin(signedIn.run, PORTS)).toEqual({ state: 'off', url: URL_ });
    expect(signedIn.asked.some((a) => a.startsWith('login'))).toBe(false);
    const t = signedOut();
    const stop = new AbortController();
    const going = tailnetLogin(t.run, PORTS, { signal: stop.signal });
    await until(() => t.asked.includes('login --timeout=10m'));
    stop.abort();
    expect(await going).toEqual({ state: 'signed-out', url: LOGIN_LINK });
  });

  it('says so when Tailscale gives no link in time, or refuses', async () => {
    const silent: Tailscale = async (args, o) =>
      args[0] === 'login'
        ? new Promise((done) =>
            o?.signal?.addEventListener('abort', () => done({ code: null, stdout: '', stderr: '' })),
          )
        : ok(fixture('status-signed-out.json'));
    expect(await tailnetLogin(silent, PORTS, { linkMs: 30 })).toEqual({
      state: 'failed',
      said: 'Tailscale didn’t give a link to sign in with.',
    });
    const refusing: Tailscale = async (args) =>
      args[0] === 'login' ? failed('error: something unexpected') : ok(fixture('status-signed-out.json'));
    expect(await tailnetLogin(refusing, PORTS)).toEqual({ state: 'failed', said: 'error: something unexpected' });
  });
});

describe.skipIf(process.platform === 'win32')('signing in, with Tailscale’s command', () => {
  it('passes on the link as login prints it, and ends once it’s followed', async () => {
    const dir = temp();
    const bin = fakeTailscale(dir, fixture('status-signed-out.json'), '{}');
    writeFileSync(join(dir, 'login.txt'), fixture('login-windows.txt'));
    writeFileSync(join(dir, 'signing-in.json'), fixture('status-signing-in-windows.json'));
    writeFileSync(join(dir, 'running.json'), running());
    const run = tailscale(join(bin, 'tailscale'));
    const links: string[] = [];
    const going = tailnetLogin(run, PORTS, { onLink: (l) => links.push(l) });
    await until(() => links.length > 0);
    expect(links).toEqual([LOGIN_LINK]);
    expect(await readTailnet(run, PORTS)).toEqual({ state: 'signed-out', url: LOGIN_LINK });
    writeFileSync(join(dir, 'followed'), '');
    expect(await going).toEqual({ state: 'off', url: URL_ });
  });
});
