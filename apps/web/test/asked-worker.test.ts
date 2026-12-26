import { describe, expect, it, vi } from 'vitest';
import { AskedWorker, answers, type Reply } from '../src/audio/asked-worker.ts';

/** A worker as the page sees one, answering when the test says. */
class Fake {
  asked: { id: number; n: number }[] = [];
  ended = false;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  onmessageerror: ((e: MessageEvent) => void) | null = null;
  postMessage(q: { id: number; n: number }): void {
    this.asked.push(q);
  }
  terminate(): void {
    this.ended = true;
  }
  reply(r: Reply<number>): void {
    this.onmessage?.({ data: r } as MessageEvent);
  }
}

function desk() {
  const made: Fake[] = [];
  const asker = new AskedWorker<{ n: number }, number>(() => {
    const w = new Fake();
    made.push(w);
    return w as unknown as Worker;
  });
  return { asker, made };
}

describe('a worker asked questions', () => {
  it('gives each its own answer, whatever order they come in, from one worker', async () => {
    const { asker, made } = desk();
    const a = asker.ask({ n: 1 });
    const b = asker.ask({ n: 2 });
    made[0]?.reply({ id: 2, answer: 20 });
    made[0]?.reply({ id: 1, answer: 10 });
    expect(await Promise.all([a, b])).toEqual([10, 20]);
    expect(made.length).toBe(1);
  });

  it('says what went wrong with one, and answers the others', async () => {
    const { asker, made } = desk();
    const a = asker.ask({ n: 1 });
    const b = asker.ask({ n: 2 });
    made[0]?.reply({ id: 1, error: 'Array buffer allocation failed' });
    made[0]?.reply({ id: 2, answer: 20 });
    await expect(a).rejects.toThrow('Array buffer allocation failed');
    expect(await b).toBe(20);
  });

  it('leaves nothing waiting when the worker itself stops, and starts another for the next', async () => {
    const { asker, made } = desk();
    const both = Promise.allSettled([asker.ask({ n: 1 }), asker.ask({ n: 2 })]);
    made[0]?.onerror?.({ message: 'out of memory' } as ErrorEvent);
    expect((await both).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(made[0]?.ended).toBe(true);
    const next = asker.ask({ n: 3 });
    expect(made.length).toBe(2);
    made[1]?.reply({ id: 3, answer: 30 });
    expect(await next).toBe(30);
  });

  it('says so when no worker can be made', async () => {
    const asker = new AskedWorker<{ n: number }, number>(() => {
      throw new Error('no workers here');
    });
    await expect(asker.ask({ n: 1 })).rejects.toThrow('no workers here');
  });

  it('in the worker: an answer, or the reason there is none', () => {
    const sent: unknown[] = [];
    const page = { onmessage: null as ((e: MessageEvent) => void) | null, postMessage: (m: unknown) => sent.push(m) };
    vi.stubGlobal('self', page);
    answers(({ n }: { id: number; n: number }) => {
      if (n < 0) throw new Error('not that');
      return { answer: n * 10 };
    });
    page.onmessage?.({ data: { id: 1, n: 4 } } as MessageEvent);
    page.onmessage?.({ data: { id: 2, n: -1 } } as MessageEvent);
    vi.unstubAllGlobals();
    expect(sent).toEqual([
      { id: 1, answer: 40 },
      { id: 2, error: 'not that' },
    ]);
  });
});
