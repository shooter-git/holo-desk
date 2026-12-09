/**
 * The FFT the engine's convolution uses: iterative, in place, on separate real and imaginary arrays,
 * with its tables made once per size. Pairs of radix-2 stages run as one radix-4 pass (half the trips
 * through memory), each pass with its twiddles laid out in the order it reads them. The same
 * arithmetic everywhere the engine runs.
 *
 * A transform is a run of stages (the bit reversal, then each pass), and a caller may run them one at
 * a time (`fftStage`) across several audio blocks: the stages touch the arrays in the same order
 * either way, so a transform in pieces is the same numbers as one in a go.
 */

interface Pass {
  /** The first of the pair's stage lengths (the second is twice it). */
  len: number;
  /** W_len^k and W_2len^k for k below len/2. */
  w1r: Float64Array;
  w1i: Float64Array;
  w2r: Float64Array;
  w2i: Float64Array;
}

export interface FftPlan {
  size: number;
  rev: Uint32Array;
  /** Precomputed bit-reversal swap pairs (swapA[s] < swapB[s]) so stage 0 has no branch. */
  swapA: Int32Array;
  swapB: Int32Array;
  /** An odd number of stages: the first (length 2, no twiddles) runs alone. */
  single: boolean;
  passes: Pass[];
  /** How many stages a transform of this size is: the bit reversal, the single stage if any, then the passes. */
  stages: number;
}

const plans = new Map<number, FftPlan>();

export function fftPlan(size: number): FftPlan {
  let p = plans.get(size);
  if (p) return p;
  if (size & (size - 1)) throw new Error(`FFT size ${size} is not a power of two`);
  const bits = Math.log2(size);
  const rev = new Uint32Array(size);
  let swaps = 0;
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
    if (r > i) swaps++;
  }
  const swapA = new Int32Array(swaps);
  const swapB = new Int32Array(swaps);
  for (let i = 0, s = 0; i < size; i++) {
    const j = rev[i] as number;
    if (j > i) {
      swapA[s] = i;
      swapB[s] = j;
      s++;
    }
  }
  const single = bits % 2 === 1;
  const passes: Pass[] = [];
  for (let len = single ? 4 : 2; len < size; len *= 4) {
    const q = len / 2;
    const w1r = new Float64Array(q);
    const w1i = new Float64Array(q);
    const w2r = new Float64Array(q);
    const w2i = new Float64Array(q);
    for (let k = 0; k < q; k++) {
      w1r[k] = Math.cos((2 * Math.PI * k) / len);
      w1i[k] = -Math.sin((2 * Math.PI * k) / len);
      w2r[k] = Math.cos((2 * Math.PI * k) / (2 * len));
      w2i[k] = -Math.sin((2 * Math.PI * k) / (2 * len));
    }
    passes.push({ len, w1r, w1i, w2r, w2i });
  }
  p = { size, rev, swapA, swapB, single, passes, stages: 1 + (single ? 1 : 0) + passes.length };
  plans.set(size, p);
  return p;
}

