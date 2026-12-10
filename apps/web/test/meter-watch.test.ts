import { describe, expect, it } from 'vitest';
import { type MeterReading, MeterWatch, metersSeconds } from '../src/app/meter-watch.ts';

const db = (v: number) => Math.round(20 * Math.log10(v) * 10) / 10;

describe('the meters kept for the agent while the song plays', () => {
  it('keeps the loudest of the last seconds and since play started, gain reduction, and clips', () => {
    const w = new MeterWatch(3000);
    const levels: Record<string, MeterReading> = { master: [0.5, 0.4, 0], trk_a: [0.25, 0.25, -2], trk_b: [0, 0, 0] };
    const read = (id: string) => levels[id] ?? [0, 0, 0];
    // nothing kept before play starts
    w.sample(['master'], read, 0);
    expect(w.report(0)).toEqual({ playing: false, seconds: 0, covered: 0, channels: [] });

    w.start(1000);
    w.sample(['master', 'trk_a', 'trk_b'], read, 1000);
    levels.master = [1.2, 0.9, 0];
    levels.trk_a = [0.1, 0.1, -6];
    w.sample(['master', 'trk_a', 'trk_b'], read, 1500);
    levels.master = [0.25, 0.25, 0];
    levels.trk_a = [0.1, 0.1, -1];
    w.sample(['master', 'trk_a', 'trk_b'], read, 5000);
    const r = w.report(5000, ['trk_b', 'trk_a']);
    expect(r).toEqual({
      playing: true,
      seconds: 4,
      covered: 3,
      channels: [
        // the last 3 s hold only the quiet reading; the loudest since play started is the clip
        { id: 'master', peak: [db(0.25), db(0.25)], max: [db(1.2), db(0.9)], gr: null, grMax: null, clipped: true },
        { id: 'trk_a', peak: [db(0.1), db(0.1)], max: [db(0.25), db(0.25)], gr: -1, grMax: -6, clipped: false },
      ],
    });

    // stopped: what the last play showed, kept to be asked about
    w.stop(6000);
    expect(w.report(9000)).toMatchObject({ playing: false, seconds: 5 });
    w.sample(['master'], () => [0.9, 0.9, 0], 9500);
    expect(w.report(9000).channels[0]?.max).toEqual([db(1.2), db(0.9)]);
    // played again: from nothing
    w.start(10_000);
    expect(w.report(10_000)).toEqual({ playing: true, seconds: 0, covered: 0, channels: [] });
  });

  it('covers as many of the last seconds of play as asked, up to 30, and waits until it has watched them', async () => {
    const w = new MeterWatch();
    let level = 0.9;
    const read = (): MeterReading => [level, level, 0];
    w.start(0);
    // loud for the first 5 s, then quiet for 15
    for (let t = 0; t <= 20_000; t += 50) {
      if (t > 5000) level = 0.1;
      w.sample(['master'], read, t);
    }
    expect(w.report(20_000, ['master'], 8000)).toMatchObject({
      seconds: 20,
      covered: 8,
      channels: [{ peak: [db(0.1), db(0.1)], max: [db(0.9), db(0.9)] }],
    });
    // the last 16 s reach back into the loud part; asked for more than was watched, it covers what was
    expect(w.report(20_000, ['master'], 16_000).channels[0]?.peak).toEqual([db(0.9), db(0.9)]);
    expect(w.report(20_000, ['master'], 30_000)).toMatchObject({ covered: 20 });
    // the seconds asked for: 8 unless it says, from 1 to 30
    expect([metersSeconds(undefined), metersSeconds(12), metersSeconds(0.2), metersSeconds(90)]).toEqual([
      8, 12, 1, 30,
    ]);

    // play started a second ago: the answer waits until 8 s have been watched
    let now = 1000;
    const slept: number[] = [];
    const sleep = async (ms: number) => {
      slept.push(ms);
      now += ms;
    };
    w.start(0);
    await w.until(8000, () => now, sleep);
    expect(now).toBeGreaterThanOrEqual(8000);
    expect(now).toBeLessThan(8300);
    expect(Math.max(...slept)).toBeLessThanOrEqual(250);
    // already watched long enough, or not playing: at once
    slept.length = 0;
    await w.until(8000, () => now, sleep);
    expect(slept).toEqual([]);
    // play stops while it waits: it answers then
    w.start(now);
    const stopAt = now + 2000;
    await w.until(
      8000,
      () => now,
      async (ms) => {
        now += ms;
        if (now >= stopAt) w.stop(stopAt);
      },
    );
    expect(now).toBeLessThan(stopAt + 300);
    expect(w.report(now, ['master'], 8000)).toMatchObject({ playing: false, seconds: 2 });
  });

  it('keeps every reading of the seconds kept however fast they come, and through one array handed in for all', () => {
    const w = new MeterWatch(1000);
    // one array reused for every channel and every reading, as the studio's reader does
    const shared: [number, number, number] = [0, 0, 0];
    let level = 0;
    const read = (id: string): MeterReading => {
      shared[0] = id === 'master' ? level : level / 2;
      shared[1] = shared[0];
      shared[2] = id === 'master' ? 0 : -level * 10;
      return shared;
    };
    w.start(0);
    // a reading a millisecond for two seconds: far more than the room first made for a second's worth
    for (let t = 0; t <= 2000; t++) {
      level = t === 1200 ? 0.8 : t === 300 ? 0.9 : 0.1;
      w.sample(['master', 'trk_a'], read, t);
    }
    const r = w.report(2000, ['master', 'trk_a'], 1000);
    // the last second holds the 0.8 at 1200 ms, not the 0.9 at 300 ms; since play started, the 0.9
    expect(r.channels[0]).toMatchObject({ id: 'master', peak: [db(0.8), db(0.8)], max: [db(0.9), db(0.9)] });
    expect(r.channels[1]).toMatchObject({ id: 'trk_a', peak: [db(0.4), db(0.4)], gr: -8, grMax: -9 });
    // a narrower look back misses the 0.8 as well
    expect(w.report(2000, ['master'], 500).channels[0]).toMatchObject({ peak: [db(0.1), db(0.1)] });
  });

  it('reuses backing Float64Array ring buffers across Play presses and prunes removed channels', () => {
    const w = new MeterWatch(3000);
    w.start(0);
    w.sample(['master', 'trk_a', 'trk_removed'], (id) => (id === 'trk_removed' ? [0.8, 0.8, 0] : [0.5, 0.4, -3]), 50);
    w.stop(500);

    // Track every Float64Array allocation on a second play with surviving channels
    const OrigF64 = globalThis.Float64Array;
    let allocated = 0;
    const SpyF64 = new Proxy(OrigF64, {
      construct(target, args, newTarget) {
        allocated++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    globalThis.Float64Array = SpyF64;
    try {
      w.start(1000);
      // Old peaks/clips are cleared immediately on start
      expect(w.report(1000)).toEqual({ playing: true, seconds: 0, covered: 0, channels: [] });
      // Sampling surviving channels reuses their existing Float64Arrays (zero new allocations)
      w.sample(['master', 'trk_a'], () => [0.25, 0.25, 0], 1050);
      expect(allocated).toBe(0);
      const r = w.report(1050);
      expect(r.channels.map((c) => c.id)).toEqual(['master', 'trk_a']);
      expect(r.channels[0]).toMatchObject({ peak: [db(0.25), db(0.25)], max: [db(0.25), db(0.25)], clipped: false });

      // Removed channel was pruned on the first sample of the new play, so re-adding it allocates freshly
      w.sample(['trk_removed'], () => [0.5, 0.5, 0], 1100);
      expect(allocated).toBe(1);
    } finally {
      globalThis.Float64Array = OrigF64;
    }
  });
});
