/**
 * The stock audio plugins. Each one reads its parameters from the shared plugin table (so the
 * ranges match the knobs on screen) and processes a stereo block in place.
 */
import { paramValue } from '@holo/session';
import { Softener, StereoWidth, TapeWarmth, WowFlutter } from './character.ts';
import type { PreparedImpulse } from './convolver.ts';
import { Biquad, dbToGain } from './dsp.ts';
import { Lofi, Phaser, RotarySpeaker, Tremolo } from './modfx.ts';
import { ParametricEq } from './peq.ts';
import { PitchCorrection } from './pitchcorrect.ts';
import type { SamplerSpec } from './protocol.ts';
import { DrumReplacer } from './replacer.ts';
import { StringResonance } from './resonance.ts';
import { Shimmer } from './shimmer.ts';
import { SpaceDesigner } from './space.ts';

export interface Host {
  sr: number;
  /** A prepared impulse response by key (Space Designer's), once it has been handed over. */
  impulse(key: string): PreparedImpulse | undefined;
  /** Low Latency Mode: plugins that delay the sound (the limiter's look-ahead) don't, while it's on. */
  lowLatency: boolean;
  /** Seconds per quarter note at the playhead. */
  beatSeconds(): number;
  /** The song frame this block starts at (where the playhead stands, stopped). */
  songFrame(): number;
  /** The cycle, while it's on (song frames). */
  loopRange?(): { start: number; end: number } | null;
  /** Audio the song has loaded, by key (a clip's, or a plugin's data: a drift curve). */
  clip(key: string): Float32Array[] | undefined;
  /** The song's position in quarter notes at the block's start (a tremolo keeps to the beat by it). */
  beatAt?(): number;
  /** A pack instrument's samples by key (a Drum Replacer's kit), once they have been handed over. */
  sampler?(key: string): SamplerSpec | undefined;
}

export interface Effect {
  setParams(params: Record<string, number>, settings?: Record<string, string>): void;
  /**
   * One parameter has moved (a lane): only what it changes is worked out again, to the same numbers
   * as setParams with the whole. Plugins without it take the whole.
   */
  setParam?(id: string, params: Record<string, number>, settings?: Record<string, string>): void;
  /** Something it was waiting for (an impulse response, a kit's samples) may have arrived. */
  refresh?(): void;
  /** Panic: whatever it plays itself (a Drum Replacer's hits) stops at once. */
  silence?(): void;
  process(l: Float32Array, r: Float32Array, n: number): void;
  reset(): void;
  /** Gain reduction now, in dB (≤ 0), for meters. */
  gr: number;
  /** Frames the plugin delays its sound by (a look-ahead); the mixer delays every other path to match. */
  latency?: number;
}

/** Each of DELAY_DIVISIONS in quarter notes. */
export const DIVISION_BEATS = [2, 1, 1.5, 0.5, 0.75, 1 / 3, 0.25];

/** `n` frames of one block into another (no view made on the way). */
function copy(dst: Float32Array, src: Float32Array, n: number): void {
  for (let i = 0; i < n; i++) dst[i] = src[i] as number;
}

/**
 * A delay line with fractional (linear) reads: dsp.ts's DelayLine with its wraps as compares, not
 * remainders. It keeps the length it is asked for and runs its write index over it as the DelayLine
 * does: a fractional read's fraction comes from that index less the delay, and would come out other
 * with a longer line, so the samples read are the same.
 */
class Ring {
  /** What a read holds in `out` after peek() (left here: a call that returns a double allocates when it isn't inlined). */
  out = 0;
  private readonly buf: Float32Array;
  private readonly len: number;
  private w = 0;
  constructor(size: number) {
    this.len = Math.max(4, size);
    this.buf = new Float32Array(this.len);
  }
  write(x: number): void {
    this.buf[this.w] = x;
    const w = this.w + 1;
    this.w = w === this.len ? 0 : w;
  }
  /** `d` samples ago (≥ 1), into `out`. */
  peek(d: number): void {
    const len = this.len;
    const pos = this.w - d;
    const i = Math.floor(pos);
    const f = pos - i;
    let ia = i;
    let ib = i + 1;
    if (i > -len && i < len - 1) {
      // a delay within the line: the wrap is one add
      if (ia < 0) ia += len;
      if (ib < 0) ib += len;
    } else {
      ia = ((i % len) + len) % len;
      ib = (((i + 1) % len) + len) % len;
    }
    const a = this.buf[ia] as number;
    const b = this.buf[ib] as number;
    this.out = a + (b - a) * f;
  }
  /** Exact integer delay `d` samples ago (0 ≤ d ≤ len), matching `peek(d)` bit-for-bit. */
  peekInt(d: number): number {
    const len = this.len;
    let i = this.w - d;
    if (i < 0) {
      i += len;
      if (i < 0) i = ((i % len) + len) % len;
    } else if (i >= len) {
      i %= len;
    }
    return this.buf[i] as number;
  }
  clear(): void {
    this.buf.fill(0);
  }
}

