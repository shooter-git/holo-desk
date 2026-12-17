/**
 * Echo Loom: a character echo. A delay line a side, written through a "record path" (its feedback
 * path: the style's band limits and head bump, the low and high cut, diffusion, saturation and a soft
 * limit) and read by one or more playback heads that wobble as tape, an oil can's drum or a bucket
 * brigade's clock would. Everything that colors a repeat is on the way in, so each pass through the
 * loop takes it again: repeats darken, thicken and blur as they do on the machines.
 *
 * The styles are voiced from how the public hardware behaves, not from any plugin:
 * - Studio Tape: a quarter-inch deck's record head (soft, mostly odd saturation with a little even),
 *   a gentle top roll-off, a playback head bump around 100 Hz, slow wow and a touch of flutter.
 * - Space Heads: a multi-head tape echo: three playback heads at 1/3, 2/3 and the whole time (the
 *   gallop), a narrow band and a little spring-like diffusion.
 * - Tube Loop: the 60s valve tape-loop echo: a driven, asymmetric valve, a narrower band and more wow.
 * - Oil Can: the electrostatic drum: dark, a few wipers read at once (a smear) and a fast warble.
 * - Bucket Brigade: an analog BBD: its band falls as the time grows (a slower clock), its noise rides
 *   on the signal (the compander's breathing), a slow chorus-like wobble.
 * - Early Digital: twelve bits at a 32 kHz hold, bright but grainy. Clean Digital: none of it.
 * - Worn Cassette, Dub Space and Diffuse Digital blend those.
 *
 * Feedback goes to 120%: past 100% the loop rises until the saturation and the soft limit hold it,
 * so it sings and never runs away. A new time glides there as tape does (its pitch bends), with the
 * glide's speed held so a head never reads backwards: nothing clicks.
 */
import { ECHO_NOTES, paramValue } from '@holo/session';
import type { Effect, Host } from './fx.ts';

/** Seconds a side holds at most. */
export const ECHO_MAX_SECONDS = 6;
/** Heads (taps) a side reads at most. */
const MAX_TAPS = 4;

/** How a style voices the machine. Depths scale with Character (50% is as listed). */
export interface EchoStyle {
  /** Saturation's range (×18 dB at 100%). */
  drive: number;
  /** Even harmonics: how lopsided the curve is. */
  asym: number;
  /** The record path's own band: low pass and high pass (Hz; 0 for none). */
  lp: number;
  hp: number;
  /** The playback head bump: where and how much (dB a pass). */
  bumpHz: number;
  bumpDb: number;
  /** Wow depth at 100% wobble (ms), its rate (Hz) and shape (an index of ECHO_WOBBLES, 1…). */
  wowMs: number;
  wowHz: number;
  wowShape: number;
  /** Flutter depth (ms) and rate (Hz). */
  flutMs: number;
  flutHz: number;
  /** How far the right side's wobble is from the left's (cycles). */
  spread: number;
  /** Diffusion of its own (0–1), added to the Diffusion knob. */
  diff: number;
  /** The extra heads' level (0–1): Space Heads' gallop. */
  heads: number;
  /** The oil can's wipers read at once (0–1). */
  smear: number;
  /** Bits and hold rate (0: none). */
  bits: number;
  hold: number;
  /** A bucket brigade: its band follows its clock. */
  bbd: boolean;
  /** Noise riding on the signal (dB below it). */
  noiseDb: number;
  /** How long a new time takes to glide there (s). */
  glide: number;
}

const tape = (o: Partial<EchoStyle>): EchoStyle => ({
  drive: 1,
  asym: 0.1,
  lp: 11000,
  hp: 40,
  bumpHz: 100,
  bumpDb: 1.2,
  wowMs: 0.6,
  wowHz: 0.7,
  wowShape: 3,
  flutMs: 0.05,
  flutHz: 7,
  spread: 0.03,
  diff: 0,
  heads: 0,
  smear: 0,
  bits: 0,
  hold: 0,
  bbd: false,
  noiseDb: -200,
  glide: 0.14,
  ...o,
});

