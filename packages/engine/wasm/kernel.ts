/**
 * The engine's heaviest loops in WebAssembly SIMD (AssemblyScript; compiled into src/simd-kernel.ts by
 * `node tools/wasm.mjs`).
 *
 * Every function here is one of convolver.ts's, fft.ts's or resample.ts's own loops: the same double-precision
 * products and sums in the same order, two at a time where they don't depend on each other. WebAssembly's
 * arithmetic is IEEE 754's everywhere, as JavaScript's is, so the numbers are the same to the bit
 * (test/simd.test.ts compares them). Nothing here may be reordered, fused (relaxed SIMD's
 * multiply-add) or taken in another order, however much faster: the sound would change.
 *
 * Pointers are bytes into the module's memory, which src/simd.ts hands out.
 */

/** Frames a block (convolver.ts's BLOCK). */
const BLOCK: usize = 128;

// @ts-ignore: AssemblyScript's decorator
@inline
function neg0(): v128 {
  return i64x2(i64.MIN_VALUE, 0);
}

/** The bit reversal: `count` pairs of places to swap (u32 each), in both arrays. */
export function swap(pairs: usize, count: usize, re: usize, im: usize): void {
  for (let p = pairs, end = pairs + (count << 3); p < end; p += 8) {
    const i = <usize>load<u32>(p) << 3;
    const j = <usize>load<u32>(p, 4) << 3;
    const tr = load<f64>(re + i);
    store<f64>(re + i, load<f64>(re + j));
    store<f64>(re + j, tr);
    const ti = load<f64>(im + i);
    store<f64>(im + i, load<f64>(im + j));
    store<f64>(im + j, ti);
  }
}

/** The stage of length 2, alone. */
export function single(n: usize, re: usize, im: usize): void {
  for (let a: usize = 0, end = n << 3; a < end; a += 16) {
    const xr = load<f64>(re + a, 8);
    const xi = load<f64>(im + a, 8);
    const yr = load<f64>(re + a);
    const yi = load<f64>(im + a);
    store<f64>(re + a, yr - xr, 8);
    store<f64>(im + a, yi - xi, 8);
    store<f64>(re + a, yr + xr);
    store<f64>(im + a, yi + xi);
  }
}

/** The first pass of a size without a single stage (its first length 2: one butterfly a group). */
export function passOne(n: usize, w: usize, re: usize, im: usize): void {
  const ar = load<f64>(w);
  const ai = load<f64>(w, 8);
  const cr = load<f64>(w, 16);
  const ci = load<f64>(w, 24);
  for (let a: usize = 0, end = n << 3; a < end; a += 32) {
    const x1r = load<f64>(re + a, 8);
    const x1i = load<f64>(im + a, 8);
    const x3r = load<f64>(re + a, 24);
    const x3i = load<f64>(im + a, 24);
    const b1r = x1r * ar - x1i * ai;
    const b1i = x1r * ai + x1i * ar;
    const b3r = x3r * ar - x3i * ai;
    const b3i = x3r * ai + x3i * ar;
    const x0r = load<f64>(re + a);
    const x0i = load<f64>(im + a);
    const x2r = load<f64>(re + a, 16);
    const x2i = load<f64>(im + a, 16);
    const t0r = x0r + b1r;
    const t0i = x0i + b1i;
    const t1r = x0r - b1r;
    const t1i = x0i - b1i;
    const t2r = x2r + b3r;
    const t2i = x2i + b3i;
    const t3r = x2r - b3r;
    const t3i = x2i - b3i;
    const u2r = t2r * cr - t2i * ci;
    const u2i = t2r * ci + t2i * cr;
    const v3r = t3r * cr - t3i * ci;
    const v3i = t3r * ci + t3i * cr;
    store<f64>(re + a, t0r + u2r);
    store<f64>(im + a, t0i + u2i);
    store<f64>(re + a, t0r - u2r, 16);
    store<f64>(im + a, t0i - u2i, 16);
    store<f64>(re + a, t1r + v3i, 8);
    store<f64>(im + a, t1i - v3r, 8);
    store<f64>(re + a, t1r - v3i, 24);
    store<f64>(im + a, t1i + v3r, 24);
  }
}

