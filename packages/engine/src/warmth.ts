/**
 * Console Warmth: the mixer's own analog color, on every track at once (and on the buses and Stereo
 * Out set to take it). Not a plugin anyone inserts: the song says how much (`Project.warmth`) and each
 * strip whether it takes it before its plugins, after them or not at all; the graph puts one of these
 * on each strip that does (compile.ts).
 *
 * - Drive, in steps either side of none: to the left tape, odd harmonics in a record and play-back
 *   pair of curves, so the highs bend first and soften while the lows and low middle fill out a
 *   little; to the right valves, the even harmonics on top of the odd, brighter and more forward.
 *   The harder a sound hits it the more it adds; a quiet sound passes almost as it came.
 * - Tone, in steps: darker or brighter harmonics. Not an EQ: it changes where the curve bites first
 *   (the highs sooner, or later) and the color of what it adds, so a quiet sound isn't changed at all.
 * - Its level stays: the curve's slope is 1 at the middle, so switching it on doesn't make anything
 *   louder (only the loudest peaks a little rounder), and a strip taken out of it doesn't jump.
 *
 * Twice the rate, as the colors are: late by 31 frames, which the mixer makes up; in Low Latency Mode
 * a quicker pair of filters with nothing late.
 */
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** Drive's steps either side of none, and Tone's. */
export const WARMTH_DRIVE_STEPS = 5;
export const WARMTH_TONE_STEPS = 3;
/** Valves' lean: where on its curve silence sits, so the curve isn't the same both ways (even harmonics). */
const LEAN = 0.2;
const LEAN_AT = Math.tanh(LEAN);
const LEAN_SLOPE = 1 - LEAN_AT * LEAN_AT;

/** How hard a sample is pushed into the curve at a drive step (1 is full scale). */
export function warmthPush(drive: number): number {
  const steps = Math.min(WARMTH_DRIVE_STEPS, Math.abs(Math.round(drive)));
  return steps === 0 ? 0 : 0.1 + 0.3 * steps;
}

/** The curve at a drive step (sign: tape or valves), slope 1 at the middle; the sample as it is at 0. */
export function warmthCurve(x: number, drive: number): number {
  const g = warmthPush(drive);
  if (g === 0) return x;
  if (drive < 0) return Math.tanh(g * x) / g;
  return (Math.tanh(g * x + LEAN) - LEAN_AT) / (LEAN_SLOPE * g);
}

/**
 * The record curve's lift of the highs into the curve (dB, at 3 kHz and up), taken back after it: the
 * more, the sooner the highs bend (darker). Tape lifts them a lot, valves little; Tone takes some away.
 */
export function warmthEmphasis(drive: number, tone: number): number {
  const t = Math.max(-WARMTH_TONE_STEPS, Math.min(WARMTH_TONE_STEPS, Math.round(tone)));
  return drive < 0 ? 6 - 2 * t : 2 - 1.5 * t;
}

/**
 * How loud each harmonic is (dB against the note) for a steady tone at a level (dBFS peak), through
 * the curve alone: 2nd to 7th. For the window's picture.
 */
export function warmthHarmonics(drive: number, peakDb: number): number[] {
  const N = 256;
  const a = dbToGain(peakDb);
  const y = new Float64Array(N);
  for (let i = 0; i < N; i++) y[i] = warmthCurve(a * Math.sin((2 * Math.PI * i) / N), drive);
  const level = (k: number) => {
    let c = 0;
    let s = 0;
    for (let i = 0; i < N; i++) {
      c += (y[i] as number) * Math.cos((2 * Math.PI * k * i) / N);
      s += (y[i] as number) * Math.sin((2 * Math.PI * k * i) / N);
    }
    return Math.hypot(c, s);
  };
  const one = level(1);
  return [2, 3, 4, 5, 6, 7].map((k) => 20 * Math.log10(level(k) / one + 1e-9));
}

/** Frames of silence after which a strip's warmth rests (its filters long settled). */
const REST_AFTER = 4096;

/** One side: its filters, its trip to twice the rate and back, and what came in, as late. */
class Side {
  readonly bump = new Biquad();
  readonly pre = new Biquad();
  readonly post = new Biquad();
  readonly tilt = new Biquad();
  readonly twice = new LinearTwice();
  readonly quick = new Twice();
  readonly quickDry = new Twice();
  readonly ring = new Float64Array(LINEAR_TWICE_LATENCY);
  dcX = 0;
  dcY = 0;
  reset(): void {
    this.bump.reset();
    this.pre.reset();
    this.post.reset();
    this.tilt.reset();
    this.twice.reset();
    this.quick.reset();
    this.quickDry.reset();
    this.ring.fill(0);
    this.dcX = 0;
    this.dcY = 0;
  }
}

/** A biquad's exact inverse (its zeros for poles): the record curve's play-back. */
function invert(from: Biquad, to: Biquad): void {
  const k = 1 / from.b0;
  to.b0 = k;
  to.b1 = from.a1 * k;
  to.b2 = from.a2 * k;
  to.a1 = from.b1 * k;
  to.a2 = from.b2 * k;
}