/** Stage `stage` of the forward transform (0 to plan.stages − 1, in order) in place, no scaling. */
export function fftStage(plan: FftPlan, stage: number, re: Float64Array, im: Float64Array): void {
  const n = plan.size;
  if (n < 2) return;
  if (stage === 0) {
    const { swapA, swapB } = plan;
    for (let s = 0, m = swapA.length; s < m; s++) {
      const i = swapA[s] as number;
      const j = swapB[s] as number;
      const tr = re[i] as number;
      re[i] = re[j] as number;
      re[j] = tr;
      const ti = im[i] as number;
      im[i] = im[j] as number;
      im[j] = ti;
    }
    return;
  }
  let pass = stage - 1;
  if (plan.single) {
    if (pass === 0) {
      for (let a = 0; a < n; a += 2) {
        const r0 = re[a] as number;
        const i0 = im[a] as number;
        const r1 = re[a + 1] as number;
        const i1 = im[a + 1] as number;
        re[a] = r0 + r1;
        im[a] = i0 + i1;
        re[a + 1] = r0 - r1;
        im[a + 1] = i0 - i1;
      }
      return;
    }
    pass--;
  }
  const { len, w1r, w1i, w2r, w2i } = plan.passes[pass] as Pass;
  if (len === 2) {
    // q === 1: all twiddles are W^0 = 1, so skip trivial multiplies
    for (let a0 = 0; a0 < n; a0 += 4) {
      const r0 = re[a0] as number;
      const i0 = im[a0] as number;
      const r1 = re[a0 + 1] as number;
      const i1 = im[a0 + 1] as number;
      const r2 = re[a0 + 2] as number;
      const i2 = im[a0 + 2] as number;
      const r3 = re[a0 + 3] as number;
      const i3 = im[a0 + 3] as number;
      const t0r = r0 + r1;
      const t0i = i0 + i1;
      const t1r = r0 - r1;
      const t1i = i0 - i1;
      const t2r = r2 + r3;
      const t2i = i2 + i3;
      const t3r = r2 - r3;
      const t3i = i2 - i3;
      re[a0] = t0r + t2r;
      im[a0] = t0i + t2i;
      re[a0 + 2] = t0r - t2r;
      im[a0 + 2] = t0i - t2i;
      re[a0 + 1] = t1r + t3i;
      im[a0 + 1] = t1i - t3r;
      re[a0 + 3] = t1r - t3i;
      im[a0 + 3] = t1i + t3r;
    }
    return;
  }
  const q = len / 2;
  const step = 2 * len;
  for (let start = 0; start < n; start += step) {
    for (let k = 0; k < q; k++) {
      const a0 = start + k;
      const a1 = a0 + q;
      const a2 = a0 + len;
      const a3 = a2 + q;
      const r0 = re[a0] as number;
      const i0 = im[a0] as number;
      const r1 = re[a1] as number;
      const i1 = im[a1] as number;
      const r2 = re[a2] as number;
      const i2 = im[a2] as number;
      const r3 = re[a3] as number;
      const i3 = im[a3] as number;
      const ar = w1r[k] as number;
      const ai = w1i[k] as number;
      // the first stage: (a0, a1) and (a2, a3), each by W_len^k
      const b1r = r1 * ar - i1 * ai;
      const b1i = r1 * ai + i1 * ar;
      const b3r = r3 * ar - i3 * ai;
      const b3i = r3 * ai + i3 * ar;
      const t0r = r0 + b1r;
      const t0i = i0 + b1i;
      const t1r = r0 - b1r;
      const t1i = i0 - b1i;
      const t2r = r2 + b3r;
      const t2i = i2 + b3i;
      const t3r = r2 - b3r;
      const t3i = i2 - b3i;
      // the second: (a0, a2) by W_2len^k, (a1, a3) by W_2len^(k + len/2) = −i · W_2len^k
      const cr = w2r[k] as number;
      const ci = w2i[k] as number;
      const u2r = t2r * cr - t2i * ci;
      const u2i = t2r * ci + t2i * cr;
      const v3r = t3r * cr - t3i * ci;
      const v3i = t3r * ci + t3i * cr;
      // −i · (v3r + i v3i) = v3i − i v3r
      re[a0] = t0r + u2r;
      im[a0] = t0i + u2i;
      re[a2] = t0r - u2r;
      im[a2] = t0i - u2i;
      re[a1] = t1r + v3i;
      im[a1] = t1i - v3r;
      re[a3] = t1r - v3i;
      im[a3] = t1i + v3r;
    }
  }
}

/** Forward transform in place (no scaling): every stage, one after the other. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n < 2) return;
  const plan = fftPlan(n);
  for (let s = 0; s < plan.stages; s++) fftStage(plan, s, re, im);
}

/** The inverse's scaling by 1/n (its stages are the forward transform's with real and imaginary swapped). */
export function ifftScale(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  const s = 1 / n;
  for (let i = 0; i < n; i++) {
    re[i] = (re[i] as number) * s;
    im[i] = (im[i] as number) * s;
  }
}

/** Inverse transform in place, scaled by 1/n (the forward transform with real and imaginary swapped). */
export function ifft(re: Float64Array, im: Float64Array): void {
  fft(im, re);
  ifftScale(re, im);
}
