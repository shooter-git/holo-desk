import type { ScoreDoc } from '@holo/score';
import { type AudioClip, newProject, PPQ } from '@holo/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { audioFiles, type Peaks } from '../src/audio/files.ts';
import { barAt, buildIndex, type PlacedBar, placeOf, type ScoreIndex } from '../src/score/layout-index.ts';
import { drawMiniNotes, type MiniNote } from '../src/ui/mini-notes.ts';
import { drawClipWave, peakMinMax } from '../src/ui/wave.ts';

/** Deterministic PRNG (mulberry32) so fuzz tests are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reference linear scan matching the original placeOf implementation. */
function placeOfLinear(index: ScoreIndex, tick: number): { x: number; top: number; bottom: number } | null {
  const bars = index.bars;
  if (!bars.length) return null;
  let found = bars[0] as PlacedBar;
  for (const b of bars) {
    if (b.bar.start > tick) break;
    found = b;
  }
  const pts = found.points;
  let x = (pts[0] as [number, number])[1];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [t0, x0] = pts[i] as [number, number];
    const [t1, x1] = pts[i + 1] as [number, number];
    if (tick >= t0 && tick <= t1) {
      x = t1 === t0 ? x0 : x0 + ((tick - t0) / (t1 - t0)) * (x1 - x0);
      break;
    }
    if (tick > t1) x = x1;
  }
  return { x, top: found.top, bottom: found.bottom };
}

/** Reference brute-force linear min/max over base peaks `[start, end)`. */
function peakMinMaxLinear(peaks: Peaks, start: number, end: number): [number, number] {
  let lo = 0;
  let hi = 0;
  for (let i = Math.max(0, start); i < end && i < peaks.min.length; i++) {
    const a = peaks.min[i] as number;
    const b = peaks.max[i] as number;
    if (a < lo) lo = a;
    if (b > hi) hi = b;
  }
  return [lo, hi];
}

