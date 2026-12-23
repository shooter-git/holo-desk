/**
 * Precision EQ: up to 24 bands, each any of nine shapes at slopes from 6 to 96 dB an octave (a cut's
 * Brickwall steeper still), on both sides, the left or the right alone, or the middle or the side.
 *
 * Zero Latency runs each band's analog shape as digital sections matched to it all the way up
 * (precision-filters.ts): no delay, the gain right to the top of the band. Natural Phase runs the
 * same sections at twice the rate between linear-phase filters (31 frames late): there the analog
 * phase is kept too, right up. Linear Phase changes no phase at all: one long filter made from the
 * curve (late by half its length; its Resolution sets how long). In Low Latency Mode every mode runs
 * as Zero Latency.
 *
 * A bell's or a shelf's gain can move with the sound (Dynamic Range: how far, up or down): it listens
 * to its own band of the sound coming in (or to the side chain), and past its threshold (Auto: a
 * little over where that band has been lately) its gain moves by half of every dB over, as far as
 * the range, at the attack and release. Gain Scale scales every gain and range together; Auto Gain
 * keeps the level about where it was by the curve's average, octave by octave; then the output, its
 * pan, and its polarity.
 */
import { paramValue } from '@holo/session';
import { BLOCK, Convolver, ImpulsePreparer, type PreparedImpulse } from './convolver.ts';
import { dbToGain } from './dsp.ts';
import { fft, fftPlan, fftStage } from './fft.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice } from './oversample.ts';
import { type Biquad5, matchSection } from './precision-filters.ts';
import {
  bandSections,
  DYNAMIC_SHAPES,
  PLACE_LEFT,
  PLACE_MID,
  PLACE_RIGHT,
  PLACE_SIDE,
  PLACE_STEREO,
  type PrecisionBand,
  precisionBands,
  precisionCurve,
  type Section,
  SHAPE_BELL,
  SHAPE_HIGH_SHELF,
  SHAPE_LOW_SHELF,
} from './precision-shapes.ts';

/** The analyzer's points across the display (20 Hz–20 kHz, even in octaves). */
export const PRECISION_POINTS = 112;
/** Where its readings sit: the sound after the EQ, before it, then each band's moved gain (dB). */
export const PRECISION_POST = 0;
export const PRECISION_PRE = PRECISION_POINTS;
export const PRECISION_MOVED = 2 * PRECISION_POINTS;
export const PRECISION_SCOPE = PRECISION_MOVED + 24;

/** Modes, as PRECISION_MODES has them. */
const ZERO = 0;
const NATURAL = 1;
const LINEAR = 2;
/** Linear Phase's filter length by Resolution, at 44.1 and 48 kHz (twice at 88.2 and 96, to 32768). */
const LINEAR_SIZES = [2048, 4096, 8192, 16384, 32768];

/** Linear Phase's filter length at a rate and resolution: late by half of it. */
export function linearSize(sr: number, resolution: number): number {
  const base = LINEAR_SIZES[Math.max(0, Math.min(4, Math.round(resolution)))] ?? 4096;
  return Math.min(32768, sr > 50000 ? base * 2 : base);
}

/** How long a dynamic band's own level takes to settle for its Auto threshold (s). */
const AUTO_TIME = 3;
/** An Auto threshold sits this far over the band's recent level (dB). */
const AUTO_OVER = 3;
/** A dynamic band moves by this much of every dB over its threshold (a ratio of 2:1). */
const DYNAMIC_SHARE = 0.5;
/** Its knee (dB). */
const DYNAMIC_KNEE = 6;

/** One section's coefficients and its state on each of a stage's two sides. */
interface Running {
  c: Biquad5;
  z: Float64Array;
}

/** One band as the engine runs it. */
interface BandRun {
  band: PrecisionBand;
  /** 0: the left/right stage; 1: the middle/side stage. */
  stage: 0 | 1;
  /** It works on the stage's first side (left or middle), its second (right or side). */
  on0: boolean;
  on1: boolean;
  secs: Running[];
  /** Shape and slope as the sections were made for (a change of either makes them again, state and all). */
  form: string;
  /** The gain its sections were made at (a dynamic band's moves). */
  madeAt: number;
  /** A dynamic band's listening: its filter, its level (dB) and where that's been lately, and its gain moved. */
  det: Running | null;
  level: number;
  lately: number;
  moved: number;
}