class Eq implements Effect {
  gr = 0;
  private hp = [new Biquad(), new Biquad()];
  private lp = [new Biquad(), new Biquad()];
  private bands = [new Biquad(), new Biquad(), new Biquad(), new Biquad(), new Biquad()];
  private active = [false, false, false, false, false];
  private hpOn = false;
  private lpOn = false;
  private out = 1;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('eq', p, id);
    const sr = this.host.sr;
    this.hpOn = v('hpOn') >= 0.5;
    this.lpOn = v('lpOn') >= 0.5;
    for (const f of this.hp) f.set('highpass', v('hpFreq'), Math.SQRT1_2, 0, sr);
    for (const f of this.lp) f.set('lowpass', v('lpFreq'), Math.SQRT1_2, 0, sr);
    this.band(0, 'lowshelf', v('lsFreq'), Math.SQRT1_2, v('lsGain'));
    this.band(1, 'peak', v('b1Freq'), v('b1Q'), v('b1Gain'));
    this.band(2, 'peak', v('b2Freq'), v('b2Q'), v('b2Gain'));
    this.band(3, 'peak', v('b3Freq'), v('b3Q'), v('b3Gain'));
    this.band(4, 'highshelf', v('hsFreq'), Math.SQRT1_2, v('hsGain'));
    this.out = dbToGain(v('output'));
  }
  /** One setting moved: the filter it belongs to, from the same values setParams would give it. */
  setParam(id: string, p: Record<string, number>): void {
    const v = (x: string) => paramValue('eq', p, x);
    const sr = this.host.sr;
    switch (id) {
      case 'hpOn':
        this.hpOn = v('hpOn') >= 0.5;
        break;
      case 'lpOn':
        this.lpOn = v('lpOn') >= 0.5;
        break;
      case 'hpFreq':
        for (const f of this.hp) f.set('highpass', v('hpFreq'), Math.SQRT1_2, 0, sr);
        break;
      case 'lpFreq':
        for (const f of this.lp) f.set('lowpass', v('lpFreq'), Math.SQRT1_2, 0, sr);
        break;
      case 'lsFreq':
      case 'lsGain':
        this.band(0, 'lowshelf', v('lsFreq'), Math.SQRT1_2, v('lsGain'));
        break;
      case 'b1Freq':
      case 'b1Q':
      case 'b1Gain':
        this.band(1, 'peak', v('b1Freq'), v('b1Q'), v('b1Gain'));
        break;
      case 'b2Freq':
      case 'b2Q':
      case 'b2Gain':
        this.band(2, 'peak', v('b2Freq'), v('b2Q'), v('b2Gain'));
        break;
      case 'b3Freq':
      case 'b3Q':
      case 'b3Gain':
        this.band(3, 'peak', v('b3Freq'), v('b3Q'), v('b3Gain'));
        break;
      case 'hsFreq':
      case 'hsGain':
        this.band(4, 'highshelf', v('hsFreq'), Math.SQRT1_2, v('hsGain'));
        break;
      case 'output':
        this.out = dbToGain(v('output'));
        break;
      default:
        this.setParams(p);
    }
  }
  private band(i: number, kind: Parameters<Biquad['set']>[0], freq: number, q: number, gain: number): void {
    this.bands[i]?.set(kind, freq, q, gain, this.host.sr);
    this.active[i] = Math.abs(gain) > 0.01;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (this.hpOn) for (const f of this.hp) f.process(l, r, n);
    for (let i = 0; i < 5; i++) if (this.active[i]) this.bands[i]?.process(l, r, n);
    if (this.lpOn) for (const f of this.lp) f.process(l, r, n);
    if (this.out !== 1) {
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) * this.out;
        r[i] = (r[i] as number) * this.out;
      }
    }
  }
  reset(): void {
    for (const f of [...this.hp, ...this.lp, ...this.bands]) f.reset();
  }
}

/**
 * A feed-forward compressor. Its detector follows the peak in decibels (Log), or follows the peak's
 * amplitude and reads it in decibels after (Linear: Hallowed Lanterns' compressor, which lets go of a
 * note's tail more gently).
 */