/** The styles, in ECHO_STYLES's order. */
export const ECHO_STYLE_VOICES: EchoStyle[] = [
  // Studio Tape
  tape({}),
  // Space Heads
  tape({
    drive: 0.9,
    lp: 6500,
    hp: 90,
    bumpHz: 120,
    bumpDb: 1.5,
    wowMs: 0.8,
    wowHz: 0.9,
    flutMs: 0.07,
    flutHz: 9,
    diff: 0.3,
    heads: 0.55,
    glide: 0.18,
  }),
  // Tube Loop
  tape({
    drive: 1.25,
    asym: 0.45,
    lp: 5200,
    hp: 110,
    bumpHz: 150,
    bumpDb: 1,
    wowMs: 1,
    wowHz: 1.1,
    wowShape: 4,
    flutMs: 0.1,
    flutHz: 6,
    diff: 0.08,
    glide: 0.22,
  }),
  // Oil Can
  tape({
    drive: 0.9,
    asym: 0.2,
    lp: 3600,
    hp: 140,
    bumpDb: 0,
    wowMs: 1.5,
    wowHz: 3.4,
    wowShape: 1,
    flutMs: 0.15,
    flutHz: 11,
    spread: 0.25,
    smear: 0.8,
    diff: 0.3,
    glide: 0.2,
  }),
  // Bucket Brigade
  tape({
    drive: 0.7,
    asym: 0.05,
    lp: 0,
    hp: 60,
    bumpDb: 0,
    wowMs: 0.5,
    wowHz: 0.5,
    wowShape: 2,
    flutMs: 0,
    spread: 0.3,
    bbd: true,
    noiseDb: -62,
    glide: 0.09,
  }),
  // Early Digital
  tape({
    drive: 0.5,
    asym: 0,
    lp: 14000,
    hp: 20,
    bumpDb: 0,
    wowMs: 0.15,
    wowShape: 1,
    flutMs: 0,
    spread: 0,
    bits: 12,
    hold: 32000,
    glide: 0.06,
  }),
  // Clean Digital
  tape({ drive: 0.4, asym: 0, lp: 0, hp: 0, bumpDb: 0, wowMs: 0.3, wowShape: 1, flutMs: 0, spread: 0.05, glide: 0.05 }),
  // Worn Cassette
  tape({
    drive: 1.1,
    asym: 0.2,
    lp: 4500,
    hp: 70,
    bumpHz: 80,
    bumpDb: 1.6,
    wowMs: 1.4,
    wowHz: 0.55,
    flutMs: 0.14,
    flutHz: 11,
    noiseDb: -66,
    glide: 0.16,
  }),
  // Dub Space
  tape({
    drive: 1.1,
    asym: 0.25,
    lp: 4200,
    hp: 120,
    bumpHz: 110,
    bumpDb: 1.8,
    wowMs: 0.8,
    wowHz: 0.8,
    flutMs: 0.08,
    flutHz: 8,
    diff: 0.45,
    heads: 0.3,
    glide: 0.25,
  }),
  // Diffuse Digital
  tape({
    drive: 0.5,
    asym: 0,
    lp: 9000,
    hp: 60,
    bumpDb: 0,
    wowMs: 0.35,
    wowHz: 0.4,
    wowShape: 1,
    flutMs: 0,
    spread: 0.2,
    diff: 0.7,
    glide: 0.08,
  }),
];

export interface EchoHead {
  /** When (s) and how loud it plays. */
  time: number;
  gain: number;
}

/** Echo Loom's settings at a tempo, worked out once: each side's heads, and what's fed back. */
export interface EchoShape {
  style: EchoStyle;
  /** 0 Single, 1 Dual, 2 Ping-Pong, 3 Rhythm. */
  mode: number;
  left: EchoHead[];
  right: EchoHead[];
  /** Each side's loop length (the head the feedback comes from, in Rhythm; else the main head). */
  feedback: number;
  /** Rhythm: the feedback comes from the last head alone; else from all, scaled by their sum. */
  lastOnly: boolean;
  mix: number;
  sat: number;
  wobble: number;
  character: number;
  lowcut: number;
  highcut: number;
  wobbleRate: number;
  wobbleShape: number;
  diffusion: number;
  duck: number;
  input: number;
  output: number;
}

/** Each side's time in seconds (the note at the tempo, or the free time). */
export function echoTimes(params: Record<string, number>, beatSeconds: number): { left: number; right: number } {
  const v = (id: string) => paramValue('echoloom', params, id);
  const sync = v('sync') >= 0.5;
  const t = (n: string, ms: string) =>
    Math.min(
      ECHO_MAX_SECONDS,
      Math.max(0.001, sync ? (ECHO_NOTES[Math.round(v(n))]?.beats ?? 1) * beatSeconds : v(ms) / 1000),
    );
  const mode = Math.round(v('mode'));
  const left = t('note', 'time');
  return { left, right: mode === 1 ? t('noteR', 'timeR') : left };
}

