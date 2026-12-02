/**
 * The runner's part in Settings › Other devices: the server runs no commands, so the runner, on the
 * computer HO[LO] runs on, reads and drives Tailscale when the server asks (`host-tailnet`: `look`,
 * `on`, `off`, `login`, `cancel`), and says where things stand (`host-tailnet-state`) after each look,
 * as a change starts, when Tailscale gives a link to follow, and when the change is done. `login` starts
 * a sign-in as the user the runner runs as (`tailscale login`, where Tailscale is an app): its link is
 * then in Tailscale's status, which the page shows. Once it's turned on, it asks for HO[LO]'s tailnet
 * address itself, in the background, so Tailscale gets the certificate before a device's first visit
 * waits for it (`gettingCertificate` meanwhile; it's on all the same). `stop()`, as the runner stops, ends
 * a change under way, so no `tailscale` it started is left running on its own.
 */
import type { TailnetChange, TailnetState } from './tailnet-state.ts';
import {
  findTailscale,
  readTailnet,
  type Tailscale,
  tailnetLogin,
  tailnetOff,
  tailnetOn,
  tailnetPorts,
  tailscale,
  warmCertificate,
} from './tailscale.ts';

/** What the runner says. */
export interface TailnetReport {
  type: 'host-tailnet-state';
  /** The ask (its `id`) this answers, if any: its look, or the start of its change. */
  answers?: string;
  state: TailnetState;
  /** Why the last change didn't happen (the operator setting on Linux, or Tailscale's refusal); null: none. */
  problem: Extract<TailnetChange, { state: 'operator' | 'failed' }> | null;
  /** A link Tailscale gave while a change waits for it to be followed (turning HTTPS certificates on, signing in). */
  link: string | null;
  /** The change under way, if any. */
  working: 'on' | 'off' | 'login' | null;
  /** Just turned on: its address asked for from here, while Tailscale gets the certificate. */
  gettingCertificate: boolean;
  /** The host's, as Node names it (the words differ: Linux has commands, the others an app). */
  platform: string;
}

export interface TailnetRunnerOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Where Tailscale's command is (looked for each time: it may be installed while HO[LO] runs). */
  find?: () => string | null;
  /** How it's run (tests stand in for it). */
  run?: (bin: string) => Tailscale;
  /** How its tailnet address is first asked for, once it's on (warmCertificate; tests stand in for it). */
  warm?: (url: string, signal: AbortSignal) => Promise<boolean>;
}

export function tailnetRunner(send: (msg: TailnetReport) => void, o: TailnetRunnerOptions = {}) {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const find = o.find ?? (() => findTailscale(env, platform));
  const make = o.run ?? tailscale;
  const warm = o.warm ?? ((url, signal) => warmCertificate(url, { signal }));
  const ports = tailnetPorts(env);
  let working: TailnetReport['working'] = null;
  let link: string | null = null;
  let problem: TailnetReport['problem'] = null;
  /** The state a problem was found in: once it's another, the problem is old news. */
  let problemIn: TailnetState['state'] | null = null;
  let stop: AbortController | null = null;
  /** The first request to its tailnet address, under way. */
  let warming: AbortController | null = null;
  /** The runner is stopping: no change starts. */
  let closed = false;

  const run = (): Tailscale | null => {
    const bin = find();
    return bin ? make(bin) : null;
  };
  // one report at a time, in the order asked, so none says older news than the one before it
  let reports: Promise<void> = Promise.resolve();
  const report = (state?: TailnetState, answers?: string): Promise<void> => {
    reports = reports.then(async () => {
      const now = state ?? (await readTailnet(run(), ports));
      if (problem && now.state !== problemIn) problem = null;
      send({
        type: 'host-tailnet-state',
        ...(answers ? { answers } : {}),
        state: now,
        problem,
        link,
        working,
        gettingCertificate: warming !== null,
        platform,
      });
    });
    return reports;
  };

  /**
   * Its tailnet address asked for in the background (no change waits for it, and however it ends, it's
   * on), then said again where things stand.
   */
  const warmUp = (url: string) => {
    const mine = new AbortController();
    warming = mine;
    void warm(url, mine.signal)
      .catch(() => false)
      .then(() => {
        // (stopped: turned off meanwhile, or the runner stopping)
        if (warming !== mine) return;
        warming = null;
        void report();
      });
  };
  const stopWarming = () => {
    warming?.abort();
    warming = null;
  };

  const change = async (action: 'on' | 'off' | 'login', answers?: string) => {
    stopWarming();
    working = action;
    link = null;
    problem = null;
    stop = new AbortController();
    await report(undefined, answers);
    let done: TailnetChange;
    const onLink = (url: string) => {
      link = url;
      void report();
    };
    try {
      done =
        action === 'on'
          ? await tailnetOn(run(), ports, { signal: stop.signal, onLink })
          : action === 'login'
            ? await tailnetLogin(run(), ports, { signal: stop.signal, onLink })
            : await tailnetOff(run(), ports);
    } catch (err) {
      done = { state: 'failed', said: err instanceof Error ? err.message : String(err) };
    }
    working = null;
    stop = null;
    link = null;
    if (done.state === 'operator' || done.state === 'failed') {
      problem = done;
      const now = await readTailnet(run(), ports);
      problemIn = now.state;
      await report(now);
    } else {
      if (action === 'on' && done.state === 'on' && !closed) warmUp(done.url);
      await report(done);
    }
  };

  return {
    /** What the runner's hello adds to its caps: it can do this, and start a sign-in. */
    caps: { tailnet: true, tailnetLogin: true } as const,
    /** Whether `msg` was for it (it's then handled; the answer comes as a `host-tailnet-state`). */
    handle(msg: Record<string, unknown>): boolean {
      if (msg.type !== 'host-tailnet') return false;
      const action = msg.action;
      const answers = typeof msg.id === 'string' && msg.id.length <= 64 ? msg.id : undefined;
      // stopping a change: its end is the answer; with none under way, where things stand
      if (action === 'cancel' && stop) {
        const asked = answers;
        stop.abort();
        if (asked) void report(undefined, asked);
      } else if ((action === 'on' || action === 'off' || action === 'login') && !working && !closed)
        void change(action, answers);
      // a look, or a change asked while another is under way: where things stand
      else void report(undefined, answers);
      return true;
    },
    /**
     * The runner is stopping: the change under way ends now (its `tailscale`, which may wait up to ten
     * minutes for a link to be followed, is stopped at once: the process exits right after this).
     */
    stop(): void {
      closed = true;
      stop?.abort();
      stopWarming();
    },
  };
}
