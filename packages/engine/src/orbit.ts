/**
 * Orbit Filter: a rhythmic analog filter. One filter, or two in series or side by side, each built as
 * one of three classic circuits from the virtual-analog literature, all zero-delay-feedback (the
 * trapezoidal integrators of the "topology-preserving transform"):
 *
 * - a transistor ladder: four one-pole stages in a row with the fourth fed back, negatively, to the
 *   input through a soft saturator. The feedback thins the bass as it rises and, near the top, the
 *   loop sings a sine of its own whose level the saturator holds. Its other responses are mixes of
 *   the stages' outputs (high pass, band pass, band reject), as a multimode ladder takes them.
 * - a state-variable filter: two integrators in a loop, clean and exact; its band integrator's state
 *   saturates softly, so at the top it oscillates without running away.
 * - a Sallen-Key: two poles with positive feedback taken from between them (a band-pass tap), as the
 *   single-op-amp circuit has it, through a diode-like clip: brighter, more aggressive at resonance.
 *
 * A drive stage (an asymmetric soft saturator, so it adds even harmonics too) comes before the
 * filters, and the drive and filters run at twice the rate, so what they add above hearing is taken
 * off before it can fold back. The cutoff is moved, in octaves, by an LFO (free or in time with the
 * song), by a rhythm of up to sixteen steps (each at its own level, swung by Groove), and by the
 * sound's own envelope. Every move glides: the cutoff's coefficient is ramped sample by sample, and
 * resonance and the modulation are smoothed, so nothing clicks.
 *
 * Its window's readings (scope): [0] filter 1's cutoff on the left, [1] filter 2's (Hz), [2] the
 * envelope (0–1), [3] the rhythm's step and how far through it (−1 when it isn't playing steps),
 * [4] the motion now (−1–1), [5] filter 1's cutoff on the right, [6] filter 2's.
 */
import { ORBIT_DIVISION_BEATS, ORBIT_OCTAVES, ORBIT_STEP_BEATS, ORBIT_STEPS, paramValue } from '@holo/session';
import { dbToGain, Noise } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { Twice } from './oversample.ts';

const TAU = Math.PI * 2;
const DB = 20 / Math.LN10;
/** Frames between two settings of the filters (each coefficient glides, sample by sample, in between). */
const CTRL = 16;

