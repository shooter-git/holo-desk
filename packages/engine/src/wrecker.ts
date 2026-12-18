/**
 * Level Wrecker: the automatic level control of an old public-address mic preamp, pushed past what it
 * was meant for. Those preamps held a speaker's voice steady with a detector (a rectifier charging a
 * capacitor in a few hundred microseconds) and a gain element the capacitor's voltage turned down;
 * the capacitor drained through a resistor, so between words the gain climbed back, in dB at a steady
 * rate, until it reached the most the amplifier had. Driven hard, that is the sound: every hit slammed
 * down at once, the room and the tails riding up behind it in the gaps, and the overloaded tube stages
 * after it breaking up.
 *
 * - Crush: how hard the level control works: the drive into it, how firmly it holds the level (from a
 *   gentle ratio to leveling everything to one height) and how far it can ride the quiet up (to 40 dB).
 * - Distortion: the drive into the tube stages after it, at twice the rate (oversample.ts). Their grid
 *   bias shifts with what has just been loud (blocking), so hits fart and the gaps clean up.
 * - Output.
 * - Deluxe adds Darkness (a low-pass after it all), Release (how fast the gain rides back: fast pumps,
 *   slow breathes), Mix (in parallel with the sound as it came, lined up), and Character: Tube (a
 *   gentler grab, rounded, even harmonics), Wreck (fast and gritty: the default) or Broken (an instant
 *   grab, the bias swinging hard, clipped lopsided).
 *
 * Its readings (`scope`): the gain now (dB, + riding up, − crushed), the level heard (dBFS), how hard
 * the tubes are driven (0–1), where the trail's write index is, and a trail of the gain over the last
 * two seconds (a point every 10 ms) for its window to draw the breathing from.
 */
import { paramValue } from '@holo/session';
import { settle } from './charcomp.ts';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { LINEAR_TWICE_LATENCY, LinearTwice, Twice } from './oversample.ts';

/** The level (dBFS) the level control holds the sound to. */
export const WRECKER_TARGET = -18;
/** The scope's layout: gain, level, drive, trail index, then the trail. */
export const WRECKER_TRAIL = 200;
export const WRECKER_TRAIL_AT = 4;
/** Each trail point covers this many ms. */
export const WRECKER_TRAIL_MS = 10;

/** The characters: the detector's grab (ms), how far the bias swings, and the curve. */
const CHARACTERS = [
  { attack: 1.6, swing: 0.18, bias: 0.22 },
  { attack: 0.3, swing: 0.32, bias: 0.12 },
  { attack: 0.05, swing: 0.6, bias: 0.05 },
] as const;

/** Simple mode's hidden settings: Wreck, 120 ms, no darkness, all wet. */
const SIMPLE = { character: 1, release: 120, darkness: 0, mix: 1 };

/** How firmly Crush (0–10) holds the level: the fraction of what's over the target taken off (1 levels it flat). */
export function wreckerFirmness(crush: number): number {
  const c = Math.min(1, Math.max(0, crush / 10));
  return 1 - (1 - c) ** 2.2;
}

/**
 * The gain (dB) the level control wants for a level heard (dBFS), at a Crush: what's over the target
 * taken down by the firmness, what's under it ridden up by as much, to at most 4 dB a step of Crush
 * (and never for silence: under −90 dBFS nothing is ridden up).
 */
export function wreckerGain(levelDb: number, crush: number): number {
  const k = wreckerFirmness(crush);
  const want = k * (WRECKER_TARGET - levelDb);
  const up = levelDb < -90 ? 0 : crush * 4;
  return Math.min(up, want);
}

/**
 * The tube stages' curve for a character (0–2): a biased soft clip, its bias `b` shifting with what's
 * been loud. Tube rounds it, Wreck squares it more, Broken clips the top early and lopsided. Unity
 * slope at rest, bounded for any input.
 */
export function wreckerShape(x: number, character: number, b: number): number {
  if (character === 0) {
    const t = Math.tanh(b);
    return (Math.tanh(x + b) - t) / (1 - t * t);
  }
  if (character === 1) {
    const v = x + b;
    // (a squarer knee than tanh: x / (1 + |x|^3)^(1/3))
    const y = v / Math.cbrt(1 + Math.abs(v) ** 3);
    const y0 = b / Math.cbrt(1 + Math.abs(b) ** 3);
    return y - y0;
  }
  const v = x + b;
  // (lopsided: the top clips at 0.55, the bottom softly at 1)
  const y = v > 0 ? 0.55 * Math.tanh(v / 0.55) : Math.tanh(v);
  const y0 = b > 0 ? 0.55 * Math.tanh(b / 0.55) : Math.tanh(b);
  return y - y0;
}

