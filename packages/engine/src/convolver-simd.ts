/**
 * The convolver on WebAssembly SIMD: convolver.ts's own arithmetic (wasm/kernel.ts), two doubles at a
 * time, to the same numbers bit for bit, in about a third of the time. The plain one in convolver.ts
 * says what it does and why; it plays wherever this can't (no SIMD, no memory left), and sounds the same.
 *
 * A convolver takes one run of its thread's SIMD memory (simd.ts), its response's spectra another that
 * the convolvers of the same response share. Both are given back when a convolver is freed (its plugin
 * set to another space, or gone from its strip), or once the collector finds it dropped.
 */
import type { PreparedImpulse } from './convolver.ts';
import { type FftPlan, fftPlan } from './fft.ts';
import { type Heap, simd, type Tables } from './simd.ts';

const BLOCK = 128;

/** Bytes a segment's spectra take on a path: its bins in pairs (wasm/kernel.ts), the last one's second empty. */
const pathOf = (s: { size: number; parts: number }) => (s.size / 2 + 1) * s.parts * 16;

/** The responses this thread's convolvers play, where each is, and how many play it. */
const responses = new WeakMap<PreparedImpulse, { at: number; users: number }>();

/** A response's arrays, shared by the convolvers that play it: the head's, then each segment's (ll, rr, rl, lr). */
function response(h: Heap, p: PreparedImpulse): number {
  let had = responses.get(p);
  if (!had) {
    const four = (s: { rl: unknown; lr: unknown }) => (s.rl && s.lr ? 4 : 2);
    const size = p.segments.reduce((sum, s) => sum + pathOf(s) * four(s), p.head ? BLOCK * 4 * four(p.head) : 0);
    const longest = Math.max(0, ...p.segments.map((s) => s.ll.byteLength));
    const at = h.alloc(size);
    let to = at;
    if (p.head)
      for (const a of [p.head.ll, p.head.rr, ...(p.head.rl && p.head.lr ? [p.head.rl, p.head.lr] : [])]) {
        h.f32.set(a, to / 4);
        to += BLOCK * 4;
      }
    try {
      h.borrow(longest, (from) => {
        for (const s of p.segments)
          for (const a of [s.ll, s.rr, ...(s.rl && s.lr ? [s.rl, s.lr] : [])]) {
            h.f32.set(a, from / 4);
            h.k.pairUp(from, to, s.size + 1, s.parts);
            to += pathOf(s);
          }
      });
    } catch (err) {
      h.free(at);
      throw err;
    }
    had = { at, users: 0 };
    responses.set(p, had);
  }
  had.users++;
  return had.at;
}

/** One convolver fewer plays the response: the last one gives its memory back. */
function leave(h: Heap, p: PreparedImpulse): void {
  const had = responses.get(p);
  if (!had || --had.users > 0) return;
  h.free(had.at);
  responses.delete(p);
}

/** What a dropped convolver leaves to give back. */
interface Holding {
  heap: Heap;
  at: number;
  response: PreparedImpulse;
}

const giveBack = (h: Holding) => {
  h.heap.free(h.at);
  leave(h.heap, h.response);
};
const dropped = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry<Holding>(giveBack) : null;

/** How a segment's period is shared out over its blocks (convolver.ts, segmentWork). */
export interface SegmentWork {
  sumUnits: number;
  units: number;
  unitFrom: Int32Array;
  unitTo: Int32Array;
}

/** One segment's running state: convolver.ts's Segment, its arrays in the module's memory. */
class SimdSegment {
  private readonly h: Heap;
  private readonly size: number;
  private readonly start: number;
  private readonly parts: number;
  /** Its bins, in pairs. */
  private readonly pairs: number;
  private readonly perPeriod: number;
  private readonly plan: FftPlan;
  private readonly tables: Tables;
  private readonly work: SegmentWork;
  private readonly histL: number;
  private readonly histR: number;
  private readonly xL: number;
  private readonly xR: number;
  private readonly fre: number;
  private readonly fim: number;
  private readonly re: number;
  private readonly im: number;
  private readonly outL: number;
  private readonly outR: number;
  private readonly mask: number;
  private readonly ll: number;
  private readonly rr: number;
  private readonly rl: number;
  private readonly lr: number;
  private fill = 0;
  private newest = 0;
  private periods = 0;
  private job = -1;
  private jobBlock = 0;
  private jobPair = 0;
  private cross = 0;