/** A soft saturator, tanh's shape: odd, smooth, ±1 at most. */
export function soft(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** How hard each circuit feeds itself back at a resonance (0–1): the ladder's k (sings past 4), the Sallen-Key's (past 2), the state-variable's damping (sings below 0). */
export function orbitFeedback(circuit: number, r: number): number {
  if (circuit === 0) return 4.35 * r;
  if (circuit === 2) return 2.12 * r ** 0.9;
  // (a Q from 0.5 to 40, even in its logarithm; the last few percent take the damping just past zero)
  const k = 1 / (0.5 * 80 ** r);
  return r > 0.92 ? k - (0.06 * (r - 0.92)) / 0.08 : k;
}

/** The drive stage's bias, and what the saturator makes of it alone (taken back off). */
const BIAS = 0.12;
const BIASED = soft(BIAS);

/** A band-pass's level at its peak brought partly back toward unity as its resonance narrows it. */
const bandTrim = (damping: number): number => Math.max(0.025, damping) ** 0.6;

/** One filter on one side: the states of every circuit it may be built as. */
class Core {
  // the chain of one-poles (ladder: four; Sallen-Key: two sections of two) and the lone one-pole
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private s4 = 0;
  private s5 = 0;
  // the state-variable's two sections
  private a1 = 0;
  private a2 = 0;
  private b1 = 0;
  private b2 = 0;

  run(x: number, g: number, k: number, circuit: number, type: number, slope: number): number {
    if (circuit === 0) return this.ladder(x, g, k, type, slope);
    if (circuit === 2) return this.sallenKey(x, g, k, type, slope);
    return this.svf(x, g, k, type, slope);
  }

  private onePole(x: number, G: number, high: boolean): number {
    const v = (x - this.s5) * G;
    const y = v + this.s5;
    this.s5 = y + v;
    return high ? x - y : y;
  }

  private ladder(x: number, g: number, k: number, type: number, slope: number): number {
    const G = g / (1 + g);
    const H = 1 - G;
    // what the stages' states give the fourth's output now, before this sample's input
    const S = G * G * G * H * this.s1 + G * G * H * this.s2 + G * H * this.s3 + H * this.s4;
    // the loop solved at once (zero delay), then saturated where the transistors would: the input pair
    let u = (x * (1 + 0.5 * k) - k * S) / (1 + k * G * G * G * G);
    u = soft(u);
    let v = (u - this.s1) * G;
    const y1 = v + this.s1;
    this.s1 = y1 + v;
    v = (y1 - this.s2) * G;
    const y2 = v + this.s2;
    this.s2 = y2 + v;
    v = (y2 - this.s3) * G;
    const y3 = v + this.s3;
    this.s3 = y3 + v;
    v = (y3 - this.s4) * G;
    const y4 = v + this.s4;
    this.s4 = y4 + v;
    // the multimode mixes: binomial weights of the stages for a high pass, their differences for a band
    switch (type) {
      case 0:
        return slope === 0 ? y1 : slope === 1 ? y2 : slope === 2 ? y3 : y4;
      case 1:
        if (slope === 0) return u - y1;
        if (slope === 1) return u - 2 * y1 + y2;
        if (slope === 2) return u - 3 * y1 + 3 * y2 - y3;
        return u - 4 * y1 + 6 * y2 - 4 * y3 + y4;
      case 2:
        return slope < 2 ? 2 * (y1 - y2) : 4 * (y2 - 2 * y3 + y4);
      default:
        return slope < 2 ? u - 2 * (y1 - y2) : u - 4 * (y2 - 2 * y3 + y4);
    }
  }

  /** One Sallen-Key section (two poles, the band between them fed back through a clip): its low, high, band or notch. */
  private skSection(x: number, G: number, k: number, type: number, second: boolean): number {
    const H = 1 - G;
    const sa = second ? this.s3 : this.s1;
    const sb = second ? this.s4 : this.s2;
    // band = G·H·u + bs: solved for u at once, then the feedback clipped as the circuit's diodes would
    const bs = H * H * sa - H * sb;
    const lin = (x + k * bs) / (1 - k * G * H);
    const band = G * H * lin + bs;
    const u = x + k * 0.9 * soft(band / 0.9);
    let v = (u - sa) * G;
    const y1 = v + sa;
    const na = y1 + v;
    v = (y1 - sb) * G;
    const y2 = v + sb;
    const nb = y2 + v;
    if (second) {
      this.s3 = na;
      this.s4 = nb;
    } else {
      this.s1 = na;
      this.s2 = nb;
    }
    if (type === 0) return y2;
    if (type === 1) return u - 2 * y1 + y2;
    if (type === 2) return 2 * (y1 - y2) * bandTrim((2 - k) / 2);
    return u - 2 * (y1 - y2);
  }

  private sallenKey(x: number, g: number, k: number, type: number, slope: number): number {
    const G = g / (1 + g);
    const pass = type < 2;
    if (slope === 0 && pass) return this.onePole(x, G, type === 1);
    const y = this.skSection(x, G, k, type, false);
    if (slope === 1 || (slope === 0 && !pass)) return y;
    if (slope === 2 && pass) return this.onePole(y, G, type === 1);
    // (the second section of four poles stays nearly flat at its corner, as a Butterworth's does)
    return this.skSection(y, G, pass ? 0.15 : 1, type, true);
  }

  /** One state-variable section: its low, high, band or notch. */
  private svSection(x: number, g: number, k: number, type: number, second: boolean): number {
    const ic1 = second ? this.b1 : this.a1;
    const ic2 = second ? this.b2 : this.a2;
    const c1 = 1 / (1 + g * (g + k));
    const c2 = g * c1;
    const c3 = g * c2;
    const v3 = x - ic2;
    const v1 = c1 * ic1 + c2 * v3;
    const v2 = ic2 + c2 * ic1 + c3 * v3;
    // (the band integrator saturates softly: at the top it sings at a level of its own)
    const n1 = 3 * soft((2 * v1 - ic1) / 3);
    const n2 = 2 * v2 - ic2;
    if (second) {
      this.b1 = n1;
      this.b2 = n2;
    } else {
      this.a1 = n1;
      this.a2 = n2;
    }
    if (type === 0) return v2;
    if (type === 1) return x - k * v1 - v2;
    if (type === 2) return v1 * bandTrim(k);
    return x - k * v1;
  }

  private svf(x: number, g: number, k: number, type: number, slope: number): number {
    const pass = type < 2;
    if (slope === 0 && pass) return this.onePole(x, g / (1 + g), type === 1);
    const y = this.svSection(x, g, k, type, false);
    if (slope === 1 || (slope === 0 && !pass)) return y;
    if (slope === 2 && pass) return this.onePole(y, g / (1 + g), type === 1);
    return this.svSection(y, g, pass ? 1.848 : 1, type, true);
  }

  flush(): void {
    const tiny = (v: number) => (v > -1e-18 && v < 1e-18 ? 0 : v);
    this.s1 = tiny(this.s1);
    this.s2 = tiny(this.s2);
    this.s3 = tiny(this.s3);
    this.s4 = tiny(this.s4);
    this.s5 = tiny(this.s5);
    this.a1 = tiny(this.a1);
    this.a2 = tiny(this.a2);
    this.b1 = tiny(this.b1);
    this.b2 = tiny(this.b2);
  }

  reset(): void {
    this.s1 = this.s2 = this.s3 = this.s4 = this.s5 = 0;
    this.a1 = this.a2 = this.b1 = this.b2 = 0;
  }
}

/** One side: its drive's DC blocker, its two filters, and the trip to twice the rate and back. */
class Side {
  readonly f1 = new Core();
  readonly f2 = new Core();
  readonly os = new Twice();
  dcIn = 0;
  dcOut = 0;
  reset(): void {
    this.f1.reset();
    this.f2.reset();
    this.os.reset();
    this.dcIn = this.dcOut = 0;
  }
}

/** Where a beat falls with a swing: the second half of each pair of `x`'s turns starts late (Groove 100%: at three quarters). */
export function swing(x: number, groove: number): number {
  const s = 0.5 + groove * 0.25;
  return x < s ? (0.5 * x) / s : 0.5 + (0.5 * (x - s)) / (1 - s);
}

export class OrbitFilter implements Effect {
  gr = 0;
  readonly scope = new Float32Array(7);
  private mode = 0;
  private circuit = 0;
  private type = 0;
  private slope = 3;
  private type2 = 2;
  private slope2 = 1;
  private cutoff = 700;
  private cutoff2 = 1800;
  private res = 0.5;
  private res2 = 0.5;
  private drive = 1;
  private driveOut = 1;
  private driven = false;
  private mod2 = 1;
  private motion = 1;
  private amount = 0.4;
  private shape = 0;
  private sync = true;
  private division = 4;
  private rate = 0.5;
  private stereo = 0;
  private steps = 16;
  private stepBeats = 0.25;
  private readonly levels = new Float64Array(ORBIT_STEPS);
  private smooth = 0.2;
  private groove = 0;
  private envAmount = 0;
  private sens = 1;
  private att = 0;
  private rel = 0;
  private out = 1;
  private mix = 1;

  // what moves
  private beat = 0;
  private lastHostBeat = Number.NaN;
  private freePhase = 0;
  private cycle = Number.NaN;
  private held = 0;
  private heldWas = 0;
  private env = 0;
  private modL = 0;
  private modR = 0;
  /** The cutoffs as they glide (as pitches: octaves over 1 Hz), resonance as it glides, and each filter's coefficient on each side. */
  private base1 = Number.NaN;
  private base2 = Number.NaN;
  private r1 = Number.NaN;
  private r2 = Number.NaN;
  private g1l = Number.NaN;
  private g1r = 0;
  private g2l = 0;
  private g2r = 0;
  private readonly noise = new Noise(90127);
  private readonly left = new Side();
  private readonly right = new Side();
  private readonly host: Host;

  constructor(host: Host) {
    this.host = host;
  }

  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('orbit', p, id);
    const sr = this.host.sr;
    this.mode = Math.round(v('mode'));
    this.circuit = Math.round(v('circuit'));
    this.type = Math.round(v('type'));
    this.slope = Math.round(v('slope'));
    this.type2 = Math.round(v('type2'));
    this.slope2 = Math.round(v('slope2'));
    this.cutoff = v('cutoff');
    this.res = v('resonance') / 100;
    const link = v('link') >= 0.5;
    this.cutoff2 = link ? this.cutoff * 2 ** (v('offset') / 12) : v('cutoff2');
    this.res2 = link ? this.res : v('resonance2') / 100;
    const drive = dbToGain(v('drive'));
    this.drive = drive;
    this.driven = v('drive') > 0.05;
    // (what the drive adds is mostly taken back, so turning it up colors more than it louds)
    this.driveOut = 1 / drive ** 0.8;
    this.mod2 = v('mod2') / 100;
    this.motion = Math.round(v('motion'));
    this.amount = v('amount') / 100;
    this.shape = Math.round(v('shape'));
    this.sync = v('sync') >= 0.5;
    this.division = ORBIT_DIVISION_BEATS[Math.round(v('division'))] ?? 4;
    this.rate = v('rate');
    this.stereo = v('stereo') / 360;
    this.steps = Math.round(v('steps'));
    this.stepBeats = ORBIT_STEP_BEATS[Math.round(v('stepRate'))] ?? 0.25;
    for (let i = 0; i < ORBIT_STEPS; i++) this.levels[i] = v(`s${i + 1}`) / 100;
    this.smooth = v('smooth') / 100;
    this.groove = v('groove') / 100;
    this.envAmount = v('envAmount') / 100;
    this.sens = dbToGain(v('sensitivity'));
    this.att = 1 - Math.exp(-1 / Math.max(1, (v('attack') / 1000) * sr));
    this.rel = 1 - Math.exp(-1 / Math.max(1, (v('release') / 1000) * sr));
    this.out = dbToGain(v('output'));
    this.mix = v('mix') / 100;
  }

  /** The LFO at a place in its turn (`x`, 0–1): −1 to 1. */
  private wave(x: number): number {
    switch (this.shape) {
      case 0:
        return Math.sin(TAU * x);
      case 1:
        return x < 0.25 ? 4 * x : x < 0.75 ? 2 - 4 * x : 4 * x - 4;
      case 2:
        return 2 * x - 1;
      case 3:
        return 1 - 2 * x;
      case 4:
        return x < 0.5 ? 1 : -1;
      case 5:
        return this.held;
      default:
        return this.heldWas + (this.held - this.heldWas) * (0.5 - 0.5 * Math.cos(Math.PI * x));
    }
  }

  /** Where the LFO is in its turns now (free, or by the song's beat), swung by Groove. */
  private lfoAt(turns: number): number {
    const x = turns - Math.floor(turns);
    return this.groove > 0 ? swing(x, this.groove) : x;
  }

  process(l: Float32Array, r: Float32Array, n: number): void {
    const sr = this.host.sr;
    const os = sr * 2;
    const { mode, circuit, type, slope, type2, slope2, drive, driveOut, driven, out, mix } = this;
    const dual = mode > 0;
    const beatSeconds = Math.max(1e-3, this.host.beatSeconds());
    // (the song's beat, where it moves; where it doesn't, stopped, the filter keeps time by itself)
    const hostBeat = this.host.beatAt?.();
    if (hostBeat !== undefined && hostBeat !== this.lastHostBeat) this.beat = hostBeat;
    this.lastHostBeat = hostBeat ?? Number.NaN;
    const lowest = Math.log2(16);
    const highest = Math.log2(Math.min(20000, sr * 0.45));
    const target1 = Math.log2(Math.max(16, this.cutoff));
    const target2 = Math.log2(Math.max(16, this.cutoff2));
    if (Number.isNaN(this.base1)) {
      this.base1 = target1;
      this.base2 = target2;
      this.r1 = this.res;
      this.r2 = this.res2;
    }
    const L = this.left;
    const R = this.right;
    let step = -1;
    for (let from = 0; from < n; from += CTRL) {
      const to = Math.min(n, from + CTRL);
      const len = to - from;
      // the envelope over this stretch: the louder side's level, −48 dB to full scale as 0 to 1
      let env = this.env;
      const { sens, att, rel } = this;
      for (let i = from; i < to; i++) {
        const a = Math.abs(l[i] as number);
        const b = Math.abs(r[i] as number);
        const peak = (a > b ? a : b) * sens;
        let x = peak > 0.004 ? 1 + (DB * Math.log(peak)) / 48 : 0;
        if (x > 1) x = 1;
        env += (x - env) * (x > env ? att : rel);
      }
      this.env = env;
      // where the motion is
      this.beat += len / sr / beatSeconds;
      let ml = 0;
      let mr = 0;
      if (this.motion === 1) {
        if (!this.sync) this.freePhase += (len * this.rate) / sr;
        const turns = this.sync ? this.beat / this.division : this.freePhase;
        const c = Math.floor(turns);
        if (c !== this.cycle) {
          this.cycle = c;
          this.heldWas = this.held;
          this.held = this.noise.next();
        }
        ml = this.wave(this.lfoAt(turns));
        mr = this.stereo ? this.wave(this.lfoAt(turns + this.stereo)) : ml;
        // (an LFO swings half the range either way)
        ml *= 0.5;
        mr *= 0.5;
      } else if (this.motion === 2) {
        const pairs = this.beat / this.stepBeats / 2;
        const pair = Math.floor(pairs);
        const w = 2 * (this.groove > 0 ? swing(pairs - pair, this.groove) : pairs - pair);
        const half = w < 1 ? 0 : 1;
        const at = ((((pair * 2 + half) % this.steps) + this.steps) % this.steps) | 0;
        step = at + (w - half);
        ml = mr = this.levels[at] as number;
      }
      // the motion smoothed (a step, a square's edge, a random's jump: never a click)
      const tau = 0.0007 + this.smooth * this.smooth * 0.15;
      const cs = 1 - Math.exp(-len / (tau * sr));
      this.modL += (ml - this.modL) * cs;
      this.modR += (mr - this.modR) * cs;
      // the knobs glide too (about 15 ms), resonance a little slower
      const cb = 1 - Math.exp(-len / (0.015 * sr));
      this.base1 += (target1 - this.base1) * cb;
      this.base2 += (target2 - this.base2) * cb;
      const cr = 1 - Math.exp(-len / (0.02 * sr));
      this.r1 += (this.res - this.r1) * cr;
      this.r2 += (this.res2 - this.r2) * cr;
      const span = ORBIT_OCTAVES * this.amount;
      const envOct = ORBIT_OCTAVES * this.envAmount * env;
      const oL = span * this.modL + envOct;
      const oR = span * this.modR + envOct;
      const clampP = (p: number) => (p < lowest ? lowest : p > highest ? highest : p);
      const f1l = 2 ** clampP(this.base1 + oL);
      const f1r = 2 ** clampP(this.base1 + oR);
      const f2l = 2 ** clampP(this.base2 + oL * this.mod2);
      const f2r = 2 ** clampP(this.base2 + oR * this.mod2);
      const t1l = Math.tan((Math.PI * f1l) / os);
      const t1r = Math.tan((Math.PI * f1r) / os);
      const t2l = Math.tan((Math.PI * f2l) / os);
      const t2r = Math.tan((Math.PI * f2r) / os);
      if (Number.isNaN(this.g1l)) {
        this.g1l = t1l;
        this.g1r = t1r;
        this.g2l = t2l;
        this.g2r = t2r;
      }
      const k1 = orbitFeedback(circuit, this.r1);
      const k2 = orbitFeedback(circuit, this.r2);
      let g1l = this.g1l;
      let g1r = this.g1r;
      let g2l = this.g2l;
      let g2r = this.g2r;
      const d1l = (t1l - g1l) / len;
      const d1r = (t1r - g1r) / len;
      const d2l = (t2l - g2l) / len;
      const d2r = (t2r - g2r) / len;
      for (let i = from; i < to; i++) {
        g1l += d1l;
        g1r += d1r;
        g2l += d2l;
        g2r += d2r;
        const a = l[i] as number;
        const b = r[i] as number;
        l[i] = this.side(
          L,
          a,
          g1l,
          g2l,
          k1,
          k2,
          mode,
          dual,
          circuit,
          type,
          slope,
          type2,
          slope2,
          drive,
          driveOut,
          driven,
          out,
          mix,
        );
        r[i] = this.side(
          R,
          b,
          g1r,
          g2r,
          k1,
          k2,
          mode,
          dual,
          circuit,
          type,
          slope,
          type2,
          slope2,
          drive,
          driveOut,
          driven,
          out,
          mix,
        );
      }
      this.g1l = g1l;
      this.g1r = g1r;
      this.g2l = g2l;
      this.g2r = g2r;
      this.scope[0] = f1l;
      this.scope[1] = dual ? f2l : 0;
      this.scope[5] = f1r;
      this.scope[6] = dual ? f2r : 0;
    }
    L.f1.flush();
    L.f2.flush();
    R.f1.flush();
    R.f2.flush();
    if (this.env < 1e-9) this.env = 0;
    if (Math.abs(this.modL) < 1e-12) this.modL = 0;
    if (Math.abs(this.modR) < 1e-12) this.modR = 0;
    if (this.freePhase > 1e6) this.freePhase -= Math.floor(this.freePhase);
    this.scope[2] = this.env;
    this.scope[3] = step;
    this.scope[4] = this.motion === 2 ? this.modL : this.modL * 2;
  }

  /** One sample of one side: up to twice the rate, driven, filtered, and back down, then its level and blend. */
  private side(
    s: Side,
    x: number,
    g1: number,
    g2: number,
    k1: number,
    k2: number,
    mode: number,
    dual: boolean,
    circuit: number,
    type: number,
    slope: number,
    type2: number,
    slope2: number,
    drive: number,
    driveOut: number,
    driven: boolean,
    out: number,
    mix: number,
  ): number {
    s.os.up(x);
    let ya = s.os.a;
    let yb = s.os.b;
    if (driven) {
      // (a little bias first, so the curve isn't quite even: a second harmonic with the third)
      ya = (soft(ya * drive + BIAS) - BIASED) * driveOut;
      yb = (soft(yb * drive + BIAS) - BIASED) * driveOut;
    }
    let wa: number;
    let wb: number;
    if (!dual) {
      wa = s.f1.run(ya, g1, k1, circuit, type, slope);
      wb = s.f1.run(yb, g1, k1, circuit, type, slope);
    } else if (mode === 1) {
      wa = s.f2.run(s.f1.run(ya, g1, k1, circuit, type, slope), g2, k2, circuit, type2, slope2);
      wb = s.f2.run(s.f1.run(yb, g1, k1, circuit, type, slope), g2, k2, circuit, type2, slope2);
    } else {
      wa = (s.f1.run(ya, g1, k1, circuit, type, slope) + s.f2.run(ya, g2, k2, circuit, type2, slope2)) * Math.SQRT1_2;
      wb = (s.f1.run(yb, g1, k1, circuit, type, slope) + s.f2.run(yb, g2, k2, circuit, type2, slope2)) * Math.SQRT1_2;
    }
    let w = s.os.down(wa, wb);
    // the drive's DC taken off (about 7 Hz)
    const dc = w - s.dcIn + 0.999 * s.dcOut;
    s.dcIn = w;
    s.dcOut = dc > -1e-18 && dc < 1e-18 ? 0 : dc;
    w = dc;
    // a resonance singing on its own is held under one and a half times full scale, gently
    const m = w < 0 ? -w : w;
    if (m > 1) w = (w < 0 ? -1 : 1) * (1 + 0.5 * soft(2 * (m - 1)));
    w *= out;
    return mix >= 1 ? w : x + (w - x) * mix;
  }

  reset(): void {
    this.left.reset();
    this.right.reset();
    this.env = 0;
    this.modL = this.modR = 0;
    this.base1 = this.base2 = this.r1 = this.r2 = this.g1l = Number.NaN;
    this.lastHostBeat = Number.NaN;
    this.cycle = Number.NaN;
    this.freePhase = 0;
    this.beat = 0;
  }
}