/** A frame's spectrum's points: the bins each covers (FFT of 4096). */
const SPECTRUM_SIZE = 4096;

export class PrecisionEq implements Effect {
  gr = 0;
  scope = new Float32Array(PRECISION_SCOPE);
  private readonly host: Host;
  private mode = ZERO;
  /** The rate the sections run at: the song's, or twice it (Natural Phase). */
  private madeFor = 0;
  private runs: BandRun[] = [];
  private anyMS = false;
  private attack = 0.01;
  private release = 0.15;
  private out = 1;
  private outL = 1;
  private outR = 1;
  private outNowL = Number.NaN;
  private outNowR = 1;
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  private up0 = new Float64Array(256);
  private up1 = new Float64Array(256);
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  // the analyzer
  private wanted = 0;
  private readonly preRing = new Float32Array(SPECTRUM_SIZE);
  private readonly postRing = new Float32Array(SPECTRUM_SIZE);
  private ringAt = 0;
  private sinceLook = 0;
  private readonly re = new Float64Array(SPECTRUM_SIZE);
  private readonly im = new Float64Array(SPECTRUM_SIZE);
  private readonly win = Float64Array.from(
    { length: SPECTRUM_SIZE },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SPECTRUM_SIZE),
  );
  private readonly pointLo: Int32Array;
  private readonly pointHi: Int32Array;
  // Linear Phase: the filter playing, the one fading out, the one being made, and the sound held back
  private resolution = 1;
  private firSize = 4096;
  private conv: Convolver | null = null;
  /** A new filter hearing the sound before it takes over (it's right once it has heard a whole length). */
  private next: Convolver | null = null;
  private warm = 0;
  private build: LinearBuild | null = null;
  /** What the filter playing (or being made) was made from: a change makes it again. */
  private builtFor = '';
  private wantedFor = '';
  private held: [Float32Array, Float32Array] = [new Float32Array(1), new Float32Array(1)];
  private heldAt = 0;
  private readonly inL = new Float32Array(BLOCK);
  private readonly inR = new Float32Array(BLOCK);
  private readonly wetL = new Float32Array(BLOCK);
  private readonly wetR = new Float32Array(BLOCK);
  private readonly oldL = new Float32Array(BLOCK);
  private readonly oldR = new Float32Array(BLOCK);
  private readonly lateL = new Float32Array(BLOCK);
  private readonly lateR = new Float32Array(BLOCK);

  constructor(host: Host) {
    this.host = host;
    const bin = host.sr / SPECTRUM_SIZE;
    this.pointLo = new Int32Array(PRECISION_POINTS);
    this.pointHi = new Int32Array(PRECISION_POINTS);
    for (let p = 0; p < PRECISION_POINTS; p++) {
      const lo = 20 * 1000 ** ((p - 0.5) / (PRECISION_POINTS - 1));
      const hi = 20 * 1000 ** ((p + 0.5) / (PRECISION_POINTS - 1));
      this.pointLo[p] = Math.max(1, Math.floor(lo / bin));
      this.pointHi[p] = Math.min(SPECTRUM_SIZE / 2 - 1, Math.max(this.pointLo[p] as number, Math.ceil(hi / bin)));
    }
    this.scope.fill(-160, 0, PRECISION_MOVED);
  }

  get latency(): number {
    if (this.host.lowLatency) return 0;
    if (this.mode === LINEAR) return this.firSize / 2;
    return this.mode === NATURAL ? LINEAR_TWICE_LATENCY : 0;
  }

  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }

  onRead(): void {
    // (two seconds of blocks: the analyzer keeps looking while the window does)
    this.wanted = Math.ceil((2 * this.host.sr) / 128);
  }

  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('precisioneq', p, id);
    this.mode = Math.round(v('mode'));
    this.resolution = Math.round(v('resolution'));
    this.attack = v('attack') / 1000;
    this.release = v('release') / 1000;
    const bands = precisionBands(p).filter((b) => !b.bypass);
    const before = new Map(this.runs.map((r) => [r.band.n, r]));
    this.runs = bands.map((b) => {
      const stage: 0 | 1 = b.place === PLACE_MID || b.place === PLACE_SIDE ? 1 : 0;
      const on0 = b.place === PLACE_STEREO || b.place === PLACE_LEFT || b.place === PLACE_MID;
      const on1 = b.place === PLACE_STEREO || b.place === PLACE_RIGHT || b.place === PLACE_SIDE;
      const form = `${b.shape}|${b.slope}|${b.place}`;
      const was = before.get(b.n);
      const kept = was && was.form === form ? was : null;
      const run: BandRun = {
        band: b,
        stage,
        on0,
        on1,
        secs: kept ? kept.secs : [],
        form,
        madeAt: Number.NaN,
        det: kept?.det ?? null,
        level: kept?.level ?? -120,
        lately: kept?.lately ?? Number.NaN,
        moved: kept?.moved ?? 0,
      };
      if (!DYNAMIC_SHAPES.has(b.shape) || b.range === 0) {
        run.det = null;
        run.moved = 0;
      } else if (!run.det) {
        run.det = { c: detectorFor(b, this.host.sr), z: new Float64Array(4) };
      } else {
        run.det.c = detectorFor(b, this.host.sr);
      }
      return run;
    });
    this.anyMS = this.runs.some((r) => r.stage === 1);
    // a change of the rate the sections run at: all made again, from silence
    const rate = this.mode === NATURAL ? 2 * this.host.sr : this.host.sr;
    if (rate !== this.madeFor) {
      for (const r of this.runs) r.secs = [];
      for (const t of this.twice) t.reset();
    }
    this.madeFor = rate;
    for (const r of this.runs) this.make(r, r.band.gain + r.moved);
    // the output: its level (and Auto Gain's), its pan, its polarity
    let gain = v('output');
    if (v('autoGain') >= 0.5) gain += autoGainOf(p);
    const pan = v('pan') / 100;
    const sign = v('invert') >= 0.5 ? -1 : 1;
    this.out = sign * dbToGain(gain);
    this.outL = this.out * Math.min(1, 1 - pan);
    this.outR = this.out * Math.min(1, 1 + pan);
    if (Number.isNaN(this.outNowL)) {
      this.outNowL = this.outL;
      this.outNowR = this.outR;
    }
    if (this.mode === LINEAR) this.wantLinear();
  }

  /** Linear Phase: what its filter is made from now; a new one started if that changed (at once, the first). */
  private wantLinear(): void {
    const N = linearSize(this.host.sr, this.resolution);
    if (N !== this.firSize) {
      this.firSize = N;
      this.letGo();
    }
    if (this.held[0].length !== N / 2) {
      this.held = [new Float32Array(N / 2), new Float32Array(N / 2)];
      this.heldAt = 0;
    }
    const still = this.runs.filter((r) => !r.det).map((r) => r.band);
    this.wantedFor = JSON.stringify([N, still.map((b) => [b.shape, b.freq, b.gain, b.q, b.slope, b.place])]);
    if (this.wantedFor === this.builtFor) return;
    if (this.build) return;
    this.builtFor = this.wantedFor;
    this.build = new LinearBuild(still, N, this.host.sr);
    // the first: made at once, so the sound never starts without it
    if (!this.conv) {
      while (!this.build.step());
      this.conv = new Convolver(this.build.prepared as PreparedImpulse);
      this.build = null;
    }
  }
  /** A band's sections made at `gain` for the rate they run at (their state kept if there are as many). */
  private make(r: BandRun, gain: number): void {
    const sections: Section[] = bandSections(r.band, gain);
    const coeffs = sections.map((s) => matchSection(s, r.band.freq, this.madeFor));
    if (r.secs.length !== coeffs.length) r.secs = coeffs.map((c) => ({ c, z: new Float64Array(4) }));
    else for (let i = 0; i < coeffs.length; i++) (r.secs[i] as Running).c = coeffs[i] as Biquad5;
    r.madeAt = gain;
  }

  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    const live = this.host.lowLatency;
    const mode = live ? ZERO : this.mode;
    // (Low Latency Mode while set to Natural Phase: the sections are made for the song's rate)
    const rate = mode === NATURAL ? 2 * this.host.sr : this.host.sr;
    if (rate !== this.madeFor) {
      this.madeFor = rate;
      for (const run of this.runs) {
        run.secs = [];
        this.make(run, run.band.gain + run.moved);
      }
    }
    const look = this.wanted > 0;
    if (look) this.wanted--;
    if (look) this.feedPre(l, r, n);
    if (mode === LINEAR && n <= BLOCK) {
      this.linear(l, r, n);
    } else if (mode === NATURAL) {
      this.follow(l, r, n);
      if (this.up0.length < 2 * n) {
        this.up0 = new Float64Array(2 * n);
        this.up1 = new Float64Array(2 * n);
      }
      const [t0, t1] = this.twice as [LinearTwice, LinearTwice];
      const u0 = this.up0;
      const u1 = this.up1;
      for (let i = 0; i < n; i++) {
        t0.up(l[i] as number);
        u0[2 * i] = t0.a;
        u0[2 * i + 1] = t0.b;
        t1.up(r[i] as number);
        u1[2 * i] = t1.a;
        u1[2 * i + 1] = t1.b;
      }
      this.stages(u0, u1, 2 * n);
      for (let i = 0; i < n; i++) {
        l[i] = t0.down(u0[2 * i] as number, u0[2 * i + 1] as number);
        r[i] = t1.down(u1[2 * i] as number, u1[2 * i + 1] as number);
      }
    } else {
      this.follow(l, r, n);
      this.stages(l, r, n);
    }
    // the output, gliding to a new level over the block
    const a0 = this.outNowL;
    const b0 = this.outNowR;
    const da = (this.outL - a0) / n;
    const db = (this.outR - b0) / n;
    for (let i = 0; i < n; i++) {
      l[i] = (l[i] as number) * (a0 + da * (i + 1));
      r[i] = (r[i] as number) * (b0 + db * (i + 1));
    }
    this.outNowL = this.outL;
    this.outNowR = this.outR;
    if (look) this.feedPost(l, r, n);
    for (const run of this.runs) this.scope[PRECISION_MOVED + run.band.n - 1] = run.moved;
  }

  /**
   * Linear Phase over a block: the sound through the filter made from the curve (late by half its
   * length), fading from the last one when a new one is ready; then the dynamic bands, listening to
   * the sound held back as long, so they move in time with it.
   */
  private linear(l: Float32Array, r: Float32Array, n: number): void {
    const { inL, inR, wetL, wetR, lateL, lateR } = this;
    // the sound held back half the filter's length (what the dynamic bands hear)
    const [h0, h1] = this.held;
    const size = h0.length;
    for (let i = 0; i < BLOCK; i++) {
      const a = i < n ? (l[i] as number) : 0;
      const b = i < n ? (r[i] as number) : 0;
      inL[i] = a;
      inR[i] = b;
      if (i < n) {
        lateL[i] = h0[this.heldAt] as number;
        lateR[i] = h1[this.heldAt] as number;
        h0[this.heldAt] = a;
        h1[this.heldAt] = b;
        this.heldAt = this.heldAt + 1 === size ? 0 : this.heldAt + 1;
      }
    }
    // a new filter on its way: a step of it; ready, it hears the sound alongside the one playing
    // until it has heard a whole length, then takes over, fading in over a block
    if (this.build?.step()) {
      this.next = new Convolver(this.build.prepared as PreparedImpulse);
      this.warm = Math.ceil(this.firSize / BLOCK) + 1;
      this.build = null;
      if (this.wantedFor !== this.builtFor) this.wantLinear();
    } else if (!this.build && this.wantedFor !== this.builtFor) {
      this.wantLinear();
    }
    const conv = this.conv;
    if (conv) conv.process(inL, inR, wetL, wetR, 1);
    else {
      wetL.set(lateL);
      wetR.set(lateR);
    }
    if (this.next) {
      this.next.process(inL, inR, this.oldL, this.oldR, 1);
      if (--this.warm <= 0) {
        for (let i = 0; i < n; i++) {
          const t = (i + 1) / n;
          wetL[i] = (wetL[i] as number) * (1 - t) + (this.oldL[i] as number) * t;
          wetR[i] = (wetR[i] as number) * (1 - t) + (this.oldR[i] as number) * t;
        }
        conv?.free();
        this.conv = this.next;
        this.next = null;
      }
    }
    for (let i = 0; i < n; i++) {
      l[i] = wetL[i] as number;
      r[i] = wetR[i] as number;
    }
    // the dynamic bands, as Zero Latency, after it
    if (this.runs.some((x) => x.det)) {
      this.follow(lateL, lateR, n);
      for (const run of this.runs) if (run.det && run.stage === 0) runBand(run, l, r, n);
      if (this.runs.some((x) => x.det && x.stage === 1)) {
        for (let i = 0; i < n; i++) {
          const a = l[i] as number;
          const b = r[i] as number;
          l[i] = (a + b) * 0.5;
          r[i] = (a - b) * 0.5;
        }
        for (const run of this.runs) if (run.det && run.stage === 1) runBand(run, l, r, n);
        for (let i = 0; i < n; i++) {
          const m = l[i] as number;
          const s2 = r[i] as number;
          l[i] = m + s2;
          r[i] = m - s2;
        }
      }
    }
  }

  /** Both stages over a block (the song's rate or twice it): left/right bands, then middle/side. */
  private stages(x0: Float32Array | Float64Array, x1: Float32Array | Float64Array, n: number): void {
    for (const run of this.runs) if (run.stage === 0) runBand(run, x0, x1, n);
    if (!this.anyMS) return;
    for (let i = 0; i < n; i++) {
      const a = x0[i] as number;
      const b = x1[i] as number;
      x0[i] = (a + b) * 0.5;
      x1[i] = (a - b) * 0.5;
    }
    for (const run of this.runs) if (run.stage === 1) runBand(run, x0, x1, n);
    for (let i = 0; i < n; i++) {
      const m = x0[i] as number;
      const s = x1[i] as number;
      x0[i] = m + s;
      x1[i] = m - s;
    }
  }

  /** Dynamic bands: each one's level in its band, and its gain moved by how far that's over. */
  private follow(l: Float32Array, r: Float32Array, n: number): void {
    const secs = n / this.host.sr;
    const att = 1 - Math.exp(-secs / Math.max(1e-4, this.attack));
    const rel = 1 - Math.exp(-secs / Math.max(1e-3, this.release));
    const slow = 1 - Math.exp(-secs / AUTO_TIME);
    for (const run of this.runs) {
      const det = run.det;
      if (!det) continue;
      const b = run.band;
      const keyed = b.keyed && this.kl !== null && this.kr !== null;
      const k0 = keyed ? (this.kl as Float32Array) : l;
      const k1 = keyed ? (this.kr as Float32Array) : r;
      // what the band hears: its side(s) of the sound, through its detector
      let power = 0;
      const c = det.c;
      const z = det.z;
      for (let i = 0; i < n; i++) {
        const a = k0[i] as number;
        const bb = k1[i] as number;
        let x0 = a;
        let x1 = bb;
        if (run.stage === 1) {
          x0 = (a + bb) * 0.5;
          x1 = (a - bb) * 0.5;
        }
        let p = 0;
        if (run.on0) {
          const y = c.b0 * x0 + (z[0] as number);
          z[0] = c.b1 * x0 - c.a1 * y + (z[1] as number);
          z[1] = c.b2 * x0 - c.a2 * y;
          p += y * y;
        }
        if (run.on1) {
          const y = c.b0 * x1 + (z[2] as number);
          z[2] = c.b1 * x1 - c.a1 * y + (z[3] as number);
          z[3] = c.b2 * x1 - c.a2 * y;
          p = Math.max(p, y * y);
        }
        power += p;
      }
      for (let k = 0; k < 4; k++) if (Math.abs(z[k] as number) < 1e-20) z[k] = 0;
      // its level (dB, a sine's peak reading 0 at full scale), eased at the attack and release
      const level = 10 * Math.log10((2 * power) / n + 1e-20);
      run.level += (level - run.level) * (level > run.level ? att : rel);
      if (Number.isNaN(run.lately)) run.lately = run.level;
      run.lately += (run.level - run.lately) * slow;
      const threshold = b.threshold ?? run.lately + AUTO_OVER;
      const over = run.level - threshold;
      const half = DYNAMIC_KNEE / 2;
      const past = over <= -half ? 0 : over >= half ? over : (over + half) ** 2 / (2 * DYNAMIC_KNEE);
      const moved = Math.sign(b.range) * Math.min(Math.abs(b.range), DYNAMIC_SHARE * past);
      run.moved = moved;
      if (Math.abs(b.gain + moved - run.madeAt) > 0.02) this.make(run, b.gain + moved);
    }
  }

  private feedPre(l: Float32Array, r: Float32Array, n: number): void {
    const ring = this.preRing;
    let at = this.ringAt;
    for (let i = 0; i < n; i++) {
      ring[at] = ((l[i] as number) + (r[i] as number)) * 0.5;
      at = (at + 1) % SPECTRUM_SIZE;
    }
  }

  /** The sound after: into its ring; every 1024 frames, both looked at. */
  private feedPost(l: Float32Array, r: Float32Array, n: number): void {
    const ring = this.postRing;
    let at = this.ringAt;
    for (let i = 0; i < n; i++) {
      ring[at] = ((l[i] as number) + (r[i] as number)) * 0.5;
      at = (at + 1) % SPECTRUM_SIZE;
    }
    this.ringAt = at;
    this.sinceLook += n;
    if (this.sinceLook < 1024) return;
    this.sinceLook = 0;
    // both spectra in one transform: before as the real part, after as the imaginary
    const { re, im, win, preRing, postRing } = this;
    for (let j = 0; j < SPECTRUM_SIZE; j++) {
      const k = (at + j) % SPECTRUM_SIZE;
      re[j] = (preRing[k] as number) * (win[j] as number);
      im[j] = (postRing[k] as number) * (win[j] as number);
    }
    fft(re, im);
    const N = SPECTRUM_SIZE;
    const full = (N / 4) ** 2;
    const scope = this.scope;
    for (let p = 0; p < PRECISION_POINTS; p++) {
      let pre = 0;
      let post = 0;
      for (let k = this.pointLo[p] as number; k <= (this.pointHi[p] as number); k++) {
        const m = (N - k) % N;
        const zr = re[k] as number;
        const zi = im[k] as number;
        const cr = re[m] as number;
        const ci = -(im[m] as number);
        const ar = (zr + cr) * 0.5;
        const ai = (zi + ci) * 0.5;
        const br = (zi - ci) * 0.5;
        const bi = -(zr - cr) * 0.5;
        pre = Math.max(pre, ar * ar + ai * ai);
        post = Math.max(post, br * br + bi * bi);
      }
      const dbPre = 10 * Math.log10(pre / full + 1e-16);
      const dbPost = 10 * Math.log10(post / full + 1e-16);
      // (rises at once, falls gently)
      const was0 = scope[PRECISION_PRE + p] as number;
      const was1 = scope[PRECISION_POST + p] as number;
      scope[PRECISION_PRE + p] = dbPre > was0 ? dbPre : was0 + (dbPre - was0) * 0.35;
      scope[PRECISION_POST + p] = dbPost > was1 ? dbPost : was1 + (dbPost - was1) * 0.35;
    }
  }

  /** Its linear-phase filters go, their memory with them (made again should it play on). */
  letGo(): void {
    this.conv?.free();
    this.next?.free();
    this.conv = null;
    this.next = null;
    this.build = null;
    this.builtFor = '';
  }

  reset(): void {
    for (const run of this.runs) {
      for (const s of run.secs) s.z.fill(0);
      if (run.det) run.det.z.fill(0);
      run.level = -120;
      run.lately = Number.NaN;
      run.moved = 0;
      this.make(run, run.band.gain);
    }
    for (const t of this.twice) t.reset();
    this.preRing.fill(0);
    this.postRing.fill(0);
    this.scope.fill(-160, 0, PRECISION_MOVED);
    this.scope.fill(0, PRECISION_MOVED);
    this.outNowL = this.outL;
    this.outNowR = this.outR;
  }
}

