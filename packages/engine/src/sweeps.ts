/**
 * Filters that move: a flanger (a very short delay swept against the sound) and an auto filter (a
 * resonant filter moved by an LFO, by the sound's own level, or by another track's). Each reads its
 * settings from the shared plugin table and runs a stereo block in place, allocating nothing while
 * it plays.
 */
import { paramValue } from '@holo/session';
import { dbToGain, Noise } from './dsp.ts';
import { DIVISION_BEATS, type Effect, type Host } from './fx.ts';

const TAU = Math.PI * 2;
const DB = 20 / Math.LN10;

const toward = (seconds: number, sr: number): number => 1 - Math.exp(-1 / Math.max(1, seconds * sr));

/** A delay line a power of two long, read anywhere between its samples through four points (a sweep stays clean). */
class SweepLine {
  out = 0;
  private readonly buf: Float32Array;
  private readonly mask: number;
  private w = 0;
  constructor(min: number) {
    let size = 64;
    while (size < min + 8) size <<= 1;
    this.buf = new Float32Array(size);
    this.mask = size - 1;
  }
  write(x: number): void {
    this.buf[this.w] = x;
    this.w = (this.w + 1) & this.mask;
  }
  /** `d` frames before the last one written (≥ 1). */
  read(d: number): void {
    const pos = this.w - 1 - d;
    const i = Math.floor(pos);
    const t = pos - i;
    const { buf, mask } = this;
    const xm1 = buf[(i - 1) & mask] as number;
    const x0 = buf[i & mask] as number;
    const x1 = buf[(i + 1) & mask] as number;
    const x2 = buf[(i + 2) & mask] as number;
    const c = (x1 - xm1) * 0.5;
    const v = x0 - x1;
    const w = c + v;
    const a = w + v + (x2 - x0) * 0.5;
    this.out = ((a * t - (w + a)) * t + c) * t + x0;
  }
  clear(): void {
    this.buf.fill(0);
    this.w = 0;
  }
}

/**
 * Flanger: the sound against a copy of itself a few milliseconds late, the lateness swept slowly up
 * and down, so a comb of notches moves through it; Feedback sends the copy round again and sharpens
 * the comb into a pitch (a negative one hollows it). The sweep is even in pitch (as far below its
 * middle as above). Through-zero holds the dry sound back by the middle too, so the copy passes
 * through it and out the other side: the tape flange, where everything cancels for an instant.
 */