class Compressor implements Effect {
  gr = 0;
  private env = -120;
  private linear = false;
  private amp = 0;
  private threshold = -18;
  private ratio = 3;
  private knee = 6;
  private slope = 1 / 3 - 1;
  private halfKnee = 3;
  private kneeLo = -21;
  private kneeHi = -15;
  private twoK = 12;
  private linKneeLo = Math.max(0, 10 ** (-21 / 20) * (1 - 1e-12) - 1e-9);
  private makeup = 1;
  private mix = 1;
  private att = 0;
  private rel = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  private updateCurve(): void {
    const t = this.threshold;
    const k = this.knee;
    const halfKnee = k / 2;
    this.slope = 1 / this.ratio - 1;
    this.halfKnee = halfKnee;
    this.kneeLo = t - halfKnee;
    this.kneeHi = t + halfKnee;
    this.twoK = 2 * k;
    // Slight safety margin (1e-12) guarantees 20 * log10(amp + 1e-9) <= kneeLo whenever amp <= linKneeLo.
    this.linKneeLo = Math.max(0, 10 ** (this.kneeLo / 20) * (1 - 1e-12) - 1e-9);
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('compressor', p, id);
    const sr = this.host.sr;
    this.threshold = v('threshold');
    this.ratio = v('ratio');
    this.knee = v('knee');
    this.updateCurve();
    this.makeup = dbToGain(v('makeup'));
    this.mix = v('mix') / 100;
    this.att = Math.exp(-1 / ((v('attack') / 1000) * sr));
    this.rel = Math.exp(-1 / ((v('release') / 1000) * sr));
    this.linear = v('detector') >= 0.5;
  }
  /** One setting moved: only recompute what it affects, matching setParams bit-for-bit. */
  setParam(id: string, p: Record<string, number>): void {
    const v = (x: string) => paramValue('compressor', p, x);
    const sr = this.host.sr;
    switch (id) {
      case 'threshold':
        this.threshold = v('threshold');
        this.updateCurve();
        break;
      case 'ratio':
        this.ratio = v('ratio');
        this.updateCurve();
        break;
      case 'knee':
        this.knee = v('knee');
        this.updateCurve();
        break;
      case 'makeup':
        this.makeup = dbToGain(v('makeup'));
        break;
      case 'mix':
        this.mix = v('mix') / 100;
        break;
      case 'attack':
        this.att = Math.exp(-1 / ((v('attack') / 1000) * sr));
        break;
      case 'release':
        this.rel = Math.exp(-1 / ((v('release') / 1000) * sr));
        break;
      case 'detector':
        this.linear = v('detector') >= 0.5;
        break;
      default:
        this.setParams(p);
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { threshold, slope, halfKnee, kneeLo, kneeHi, twoK, makeup, mix: wet, att, rel } = this;
    const dry = 1 - wet;
    let maxGr = 0;
    if (this.linear) {
      const linKneeLo = this.linKneeLo;
      let amp = this.amp;
      for (let i = 0; i < n; i++) {
        const a = l[i] as number;
        const b = r[i] as number;
        const peak = Math.max(Math.abs(a), Math.abs(b));
        const coef = peak > amp ? att : rel;
        amp = coef * amp + (1 - coef) * peak;
        // 1e-9 + 1e-26 === 1e-9 in Float64: bit-exact while eliminating subnormal stalls.
        if (amp < 1e-26) amp = 0;
        let g = makeup;
        if (amp > linKneeLo) {
          const env = 20 * Math.log10(amp + 1e-9);
          let gdb = 0;
          if (env > kneeLo) {
            if (env < kneeHi) {
              const d = env - threshold + halfKnee;
              gdb = (slope * (d * d)) / twoK;
            } else {
              gdb = slope * (env - threshold);
            }
          }
          if (gdb !== 0) {
            if (gdb < maxGr) maxGr = gdb;
            g = 10 ** (gdb / 20) * makeup;
          }
        }
        l[i] = a * dry + a * g * wet;
        r[i] = b * dry + b * g * wet;
      }
      this.amp = amp;
      if (n > 0) this.env = 20 * Math.log10(amp + 1e-9);
    } else {
      let env = this.env;
      for (let i = 0; i < n; i++) {
        const a = l[i] as number;
        const b = r[i] as number;
        const peak = Math.max(Math.abs(a), Math.abs(b));
        const x = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
        const coef = x > env ? att : rel;
        env = x + (env - x) * coef;
        let gdb = 0;
        if (env > kneeLo) {
          if (env < kneeHi) {
            const d = env - threshold + halfKnee;
            gdb = (slope * (d * d)) / twoK;
          } else {
            gdb = slope * (env - threshold);
          }
        }
        let g = makeup;
        if (gdb !== 0) {
          if (gdb < maxGr) maxGr = gdb;
          g = 10 ** (gdb / 20) * makeup;
        }
        l[i] = a * dry + a * g * wet;
        r[i] = b * dry + b * g * wet;
      }
      this.env = env;
    }
    this.gr = maxGr;
  }
  reset(): void {
    this.amp = 0;
    this.env = -120;
  }
}

class Gate implements Effect {
  gr = 0;
  private env = 0;
  private gain = 0;
  private hold = 0;
  private holdLeft = 0;
  private open = 0;
  private range = 0;
  private att = 0;
  private rel = 0;
  private follow = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('gate', p, id);
    const sr = this.host.sr;
    this.open = dbToGain(v('threshold'));
    this.range = dbToGain(v('range'));
    this.att = 1 - Math.exp(-1 / ((v('attack') / 1000) * sr));
    this.rel = 1 - Math.exp(-1 / ((v('release') / 1000) * sr));
    this.hold = Math.round((v('hold') / 1000) * sr);
    this.follow = Math.exp(-1 / (0.002 * sr));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { open, range, att, rel, hold, follow } = this;
    let { env, gain, holdLeft } = this;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const x = Math.max(Math.abs(a), Math.abs(b));
      env = Math.max(x, env * follow);
      let target = range;
      if (env >= open) {
        holdLeft = hold;
        target = 1;
      } else if (holdLeft > 0) {
        holdLeft--;
        target = 1;
      }
      gain += (target - gain) * (target > gain ? att : rel);
      l[i] = a * gain;
      r[i] = b * gain;
    }
    this.env = env;
    this.gain = gain;
    this.holdLeft = holdLeft;
    this.gr = gain > 1e-6 ? 20 * Math.log10(gain) : -90;
  }
  reset(): void {
    this.env = this.gain = 0;
  }
}