  /** Its arrays from `at`, its response's from `spectra`. */
  constructor(h: Heap, d: PreparedImpulse['segments'][number], work: SegmentWork, at: number, spectra: number) {
    this.h = h;
    this.size = d.size;
    this.start = d.start;
    this.parts = d.parts;
    this.pairs = d.size / 2 + 1;
    this.perPeriod = d.size / BLOCK;
    this.plan = fftPlan(d.size * 2);
    this.tables = h.tables(this.plan);
    this.work = work;
    const m = d.size * 2 * 8;
    const x = this.pairs * d.parts * 32;
    const ring = ringOf(d);
    this.mask = ring - 1;
    this.histL = at;
    this.histR = this.histL + m;
    this.xL = this.histR + m;
    this.xR = this.xL + x;
    this.fre = this.xR + x;
    this.fim = this.fre + m;
    this.re = this.fim + m;
    this.im = this.re + m;
    this.outL = this.im + m;
    this.outR = this.outL + ring * 8;
    const path = pathOf(d);
    this.ll = spectra;
    this.rr = spectra + path;
    const crossed = d.rl !== null && d.lr !== null;
    this.rl = crossed ? spectra + path * 2 : 0;
    this.lr = crossed ? spectra + path * 3 : 0;
  }

  /** Take the block of input; do this block's share of the work (Segment.run). */
  run(cross: number): void {
    const { k, f64, inL, inR } = this.h;
    const half = this.size;
    const at = (half + this.fill) * 8;
    k.take(inL, this.histL + at);
    k.take(inR, this.histR + at);
    this.fill += BLOCK;
    if (this.fill === half) {
      const l = this.histL / 8;
      const r = this.histR / 8;
      f64.copyWithin(this.fre / 8, l, l + half * 2);
      f64.copyWithin(this.fim / 8, r, r + half * 2);
      this.newest = (this.newest + this.parts - 1) % this.parts;
      f64.copyWithin(l, l + half, l + half * 2);
      f64.copyWithin(r, r + half, r + half * 2);
      this.fill = 0;
      this.job = this.periods++;
      this.jobBlock = 0;
      this.jobPair = 0;
      this.cross = cross;
      if (this.perPeriod === 1) this.units(0, this.work.units);
      return;
    }
    if (this.job < 0) return;
    this.jobBlock++;
    this.units(this.work.unitFrom[this.jobBlock] as number, this.work.unitTo[this.jobBlock] as number);
  }

  /** Units `from` to `to` of the period's work (Segment.work). */
  private units(from: number, to: number): void {
    const { h, plan, tables } = this;
    const k = h.k;
    const stages = plan.stages;
    const { sumUnits } = this.work;
    const { size, parts, newest, xL, xR, re, im } = this;
    for (let u = from; u < to; u++) {
      if (u < stages) h.stage(plan, tables, u, this.fre, this.fim);
      else if (u === stages) k.spectrum(size, parts, newest, this.fre, this.fim, xL, xR);
      else if (u <= stages + sumUnits) {
        const end = Math.min(this.pairs, Math.max(this.jobPair, Math.ceil((this.pairs * (u - stages)) / sumUnits)));
        const { ll, rr, rl, lr } = this;
        k.sum(this.jobPair, end, size, parts, newest, xL, xR, ll, rr, rl, lr, this.cross, re, im);
        this.jobPair = end;
      } else {
        const s = u - stages - sumUnits - 1;
        if (s < stages) h.stage(plan, tables, s, im, re);
        else {
          k.finish(size, re, im, this.outL, this.outR, (this.job * size + this.start) & this.mask, this.mask);
          this.job = -1;
        }
      }
    }
  }

  /** Add this block's output (block number `b`) to the wet sound, and clear it from the ring. */
  read(b: number): void {
    const { k, wetL, wetR } = this.h;
    const t0 = (b * BLOCK) & this.mask;
    k.read(this.outL, wetL, t0, this.mask);
    k.read(this.outR, wetR, t0, this.mask);
  }
}