/** A band over a block: its sections, on the side(s) it works on. */
function runBand(run: BandRun, x0: Float32Array | Float64Array, x1: Float32Array | Float64Array, n: number): void {
  for (const s of run.secs) {
    const { b0, b1, b2, a1, a2 } = s.c;
    const z = s.z;
    if (run.on0) {
      let z1 = z[0] as number;
      let z2 = z[1] as number;
      for (let i = 0; i < n; i++) {
        const x = x0[i] as number;
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        x0[i] = y;
      }
      z[0] = Math.abs(z1) < 1e-20 ? 0 : z1;
      z[1] = Math.abs(z2) < 1e-20 ? 0 : z2;
    }
    if (run.on1) {
      let z1 = z[2] as number;
      let z2 = z[3] as number;
      for (let i = 0; i < n; i++) {
        const x = x1[i] as number;
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        x1[i] = y;
      }
      z[2] = Math.abs(z1) < 1e-20 ? 0 : z1;
      z[3] = Math.abs(z2) < 1e-20 ? 0 : z2;
    }
  }
}

/**
 * Linear Phase's filter, made a step at a time: the curve's gain at each bin (a few hundred a step),
 * through the inverse transform (a stage a step, a path at a time), centered and tapered, then its
 * convolution's parts (a part a step). Four paths when the middle or the side has bands of its own
 * (left to left, right to right, and across), two otherwise.
 */