/** A pass of two stages (first length `len`, 4 or more): `w` holds w1r, w1i, w2r, w2i, len/2 each. */
export function pass(n: usize, len: usize, w: usize, re: usize, im: usize): void {
  const q = len << 2; // len/2 doubles, in bytes
  const two = len << 3;
  const w1i = w + q;
  const w2r = w1i + q;
  const w2i = w2r + q;
  for (let start: usize = 0, end = n << 3; start < end; start += two << 1) {
    const r0 = re + start;
    const i0 = im + start;
    const r1 = r0 + q;
    const i1 = i0 + q;
    const r2 = r0 + two;
    const i2 = i0 + two;
    const r3 = r2 + q;
    const i3 = i2 + q;
    for (let k: usize = 0; k < q; k += 16) {
      const ar = v128.load(w + k);
      const ai = v128.load(w1i + k);
      const x1r = v128.load(r1 + k);
      const x1i = v128.load(i1 + k);
      const x3r = v128.load(r3 + k);
      const x3i = v128.load(i3 + k);
      const b1r = f64x2.sub(f64x2.mul(x1r, ar), f64x2.mul(x1i, ai));
      const b1i = f64x2.add(f64x2.mul(x1r, ai), f64x2.mul(x1i, ar));
      const b3r = f64x2.sub(f64x2.mul(x3r, ar), f64x2.mul(x3i, ai));
      const b3i = f64x2.add(f64x2.mul(x3r, ai), f64x2.mul(x3i, ar));
      const x0r = v128.load(r0 + k);
      const x0i = v128.load(i0 + k);
      const x2r = v128.load(r2 + k);
      const x2i = v128.load(i2 + k);
      const t0r = f64x2.add(x0r, b1r);
      const t0i = f64x2.add(x0i, b1i);
      const t1r = f64x2.sub(x0r, b1r);
      const t1i = f64x2.sub(x0i, b1i);
      const t2r = f64x2.add(x2r, b3r);
      const t2i = f64x2.add(x2i, b3i);
      const t3r = f64x2.sub(x2r, b3r);
      const t3i = f64x2.sub(x2i, b3i);
      const cr = v128.load(w2r + k);
      const ci = v128.load(w2i + k);
      const u2r = f64x2.sub(f64x2.mul(t2r, cr), f64x2.mul(t2i, ci));
      const u2i = f64x2.add(f64x2.mul(t2r, ci), f64x2.mul(t2i, cr));
      const v3r = f64x2.sub(f64x2.mul(t3r, cr), f64x2.mul(t3i, ci));
      const v3i = f64x2.add(f64x2.mul(t3r, ci), f64x2.mul(t3i, cr));
      v128.store(r0 + k, f64x2.add(t0r, u2r));
      v128.store(i0 + k, f64x2.add(t0i, u2i));
      v128.store(r2 + k, f64x2.sub(t0r, u2r));
      v128.store(i2 + k, f64x2.sub(t0i, u2i));
      v128.store(r1 + k, f64x2.add(t1r, v3i));
      v128.store(i1 + k, f64x2.sub(t1i, v3r));
      v128.store(r3 + k, f64x2.sub(t1r, v3i));
      v128.store(i3 + k, f64x2.add(t1i, v3r));
    }
  }
}

/** The period's spectrum into its slot (Segment.spectrum). */
export function spectrum(
  half: usize,
  parts: usize,
  newest: usize,
  re: usize,
  im: usize,
  xL: usize,
  xR: usize,
): void {
  const m = half << 1;
  const step = parts << 4;
  let at = newest << 4;
  for (let k: usize = 0; k <= half; k++) {
    const j = ((m - k) & (m - 1)) << 3;
    const i = k << 3;
    const a = load<f64>(re + i);
    const bb = load<f64>(im + i);
    const c = load<f64>(re + j);
    const d = load<f64>(im + j);
    store<f64>(xL + at, (a + c) / 2);
    store<f64>(xL + at, (bb - d) / 2, 8);
    store<f64>(xR + at, (bb + d) / 2);
    store<f64>(xR + at, (c - a) / 2, 8);
    at += step;
  }
}

/** (ar + i·ai)(h) for a response's bin h (two floats), as [re, im]: ar·hr − ai·hi and ar·hi + ai·hr. */
// @ts-ignore: AssemblyScript's decorator
@inline
function times(ar: v128, ai: v128, h: usize): v128 {
  const v = f64x2.promote_low_f32x4(v128.load64_zero(h));
  const turned = v128.xor(f64x2.mul(ai, v128.shuffle<f64>(v, v, 1, 0)), neg0());
  return f64x2.add(f64x2.mul(ar, v), turned);
}