export function echoShape(params: Record<string, number>, beatSeconds: number): EchoShape {
  const v = (id: string) => paramValue('echoloom', params, id);
  const style = ECHO_STYLE_VOICES[Math.round(v('style'))] ?? (ECHO_STYLE_VOICES[0] as EchoStyle);
  const mode = Math.round(v('mode'));
  const character = v('character') / 50;
  const { left, right } = echoTimes(params, beatSeconds);
  const heads = (t: number): EchoHead[] => {
    if (mode === 3) {
      // a rhythm of four taps across the time: its off-beats pushed late by the swing, softened by the accent
      const s = (0.5 * v('swing')) / 100;
      const off = 1 - (0.8 * v('accent')) / 100;
      return [
        { time: s * t, gain: off },
        { time: 0.5 * t, gain: 1 },
        { time: (0.5 + s) * t, gain: off },
        { time: t, gain: 1 },
      ];
    }
    const h = Math.min(1, style.heads * character);
    if (h <= 0) return [{ time: t, gain: 1 }];
    // the multi-head gallop: the short heads under the long one
    return [
      { time: t / 3, gain: 0.55 * h },
      { time: (2 * t) / 3, gain: 0.75 * h },
      { time: t, gain: 1 },
    ];
  };
  return {
    style,
    mode,
    left: heads(left),
    right: heads(right),
    feedback: v('feedback') / 100,
    lastOnly: mode === 3,
    mix: v('mix') / 100,
    sat: v('saturation') / 100,
    wobble: v('wobble') / 100,
    character,
    lowcut: v('lowcut'),
    highcut: v('highcut'),
    wobbleRate: v('wobbleRate') <= 0.0501 ? 0 : v('wobbleRate'),
    wobbleShape: Math.round(v('wobbleShape')),
    diffusion: Math.min(1, style.diff * character + v('diffusion') / 100),
    duck: v('duck') / 100,
    input: 10 ** (v('input') / 20),
    output: 10 ** (v('output') / 20),
  };
}

/** One echo as the face draws it: when (s), which side, how loud, and how many passes it has made. */
export interface EchoTap {
  time: number;
  side: 0 | 1;
  gain: number;
  passes: number;
}

/**
 * The echoes of a click on both inputs, up to `seconds` or until they fall below −60 dB: every head's,
 * and what feeds back (a side's own, or the other's in Ping-Pong). Saturation is left out.
 */
export function echoTaps(params: Record<string, number>, beatSeconds: number, seconds = 4, most = 64): EchoTap[] {
  const s = echoShape(params, beatSeconds);
  const fb = Math.min(1, s.feedback);
  const out: EchoTap[] = [];
  const byKey = new Map<string, EchoTap>();
  // writes into a side's line: (when, side, how loud, passes)
  let front: { t: number; side: 0 | 1; g: number; k: number }[] =
    s.mode === 2
      ? [{ t: 0, side: 0, g: 1, k: 1 }]
      : [
          { t: 0, side: 0, g: 1, k: 1 },
          { t: 0, side: 1, g: 1, k: 1 },
        ];
  for (let round = 0; front.length && round < 64 && out.length < most; round++) {
    const next: typeof front = [];
    for (const w of front) {
      const heads = w.side === 0 ? s.left : s.right;
      const sum = heads.reduce((a, h) => a + h.gain, 0) || 1;
      const into: 0 | 1 = s.mode === 2 ? (w.side === 0 ? 1 : 0) : w.side;
      heads.forEach((h, i) => {
        const t = w.t + h.time;
        if (t > seconds) return;
        const g = w.g * h.gain;
        if (Math.abs(g) >= 0.001) {
          const key = `${w.side}:${Math.round(t * 2000)}`;
          const had = byKey.get(key);
          if (had) had.gain += g;
          else {
            const tap = { time: t, side: w.side, gain: g, passes: w.k };
            byKey.set(key, tap);
            out.push(tap);
          }
        }
        const back = s.lastOnly ? (i === heads.length - 1 ? fb : 0) : (fb * h.gain) / sum;
        if (back > 0 && w.g * back >= 0.001) next.push({ t, side: into, g: w.g * back, k: w.k + 1 });
      });
    }
    front = next.sort((a, b) => b.g - a.g).slice(0, 128);
  }
  return out.filter((t) => t.gain >= 0.001).sort((a, b) => a.time - b.time);
}