/** Look-ahead limiter: the gain needed over the next few milliseconds, reached smoothly in time. */
class Limiter implements Effect {
  gr = 0;
  private ceiling = 0.89;
  private input = 1;
  private look = 0;
  private dl = new Ring(1);
  private dr = new Ring(1);
  /** The gain each of the last `look` + 1 frames asks for, and the frames whose gain still counts (a monotonic queue): rings with a mask each. */
  private need = new Float32Array(1);
  private needMask = 0;
  private dq = new Int32Array(1);
  private dqMask = 0;
  private dqHead = 0;
  private dqTail = 0;
  private counter = 0;
  private gain = 1;
  private rel = 0;
  private att = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('limiter', p, id);
    const sr = this.host.sr;
    this.ceiling = dbToGain(v('ceiling'));
    this.input = dbToGain(v('gain'));
    const look = Math.max(1, Math.round((v('lookahead') / 1000) * sr));
    if (look !== this.look) {
      this.look = look;
      this.dl = new Ring(look + 2);
      this.dr = new Ring(look + 2);
      let size = 4;
      while (size < look + 2) size <<= 1;
      this.need = new Float32Array(size).fill(1);
      this.needMask = size - 1;
      this.dq = new Int32Array(size);
      this.dqMask = size - 1;
      this.dqHead = this.dqTail = 0;
      this.counter = 0;
    }
    this.rel = Math.exp(-1 / ((v('release') / 1000) * sr));
    this.att = Math.exp(-1 / (look / 3));
  }
  /** The look-ahead: the sound comes out this many frames late (none in Low Latency Mode). */
  get latency(): number {
    return this.host.lowLatency ? 0 : this.look - 1;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (this.host.lowLatency) {
      this.processNow(l, r, n);
      return;
    }
    // the window: this frame and the `look` before it
    const W = this.look + 1;
    const { need, needMask, dq, dqMask, dl, dr, input, att, rel, look } = this;
    const c = this.ceiling;
    let { dqHead, dqTail, gain } = this;
    let minG = 1;
    for (let i = 0; i < n; i++) {
      const a = (l[i] as number) * input;
      const b = (r[i] as number) * input;
      const peak = Math.max(Math.abs(a), Math.abs(b));
      const req = peak > c ? c / peak : 1;
      // sliding minimum of the required gain over the look-ahead window (monotonic queue)
      const idx = this.counter++;
      need[idx & needMask] = req;
      while (dqTail !== dqHead) {
        const last = dq[(dqTail - 1) & dqMask] as number;
        if ((need[last & needMask] as number) >= req && idx - last < W) dqTail = (dqTail - 1) & dqMask;
        else break;
      }
      dq[dqTail] = idx;
      dqTail = (dqTail + 1) & dqMask;
      while (idx - (dq[dqHead] as number) >= W) dqHead = (dqHead + 1) & dqMask;
      const target = need[(dq[dqHead] as number) & needMask] as number;
      gain = target < gain ? target + (gain - target) * att : target + (gain - target) * rel;
      if (gain < minG) minG = gain;
      dl.write(a);
      dr.write(b);
      const ya = dl.peekInt(look) * gain;
      const yb = dr.peekInt(look) * gain;
      l[i] = ya > c ? c : ya < -c ? -c : ya;
      r[i] = yb > c ? c : yb < -c ? -c : yb;
    }
    this.dqHead = dqHead;
    this.dqTail = dqTail;
    this.gain = gain;
    this.gr = 20 * Math.log10(Math.max(minG, 1e-6));
  }
  /** Low Latency Mode: no look-ahead, so nothing is delayed; the gain drops at once and recovers smoothly. */
  private processNow(l: Float32Array, r: Float32Array, n: number): void {
    let minG = 1;
    const c = this.ceiling;
    for (let i = 0; i < n; i++) {
      const a = (l[i] as number) * this.input;
      const b = (r[i] as number) * this.input;
      const peak = Math.max(Math.abs(a), Math.abs(b));
      const req = peak > c ? c / peak : 1;
      this.gain = req < this.gain ? req : req + (this.gain - req) * this.rel;
      if (this.gain < minG) minG = this.gain;
      const ya = a * this.gain;
      const yb = b * this.gain;
      l[i] = ya > c ? c : ya < -c ? -c : ya;
      r[i] = yb > c ? c : yb < -c ? -c : yb;
    }
    this.gr = 20 * Math.log10(Math.max(minG, 1e-6));
  }

  reset(): void {
    this.dl.clear();
    this.dr.clear();
    this.gain = 1;
  }
}

