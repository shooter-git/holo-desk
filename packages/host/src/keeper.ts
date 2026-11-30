/**
 * Keeps one of HO[LO]'s processes (the server, or the runner) running: started again when it ends,
 * sooner at first and later if it keeps ending, its output kept in its log. Stopping asks it first (a
 * 'stop' on its channel: Windows has no signals to send) and ends it, and whatever it started, only if
 * it hasn't gone after a few seconds. Only Node's own modules here.
 */
import { spawnSync } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import type { RotatingLog } from './logs.ts';

/** A started process, as the keeper needs it (a forked ChildProcess, or a test's stand-in). */
export interface ChildLike extends EventEmitter {
  pid?: number;
  connected?: boolean;
  exitCode: number | null;
  signalCode?: NodeJS.Signals | null;
  stdout?: Readable | null;
  stderr?: Readable | null;
  send?(message: unknown, callback?: (error: Error | null) => void): boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export interface Delays {
  /** Before each start again, while it keeps ending soon after starting (ms). */
  backoff: number[];
  /** When it ended 5 times in 2 minutes. */
  storm: number;
  /** When its port was taken (another HO[LO] on this computer, say). */
  portBusy: number;
  /** Up this long, and the backoff starts over. */
  settled: number;
  /** How long a stop waits for it to go by itself. */
  stopGrace: number;
  /** And once ended by force, how long until a stop gives up waiting for it. */
  abandon: number;
}

export const DELAYS: Delays = {
  backoff: [1000, 2000, 5000, 15_000, 60_000],
  storm: 5 * 60_000,
  portBusy: 60_000,
  settled: 10 * 60_000,
  stopGrace: 10_000,
  abandon: 10_000,
};

export interface KeeperStatus {
  name: string;
  pid: number | null;
  running: boolean;
  since: number | null;
  restarts: number;
}

/** End a process and everything it started (Windows: taskkill /T; elsewhere the whole tree found first,
 * then the process itself before its children, so it can't start new ones meanwhile). */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  const tree = [pid];
  for (let i = 0; i < tree.length && tree.length < 10_000; i++) {
    const children = spawnSync('pgrep', ['-P', String(tree[i])], { encoding: 'utf8' }).stdout ?? '';
    for (const c of children.split(/\s+/)) if (/^\d+$/.test(c)) tree.push(Number(c));
  }
  for (const p of tree) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // gone already
    }
  }
}

export interface KeeperOptions {
  start: () => ChildLike;
  log: RotatingLog;
  say: (line: string) => void;
  delays?: Delays;
  now?: () => number;
  killTree?: (pid: number) => void;
}

export class Keeper {
  readonly name: string;
  private readonly o: KeeperOptions;
  private child: ChildLike | null = null;
  private since: number | null = null;
  private failures = 0;
  private ends: number[] = [];
  private restarts = 0;
  private timer: NodeJS.Timeout | null = null;
  /** Halting it now: an end isn't a crash, and it isn't started again by itself. */
  private halting: Promise<void> | null = null;
  private restarting: Promise<void> | null = null;
  /** Stopped for good (the supervisor is stopping): nothing starts it again. */
  private closed = false;
  private portBusy = false;

  constructor(name: string, o: KeeperOptions) {
    this.name = name;
    this.o = o;
  }

