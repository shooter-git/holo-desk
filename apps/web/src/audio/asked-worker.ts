/**
 * A worker that answers questions, each by its number: every question gets its answer or what went
 * wrong, so nothing waits for ever on one that failed. (Whoever asks counts the sounds still coming,
 * and Play waits for them.)
 */
type Port = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;

/** What the worker sends back: the answer, or why there is none. */
export type Reply<A> = { id: number; answer: A } | { id: number; error: string };

export class AskedWorker<Q extends object, A> {
  private worker: Port | null = null;
  private asked = 0;
  private readonly waiting = new Map<number, { ok: (a: A) => void; fail: (err: Error) => void }>();
  private readonly make: () => Port;

  constructor(make: () => Port) {
    this.make = make;
  }

  ask(question: Q, transfer: Transferable[] = []): Promise<A> {
    return new Promise((ok, fail) => {
      const id = ++this.asked;
      this.waiting.set(id, { ok, fail });
      try {
        this.worker ??= this.start();
        this.worker.postMessage({ ...question, id }, transfer);
      } catch (err) {
        this.waiting.delete(id);
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private start(): Port {
    const w = this.make();
    w.onmessage = (e: MessageEvent<Reply<A>>) => {
      const reply = e.data;
      const asker = this.waiting.get(reply.id);
      this.waiting.delete(reply.id);
      if ('error' in reply) asker?.fail(new Error(reply.error));
      else asker?.ok(reply.answer);
    };
    // the worker itself is gone (it couldn't load, or ran out of memory): all it was asked fails, and
    // the next question starts another
    const gone = (why: string) => {
      if (this.worker !== w) return;
      this.worker = null;
      w.terminate();
      const askers = [...this.waiting.values()];
      this.waiting.clear();
      for (const a of askers) a.fail(new Error(why));
    };
    w.onerror = (e) => gone(e.message || 'it stopped');
    w.onmessageerror = () => gone('its answer couldn’t be read');
    return w;
  }
}

/** In the worker: each question answered with what `work` makes of it, or with what went wrong. */
export function answers<Q extends { id: number }, A>(work: (q: Q) => { answer: A; transfer?: Transferable[] }): void {
  self.onmessage = (e: MessageEvent<Q>) => {
    const { id } = e.data;
    const port = self as unknown as Worker;
    try {
      const { answer, transfer = [] } = work(e.data);
      port.postMessage({ id, answer } satisfies Reply<A>, transfer);
    } catch (err) {
      port.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies Reply<A>);
    }
  };
}