// ---- the response, for the window's curve ----

let re = 0;
let im = 0;

/** One filter's response at `w` (the frequency over its cutoff), as the analog circuit has it: into re, im. */
function filterAt(circuit: number, type: number, slope: number, k: number, w: number): void {
  const pass = type < 2;
  if (circuit === 0) {
    // H = 1/(1 + jw); the stages' outputs are its powers times u; u = c / (1 + k H⁴)
    const d = 1 + w * w;
    const hr = 1 / d;
    const hi = -w / d;
    const h2r = hr * hr - hi * hi;
    const h2i = 2 * hr * hi;
    const h3r = h2r * hr - h2i * hi;
    const h3i = h2r * hi + h2i * hr;
    const h4r = h2r * h2r - h2i * h2i;
    const h4i = 2 * h2r * h2i;
    const dr = 1 + k * h4r;
    const di = k * h4i;
    const dd = dr * dr + di * di;
    const c = 1 + 0.5 * k;
    const ur = (c * dr) / dd;
    const ui = (-c * di) / dd;
    let pr: number;
    let pi: number;
    if (type === 0) {
      pr = slope === 0 ? hr : slope === 1 ? h2r : slope === 2 ? h3r : h4r;
      pi = slope === 0 ? hi : slope === 1 ? h2i : slope === 2 ? h3i : h4i;
    } else if (type === 1) {
      const n = slope + 1;
      // (1 − H)ⁿ
      const or = 1 - hr;
      const oi = -hi;
      pr = 1;
      pi = 0;
      for (let j = 0; j < n; j++) {
        const t = pr * or - pi * oi;
        pi = pr * oi + pi * or;
        pr = t;
      }
    } else {
      // band: 2H(1−H) or 4H²(1−H)²; reject: 1 minus it
      const br = hr * (1 - hr) + hi * hi;
      const bi = hi * (1 - hr) - hr * hi;
      if (slope < 2) {
        pr = 2 * br;
        pi = 2 * bi;
      } else {
        pr = 4 * (br * br - bi * bi);
        pi = 8 * br * bi;
      }
      if (type === 3) {
        pr = 1 - pr;
        pi = -pi;
      }
    }
    re = pr * ur - pi * ui;
    im = pr * ui + pi * ur;
    return;
  }
  const sk = circuit === 2;
  // (the Sallen-Key's damping is 2 − k; the state-variable's is k itself)
  if (slope === 0 && pass) {
    onePoleAt(type, w);
    return;
  }
  sectionAt(sk ? 2 - k : k, type, sk, w);
  if (slope === 1 || (slope === 0 && !pass)) return;
  const ar = re;
  const ai = im;
  if (slope === 2 && pass) onePoleAt(type, w);
  else sectionAt(sk ? (pass ? 1.85 : 1) : pass ? 1.848 : 1, type, sk, w);
  const br = re;
  re = ar * br - ai * im;
  im = ar * im + ai * br;
}