class LinearBuild {
  prepared: PreparedImpulse | null = null;
  private readonly N: number;
  private readonly sr: number;
  private readonly sections: { band: PrecisionBand; secs: Section[] }[];
  private readonly cross: boolean;
  private readonly power: Float64Array[];
  private bin = 0;
  private phase = 0;
  private path = 0;
  private stage = 0;
  private readonly specs: Float64Array[] = [];
  private readonly ims: Float64Array[] = [];
  private readonly taps: Float32Array[] = [];
  private preparer: ImpulsePreparer | null = null;
  constructor(bands: PrecisionBand[], N: number, sr: number) {
    this.N = N;
    this.sr = sr;
    this.sections = bands.map((b) => ({ band: b, secs: bandSections(b) }));
    this.cross = bands.some((b) => b.place === PLACE_MID || b.place === PLACE_SIDE);
    // each place's power at each bin: both, left, right, middle, side
    this.power = Array.from({ length: 5 }, () => new Float64Array(N / 2 + 1).fill(1));
  }
  /** One step; true once the filter is prepared. */
  step(): boolean {
    const { N } = this;
    const half = N / 2;
    if (this.phase === 0) {
      const to = Math.min(half + 1, this.bin + 512);
      for (let k = this.bin; k < to; k++) {
        const f = (k * this.sr) / N;
        for (const { band, secs } of this.sections) {
          let p = 1;
          for (const s of secs) {
            const x = Math.max(f, 1e-3) / (band.freq * s.at);
            const nr = s.b0 - s.b2 * x * x;
            const ni = s.b1 * x;
            const dr = s.a0 - s.a2 * x * x;
            const di = s.a1 * x;
            p *= (nr * nr + ni * ni) / (dr * dr + di * di + 1e-300);
          }
          const pw = this.power[band.place] as Float64Array;
          pw[k] = (pw[k] as number) * p;
        }
      }
      this.bin = to;
      if (to <= half) return false;
      // the paths' spectra (real: no phase), mirrored for the inverse transform
      const [both, left, right, mid, side] = this.power as [
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
      ];
      const paths = this.cross ? 4 : 2;
      for (let p = 0; p < paths; p++) {
        this.specs.push(new Float64Array(N));
        this.ims.push(new Float64Array(N));
      }
      for (let k = 0; k <= half; k++) {
        const gl = Math.sqrt((both[k] as number) * (left[k] as number));
        const gr = Math.sqrt((both[k] as number) * (right[k] as number));
        const vals = this.cross
          ? (() => {
              const gm = Math.sqrt(mid[k] as number);
              const gs = Math.sqrt(side[k] as number);
              const same = 0.5 * (gm + gs);
              const other = 0.5 * (gm - gs);
              // left to left, right to right, left to right, right to left
              return [same * gl, same * gr, other * gl, other * gr];
            })()
          : [gl, gr];
        vals.forEach((g, p) => {
          const spec = this.specs[p] as Float64Array;
          spec[k] = g;
          if (k > 0 && k < half) spec[N - k] = g;
        });
      }
      this.phase = 1;
      return false;
    }
    if (this.phase === 1) {
      const plan = fftPlan(N);
      fftStage(plan, this.stage, this.specs[this.path] as Float64Array, this.ims[this.path] as Float64Array);
      this.stage++;
      if (this.stage < plan.stages) return false;
      this.stage = 0;
      this.path++;
      if (this.path < this.specs.length) return false;
      this.phase = 2;
      return false;
    }
    if (this.phase === 2) {
      // centered at half the length, the last eighth at either end tapered to nothing
      const taper = N / 8;
      for (const spec of this.specs) {
        const t = new Float32Array(N);
        for (let j = 0; j < N; j++) {
          const at = (j - half + N) % N;
          const edge = Math.min(j, N - 1 - j);
          const w = edge >= taper ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * edge) / taper);
          t[j] = ((spec[at] as number) / N) * w;
        }
        this.taps.push(t);
      }
      const [ll, rr, lr, rl] = this.taps as [Float32Array, Float32Array, Float32Array?, Float32Array?];
      this.preparer = new ImpulsePreparer({ rate: this.sr, ll, rr, lr: lr ?? null, rl: rl ?? null });
      this.phase = 3;
      return false;
    }
    if (this.preparer?.step()) {
      this.prepared = this.preparer.prepared;
      return true;
    }
    return false;
  }
}

