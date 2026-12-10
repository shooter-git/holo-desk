/**
 * Expander Gate: a gate, an expander, an upward expander or a ducker, in six styles.
 *
 * Under the threshold the sound is turned down by Ratio for every dB it's under (Ratio at its top,
 * 100:1, is a gate), never by more than Range; Knee rounds the corner. It opens past the threshold and
 * closes a few dB under it (so a sound hovering there doesn't chatter), opens at Attack (in linear
 * terms, so a hit's front gets through), holds open for Hold, then closes at Release (even in dB).
 * Lookahead opens it that much early: the sound is held back 10 ms whenever it's on, whatever it's
 * set to (so the song's timing doesn't move as it's turned).
 *
 * Styles: Classic (quick and plain), Clean (opens and closes on smooth curves, for the least
 * flutter), Vocal (opens gently, a softer corner, for breaths), Guitar (closes the slower the more
 * slowly the sound dies, following a note's own decay), Upward (over the threshold the sound is turned
 * up, by a ratio from 1 to 2 to 1, never by more than Range or 12 dB), Ducking (the other way about:
 * turned down by Range while the key is over the threshold).
 *
 * It listens to its own sound or the side chain, through a low cut and a high cut (Audition plays
 * what it hears); both sides together (the louder leads), each on its own, or the middle and the side
 * on their own. Wet and Dry set the gated sound's level and how much of the sound as it was goes
 * with it; Delta plays only what it takes away.
 */
import { paramValue } from '@holo/session';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

const CLASSIC = 0;
const CLEAN = 1;
const VOCAL = 2;
const GUITAR = 3;
const UPWARD = 4;
const DUCKING = 5;
/** How far under the threshold it closes once open (dB). */
const HYSTERESIS = 4;
/** The sound is held back this long whenever Lookahead is on (ms). */
const LOOKAHEAD_MAX = 10;
/** Upward never lifts by more than this (dB). */
const UPWARD_MOST = 12;

/** The gain (dB, ≤ 0; ≥ 0 for Upward) for a level `x` (dB) against a threshold, by style, ratio, knee and range. */
export function expanderGain(
  x: number,
  threshold: number,
  ratio: number,
  knee: number,
  range: number,
  style: number,
): number {
  if (style === UPWARD) {
    // over the threshold, up: 1:1 at Ratio 1, 2:1 at 100
    const r = 1 + (ratio - 1) / 99;
    const over = x - threshold;
    const w = Math.max(knee, 1e-6);
    const k = over <= -w / 2 ? 0 : over >= w / 2 ? over : (over + w / 2) ** 2 / (2 * w);
    return Math.min(Math.min(range, UPWARD_MOST), k * (r - 1));
  }
  // under the threshold, down by (ratio − 1) a dB, the knee a quadratic, never past the range
  const under = threshold - x;
  const w = knee;
  let g: number;
  if (w > 0 && Math.abs(under) < w / 2) g = -((ratio - 1) * (under + w / 2) ** 2) / (2 * w);
  else g = under > 0 ? -(ratio - 1) * under : 0;
  return Math.max(-range, g);
}