/** Minimal CanvasRenderingContext2D recorder verifying batched path operations. */
function mockCtx() {
  const rects: [number, number, number, number][] = [];
  const fillRects: [number, number, number, number][] = [];
  let beginPaths = 0;
  let fills = 0;
  const ctx = {
    fillStyle: '',
    beginPath() {
      beginPaths++;
    },
    rect(x: number, y: number, w: number, h: number) {
      rects.push([x, y, w, h]);
    },
    fill() {
      fills++;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fillRects.push([x, y, w, h]);
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    rects,
    fillRects,
    get beginPaths() {
      return beginPaths;
    },
    get fills() {
      return fills;
    },
  };
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

describe('score layout-index binary search & single-pass ID map', () => {
  it('placeOf matches linear scan identically across edge cases and large scores', () => {
    const empty: ScoreIndex = { bars: [], byId: new Map() };
    expect(placeOf(empty, 0)).toBeNull();
    expect(barAt(empty.bars, 0)).toBeNull();

    // single bar
    const oneBar: ScoreIndex = {
      bars: [
        {
          bar: { index: 0, start: 960, length: 3840, num: 4, den: 4 },
          left: 10,
          right: 210,
          top: 20,
          bottom: 80,
          points: [
            [960, 22],
            [2880, 110],
            [4800, 210],
          ],
          staves: [{ n: 1, top: 20, bottom: 80 }],
        },
      ],
      byId: new Map(),
    };
    for (const tick of [-100, 0, 959, 960, 1920, 2880, 4800, 9999]) {
      expect(placeOf(oneBar, tick)).toEqual(placeOfLinear(oneBar, tick));
    }

    // duplicate start ticks (e.g., zero-length bar) + 2,000 bars across systems
    const bars: PlacedBar[] = [];
    for (let i = 0; i < 2000; i++) {
      // bar 5 shares start with bar 4 to verify last-bar tie-breaking matches linear scan
      const start = i === 5 ? 4 * 3840 : i * 3840;
      const length = i === 4 ? 0 : 3840;
      const sys = Math.floor(i / 4);
      const col = i % 4;
      const left = 20 + col * 200;
      const top = 30 + sys * 120;
      bars.push({
        bar: { index: i, start, length, num: 4, den: 4 },
        left,
        right: left + 200,
        top,
        bottom: top + 70,
        points: [
          [start, left + 12],
          [start + length / 2, left + 106],
          [start + length, left + 200],
        ],
        staves: [{ n: 1, top, bottom: top + 70 }],
      });
    }
    const big: ScoreIndex = { bars, byId: new Map() };
    const probes = [
      -50,
      0,
      1,
      4 * 3840 - 1,
      4 * 3840,
      4 * 3840 + 1,
      5 * 3840,
      1000 * 3840 + 1920,
      1999 * 3840,
      1999 * 3840 + 3840,
      1999 * 3840 + 9999,
    ];
    for (const tick of probes) {
      expect(placeOf(big, tick)).toEqual(placeOfLinear(big, tick));
    }
    const rng = mulberry32(42);
    for (let k = 0; k < 200; k++) {
      const tick = Math.floor(rng() * (2005 * 3840)) - 1000;
      expect(placeOf(big, tick)).toEqual(placeOfLinear(big, tick));
    }
  });

  it('buildIndex populates byId in one querySelectorAll pass without O(N^2) querySelector calls', () => {
    interface FakeEl {
      id: string;
      rect: DOMRect;
      staves?: FakeEl[];
      paths?: FakeEl[];
      notehead?: FakeEl;
      getAttribute(name: string): string | null;
      getBoundingClientRect(): DOMRect;
      querySelector(sel: string): FakeEl | null;
      querySelectorAll(sel: string): FakeEl[];
    }

    const mk = (
      id: string,
      rect: DOMRect,
      opts: { staves?: FakeEl[]; paths?: FakeEl[]; notehead?: FakeEl } = {},
    ): FakeEl => ({
      id,
      rect,
      ...opts,
      getAttribute: (name) => (name === 'id' ? id : null),
      getBoundingClientRect: () => rect,
      querySelector: (sel) => (sel === 'g.notehead' ? (opts.notehead ?? null) : null),
      querySelectorAll: (sel) => {
        if (sel === ':scope > g.staff') return opts.staves ?? [];
        if (sel === ':scope > path') return opts.paths ?? [];
        return [];
      },
    });

    const p0 = mk('', makeRect(100, 210, 180, 2));
    const p1 = mk('', makeRect(100, 250, 180, 2));
    const staff0 = mk('st0', makeRect(100, 200, 180, 60), { paths: [p0, p1] });
    const bar0 = mk('b0', makeRect(100, 195, 180, 70), { staves: [staff0] });
    const n0Head = mk('', makeRect(125, 220, 10, 8));
    const n0 = mk('n0', makeRect(120, 215, 16, 20), { notehead: n0Head });
    const n1 = mk('n1', makeRect(205, 225, 12, 10));
    // duplicate ID later in DOM: first occurrence must win (matching querySelector)
    const n1Dup = mk('n1', makeRect(999, 999, 10, 10));

    let queryAllCalls = 0;
    let querySingleCalls = 0;
    const page = {
      getBoundingClientRect: () => makeRect(100, 200, 800, 600),
      querySelectorAll: (sel: string) => {
        expect(sel).toBe('[id]');
        queryAllCalls++;
        return [bar0, staff0, n0, n1, n1Dup];
      },
      querySelector: () => {
        querySingleCalls++;
        return null;
      },
    } as unknown as HTMLElement;

    const doc = {
      bars: [{ index: 0, start: 0, length: 3840, num: 4, den: 4 }],
      parts: [
        {
          staves: [
            {
              bars: [
                {
                  voices: [
                    {
                      events: [
                        { kind: 'chord', id: 'c0', tick: 0, grace: false, heads: [{ id: 'n0' }] },
                        { kind: 'chord', id: 'n1', tick: 1920, grace: false, heads: [{ id: 'h1' }, { id: 'h2' }] },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    } as unknown as ScoreDoc;

    const index = buildIndex(page, doc);
    expect(queryAllCalls).toBe(1);
    expect(querySingleCalls).toBe(0);
    expect(index.byId.get('b0')).toBe(bar0);
    expect(index.byId.get('n0')).toBe(n0);
    expect(index.byId.get('n1')).toBe(n1);
    expect(index.bars).toHaveLength(1);
    expect(index.bars[0]?.points).toEqual([
      [0, 25],
      [1920, 105],
      [3840, 180],
    ]);
    expect(index.bars[0]?.staves).toEqual([{ n: 1, top: 11, bottom: 51 }]);
  });
});

describe('waveform mipmaps & batched Path2D/rect rendering', () => {
  afterEach(() => {
    audioFiles.peaks.delete('test-wave-file');
  });

  it('peakMinMax is mathematically bit-exact with linear scans across all mipmap levels and boundaries', () => {
    const rng = mulberry32(1337);
    const lengths = [0, 1, 7, 15, 16, 17, 31, 32, 33, 255, 256, 257, 4095, 4096, 4097, 25_000];
    for (const len of lengths) {
      const min = new Float32Array(len);
      const max = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        // mix negative, positive, zero, and rare sharp spikes
        const spike = rng() < 0.01 ? 1.0 : 0.4;
        min[i] = -(rng() * spike);
        max[i] = rng() * spike;
      }
      const peaks: Peaks = { step: 256, rate: 48000, min, max };
      const out: [number, number] = [0, 0];

      // boundary & edge queries
      const fixed: [number, number][] = [
        [0, len],
        [-10, len + 10],
        [0, 0],
        [5, 5],
        [10, 2],
        [0, 1],
        [Math.max(0, len - 1), len],
        [1, Math.max(1, len - 1)],
        [15, Math.min(len, 17)],
        [15, Math.min(len, 33)],
        [255, Math.min(len, 513)],
        [4095, Math.min(len, 8193)],
      ];
      for (const [s, e] of fixed) {
        const [lo, hi] = peakMinMax(peaks, s, e, out);
        const [eLo, eHi] = peakMinMaxLinear(peaks, s, e);
        expect(lo).toBe(eLo);
        expect(hi).toBe(eHi);
      }

      // random ranges
      for (let q = 0; q < 60; q++) {
        const a = Math.floor(rng() * (len + 20)) - 10;
        const b = Math.floor(rng() * (len + 20)) - 10;
        const s = Math.min(a, b);
        const e = Math.max(a, b);
        const [lo, hi] = peakMinMax(peaks, s, e, out);
        const [eLo, eHi] = peakMinMaxLinear(peaks, s, e);
        expect(lo).toBe(eLo);
        expect(hi).toBe(eHi);
      }
    }
  });

  it('drawClipWave batches all vertical bars into a single beginPath/fill call with exact geometry', () => {
    const project = newProject('Wave');
    const len = 6000;
    const min = new Float32Array(len);
    const max = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      min[i] = -((i % 97) / 100);
      max[i] = ((i * 7) % 89) / 100;
    }
    const peaks: Peaks = { step: 256, rate: 48000, min, max };
    audioFiles.peaks.set('test-wave-file', peaks);

    const clip: AudioClip = {
      file: 'test-wave-file',
      offset: 0.25,
      gain: 3,
      fadeIn: 0.5,
      fadeOut: 0.5,
      stretch: 1.0,
    };
    const region = { start: 0, length: PPQ * 32 }; // 16s at 120 BPM
    const pxPerTick = 0.025; // zoomed out (~768px for 32 beats, multiple mipmap buckets per pixel)
    const view = {
      tickToX: (tick: number) => tick * pxPerTick,
      xToTick: (x: number) => x / pxPerTick,
    };

    const rec = mockCtx();
    const ok = drawClipWave(rec.ctx, project, region, clip, view, {
      from: region.start,
      to: region.start + region.length,
      y: 10,
      h: 60,
      color: '#f2f5f8',
      shaped: true,
      canvasWidth: 500,
    });

    expect(ok).toBe(true);
    expect(rec.fillRects).toHaveLength(0);
    expect(rec.beginPaths).toBe(1);
    expect(rec.fills).toBe(1);
    expect(rec.rects.length).toBe(500);
    // verify first and middle bars have width 1 and valid vertical spans
    expect(rec.rects[0]?.[0]).toBe(0);
    expect(rec.rects[0]?.[2]).toBe(1);
    expect(rec.rects[250]?.[0]).toBe(250);
    expect(rec.rects[250]?.[3]).toBeGreaterThan(1);
  });
});

describe('mini-notes viewport culling & batching', () => {
  it('skips off-screen notes and batches visible notes into a single beginPath/fill', () => {
    const notes: MiniNote[] = [
      // far left (well before viewport)
      { t: 0, d: 240, p: 60 },
      { t: 480, d: 240, p: 62 },
      // straddling left edge (starts off-left, ends inside viewport)
      { t: 1800, d: 480, p: 64 },
      // squarely visible
      { t: 2400, d: 480, p: 67 },
      { t: 3000, d: 240, p: 72 },
      // far right (after canvasWidth)
      { t: 5000, d: 480, p: 60 },
      // past region length
      { t: 8000, d: 240, p: 60 },
    ];
    // Region starts at x = -200, width = 800, length = 8000 -> pxPerTick = 0.1
    // Canvas is 200px wide -> visible ticks roughly [2000, 4000]
    const rec = mockCtx();
    drawMiniNotes(rec.ctx, notes, 8000, { x: -200, y: 10, w: 800, h: 40 }, { lo: 60, hi: 72 }, 200);

    expect(rec.fillRects).toHaveLength(0);
    expect(rec.beginPaths).toBe(1);
    expect(rec.fills).toBe(1);
    // Only the straddling note (1800..2280) and the two visible notes (2400, 3000) should be drawn
    expect(rec.rects).toHaveLength(3);
    expect(rec.rects[0]?.[0]).toBeCloseTo(-20);
    expect(rec.rects[1]?.[0]).toBeCloseTo(40);
    expect(rec.rects[2]?.[0]).toBeCloseTo(100);
  });

  it('does not call fill when all notes are culled or list is empty', () => {
    const rec1 = mockCtx();
    drawMiniNotes(rec1.ctx, [], 3840, { x: 0, y: 0, w: 400, h: 40 }, { lo: 60, hi: 72 }, 400);
    expect(rec1.fills).toBe(0);
    expect(rec1.rects).toHaveLength(0);

    const rec2 = mockCtx();
    drawMiniNotes(
      rec2.ctx,
      [{ t: 3000, d: 240, p: 60 }],
      3840,
      { x: 500, y: 0, w: 400, h: 40 },
      { lo: 60, hi: 72 },
      400,
    );
    expect(rec2.fills).toBe(0);
    expect(rec2.rects).toHaveLength(0);
  });
});

describe('verovio worker retention', () => {
  it('defers IDLE_MS worker termination until all retainers release', async () => {
    vi.useFakeTimers();
    const workers: {
      terminated: boolean;
      onmessage: ((e: MessageEvent) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    }[] = [];
    vi.doMock('../src/score/score.worker.ts?worker', () => ({
      default: class FakeScoreWorker {
        terminated = false;
        onmessage: ((e: MessageEvent) => void) | null = null;
        onerror: ((e: ErrorEvent) => void) | null = null;
        postMessage = vi.fn((req: { id: number }) => {
          queueMicrotask(() => {
            this.onmessage?.({ data: { id: req.id, svg: ['<svg/>'] } } as MessageEvent);
          });
        });
        terminate = vi.fn(() => {
          this.terminated = true;
        });
        constructor() {
          workers.push(this);
        }
      },
    }));
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    try {
      vi.resetModules();
      const { renderScore, retainVerovio } = await import('../src/score/verovio.ts');
      const releaseA = retainVerovio('retain-test');
      const releaseB = retainVerovio('retain-test');

      const svg = await renderScore('<mei/>', {}, false, 'retain-test');
      expect(svg).toEqual(['<svg/>']);
      expect(workers).toHaveLength(1);

      // Even after 120s, worker stays alive while retainers are held
      vi.advanceTimersByTime(120_000);
      expect(workers[0]?.terminate).not.toHaveBeenCalled();

      // Releasing one retainer (and calling it twice idempotently) still keeps worker alive
      releaseA();
      releaseA();
      vi.advanceTimersByTime(120_000);
      expect(workers[0]?.terminate).not.toHaveBeenCalled();

      // Releasing final retainer starts the 60s idle timer
      releaseB();
      vi.advanceTimersByTime(59_000);
      expect(workers[0]?.terminate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_000);
      expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock('../src/score/score.worker.ts?worker');
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
