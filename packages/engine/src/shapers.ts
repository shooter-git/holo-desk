/**
 * Level and shape: a transient shaper (more or less of a sound's attack and of its sustain,
 * whatever its level), and a gain utility (level, polarity, mono, the sides swapped). Each reads its
 * settings from the shared plugin table and runs a stereo block in place, allocating nothing while
 * it plays.
 */
import { paramValue } from '@holo/session';
import { dbToGain, Smooth } from './dsp.ts';
import type { Effect, Host } from './fx.ts';

const DB = 20 / Math.LN10;
const FLOOR = 1e-6;
const FLOOR_DB = -120;

const toward = (ms: number, sr: number): number => 1 - Math.exp(-1 / Math.max(1, (ms / 1000) * sr));

/** The most a full turn of Attack or Sustain adds or takes off (dB), for a hit that stands 12 dB clear. */
const ATTACK_DB = 15;
const SUSTAIN_DB = 18;

/**
 * Transient Shaper. Two followers read the sound's level in decibels: one that rises at once and one
 * that takes its time. While a hit is rising the first is ahead of the second, and that gap is the
 * attack: Attack turns the sound up (or down) by it. Two more read the level falling, one fast and
 * one slow: once the hit is over the slow one is still up, and that gap is the sustain. Since
 * everything is a difference between levels, it does the same to a quiet hit as to a loud one: no
 * threshold to set.
 *
 * Its window's readings (scope): the gain now (dB), the attack it sees (0–1), the sustain it sees (0–1).
 */
export class TransientShaper implements Effect {
  gr = 0;
  readonly scope = new Float32Array(3);
  private attack = 0;
  private sustain = 0;
  private out = 1;
  private mix = 1;
  private clip = false;
  private fastUp = 0;
  private slowUp = 0;
  private fall = 0;
  private fastDown = 0;
  private slowDown = 0;
  private smooth = 0;
  /** The followers (dB): quick and slow to rise, quick and slow to fall; and the gain (dB). */
  private eQuick = FLOOR_DB;
  private eSlow = FLOOR_DB;
  private eShort = FLOOR_DB;
  private eLong = FLOOR_DB;
  private g = 0;
  /** The sound's peak, held between a wave's crests (so a steady note reads as steady, not as a row of hits). */
  private held = 0;
  private let = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('transient', p, id);
    const sr = this.host.sr;
    this.attack = (v('attack') / 100) * ATTACK_DB;
    this.sustain = (v('sustain') / 100) * SUSTAIN_DB;
    this.out = dbToGain(v('output'));
    this.mix = v('mix') / 100;
    this.clip = v('clip') >= 0.5;
    const time = v('time');
    this.fastUp = toward(0.3, sr);
    this.slowUp = toward(time, sr);
    this.fall = toward(time * 6, sr);
    this.fastDown = toward(time * 2.5, sr);
    this.slowDown = toward(time * 22, sr);
    this.smooth = toward(1, sr);
    this.let = Math.exp(-1 / (0.012 * sr));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { attack, sustain, out, mix, clip, fastUp, slowUp, fall, fastDown, slowDown, smooth } = this;
    let { eQuick, eSlow, eShort, eLong, g, held } = this;
    const letGo = this.let;
    let low = 0;
    let high = 0;
    let seenA = 0;
    let seenS = 0;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      const peak = Math.abs(a) > Math.abs(b) ? Math.abs(a) : Math.abs(b);
      held = peak > held ? peak : held * letGo;
      const x = held > FLOOR ? DB * Math.log(held) : FLOOR_DB;
      // the attack: quick to rise against slow to rise (both fall together)
      eQuick += (x - eQuick) * (x > eQuick ? fastUp : fall);
      eSlow += (x - eSlow) * (x > eSlow ? slowUp : fall);
      // the sustain: slow to fall against quick to fall (both rise at once)
      eShort = x > eShort ? x : eShort + (x - eShort) * fastDown;
      eLong = x > eLong ? x : eLong + (x - eLong) * slowDown;
      // (the first half decibel of either gap is a steady sound's own ripple: not a hit)
      let da = (eQuick - eSlow - 0.5) / 12;
      if (da < 0) da = 0;
      else if (da > 1) da = 1;
      let ds = (eLong - eShort - 0.5) / 12;
      if (ds < 0) ds = 0;
      else if (ds > 1) ds = 1;
      // (nothing is shaped out of silence: a tail's last whisper isn't lifted into noise)
      if (eLong < -84) ds *= eLong < -96 ? 0 : (eLong + 96) / 12;
      if (da > seenA) seenA = da;
      if (ds > seenS) seenS = ds;
      const want = attack * da + sustain * ds;
      g += (want - g) * smooth;
      if (g < low) low = g;
      if (g > high) high = g;
      const gain = Math.exp(g / DB) * out;
      let ya = a * gain;
      let yb = b * gain;
      if (clip) {
        // a soft ceiling just under full scale, for the peaks a lifted attack makes
        ya = ya > 0.7 || ya < -0.7 ? Math.sign(ya) * (0.7 + 0.29 * Math.tanh((Math.abs(ya) - 0.7) / 0.29)) : ya;
        yb = yb > 0.7 || yb < -0.7 ? Math.sign(yb) * (0.7 + 0.29 * Math.tanh((Math.abs(yb) - 0.7) / 0.29)) : yb;
      }
      l[i] = mix >= 1 ? ya : a + (ya - a) * mix;
      r[i] = mix >= 1 ? yb : b + (yb - b) * mix;
    }
    this.eQuick = eQuick;
    this.eSlow = eSlow;
    this.eShort = eShort;
    this.eLong = eLong;
    this.held = held < 1e-12 ? 0 : held;
    this.g = Math.abs(g) < 1e-9 ? 0 : g;
    this.gr = low;
    this.scope[0] = high > -low ? high : low;
    this.scope[1] = seenA;
    this.scope[2] = seenS;
  }
  reset(): void {
    this.eQuick = this.eSlow = this.eShort = this.eLong = FLOOR_DB;
    this.g = 0;
    this.held = 0;
    this.scope.fill(0);
  }
}