  private get d(): Delays {
    return this.o.delays ?? DELAYS;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  start(): void {
    if (this.closed || this.child) return;
    this.portBusy = false;
    let child: ChildLike;
    try {
      child = this.o.start();
    } catch (err) {
      this.o.say(`${this.name} couldn't start: ${err instanceof Error ? err.message : String(err)}`);
      this.ended(null, null, null);
      return;
    }
    this.child = child;
    this.since = this.now();
    this.o.say(`${this.name} started (pid ${child.pid ?? '?'})`);
    const log = this.o.log;
    const from = (stream: 'out' | 'err') => (d: Buffer | string) => {
      if (/EADDRINUSE/.test(d.toString())) this.portBusy = true;
      log.chunk(d, stream);
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', from('out'));
    child.stderr?.on('data', from('err'));
    child.once('close', () => {
      log.flush('out');
      log.flush('err');
    });
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => this.ended(child, code, signal));
    // a process that couldn't be started has no pid and never exits: it ended
    child.on('error', (err: Error) => {
      this.o.say(`${this.name}: ${err.message}`);
      if (!child.pid) this.ended(child, null, null);
    });
  }

  private ended(child: ChildLike | null, code: number | null, signal: NodeJS.Signals | null): void {
    if (child && this.child !== child) return;
    this.child = null;
    const up = this.since === null ? 0 : this.now() - this.since;
    this.since = null;
    if (this.halting || this.closed) return;
    const now = this.now();
    if (up >= this.d.settled) this.failures = 0;
    this.failures++;
    this.ends = [...this.ends.filter((t) => now - t < 2 * 60_000), now];
    let wait: number;
    let why = '';
    if (this.portBusy) {
      wait = this.d.portBusy;
      why = ': its port is in use by something else (another HO[LO] on this computer?)';
    } else if (this.ends.length >= 5) {
      wait = this.d.storm;
      why = ': it keeps ending, so it waits longer';
    } else {
      wait = this.d.backoff[Math.min(this.failures - 1, this.d.backoff.length - 1)] ?? 1000;
    }
    const how = child ? (signal ?? `exit ${code}`) : 'not started';
    this.o.say(
      `${this.name} ended (${how}) after ${Math.round(up / 1000)} s; starting it again in ${Math.round(wait / 1000)} s${why}`,
    );
    this.timer = setTimeout(() => {
      this.timer = null;
      this.restarts++;
      this.start();
    }, wait);
  }

  /** Stop it for good: asked first, ended (and what it started) if it hasn't gone after the grace. */
  async stop(): Promise<void> {
    this.closed = true;
    await this.halt();
  }

  /** Stop it and start it again. Asked again meanwhile, it's the same restart. */
  restart(): Promise<void> {
    if (!this.restarting) {
      const p = (async () => {
        await this.halt();
        this.failures = 0;
        this.ends = [];
        this.start(); // not if it was stopped for good meanwhile
      })();
      this.restarting = p;
      const clear = () => {
        if (this.restarting === p) this.restarting = null;
      };
      p.then(clear, clear);
    }
    return this.restarting;
  }

  /** Stop what runs now, and any start again that's waiting. One halt at a time. */
  private halt(): Promise<void> {
    if (!this.halting) {
      const p = this.halted();
      this.halting = p;
      const clear = () => {
        if (this.halting === p) this.halting = null;
      };
      p.then(clear, clear);
    }
    return this.halting;
  }

  private async halted(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode) return;
    let resolveGone: () => void = () => undefined;
    const gone = new Promise<void>((resolve) => {
      resolveGone = resolve;
      child.once('exit', () => resolve());
    });
    const ask = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // gone already
      }
    };
    if (child.connected && child.send) {
      try {
        child.send('stop', (err: Error | null) => err && ask());
      } catch {
        ask();
      }
    } else ask();
    const late = setTimeout(() => {
      this.o.say(`${this.name} didn't stop within ${Math.round(this.d.stopGrace / 1000)} s: ending it`);
      if (child.pid) (this.o.killTree ?? killTree)(child.pid);
      else child.kill('SIGKILL');
    }, this.d.stopGrace);
    // and if even that doesn't end it, it's left: a stop never hangs
    const never = setTimeout(() => {
      this.o.say(`${this.name} (pid ${child.pid ?? '?'}) didn't end: leaving it`);
      if (this.child === child) this.child = null;
      resolveGone();
    }, this.d.stopGrace + this.d.abandon);
    await gone;
    clearTimeout(late);
    clearTimeout(never);
    this.o.say(`${this.name} stopped`);
  }

  status(): KeeperStatus {
    return {
      name: this.name,
      pid: this.child?.pid ?? null,
      running: this.child !== null,
      since: this.since,
      restarts: this.restarts,
    };
  }
}