/** A second-order section's response at s = jw, into re, im: its numerator by type over s² + ds + 1. */
function sectionAt(d: number, t: number, sk: boolean, w: number): void {
  const dr = 1 - w * w;
  const di = d * w;
  const nr = t === 0 ? 1 : t === 1 ? -w * w : t === 2 ? 0 : 1 - w * w;
  const ni = t === 2 ? (sk ? 2 * w * bandTrim(d / 2) : w * bandTrim(d)) : 0;
  const dd = dr * dr + di * di;
  re = (nr * dr + ni * di) / dd;
  im = (ni * dr - nr * di) / dd;
}

/** A one-pole's low or high pass at s = jw, into re, im. */
function onePoleAt(type: number, w: number): void {
  const d = 1 + w * w;
  re = type === 1 ? (w * w) / d : 1 / d;
  im = type === 1 ? w / d : -w / d;
}

/**
 * The Orbit Filter's response (dB) at each of `freqs`, with its filters' cutoffs at `f1` and `f2` (Hz):
 * for its window's curve. `res` and `res2` are 0–1.
 */
export function orbitResponse(
  p: {
    mode: number;
    circuit: number;
    type: number;
    slope: number;
    type2: number;
    slope2: number;
    res: number;
    res2: number;
  },
  f1: number,
  f2: number,
  freqs: ArrayLike<number>,
  outDb: Float64Array,
): Float64Array {
  const k1 = orbitFeedback(p.circuit, Math.min(p.res, 0.95));
  const k2 = orbitFeedback(p.circuit, Math.min(p.res2, 0.95));
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i] as number;
    filterAt(p.circuit, p.type, p.slope, k1, f / f1);
    let r = re;
    let m = im;
    if (p.mode > 0) {
      filterAt(p.circuit, p.type2, p.slope2, k2, f / f2);
      if (p.mode === 1) {
        const t = r * re - m * im;
        m = r * im + m * re;
        r = t;
      } else {
        r = (r + re) * Math.SQRT1_2;
        m = (m + im) * Math.SQRT1_2;
      }
    }
    outDb[i] = 10 * Math.log10(r * r + m * m + 1e-30);
  }
  return outDb;
}
