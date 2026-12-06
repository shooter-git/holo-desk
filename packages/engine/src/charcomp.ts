/**
 * Character Compressor: one compressor with six circuits, each its own way of hearing the level and
 * of moving the gain.
 *
 * - Clean: feed-forward. A detector that holds peaks (or averages the power, RMS) over about 150 ms,
 *   a gain computer with a quadratic knee, and the reduction eased in and out in decibels. Even and
 *   transparent.
 * - FET: feedback. It listens to its own output, so the harder it works the less it hears; the ratio
 *   comes from that loop (a reduction of ratio − 1 times the output's overshoot). Its gain cell runs
 *   out of range gently, near 20 dB of reduction. Fast and forward.
 * - VCA: feed-forward and even in decibels, with a quick detector, so attack and release are what
 *   shape it: punchy, the bus's glue.
 * - Opto: slow to grab and slower to let go after long, deep compression (the cell remembers): a
 *   wide knee and a release that stretches with how hard it has been working.
 * - Table: feed-forward through a gain table of 1024 steps over the level, read between its steps.
 *   The table comes from Ratio and Knee (unity up to the knee's start, then
 *   1 − (1 − (x/x₀)^−(1 − 1/ratio))^(1 + knee), up to full scale), or from a song's own curve
 *   (`settings.curve`: a gain in dB at each decibel of level, its last point Curve Top dB over the
 *   threshold, read in decibels between them). The detector holds peaks and lets them fall, or
 *   averages the power, over Detector Time (Off: the level as it comes, so the gain can follow the
 *   waveform); the gain itself is eased in linear terms, with a second release once the target is
 *   within a tenth of the gain at silence.
 * - Feedback: it hears its own output, the level over the threshold times the gain it gave the
 *   sample before. Its overshoot (with a cubic knee that meets the straight line at the same slope)
 *   charges an envelope at the attack's rate and lets it go multiplicatively at the release's (the
 *   second release while it is still over); the envelope drives a gain cell, exponential (even in
 *   decibels) or a power law, that bottoms out at its floor. Ratio sets the loop's gain so that,
 *   just over the threshold, the output rises 1 dB for every `ratio` dB in.
 *
 * After the circuit: make-up (or auto gain, which gives a full-scale signal back its level), a
 * limiter, an output stage that rounds peaks off (Soft, Hard) or clips them, and a parallel mix.
 * Table and Feedback have their limiter inside: it hears the level as make-up would bring it out
 * without the circuit, grabs at once, and lets go at the release's rate (Table: the eased gain
 * itself goes no higher than it allows). Times are stated as compressors state them: the time to
 * cover 90% of a step.
 */
import { paramValue } from '@holo/session';
import type { Effect, Host } from './fx.ts';

/** COMP_CIRCUITS' order (VCA, 2, is the plain feed-forward path with a quick detector). */
const CLEAN = 0;
const FET = 1;
const OPTO = 3;
const TABLE = 4;
const FEEDBACK = 5;

/** A one-pole's coefficient that covers 90% of a step in `ms` milliseconds. */
export function settle(ms: number, sr: number): number {
  return ms <= 0 ? 1 : 1 - Math.exp(-Math.LN10 / ((ms / 1000) * sr));
}

/** The most an FET circuit holds back (dB): its gain cell runs out of range there, gently. */
const FET_RANGE = 20;
/** The Hard output stage's x⁷ term: the curve is flat at full scale, at 7/6. */
const HARD = (6 / 7) ** 6 / 7;
/** The built-in limiter's knee (dB): it starts to hold back this far below its level, halved. */
const LIMIT_KNEE = 6;
/** dB per natural-log unit: 20 / ln 10. */
const DB = 20 / Math.LN10;
/** A Table circuit's steps over the level: entry STEPS is the top of its range. */
const STEPS = 1023;
/** Table: the second release takes over once the target gain is this share of the gain at silence, or more. */
const LIGHT = 0.9;
/** The inline limiter (Table, Feedback): its target is min(1/l, 1 − (1 − 1/(SOFT l))²), so it starts 4 dB under its level. */
const SOFT = 1.58;
/** Feedback's knee: the cubic (v − CUBE_LO)³ meets v − 1 at CUBE_HI with the same slope (1). */
const CUBE_LO = 1 - 2 / (3 * Math.sqrt(3));
const CUBE_HI = 1 + 1 / (3 * Math.sqrt(3));
/** The cubic's height at the threshold: Knee 0 lowers it by all of this, and the knee is hard. */
const CUBE_DROP = (1 - CUBE_LO) ** 3;
/** Cell Floor at its lowest: no floor. */
const NO_FLOOR = -60;
/** The most points a song's curve may have (1 dB apart). */
const CURVE_POINTS = 101;