/** Eight delay lines mixed through a Hadamard matrix: a dense, smooth hall. */
class Reverb implements Effect {
  gr = 0;
  private static readonly BASE = [1031, 1327, 1523, 1811, 2053, 2371, 2633, 2963];
  private lines: Ring[];
  private lengths = new Float64Array(8);
  private gains = new Float64Array(8);
  private lp = new Float64Array(8);
  private damp = 0;
  private pre: Ring;
  private preL: Ring;
  private preSamples = 0;
  private inHp = new Biquad();
  private mix = 0.3;
  private width = 1;
  private scratchL = new Float32Array(256);
  private scratchR = new Float32Array(256);
  private lfo = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    const max = Math.ceil(host.sr * 0.25);
    this.lines = Reverb.BASE.map(() => new Ring(max));
    this.pre = new Ring(Math.ceil(host.sr * 0.26));
    this.preL = new Ring(Math.ceil(host.sr * 0.26));
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('reverb', p, id);
    const sr = this.host.sr;
    const size = 0.35 + (v('size') / 100) * 1.4;
    const decay = v('decay');
    for (let i = 0; i < 8; i++) {
      const len = ((Reverb.BASE[i] as number) * size * sr) / 44100;
      this.lengths[i] = len;
      this.gains[i] = 10 ** ((-3 * len) / (sr * decay));
    }
    this.damp = Math.exp((-2 * Math.PI * v('damping')) / sr);
    this.preSamples = Math.max(1, Math.round((v('predelay') / 1000) * sr));
    this.inHp.set('highpass', v('lowcut'), Math.SQRT1_2, 0, sr);
    this.mix = v('mix') / 100;
    this.width = v('width') / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (this.scratchL.length < n) {
      this.scratchL = new Float32Array(n);
      this.scratchR = new Float32Array(n);
    }
    const il = this.scratchL;
    const ir = this.scratchR;
    copy(il, l, n);
    copy(ir, r, n);
    this.inHp.process(il, ir, n);
    const { lines, lengths, gains, lp, damp, pre, preL, preSamples, mix, width } = this;
    const sr = this.host.sr;
    let lfo = this.lfo;
    const lfoInc = 0.7 / sr;
    const oneMinusDamp = 1 - damp;
    const oneMinusMix = 1 - mix;
    const s = 1 / Math.sqrt(8);
    const line0 = lines[0] as Ring;
    const line1 = lines[1] as Ring;
    const line2 = lines[2] as Ring;
    const line3 = lines[3] as Ring;
    const line4 = lines[4] as Ring;
    const line5 = lines[5] as Ring;
    const line6 = lines[6] as Ring;
    const line7 = lines[7] as Ring;
    const len0 = lengths[0] as number;
    const len1 = lengths[1] as number;
    const len2 = lengths[2] as number;
    const len3 = lengths[3] as number;
    const len4 = lengths[4] as number;
    const len5 = lengths[5] as number;
    const len6 = lengths[6] as number;
    const len7 = lengths[7] as number;
    const g0 = gains[0] as number;
    const g1 = gains[1] as number;
    const g2 = gains[2] as number;
    const g3 = gains[3] as number;
    const g4 = gains[4] as number;
    const g5 = gains[5] as number;
    const g6 = gains[6] as number;
    const g7 = gains[7] as number;
    let lp0 = lp[0] as number;
    let lp1 = lp[1] as number;
    let lp2 = lp[2] as number;
    let lp3 = lp[3] as number;
    let lp4 = lp[4] as number;
    let lp5 = lp[5] as number;
    let lp6 = lp[6] as number;
    let lp7 = lp[7] as number;
    for (let i = 0; i < n; i++) {
      pre.write(il[i] as number);
      preL.write(ir[i] as number);
      const inL = pre.peekInt(preSamples);
      const inR = preL.peekInt(preSamples);
      lfo += lfoInc;
      if (lfo > 1) lfo -= 1;
      const wob = Math.sin(lfo * 2 * Math.PI) * 6;
      // Modulated taps (0..1) and static fractional taps (2..7) with one-pole damping
      line0.peek(len0 + wob);
      lp0 = line0.out * oneMinusDamp + lp0 * damp;
      let x0 = lp0 * g0;
      line1.peek(len1 - wob);
      lp1 = line1.out * oneMinusDamp + lp1 * damp;
      let x1 = lp1 * g1;
      line2.peek(len2);
      lp2 = line2.out * oneMinusDamp + lp2 * damp;
      let x2 = lp2 * g2;
      line3.peek(len3);
      lp3 = line3.out * oneMinusDamp + lp3 * damp;
      let x3 = lp3 * g3;
      line4.peek(len4);
      lp4 = line4.out * oneMinusDamp + lp4 * damp;
      let x4 = lp4 * g4;
      line5.peek(len5);
      lp5 = line5.out * oneMinusDamp + lp5 * damp;
      let x5 = lp5 * g5;
      line6.peek(len6);
      lp6 = line6.out * oneMinusDamp + lp6 * damp;
      let x6 = lp6 * g6;
      line7.peek(len7);
      lp7 = line7.out * oneMinusDamp + lp7 * damp;
      let x7 = lp7 * g7;
      // Hadamard 8×8, unrolled in exact butterfly order
      let t = x0;
      x0 = t + x1;
      x1 = t - x1;
      t = x2;
      x2 = t + x3;
      x3 = t - x3;
      t = x4;
      x4 = t + x5;
      x5 = t - x5;
      t = x6;
      x6 = t + x7;
      x7 = t - x7;

      t = x0;
      x0 = t + x2;
      x2 = t - x2;
      t = x1;
      x1 = t + x3;
      x3 = t - x3;
      t = x4;
      x4 = t + x6;
      x6 = t - x6;
      t = x5;
      x5 = t + x7;
      x7 = t - x7;

      t = x0;
      x0 = t + x4;
      x4 = t - x4;
      t = x1;
      x1 = t + x5;
      x5 = t - x5;
      t = x2;
      x2 = t + x6;
      x6 = t - x6;
      t = x3;
      x3 = t + x7;
      x7 = t - x7;

      const inLHalf = inL * 0.5;
      const inRHalf = inR * 0.5;
      line0.write(x0 * s + inLHalf);
      line1.write(x1 * s + inRHalf);
      line2.write(x2 * s + inLHalf);
      line3.write(x3 * s + inRHalf);
      line4.write(x4 * s + inLHalf);
      line5.write(x5 * s + inRHalf);
      line6.write(x6 * s + inLHalf);
      line7.write(x7 * s + inRHalf);

      const wl = (lp0 + lp2 + lp4 + lp6) * 0.5;
      const wr = (lp1 + lp3 + lp5 + lp7) * 0.5;
      const mid = (wl + wr) * 0.5;
      const side = (wl - wr) * 0.5 * width;
      l[i] = (l[i] as number) * oneMinusMix + (mid + side) * mix;
      r[i] = (r[i] as number) * oneMinusMix + (mid - side) * mix;
    }
    lp[0] = lp0;
    lp[1] = lp1;
    lp[2] = lp2;
    lp[3] = lp3;
    lp[4] = lp4;
    lp[5] = lp5;
    lp[6] = lp6;
    lp[7] = lp7;
    this.lfo = lfo;
  }
  reset(): void {
    for (const line of this.lines) line.clear();
    this.lp.fill(0);
  }
}

