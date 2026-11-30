/**
 * Tailscale, as HO[LO] uses it to reach other devices: Tailscale Serve proxies
 * `https://<this computer>.<tailnet>.ts.net:<port>` to the studio on this computer, with a trusted
 * certificate, to devices signed in to the same tailnet only. Nothing else in Tailscale's configuration
 * changes. Shared by `holo tailnet`, `pnpm tailnet` (tools/tailnet.mjs), `holo pair` and the runner.
 *
 * Only Node built-ins here: tools/tailnet.mjs imports this file by its path in a checkout.
 *
 * What Tailscale says in each state is recorded in packages/host/test/fixtures/tailscale (from a fresh
 * install on Ubuntu 24.04, 1.104.7, and a running one), with the messages its CLI's source prints.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';

/** HO[LO]'s port on this computer, and the tailnet's HTTPS port that serves it (`HOLO_TAILNET_HTTPS`). */
export interface TailnetPorts {
  local: number;
  https: number;
}

export const tailnetPorts = (env: NodeJS.ProcessEnv = process.env): TailnetPorts => ({
  local: Number(env.HOLO_PORT || 47800),
  https: Number(env.HOLO_TAILNET_HTTPS || 47801),
});

/** Where Tailscale's installers put its command, when PATH doesn't have it (a runner started before). */
export function tailscaleCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  // the paths of the computer named, whichever this is (the tests name each)
  const win = platform === 'win32';
  const { join } = win ? win32 : posix;
  const path = (win ? (env.Path ?? env.PATH) : (env.PATH ?? env.Path)) ?? '';
  const onPath = path
    .split(win ? ';' : ':')
    .filter(Boolean)
    .map((dir) => join(dir, win ? 'tailscale.exe' : 'tailscale'));
  const fixed = win
    ? [join(env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
    : platform === 'darwin'
      ? [
          '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
          '/usr/local/bin/tailscale',
          '/opt/homebrew/bin/tailscale',
        ]
      : ['/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale'];
  return [...onPath, ...fixed];
}

/** Tailscale's command on this computer, or null: it isn't installed. */
export function findTailscale(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | null {
  return tailscaleCandidates(env, platform).find((p) => exists(p)) ?? null;
}

/** What one `tailscale …` said. `code` null: it didn't finish (stopped after its time, or couldn't start). */
export interface Said {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `tailscale <args>`, telling `onOutput` what it prints as it prints it, for at most `timeoutMs`. */
export type Tailscale = (
  args: string[],
  o?: { timeoutMs?: number; onOutput?: (text: string) => void; signal?: AbortSignal },
) => Promise<Said>;

/** The real one: `bin` run with no shell and no window, its input closed. */
export function tailscale(bin: string): Tailscale {
  return (args, o = {}) =>
    new Promise((done) => {
      let stdout = '';
      let stderr = '';
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      // stopped (its time, or `signal`): done when it exits, whatever still holds its output open
      let stopped = false;
      const stop = () => {
        stopped = true;
        child.kill();
      };
      const timer = setTimeout(stop, o.timeoutMs ?? 10_000);
      o.signal?.addEventListener('abort', stop);
      child.stdout.setEncoding('utf8').on('data', (t: string) => {
        stdout += t;
        o.onOutput?.(t);
      });
      child.stderr.setEncoding('utf8').on('data', (t: string) => {
        stderr += t;
        o.onOutput?.(t);
      });
      let ended = false;
      const end = (code: number | null) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', stop);
        done({ code, stdout, stderr });
      };
      child.on('error', (err) => {
        stderr += String(err.message);
        end(null);
      });
      child.on('exit', () => {
        if (stopped) end(null);
      });
      child.on('close', (code) => end(stopped ? null : code));
    });
}

/**
 * Where HO[LO] stands on the tailnet:
 * - `not-installed`: no Tailscale here (installing it needs an administrator);
 * - `not-running`: installed, but its service (tailscaled) isn't running;
 * - `signed-out`: this computer isn't signed in to a tailnet (`url`: a sign-in under way);
 * - `needs-approval`: signed in, waiting for the tailnet's admin to approve this computer;
 * - `other-user`: Tailscale here is signed in by another user of this computer (Windows);
 * - `stopped`: signed in, but Tailscale is turned off here;
 * - `starting`: on its way up;
 * - `no-https`: on, but the tailnet doesn't give its devices HTTPS certificates (a setting in its admin
 *   console, which Serve needs; `tailscale serve` offers a link to turn it on);
 * - `port-taken`: the tailnet port HO[LO] uses already serves something else;
 * - `off`: ready, and not serving HO[LO] (`url`: where it would);
 * - `on`: serving HO[LO] at `url`.
 */
export type TailnetState =
  | { state: 'not-installed' }
  | { state: 'not-running' }
  | { state: 'signed-out'; url: string | null }
  | { state: 'needs-approval' }
  | { state: 'other-user' }
  | { state: 'stopped' }
  | { state: 'starting' }
  | { state: 'no-https'; host: string }
  | { state: 'port-taken'; url: string; serves: string }
  | { state: 'off'; url: string }
  | { state: 'on'; url: string };

const json = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** This computer's tailnet name from `tailscale status --json` (no trailing dot), or null. */
export function tailnetHost(status: string): string | null {
  const self = json(status)?.Self;
  const host = String((isObject(self) && self.DNSName) || '').replace(/\.$/, '');
  return /^[\w-]+(\.[\w-]+)+$/.test(host) ? host : null;
}

/**
 * What the tailnet's HTTPS `port` on `host` serves, from `tailscale serve status --json`: the proxy's
 * target, `'something else'` (a port in use another way), or null (nothing).
 */
export function servedAt(serve: string, host: string, port: number): string | null {
  const config = json(serve);
  if (!config) return null;
  const tcp = isObject(config.TCP) ? config.TCP[String(port)] : undefined;
  const web = isObject(config.Web) ? config.Web[`${host}:${port}`] : undefined;
  const handlers = isObject(web) && isObject(web.Handlers) ? web.Handlers : undefined;
  const root = handlers?.['/'];
  const proxy = isObject(root) && typeof root.Proxy === 'string' ? root.Proxy : null;
  if (proxy) return proxy;
  return tcp || web ? 'something else' : null;
}

/** What Serve proxies to: HO[LO] on this computer. */
export const serveTarget = (ports: TailnetPorts): string => `http://127.0.0.1:${ports.local}`;

/**
 * The address `pnpm tailnet on` serves HO[LO] at (tools/tailnet.mjs), from Tailscale's status and Serve
 * configuration (each as JSON): only while it serves this HO[LO] there.
 */
export function tailnetOrigin(status: string, serve: string, port: number, local: number): string | null {
  const host = tailnetHost(status);
  if (!host) return null;
  return servedAt(serve, host, port) === `http://127.0.0.1:${local}` ? `https://${host}:${port}` : null;
}

/** Whether Tailscale said its service isn't there to ask (not running, or not reachable at all). */
export const notRunning = (said: string): boolean =>
  /failed to connect to local tailscale|doesn't appear to be running|tailscaled\.service not running|is tailscale running/i.test(
    said,
  );

/** Whether Tailscale refused for want of root or the operator setting (Linux). */
export const accessDenied = (said: string): boolean => /access denied/i.test(said) || /--operator=/.test(said);

/** The first `https://login.tailscale.com/…` link in what Tailscale said (a sign-in, or turning a feature on). */
export function tailscaleLink(said: string): string | null {
  return /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/.exec(said)?.[0] ?? null;
}

/** The state, from what `tailscale status --json` and `tailscale serve status --json` said. */
export function tailnetState(status: Said, serve: Said | null, ports: TailnetPorts): TailnetState {
  const s = json(status.stdout);
  if (!s || typeof s.BackendState !== 'string') {
    return notRunning(`${status.stderr}\n${status.stdout}`) || status.code !== 0
      ? { state: 'not-running' }
      : { state: 'starting' };
  }
  switch (s.BackendState) {
    case 'NeedsLogin':
      return { state: 'signed-out', url: typeof s.AuthURL === 'string' && s.AuthURL ? s.AuthURL : null };
    case 'NeedsMachineAuth':
      return { state: 'needs-approval' };
    case 'InUseOtherUser':
      return { state: 'other-user' };
    case 'Stopped':
      return { state: 'stopped' };
    case 'Running':
      break;
    default:
      return { state: 'starting' };
  }
  const host = tailnetHost(status.stdout);
  const certs = Array.isArray(s.CertDomains) ? s.CertDomains : [];
  if (!host || !certs.length) return { state: 'no-https', host: host ?? '' };
  const url = `https://${host}:${ports.https}`;
  const served = serve && serve.code === 0 ? servedAt(serve.stdout, host, ports.https) : null;
  if (served === serveTarget(ports)) return { state: 'on', url };
  if (served) return { state: 'port-taken', url, serves: served };
  return { state: 'off', url };
}

/** Where HO[LO] stands on the tailnet now (`run`: null where Tailscale isn't installed). */
export async function readTailnet(run: Tailscale | null, ports: TailnetPorts): Promise<TailnetState> {
  if (!run) return { state: 'not-installed' };
  const status = await run(['status', '--json']);
  if (status.code === null && /ENOENT/.test(status.stderr)) return { state: 'not-installed' };
  const first = tailnetState(status, null, ports);
  if (first.state !== 'off') return first;
  return tailnetState(status, await run(['serve', 'status', '--json']), ports);
}

/** What turning HO[LO] on (or off) on the tailnet came to: a state, or why it couldn't. */
export type TailnetChange =
  | TailnetState
  /** Linux: changing Serve needs root, or this user as Tailscale's operator (`command`, once). */
  | { state: 'operator'; command: string }
  /** Tailscale refused, saying `said`. */
  | { state: 'failed'; said: string };

/** The command that makes this user Tailscale's operator on Linux, once (Tailscale's own advice). */
export const OPERATOR_COMMAND = 'sudo tailscale set --operator=$USER';

/**
 * Serve HO[LO] on the tailnet. Where the tailnet has HTTPS certificates off, Tailscale prints a link to
 * turn them on and waits until they are: `onLink` gets it, and this waits too (at most `waitMs`, or until
 * `signal`), then serves.
 */
export async function tailnetOn(
  run: Tailscale | null,
  ports: TailnetPorts,
  o: { onLink?: (url: string) => void; waitMs?: number; signal?: AbortSignal } = {},
): Promise<TailnetChange> {
  const now = await readTailnet(run, ports);
  if (!run || (now.state !== 'off' && now.state !== 'no-https')) return now;
  let link: string | null = null;
  let heard = '';
  const said = await run(['serve', '--bg', `--https=${ports.https}`, serveTarget(ports)], {
    timeoutMs: o.waitMs ?? 600_000,
    ...(o.signal ? { signal: o.signal } : {}),
    onOutput: (text) => {
      heard += text;
      const found = link ? null : tailscaleLink(heard);
      if (found) {
        link = found;
        o.onLink?.(found);
      }
    },
  });
  const all = `${said.stdout}\n${said.stderr}`;
  if (said.code !== 0) {
    if (accessDenied(all)) return { state: 'operator', command: OPERATOR_COMMAND };
    if (notRunning(all)) return { state: 'not-running' };
    const after = await readTailnet(run, ports);
    // stopped while it waited for HTTPS to be turned on, or Tailscale changed state meanwhile
    if (after.state !== 'off') return after;
    return { state: 'failed', said: all.trim() };
  }
  return readTailnet(run, ports);
}

/** Stop serving HO[LO] on the tailnet; anything else served there is left alone. */
export async function tailnetOff(run: Tailscale | null, ports: TailnetPorts): Promise<TailnetChange> {
  const now = await readTailnet(run, ports);
  if (!run || now.state !== 'on') return now;
  const said = await run(['serve', `--https=${ports.https}`, 'off']);
  if (said.code !== 0) {
    const all = `${said.stdout}\n${said.stderr}`;
    if (accessDenied(all)) return { state: 'operator', command: OPERATOR_COMMAND };
    return { state: 'failed', said: all.trim() };
  }
  return readTailnet(run, ports);
}

/** Where to get Tailscale for this computer. */
export const tailscaleDownload = (platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32'
    ? 'https://tailscale.com/download/windows'
    : platform === 'darwin'
      ? 'https://tailscale.com/download/mac'
      : 'https://tailscale.com/download/linux';

/**
 * What to tell someone at this computer's terminal about a state or a change, line by line: what it
 * means, and what to do next. `envFile`: where HOLO_TAILNET_HTTPS is set (an installed copy's holo.env,
 * a checkout's .env).
 */
export function tailnetSays(
  s: TailnetChange,
  platform: NodeJS.Platform = process.platform,
  envFile = 'holo.env',
): string[] {
  const linux = platform === 'linux';
  switch (s.state) {
    case 'not-installed':
      return [
        'Tailscale isn’t installed on this computer.',
        `Install it (it needs an administrator, once): ${tailscaleDownload(platform)}`,
        'Then sign in, and sign in to the same Tailscale account on your other devices.',
      ];
    case 'not-running':
      return [
        'Tailscale is installed, but it isn’t running.',
        linux ? 'Start it: sudo systemctl enable --now tailscaled' : 'Open the Tailscale app to start it.',
      ];
    case 'signed-out':
      return [
        'Tailscale isn’t signed in on this computer.',
        ...(s.url
          ? [`Sign in: ${s.url}`]
          : [
              linux
                ? 'Sign in: sudo tailscale up --operator=$USER (once; it also lets HO[LO] turn this on and off)'
                : 'Open the Tailscale app and sign in.',
            ]),
        'Use the same Tailscale account on your other devices.',
      ];
    case 'needs-approval':
      return ['Tailscale is waiting for your tailnet’s admin to approve this computer (in its admin console).'];
    case 'other-user':
      return ['Tailscale on this computer is signed in by another user. Sign in to it as yourself.'];
    case 'stopped':
      return [
        'Tailscale is turned off on this computer.',
        linux ? 'Turn it on: tailscale up' : 'Turn it on in the Tailscale app.',
      ];
    case 'starting':
      return ['Tailscale is starting. Try again in a moment.'];
    case 'no-https':
      return [
        'Your tailnet doesn’t give its devices HTTPS certificates yet, which HO[LO] needs.',
        'Turn HTTPS on in Tailscale’s admin console (DNS › HTTPS Certificates): https://login.tailscale.com/admin/dns',
      ];
    case 'port-taken':
      return [
        `Tailnet port ${new URL(s.url).port} already serves ${s.serves}.`,
        `Set HOLO_TAILNET_HTTPS in ${envFile} to a free port, then try again.`,
      ];
    case 'off':
      return [`Off. On, your devices open ${s.url}`];
    case 'on':
      return [`On: ${s.url}`, 'Open it on any device signed in to your Tailscale (with Tailscale on).'];
    case 'operator':
      return [
        'Tailscale lets only an administrator change what it serves here.',
        `Let HO[LO] do it as you, once: ${s.command}`,
      ];
    case 'failed':
      return ['Tailscale refused:', ...s.said.split('\n').map((l) => `  ${l}`)];
  }
}