/** Character Compressor's settings, worked out once (the engine's and the transfer curve's). */
export interface CompShape {
  circuit: number;
  threshold: number;
  ratio: number;
  /** The knee's width (dB): each circuit spreads the Knee setting over its own range (Table and Feedback: 0, theirs is in `table` and `drop`). */
  knee: number;
  /** Make-up in dB, with auto gain's share. */
  makeup: number;
  limiter: boolean;
  limit: number;
  saturation: number;
  mix: number;
  /** Table: the gain at each step of level (STEPS + 1 of them) and how many steps make a unit of level. */
  table?: Float64Array;
  perUnit?: number;
  /** Feedback: how far the overshoot drives the envelope, the knee's drop, the cell's power (0: exponential) and floor (linear, 0 for none). */
  loop?: number;
  drop?: number;
  power?: number;
  floor?: number;
}

/** A song's own Table curve: 2 to CURVE_POINTS gains in dB, comma or space separated; otherwise none. */
export function tableCurve(text: string | undefined): number[] | undefined {
  if (!text) return undefined;
  const points = text
    .split(/[\s,]+/)
    .filter((x) => x !== '')
    .map(Number);
  if (points.length < 2 || points.length > CURVE_POINTS || !points.every(Number.isFinite)) return undefined;
  return points.map((d) => Math.min(24, Math.max(-120, d)));
}

/** A Table from Ratio and Knee (k: Knee as a share), over the level up to full scale. */
function ratioTable(threshold: number, ratio: number, k: number): Float64Array {
  const t = new Float64Array(STEPS + 1).fill(1);
  if (ratio <= 1) return t;
  const lean = 1 - 1 / ratio;
  const start = Math.exp(threshold / DB) * (k > 0 ? lean / (k + 1) : 1);
  const i0 = start * STEPS;
  for (let i = Math.floor(i0) + 1; i <= STEPS; i++) {
    const p = (i / i0) ** lean;
    t[i] = 1 - (1 - 1 / p) ** (k + 1);
  }
  return t;
}

/** A Table from a song's curve: each step's level in dB under the top, read between the points' gains. */
function curveTable(points: number[]): Float64Array {
  const top = points.length - 1;
  const g = points.map((d) => Math.exp(d / DB));
  const t = new Float64Array(STEPS + 1);
  t[0] = g[0] as number;
  for (let i = 1; i <= STEPS; i++) {
    const x = Math.max(0, DB * Math.log(i / STEPS) + top);
    const lo = Math.floor(x);
    const hi = Math.min(Math.ceil(x), top);
    const f = x - lo;
    t[i] = (g[lo] as number) * (1 - f) + f * (g[hi] as number);
  }
  return t;
}

/** Feedback's overshoot for a level v (1 at the threshold), before Ratio's share. */
function overshoot(v: number, drop: number): number {
  let o = v > 1 ? v - 1 : 0;
  if (v > CUBE_LO && v <= CUBE_HI) {
    const u = v - CUBE_LO;
    const c = u * u * u - drop;
    if (c >= o) o = c;
  }
  return o;
}

/** Feedback's gain cell: unity at rest, falling toward its floor as the envelope grows. */
function cell(env: number, power: number, floor: number): number {
  if (env <= 0) return 1;
  return floor + (1 - floor) * (power > 0 ? (1 + env) ** -power : Math.exp(-env * Math.LN10));
}

/** The inline limiter's target for a level `lv` against its own (1 there). */
function limitTarget(lv: number): number {
  if (lv * SOFT < 1) return 1;
  const q = 1 - 1 / (SOFT * lv);
  const soft = 1 - q * q;
  return lv >= 1 && 1 / lv < soft ? 1 / lv : soft;
}