export class ConsoleWarmth implements Effect {
  gr = 0;
  private readonly host: Host;
  private drive = 0;
  private tone = 0;
  private bump = false;
  private tilted = false;
  private dcR = 0.999;
  private readonly sides = [new Side(), new Side()];
  private at = 0;
  /** The play-back curve waits for what went through the record curve before a change to come out. */
  private postIn = -1;
  private readonly nextPost = new Biquad();
  private quiet = 0;
  private resting = true;
  constructor(host: Host) {
    this.host = host;
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : LINEAR_TWICE_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const sr = this.host.sr;
    const drive = Math.max(-WARMTH_DRIVE_STEPS, Math.min(WARMTH_DRIVE_STEPS, Math.round(p.drive ?? 0)));
    const tone = Math.max(-WARMTH_TONE_STEPS, Math.min(WARMTH_TONE_STEPS, Math.round(p.tone ?? 0)));
    const first = this.postIn === -1 && this.resting;
    this.drive = drive;
    this.tone = tone;
    this.dcR = 1 - (2 * Math.PI * 5) / sr;
    const steps = Math.abs(drive);
    // tape's low end fills out a little (up to 1 dB around 90 Hz): the one change a quiet sound hears
    this.bump = drive < 0;
    // Tone colors what's added: brighter harmonics, or darker (1.5 dB a step, from 2.5 kHz up)
    this.tilted = tone !== 0;
    const emphasis = warmthEmphasis(drive, tone);
    for (const s of this.sides) {
      if (this.bump) s.bump.set('peak', 90, 0.8, 0.2 * steps, sr);
      s.pre.set('highshelf', 3000, 0.6, emphasis, sr);
      if (this.tilted) s.tilt.set('highshelf', 2500, 0.6, 1.5 * tone, sr);
    }
    const ref = this.sides[0] as Side;
    if (first || this.host.lowLatency) {
      for (const s of this.sides) invert(ref.pre, s.post);
      this.postIn = -1;
    } else {
      // (what's in flight went through the old record curve: the new play-back takes over once it's out)
      invert(ref.pre, this.nextPost);
      this.postIn = LINEAR_TWICE_LATENCY;
    }
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0 || this.drive === 0) return;
    // at rest through a long silence: nothing in, nothing out, and nothing worked out
    let loud = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(l[i] as number) + Math.abs(r[i] as number);
      if (a > loud) loud = a;
    }
    if (loud < 1e-9) {
      this.quiet += n;
      if (this.quiet >= REST_AFTER) {
        if (!this.resting) {
          for (const s of this.sides) s.reset();
          this.at = 0;
          this.resting = true;
        }
        l.fill(0, 0, n);
        r.fill(0, 0, n);
        return;
      }
    } else this.quiet = 0;
    this.resting = false;
    this.side(this.sides[0] as Side, l, n, this.at);
    this.at = this.side(this.sides[1] as Side, r, n, this.at);
  }
  /** One side through, in place; where its ring has got to after. */
  private side(s: Side, x: Float32Array, n: number, from: number): number {
    const live = this.host.lowLatency;
    const L = LINEAR_TWICE_LATENCY;
    const { drive, bump, tilted, dcR } = this;
    const g = warmthPush(drive);
    const tape = drive < 0;
    let at = from;
    let postIn = this.postIn;
    for (let i = 0; i < n; i++) {
      let v = x[i] as number;
      if (bump) {
        s.bump.run(v);
        v = s.bump.y;
      }
      s.pre.run(v);
      const p = s.pre.y;
      // the curve at twice the rate; what went in, as late, to take its added part from
      let wet: number;
      let dry: number;
      if (live) {
        s.quick.up(p);
        wet = s.quick.down(this.bend(s.quick.a, g, tape), this.bend(s.quick.b, g, tape));
        s.quickDry.up(p);
        dry = s.quickDry.down(s.quickDry.a, s.quickDry.b);
      } else {
        s.twice.up(p);
        wet = s.twice.down(this.bend(s.twice.a, g, tape), this.bend(s.twice.b, g, tape));
        dry = s.ring[at] as number;
        s.ring[at] = p;
        at = at + 1 === L ? 0 : at + 1;
      }
      // what the curve added: without the valves' DC, in Tone's color
      let added = wet - dry;
      if (!tape) {
        const y = added - s.dcX + dcR * s.dcY;
        s.dcX = added;
        s.dcY = Math.abs(y) < 1e-20 ? 0 : y;
        added = y;
      }
      if (tilted) {
        s.tilt.run(added);
        added = s.tilt.y;
      }
      // the play-back curve: the record curve undone (the new one once what went through the old is out)
      if (postIn > 0 && --postIn === 0) {
        const q = this.nextPost;
        s.post.b0 = q.b0;
        s.post.b1 = q.b1;
        s.post.b2 = q.b2;
        s.post.a1 = q.a1;
        s.post.a2 = q.a2;
      }
      s.post.run(dry + added);
      x[i] = s.post.y;
    }
    // (both sides count the same frames down: the second leaves it where it ends)
    if (s === this.sides[1]) this.postIn = postIn <= 0 ? -1 : postIn;
    return at;
  }
  private bend(x: number, g: number, tape: boolean): number {
    if (tape) return Math.tanh(g * x) / g;
    return (Math.tanh(g * x + LEAN) - LEAN_AT) / (LEAN_SLOPE * g);
  }
  reset(): void {
    for (const s of this.sides) s.reset();
    this.at = 0;
    this.quiet = 0;
    this.resting = true;
    const ref = this.sides[0] as Side;
    for (const s of this.sides) invert(ref.pre, s.post);
    this.postIn = -1;
  }
}