/** A biquad, transposed direct form II, one channel. */
class Bq {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  z1 = 0;
  z2 = 0;
  /** It changes the sound (else it's left out of the path). */
  on = false;
  /** Coefficients by RBJ's cookbook: 'lp', 'hp' or 'peak' (`f` ≤ 0: passes untouched). */
  set(kind: 'lp' | 'hp' | 'peak', f: number, q: number, gainDb: number, sr: number): void {
    if (f <= 0 || (kind === 'lp' && f >= sr * 0.45) || (kind === 'peak' && gainDb === 0)) {
      this.b0 = 1;
      this.b1 = this.b2 = this.a1 = this.a2 = 0;
      this.z1 = this.z2 = 0;
      this.on = false;
      return;
    }
    const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    let b0: number;
    let b1: number;
    let b2: number;
    let a0: number;
    let a1: number;
    let a2: number;
    if (kind === 'peak') {
      const A = 10 ** (gainDb / 40);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else {
      const lp = kind === 'lp';
      b0 = lp ? (1 - cos) / 2 : (1 + cos) / 2;
      b1 = lp ? 1 - cos : -(1 + cos);
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    this.on = true;
  }
  run(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
  flush(): void {
    if (!(Math.abs(this.z1) > 1e-20) || !Number.isFinite(this.z1)) this.z1 = 0;
    if (!(Math.abs(this.z2) > 1e-20) || !Number.isFinite(this.z2)) this.z2 = 0;
  }
}

/** A Schroeder all-pass, a few ms long: diffusion's grain. */
class AllPass {
  private readonly buf: Float32Array;
  private i = 0;
  private readonly g: number;
  constructor(len: number, g: number) {
    this.g = g;
    this.buf = new Float32Array(Math.max(1, len));
  }
  run(x: number): number {
    const d = this.buf[this.i] as number;
    const v = x + this.g * d;
    this.buf[this.i] = v;
    this.i = this.i + 1 === this.buf.length ? 0 : this.i + 1;
    return d - this.g * v;
  }
  clear(): void {
    this.buf.fill(0);
  }
}

/** A sine over one cycle (phase 0–1), from a table: the wobble's. */
const SINE = Float64Array.from({ length: 1025 }, (_, i) => Math.sin((2 * Math.PI * i) / 1024));
function sine(ph: number): number {
  const x = (ph - Math.floor(ph)) * 1024;
  const i = x | 0;
  const a = SINE[i] as number;
  return a + ((SINE[i + 1] as number) - a) * (x - i);
}

/** A smooth tanh (Padé, flat past ±3). */
function soft(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** The loop's soft limit: untouched below KNEE, rounding into CEIL above it. */
const KNEE = 0.7;
const CEIL = 1.25;

function limit(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= KNEE) return x;
  const y = KNEE + (CEIL - KNEE) * soft((a - KNEE) / (CEIL - KNEE));
  return x < 0 ? -y : y;
}

/** One side: its line, its heads and its record path. */
class Side {
  readonly buf: Float32Array;
  readonly size: number;
  w = 0;
  /** Each head's delay now and its gain now (frames; gliding). */
  readonly d = new Float64Array(MAX_TAPS);
  readonly g = new Float64Array(MAX_TAPS);
  readonly hp = new Bq();
  readonly lp = new Bq();
  readonly lp2 = new Bq();
  readonly bump = new Bq();
  readonly lc = new Bq();
  readonly hc = new Bq();
  readonly ap: AllPass[];
  /** Its filters, for flushing. */
  readonly bqs: Bq[];
  /** The ones that change the sound, in order (the first `paths`). */
  readonly path: Bq[] = [];
  paths = 0;
  /** Gathers the filters that change the sound. */
  gather(): void {
    this.paths = 0;
    for (const f of this.bqs) if (f.on) this.path[this.paths++] = f;
  }
  /** Each head's time to glide to (frames), this block. */
  readonly to = new Float64Array(MAX_TAPS);
  dcx = 0;
  dcy = 0;
  hold = 0;
  held = 0;
  /** The loop's level (for the noise riding on it). */
  env = 0;
  constructor(sr: number, stereo: number) {
    this.size = Math.ceil(sr * ECHO_MAX_SECONDS) + 8;
    this.buf = new Float32Array(this.size);
    this.ap = [1.7, 2.9, 4.3, 6.1].map(
      (ms, i) => new AllPass(Math.round((ms * (1 + 0.07 * stereo + 0.01 * i) * sr) / 1000), 0.62),
    );
    this.d.fill(-1);
    this.bqs = [this.hp, this.lp, this.lp2, this.bump, this.lc, this.hc];
  }
  /** `d` frames before the write index, between frames by a cubic (Hermite) curve. */
  /** (what a read gives is left in `out`: a call that returns a double allocates when it isn't inlined) */
  out = 0;
  read(d: number): void {
    const size = this.size;
    let pos = this.w - d;
    if (pos < 0) pos += size;
    const i = Math.floor(pos);
    const f = pos - i;
    const buf = this.buf;
    const i0 = i === 0 ? size - 1 : i - 1;
    const i2 = i + 1 >= size ? i + 1 - size : i + 1;
    const i3 = i + 2 >= size ? i + 2 - size : i + 2;
    const xm = buf[i0] as number;
    const x0 = buf[i] as number;
    const x1 = buf[i2] as number;
    const x2 = buf[i3] as number;
    const c1 = 0.5 * (x1 - xm);
    const c2 = xm - 2.5 * x0 + 2 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm) + 1.5 * (x0 - x1);
    this.out = ((c3 * f + c2) * f + c1) * f + x0;
  }
  clear(): void {
    this.buf.fill(0);
    for (const f of this.bqs) f.z1 = f.z2 = 0;
    for (const a of this.ap) a.clear();
    this.dcx = this.dcy = this.hold = this.held = this.env = 0;
  }
}

/** Indices into Echo Loom's scope. */
export const ECHO_SCOPE = {
  /** Each side's main head's time now (ms: it glides). */
  timeL: 0,
  timeR: 1,
  /** The echoes' peaks this block, each side. */
  wetL: 2,
  wetR: 3,
  /** The input's peak. */
  input: 4,
  /** The duck's gain now (1: none). */
  duck: 5,
  /** The wobble now (−1…1). */
  wobble: 6,
};

export class EchoLoom implements Effect {
  gr = 0;
  scope = new Float32Array(8);
  private readonly host: Host;
  private readonly sides: [Side, Side];
  private params: Record<string, number> = {};
  private beat = 0;
  private s: EchoShape;
  // smoothed gains: they glide, so moving a knob never clicks
  private fb = 0;
  private dry = 1;
  private wet = 0;
  private inG = 1;
  private outG = 1;
  private satG = 1;
  private diff = 0;
  private duckG = 1;
  private duckEnv = 0;
  private wowPh = 0;
  private flutPh = 0;
  /** The wobble's offset now, each side (frames). */
  private modL = 0;
  private modR = 0;
  /** The drift's from and to (each side). */
  private drift = [0, 0, 0, 0];
  private seed = 0x2468ace1;
  private bbdHz = 0;
  private settled = false;
  constructor(host: Host) {
    this.host = host;
    this.sides = [new Side(host.sr, 0), new Side(host.sr, 1)];
    this.s = echoShape({}, 0.5);
  }
  private rand(): number {
    // xorshift: the drift's and the noise's own, so a render is the same every time
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296 - 0.5;
  }
  setParams(p: Record<string, number>): void {
    this.params = p;
    this.beat = this.host.beatSeconds();
    this.s = echoShape(p, this.beat);
    this.filters();
  }
  /** The record path's filters, from the shape (the bucket brigade's band from its time now). */
  private filters(): void {
    const sr = this.host.sr;
    const { style, character } = this.s;
    // Character darkens (more) or opens (less) the style's band, and deepens its bump
    const lpScale = 2 ** ((1 - character) * 0.75);
    const lpHz = style.bbd ? this.bbdBand() : style.lp > 0 ? style.lp * lpScale : 0;
    this.bbdHz = style.bbd ? lpHz : 0;
    for (const side of this.sides) {
      side.hp.set('hp', style.hp, 0.6, 0, sr);
      side.lp.set('lp', lpHz, 0.6, 0, sr);
      // a bucket brigade's filters are steep: a second section
      side.lp2.set('lp', style.bbd ? lpHz * 1.3 : 0, 0.75, 0, sr);
      side.bump.set('peak', style.bumpHz, 1.1, style.bumpDb * character, sr);
      side.lc.set('hp', this.s.lowcut, Math.SQRT1_2, 0, sr);
      side.hc.set('lp', this.s.highcut, Math.SQRT1_2, 0, sr);
      side.gather();
    }
  }
  /** A bucket brigade's band: its clock is the stages over twice the time; the band about 0.4 of the clock. */
  private bbdBand(): number {
    const t = Math.max(this.s.left[this.s.left.length - 1]?.time ?? 0.3, 0.001);
    const clock = 4096 / (2 * t);
    return Math.min(9000, Math.max(1100, clock * 0.4 * 2 ** ((1 - this.s.character) * 0.5)));
  }
  settle(): void {
    this.settled = false;
  }
  /** Where the smoothed gains are headed, from the shape. */
  private readonly t = { fb: 0, dry: 1, wet: 0, inG: 1, outG: 1, satG: 1, diff: 0 };
  private targets() {
    const s = this.s;
    const t = this.t;
    const mix = s.mix;
    t.fb = Math.min(1.2, s.feedback);
    t.dry = mix <= 0.5 ? 1 : 2 * (1 - mix);
    t.wet = mix >= 0.5 ? 1 : 2 * mix;
    t.inG = s.input;
    t.outG = s.output;
    t.satG = 10 ** ((s.sat * 18 * s.style.drive) / 20);
    t.diff = s.diffusion;
    return t;
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const sr = this.host.sr;
    const beat = this.host.beatSeconds();
    if (beat !== this.beat) {
      this.beat = beat;
      this.s = echoShape(this.params, beat);
      if (this.s.style.bbd) this.filters();
    }
    const s = this.s;
    const st = s.style;
    const t = this.targets();
    if (!this.settled) {
      this.settled = true;
      this.fb = t.fb;
      this.dry = t.dry;
      this.wet = t.wet;
      this.inG = t.inG;
      this.outG = t.outG;
      this.satG = t.satG;
      this.diff = t.diff;
    }
    // a bucket brigade's band follows its time as it glides
    if (st.bbd) {
      const want = this.bbdBand();
      if (Math.abs(want - this.bbdHz) > this.bbdHz * 0.02) this.filters();
    }
    const [L, R] = this.sides;
    const mode = s.mode;
    const ping = mode === 2;
    const k = s.character;
    // each side's heads, in frames, and where its feedback comes from
    const nL = s.left.length;
    const nR = s.right.length;
    const toL = L.to;
    const toR = R.to;
    for (let h = 0; h < nL; h++) toL[h] = Math.min(L.size - 8, Math.max(2, (s.left[h] as EchoHead).time * sr));
    for (let h = 0; h < nR; h++) toR[h] = Math.min(R.size - 8, Math.max(2, (s.right[h] as EchoHead).time * sr));
    const sumL = s.left.reduce((a, h) => a + h.gain, 0);
    const sumR = s.right.reduce((a, h) => a + h.gain, 0);
    // the echoes come out a little louder with more heads, the loop scaled by their sum
    const outL = 1 / Math.sqrt(Math.max(1, sumL));
    const outR = 1 / Math.sqrt(Math.max(1, sumR));
    for (let i = 0; i < MAX_TAPS; i++) {
      if ((L.d[i] as number) < 0 && i < nL) L.d[i] = toL[i] as number;
      if ((R.d[i] as number) < 0 && i < nR) R.d[i] = toR[i] as number;
    }
    // glides: a time's own pace (the style's), and no faster than half speed either way
    const glide = 1 - Math.exp(-1 / (Math.max(0.01, st.glide) * sr));
    const smooth = 1 - Math.exp(-1 / (0.02 * sr));
    const gainGlide = 1 - Math.exp(-1 / (0.01 * sr));
    // the wobble: wow (its shape and rate) plus flutter, in frames, offset so a head never reads ahead
    const wowShape = s.wobbleShape || st.wowShape;
    const wowHz = s.wobbleRate || st.wowHz;
    const wowDepth = (st.wowMs * s.wobble * sr) / 1000;
    const flutDepth = (st.flutMs * s.wobble * Math.min(2, k) * sr) / 1000;
    const wowInc = wowHz / sr;
    const flutInc = st.flutHz / sr;
    const smear = Math.min(1, st.smear * k);
    const noise = st.noiseDb > -150 ? 10 ** (st.noiseDb / 20) * Math.min(2, k) : 0;
    const asym = st.asym;
    const bits = st.bits ? 2 ** (st.bits - 1) : 0;
    const holdInc = st.hold ? st.hold / sr : 0;
    const dcR = 1 - (2 * Math.PI * 8) / sr;
    const duck = s.duck;
    const duckAtk = 1 - Math.exp(-1 / (0.005 * sr));
    const duckRel = 1 - Math.exp(-1 / (0.3 * sr));
    const envRel = Math.exp(-1 / (0.15 * sr));
    let { fb, dry, wet, inG, outG, satG, diff, duckG, duckEnv, wowPh, flutPh } = this;
    let peakL = 0;
    let peakR = 0;
    let peakIn = 0;
    let wob = 0;
    let { modL, modR } = this;
    let stepL = 0;
    let stepR = 0;
    const drift = this.drift;
    for (let i = 0; i < n; i++) {
      fb += (t.fb - fb) * smooth;
      dry += (t.dry - dry) * smooth;
      wet += (t.wet - wet) * smooth;
      inG += (t.inG - inG) * smooth;
      outG += (t.outG - outG) * smooth;
      satG += (t.satG - satG) * smooth;
      diff += (t.diff - diff) * smooth;
      // the wobble, each side (the right a little apart)
      wowPh += wowInc;
      if (wowPh >= 1) {
        wowPh -= 1;
        drift[0] = drift[1] as number;
        drift[1] = this.rand() * 2;
        drift[2] = drift[3] as number;
        drift[3] = this.rand() * 2;
      }
      flutPh += flutInc;
      if (flutPh >= 1) flutPh -= 1;
      // (the wobble is slow: worked out every 16 frames and stepped between)
      if ((i & 15) === 0) {
        const fl = sine(flutPh + 16 * flutInc);
        let ph = wowPh + 16 * wowInc;
        // (past the cycle's end, the drift starts from where it was headed)
        const past = ph >= 1;
        if (past) ph -= 1;
        const wL = wowAt(wowShape, ph, drift[past ? 1 : 0] as number, drift[1] as number);
        let pr = ph + st.spread;
        if (pr >= 1) pr -= 1;
        const wR = wowAt(wowShape, pr, drift[past ? 3 : 2] as number, drift[3] as number);
        wob = wL;
        const nextL = wowDepth * (1 + wL) + flutDepth * (1 + fl);
        const nextR = wowDepth * (1 + wR) + flutDepth * (1 + fl);
        stepL = (nextL - modL) / 16;
        stepR = (nextR - modR) / 16;
      }
      modL += stepL;
      modR += stepR;
      // the heads
      let yL = 0;
      let srcL = 0;
      for (let h = 0; h < nL; h++) {
        const to = toL[h] as number;
        let d = L.d[h] as number;
        if (d !== to) {
          let step = (to - d) * glide;
          if (step > 0.5) step = 0.5;
          else if (step < -0.5) step = -0.5;
          d = Math.abs(to - d) < 1e-4 ? to : d + step;
          L.d[h] = d;
        }
        const g = (L.g[h] as number) + ((s.left[h] as EchoHead).gain - (L.g[h] as number)) * gainGlide;
        L.g[h] = g;
        L.read(d + modL);
        let x = L.out;
        if (smear > 0) {
          L.read(d * 1.011 + modR);
          const s1 = L.out;
          L.read(d * 0.993 + modR * 0.6);
          x = x * (1 - 0.5 * smear) + 0.25 * smear * (s1 + L.out);
        }
        yL += g * x;
        if (s.lastOnly ? h === nL - 1 : true) srcL += s.lastOnly ? x : g * x;
      }
      let yR = 0;
      let srcR = 0;
      for (let h = 0; h < nR; h++) {
        const to = toR[h] as number;
        let d = R.d[h] as number;
        if (d !== to) {
          let step = (to - d) * glide;
          if (step > 0.5) step = 0.5;
          else if (step < -0.5) step = -0.5;
          d = Math.abs(to - d) < 1e-4 ? to : d + step;
          R.d[h] = d;
        }
        const g = (R.g[h] as number) + ((s.right[h] as EchoHead).gain - (R.g[h] as number)) * gainGlide;
        R.g[h] = g;
        R.read(d + modR);
        let x = R.out;
        if (smear > 0) {
          R.read(d * 1.009 + modL);
          const s1 = R.out;
          R.read(d * 0.995 + modL * 0.6);
          x = x * (1 - 0.5 * smear) + 0.25 * smear * (s1 + R.out);
        }
        yR += g * x;
        if (s.lastOnly ? h === nR - 1 : true) srcR += s.lastOnly ? x : g * x;
      }
      if (!s.lastOnly) {
        srcL /= sumL || 1;
        srcR /= sumR || 1;
      }
      // the input, and the duck that listens to it
      const a = l[i] as number;
      const b = r[i] as number;
      const ia = a * inG;
      const ib = b * inG;
      const lvl = Math.max(Math.abs(ia), Math.abs(ib));
      if (lvl > peakIn) peakIn = lvl;
      duckEnv = lvl > duckEnv ? lvl : duckEnv * envRel;
      const want = 1 - duck * Math.min(1, duckEnv * 3);
      duckG += (want - duckG) * (want < duckG ? duckAtk : duckRel);
      // what's recorded: the input and the feedback (ping-pong: the mono input into the left, each side into the other)
      let wl: number;
      let wr: number;
      if (ping) {
        wl = 0.5 * (ia + ib) + fb * srcR;
        wr = fb * srcL;
      } else {
        wl = ia + fb * srcL;
        wr = ib + fb * srcR;
      }
      // the record path, each side: hold and bits, the style's band and bump, the cuts, diffusion,
      // saturation, the ceiling (written out here: a call with doubles allocates when it isn't inlined)
      for (let c = 0; c < 2; c++) {
        const side = c === 0 ? L : R;
        let x = c === 0 ? wl : wr;
        if (holdInc) {
          side.hold += holdInc;
          if (side.hold >= 1) {
            side.hold -= 1;
            side.held = x;
          }
          x = side.held;
        }
        if (bits) x = Math.round(x * bits) / bits;
        if (noise) {
          // noise that rides on the signal: silent when nothing passes
          const lvl = Math.abs(x);
          side.env = lvl > side.env ? lvl : side.env * 0.9995;
          let r = this.seed;
          r ^= r << 13;
          r ^= r >>> 17;
          r ^= r << 5;
          this.seed = r >>> 0;
          x += (this.seed / 4294967296 - 0.5) * noise * Math.min(1, side.env * 4);
        }
        const path = side.path;
        for (let k = 0, m = side.paths; k < m; k++) x = (path[k] as Bq).run(x);
        if (diff > 0.001) {
          const ap = side.ap;
          const y = (ap[3] as AllPass).run((ap[2] as AllPass).run((ap[1] as AllPass).run((ap[0] as AllPass).run(x))));
          x += (y - x) * diff;
        }
        // saturation: unity for a quiet sound, rounder the harder it's driven; lopsided by the style's asym
        let y = x;
        if (satG > 1.001) {
          const u = Math.max(-3, Math.min(3, x * satG));
          y = soft(u + asym * 0.15 * u * u) / satG;
        }
        // (the lopsided curve's offset, taken off)
        const dc = y - side.dcx + dcR * side.dcy;
        side.dcx = y;
        side.dcy = dc;
        side.buf[side.w] = limit(dc);
        side.w = side.w + 1 === side.size ? 0 : side.w + 1;
      }
      const el = yL * outL * duckG * outG;
      const er = yR * outR * duckG * outG;
      if (Math.abs(el) > peakL) peakL = Math.abs(el);
      if (Math.abs(er) > peakR) peakR = Math.abs(er);
      l[i] = a * dry + el * wet;
      r[i] = b * dry + er * wet;
    }
    this.fb = fb;
    this.dry = dry;
    this.wet = wet;
    this.inG = inG;
    this.outG = outG;
    this.satG = satG;
    this.diff = diff;
    this.duckG = duckG;
    this.duckEnv = duckEnv;
    this.wowPh = wowPh;
    this.flutPh = flutPh;
    this.modL = modL;
    this.modR = modR;
    for (const side of this.sides) {
      for (const f of side.bqs) f.flush();
      if (!(Math.abs(side.dcy) > 1e-20) || !Number.isFinite(side.dcy)) side.dcy = 0;
      if (!(Math.abs(side.env) > 1e-20)) side.env = 0;
      if (!Number.isFinite(side.dcx)) side.dcx = 0;
    }
    if (!(Math.abs(this.duckEnv) > 1e-20)) this.duckEnv = 0;
    const sc = this.scope;
    sc[ECHO_SCOPE.timeL] = (((L.d[nL - 1] as number) / sr) * 1000) | 0;
    sc[ECHO_SCOPE.timeR] = (((R.d[nR - 1] as number) / sr) * 1000) | 0;
    sc[ECHO_SCOPE.wetL] = peakL;
    sc[ECHO_SCOPE.wetR] = peakR;
    sc[ECHO_SCOPE.input] = peakIn;
    sc[ECHO_SCOPE.duck] = duckG;
    sc[ECHO_SCOPE.wobble] = wob;
    this.gr = duckG < 0.9999 ? 20 * Math.log10(Math.max(1e-6, duckG)) : 0;
  }
  reset(): void {
    for (const side of this.sides) {
      side.clear();
      side.d.fill(-1);
      side.g.fill(0);
    }
    this.duckEnv = 0;
    this.duckG = 1;
  }
}

/** The wow at a phase (0–1): 1 sine, 2 triangle, 3 drift (from `a` to `b`), 4 warble (a third harmonic on it). */
function wowAt(shape: number, ph: number, a: number, b: number): number {
  switch (shape) {
    case 2:
      return ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph;
    case 3: {
      const e = ph * ph * (3 - 2 * ph);
      return 0.35 * sine(ph) + 0.65 * (a + (b - a) * e);
    }
    case 4:
      return 0.7 * sine(ph) + 0.3 * sine(3 * ph);
    default:
      return sine(ph);
  }
}
