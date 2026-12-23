/**
 * The engine's heaviest loops in WebAssembly SIMD (AssemblyScript; compiled into src/simd-kernel.ts by
 * `node tools/wasm.mjs`).
 *
 * Every function here is one of convolver.ts's, fft.ts's, resample.ts's or random.ts's own loops: the same double-precision
 * products and sums in the same order, two at a time where they don't depend on each other. WebAssembly's
 * arithmetic is IEEE 754's everywhere, as JavaScript's is, so the numbers are the same to the bit
 * (test/simd.test.ts compares them). Nothing here may be reordered, fused (relaxed SIMD's
 * multiply-add) or taken in another order, however much faster: the sound would change.
 *
 * Pointers are bytes into the module's memory, which src/simd.ts hands out.
 */

/** Frames a block (convolver.ts's BLOCK). */
const BLOCK: usize = 128;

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

/**
 * The spectra's layout here: bins two and two, and within a pair the parts one after another, each as
 * [re, re', im, im'] (the pair's two bins side by side), so both bins' sums go along together with
 * nothing to shuffle. The bins being one more than a power of two, the last pair's second is all zeros.
 */

/** A path's prepared spectra ([bin][part][re, im], floats) from `from`, into that layout at `to`. */
export function pairUp(from: usize, to: usize, bins: usize, parts: usize): void {
  for (let k: usize = 0; k < bins; k++)
    for (let p: usize = 0; p < parts; p++) {
      const at = from + ((k * parts + p) << 3);
      const o = to + (((k >> 1) * parts + p) << 4) + ((k & 1) << 2);
      store<f32>(o, load<f32>(at));
      store<f32>(o, load<f32>(at, 4), 8);
    }
}

/** The period's spectrum into its slot (Segment.spectrum). */
export function spectrum(half: usize, parts: usize, newest: usize, re: usize, im: usize, xL: usize, xR: usize): void {
  const m = half << 1;
  for (let k: usize = 0; k <= half; k++) {
    const j = ((m - k) & (m - 1)) << 3;
    const i = k << 3;
    const a = load<f64>(re + i);
    const bb = load<f64>(im + i);
    const c = load<f64>(re + j);
    const d = load<f64>(im + j);
    const at = (((k >> 1) * parts + newest) << 5) + ((k & 1) << 3);
    store<f64>(xL + at, (a + c) / 2);
    store<f64>(xL + at, (bb - d) / 2, 16);
    store<f64>(xR + at, (bb + d) / 2);
    store<f64>(xR + at, (c - a) / 2, 16);
  }
}

/** A bin's sums laid into the inverse transform as Z = YL + i·YR, and its mirror above half. */
// @ts-ignore: AssemblyScript's decorator
@inline
function lay(k: usize, half: usize, yl: f64, yli: f64, yr: f64, yri: f64, re: usize, im: usize): void {
  const i = k << 3;
  store<f64>(re + i, yl - yri);
  store<f64>(im + i, yli + yr);
  if (k > 0 && k < half) {
    const j = ((half << 1) - k) << 3;
    store<f64>(re + j, yl + yri);
    store<f64>(im + j, -yli + yr);
  }
}