class Delay implements Effect {
  gr = 0;
  private dl: Ring;
  private dr: Ring;
  private sync = false;
  private division = 0.5;
  private time = 0.375;
  private feedback = 0.35;
  private ping = false;
  private mix = 0.3;
  /** The feedback's filters: the coefficients, with their state kept here (they run a sample at a time). */
  private hpL = new Biquad();
  private lpL = new Biquad();
  private readonly z = new Float64Array(8);
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    this.dl = new Ring(Math.ceil(host.sr * 4.1));
    this.dr = new Ring(Math.ceil(host.sr * 4.1));
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('delay', p, id);
    this.hpL.set('highpass', v('lowcut'), Math.SQRT1_2, 0, this.host.sr);
    this.lpL.set('lowpass', v('highcut'), Math.SQRT1_2, 0, this.host.sr);
    this.sync = v('sync') >= 0.5;
    this.division = DIVISION_BEATS[Math.round(v('division'))] ?? 0.5;
    this.time = v('time') / 1000;
    this.feedback = v('feedback') / 100;
    this.ping = v('pingpong') >= 0.5;
    this.mix = v('mix') / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const sr = this.host.sr;
    const seconds = this.sync ? this.division * this.host.beatSeconds() : this.time;
    const d = Math.min(sr * 4, Math.max(1, seconds * sr));
    const { dl, dr, feedback, ping, mix, z } = this;
    const dryMix = 1 - mix * 0.5;
    const isInt = d === Math.floor(d);
    const { b0: hb0, b1: hb1, b2: hb2, a1: ha1, a2: ha2 } = this.hpL;
    const { b0: lb0, b1: lb1, b2: lb2, a1: la1, a2: la2 } = this.lpL;
    let h1l = z[0] as number;
    let h2l = z[1] as number;
    let h1r = z[2] as number;
    let h2r = z[3] as number;
    let p1l = z[4] as number;
    let p2l = z[5] as number;
    let p1r = z[6] as number;
    let p2r = z[7] as number;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      let yl: number;
      let yr: number;
      if (isInt) {
        yl = dl.peekInt(d);
        yr = dr.peekInt(d);
      } else {
        dl.peek(d);
        dr.peek(d);
        yl = dl.out;
        yr = dr.out;
      }
      // feedback, filtered each time round so repeats darken like tape: the two biquads (transposed
      // direct form II) each on one frame, as a filter takes a block of one, through single precision
      // between them, their state flushed of denormals after each frame
      let xl = Math.fround(yl);
      let xr = Math.fround(yr);
      let ol = hb0 * xl + h1l;
      h1l = hb1 * xl - ha1 * ol + h2l;
      h2l = hb2 * xl - ha2 * ol;
      let or = hb0 * xr + h1r;
      h1r = hb1 * xr - ha1 * or + h2r;
      h2r = hb2 * xr - ha2 * or;
      if (Math.abs(h1l) < 1e-20) h1l = 0;
      if (Math.abs(h2l) < 1e-20) h2l = 0;
      if (Math.abs(h1r) < 1e-20) h1r = 0;
      if (Math.abs(h2r) < 1e-20) h2r = 0;
      xl = Math.fround(ol);
      xr = Math.fround(or);
      ol = lb0 * xl + p1l;
      p1l = lb1 * xl - la1 * ol + p2l;
      p2l = lb2 * xl - la2 * ol;
      or = lb0 * xr + p1r;
      p1r = lb1 * xr - la1 * or + p2r;
      p2r = lb2 * xr - la2 * or;
      if (Math.abs(p1l) < 1e-20) p1l = 0;
      if (Math.abs(p2l) < 1e-20) p2l = 0;
      if (Math.abs(p1r) < 1e-20) p1r = 0;
      if (Math.abs(p2r) < 1e-20) p2r = 0;
      const fl = Math.fround(ol) * feedback;
      const fr = Math.fround(or) * feedback;
      if (ping) {
        dl.write((a + b) * 0.5 + fr);
        dr.write(fl);
      } else {
        dl.write(a + fl);
        dr.write(b + fr);
      }
      l[i] = a * dryMix + yl * mix;
      r[i] = b * dryMix + yr * mix;
    }
    z[0] = h1l;
    z[1] = h2l;
    z[2] = h1r;
    z[3] = h2r;
    z[4] = p1l;
    z[5] = p2l;
    z[6] = p1r;
    z[7] = p2r;
  }
  reset(): void {
    this.dl.clear();
    this.dr.clear();
    this.z.fill(0);
  }
}

