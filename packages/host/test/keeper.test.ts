import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { type ChildLike, type Delays, Keeper } from '../src/keeper.ts';
import { RotatingLog } from '../src/logs.ts';
import { removeTemp } from './made-up.ts';

const dir = mkdtempSync(join(tmpdir(), 'holo-keeper-test-'));
afterAll(() => removeTemp(dir));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fast: Delays = { backoff: [20, 40], storm: 400, portBusy: 300, settled: 10_000, stopGrace: 100, abandon: 100 };

/** A stand-in for a forked process: it stops when asked unless told to ignore it. */
class Fake extends EventEmitter implements ChildLike {
  static next = 1000;
  pid = Fake.next++;
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = new PassThrough();
  stderr = new PassThrough();
  asked: unknown[] = [];
  unkillable = false;
  killed: (NodeJS.Signals | number | undefined)[] = [];
  private readonly obey: boolean;
  constructor(obey = true) {
    super();
    this.obey = obey;
  }
  send(m: unknown) {
    this.asked.push(m);
    if (this.obey && m === 'stop') setTimeout(() => this.end(0), 5);
    return true;
  }
  kill(signal?: NodeJS.Signals | number) {
    this.killed.push(signal);
    this.end(null, 'SIGKILL');
    return true;
  }
  end(code: number | null, signal: NodeJS.Signals | null = null) {
    if (this.exitCode !== null || this.signalCode) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.connected = false;
    this.emit('exit', code, signal);
  }
}

function keeper(make: () => Fake, said: string[] = [], killed: number[] = []) {
  const children: Fake[] = [];
  const k = new Keeper('server', {
    start: () => {
      const c = make();
      children.push(c);
      return c;
    },
    // ends the stand-in unless it's one that won't end at all
    log: new RotatingLog(join(dir, `k${Math.random()}.log`)),
    say: (l) => said.push(l),
    delays: fast,
    killTree: (pid) => {
      killed.push(pid);
      const c = children.find((c) => c.pid === pid);
      if (c && !c.unkillable) c.end(null, 'SIGKILL');
    },
  });
  return { k, children };
}

describe('keeping one of HO[LO]’s processes running', () => {
  it('starts it again when it ends, waiting longer each time it ends soon', async () => {
    const said: string[] = [];
    const { k, children } = keeper(() => new Fake(), said);
    k.start();
    children[0]?.end(1);
    await sleep(35);
    expect(children.length).toBe(2);
    children[1]?.end(1);
    await sleep(30);
    expect(children.length).toBe(2); // the second wait is longer (40 ms)
    await sleep(30);
    expect(children.length).toBe(3);
    expect(k.status()).toMatchObject({ running: true, restarts: 2 });
    expect(said.some((l) => l.includes('ended (exit 1)'))).toBe(true);
    await k.stop();
  });

  it('waits longer when its port is taken by something else', async () => {
    const said: string[] = [];
    const { k, children } = keeper(() => new Fake(), said);
    k.start();
    children[0]?.stderr.write('Error: listen EADDRINUSE: address already in use 127.0.0.1:47800\n');
    await sleep(5);
    children[0]?.end(1);
    await sleep(100);
    expect(children.length).toBe(1);
    expect(said.at(-1)).toMatch(/port is in use/);
    await k.stop();
  });

  it('asks it to stop over its channel, and ends it only if it doesn’t go', async () => {
    const killed: number[] = [];
    const polite = keeper(() => new Fake(true), [], killed);
    polite.k.start();
    await polite.k.stop();
    expect(polite.children[0]?.asked).toEqual(['stop']);
    expect(killed).toEqual([]);

    const stubborn = keeper(() => new Fake(false), [], killed);
    stubborn.k.start();
    await stubborn.k.stop();
    expect(stubborn.children[0]?.asked).toEqual(['stop']);
    expect(killed).toEqual([stubborn.children[0]?.pid]);
    // stopped means stopped: it isn't started again
    await sleep(60);
    expect(stubborn.children.length).toBe(1);
  });

  it('restarts once when asked twice at the same time', async () => {
    const { k, children } = keeper(() => new Fake());
    k.start();
    await Promise.all([k.restart(), k.restart()]);
    expect(children.length).toBe(2);
    expect(k.status().pid).toBe(children[1]?.pid);
    await k.stop();
    await sleep(60);
    expect(children.length).toBe(2);
  });

  it('starts nothing once stopped, even when a restart was under way', async () => {
    const { k, children } = keeper(() => new Fake());
    k.start();
    const restarting = k.restart();
    const stopping = k.stop();
    await Promise.all([restarting, stopping]);
    await sleep(60);
    expect(children.length).toBe(1);
    expect(k.status()).toMatchObject({ running: false, pid: null });
  });

  it('cancels a start again that was waiting, when stopped', async () => {
    const { k, children } = keeper(() => new Fake());
    k.start();
    children[0]?.end(1);
    await k.stop();
    await sleep(60);
    expect(children.length).toBe(1);
  });

  it('starts it again when it couldn’t be started at all', async () => {
    const said: string[] = [];
    let n = 0;
    const children: Fake[] = [];
    const k = new Keeper('runner', {
      start: () => {
        if (n++ === 0) throw new Error('spawn EAGAIN');
        const c = new Fake();
        children.push(c);
        return c;
      },
      log: new RotatingLog(join(dir, `t${Math.random()}.log`)),
      say: (l) => said.push(l),
      delays: fast,
    });
    k.start();
    expect(said[0]).toMatch(/couldn't start: spawn EAGAIN/);
    await sleep(40);
    expect(children.length).toBe(1);
    await k.stop();
  });

  it('takes a process that failed to spawn (an error, no pid) as ended', async () => {
    const said: string[] = [];
    const { k, children } = keeper(() => new Fake(), said);
    k.start();
    const first = children[0] as Fake;
    (first as { pid?: number }).pid = undefined;
    first.emit('error', new Error('spawn ENOENT'));
    await sleep(40);
    expect(children.length).toBe(2);
    expect(said.some((l) => l.includes('spawn ENOENT'))).toBe(true);
    // an error from a running process (a failed send, say) is only said
    (children[1] as Fake).emit('error', new Error('channel closed'));
    await sleep(40);
    expect(children.length).toBe(2);
    await k.stop();
  });

  it('gives up on a process that won’t end even by force, rather than hang', async () => {
    const said: string[] = [];
    const killed: number[] = [];
    const { k, children } = keeper(
      () => {
        const c = new Fake(false);
        c.unkillable = true;
        return c;
      },
      said,
      killed,
    );
    k.start();
    await k.stop();
    expect(killed).toEqual([children[0]?.pid]);
    expect(said.at(-2)).toMatch(/didn't end: leaving it/);
    expect(k.status().running).toBe(false);
  });

  it('writes stdout and stderr to the log line by line, each apart', async () => {
    const file = join(dir, `lines${Math.random()}.log`);
    const children: Fake[] = [];
    const k = new Keeper('server', {
      start: () => {
        const c = new Fake();
        children.push(c);
        return c;
      },
      log: new RotatingLog(file, 1e6, 3, () => new Date(0)),
      say: () => undefined,
      delays: fast,
    });
    k.start();
    const c = children[0] as Fake;
    c.stdout.write('out ');
    c.stderr.write('err ');
    c.stdout.write('é\n');
    c.stderr.write('done\n');
    await sleep(10);
    await k.stop();
    const stamp = new Date(0).toISOString();
    expect(readFileSync(file, 'utf8')).toBe(`${stamp} out é\n${stamp} err done\n`);
  });
});