export class ExpanderGate implements Effect {
  gr = 0;
  private readonly host: Host;
  private style = CLASSIC;
  private threshold = -40;
  private ratio = 100;
  private range = 60;
  private knee = 0;
  private attack = 0.001;
  private release = 0.15;
  private hold = 0;
  private look = 0;
  private lookOn = false;
  private channels = 0;
  private wet = 1;
  private dry = 0;
  private audition = false;
  private delta = false;
  private readonly lowCut = new Biquad();
  private readonly lowCut2 = new Biquad();
  private readonly highCut = new Biquad();
  private readonly highCut2 = new Biquad();
  private useLow = false;
  private useHigh = false;
  // per side: the gain now (linear), the hold left (frames), open or not, and the level's slope for Guitar
  private readonly g = [1, 1];
  private readonly holdLeft = [0, 0];
  private readonly open = [false, false];
  private readonly lastLevel = [-120, -120];
  private readonly env = [-120, -120];
  // the sound held back for lookahead, and the key held back by the rest
  private readonly delayL: Float32Array;
  private readonly delayR: Float32Array;
  private readonly keyDelayL: Float32Array;
  private readonly keyDelayR: Float32Array;
  private at = 0;
  /** A side's sample out (left here: a call that returns a double allocates when it isn't inlined), and the block's deepest gain. */
  private y = 0;
  private deepest = 0;
  private kl: Float32Array | null = null;
  private kr: Float32Array | null = null;
  private keyL = new Float32Array(128);
  private keyR = new Float32Array(128);
  constructor(host: Host) {
    this.host = host;
    const size = Math.ceil((LOOKAHEAD_MAX / 1000) * host.sr) + 1;
    this.delayL = new Float32Array(size);
    this.delayR = new Float32Array(size);
    this.keyDelayL = new Float32Array(size);
    this.keyDelayR = new Float32Array(size);
  }
  get latency(): number {
    return this.lookOn && !this.host.lowLatency ? Math.round((LOOKAHEAD_MAX / 1000) * this.host.sr) : 0;
  }
  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.kl = l;
    this.kr = r;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('expander', p, id);
    const sr = this.host.sr;
    this.style = Math.round(v('style'));
    this.threshold = v('threshold');
    this.ratio = v('ratio');
    this.range = v('range');
    // each style's own hand on the times and the corner
    const s = this.style;
    const minKnee = s === VOCAL ? 6 : s === GUITAR ? 4 : 0;
    this.knee = Math.max(v('knee'), minKnee);
    const attackMs = Math.max(v('attack'), s === VOCAL ? 2 : s === CLEAN ? 0.3 : 0.01);
    const releaseMs = v('release') * (s === GUITAR ? 1.5 : 1);
    // attack: the time to open (linear); release: dB a frame to close
    this.attack = 1 - Math.exp(-1 / ((attackMs / 1000) * sr));
    this.release = 60 / ((releaseMs / 1000) * sr);
    this.hold = Math.round((v('hold') / 1000) * sr);
    const lookMs = v('lookahead');
    this.lookOn = lookMs > 0;
    // the key is held back by what the lookahead doesn't use: it sees the sound `lookMs` early
    this.look = Math.round(((LOOKAHEAD_MAX - lookMs) / 1000) * sr);
    this.channels = Math.round(v('channels'));
    this.wet = dbToGain(v('wet'));
    const dry = v('dry');
    this.dry = dry <= -60 ? 0 : dbToGain(dry);
    this.audition = v('audition') >= 0.5;
    this.delta = v('delta') >= 0.5;
    const lc = v('scLow');
    const hc = v('scHigh');
    this.useLow = lc > 20.5;
    this.useHigh = hc < 19999;
    // 24 dB an octave each: two Butterworth sections
    if (this.useLow) {
      this.lowCut.set('highpass', lc, 0.5412, 0, sr);
      this.lowCut2.set('highpass', lc, 1.3066, 0, sr);
    }
    if (this.useHigh) {
      this.highCut.set('lowpass', hc, 0.5412, 0, sr);
      this.highCut2.set('lowpass', hc, 1.3066, 0, sr);
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.keyL.length < n) {
      this.keyL = new Float32Array(n);
      this.keyR = new Float32Array(n);
    }
    const kL = this.keyL;
    const kR = this.keyR;
    const keyed = this.kl !== null && this.kr !== null;
    for (let i = 0; i < n; i++) {
      kL[i] = keyed ? ((this.kl as Float32Array)[i] as number) : (l[i] as number);
      kR[i] = keyed ? ((this.kr as Float32Array)[i] as number) : (r[i] as number);
    }
    if (this.useLow) {
      this.lowCut.process(kL, kR, n);
      this.lowCut2.process(kL, kR, n);
    }
    if (this.useHigh) {
      this.highCut.process(kL, kR, n);
      this.highCut2.process(kL, kR, n);
    }
    if (this.audition) {
      for (let i = 0; i < n; i++) {
        l[i] = kL[i] as number;
        r[i] = kR[i] as number;
      }
      this.gr = 0;
      return;
    }
    const live = this.host.lowLatency;
    const lookOn = this.lookOn && !live;
    const size = this.delayL.length;
    const keyBack = this.look;
    const ms = this.channels === 2;
    const linked = this.channels === 0;
    this.deepest = 0;
    for (let i = 0; i < n; i++) {
      let a = l[i] as number;
      let b = r[i] as number;
      let ka = kL[i] as number;
      let kb = kR[i] as number;
      // lookahead: the sound held back 10 ms, the key held back by the rest
      if (lookOn) {
        const at = this.at;
        const out = (at + 1) % size;
        const keyAt = (at - keyBack + size) % size;
        this.delayL[at] = a;
        this.delayR[at] = b;
        this.keyDelayL[at] = ka;
        this.keyDelayR[at] = kb;
        a = this.delayL[out] as number;
        b = this.delayR[out] as number;
        ka = this.keyDelayL[keyAt] as number;
        kb = this.keyDelayR[keyAt] as number;
        this.at = out;
      }
      if (ms) {
        const m = (a + b) * 0.5;
        const s = (a - b) * 0.5;
        a = m;
        b = s;
        const km = (ka + kb) * 0.5;
        const ks = (ka - kb) * 0.5;
        ka = km;
        kb = ks;
      }
      const la = Math.abs(ka);
      const lb = Math.abs(kb);
      const both = la > lb ? la : lb;
      this.side(0, linked ? both : la, a);
      const ya = this.y;
      this.side(1, linked ? both : lb, b);
      const yb = this.y;
      let oa = ya;
      let ob = yb;
      if (ms) {
        const m = oa;
        const s = ob;
        oa = m + s;
        ob = m - s;
      }
      l[i] = oa;
      r[i] = ob;
    }
    this.gr = Math.max(-100, this.deepest);
  }

  /** One side's sample: its level heard, its gain moved, the sample out in `y`. */
  private side(c: number, levelLin: number, x: number): void {
    const { threshold, ratio, range, knee, style, attack, release, hold, wet, dry, delta } = this;
    const level = 20 * Math.log10(levelLin + 1e-12);
    // the level, peak-held (rises at once, falls 60 dB in 10 ms, so a waveform's zero crossings don't close it)
    const env = Math.max(level, (this.env[c] as number) - 6000 / this.host.sr);
    this.env[c] = env;
    // open past the threshold; closing only a few dB under it
    if (env >= threshold) {
      this.open[c] = true;
      this.holdLeft[c] = hold;
    } else if (env < threshold - HYSTERESIS) {
      if ((this.holdLeft[c] as number) > 0) this.holdLeft[c] = (this.holdLeft[c] as number) - 1;
      else this.open[c] = false;
    }
    const seen = this.open[c] ? Math.max(env, threshold) : env;
    let target: number;
    if (style === DUCKING) {
      // the gate the other way: down by the range while the key is over
      const gate = expanderGain(seen, threshold, ratio, knee, range, CLASSIC);
      target = -range - gate;
    } else target = expanderGain(seen, threshold, ratio, knee, range, style);
    const want = dbToGain(target);
    let g = this.g[c] as number;
    if (want > g) {
      // opening: linear, at the attack (Clean: on a smoother curve)
      g += (want - g) * (style === CLEAN ? attack * 0.7 : attack);
    } else if (want < g) {
      // closing: even in dB at the release (Guitar: slower while the sound dies slowly)
      let step = release;
      if (style === GUITAR) {
        const falling = Math.max(0, (this.lastLevel[c] as number) - level);
        step *= Math.min(1, 0.3 + falling * 50);
      }
      const db = 20 * Math.log10(g + 1e-12);
      g = Math.max(want, dbToGain(db - step));
    }
    this.lastLevel[c] = level;
    this.g[c] = g;
    this.y = delta ? x - x * g : x * g * wet + x * dry;
    const gdb = 20 * Math.log10(g + 1e-12);
    if (gdb < this.deepest) this.deepest = gdb;
  }
  reset(): void {
    this.g[0] = this.g[1] = 1;
    this.holdLeft[0] = this.holdLeft[1] = 0;
    this.open[0] = this.open[1] = false;
    this.env[0] = this.env[1] = -120;
    this.delayL.fill(0);
    this.delayR.fill(0);
    this.keyDelayL.fill(0);
    this.keyDelayR.fill(0);
    this.lowCut.reset();
    this.lowCut2.reset();
    this.highCut.reset();
    this.highCut2.reset();
    this.gr = 0;
  }
}
