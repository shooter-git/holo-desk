/**
 * The engine's heaviest loops on WebAssembly SIMD (wasm/kernel.ts, compiled into simd-kernel.ts): the
 * convolver (convolver-simd.ts), sample-rate conversion (resample.ts), the long transforms a generated
 * space is made with (fft.ts) and numpy's normal draws (random.ts). Each is its plain JavaScript's own arithmetic, two doubles at a
 * time, to the same numbers bit for bit; the plain one is there for anywhere without SIMD, or with no
 * memory left, and for the tests to compare with.
 *
 * Each thread has one module and one memory, which grows as it's asked for and is handed out here.
 */
import type { FftPlan } from './fft.ts';
import { KERNEL } from './simd-kernel.ts';

const BLOCK = 128;
const PAGE = 65536;
/** A thread never holds more than this (bytes): past it, the plain code does the work. */
const MOST = 1024 * 1024 * 1024;
/** Of which, filter tables kept for good at most. */
const KEPT = 32 * 1024 * 1024;
/** The memory for work done within one call. */
export const SCRATCH = 65536;

/** (Not in every build's types: a page's and Node's have it, the engine's own don't.) */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array<ArrayBuffer>) => object;
  Instance: new (module: object, imports: object) => { exports: unknown };
};

interface Kernel {
  memory: { buffer: ArrayBuffer; grow(pages: number): number };
  swap(pairs: number, count: number, re: number, im: number): void;
  single(n: number, re: number, im: number): void;
  passOne(n: number, w: number, re: number, im: number): void;
  pass(n: number, len: number, w: number, re: number, im: number): void;
  pairUp(from: number, to: number, bins: number, parts: number): void;
  spectrum(half: number, parts: number, newest: number, re: number, im: number, xL: number, xR: number): void;
  sum(
    from: number,
    to: number,
    half: number,
    parts: number,
    newest: number,
    xL: number,
    xR: number,
    ll: number,
    rr: number,
    rl: number,
    lr: number,
    cross: number,
    re: number,
    im: number,
  ): void;
  finish(half: number, re: number, im: number, outL: number, outR: number, t0: number, mask: number): void;
  read(out: number, wet: number, t0: number, mask: number): void;
  take(from: number, to: number): void;
  direct(x: number, h: number, y: number): void;
  join(near: number, far: number, cross: number, wet: number): void;
  centered(w: number, kernel: number, K: number, n: number, out: number): void;
  between(
    x: number,
    from: number,
    at: number,
    count: number,
    kernel: number,
    taps: number,
    phases: number,
    out: number,
  ): void;
  weave(x: number, step: number, count: number, to: number): void;
  normals(state: number, tables: number, out: number, count: number): void;
  convert(x: number, t: number, taps: number, up: number, down: number, first: number, out: number): void;
}