class Chorus implements Effect {
  gr = 0;
  private dl: Ring;
  private dr: Ring;
  private phase = 0;
  private rate = 0.6;
  private depth = 0.4;
  private base = 12;
  private mix = 0.5;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    this.dl = new Ring(Math.ceil(host.sr * 0.06));
    this.dr = new Ring(Math.ceil(host.sr * 0.06));
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('chorus', p, id);
    this.rate = v('rate');
    this.depth = v('depth') / 100;
    this.base = v('delay');
    this.mix = v('mix') / 100;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const sr = this.host.sr;
    const baseS = (this.base / 1000) * sr;
    const depthS = baseS * 0.5 * this.depth;
    const { dl, dr, rate, mix } = this;
    let phase = this.phase;
    for (let i = 0; i < n; i++) {
      phase += rate / sr;
      if (phase >= 1) phase -= 1;
      const a = l[i] as number;
      const b = r[i] as number;
      dl.write(a);
      dr.write(b);
      dl.peek(baseS + depthS * Math.sin(2 * Math.PI * phase));
      dr.peek(baseS + depthS * Math.cos(2 * Math.PI * phase));
      const ml = dl.out;
      const mr = dr.out;
      l[i] = a * (1 - mix * 0.5) + ml * mix;
      r[i] = b * (1 - mix * 0.5) + mr * mix;
    }
    this.phase = phase;
  }
  reset(): void {
    this.dl.clear();
    this.dr.clear();
  }
}

