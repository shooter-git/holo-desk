/**
 * Hearth: a vintage valve mixer-preamp, after the all-valve four-channel microphone mixers of the
 * 1960s (a transformer at each input, a pair of triode stages, a broad bass and treble control between
 * them, and an output stage), from their published circuits and descriptions.
 *
 * - The input transformer: its core saturates on the lows first (the flux is the integral of the
 *   voltage), so a hard-hit bass note grows rounder and thicker while the highs stay clean; a little
 *   low-middle body grows with Drive, and the top softens a touch, as an iron-cored transformer does.
 * - The first triode, biased off its middle: the even harmonics first, the side that reaches grid
 *   current giving sooner than the side that reaches cut-off. As it's driven the grid current shifts
 *   its bias and its gain sags a little: the soft compression a valve stage has when pushed.
 * - The tone control between the stages: a broad, gentle shelf each end (bass around 100 Hz, treble
 *   around 10 kHz, ±10 dB), so a bass boost drives the second stage harder, as on the hardware.
 * - The second stage, inverting, with more headroom: its lean the other way, so the two stages'
 *   asymmetries partly cancel and the color turns from even toward odd as it's pushed. Hot pushes it
 *   hard (and the transformer and the sag with it): plain distortion.
 * - Noise (off at first): the valves' hiss, rising with the gain, with or without the mains' hum and
 *   its rectified buzz. It fades out a second after the sound stops, so a stopped song isn't left hissing.
 *
 * The valves run at four times the rate: twice through a linear-phase filter, and twice again through
 * a quick all-pass pair (the transformer's core, acting on the lows alone, at the rate it's at). The dry
 * sound's phase takes the very same trip with nothing done to it, so Mix blends the two in line at every
 * frequency. In Low Latency Mode the first doubling is an all-pass
 * pair too, with nothing reported late. Auto gain matches the level a typical sound comes out at to the
 * level it went in at, so Drive changes the color, not the loudness.
 */
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { HALF_A, HALF_B, LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/**
 * Frames it holds the sound back: the linear-phase trip to twice the rate and back, and the all-pass
 * doubling inside it (about a frame's delay down low).
 */
export const HEARTH_LATENCY = LINEAR_TWICE_LATENCY + 1;

/** Drive's top (0 … 10, as the hardware's knobs are numbered). */
export const HEARTH_DRIVE_MAX = 10;
/** The gain into the valves at a Drive (dB): −12 at 0, +6 at 5, +24 at 10. */
export function hearthDriveDb(drive: number): number {
  return -12 + 3.6 * Math.max(0, Math.min(HEARTH_DRIVE_MAX, drive));
}
/** Hot's extra push into the second stage (dB). */
export const HEARTH_HOT_DB = 12;
/** The gain at Drive's default: what's taken back with Auto gain off, so the default is as loud as it came. */
const DEFAULT_GAIN = dbToGain(hearthDriveDb(5));

/**
 * Heat's sweet spot, in dB of the meter (0 dB: a tone whose peaks just reach the first valve's knee):
 * below it the valves barely color, inside it they thicken and glow, past `hot` they distort.
 */
export const HEARTH_SWEET = { from: -8, to: 3, hot: 6 } as const;

/** The first stage's lean (where silence sits on its curve), and its push: its knee a little past Heat's 0. */
const BIAS1 = 0.45;
const PUSH1 = 0.55;
/** The second stage's lean (the other way, for it inverts) and its push: less than the first's, and Hot's. */
const BIAS2 = 0.12;
const PUSH2 = 0.45;
const PUSH2_HOT = PUSH2 * 10 ** (HEARTH_HOT_DB / 20);
/** Where the grid current starts to sag the gain (the drive's peak level), and how much (Hot more). */
const SAG_FROM = 0.9;
const SAG = 0.3;
const SAG_HOT = 0.5;
/** The transformer's core: how soon its lows give, and Hot's. */
const CORE = 0.28;
const CORE_HOT = 0.5;
/** The level Auto gain matches at: a tone peaking here comes out as loud as it went in. */
const MATCH_AT = 0.4;
/** Frames of silence after which it rests (its filters long settled, its noise faded). */
const REST_AFTER = 8192;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** The smallest numbers, as 0 (so a filter's state doesn't linger among them in silence). */
const flush = (v: number) => (v > -1e-20 && v < 1e-20 ? 0 : v);

/** Where tanh's continued fraction (below) reaches 1: past it, 1. */
const TANH_TOP = 4.9718;
/**
 * tanh, from its continued fraction cut at the 7th order: within 1e-12 of it near 0, 1e-6 at 3 and
 * 1e-4 where it meets 1 (some eight times quicker than Math.tanh, which the valves call twelve times a
 * sample at four times the rate).
 */
export function hearthTanh(x: number): number {
  if (x >= TANH_TOP) return 1;
  if (x <= -TANH_TOP) return -1;
  const x2 = x * x;
  return (x * (135135 + x2 * (17325 + x2 * (378 + x2)))) / (135135 + x2 * (62370 + x2 * (3150 + 28 * x2)));
}

/** The first triode: the biased curve, slope 1 at silence. */
export function hearthStage1(u: number, bias = BIAS1): number {
  const t = hearthTanh(bias);
  return (hearthTanh(PUSH1 * u + bias) - t) / (PUSH1 * (1 - t * t));
}
/** The second, inverting stage (its lean the other way), slope 1 at silence: `k` is how hard it's pushed. */
const TB2 = hearthTanh(BIAS2);
const SLOPE2 = 1 - TB2 * TB2;
export function hearthStage2(v: number, k: number): number {
  return (TB2 - hearthTanh(BIAS2 - k * v)) / (k * SLOPE2);
}

/**
 * What Auto gain multiplies the valves' sound by at a drive gain (and Hot, 0 … 1): a tone peaking at
 * MATCH_AT comes out as loud (RMS) as it went in, sag and all.
 */
export function hearthMatch(gain: number, hot: number): number {
  const A = MATCH_AT * gain;
  const k = A > SAG_FROM ? 1 / (1 + lerp(SAG, SAG_HOT, hot) * (A - SAG_FROM)) : 1;
  const push = lerp(PUSH2, PUSH2_HOT, hot);
  const N = 64;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const y = hearthStage2(hearthStage1(k * A * Math.sin((2 * Math.PI * (i + 0.5)) / N)), push);
    sum += y * y;
  }
  const mean = sum / N;
  return mean > 0 ? (MATCH_AT * Math.SQRT1_2) / Math.sqrt(mean) : 1 / gain;
}