export class Flanger implements Effect {
  gr = 0;
  private rate = 0.25;
  private depth = 0.7;
  private center = 96;
  private feedback = 0.5;
  private stereo = 0.25;
  private zero = false;
  private dry = Math.SQRT1_2;
  private wet = Math.SQRT1_2;
  private phase = 0;
  private dl = Number.NaN;
  private dr = Number.NaN;
  private fbL = 0;
  private fbR = 0;
  private readonly l: SweepLine;
  private readonly r: SweepLine;
  private readonly dryL: SweepLine;
  private readonly dryR: SweepLine;
  private readonly damp: number;
  private readonly glide: number;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    const most = Math.ceil(0.045 * sr);
    this.l = new SweepLine(most);
    this.r = new SweepLine(most);
    this.dryL = new SweepLine(Math.ceil(0.011 * sr));
    this.dryR = new SweepLine(Math.ceil(0.011 * sr));
    this.damp = toward(1 / (TAU * 9000), sr);
    this.glide = toward(0.004, sr);
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('flanger', p, id);
    this.rate = v('rate');
    this.depth = v('depth') / 100;
    this.center = (v('delay') / 1000) * this.host.sr;
    this.feedback = v('feedback') / 100;
    this.stereo = v('stereo') / 360;
    this.zero = v('mode') >= 0.5;
    // (at equal power: half way, the sound is as loud as it went in, its comb as deep as it gets)
    const mix = v('mix') / 100;
    this.dry = Math.cos((mix * Math.PI) / 2);
    this.wet = Math.sin((mix * Math.PI) / 2);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { depth, center, feedback, stereo, zero, dry, wet, damp, glide } = this;
    const step = this.rate / this.host.sr;
    const top = 0.04 * this.host.sr;
    let { phase, dl, dr, fbL, fbR } = this;
    if (Number.isNaN(dl)) dl = dr = center;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      // each side's place in the sweep: -1 to 1
      const wl = Math.sin(TAU * phase);
      const wr = Math.sin(TAU * (phase + stereo));
      phase += step;
      if (phase >= 1) phase -= 1;
      // through zero: from no delay to twice the middle, in a line; else two octaves either way
      let tl = zero ? center * (1 + depth * wl) : center * 2 ** (2 * depth * wl);
      let tr = zero ? center * (1 + depth * wr) : center * 2 ** (2 * depth * wr);
      if (tl < 1) tl = 1;
      else if (tl > top) tl = top;
      if (tr < 1) tr = 1;
      else if (tr > top) tr = top;
      dl += (tl - dl) * glide;
      dr += (tr - dr) * glide;
      // what goes round again is kept under full scale and loses a little top each turn
      this.l.write(a + fbL * feedback);
      this.r.write(b + fbR * feedback);
      this.l.read(dl);
      const yl = this.l.out;
      this.r.read(dr);
      const yr = this.r.out;
      const sl = yl > 1.5 || yl < -1.5 ? Math.sign(yl) : yl - (yl * yl * yl) / 6.75;
      const sr = yr > 1.5 || yr < -1.5 ? Math.sign(yr) : yr - (yr * yr * yr) / 6.75;
      fbL += (sl - fbL) * damp;
      fbR += (sr - fbR) * damp;
      let da = a;
      let db = b;
      if (zero) {
        this.dryL.write(a);
        this.dryR.write(b);
        this.dryL.read(center);
        da = this.dryL.out;
        this.dryR.read(center);
        db = this.dryR.out;
      }
      l[i] = da * dry + yl * wet;
      r[i] = db * dry + yr * wet;
    }
    this.phase = phase;
    this.dl = dl;
    this.dr = dr;
    this.fbL = Math.abs(fbL) < 1e-20 ? 0 : fbL;
    this.fbR = Math.abs(fbR) < 1e-20 ? 0 : fbR;
  }
  reset(): void {
    this.l.clear();
    this.r.clear();
    this.dryL.clear();
    this.dryR.clear();
    this.fbL = this.fbR = 0;
    this.dl = this.dr = Number.NaN;
    this.phase = 0;
  }
}

/** Octaves a full LFO depth moves the cutoff each way, and a full envelope moves it. */
export const FILTER_LFO_OCTAVES = 4;
export const FILTER_ENV_OCTAVES = 6;
/** Frames between two settings of the filter (its cutoff glides in between). */
const FILTER_STEP = 8;

/** One side of the filter: two state-variable stages (the second only for the steeper slope). */
class FilterSide {
  private a1 = 0;
  private a2 = 0;
  private b1 = 0;
  private b2 = 0;
  /** One sample through: `g` the cutoff's tangent, `k1` and `k2` the stages' damping, by type. */
  run(x: number, g: number, k1: number, k2: number, type: number, steep: boolean): number {
    let y = this.stage(x, g, k1, type, false);
    if (steep) y = this.stage(y, g, k2, type, true);
    return y;
  }
  private stage(x: number, g: number, k: number, type: number, second: boolean): number {
    const ic1 = second ? this.b1 : this.a1;
    const ic2 = second ? this.b2 : this.a2;
    const c1 = 1 / (1 + g * (g + k));
    const c2 = g * c1;
    const c3 = g * c2;
    const v3 = x - ic2;
    const v1 = c1 * ic1 + c2 * v3;
    const v2 = ic2 + c2 * ic1 + c3 * v3;
    const n1 = 2 * v1 - ic1;
    const n2 = 2 * v2 - ic2;
    if (second) {
      this.b1 = n1;
      this.b2 = n2;
    } else {
      this.a1 = n1;
      this.a2 = n2;
    }
    // low, high, band (at unity where it peaks), notch
    return type === 0 ? v2 : type === 1 ? x - k * v1 - v2 : type === 2 ? k * v1 : x - k * v1;
  }
  flush(): void {
    if (Math.abs(this.a1) < 1e-20) this.a1 = 0;
    if (Math.abs(this.a2) < 1e-20) this.a2 = 0;
    if (Math.abs(this.b1) < 1e-20) this.b1 = 0;
    if (Math.abs(this.b2) < 1e-20) this.b2 = 0;
  }
  reset(): void {
    this.a1 = this.a2 = this.b1 = this.b2 = 0;
  }
}

