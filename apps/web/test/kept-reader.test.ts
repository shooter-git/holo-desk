import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type KeptAsk, KeptReader, type KeptReply, type KeptWorker } from '../src/audio/kept-reader.ts';

class Fake implements KeptWorker {
  onmessage: KeptWorker['onmessage'] = null;
  onerror: KeptWorker['onerror'] = null;
  asks: KeptAsk[] = [];
  gone = false;
  postMessage(ask: KeptAsk): void {
    this.asks.push(ask);
  }
  terminate(): void {
    this.gone = true;
  }
  answer(i: number, bytes: ArrayBuffer | null): void {
    this.onmessage?.({ data: { id: (this.asks[i] as KeptAsk).id, bytes } } as MessageEvent<KeptReply>);
  }
}

describe('reading kept files in workers', () => {
  let made: Fake[];
  const reader = () =>
    new KeptReader({
      most: 2,
      idleMs: 1000,
      make: () => {
        const w = new Fake();
        made.push(w);
        return w;
      },
    });
  beforeEach(() => {
    made = [];
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('spreads them out, and gives each asker its own', async () => {
    const r = reader();
    const got = ['a', 'b', 'c'].map((key) => r.read('packs', key));
    expect(made.map((w) => w.asks.length)).toEqual([2, 1]);
    const [a, c] = [new ArrayBuffer(1), new ArrayBuffer(3)];
    made[0]?.answer(1, c);
    made[0]?.answer(0, a);
    made[1]?.answer(0, null);
    expect(await Promise.all(got)).toEqual([a, null, c]);
    expect((await got[2]) === c).toBe(true);
  });

  it('leaves the reading to the page where no worker runs, or one dies', async () => {
    const none = new KeptReader({
      most: 1,
      make: () => {
        throw new Error('no workers');
      },
    });
    expect(await none.read('packs', 'a')).toBeNull();
    const r = reader();
    const asked = r.read('packs', 'a');
    made[0]?.onerror?.({} as ErrorEvent);
    expect(await asked).toBeNull();
    expect(await r.read('packs', 'b')).toBeNull();
    expect(made.length).toBe(1);
  });

  it('lets its workers go once nothing is asked for', async () => {
    const r = reader();
    const asked = r.read('packs', 'a');
    vi.advanceTimersByTime(5000);
    expect(made[0]?.gone).toBe(false);
    made[0]?.answer(0, null);
    await asked;
    vi.advanceTimersByTime(1500);
    expect(made[0]?.gone).toBe(true);
    void r.read('packs', 'b');
    expect(made.length).toBe(2);
  });
});