/**
 * The half-band pair's two all-pass chains one after the other, run once a sample: just what a trip up
 * through Twice and straight back down does to a sound (its phase; its level not at all). The dry
 * sound takes it where the valves' sound takes that trip, so the two stay in line.
 */
class TwiceTwin {
  private readonly x = new Float64Array(8);
  private readonly y = new Float64Array(8);
  run(v: number): number {
    const { x, y } = this;
    for (let s = 0; s < 8; s++) {
      const a = (s < 4 ? HALF_A[s] : HALF_B[s - 4]) as number;
      const out = a * (v - (y[s] as number)) + (x[s] as number);
      x[s] = v;
      y[s] = out > -1e-25 && out < 1e-25 ? 0 : out;
      v = out;
    }
    return v;
  }
  reset(): void {
    this.x.fill(0);
    this.y.fill(0);
  }
}

/** One side's state: its filters, its trips up and back down (the valves' and the dry's), its scratch. */
class Side {
  /** The low-middle body (run here); the tone's shelves (their numbers only: run in the valves' loop). */
  readonly body = new Biquad();
  readonly bass = new Biquad();
  readonly treble = new Biquad();
  /** The first doubling (linear-phase; in Low Latency Mode the all-pass pair), the valves' and the dry's. */
  readonly twice = new LinearTwice();
  readonly dryUp = new LinearTwice();
  readonly dryDown = new LinearTwice();
  readonly quick = new Twice();
  readonly quickDry = new Twice();
  readonly quickDryDown = new Twice();
  /** The valves' own doubling (four times the rate in all), and the dry's twin of it. */
  readonly in4 = new Twice();
  readonly twin = new TwiceTwin();
  /** The tone's two shelves' state, run a sample at a time at four times the rate. */
  b1 = 0;
  b2 = 0;
  t1 = 0;
  t2 = 0;
  /** The transformer's flux (a leaky integral: a low-pass of what's driven into it), and its top. */
  flux = 0;
  top = 0;
  dcX = 0;
  dcY = 0;
  /** The pink tint on its hiss. */
  pink = 0;
  /** Scratch: what's driven in, the dry as late as the valves' sound, and the doubled sound. */
  drv = new Float64Array(128);
  dry = new Float64Array(128);
  room(m: number): void {
    if (this.drv.length >= m) return;
    this.drv = new Float64Array(m);
    this.dry = new Float64Array(m);
  }
  reset(): void {
    for (const f of [this.body, this.bass, this.treble]) f.reset();
    for (const t of [this.twice, this.dryUp, this.dryDown]) t.reset();
    for (const t of [this.quick, this.quickDry, this.quickDryDown, this.in4]) t.reset();
    this.twin.reset();
    this.flux = this.top = this.dcX = this.dcY = this.pink = 0;
    this.b1 = this.b2 = this.t1 = this.t2 = 0;
  }
}