/** Frames of a segment's output ring (Segment's). */
function ringOf(d: { start: number; size: number }): number {
  let ring = 1;
  while (ring < d.start + d.size * 4 + BLOCK) ring <<= 1;
  return ring;
}

/** Bytes a segment's running state takes. */
function stateOf(d: { start: number; size: number; parts: number }): number {
  return (d.size * 2 * 6 + (d.size / 2 + 1) * d.parts * 4 * 2 + ringOf(d) * 2) * 8;
}

/** Convolver's work on SIMD: made by `simdConvolver`. */
export class SimdConvolver {
  private readonly h: Heap;
  private readonly held: Holding;
  private readonly segments: SimdSegment[] = [];
  /** The head: its last two blocks of input a side, and its taps (0: none). */
  private readonly hist: number;
  private readonly ll: number = 0;
  private readonly rr: number = 0;
  private readonly rl: number = 0;
  private readonly lr: number = 0;
  private gone = false;

  constructor(h: Heap, p: PreparedImpulse, work: SegmentWork[]) {
    this.h = h;
    const hist = BLOCK * 2 * 2 * 8;
    const at = h.alloc(hist + p.segments.reduce((sum, s) => sum + stateOf(s), 0));
    let spectra: number;
    try {
      spectra = response(h, p);
    } catch (err) {
      h.free(at);
      throw err;
    }
    this.held = { heap: h, at, response: p };
    this.hist = at;
    if (p.head) {
      const path = BLOCK * 4;
      this.ll = spectra;
      this.rr = spectra + path;
      spectra += path * 2;
      if (p.head.rl && p.head.lr) {
        this.rl = spectra;
        this.lr = spectra + path;
        spectra += path * 2;
      }
    }
    let state = at + hist;
    p.segments.forEach((s, i) => {
      this.segments.push(new SimdSegment(h, s, work[i] as SegmentWork, state, spectra));
      state += stateOf(s);
      spectra += pathOf(s) * (s.rl && s.lr ? 4 : 2);
    });
    dropped?.register(this, this.held, this);
  }

  process(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    cross: number,
    b: number,
  ): void {
    if (this.gone) {
      outL.fill(0, 0, BLOCK);
      outR.fill(0, 0, BLOCK);
      return;
    }
    const { k, f32, f64, sums } = this.h;
    const i = this.h.inL / 4;
    const o = this.h.wetL / 4;
    for (let n = 0; n < BLOCK; n++) {
      f32[i + n] = inL[n] as number;
      f32[i + BLOCK + n] = inR[n] as number;
    }
    if (this.ll) {
      const side = BLOCK * 8;
      const histL = this.hist;
      const histR = histL + side * 2;
      f64.copyWithin(histL / 8, histL / 8 + BLOCK, histL / 8 + BLOCK * 2);
      f64.copyWithin(histR / 8, histR / 8 + BLOCK, histR / 8 + BLOCK * 2);
      k.take(this.h.inL, histL + side);
      k.take(this.h.inR, histR + side);
      k.direct(histL, this.ll, sums);
      k.direct(histR, this.rr, sums + side);
      let far = 0;
      if (this.rl) {
        // left out hears the right input through RL; right out hears the left through LR
        far = sums + side * 2;
        k.direct(histR, this.rl, far);
        k.direct(histL, this.lr, far + side);
      }
      k.join(sums, far, cross, this.h.wetL);
      k.join(sums + side, far ? far + side : 0, cross, this.h.wetR);
    } else f32.fill(0, o, o + BLOCK * 2);
    for (const s of this.segments) {
      s.run(cross);
      s.read(b);
    }
    for (let n = 0; n < BLOCK; n++) {
      outL[n] = f32[o + n] as number;
      outR[n] = f32[o + BLOCK + n] as number;
    }
  }

  /** Give its memory back: it's silent from here on. */
  free(): void {
    if (this.gone) return;
    this.gone = true;
    dropped?.unregister(this);
    giveBack(this.held);
  }
}

/** A convolver on SIMD, or null where the plain one has to play (no SIMD here, no memory left). */
export function simdConvolver(p: PreparedImpulse, work: SegmentWork[]): SimdConvolver | null {
  const h = simd();
  if (!h) return null;
  try {
    return new SimdConvolver(h, p, work);
  } catch {
    return null;
  }
}
