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
  send?(message: unknown): boolean;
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
}

export const DELAYS: Delays = {
  backoff: [1000, 2000, 5000, 15_000, 60_000],
  storm: 5 * 60_000,
  portBusy: 60_000,
  settled: 10 * 60_000,
  stopGrace: 10_000,
};

export interface KeeperStatus {
  name: string;
  pid: number | null;
  running: boolean;
  since: number | null;
  restarts: number;
}

/** End a process and everything it started (Windows: taskkill /T; elsewhere its children first). */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  const children = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout ?? '';
  for (const c of children.split(/\s+/).filter(Boolean)) killTree(Number(c), platform);
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // gone already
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
  private stopping = false;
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
    this.stopping = false;
    this.portBusy = false;
    const child = this.o.start();
    this.child = child;
    this.since = this.now();
    this.o.say(`${this.name} started (pid ${child.pid ?? '?'})`);
    const out = (d: Buffer | string) => {
      if (/EADDRINUSE/.test(d.toString())) this.portBusy = true;
      this.o.log.chunk(d);
    };
    child.stdout?.on('data', out);
    child.stderr?.on('data', out);
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => this.ended(child, code, signal));
  }

  private ended(child: ChildLike, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return;
    this.child = null;
    const up = this.since === null ? 0 : this.now() - this.since;
    this.since = null;
    if (this.stopping) return;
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
    this.o.say(
      `${this.name} ended (${signal ?? `exit ${code}`}) after ${Math.round(up / 1000)} s; starting it again in ${Math.round(wait / 1000)} s${why}`,
    );
    this.timer = setTimeout(() => {
      this.timer = null;
      this.restarts++;
      this.start();
    }, wait);
  }

  /** Stop it: asked first, ended (and what it started) if it hasn't gone after the grace. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode) return;
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    if (child.connected && child.send) child.send('stop');
    else child.kill('SIGTERM');
    const late = setTimeout(() => {
      this.o.say(`${this.name} didn't stop within ${Math.round(this.d.stopGrace / 1000)} s: ending it`);
      if (child.pid) (this.o.killTree ?? killTree)(child.pid);
      else child.kill('SIGKILL');
    }, this.d.stopGrace);
    await gone;
    clearTimeout(late);
    this.o.say(`${this.name} stopped`);
  }

  async restart(): Promise<void> {
    await this.stop();
    this.failures = 0;
    this.ends = [];
    this.start();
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