export class Hearth implements Effect {
  gr = 0;
  /**
   * Readings for its window: Heat (dB at a VU's pace; 0 is a tone whose peaks reach the first valve's
   * knee), how far the valves hold the level down (dB ≤ 0), and Heat's peak (dB).
   */
  scope = Float32Array.of(-120, 0, -120);
  private readonly host: Host;
  private readonly sides = [new Side(), new Side()] as const;
  // ---- settings ----
  private drive = 5;
  private gain = DEFAULT_GAIN;
  private output = 1;
  private mix = 1;
  private hot = 0;
  private auto = true;
  private noise = 0;
  private bassDb = 0;
  private trebleDb = 0;
  private bodyDb = 0;
  // ---- where the gliding ones are now, and where they're going by the block's end ----
  private started = false;
  private gainNow = DEFAULT_GAIN;
  private gainTo = DEFAULT_GAIN;
  private takeNow = 1 / DEFAULT_GAIN;
  private takeTo = 1 / DEFAULT_GAIN;
  private hotNow = 0;
  private hotTo = 0;
  private outputNow = 1;
  private mixNow = 1;
  private bassAt = Number.NaN;
  private trebleAt = Number.NaN;
  private bodyAt = Number.NaN;
  /** The first stage's bias: where it was at the last run's end, and where it's going by this one's. */
  private biasNow = BIAS1;
  private biasTo = BIAS1;
  // ---- running ----
  /** What each frame is to have taken back off, held back as long as the sound is. */
  private readonly takeRing = new Float64Array(HEARTH_LATENCY);
  private at = 0;
  private env = 0;
  private atk = 0;
  private rel = 0;
  private sag = 1;
  private vuPower = 0;
  private vuCoef = 0;
  private peakHeat = -120;
  private dcR = 0.9995;
  private fluxA = 0;
  private topA = 0;
  private humC = 1;
  private humS = 0;
  private stepC = 1;
  private stepS = 0;
  private seed = 0x2f6e2b1;
  /** How much its noise is let through (1 while there's sound, fading a second after it stops). */
  private awake = 0;
  private heldFor = 0;
  private quiet = REST_AFTER;
  private resting = true;
  constructor(host: Host) {
    this.host = host;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : HEARTH_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const sr = this.host.sr;
    const drive = Math.max(0, Math.min(HEARTH_DRIVE_MAX, p.drive ?? 5));
    this.drive = drive;
    this.gain = dbToGain(hearthDriveDb(drive));
    this.hot = (p.hot ?? 0) >= 0.5 ? 1 : 0;
    this.auto = (p.autoGain ?? 1) >= 0.5;
    this.output = dbToGain(Math.max(-24, Math.min(24, p.output ?? 0)));
    this.mix = Math.max(0, Math.min(1, (p.mix ?? 100) / 100));
    this.noise = Math.max(0, Math.min(3, Math.round(p.noise ?? 0)));
    this.bassDb = Math.max(-10, Math.min(10, p.bass ?? 0));
    this.trebleDb = Math.max(-10, Math.min(10, p.treble ?? 0));
    // the transformer's low-middle body grows with the drive (up to 1.5 dB; Hot another 1)
    this.bodyDb = 0.15 * drive + this.hot;
    // the grid current's bias shift and sag: quick to come, slow to go
    this.atk = 1 - Math.exp(-1 / (0.004 * sr));
    this.rel = 1 - Math.exp(-1 / (0.15 * sr));
    this.vuCoef = 1 - Math.exp(-128 / (0.065 * sr));
    this.dcR = 1 - (2 * Math.PI * 6) / sr;
    // the flux's corner, and (at four times the rate) the top's
    this.fluxA = 1 - Math.exp((-2 * Math.PI * 90) / sr);
    this.topA = 1 - Math.exp((-2 * Math.PI * 30000) / (4 * sr));
    const hum = (2 * Math.PI * (this.noise === 3 ? 50 : 60)) / sr;
    this.stepC = Math.cos(hum);
    this.stepS = Math.sin(hum);
    if (!this.started) {
      this.started = true;
      this.gainNow = this.gainTo = this.gain;
      this.hotNow = this.hotTo = this.hot;
      this.takeNow = this.takeTo = this.match(this.gain, this.hot);
      this.takeRing.fill(this.takeNow);
      this.outputNow = this.output;
      this.mixNow = this.mix;
      this.tune(true);
    }
  }
  private match(gain: number, hot: number): number {
    return this.auto ? hearthMatch(gain, hot) : 1 / DEFAULT_GAIN;
  }
  /** The tone's and the body's filters toward where they're wanted: at once, or a step of at most ¼ dB. */
  private tune(now: boolean): void {
    const sr = this.host.sr;
    const step = (at: number, want: number) =>
      now || Number.isNaN(at) ? want : at + Math.max(-0.25, Math.min(0.25, want - at));
    if (this.bassAt !== this.bassDb) {
      this.bassAt = step(this.bassAt, this.bassDb);
      for (const s of this.sides) s.bass.set('lowshelf', 100, 0.5, this.bassAt, 4 * sr);
    }
    if (this.trebleAt !== this.trebleDb) {
      this.trebleAt = step(this.trebleAt, this.trebleDb);
      for (const s of this.sides) s.treble.set('highshelf', 10000, 0.5, this.trebleAt, 4 * sr);
    }
    if (this.bodyAt !== this.bodyDb) {
      this.bodyAt = step(this.bodyAt, this.bodyDb);
      for (const s of this.sides) s.body.set('peak', 180, 0.7, this.bodyAt, sr);
    }
  }
  private get toning(): boolean {
    return this.bassAt !== this.bassDb || this.trebleAt !== this.trebleDb || this.bodyAt !== this.bodyDb;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    let loud = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(l[i] as number) + Math.abs(r[i] as number);
      if (a > loud) loud = a;
    }
    // at rest through a long silence (its noise long faded): nothing in, nothing out, nothing worked out
    if (loud < 1e-9) {
      this.quiet += n;
      if (this.quiet >= REST_AFTER && this.awake <= 0) {
        if (!this.resting) this.rest();
        l.fill(0, 0, n);
        r.fill(0, 0, n);
        return;
      }
    } else this.quiet = 0;
    this.resting = false;
    // Drive glides (24 dB over some 60 ms) and Hot fades in and out (over 20 ms), the match with them,
    // so the valves' sag keeps up and nothing switches with a click
    const most = n / 128;
    const now = 20 * Math.log10(this.gainNow);
    const want = 20 * Math.log10(this.gain);
    this.gainTo = Math.abs(want - now) <= most ? this.gain : dbToGain(now + Math.sign(want - now) * most);
    const fade = n / (0.02 * this.host.sr);
    this.hotTo =
      this.hot > this.hotNow ? Math.min(this.hot, this.hotNow + fade) : Math.max(this.hot, this.hotNow - fade);
    this.takeTo =
      this.gainTo === this.gain && this.hotTo === this.hot && this.gainNow === this.gain && this.hotNow === this.hot
        ? this.takeNow === this.takeTo
          ? this.takeTo
          : this.match(this.gain, this.hot)
        : this.match(this.gainTo, this.hotTo);
    // (Auto gain switched, or the first block after a change has settled: the match where it's wanted)
    if (this.gainTo === this.gain && this.hotTo === this.hot) this.takeTo = this.match(this.gain, this.hot);
    // the tone's filters glide a sub-block at a time while they move
    if (this.toning)
      for (let at = 0; at < n; at += 32) {
        this.tune(false);
        this.run(l, r, at, Math.min(32, n - at), n);
      }
    else this.run(l, r, 0, n, n);
    this.gainNow = this.gainTo;
    this.takeNow = this.takeTo;
    this.hotNow = this.hotTo;
    this.outputNow = this.output;
    this.mixNow = this.mix;
    this.meter();
  }
  /** Heat and how far it's held down, for the window and the meters. */
  private meter(): void {
    if (this.vuPower < 1e-20) this.vuPower = 0;
    const scope = this.scope;
    // (a tone's mean square is half its peak's: doubled, its peak at the knee reads 0)
    scope[0] = 10 * Math.log10(2 * this.vuPower + 1e-20);
    scope[1] = this.gr;
    scope[2] = this.peakHeat;
    this.peakHeat = Math.max(-120, this.peakHeat - 1.5);
  }
  /** Frames `from` … `from + m` of a block of `n` through, in place. */
  private run(l: Float32Array, r: Float32Array, from: number, m: number, n: number): void {
    const sl = this.sides[0];
    const sr = this.sides[1];
    sl.room(m);
    sr.room(m);
    const live = this.host.lowLatency;
    // the gliding settings: at the run's start (t0) and end (t1) as fractions of the block
    const t0 = from / n;
    const t1 = (from + m) / n;
    const g0 = lerp(this.gainNow, this.gainTo, t0);
    const dg = (lerp(this.gainNow, this.gainTo, t1) - g0) / m;
    const h0 = lerp(this.hotNow, this.hotTo, t0);
    const h1 = lerp(this.hotNow, this.hotTo, t1);
    // ---- the drive in, its body, the grid current's sag, and the meter ----
    let env = this.env;
    let power = 0;
    let peak = 0;
    let sagMin = 1;
    let heard = false;
    const sag = lerp(SAG, SAG_HOT, h1);
    // the transformer's core (its lows only: smooth enough to need no more than the rate it's at)
    const fluxA = this.fluxA;
    const c0 = lerp(CORE, CORE_HOT, h0);
    const dc = (lerp(CORE, CORE_HOT, h1) - c0) / m;
    let fl = sl.flux;
    let fr = sr.flux;
    for (let i = 0; i < m; i++) {
      const g = g0 + dg * (i + 1);
      const xl = l[from + i] as number;
      const xr = r[from + i] as number;
      if (xl > 1e-6 || xl < -1e-6 || xr > 1e-6 || xr < -1e-6) heard = true;
      sl.body.run(xl * g);
      sr.body.run(xr * g);
      // its flux (a leaky integral of what's driven in) saturates, and what it gives is taken off the whole
      const core = c0 + dc * (i + 1);
      fl += fluxA * (sl.body.y - fl);
      fr += fluxA * (sr.body.y - fr);
      const ul = sl.body.y + hearthTanh(core * fl) / core - fl;
      const ur = sr.body.y + hearthTanh(core * fr) / core - fr;
      const lvl = Math.max(Math.abs(ul), Math.abs(ur));
      if (lvl > peak) peak = lvl;
      power += ul * ul + ur * ur;
      env += (lvl - env) * (lvl > env ? this.atk : this.rel);
      // grid current: the gain sags a little once the peaks pass the knee
      const k = env > SAG_FROM ? 1 / (1 + sag * (env - SAG_FROM)) : 1;
      if (k < sagMin) sagMin = k;
      sl.drv[i] = ul * k;
      sr.drv[i] = ur * k;
    }
    sl.flux = flush(fl);
    sr.flux = flush(fr);
    this.env = env < 1e-12 ? 0 : env;
    this.sag = sagMin;
    this.biasTo = BIAS1 + Math.min(0.2, 0.08 * this.env);
    this.vuPower += (power / (2 * m) - this.vuPower) * this.vuCoef * (m / 128);
    const ph = 20 * Math.log10(peak + 1e-12);
    if (ph > this.peakHeat) this.peakHeat = ph;
    // ---- through the valves, each side ----
    this.side(sl, l, from, m, live, h0, h1);
    this.side(sr, r, from, m, live, h0, h1);
    this.biasNow = this.biasTo;
    // ---- the gain taken back, centered, blended with the dry, its noise, and out ----
    const dcR = this.dcR;
    const L = HEARTH_LATENCY;
    const ring = this.takeRing;
    const k0 = lerp(this.takeNow, this.takeTo, t0);
    const dk = (lerp(this.takeNow, this.takeTo, t1) - k0) / m;
    const m0 = lerp(this.mixNow, this.mix, t0);
    const dmix = (lerp(this.mixNow, this.mix, t1) - m0) / m;
    const o0 = lerp(this.outputNow, this.output, t0);
    const dout = (lerp(this.outputNow, this.output, t1) - o0) / m;
    let at = this.at;
    const noisy = this.noise > 0;
    let awake = this.awake;
    const wake = 1 / (0.5 * this.host.sr);
    const hissAmp = noisy ? dbToGain(-84 + 1.2 * this.drive + 6 * this.hot) : 0;
    const humAmp = this.noise >= 2 ? dbToGain(-74 + 0.6 * this.drive) : 0;
    // its noise keeps on a second after the sound stops, then fades over half a second
    if (heard) this.heldFor = 0;
    else this.heldFor += m;
    const on = this.heldFor < this.host.sr;
    for (let i = 0; i < m; i++) {
      let take = k0 + dk * (i + 1);
      if (!live) {
        const back = ring[at] as number;
        ring[at] = take;
        take = back;
        at = at + 1 === L ? 0 : at + 1;
      }
      let nl = 0;
      let nr = 0;
      if (noisy) {
        awake = on ? Math.min(1, awake + wake) : Math.max(0, awake - wake);
        if (awake > 0) {
          const wl = this.white();
          const wr = this.white();
          sl.pink += 0.25 * (wl - sl.pink);
          sr.pink += 0.25 * (wr - sr.pink);
          let hum = 0;
          if (humAmp > 0) {
            // (a turning phasor: the mains' sine without a sine a sample)
            const c = this.humC * this.stepC - this.humS * this.stepS;
            this.humS = this.humS * this.stepC + this.humC * this.stepS;
            this.humC = c;
            const s = this.humS;
            // the mains, the rectifier's buzz at twice it (centered), and a little third
            hum = humAmp * (s + 0.6 * (Math.abs(s) - 2 / Math.PI) + 0.15 * s * (3 - 4 * s * s));
          }
          nl = awake * (hissAmp * (sl.pink + 0.3 * wl) + hum);
          nr = awake * (hissAmp * (sr.pink + 0.3 * wr) + hum);
        }
      }
      // centered (the valves' lean puts a little offset in what they add)
      const wl = (l[from + i] as number) * take;
      const wr = (r[from + i] as number) * take;
      const yl = wl - sl.dcX + dcR * sl.dcY;
      sl.dcX = wl;
      sl.dcY = yl;
      const yr = wr - sr.dcX + dcR * sr.dcY;
      sr.dcX = wr;
      sr.dcY = yr;
      const dl = sl.dry[i] as number;
      const dr = sr.dry[i] as number;
      const mx = m0 + dmix * (i + 1);
      const out = o0 + dout * (i + 1);
      l[from + i] = (dl + mx * (yl + nl - dl)) * out;
      r[from + i] = (dr + mx * (yr + nr - dr)) * out;
    }
    for (const s of this.sides) {
      if (Math.abs(s.dcY) < 1e-20) s.dcY = 0;
      if (Math.abs(s.pink) < 1e-20) s.pink = 0;
    }
    if (!noisy) awake = 0;
    // (the phasor kept on its circle)
    const len = Math.hypot(this.humC, this.humS);
    this.humC /= len;
    this.humS /= len;
    this.awake = awake;
    this.at = at;
    // how far the valves hold the level down: the sag, and the first stage's give at the peak
    const pk = peak * this.sag;
    const kept = pk > 1e-6 ? Math.abs(hearthStage1(pk)) / pk : 1;
    const blended = 1 - this.mix * (1 - this.sag * Math.min(1, kept));
    this.gr = blended < 1 ? Math.max(-40, 20 * Math.log10(blended)) : 0;
  }
  /**
   * One side through the valves: `s.drv` holds what's driven in (m frames), `x` the dry sound coming in
   * (from `from`). After, `x` holds the valves' sound and `s.dry` the dry, as late as it. `h0` … `h1`:
   * how Hot it is across the run.
   */
  private side(s: Side, x: Float32Array, from: number, m: number, live: boolean, h0: number, h1: number): void {
    const { drv, dry } = s;
    // the dry, through the very filters the valves' sound goes through (and nothing else)
    const dryUp = live ? s.quickDry : s.dryUp;
    const dryDown = live ? s.quickDryDown : s.dryDown;
    const twin = s.twin;
    for (let i = 0; i < m; i++) {
      dryUp.up(x[from + i] as number);
      const a = twin.run(dryUp.a);
      const b = twin.run(dryUp.b);
      dry[i] = dryDown.down(a, b);
    }
    // the valves: up to twice the rate, and each of those samples up twice again, through the
    // transformer, the first stage, the tone and the second stage, and back down
    const up = live ? s.quick : s.twice;
    const in4 = s.in4;
    const topA = this.topA;
    const p0 = lerp(PUSH2, PUSH2_HOT, h0);
    const dp = (lerp(PUSH2, PUSH2_HOT, h1) - p0) / m;
    // (the grid current's bias shift, gliding across the run from where it was)
    const bias0 = this.biasNow;
    const dBias = (this.biasTo - bias0) / m;
    const tanh0 = hearthTanh(bias0);
    const dTanh = (hearthTanh(this.biasTo) - tanh0) / m;
    const { b0: lb0, b1: lb1, b2: lb2, a1: la1, a2: la2 } = s.bass;
    const { b0: hb0, b1: hb1, b2: hb2, a1: ha1, a2: ha2 } = s.treble;
    let { top, b1, b2, t1, t2 } = s;
    for (let i = 0; i < m; i++) {
      up.up(drv[i] as number);
      const bias = bias0 + dBias * (i + 1);
      const tb = tanh0 + dTanh * (i + 1);
      const norm = 1 / (PUSH1 * (1 - tb * tb));
      const push = p0 + dp * (i + 1);
      const k2 = -1 / (push * SLOPE2);
      let first = 0;
      for (let k = 0; k < 2; k++) {
        in4.up(k === 0 ? up.a : up.b);
        let pair = 0;
        for (let j = 0; j < 2; j++) {
          // the iron's softened top
          top += topA * ((j === 0 ? in4.a : in4.b) - top);
          // the first stage
          let v = (hearthTanh(PUSH1 * top + bias) - tb) * norm;
          // the tone control between the stages
          const yb = lb0 * v + b1;
          b1 = lb1 * v - la1 * yb + b2;
          b2 = lb2 * v - la2 * yb;
          const yt = hb0 * yb + t1;
          t1 = hb1 * yb - ha1 * yt + t2;
          t2 = hb2 * yb - ha2 * yt;
          // the second stage (inverting, its lean the other way)
          v = (hearthTanh(BIAS2 - push * yt) - TB2) * k2;
          pair = j === 0 ? v : in4.down(pair, v);
        }
        if (k === 0) first = pair;
        else x[from + i] = up.down(first, pair);
      }
    }
    s.top = flush(top);
    s.b1 = flush(b1);
    s.b2 = flush(b2);
    s.t1 = flush(t1);
    s.t2 = flush(t2);
  }
  /** White noise, −1 … 1 (xorshift). */
  private white(): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 2147483648 - 1;
  }
  private rest(): void {
    for (const s of this.sides) s.reset();
    this.env = 0;
    this.biasNow = this.biasTo = BIAS1;
    this.vuPower = 0;
    this.awake = 0;
    this.heldFor = 0;
    this.gr = 0;
    this.scope[0] = -120;
    this.scope[1] = 0;
    this.scope[2] = -120;
    this.peakHeat = -120;
    this.resting = true;
  }
  reset(): void {
    this.rest();
    this.quiet = REST_AFTER;
    this.gainNow = this.gainTo = this.gain;
    this.hotNow = this.hotTo = this.hot;
    this.takeNow = this.takeTo = this.match(this.gain, this.hot);
    this.takeRing.fill(this.takeNow);
    this.at = 0;
    this.outputNow = this.output;
    this.mixNow = this.mix;
    this.bassAt = this.trebleAt = this.bodyAt = Number.NaN;
    this.tune(true);
  }
}
