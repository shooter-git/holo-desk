/**
 * Digital sections that sound like Precision EQ's analog ones, all the way to the top of the band
 * (no bunching up of a high band's shape toward half the rate). Each analog section's poles are
 * carried over exactly (z = e^{pT}); its zeros are then chosen so the digital section's gain equals
 * the analog one's at the bottom of the band, at the top (half the rate), and at the section's own
 * frequency. A notch keeps its zeros on its frequency exactly.
 *
 * Why it works: a real second-order polynomial's squared gain around the unit circle is
 * (1 − φ)·P₀ + φ·P₁ + 4φ(1 − φ)·P₂ with φ = sin²(ω/2), P₀ = (c₀ + c₁ + c₂)², P₁ = (c₀ − c₁ + c₂)²
 * and P₂ = −4c₀c₂: three numbers, so three gains fix it, and c₀, c₁, c₂ come back from them.
 */
import type { Section } from './precision-shapes.ts';

/** A digital section: y = (b0 + b1 z⁻¹ + b2 z⁻²) / (1 + a1 z⁻¹ + a2 z⁻²) x. */
export interface Biquad5 {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The analog section's squared gain at ω (radians a second, the band's frequency `w0` in them). */
function analogPower(s: Section, w: number, w0: number): number {
  const x = w / (w0 * s.at);
  const nr = s.b0 - s.b2 * x * x;
  const ni = s.b1 * x;
  const dr = s.a0 - s.a2 * x * x;
  const di = s.a1 * x;
  return (nr * nr + ni * ni) / (dr * dr + di * di + 1e-300);
}

/** The squared gain of 1 + a1 z⁻¹ + a2 z⁻² (or c0 + c1 z⁻¹ + c2 z⁻²) at φ = sin²(ω/2). */
function polyPower(c0: number, c1: number, c2: number, phi: number): number {
  const p0 = (c0 + c1 + c2) ** 2;
  const p1 = (c0 - c1 + c2) ** 2;
  const p2 = -4 * c0 * c2;
  return (1 - phi) * p0 + phi * p1 + 4 * phi * (1 - phi) * p2;
}

/** The highest a section's own frequency is matched at (radians a sample): just under the top. */
const MATCH_TOP = 0.85 * Math.PI;
/** A pole's frequency is kept under the top (one above it would fold back down). */
const POLE_TOP = 0.97 * Math.PI;

/**
 * One analog section (normalized to `freq`) as a digital one at `sr`, its gain matched at the
 * bottom, the top and its own frequency.
 */
export function matchSection(s: Section, freq: number, sr: number): Biquad5 {
  const T = 1 / sr;
  const w0 = 2 * Math.PI * freq;
  const at = s.at * w0;
  // the poles, carried over: roots of a2 s² + a1 s + a0 with s in units of the section's frequency
  let a1 = 0;
  let a2 = 0;
  if (s.a2 !== 0) {
    const disc = s.a1 * s.a1 - 4 * s.a2 * s.a0;
    if (disc < 0) {
      const sigma = (-s.a1 / (2 * s.a2)) * at;
      const wd = Math.min((Math.sqrt(-disc) / (2 * s.a2)) * at, POLE_TOP / T);
      const r = Math.exp(sigma * T);
      a1 = -2 * r * Math.cos(wd * T);
      a2 = r * r;
    } else {
      const root = Math.sqrt(disc);
      const p1 = ((-s.a1 + root) / (2 * s.a2)) * at;
      const p2 = ((-s.a1 - root) / (2 * s.a2)) * at;
      const z1 = Math.exp(p1 * T);
      const z2 = Math.exp(p2 * T);
      a1 = -(z1 + z2);
      a2 = z1 * z2;
    }
  } else {
    // first order: a1 s + a0
    const p = (-s.a0 / s.a1) * at;
    a1 = -Math.exp(p * T);
    a2 = 0;
  }
  // a notch: zeros on its frequency, the gain at the bottom matched
  if (s.b1 === 0 && s.b0 !== 0 && s.b2 !== 0 && s.a2 !== 0) {
    const wz = Math.min(Math.sqrt(s.b0 / s.b2) * at * T, Math.PI);
    const c1 = -2 * Math.cos(wz);
    const want = Math.sqrt(analogPower(s, 0, w0) * polyPower(1, a1, a2, 0));
    const has = Math.abs(2 + c1);
    const k = has > 1e-12 ? want / has : 1;
    return { b0: k, b1: k * c1, b2: k, a1, a2 };
  }
  // the gains to meet: at the bottom, the top, and the section's own frequency
  const wTop = Math.PI * sr;
  const P0 = analogPower(s, 0, w0) * polyPower(1, a1, a2, 0);
  const P1 = analogPower(s, wTop, w0) * polyPower(1, a1, a2, 1);
  if (s.a2 === 0 && s.b2 === 0) {
    const r0 = Math.sqrt(Math.max(0, P0));
    const r1 = Math.sqrt(Math.max(0, P1));
    return { b0: (r0 + r1) / 2, b1: (r0 - r1) / 2, b2: 0, a1, a2: 0 };
  }
  const own = Math.min(at * T, MATCH_TOP);
  const at3 = (wm: number): Biquad5 => {
    const phi = Math.sin(wm / 2) ** 2;
    const Pm = analogPower(s, wm * sr, w0) * polyPower(1, a1, a2, phi);
    let P2 = (Pm - (1 - phi) * P0 - phi * P1) / (4 * phi * (1 - phi));
    const r0 = Math.sqrt(Math.max(0, P0));
    const r1 = Math.sqrt(Math.max(0, P1));
    const W = (r0 + r1) / 2;
    const b1 = (r0 - r1) / 2;
    // c0 + c2 = W and c0·c2 = −P2/4: real only if W² + P2 ≥ 0 (else the nearest real pair)
    if (W * W + P2 < 0) P2 = -W * W;
    const root = Math.sqrt(W * W + P2);
    const b0 = (W + root) / 2;
    return { b0, b1, b2: W - b0, a1, a2 };
  };
  // low in the band, its own frequency is the right one to meet; high up, the section's shape is
  // squeezed between it and the top, so a few frequencies are tried and the closest kept
  if (own < Math.PI / 4) return at3(own);
  let best = at3(own);
  let bestErr = sectionError(best, s, w0, sr);
  for (const k of [0.35, 0.5, 0.65, 0.8, 1.15]) {
    const wm = Math.min(own * k, MATCH_TOP);
    const c = at3(wm);
    const e = sectionError(c, s, w0, sr);
    if (e < bestErr) {
      best = c;
      bestErr = e;
    }
  }
  return best;
}

/** The furthest a digital section strays from its analog one (dB), over the band up to 19/20 of the top. */
function sectionError(c: Biquad5, s: Section, w0: number, sr: number): number {
  let worst = 0;
  for (let i = 0; i < 24; i++) {
    const f = 20 * ((0.475 * sr) / 20) ** (i / 23);
    const a = 10 * Math.log10(analogPower(s, 2 * Math.PI * f, w0) + 1e-300);
    // (where both are far down, how far doesn't matter)
    if (a < -40) continue;
    worst = Math.max(worst, Math.abs(biquadDb(c, f, sr) - a));
  }
  return worst;
}

/** A digital section's gain (dB) at `f` Hz. */
export function biquadDb(c: Biquad5, f: number, sr: number): number {
  const w = (2 * Math.PI * f) / sr;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2;
  const ni = -(c.b1 * s1 + c.b2 * s2);
  const dr = 1 + c.a1 * c1 + c.a2 * c2;
  const di = -(c.a1 * s1 + c.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-300);
}