/** Table and Feedback: the circuit's gain for a steady level `x` (linear), its limiter left out. */
function circuitGain(s: CompShape, x: number): number {
  if (s.circuit === TABLE) {
    const t = s.table as Float64Array;
    const pos = x * (s.perUnit as number);
    if (!(pos < STEPS)) return t[STEPS] as number;
    const i = Math.floor(pos);
    return (t[i] as number) + ((t[i + 1] as number) - (t[i] as number)) * (pos - i);
  }
  // the gain its own output settles on: what the cell gives for the level that gain lets through
  // (one root: the cell's answer falls as the gain it hears through grows)
  const { loop = 0, drop = 0, power = 0, floor = 0 } = s;
  const k = x * Math.exp(-s.threshold / DB);
  let lo = floor;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const g = (lo + hi) / 2;
    if (cell(loop * overshoot(k * g, drop), power, floor) > g) lo = g;
    else hi = g;
  }
  return (lo + hi) / 2;
}

/** Table and Feedback: the steady gain for a level `x` (linear), with the limiter when it's on. */
function exactGain(s: CompShape, x: number): number {
  const g = circuitGain(s, x);
  if (!s.limiter) return g;
  const l = limitTarget(x * Math.exp((s.makeup - s.limit) / DB));
  return l < g ? l : g;
}

function exactShape(params: Record<string, number>, settings: Record<string, string> | undefined): CompShape {
  const v = (id: string) => paramValue('charcomp', params, id);
  const s: CompShape = {
    circuit: Math.round(v('circuit')),
    threshold: v('threshold'),
    ratio: v('ratio'),
    knee: 0,
    makeup: v('makeup'),
    limiter: v('limiter') >= 0.5,
    limit: v('limit'),
    saturation: Math.round(v('saturation')),
    mix: v('mix') / 100,
  };
  const k = v('knee') / 100;
  if (s.circuit === TABLE) {
    const curve = tableCurve(settings?.curve);
    s.table = curve ? curveTable(curve) : ratioTable(s.threshold, s.ratio, k);
    s.perUnit = curve ? STEPS * Math.exp(-(s.threshold + v('curveTop')) / DB) : STEPS;
  } else {
    const floor = v('cellFloor') <= NO_FLOOR ? 0 : Math.exp(v('cellFloor') / DB);
    const power = Math.round(v('cell')) === 1 ? v('cellPower') : 0;
    // the cell's fall at rest, as a share of its gain: Ratio's slope just over the threshold comes from it
    const fall = (1 - floor) * (power > 0 ? power : Math.LN10);
    s.loop = (s.ratio - 1) / fall;
    s.drop = (1 - k) * CUBE_DROP;
    s.power = power;
    s.floor = floor;
  }
  // auto gain: what the circuit takes from a full-scale level, given back
  if (v('autoGain') >= 0.5) s.makeup += Math.max(0, -DB * Math.log(circuitGain(s, 1)));
  return s;
}

export function compShape(params: Record<string, number>, settings?: Record<string, string>): CompShape {
  const v = (id: string) => paramValue('charcomp', params, id);
  const circuit = Math.round(v('circuit'));
  if (circuit === TABLE || circuit === FEEDBACK) return exactShape(params, settings);
  const k = v('knee') / 100;
  const knee = circuit === CLEAN ? 30 * k : circuit === OPTO ? 6 + 24 * k : 12 * k;
  const s: CompShape = {
    circuit,
    threshold: v('threshold'),
    ratio: v('ratio'),
    knee,
    makeup: v('makeup'),
    limiter: v('limiter') >= 0.5,
    limit: v('limit'),
    saturation: Math.round(v('saturation')),
    mix: v('mix') / 100,
  };
  // auto gain: what the circuit takes from a full-scale signal, given back
  if (v('autoGain') >= 0.5) s.makeup += reduction(s, 0);
  return s;
}

/** Decibels over the threshold, eased over a knee `w` dB wide (a quadratic join, half each side). */
function over(x: number, w: number): number {
  if (w <= 0) return x > 0 ? x : 0;
  const h = w / 2;
  if (x <= -h) return 0;
  if (x >= h) return x;
  const y = x + h;
  return (y * y) / (2 * w);
}

/**
 * The circuit's reduction (dB, ≥ 0) once its detector has settled on a steady level `x` dB (Table
 * and Feedback: with their limiter; a song's Table curve may also lift, below 0).
 */
