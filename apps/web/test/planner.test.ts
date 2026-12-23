import { planTrack } from '@holo/engine';
import { newRegion, newTrack, PPQ } from '@holo/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PartPlanner, type PlanJob, type PlanReply, type PlanWorker } from '../src/audio/planner.ts';

const job = (pitch: number): PlanJob => {
  const t = newTrack('Glass', { type: 'glass', options: { seed: 2, release: 0.2 } });
  t.regions = [{ ...newRegion(0, PPQ * 4), notes: [{ t: 0, d: PPQ, p: pitch, v: 90 }] }];
  return { part: t, song: {}, segments: [{ tick: 0, frame: 0, framesPerTick: 24000 / PPQ, bpm: 120 }], rate: 48000 };
};
const plain = (j: PlanJob) => planTrack(j.part, j.song, j.segments, j.rate);

/** A worker that answers when it's told to. */
class Fake implements PlanWorker {
  onmessage: PlanWorker['onmessage'] = null;
  onerror: PlanWorker['onerror'] = null;
  jobs: (PlanJob & { id: number })[] = [];
  gone = false;
  postMessage(j: PlanJob & { id: number }): void {
    this.jobs.push(j);
  }
  terminate(): void {
    this.gone = true;
  }
  say(reply: PlanReply): void {
    this.onmessage?.({ data: reply } as MessageEvent<PlanReply>);
  }
  answer(): void {
    const j = this.jobs.at(-1) as PlanJob & { id: number };
    this.say({ id: j.id, plans: plain(j) });
  }
}

describe('planning parts in workers', () => {
  let made: Fake[];
  const planner = (most = 1) =>
    new PartPlanner({
      most,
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

  it('plans what the engine plans, side by side as far as it may', async () => {
    const p = planner(2);
    const all = [p.plan('a', job(60)), p.plan('b', job(64)), p.plan('c', job(67))];
    expect(made.map((w) => w.jobs.length)).toEqual([1, 1]);
    made[0]?.answer();
    expect(made[0]?.jobs.length).toBe(2);
    made[0]?.answer();
    made[1]?.answer();
    expect(await Promise.all(all)).toEqual([plain(job(60)), plain(job(64)), plain(job(67))]);
  });

  it('plans a track that waits once, as it was last asked for', async () => {
    const p = planner();
    const busy = p.plan('a', job(60));
    const old = p.plan('b', job(61));
    const latest = p.plan('b', job(62));
    expect(await old).toBeNull();
    made[0]?.answer();
    made[0]?.answer();
    await busy;
    expect(await latest).toEqual(plain(job(62)));
    expect(made[0]?.jobs.length).toBe(2);
  });

  it('says what went wrong, and goes on with the next', async () => {
    const p = planner();
    const bad = p.plan('a', job(60));
    const good = p.plan('b', job(61));
    made[0]?.say({ id: made[0].jobs[0]?.id as number, error: 'no' });
    await expect(bad).rejects.toThrow('no');
    made[0]?.answer();
    expect(await good).toEqual(plain(job(61)));
  });

  it('plans on the page where no worker runs, or one dies', async () => {
    const none = new PartPlanner({
      most: 1,
      make: () => {
        throw new Error('no workers');
      },
    });
    expect(await none.plan('a', job(60))).toEqual(plain(job(60)));
    const p = planner();
    const both = [p.plan('a', job(60)), p.plan('b', job(61))];
    made[0]?.onerror?.({} as ErrorEvent);
    expect(await Promise.all(both)).toEqual([plain(job(60)), plain(job(61))]);
    expect(made[0]?.gone).toBe(true);
  });

  it('lets its workers go once there is nothing to plan', async () => {
    const p = planner();
    const one = p.plan('a', job(60));
    vi.advanceTimersByTime(5000);
    expect(made[0]?.gone).toBe(false);
    made[0]?.answer();
    await one;
    vi.advanceTimersByTime(1500);
    expect(made[0]?.gone).toBe(true);
    const two = p.plan('a', job(61));
    made[1]?.answer();
    expect(await two).toEqual(plain(job(61)));
  });
});