/** The module's bytes (a worklet has no atob). */
function bytes(base64: string): Uint8Array<ArrayBuffer> {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out = new Uint8Array(Math.floor((base64.length * 3) / 4));
  let n = 0;
  let held = 0;
  let bits = 0;
  for (const c of base64) {
    const v = abc.indexOf(c);
    if (v < 0) break;
    held = ((held << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (held >> bits) & 255;
    }
  }
  return out.slice(0, n);
}

/** A transform size's tables in the memory. */
export interface Tables {
  pairs: number;
  count: number;
  passes: number[];
}

/** A thread's module and its memory, handed out in runs of 16-byte steps. */
export class Heap {
  readonly k: Kernel;
  f64 = new Float64Array(0);
  f32 = new Float32Array(0);
  u32 = new Uint32Array(0);
  /** The free runs, in order of place, none touching the next. */
  private readonly gaps: { at: number; size: number }[] = [];
  private readonly sizes = new Map<number, number>();
  private readonly plans = new Map<number, Tables>();
  private readonly kept = new WeakMap<Float64Array, number>();
  private keptBytes = 0;
  /** A block in and out, and the direct sound's four sums, for whichever convolver is playing. */
  readonly inL: number;
  readonly inR: number;
  readonly wetL: number;
  readonly wetR: number;
  readonly sums: number;
  /** SCRATCH bytes for work done within one call (a filter's window, a voice's source). */
  readonly scratch: number;

  constructor(k: Kernel) {
    this.k = k;
    // (nothing is ever at 0: a pointer of 0 is "none")
    this.alloc(16);
    this.inL = this.alloc(BLOCK * 4 * 4);
    this.inR = this.inL + BLOCK * 4;
    this.wetL = this.inR + BLOCK * 4;
    this.wetR = this.wetL + BLOCK * 4;
    this.sums = this.alloc(BLOCK * 8 * 4);
    this.scratch = this.alloc(SCRATCH);
  }

  /** One stage of a transform (fftStage) on arrays in the memory. */
  stage(plan: FftPlan, tables: Tables, stage: number, re: number, im: number): void {
    const { k } = this;
    if (stage === 0) k.swap(tables.pairs, tables.count, re, im);
    else if (plan.single && stage === 1) k.single(plan.size, re, im);
    else {
      const pass = stage - (plan.single ? 2 : 1);
      const len = (plan.passes[pass] as { len: number }).len;
      const w = tables.passes[pass] as number;
      if (len === 2) k.passOne(plan.size, w, re, im);
      else k.pass(plan.size, len, w, re, im);
    }
  }

  /** `size` bytes, all zero. Throws when there's no more to be had. */
  alloc(size: number): number {
    const want = Math.max(16, (size + 15) & ~15);
    let i = this.gaps.findIndex((g) => g.size >= want);
    if (i < 0) {
      const end = this.k.memory.buffer.byteLength;
      const last = this.gaps.at(-1);
      const spare = last && last.at + last.size === end ? last.size : 0;
      const pages = Math.ceil((want - spare) / PAGE);
      if (end + pages * PAGE > MOST) throw new RangeError('No more memory for SIMD');
      this.k.memory.grow(pages);
      const buffer = this.k.memory.buffer;
      this.f64 = new Float64Array(buffer);
      this.f32 = new Float32Array(buffer);
      this.u32 = new Uint32Array(buffer);
      if (last && spare) last.size += pages * PAGE;
      else this.gaps.push({ at: end, size: pages * PAGE });
      i = this.gaps.length - 1;
    }
    const gap = this.gaps[i] as { at: number; size: number };
    const at = gap.at;
    gap.at += want;
    gap.size -= want;
    if (!gap.size) this.gaps.splice(i, 1);
    this.sizes.set(at, want);
    this.f64.fill(0, at / 8, (at + want) / 8);
    return at;
  }

  free(at: number): void {
    const size = this.sizes.get(at);
    if (size === undefined) return;
    this.sizes.delete(at);
    let i = this.gaps.findIndex((g) => g.at > at);
    if (i < 0) i = this.gaps.length;
    const before = this.gaps[i - 1];
    const after = this.gaps[i];
    const joinsBefore = before !== undefined && before.at + before.size === at;
    const joinsAfter = after !== undefined && at + size === after.at;
    if (joinsBefore && joinsAfter) {
      before.size += size + after.size;
      this.gaps.splice(i, 1);
    } else if (joinsBefore) before.size += size;
    else if (joinsAfter) {
      after.at = at;
      after.size += size;
    } else this.gaps.splice(i, 0, { at, size });
  }

  /** Bytes handed out now (for the tests). */
  get held(): number {
    let sum = 0;
    for (const s of this.sizes.values()) sum += s;
    return sum;
  }

  /**
   * A filter's table, copied here for good (made once, as the table itself is, and used by whatever
   * plays through it); 0 when there have been too many.
   */
  keep(table: Float64Array): number {
    let at = this.kept.get(table);
    if (at === undefined) {
      if (this.keptBytes + table.byteLength > KEPT) return 0;
      at = this.alloc(table.byteLength);
      this.keptBytes += table.byteLength;
      this.f64.set(table, at / 8);
      this.kept.set(table, at);
    }
    return at;
  }

  /** A run given back a moment after it was taken (work done in one go), whatever happens meanwhile. */
  borrow<T>(size: number, use: (at: number) => T): T {
    const at = this.alloc(size);
    try {
      return use(at);
    } finally {
      this.free(at);
    }
  }

  /** A transform size's tables: the bit reversal's swaps, then each pass's twiddles. Kept for good. */
  tables(plan: FftPlan): Tables {
    const had = this.plans.get(plan.size);
    if (had) return had;
    const swaps: number[] = [];
    for (let i = 0; i < plan.size; i++) {
      const j = plan.rev[i] as number;
      if (j > i) swaps.push(i, j);
    }
    const pairs = this.alloc(swaps.length * 4);
    this.u32.set(swaps, pairs / 4);
    const passes = plan.passes.map((p) => {
      const q = p.len / 2;
      const at = this.alloc(q * 4 * 8);
      [p.w1r, p.w1i, p.w2r, p.w2i].forEach((w, i) => {
        this.f64.set(w, at / 8 + i * q);
      });
      return at;
    });
    const made = { pairs, count: swaps.length / 2, passes };
    this.plans.set(plan.size, made);
    return made;
  }
}

let heap: Heap | null | undefined;
let allowed = true;

/** This thread's module, made the first time it's wanted; null where there's none to be had. */
export function simd(): Heap | null {
  if (!allowed) return null;
  if (heap === undefined) {
    try {
      const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes(KERNEL)), {
        math: { exp: Math.exp, log1p: Math.log1p },
      });
      heap = new Heap(instance.exports as Kernel);
    } catch {
      heap = null;
    }
  }
  return heap;
}

/** What's made or worked out from here on uses SIMD or doesn't (the tests' and the bench's: they compare the two). */
export function useSimd(on: boolean): void {
  allowed = on;
}

/** Whether this thread works on SIMD, and the bytes held. */
export function simdState(): { on: boolean; held: number } {
  const h = simd();
  return { on: h !== null, held: h?.held ?? 0 };
}
