/**
 * Planned parts (Glass, a Performance instrument), planned in workers (plan.worker.ts), so opening a
 * song or changing a note never holds the page up. A track asked for again while it still waits is
 * planned once, as it was last asked for. Where no worker runs, a part is planned here.
 */
import { type PartPlans, type PerformanceManifest, planTrack, type TempoSegment } from '@holo/engine';
import type { Project, Track } from '@holo/session';

/** What a part is planned from. */
export interface PlanJob {
  part: Pick<Track, 'instrument' | 'regions' | 'articulations'>;
  song: Pick<Project, 'performance'>;
  segments: readonly TempoSegment[];
  rate: number;
  perf?: PerformanceManifest;
  arts?: ReadonlyMap<string, PerformanceManifest>;
}

export type PlanReply = { id: number; plans: PartPlans | null } | { id: number; error: string };

export interface PlanWorker {
  onmessage: ((e: MessageEvent<PlanReply>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(job: PlanJob & { id: number }): void;
  terminate(): void;
}

interface Asked {
  track: string;
  job: PlanJob;
  ok(plans: PartPlans | null): void;
  fail(err: unknown): void;
}

export class PartPlanner {
  private readonly make: () => PlanWorker;
  private readonly most: number;
  private readonly idleMs: number;
  private readonly waiting: Asked[] = [];
  /** Each worker, with what it's planning (null: nothing). */
  private readonly workers = new Map<PlanWorker, Asked | null>();
  private count = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** No worker runs here: found out once. */
  private none = false;

  /** At most `most` workers side by side; they go when there has been nothing to plan for `idleMs`. */
  constructor(o: { make: () => PlanWorker; most: number; idleMs?: number }) {
    this.make = o.make;
    this.most = o.most;
    this.idleMs = o.idleMs ?? 30_000;
  }

  /** A track's plans; null when a newer ask for the same track came before this one was begun. */
  plan(track: string, job: PlanJob): Promise<PartPlans | null> {
    return new Promise((ok, fail) => {
      const asked: Asked = { track, job, ok, fail };
      const i = this.waiting.findIndex((a) => a.track === track);
      if (i >= 0) (this.waiting.splice(i, 1, asked)[0] as Asked).ok(null);
      else this.waiting.push(asked);
      this.next();
    });
  }

  private next(): void {
    clearTimeout(this.idle);
    while (this.waiting.length) {
      if (this.none) {
        this.here(this.waiting.shift() as Asked);
        continue;
      }
      const w = this.free();
      if (!w) {
        if (this.none) continue;
        return;
      }
      const asked = this.waiting.shift() as Asked;
      this.workers.set(w, asked);
      const id = ++this.count;
      w.onmessage = (e) => {
        if (e.data.id !== id) return;
        this.workers.set(w, null);
        if ('error' in e.data) asked.fail(new Error(e.data.error));
        else asked.ok(e.data.plans);
        this.next();
      };
      // (it never started, or died: what it had is planned here, and the rest too)
      w.onerror = () => {
        w.terminate();
        this.workers.delete(w);
        this.none = true;
        this.here(asked);
        this.next();
      };
      w.postMessage({ ...asked.job, id });
    }
    if ([...this.workers.values()].some((a) => a)) return;
    this.idle = setTimeout(() => {
      for (const w of this.workers.keys()) w.terminate();
      this.workers.clear();
    }, this.idleMs);
  }

  private free(): PlanWorker | null {
    for (const [w, asked] of this.workers) if (!asked) return w;
    if (this.workers.size >= this.most) return null;
    try {
      const w = this.make();
      this.workers.set(w, null);
      return w;
    } catch {
      this.none = true;
      return null;
    }
  }

  private here({ job, ok, fail }: Asked): void {
    try {
      ok(planTrack(job.part, job.song, job.segments, job.rate, job.perf, job.arts));
    } catch (err) {
      fail(err);
    }
  }
}