/**
 * Gain: a level (moved smoothly, so a lane on it doesn't zip), each side's polarity, and what
 * becomes of the two sides: as they are, summed to mono, the left or the right alone on both,
 * swapped, or only what differs between them (Side). A DC filter takes out
 * an offset (a very low cut, at 5 Hz).
 */
export class Gain implements Effect {
  gr = 0;
  private readonly gain: Smooth;
  private mode = 0;
  private invL = 1;
  private invR = 1;
  private dc = false;
  private readonly dcCoef: number;
  private xl = 0;
  private yl = 0;
  private xr = 0;
  private yr = 0;
  constructor(host: Host) {
    this.gain = new Smooth(1, host.sr);
    this.dcCoef = Math.exp((-2 * Math.PI * 5) / host.sr);
  }
  settle(): void {
    this.gain.set(this.gain.target, true);
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('gain', p, id);
    this.gain.set(dbToGain(v('gain')));
    this.mode = Math.round(v('mode'));
    this.invL = v('invL') >= 0.5 ? -1 : 1;
    this.invR = v('invR') >= 0.5 ? -1 : 1;
    this.dc = v('dc') >= 0.5;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const { gain, mode, invL, invR, dc, dcCoef } = this;
    let { xl, yl, xr, yr } = this;
    for (let i = 0; i < n; i++) {
      gain.step();
      const g = gain.value;
      let a = (l[i] as number) * invL;
      let b = (r[i] as number) * invR;
      switch (mode) {
        case 1: {
          const m = (a + b) * 0.5;
          a = m;
          b = m;
          break;
        }
        case 2:
          b = a;
          break;
        case 3:
          a = b;
          break;
        case 4: {
          const t = a;
          a = b;
          b = t;
          break;
        }
        case 5: {
          const s = (a - b) * 0.5;
          a = s;
          b = -s;
          break;
        }
      }
      if (dc) {
        yl = a - xl + dcCoef * yl;
        xl = a;
        a = yl;
        yr = b - xr + dcCoef * yr;
        xr = b;
        b = yr;
      }
      l[i] = a * g;
      r[i] = b * g;
    }
    this.xl = xl;
    this.xr = xr;
    this.yl = Math.abs(yl) < 1e-20 ? 0 : yl;
    this.yr = Math.abs(yr) < 1e-20 ? 0 : yr;
  }
  reset(): void {
    this.xl = this.yl = this.xr = this.yr = 0;
  }
}