export function reduction(s: CompShape, x: number): number {
  if (s.circuit === TABLE || s.circuit === FEEDBACK) return -DB * Math.log(exactGain(s, Math.exp(x / DB)));
  const { threshold: t, ratio: r, knee: w } = s;
  if (s.circuit !== FET) return over(x - t, w) * (1 - 1 / r);
  // feedback: the reduction it makes is the one its own output asks for (one root: what it asks
  // for falls as the reduction grows)
  let lo = 0;
  let hi = Math.max(0, x - t) + w + 1;
  for (let i = 0; i < 40; i++) {
    const gr = (lo + hi) / 2;
    const asked = FET_RANGE * Math.tanh(((r - 1) * over(x - gr - t, w)) / FET_RANGE);
    if (asked > gr) lo = gr;
    else hi = gr;
  }
  return (lo + hi) / 2;
}

/** The output stage on one sample (unity for small signals; full scale at most). */
function saturate(mode: number, x: number): number {
  if (mode === 1) {
    // a cubic that reaches full scale, flat, at +3.5 dB
    if (x >= 1.5) return 1;
    if (x <= -1.5) return -1;
    return x - (4 / 27) * x * x * x;
  }
  if (mode === 2) {
    // a seventh-order curve: straight for longer, then round quickly, full scale at 7/6
    if (x >= 7 / 6) return 1;
    if (x <= -7 / 6) return -1;
    const x2 = x * x;
    return x - HARD * x2 * x2 * x2 * x;
  }
  return x > 1 ? 1 : x < -1 ? -1 : x;
}

/** The limiter's gain for a level `x` dB against its own level `l`: none below its knee, the limit at and over it. */
function limitGain(x: number, l: number): number {
  const o = over(x - l, LIMIT_KNEE);
  return o > 0 ? Math.exp(-o / DB) : 1;
}

/**
 * The steady output level (dB) for each steady input level (dB): the circuit, make-up, the limiter,
 * the output stage and the mix, as the window draws them.
 */
export function compressorCurve(
  params: Record<string, number>,
  inputs: ArrayLike<number>,
  settings?: Record<string, string>,
): Float64Array {
  const s = compShape(params, settings);
  // (Table's and Feedback's limiter is inside their reduction)
  const limited = s.limiter && s.circuit !== TABLE && s.circuit !== FEEDBACK;
  const out = new Float64Array(inputs.length);
  for (let i = 0; i < inputs.length; i++) {
    const x = inputs[i] as number;
    let y = x - reduction(s, x) + s.makeup;
    if (limited) y += DB * Math.log(limitGain(y, s.limit));
    let a = Math.exp(y / DB);
    if (s.saturation > 0) a = Math.abs(saturate(s.saturation, a));
    const mixed = (1 - s.mix) * Math.exp(x / DB) + s.mix * a;
    out[i] = mixed > 1e-9 ? DB * Math.log(mixed) : -180;
  }
  return out;
}

