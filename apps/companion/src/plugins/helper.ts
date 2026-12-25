/**
 * A plugin helper process (holo-plugins, or a format module speaking its protocol), as the main
 * thread sees it: control messages out and answers back as JSON lines, events as they happen, and
 * its end (it crashed, or was told to go).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { helperBytes } from './layout.ts';

export interface HelperStart {
  /** The executable, and anything before its own arguments (`arch -x86_64` for an Intel-only plugin on Apple silicon). */
  exe: string;
  prefix?: string[];
  /** Arguments it takes before its own (a format module's). */
  args?: string[];
  slots: number;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  /** How long it may take to say it's ready, ms. */
  readyMs?: number;
}

// biome-ignore lint/suspicious/noExplicitAny: answers are the helper's JSON
export type Answer = Record<string, any>;

/**
 * The helper's messages, a line each, ended by "\n" and nothing else: node:readline ends one at U+2028 and
 * U+2029 too, which the helper writes as they are when a plugin's own words have one (a parameter's name).
 */
function eachMessage(stdout: NodeJS.ReadableStream, fn: (line: string) => void): void {
  let rest = '';
  stdout.setEncoding('utf8');
  stdout.on('data', (chunk: string) => {
    // (only what just came is searched: a plugin's state can be a message of several MB)
    let from = 0;
    for (let i = chunk.indexOf('\n'); i >= 0; i = chunk.indexOf('\n', from)) {
      const line = rest + chunk.slice(from, i);
      rest = '';
      from = i + 1;
      fn(line);
    }
    rest += chunk.slice(from);
  });
  stdout.on('end', () => {
    if (rest) fn(rest);
  });
}

let made = 0;

/** A name for a helper's shared memory: short (macOS allows 31 characters), and this process's own. */
export function shmName(): string {
  made++;
  return `hp${process.pid.toString(36)}${made.toString(36)}${randomBytes(3).toString('hex')}`;
}

export class Helper extends EventEmitter {
  readonly shm: string;
  readonly slots: number;
  readonly bytes: number;
  readonly exe: string;
  private child: ChildProcess;
  private next = 1;
  private waiting = new Map<
    number,
    { resolve: (a: Answer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private gone = false;
  exitCode: number | null = null;
  exitSignal: string | null = null;
  /** Ended because it was told to (quit, or killed as hung): not a crash. */
  intended = false;

  private constructor(child: ChildProcess, shm: string, slots: number, exe: string) {
    super();
    this.child = child;
    this.shm = shm;
    this.slots = slots;
    this.bytes = helperBytes(slots);
    this.exe = exe;
  }

  get pid(): number {
    return this.child.pid ?? 0;
  }

  get alive(): boolean {
    return !this.gone;
  }

  static start(opts: HelperStart): Promise<Helper> {
    const shm = shmName();
    const own = [...(opts.args ?? []), 'host', '--shm', shm, '--slots', String(opts.slots)];
    const [cmd, ...pre] = opts.prefix?.length ? [...opts.prefix, opts.exe] : [opts.exe];
    const child = spawn(cmd as string, [...pre, ...own], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: opts.env ?? process.env,
    });
    const h = new Helper(child, shm, opts.slots, opts.exe);
    const log = opts.log ?? (() => {});
    createInterface({ input: child.stderr as NodeJS.ReadableStream }).on('line', (line) =>
      log(`plugin helper: ${line}`),
    );
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        h.kill();
        reject(new Error('The plugin helper didn’t start'));
      }, opts.readyMs ?? 15000);
      let ready = false;
      eachMessage(child.stdout as NodeJS.ReadableStream, (line) => {
        let msg: Answer;
        try {
          msg = JSON.parse(line);
        } catch {
          log(`plugin helper said something unreadable: ${line.slice(0, 200)}`);
          return;
        }
        if (!ready && msg.ev === 'ready') {
          ready = true;
          clearTimeout(timer);
          resolve(h);
          return;
        }
        h.heard(msg);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        if (!ready) reject(err);
      });
      child.on('exit', (code, signal) => {
        h.gone = true;
        h.exitCode = code;
        h.exitSignal = signal;
        clearTimeout(timer);
        for (const w of h.waiting.values()) {
          clearTimeout(w.timer);
          w.reject(new Error('The plugin helper ended'));
        }
        h.waiting.clear();
        if (!ready) reject(new Error(`The plugin helper ended before it started (${signal ?? code})`));
        else h.emit('exit', code, signal);
      });
      // a helper never outlives a broken pipe (the Engine gone): writing to one that ended is ignored
      child.stdin?.on('error', () => {});
    });
  }

  private heard(msg: Answer): void {
    if (typeof msg.id === 'number') {
      const w = this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.error) w.reject(new Error(String(msg.error)));
      else w.resolve(msg);
      return;
    }
    if (typeof msg.ev === 'string') this.emit('event', msg);
  }

  /** One control message; the answer, or an error (its own, or the helper's having ended). */
  call(op: string, args: Answer = {}, timeoutMs = 30000): Promise<Answer> {
    if (this.gone) return Promise.reject(new Error('The plugin helper has ended'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`The plugin helper didn’t answer "${op}" in time`));
      }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      this.child.stdin?.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  }

  /** Asked to go; killed if it doesn't within a second. */
  async quit(): Promise<void> {
    if (this.gone) return;
    this.intended = true;
    try {
      await this.call('quit', {}, 2000);
    } catch {
      // gone already, or hung: killed below
    }
    await new Promise<void>((resolve) => {
      if (this.gone) return resolve();
      const timer = setTimeout(() => {
        this.kill();
        resolve();
      }, 1000);
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  kill(): void {
    if (this.gone) return;
    this.intended = true;
    this.child.kill('SIGKILL');
  }
}