/** Bins `from` to `to` of the period's sum (Segment.sum), of a response with cross paths or (`rl` 0) without. */
export function sum(
  from: usize,
  to: usize,
  half: usize,
  parts: usize,
  newest: usize,
  xL: usize,
  xR: usize,
  ll: usize,
  rr: usize,
  rl: usize,
  lr: usize,
  cross: f64,
  re: usize,
  im: usize,
): void {
  const crossed = rl != 0;
  const mixed = crossed && cross != 0;
  const bleed = f64x2.splat(cross);
  const m = half << 1;
  for (let k = from; k < to; k++) {
    const base = k * (parts << 3);
    let l = f64x2.splat(0);
    let r = f64x2.splat(0);
    let lc = f64x2.splat(0);
    let rc = f64x2.splat(0);
    let hi = base;
    let xi = (base + (newest << 3)) << 1;
    let stop = base + ((parts - newest) << 3);
    for (let run = 0; run < 2; run++) {
      if (crossed) {
        for (; hi < stop; hi += 8, xi += 16) {
          const ar = v128.load64_splat(xL + xi);
          const ai = v128.load64_splat(xL + xi, 8);
          const br = v128.load64_splat(xR + xi);
          const bi = v128.load64_splat(xR + xi, 8);
          l = f64x2.add(l, times(ar, ai, ll + hi));
          r = f64x2.add(r, times(br, bi, rr + hi));
          lc = f64x2.add(lc, times(br, bi, rl + hi));
          rc = f64x2.add(rc, times(ar, ai, lr + hi));
        }
      } else {
        for (; hi < stop; hi += 8, xi += 16) {
          const ar = v128.load64_splat(xL + xi);
          const ai = v128.load64_splat(xL + xi, 8);
          const br = v128.load64_splat(xR + xi);
          const bi = v128.load64_splat(xR + xi, 8);
          l = f64x2.add(l, times(ar, ai, ll + hi));
          r = f64x2.add(r, times(br, bi, rr + hi));
        }
      }
      xi = base << 1;
      stop = base + (parts << 3);
    }
    if (mixed) {
      l = f64x2.add(l, f64x2.mul(bleed, lc));
      r = f64x2.add(r, f64x2.mul(bleed, rc));
    }
    const yl = f64x2.extract_lane(l, 0);
    const yli = f64x2.extract_lane(l, 1);
    const yr = f64x2.extract_lane(r, 0);
    const yri = f64x2.extract_lane(r, 1);
    const i = k << 3;
    store<f64>(re + i, yl - yri);
    store<f64>(im + i, yli + yr);
    if (k > 0 && k < half) {
      const j = (m - k) << 3;
      store<f64>(re + j, yl + yri);
      store<f64>(im + j, -yli + yr);
    }
  }
}

/** The second half of the inverse transform, scaled, into the output rings from frame `t0` (Segment.finish). */
export function finish(half: usize, re: usize, im: usize, outL: usize, outR: usize, t0: usize, mask: usize): void {
  const s: f64 = 1 / <f64>(half << 1);
  const r = re + (half << 3);
  const q = im + (half << 3);
  for (let i: usize = 0; i < half; i++) {
    const at = ((t0 + i) & mask) << 3;
    store<f64>(outL + at, load<f64>(r + (i << 3)) * s);
    store<f64>(outR + at, load<f64>(q + (i << 3)) * s);
  }
}

/** Add a block's output to `wet` (doubles, rounded to a float after each segment's) and clear it from the ring. */
export function read(out: usize, wet: usize, t0: usize, mask: usize): void {
  for (let i: usize = 0; i < BLOCK; i++) {
    const at = out + (((t0 + i) & mask) << 3);
    const w = wet + (i << 2);
    store<f32>(w, <f32>(<f64>load<f32>(w) + load<f64>(at)));
    store<f64>(at, 0);
  }
}

/** A block of floats into doubles. */
export function take(from: usize, to: usize): void {
  for (let i: usize = 0; i < BLOCK; i += 2)
    v128.store(to + (i << 3), f64x2.promote_low_f32x4(v128.load64_zero(from + (i << 2))));
}

/**
 * The first taps, directly: each output frame's products from tap 0 up, two frames side by side.
 * `x` is the input's last two blocks (doubles), `h` a path's taps (floats); the sum goes to `y`.
 */