export class CharacterCompressor implements Effect {
  gr = 0;
  private s: CompShape = compShape({});
  private rms = false;
  private att = 0;
  private rel = 0;
  /** Opto: its release once it has been working hard for a while. */
  private relSlow = 0;
  /** The detector's own time (how fast its held level falls, or its power average moves). */
  private det = 0;
  private memUp = 0;
  private memDown = 0;
  private limRel = 0;
  private makeupGain = 1;
  /** The detector's level (linear), its mean square, the reduction (dB), the gain last sample (FET hears through it), the limiter's gain. */
  private level = 0;
  private power = 0;
  private env = 0;
  private gain = 1;
  private mem = 0;
  private limG = 1;
  /** Table and Feedback: the second release, and the limiter's scale (level to its own; 0 with it off). */
  private rel2 = 0;
  private limScale = 0;
  /** Table: the eased gain and the detector (a held level, or a mean square). Feedback: the gain last sample, the envelope, the limiter's gain. */
  private tGain = 1;
  private tDet = 0;
  private fGain = 1;
  private fEnv = 0;
  private fLim = 1;
  /** Its side chain, when it listens to another strip (an FET then hears that, not its own output). */
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }
  setParams(p: Record<string, number>, settings?: Record<string, string>): void {
    const v = (id: string) => paramValue('charcomp', p, id);
    const sr = this.host.sr;
    const s = compShape(p, settings);
    this.s = s;
    this.makeupGain = Math.exp(s.makeup / DB);
    const attack = v('attack');
    const release = v('release');
    this.rms = v('detector') >= 0.5;
    if (s.circuit === TABLE || s.circuit === FEEDBACK) {
      this.att = settle(attack, sr);
      this.rel = settle(release, sr);
      const release2 = v('release2');
      this.rel2 = release2 > 0 ? settle(release2, sr) : this.rel;
      this.det = settle(v('detTime'), sr);
      this.limScale = s.limiter ? Math.exp(-s.limit / DB) * this.makeupGain : 0;
      return;
    }
    if (s.circuit === OPTO) {
      // the cell can't grab faster than a few milliseconds, and its release has two speeds
      this.att = settle(Math.max(5, attack), sr);
      this.rel = settle(release, sr);
      this.relSlow = settle(release * 8, sr);
      this.det = settle(30, sr);
      this.memUp = settle(1500, sr);
      this.memDown = settle(5000, sr);
    } else {
      this.att = settle(attack, sr);
      this.rel = settle(release, sr);
      this.relSlow = this.rel;
      this.det = settle(s.circuit === CLEAN ? 150 : 8, sr);
    }
    this.limRel = settle(release, sr);
  }
  /** Table: the level read through the table, the gain eased toward it, the limiter over it. */
  private processTable(l: Float32Array, r: Float32Array, n: number): void {
    const { saturation, mix } = this.s;
    const table = this.s.table as Float64Array;
    const perUnit = this.s.perUnit as number;
    const { att, rel, rel2, det, makeupGain, limScale, kl, kr } = this;
    const keyed = kl !== null && kr !== null;
    const rms = this.rms;
    const top = table[STEPS] as number;
    const light = LIGHT * (table[0] as number);
    let g = this.tGain;
    let d = this.tDet;
    let low = 1;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const own = Math.abs(a) > Math.abs(b) ? Math.abs(a) : Math.abs(b);
      let x = own;
      if (keyed) {
        const ka = Math.abs(kl[i] as number);
        const kb = Math.abs(kr[i] as number);
        x = ka > kb ? ka : kb;
      }
      const cap = limScale > 0 ? limitTarget(own * limScale) : 1;
      let lvl: number;
      if (rms) {
        d += (x * x - d) * det;
        lvl = d > 0 ? Math.sqrt(d) : 0;
      } else {
        // a held peak: up at once, down at the detector's pace
        if (x <= d) x = d + (x - d) * det;
        d = x;
        lvl = x;
      }
      const pos = lvl * perUnit;
      let want: number;
      if (pos < STEPS) {
        const k = Math.floor(pos);
        want = (table[k] as number) + ((table[k + 1] as number) - (table[k] as number)) * (pos - k);
      } else want = top;
      g += (want - g) * (want < g ? att : want >= light ? rel2 : rel);
      if (cap < g) g = cap;
      if (g < low) low = g;
      const m = g * makeupGain;
      let ya = a * m;
      let yb = b * m;
      if (saturation > 0) {
        ya = saturate(saturation, ya);
        yb = saturate(saturation, yb);
      }
      l[i] = mix >= 1 ? ya : a + (ya - a) * mix;
      r[i] = mix >= 1 ? yb : b + (yb - b) * mix;
    }
    this.tGain = g;
    this.tDet = d < 1e-30 ? 0 : d;
    this.gr = low < 1 ? DB * Math.log(low) : 0;
  }
  /** Feedback: its own output's overshoot charges the envelope, the envelope drives the cell. */
  private processFeedback(l: Float32Array, r: Float32Array, n: number): void {
    const { saturation, mix, threshold } = this.s;
    const { loop = 0, drop = 0, power = 0, floor = 0 } = this.s;
    const { att, makeupGain, limScale, rel, kl, kr } = this;
    const keyed = kl !== null && kr !== null;
    const thrInv = Math.exp(-threshold / DB);
    const keep = 1 - rel;
    const keepOver = 1 - this.rel2;
    let g = this.fGain;
    let env = this.fEnv;
    let lim = this.fLim;
    let low = 1;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const own = Math.abs(a) > Math.abs(b) ? Math.abs(a) : Math.abs(b);
      let x = own;
      if (keyed) {
        const ka = Math.abs(kl[i] as number);
        const kb = Math.abs(kr[i] as number);
        x = ka > kb ? ka : kb;
      }
      const o = overshoot(x * thrInv * g, drop) * loop;
      if (o > env) env += (o - env) * att;
      else env *= o > 0 ? keepOver : keep;
      g = cell(env, power, floor);
      let out = g;
      if (limScale > 0) {
        const cap = limitTarget(own * limScale);
        lim = cap < lim ? cap : lim + (cap - lim) * rel;
        if (lim < out) out = lim;
      }
      if (out < low) low = out;
      const m = out * makeupGain;
      let ya = a * m;
      let yb = b * m;
      if (saturation > 0) {
        ya = saturate(saturation, ya);
        yb = saturate(saturation, yb);
      }
      l[i] = mix >= 1 ? ya : a + (ya - a) * mix;
      r[i] = mix >= 1 ? yb : b + (yb - b) * mix;
    }
    this.fGain = g;
    // (an envelope this small leaves the cell at unity to the last bit)
    this.fEnv = env < 1e-18 ? 0 : env;
    this.fLim = lim;
    this.gr = low < 1 ? DB * Math.log(low) : 0;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const s = this.s;
    if (s.circuit === TABLE || s.circuit === FEEDBACK) {
      if (s.circuit === TABLE) this.processTable(l, r, n);
      else this.processFeedback(l, r, n);
      return;
    }
    const { circuit, threshold: t, knee: w, limiter, limit, saturation, mix } = s;
    const slope = circuit === FET ? s.ratio - 1 : 1 - 1 / s.ratio;
    const { att, rel, relSlow, det, makeupGain, memUp, memDown, limRel } = this;
    const rms = this.rms && circuit !== FET;
    // below these (linear) nothing is over the knee: no logarithm is needed to know it
    const quiet = Math.exp((t - w / 2) / DB);
    const limQuiet = Math.exp((limit - LIMIT_KNEE / 2) / DB);
    let { level, power, env, gain, mem, limG } = this;
    let most = 0;
    const { kl, kr } = this;
    const keyed = kl !== null && kr !== null;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      let peak: number;
      if (keyed) {
        const ka = Math.abs(kl[i] as number);
        const kb = Math.abs(kr[i] as number);
        peak = ka > kb ? ka : kb;
      } else {
        peak = Math.abs(a) > Math.abs(b) ? Math.abs(a) : Math.abs(b);
        // FET hears its own output
        if (circuit === FET) peak *= gain;
      }
      let lvl: number;
      if (rms || circuit === OPTO) {
        // (read as a sine's peak: a steady tone sits where the curve shows it in either detector)
        power += (2 * peak * peak - power) * det;
        lvl = Math.sqrt(power);
      } else if (circuit === FET) {
        lvl = peak;
      } else {
        level = peak > level ? peak : level + (peak - level) * det;
        lvl = level;
      }
      const want = lvl > quiet ? over(DB * Math.log(lvl) - t, w) * slope : 0;
      let c: number;
      if (want > env) c = att;
      else if (circuit === OPTO) c = rel + (relSlow - rel) * mem;
      else c = rel;
      env += (want - env) * c;
      if (circuit === OPTO) {
        const deep = env > 12 ? 1 : env / 12;
        mem += (deep - mem) * (deep > mem ? memUp : memDown);
      }
      const gr = env <= 0 ? 0 : circuit === FET ? FET_RANGE * Math.tanh(env / FET_RANGE) : env;
      gain = gr === 0 ? 1 : Math.exp(-gr / DB);
      const g = gain * makeupGain;
      let ya = a * g;
      let yb = b * g;
      let total = gr;
      if (limiter) {
        const lp = Math.abs(ya) > Math.abs(yb) ? Math.abs(ya) : Math.abs(yb);
        const need = lp > limQuiet ? limitGain(DB * Math.log(lp), limit) : 1;
        limG = need < limG ? need : limG + (need - limG) * limRel;
        // (let go all the way once it's within a hundred-thousandth of a decibel)
        if (limG > 0.999999) limG = 1;
        if (limG !== 1) {
          ya *= limG;
          yb *= limG;
          total -= DB * Math.log(limG);
        }
      }
      if (saturation > 0) {
        ya = saturate(saturation, ya);
        yb = saturate(saturation, yb);
      }
      if (total > most) most = total;
      l[i] = mix >= 1 ? ya : a + (ya - a) * mix;
      r[i] = mix >= 1 ? yb : b + (yb - b) * mix;
    }
    this.level = level;
    this.power = power < 1e-30 ? 0 : power;
    this.env = env < 1e-9 ? 0 : env;
    this.gain = gain;
    this.mem = mem;
    this.limG = limG;
    this.gr = -most;
  }
  reset(): void {
    this.level = this.power = this.env = this.mem = 0;
    this.gain = this.limG = 1;
    this.tDet = this.fEnv = 0;
    this.tGain = this.fGain = this.fLim = 1;
  }
}