/**
 * Auto Filter: a resonant filter (low, high, band or notch; 12 or 24 dB an octave) whose cutoff is
 * moved by an LFO (free or in time with the song, the two sides apart by Stereo) and by an envelope:
 * the level of the sound itself or, with a side chain, of another track (a pad that opens to the
 * kick, a bass that closes under it). Both move it in octaves, up or down. Drive pushes the sound
 * into the filter.
 *
 * Its window's readings (scope): the cutoff now on the left and the right (Hz), then the envelope (0–1).
 */
export class AutoFilter implements Effect {
  gr = 0;
  readonly scope = new Float32Array(3);
  private type = 0;
  private steep = true;
  private cutoff = 800;
  private k1 = 1;
  private k2 = Math.SQRT2;
  private drive = 1;
  private driveOut = 1;
  private lfoDepth = 0.5;
  private sync = false;
  private division = 0.5;
  private rate = 0.5;
  private shape = 0;
  private stereo = 0;
  private envDepth = 0;
  private att = 0;
  private rel = 0;
  private mix = 1;
  private phase = 0;
  private lastBeat = Number.NaN;
  private env = 0;
  /** The cutoff as it glides (as a pitch, octaves over 1 Hz) and each side's filter tangent. */
  private at = Number.NaN;
  private gl = Number.NaN;
  private gr2 = Number.NaN;
  /** Random's value this turn and last (it glides between them over a little of the turn). */
  private held = 0;
  private heldWas = 0;
  private readonly noise = new Noise(40507);
  private readonly left = new FilterSide();
  private readonly right = new FilterSide();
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
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('autofilter', p, id);
    const sr = this.host.sr;
    this.type = Math.round(v('type'));
    this.steep = v('slope') >= 0.5;
    this.cutoff = v('cutoff');
    // resonance: from no peak at all (Q 0.7) to a whistle (Q 24); the steeper slope's second stage stays flat
    const q = Math.SQRT1_2 * (24 / Math.SQRT1_2) ** (v('resonance') / 100);
    this.k1 = 1 / q;
    this.k2 = Math.SQRT2;
    const drive = dbToGain(v('drive'));
    this.drive = drive;
    // (what Drive adds is taken half back, and a resonant peak costs the rest of the sound some level,
    // so neither runs away with the meters)
    this.driveOut = (1 / Math.sqrt(drive)) * (Math.SQRT1_2 / q) ** 0.35;
    this.lfoDepth = (v('lfoDepth') / 100) * FILTER_LFO_OCTAVES;
    this.sync = v('sync') >= 0.5;
    this.division = DIVISION_BEATS[Math.round(v('division'))] ?? 0.5;
    this.rate = v('rate');
    this.shape = Math.round(v('shape'));
    this.stereo = v('stereo') / 360;
    this.envDepth = (v('envDepth') / 100) * FILTER_ENV_OCTAVES;
    this.att = toward(v('attack') / 1000, sr);
    this.rel = toward(v('release') / 1000, sr);
    this.mix = v('mix') / 100;
  }
  /** The LFO at a place in its turn, -1 to 1. */
  private wave(phase: number): number {
    const x = phase - Math.floor(phase);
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
      default: {
        // a new value each turn, reached over its first tenth
        const u = x < 0.1 ? x / 0.1 : 1;
        return this.heldWas + (this.held - this.heldWas) * u;
      }
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const sr = this.host.sr;
    const { type, steep, k1, k2, drive, driveOut, lfoDepth, envDepth, att, rel, mix, stereo } = this;
    const kl = this.kl ?? l;
    const kr = this.kr ?? r;
    let hz = this.rate;
    if (this.sync) {
      hz = 1 / Math.max(1e-3, this.division * this.host.beatSeconds());
      const beat = this.host.beatAt?.();
      if (beat !== undefined && beat !== this.lastBeat) {
        const turns = beat / this.division;
        this.phase = turns - Math.floor(turns);
      }
      this.lastBeat = beat ?? Number.NaN;
    }
    const step = hz / sr;
    const base = Math.log2(Math.max(10, this.cutoff));
    const lowest = Math.log2(16);
    const highest = Math.log2(Math.min(21000, sr * 0.45));
    let { phase, env, at, gl } = this;
    let g2 = this.gr2;
    if (Number.isNaN(at)) at = base;
    const driven = drive > 1.001;
    for (let from = 0; from < n; from += FILTER_STEP) {
      const to = Math.min(n, from + FILTER_STEP);
      // the envelope over this step, then where the cutoff is heading
      for (let i = from; i < to; i++) {
        const a = Math.abs(kl[i] as number);
        const b = Math.abs(kr[i] as number);
        const peak = a > b ? a : b;
        // (as a level between -48 dB and full scale, so a quiet note opens it a little and a loud one all the way)
        let x = peak > 0.004 ? 1 + (DB * Math.log(peak)) / 48 : 0;
        if (x > 1) x = 1;
        env += (x - env) * (x > env ? att : rel);
      }
      at += (base - at) * 0.2;
      const wl = this.wave(phase);
      const wr = stereo ? this.wave(phase + stereo) : wl;
      phase += step * (to - from);
      if (phase >= 1) {
        phase -= Math.floor(phase);
        this.heldWas = this.held;
        this.held = this.noise.next();
      }
      const pl = Math.min(highest, Math.max(lowest, at + lfoDepth * wl + envDepth * env));
      const pr = Math.min(highest, Math.max(lowest, at + lfoDepth * wr + envDepth * env));
      const fl = 2 ** pl;
      const fr = 2 ** pr;
      const tl = Math.tan((Math.PI * fl) / sr);
      const tr = Math.tan((Math.PI * fr) / sr);
      if (Number.isNaN(gl)) {
        gl = tl;
        g2 = tr;
      }
      const dl = (tl - gl) / (to - from);
      const dr = (tr - g2) / (to - from);
      for (let i = from; i < to; i++) {
        gl += dl;
        g2 += dr;
        const a = l[i] as number;
        const b = r[i] as number;
        const xa = (driven ? Math.tanh(a * drive) : a) * driveOut;
        const xb = (driven ? Math.tanh(b * drive) : b) * driveOut;
        const ya = this.left.run(xa, gl, k1, k2, type, steep);
        const yb = this.right.run(xb, g2, k1, k2, type, steep);
        l[i] = mix >= 1 ? ya : a + (ya - a) * mix;
        r[i] = mix >= 1 ? yb : b + (yb - b) * mix;
      }
      this.scope[0] = fl;
      this.scope[1] = fr;
    }
    this.left.flush();
    this.right.flush();
    this.phase = phase;
    this.env = env < 1e-9 ? 0 : env;
    this.at = at;
    this.gl = gl;
    this.gr2 = g2;
    this.scope[2] = env;
  }
  reset(): void {
    this.left.reset();
    this.right.reset();
    this.env = 0;
    this.at = this.gl = this.gr2 = Number.NaN;
    this.lastBeat = Number.NaN;
    this.phase = 0;
  }
}

/** An Auto Filter's response (dB) at each of `freqs`, with its cutoff at `cutoff`: for its window's curve. */
export function autoFilterResponse(
  type: number,
  steep: boolean,
  cutoff: number,
  resonance: number,
  freqs: ArrayLike<number>,
): Float64Array {
  const q = Math.SQRT1_2 * (24 / Math.SQRT1_2) ** (resonance / 100);
  const out = new Float64Array(freqs.length);
  // one analog state-variable stage at s = jw (w in units of the cutoff): |H|² by type
  const stage = (w: number, k: number): number => {
    const dr = 1 - w * w;
    const di = k * w;
    const den = dr * dr + di * di;
    if (type === 0) return 1 / den;
    if (type === 1) return (w * w * w * w) / den;
    if (type === 2) return (di * di) / den;
    return (dr * dr) / den;
  };
  for (let i = 0; i < freqs.length; i++) {
    const w = (freqs[i] as number) / cutoff;
    let m = stage(w, 1 / q);
    if (steep) m *= stage(w, Math.SQRT2);
    out[i] = 10 * Math.log10(m + 1e-30);
  }
  return out;
}