export function direct(x: usize, h: usize, y: usize): void {
  const now = x + (BLOCK << 3);
  // four pairs of frames at once: each tap's products are then ready by the next tap's sums
  for (let i: usize = 0; i < BLOCK; i += 8) {
    let a = f64x2.splat(0);
    let b = f64x2.splat(0);
    let c = f64x2.splat(0);
    let d = f64x2.splat(0);
    let p = now + (i << 3);
    for (let j: usize = 0; j < BLOCK; j++, p -= 8) {
      const t = f64x2.splat(<f64>load<f32>(h + (j << 2)));
      a = f64x2.add(a, f64x2.mul(v128.load(p), t));
      b = f64x2.add(b, f64x2.mul(v128.load(p, 16), t));
      c = f64x2.add(c, f64x2.mul(v128.load(p, 32), t));
      d = f64x2.add(d, f64x2.mul(v128.load(p, 48), t));
    }
    const o = y + (i << 3);
    v128.store(o, a);
    v128.store(o, b, 16);
    v128.store(o, c, 32);
    v128.store(o, d, 48);
  }
}

/** The direct sound's two paths into the block's output: near + cross · far, as floats. */
export function join(near: usize, far: usize, cross: f64, wet: usize): void {
  for (let i: usize = 0; i < BLOCK; i++) {
    const f = far != 0 ? load<f64>(far + (i << 3)) : 0;
    store<f32>(wet + (i << 2), <f32>(load<f64>(near + (i << 3)) + cross * f));
  }
}

/** Outputs of a rate conversion worked out side by side. */
const LANES: usize = 8;

/**
 * Eight stretches of the input, each `step` frames after the last, laid frame by frame side by side:
 * `count` frames of each, from `x` (doubles) to `to`.
 */
export function weave(x: usize, step: usize, count: usize, to: usize): void {
  for (let lane: usize = 0; lane < LANES; lane++) {
    let from = x + ((lane * step) << 3);
    let at = to + (lane << 3);
    for (let i: usize = 0; i < count; i++, from += 8, at += LANES << 3) store<f64>(at, load<f64>(from));
  }
}

/**
 * Eight turns of the conversion's filters at once (resample.ts): outputs `up` apart use the same
 * filter, `down` input frames further on, so each is a lane of `x` (as `weave` laid it) and its products
 * are summed from its first tap to its last, as they are one at a time. `first`: the first output's
 * filter. The outputs (floats) go to `out`, lane after lane, `up` to each.
 */
export function convert(
  x: usize,
  t: usize,
  taps: usize,
  up: usize,
  down: usize,
  first: usize,
  out: usize,
): void {
  let phase = first;
  let base: usize = 0;
  const row = taps << 3;
  const lane = up << 2;
  for (let i: usize = 0; i < up; i++) {
    let p = x + base * (LANES << 3);
    let c = t + phase * row;
    const end = c + row;
    let a0 = f64x2.splat(0);
    let a1 = f64x2.splat(0);
    let a2 = f64x2.splat(0);
    let a3 = f64x2.splat(0);
    for (; c < end; c += 8, p += LANES << 3) {
      const w = v128.load64_splat(c);
      a0 = f64x2.add(a0, f64x2.mul(v128.load(p), w));
      a1 = f64x2.add(a1, f64x2.mul(v128.load(p, 16), w));
      a2 = f64x2.add(a2, f64x2.mul(v128.load(p, 32), w));
      a3 = f64x2.add(a3, f64x2.mul(v128.load(p, 48), w));
    }
    const o = out + (i << 2);
    store<f32>(o, <f32>f64x2.extract_lane(a0, 0));
    store<f32>(o + lane, <f32>f64x2.extract_lane(a0, 1));
    store<f32>(o + lane * 2, <f32>f64x2.extract_lane(a1, 0));
    store<f32>(o + lane * 3, <f32>f64x2.extract_lane(a1, 1));
    store<f32>(o + lane * 4, <f32>f64x2.extract_lane(a2, 0));
    store<f32>(o + lane * 5, <f32>f64x2.extract_lane(a2, 1));
    store<f32>(o + lane * 6, <f32>f64x2.extract_lane(a3, 0));
    store<f32>(o + lane * 7, <f32>f64x2.extract_lane(a3, 1));
    phase += down;
    while (phase >= up) {
      phase -= up;
      base++;
    }
  }
}
