/**
 * Settings › Other devices: HO[LO] on the person's tailnet (Tailscale Serve), so their laptop, tablet
 * and phone reach it over HTTPS. The server runs no commands: the runner on this computer reads and
 * drives Tailscale (`host-tailnet` → `host-tailnet-state`, @holo/host/tailnet-runner), and this keeps
 * what it last said.
 *
 *   GET  /api/host/devices   where things stand (the runner is asked for a fresh look, briefly waited for)
 *   POST /api/host/tailnet   {on: true|false}, {login: true} or {cancel: true}: only from a browser on this computer
 *
 * Turning it on opens the studio to every device on the tailnet, so only someone at this computer may:
 * the request comes from this computer's loopback, for a loopback name, from a page on a loopback name,
 * and through no proxy (Tailscale Serve's own requests come from 127.0.0.1 too, but name the tailnet
 * address and carry its forwarding and Tailscale-User headers).
 */
import { type HostDevices, httpsLink, tailnetChange } from '@holo/host/tailnet-state';
import { type Install, startRunner } from '@holo/host/words';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Live } from './live.ts';

const LOOPBACK_ADDRESS = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;
const LOOPBACK_HOST = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d{1,5})?$/i;
/** What a proxy (Tailscale Serve, Caddy, Traefik, Docker's) adds: none of them reach these routes as "here". */
const PROXIED = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'x-real-ip',
  'tailscale-user-login',
  'tailscale-user-name',
  'tailscale-user-profile-pic',
  'tailscale-headers-info',
];

/** Whether a request comes from a browser on this computer, straight (`page`: and from one of its pages). */
export function fromThisComputer(req: FastifyRequest, page = false): boolean {
  if (!LOOPBACK_ADDRESS.test(req.socket.remoteAddress ?? '')) return false;
  if (!LOOPBACK_HOST.test(req.headers.host ?? '')) return false;
  if (PROXIED.some((h) => req.headers[h] !== undefined)) return false;
  if (!page) return true;
  // the page is this server's own (not another program's on this computer): its origin is the Host asked for
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host).toLowerCase();
  } catch {
    return false;
  }
}

const PLATFORM = /^[a-z0-9]{2,16}$/;

/** What became of an ask: answered, not answered in time, or no runner here to ask. */
type Asked = 'answered' | 'quiet' | 'none';

export function hostDevicesRoutes(app: FastifyInstance, o: { live: Live; install: Install; answerMs?: number }) {
  let last: Omit<HostDevices, 'install' | 'runner' | 'runnerState' | 'here' | 'signIn'> & { at: number } = {
    tailnet: null,
    problem: null,
    link: null,
    working: null,
    gettingCertificate: false,
    platform: null,
    at: 0,
  };
  /** Each ask waiting for its answer, by its id. */
  const waiting = new Map<string, () => void>();
  let asks = 0;

  o.live.hostTailnet = (client, msg) => {
    // only the runner asked speaks for this computer
    if (client !== o.live.tailnetRunner()) return;
    const state = tailnetChange(msg.state);
    if (!state || state.state === 'operator' || state.state === 'failed') return;
    const problem = msg.problem === null ? null : tailnetChange(msg.problem);
    last = {
      tailnet: state,
      problem: problem?.state === 'operator' || problem?.state === 'failed' ? problem : null,
      // (any https address: a tailnet may sign in with a login server of its own, Headscale say)
      link: httpsLink(msg.link),
      working: msg.working === 'on' || msg.working === 'off' || msg.working === 'login' ? msg.working : null,
      // (a runner before this doesn't say: false)
      gettingCertificate: msg.gettingCertificate === true,
      platform: typeof msg.platform === 'string' && PLATFORM.test(msg.platform) ? msg.platform : null,
      at: Date.now(),
    };
    if (typeof msg.answers === 'string') waiting.get(msg.answers)?.();
  };

  /** Asks the runner, and waits a little for its answer to this ask. */
  const ask = (action: 'look' | 'on' | 'off' | 'login' | 'cancel'): Promise<Asked> => {
    const runner = o.live.tailnetRunner();
    if (!runner) return Promise.resolve('none');
    const id = `t${++asks}`;
    const heard = new Promise<Asked>((done) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        done('quiet');
      }, o.answerMs ?? 4000);
      waiting.set(id, () => {
        clearTimeout(timer);
        waiting.delete(id);
        done('answered');
      });
    });
    o.live.sendTo(runner, { type: 'host-tailnet', action, id });
    return heard;
  };

  // one look at a time, at most every second and a half, however many studios ask
  let looking: Promise<Asked> | null = null;
  let lookedAt = 0;
  const look = async () => {
    if (!o.live.tailnetRunner()) return;
    if (!looking && Date.now() - Math.max(last.at, lookedAt) > 1500) {
      lookedAt = Date.now();
      looking = ask('look').finally(() => {
        looking = null;
      });
    }
    if (looking) await looking;
  };

  const view = (req: FastifyRequest): HostDevices => {
    const tailnetRunner = o.live.tailnetRunner();
    const { state } = o.live.runners();
    const here = fromThisComputer(req);
    const { at: _at, ...said } = last;
    const shown = tailnetRunner
      ? said
      : { tailnet: null, problem: null, link: null, working: null, gettingCertificate: false, platform: null };
    return {
      install: o.install,
      runner: tailnetRunner !== null,
      // a runner here that can't do this: an older one, or one without the key
      runnerState: tailnetRunner ? 'ready' : state === 'ready' ? 'old' : state,
      here,
      signIn: tailnetRunner?.caps?.tailnetLogin === true,
      ...shown,
      // Tailscale's links act for this computer (a sign-in signs it in to whoever follows it): only for its own
      // browser; nor what Tailscale said when it refused, which may have one
      ...(here
        ? {}
        : {
            link: null,
            tailnet: shown.tailnet?.state === 'signed-out' ? { ...shown.tailnet, url: null } : shown.tailnet,
            problem: shown.problem?.state === 'failed' ? { state: 'failed', said: '' } : shown.problem,
          }),
    };
  };

  app.get('/api/host/devices', async (req) => {
    await look();
    return view(req);
  });

  app.post('/api/host/tailnet', async (req, reply) => {
    if (!fromThisComputer(req, true))
      return reply
        .code(403)
        .send({ error: 'Only someone at the computer HO[LO] runs on can turn this on or off, or sign it in' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const action =
      b.cancel === true ? 'cancel' : b.login === true ? 'login' : b.on === true ? 'on' : b.on === false ? 'off' : null;
    if (!action) return reply.code(400).send({ error: 'on is true or false, or login or cancel is true' });
    // (a runner started before HO[LO] was updated would only look)
    if (action === 'login' && o.live.tailnetRunner() && !o.live.tailnetRunner()?.caps?.tailnetLogin)
      return reply.code(409).send({
        error: `The runner here doesn’t start a sign-in yet: ${o.install === 'installer' ? 'restart HO[LO] (holo host restart)' : 'start it again (pnpm runner)'}`,
        reason: 'old-runner',
      });
    const asked = await ask(action);
    if (asked === 'none')
      return reply.code(409).send({ error: `No runner is connected: ${startRunner(o.install)}`, reason: 'no-runner' });
    if (asked === 'quiet')
      return reply.code(504).send({ error: 'The runner on this computer didn’t answer. Try again in a moment.' });
    return view(req);
  });
}
