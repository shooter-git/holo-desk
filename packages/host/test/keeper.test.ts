import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { type ChildLike, type Delays, Keeper } from '../src/keeper.ts';
import { RotatingLog } from '../src/logs.ts';

const dir = mkdtempSync(join(tmpdir(), 'holo-keeper-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fast: Delays = { backoff: [20, 40], storm: 400, portBusy: 300, settled: 10_000, stopGrace: 100 };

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
    log: new RotatingLog(join(dir, `k${Math.random()}.log`)),
    say: (l) => said.push(l),
    delays: fast,
    killTree: (pid) => {
      killed.push(pid);
      children.find((c) => c.pid === pid)?.end(null, 'SIGKILL');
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
});