/** What the tubes' output is brought back by for a drive (dB) into them: about as loud whatever the drive. */
export function wreckerMakeup(driveDb: number): number {
  return dbToGain(-0.72 * Math.max(0, driveDb) + 4);
}

/** One-pole smoothing per sample for the settings (about 20 ms): turning a knob never clicks. */
const GLIDE_MS = 20;

export class LevelWrecker implements Effect {
  gr = 0;
  scope = new Float32Array(WRECKER_TRAIL_AT + WRECKER_TRAIL);
  private readonly host: Host;
  // targets, and their glides
  private crush = 5;
  /** Crush as it glides there. */
  private crushAt = 5;
  private drive = 1;
  private distDb = 0;
  /** Distortion's drive (dB) as it glides there. */
  private distAt = 0;
  private output = 1;
  private mix = 1;
  private gDrive = 1;
  private gOut = 1;
  private gMix = 1;
  private glide = 0.01;
  /** Whether it has had its settings once. */
  private set = false;
  private character = 1;
  private attack = 0.1;
  private release = 0.001;
  private relMs = 120;
  private dark = 0;
  /** Darkness's low-pass coefficient (1: off), and as it glides there. */
  private darkA = 1;
  private darkAt = 1;
  /** Its two poles' memories, left then right. */
  private readonly lp = new Float64Array(4);
  private readonly dc = new Biquad();
  // the detector (linear, both sides as one), its low cut, the gain element's own lag, the bias's memory
  private env = 0;
  private hpX = 0;
  private hpY = 0;
  private hpA = 0.995;
  private gain = 1;
  private gainLag = 0.2;
  private bias = 0;
  private biasA = 0.001;
  private readonly twice = [new LinearTwice(), new LinearTwice()];
  private readonly quick = [new Twice(), new Twice()];
  private readonly quickDry = [new Twice(), new Twice()];
  private readonly dryL = new Float32Array(LINEAR_TWICE_LATENCY);
  private readonly dryR = new Float32Array(LINEAR_TWICE_LATENCY);
  private at = 0;
  private wl = new Float32Array(128);
  private wr = new Float32Array(128);
  private dl = new Float32Array(128);
  private dr = new Float32Array(128);
  private mixes = new Float32Array(128);
  // the trail
  private trailN = 0;
  private trailSum = 0;
  private trailEvery = 480;
  private trailAt = 0;
  private hot = 0;
  constructor(host: Host) {
    this.host = host;
    const sr = host.sr;
    this.glide = settle(GLIDE_MS, sr);
    this.hpA = Math.exp((-2 * Math.PI * 40) / sr);
    this.gainLag = settle(0.15, sr);
    this.biasA = settle(40, sr);
    this.trailEvery = Math.max(1, Math.round((WRECKER_TRAIL_MS / 1000) * sr));
    this.dc.set('highpass', 12, Math.SQRT1_2, 0, sr);
    this.scope.fill(0);
  }
  get latency(): number {
    return this.host.lowLatency ? 0 : LINEAR_TWICE_LATENCY;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('wrecker', p, id);
    const sr = this.host.sr;
    const deluxe = Math.round(v('mode')) === 1;
    this.crush = v('crush');
    // Crush drives the level control a little too: up to 12 dB into it
    this.drive = dbToGain(this.crush * 1.2);
    // Distortion: 0 to 30 dB into the tubes (at 0 the leveled sound peaks well under their bend)
    this.distDb = -2 + v('distortion') * 3.2;
    this.output = dbToGain(v('output'));
    this.character = deluxe ? Math.round(v('character')) : SIMPLE.character;
    this.relMs = deluxe ? v('release') : SIMPLE.release;
    this.dark = deluxe ? v('darkness') : SIMPLE.darkness;
    this.mix = deluxe ? v('mix') / 100 : SIMPLE.mix;
    const ch = CHARACTERS[this.character] ?? CHARACTERS[1];
    this.attack = settle(ch.attack, sr);
    this.release = settle(this.relMs, sr);
    // Darkness: off at 0 (open), then 16 kHz down to 900 Hz
    const hz = 16000 * (900 / 16000) ** (this.dark / 10);
    this.darkA = this.dark <= 0 ? 1 : 1 - Math.exp((-2 * Math.PI * hz) / sr);
    // (the first settings are where it starts: nothing glides in)
    if (!this.set) this.settle();
    this.set = true;
  }
  /** Every glide where it's going (a new strip starts as set, rather than gliding in). */
  settle(): void {
    this.gDrive = this.drive;
    this.gOut = this.output;
    this.gMix = this.mix;
    this.crushAt = this.crush;
    this.distAt = this.distDb;
    this.darkAt = this.darkA;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    if (n <= 0) return;
    if (this.wl.length < n) {
      this.wl = new Float32Array(n);
      this.wr = new Float32Array(n);
      this.dl = new Float32Array(n);
      this.dr = new Float32Array(n);
      this.mixes = new Float32Array(n);
    }
    const { wl, wr, dl, dr, mixes, glide, attack, release, hpA, gainLag, biasA } = this;
    const live = this.host.lowLatency;
    const L = LINEAR_TWICE_LATENCY;
    const ch = CHARACTERS[this.character] ?? CHARACTERS[1];
    const k = this.character;
    // Distortion glides in dB (in gain, the drive and its make-up would swell between them)
    let distDb = this.distAt;
    let dist = dbToGain(distDb);
    let comp = wreckerMakeup(distDb);
    const [q0, q1] = this.quick as [Twice, Twice];
    const [d0, d1] = this.quickDry as [Twice, Twice];
    const [t0, t1] = this.twice as [LinearTwice, LinearTwice];
    // Crush glides there sample by sample (its firmness and ride-up worked out again only while it moves)
    let crush = this.crushAt;
    let firm = wreckerFirmness(crush);
    let upLin = dbToGain(crush * 4);
    const targetLin = dbToGain(WRECKER_TARGET);
    let deepest = 1;
    let hot = 0;
    let env = this.env;
    let gain = this.gain;
    let bias = this.bias;
    let hpX = this.hpX;
    let hpY = this.hpY;
    for (let i = 0; i < n; i++) {
      this.gDrive += (this.drive - this.gDrive) * glide;
      if (distDb !== this.distDb) {
        distDb += (this.distDb - distDb) * glide;
        if (Math.abs(this.distDb - distDb) < 1e-3) distDb = this.distDb;
        dist = dbToGain(distDb);
        comp = wreckerMakeup(distDb);
      }
      this.gOut += (this.output - this.gOut) * glide;
      this.gMix += (this.mix - this.gMix) * glide;
      if (crush !== this.crush) {
        crush += (this.crush - crush) * glide;
        if (Math.abs(this.crush - crush) < 1e-4) crush = this.crush;
        firm = wreckerFirmness(crush);
        upLin = dbToGain(crush * 4);
      }
      const xl = l[i] as number;
      const xr = r[i] as number;
      const a = xl * this.gDrive;
      const b = xr * this.gDrive;
      // the detector: both sides as one, a low cut at 40 Hz (no DC rides it), rectified, a fast charge and a slow drain
      const m = Math.abs(a) > Math.abs(b) ? a : b;
      hpY = hpA * (hpY + m - hpX);
      hpX = m;
      if (Math.abs(hpY) < 1e-20) hpY = 0;
      const level = Math.abs(hpY);
      env += (level - env) * (level > env ? attack : release);
      if (env < 1e-9) env = 0;
      // (wreckerGain, in linear terms: the target over the level to the firmness, capped by the ride-up)
      const want = env > 3.16e-5 ? Math.min(upLin, (targetLin / env) ** firm) : 1;
      // the gain element follows its control voltage with a small lag of its own
      gain += (want - gain) * gainLag;
      if (gain < deepest) deepest = gain;
      this.trailSum += gain;
      if (++this.trailN >= this.trailEvery) {
        this.scope[WRECKER_TRAIL_AT + this.trailAt] = 20 * Math.log10(this.trailSum / this.trailN);
        this.trailAt = (this.trailAt + 1) % WRECKER_TRAIL;
        this.trailN = 0;
        this.trailSum = 0;
      }
      // into the tubes: their bias shifts with how hard they've been hit lately (blocking)
      const ga = a * gain * dist;
      const gb = b * gain * dist;
      const peak = Math.max(Math.abs(ga), Math.abs(gb));
      if (peak > hot) hot = peak;
      bias += (Math.min(3, peak) - bias) * biasA;
      if (bias < 1e-12) bias = 0;
      const bb = ch.bias - ch.swing * bias;
      let sa: number;
      let sb: number;
      let da: number;
      let db: number;
      if (live) {
        q0.up(ga);
        sa = q0.down(wreckerShape(q0.a, k, bb), wreckerShape(q0.b, k, bb));
        q1.up(gb);
        sb = q1.down(wreckerShape(q1.a, k, bb), wreckerShape(q1.b, k, bb));
        d0.up(xl);
        da = d0.down(d0.a, d0.b);
        d1.up(xr);
        db = d1.down(d1.a, d1.b);
      } else {
        t0.up(ga);
        sa = t0.down(wreckerShape(t0.a, k, bb), wreckerShape(t0.b, k, bb));
        t1.up(gb);
        sb = t1.down(wreckerShape(t1.a, k, bb), wreckerShape(t1.b, k, bb));
        da = this.dryL[this.at] as number;
        db = this.dryR[this.at] as number;
        this.dryL[this.at] = xl;
        this.dryR[this.at] = xr;
        this.at = this.at + 1 === L ? 0 : this.at + 1;
      }
      // (Output on the wet, before Darkness: it's linear, so the same; the mix as it glides, kept for the blend)
      wl[i] = sa * comp * this.gOut;
      wr[i] = sb * comp * this.gOut;
      mixes[i] = this.gMix;
      dl[i] = da;
      dr[i] = db;
    }
    this.crushAt = crush;
    this.distAt = distDb;
    this.env = env;
    this.gain = gain;
    this.bias = bias;
    this.hpX = hpX;
    this.hpY = hpY;
    // the lopsided curves leave an offset: taken off at 12 Hz
    this.dc.process(wl, wr, n);
    // Darkness: two one-pole low-passes (12 dB an octave, no ring), their coefficient gliding to where
    // it's set; at 1 (off) they pass the sound exactly
    let da = this.darkAt;
    const dt = this.darkA;
    if (da !== 1 || dt !== 1) {
      let l1 = this.lp[0] as number;
      let l2 = this.lp[1] as number;
      let r1 = this.lp[2] as number;
      let r2 = this.lp[3] as number;
      for (let i = 0; i < n; i++) {
        if (da !== dt) {
          da += (dt - da) * glide;
          if (Math.abs(dt - da) < 1e-6) da = dt;
        }
        l1 += ((wl[i] as number) - l1) * da;
        l2 += (l1 - l2) * da;
        wl[i] = l2;
        r1 += ((wr[i] as number) - r1) * da;
        r2 += (r1 - r2) * da;
        wr[i] = r2;
      }
      this.lp[0] = Math.abs(l1) < 1e-20 ? 0 : l1;
      this.lp[1] = Math.abs(l2) < 1e-20 ? 0 : l2;
      this.lp[2] = Math.abs(r1) < 1e-20 ? 0 : r1;
      this.lp[3] = Math.abs(r2) < 1e-20 ? 0 : r2;
      this.darkAt = da;
    } else {
      // (off: kept where the sound is, so turning it up starts from there)
      this.lp[0] = this.lp[1] = wl[n - 1] as number;
      this.lp[2] = this.lp[3] = wr[n - 1] as number;
    }
    for (let i = 0; i < n; i++) {
      const mix = mixes[i] as number;
      l[i] = (dl[i] as number) * (1 - mix) + (wl[i] as number) * mix;
      r[i] = (dr[i] as number) * (1 - mix) + (wr[i] as number) * mix;
    }
    this.gr = Math.min(0, 20 * Math.log10(deepest));
    this.hot = hot;
    const s = this.scope;
    s[0] = 20 * Math.log10(gain);
    s[1] = env > 0 ? Math.max(-90, 20 * Math.log10(env)) : -90;
    s[2] = Math.min(1, Math.max(0, (this.hot - 0.3) / 2.7));
    s[3] = this.trailAt;
  }
  reset(): void {
    this.env = 0;
    this.gain = 1;
    this.bias = 0;
    this.hpX = this.hpY = 0;
    for (const t of [...this.twice, ...this.quick, ...this.quickDry]) t.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.at = 0;
    this.trailAt = 0;
    this.settle();
    this.dc.reset();
    this.lp.fill(0);
    this.scope.fill(0);
    this.trailN = 0;
    this.trailSum = 0;
    this.gr = 0;
  }
}