/** What a dynamic band listens through: its bell's band, below a low shelf, above a high one. */
function detectorFor(b: PrecisionBand, sr: number): Biquad5 {
  const q = Math.max(0.3, b.q);
  const s: Section =
    b.shape === SHAPE_BELL
      ? { b0: 0, b1: 1 / q, b2: 0, a0: 1, a1: 1 / q, a2: 1, at: 1 }
      : b.shape === SHAPE_LOW_SHELF
        ? { b0: 1, b1: 0, b2: 0, a0: 1, a1: Math.SQRT2, a2: 1, at: 1 }
        : b.shape === SHAPE_HIGH_SHELF
          ? { b0: 0, b1: 0, b2: 1, a0: 1, a1: Math.SQRT2, a2: 1, at: 1 }
          : { b0: 1, b1: 0, b2: 0, a0: 1, a1: 0, a2: 0, at: 1 };
  if (s.a2 === 0 && s.a1 === 0) return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  return matchSection(s, b.freq, sr);
}

/** Auto Gain's level: the curve's average gain over the band, every octave alike, taken back. */
export function autoGainOf(params: Record<string, number>): number {
  const freqs = Float64Array.from({ length: 40 }, (_, i) => 20 * 1000 ** (i / 39));
  const base = { ...params, output: 0, autoGain: 0 };
  let sum = 0;
  let count = 0;
  for (const place of [PLACE_STEREO, PLACE_LEFT, PLACE_RIGHT, PLACE_MID, PLACE_SIDE]) {
    // (the sides' own bands count once each, with the bands on both)
    if (place !== PLACE_STEREO && !precisionBands(params).some((b) => b.place === place && !b.bypass)) continue;
    const curve = precisionCurve(base, freqs, place);
    for (const db of curve) {
      sum += 10 ** (db / 10);
      count++;
    }
  }
  return count ? -10 * Math.log10(sum / count) : 0;
}