/** Pairs of bins `from` to `to` of the period's sum (Segment.sum), of a response with cross paths or (`rl` 0) without. */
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
  for (let pair = from; pair < to; pair++) {
    const base = (pair * parts) << 4;
    let lRe = f64x2.splat(0);
    let lIm = f64x2.splat(0);
    let rRe = f64x2.splat(0);
    let rIm = f64x2.splat(0);
    let lcRe = f64x2.splat(0);
    let lcIm = f64x2.splat(0);
    let rcRe = f64x2.splat(0);
    let rcIm = f64x2.splat(0);
    let hi = base;
    let xi = (base + (newest << 4)) << 1;
    let stop = base + ((parts - newest) << 4);
    for (let run = 0; run < 2; run++) {
      for (; hi < stop; hi += 16, xi += 32) {
        const ar = v128.load(xL + xi);
        const ai = v128.load(xL + xi, 16);
        const br = v128.load(xR + xi);
        const bi = v128.load(xR + xi, 16);
        let hr = f64x2.promote_low_f32x4(v128.load64_zero(ll + hi));
        let hm = f64x2.promote_low_f32x4(v128.load64_zero(ll + hi, 8));
        lRe = f64x2.add(lRe, f64x2.sub(f64x2.mul(ar, hr), f64x2.mul(ai, hm)));
        lIm = f64x2.add(lIm, f64x2.add(f64x2.mul(ar, hm), f64x2.mul(ai, hr)));
        hr = f64x2.promote_low_f32x4(v128.load64_zero(rr + hi));
        hm = f64x2.promote_low_f32x4(v128.load64_zero(rr + hi, 8));
        rRe = f64x2.add(rRe, f64x2.sub(f64x2.mul(br, hr), f64x2.mul(bi, hm)));
        rIm = f64x2.add(rIm, f64x2.add(f64x2.mul(br, hm), f64x2.mul(bi, hr)));
        if (crossed) {
          hr = f64x2.promote_low_f32x4(v128.load64_zero(rl + hi));
          hm = f64x2.promote_low_f32x4(v128.load64_zero(rl + hi, 8));
          lcRe = f64x2.add(lcRe, f64x2.sub(f64x2.mul(br, hr), f64x2.mul(bi, hm)));
          lcIm = f64x2.add(lcIm, f64x2.add(f64x2.mul(br, hm), f64x2.mul(bi, hr)));
          hr = f64x2.promote_low_f32x4(v128.load64_zero(lr + hi));
          hm = f64x2.promote_low_f32x4(v128.load64_zero(lr + hi, 8));
          rcRe = f64x2.add(rcRe, f64x2.sub(f64x2.mul(ar, hr), f64x2.mul(ai, hm)));
          rcIm = f64x2.add(rcIm, f64x2.add(f64x2.mul(ar, hm), f64x2.mul(ai, hr)));
        }
      }
      xi = base << 1;
      stop = base + (parts << 4);
    }
    if (mixed) {
      lRe = f64x2.add(lRe, f64x2.mul(bleed, lcRe));
      lIm = f64x2.add(lIm, f64x2.mul(bleed, lcIm));
      rRe = f64x2.add(rRe, f64x2.mul(bleed, rcRe));
      rIm = f64x2.add(rIm, f64x2.mul(bleed, rcIm));
    }
    const k = pair << 1;
    lay(
      k,
      half,
      f64x2.extract_lane(lRe, 0),
      f64x2.extract_lane(lIm, 0),
      f64x2.extract_lane(rRe, 0),
      f64x2.extract_lane(rIm, 0),
      re,
      im,
    );
    if (k < half)
      lay(
        k + 1,
        half,
        f64x2.extract_lane(lRe, 1),
        f64x2.extract_lane(lIm, 1),
        f64x2.extract_lane(rRe, 1),
        f64x2.extract_lane(rIm, 1),
        re,
        im,
      );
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

/**
 * A symmetric filter over a stretch of sound (Shimmer's low pass): for each of `n` frames (a multiple
 * of 8), its middle tap's product, then each pair of taps from the middle out. `w` holds K frames
 * before the first, the frames, and K after; `kernel` the middle tap and the K beside it (all doubles).
 */
export function centered(w: usize, kernel: usize, K: usize, n: usize, out: usize): void {
  for (let i: usize = 0; i < n; i += 8) {
    const mid = w + ((K + i) << 3);
    const k0 = v128.load64_splat(kernel);
    let a = f64x2.mul(k0, v128.load(mid));
    let b = f64x2.mul(k0, v128.load(mid, 16));
    let c = f64x2.mul(k0, v128.load(mid, 32));
    let d = f64x2.mul(k0, v128.load(mid, 48));
    for (let k: usize = 8, end = K << 3; k <= end; k += 8) {
      const t = v128.load64_splat(kernel + k);
      const lo = mid - k;
      const hi = mid + k;
      a = f64x2.add(a, f64x2.mul(t, f64x2.add(v128.load(lo), v128.load(hi))));
      b = f64x2.add(b, f64x2.mul(t, f64x2.add(v128.load(lo, 16), v128.load(hi, 16))));
      c = f64x2.add(c, f64x2.mul(t, f64x2.add(v128.load(lo, 32), v128.load(hi, 32))));
      d = f64x2.add(d, f64x2.mul(t, f64x2.add(v128.load(lo, 48), v128.load(hi, 48))));
    }
    const o = out + (i << 3);
    v128.store(o, a);
    v128.store(o, b, 16);
    v128.store(o, c, 32);
    v128.store(o, d, 48);
  }
}

/** One tap more of an output's two channels (floats side by side), by the filter's. */
// @ts-ignore: AssemblyScript's decorator
@inline
function tap(acc: v128, x: usize, k: usize): v128 {
  return f64x2.add(acc, f64x2.mul(f64x2.promote_low_f32x4(v128.load64_zero(x)), v128.load64_splat(k)));
}

/**
 * `count` frames of a source read between its samples (performance.ts, PlanVoice.read): `x` holds its
 * two channels side by side (floats) from source frame `from`; `at` each output's place in the source
 * (doubles); `kernel` the filters, `taps` to each of `phases` + 1 places between two samples. The
 * outputs go to `out` as floats, side by side.
 */
export function between(
  x: usize,
  from: f64,
  at: usize,
  count: usize,
  kernel: usize,
  taps: usize,
  phases: f64,
  out: usize,
): void {
  const row = taps << 3;
  const before = <f64>(taps >> 1) - 1;
  // (four outputs side by side: each tap's sum is ready by its next)
  let i: usize = 0;
  for (; i + 4 <= count; i += 4) {
    const p = at + (i << 3);
    const p0 = load<f64>(p);
    const p1 = load<f64>(p, 8);
    const p2 = load<f64>(p, 16);
    const p3 = load<f64>(p, 24);
    const f0 = Math.floor(p0);
    const f1 = Math.floor(p1);
    const f2 = Math.floor(p2);
    const f3 = Math.floor(p3);
    const k0 = kernel + <usize>(<i32>Math.floor((p0 - f0) * phases + 0.5)) * row;
    const k1 = kernel + <usize>(<i32>Math.floor((p1 - f1) * phases + 0.5)) * row;
    const k2 = kernel + <usize>(<i32>Math.floor((p2 - f2) * phases + 0.5)) * row;
    const k3 = kernel + <usize>(<i32>Math.floor((p3 - f3) * phases + 0.5)) * row;
    const x0 = x + (<usize>(<i32>(f0 - before - from)) << 3);
    const x1 = x + (<usize>(<i32>(f1 - before - from)) << 3);
    const x2 = x + (<usize>(<i32>(f2 - before - from)) << 3);
    const x3 = x + (<usize>(<i32>(f3 - before - from)) << 3);
    let a = f64x2.splat(0);
    let b = f64x2.splat(0);
    let c = f64x2.splat(0);
    let d = f64x2.splat(0);
    for (let j: usize = 0; j < row; j += 8) {
      a = tap(a, x0 + j, k0 + j);
      b = tap(b, x1 + j, k1 + j);
      c = tap(c, x2 + j, k2 + j);
      d = tap(d, x3 + j, k3 + j);
    }
    const o = out + (i << 3);
    v128.store64_lane(o, f32x4.demote_f64x2_zero(a), 0);
    v128.store64_lane(o, f32x4.demote_f64x2_zero(b), 0, 8);
    v128.store64_lane(o, f32x4.demote_f64x2_zero(c), 0, 16);
    v128.store64_lane(o, f32x4.demote_f64x2_zero(d), 0, 24);
  }
  for (; i < count; i++) {
    const p = load<f64>(at + (i << 3));
    const f = Math.floor(p);
    const k = kernel + <usize>(<i32>Math.floor((p - f) * phases + 0.5)) * row;
    const s = x + (<usize>(<i32>(f - before - from)) << 3);
    let a = f64x2.splat(0);
    for (let j: usize = 0; j < row; j += 8) a = tap(a, s + j, k + j);
    v128.store64_lane(out + (i << 3), f32x4.demote_f64x2_zero(a), 0);
  }
}

/** (JavaScript's own, so their last bits are the plain code's.) */
@external("math", "exp") declare function exp(x: f64): f64;
@external("math", "log1p") declare function log1p(x: f64): f64;

/** PCG64's multiplier (numpy's), high and low. */
const MULT_HI: u64 = 0x2360ed051fc65da4;
const MULT_LO: u64 = 0x4385df649fccf645;

/** The generator's state and increment while `normals` draws. */
let stateLo: u64 = 0;
let stateHi: u64 = 0;
let incLo: u64 = 0;
let incHi: u64 = 0;

/** Pcg64.next64: the state on by one (mod 2^128), and its 64 bits. */
@inline function next64(): u64 {
  const a = stateLo;
  const a0 = a & 0xffffffff;
  const a1 = a >> 32;
  const b0: u64 = MULT_LO & 0xffffffff;
  const b1: u64 = MULT_LO >> 32;
  const low = a0 * b0;
  const mid = a1 * b0 + (low >> 32);
  const over = a0 * b1 + (mid & 0xffffffff);
  const high = a1 * b1 + (mid >> 32) + (over >> 32) + a * MULT_HI + stateHi * MULT_LO;
  const lo = a * MULT_LO + incLo;
  const hi = high + incHi + <u64>(lo < incLo);
  stateLo = lo;
  stateHi = hi;
  return rotr<u64>(hi ^ lo, hi >> 58);
}

@inline function nextDouble(): f64 {
  return <f64>(next64() >> 11) * 1.1102230246251565e-16;
}

/**
 * `count` standard normals into `out` (NumpyRandom.drawNormal, over and over): `state` the generator's,
 * low word first, moved on past them; `tables` the ziggurat's KI, WI and FI, 256 doubles each.
 */
export function normals(state: usize, tables: usize, out: usize, count: usize): void {
  stateLo = load<u64>(state);
  stateHi = load<u64>(state, 8);
  incLo = load<u64>(state, 16);
  incHi = load<u64>(state, 24);
  for (let o = out, end = out + (count << 3); o < end; o += 8) {
    for (;;) {
      const draw = next64();
      const idx = tables + (<usize>(draw & 0xff) << 3);
      // bits 9 to 60 of the draw
      const rabs = <f64>((draw >> 9) & 0xfffffffffffff);
      let x = rabs * load<f64>(idx, 2048);
      if ((draw >> 8) & 1) x = -x;
      if (rabs < load<f64>(idx)) {
        store<f64>(o, x);
        break;
      }
      if (idx == tables) {
        for (;;) {
          const xx = -0.2736612373297583 * log1p(-nextDouble());
          const yy = -log1p(-nextDouble());
          if (yy + yy > xx * xx) {
            x = 3.654152885361009 + xx;
            break;
          }
        }
        store<f64>(o, (draw >> 17) & 1 ? -x : x);
        break;
      }
      const f = load<f64>(idx, 4096);
      if ((load<f64>(idx, 4088) - f) * nextDouble() + f < exp(-0.5 * x * x)) {
        store<f64>(o, x);
        break;
      }
    }
  }
  store<u64>(state, stateLo);
  store<u64>(state, stateHi, 8);
}