class Saturator implements Effect {
  gr = 0;
  private drive = 2;
  private level = Math.min(1 / Math.tanh(2), 1 / 2 + 0.5);
  private out = 1;
  private mix = 1;
  private tone = new Biquad();
  private dry = new Float32Array(256);
  private dryR = new Float32Array(256);
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('saturator', p, id);
    const drive = dbToGain(v('drive'));
    this.drive = drive;
    const norm = 1 / Math.tanh(drive);
    this.level = Math.min(norm, 1 / drive + 0.5);
    this.out = dbToGain(v('output'));
    this.mix = v('mix') / 100;
    this.tone.set('lowpass', v('tone'), Math.SQRT1_2, 0, this.host.sr);
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const mix = this.mix;
    const out = this.out;
    const drive = this.drive;
    const level = this.level;
    if (mix !== 1) {
      if (this.dry.length < n) {
        this.dry = new Float32Array(n);
        this.dryR = new Float32Array(n);
      }
      copy(this.dry, l, n);
      copy(this.dryR, r, n);
    }
    // soft clipping, normalized so a quiet signal keeps its level
    for (let i = 0; i < n; i++) {
      l[i] = Math.tanh((l[i] as number) * drive) * level;
      r[i] = Math.tanh((r[i] as number) * drive) * level;
    }
    this.tone.process(l, r, n);
    if (mix === 1) {
      if (out !== 1) {
        for (let i = 0; i < n; i++) {
          l[i] = (l[i] as number) * out;
          r[i] = (r[i] as number) * out;
        }
      }
    } else {
      const dry = this.dry;
      const dryR = this.dryR;
      const dryMix = 1 - mix;
      for (let i = 0; i < n; i++) {
        l[i] = ((l[i] as number) * mix + (dry[i] as number) * dryMix) * out;
        r[i] = ((r[i] as number) * mix + (dryR[i] as number) * dryMix) * out;
      }
    }
  }
  reset(): void {
    this.tone.reset();
  }
}

export function createEffect(type: string, host: Host): Effect | null {
  switch (type) {
    case 'eq':
      return new Eq(host);
    case 'compressor':
      return new Compressor(host);
    case 'gate':
      return new Gate(host);
    case 'limiter':
      return new Limiter(host);
    case 'reverb':
      return new Reverb(host);
    case 'delay':
      return new Delay(host);
    case 'chorus':
      return new Chorus(host);
    case 'saturator':
      return new Saturator(host);
    case 'space':
      return new SpaceDesigner(host);
    case 'peq':
      return new ParametricEq(host);
    case 'softener':
      return new Softener(host);
    case 'width':
      return new StereoWidth(host);
    case 'tape':
      return new TapeWarmth(host);
    case 'wow':
      return new WowFlutter(host);
    case 'shimmer':
      return new Shimmer(host);
    case 'rotary':
      return new RotarySpeaker(host);
    case 'phaser':
      return new Phaser(host);
    case 'tremolo':
      return new Tremolo(host);
    case 'lofi':
      return new Lofi(host);
    case 'resonance':
      return new StringResonance(host);
    case 'replacer':
      return new DrumReplacer(host);
    case 'pitch':
      return new PitchCorrection(host);
    default:
      return null;
  }
}
