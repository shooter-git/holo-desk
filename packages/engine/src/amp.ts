/**
 * Amp: a guitar (or bass) amplifier and its speaker cabinet. The sound goes through a noise gate,
 * the preamp's valve stages (each one clipping a little unevenly, with the coupling between them
 * that keeps the low end tight), the tone controls, a power amp that gives under load, and a
 * cabinet with a microphone in front of it. Everything that distorts runs at four times the sample
 * rate, so what it adds above the top of hearing doesn't fold back down as noise.
 */
import { paramValue } from '@holo/session';
import { Biquad, dbToGain } from './dsp.ts';
import type { Effect, Host } from './fx.ts';
import { Twice } from './oversample.ts';

const DB = 20 / Math.LN10;

/** A valve's soft clipping (tanh, near enough, without the exponentials): ±1 at the rails. */
function soft(u: number): number {
  if (u < -3) return -1;
  if (u > 3) return 1;
  return (u * (27 + u * u)) / (27 + 9 * u * u);
}

interface Model {
  /** The low cut going in (Hz): how tight the low end stays when it's driven. */
  tight: number;
  /** A push in the middle going in (Hz, dB): what makes a lead sing. */
  pushAt: number;
  push: number;
  /** The preamp's gain at Gain 0 and 100 (shared among its stages). */
  gainLow: number;
  gainHigh: number;
  /** Valve stages in the preamp. */
  stages: number;
  /** Each stage's bias (how uneven its clipping is). */
  bias: number;
  /** Between stages: a low cut and a high cut (Hz). */
  coupleLow: number;
  coupleHigh: number;
  /** The tone controls' centers (Hz) and the fixed dip at the middle with all at noon (dB). */
  bassAt: number;
  midAt: number;
  trebleAt: number;
  scoop: number;
  /** How hard the power amp is pushed, and how much its supply gives under load. */
  power: number;
  sag: number;
  /** What brings its level back to where it went in, about, at noon. */
  level: number;
}

const MODELS: Model[] = [
  // Clean: glassy, lots of room before it breaks up, a scooped middle
  {
    tight: 55,
    pushAt: 2400,
    push: 2,
    gainLow: 0.7,
    gainHigh: 14,
    stages: 1,
    bias: 0.12,
    coupleLow: 30,
    coupleHigh: 11000,
    bassAt: 110,
    midAt: 520,
    trebleAt: 3200,
    scoop: -4,
    power: 0.8,
    sag: 0.1,
    level: 0.5,
  },
  // Crunch: a pushed British stack, forward in the middle
  {
    tight: 95,
    pushAt: 900,
    push: 3.5,
    gainLow: 2,
    gainHigh: 90,
    stages: 2,
    bias: 0.22,
    coupleLow: 70,
    coupleHigh: 8200,
    bassAt: 120,
    midAt: 780,
    trebleAt: 3400,
    scoop: 1.5,
    power: 1.3,
    sag: 0.25,
    level: 0.55,
  },
  // Lead: three stages in a row, tight below and singing above
  {
    tight: 130,
    pushAt: 760,
    push: 6,
    gainLow: 6,
    gainHigh: 700,
    stages: 3,
    bias: 0.18,
    coupleLow: 110,
    coupleHigh: 6800,
    bassAt: 130,
    midAt: 700,
    trebleAt: 3000,
    scoop: -1,
    power: 1.1,
    sag: 0.18,
    level: 0.5,
  },
  // Bass: the low end kept whole, a growl when pushed
  {
    tight: 28,
    pushAt: 1200,
    push: 1.5,
    gainLow: 0.8,
    gainHigh: 30,
    stages: 1,
    bias: 0.16,
    coupleLow: 18,
    coupleHigh: 6000,
    bassAt: 80,
    midAt: 420,
    trebleAt: 2400,
    scoop: -1.5,
    power: 1,
    sag: 0.3,
    level: 0.6,
  },
];

type Shape = [kind: 'highpass' | 'lowpass' | 'peak', freq: number, q: number, gain: number];

/** Each cabinet as the filters that draw its response: the thump, the hollow, the bite, and the fall above. */
const CABINETS: Shape[][] = [
  [],
  [
    ['highpass', 92, 0.9, 0],
    ['peak', 135, 1.2, 3],
    ['peak', 450, 1, -3],
    ['peak', 2200, 1.2, 4],
    ['peak', 3600, 2, 3],
    ['peak', 6800, 3, -6],
    ['lowpass', 5200, 0.54, 0],
    ['lowpass', 5200, 1.31, 0],
  ],
  [
    ['highpass', 85, 0.9, 0],
    ['peak', 112, 1.4, 4],
    ['peak', 400, 0.9, -2.5],
    ['peak', 1500, 0.8, 3],
    ['peak', 3000, 1.6, 5],
    ['peak', 7200, 3, -5],
    ['lowpass', 5000, 0.54, 0],
    ['lowpass', 5000, 1.31, 0],
  ],
  [
    ['highpass', 76, 1.1, 0],
    ['peak', 105, 1.6, 5],
    ['peak', 350, 0.8, -4],
    ['peak', 2500, 1, 3],
    ['peak', 4000, 2.2, 4],
    ['peak', 6200, 3, -6],
    ['lowpass', 4600, 0.54, 0],
    ['lowpass', 4600, 1.31, 0],
  ],
  [
    ['highpass', 44, 0.9, 0],
    ['peak', 80, 1.2, 4],
    ['peak', 250, 0.8, -3],
    ['peak', 1200, 0.7, 2],
    ['peak', 2800, 1.5, 3],
    ['peak', 5200, 2.5, -4],
    ['lowpass', 3800, 0.54, 0],
    ['lowpass', 3800, 1.31, 0],
  ],
];
const CAB_FILTERS = 9;

/** One side of the amp: everything with a memory. */
class Side {
  readonly up1 = new Twice();
  readonly up2 = new Twice();
  readonly up3 = new Twice();
  /** Between stages: each one's low cut (what it has let through) and high cut. */
  readonly low = new Float64Array(3);
  readonly high = new Float64Array(3);
  readonly tone = [new Biquad(), new Biquad(), new Biquad(), new Biquad()];
  reset(): void {
    this.up1.reset();
    this.up2.reset();
    this.up3.reset();
    this.low.fill(0);
    this.high.fill(0);
    for (const t of this.tone) t.reset();
  }
}

export class Amp implements Effect {
  gr = 0;
  private model: Model = MODELS[0] as Model;
  private pre = 1;
  private out = 1;
  private gate = 0;
  private gateGain = 1;
  private gateEnv = 0;
  private sagEnv = 0;
  private cab = 0;
  /** How many times the sample rate the valves run at. */
  private over = 4;
  private readonly input = [new Biquad(), new Biquad()];
  private readonly cabinet = Array.from({ length: CAB_FILTERS }, () => new Biquad());
  private cabCount = 0;
  private readonly a = new Side();
  private readonly b = new Side();
  private readonly lowCoef = new Float64Array(3);
  private highCoef = 0;
  private readonly host: Host;
  private made = '';
  constructor(host: Host) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('amp', p, id);
    const sr = this.host.sr;
    const m = MODELS[Math.round(v('model'))] ?? (MODELS[0] as Model);
    this.model = m;
    // (three stages in a row make overtones far above the others': they get twice the room)
    this.over = m.stages >= 3 ? 8 : 4;
    const over = sr * this.over;
    const gain = v('gain') / 100;
    // (shared among the stages: each takes the same share of it)
    this.pre = (m.gainLow * (m.gainHigh / m.gainLow) ** gain) ** (1 / m.stages);
    (this.input[0] as Biquad).set('highpass', m.tight, Math.SQRT1_2, 0, sr);
    (this.input[1] as Biquad).set('peak', m.pushAt, 0.7, m.push, sr);
    for (let s = 0; s < 3; s++) this.lowCoef[s] = 1 - Math.exp((-2 * Math.PI * m.coupleLow * (1 + s * 0.3)) / over);
    this.highCoef = 1 - Math.exp((-2 * Math.PI * m.coupleHigh) / over);
    // the tone controls, ±12 dB each around noon, and Presence above them (they run at the higher rate too)
    const knob = (id: string) => ((v(id) - 50) / 50) * 12;
    for (const side of [this.a, this.b]) {
      (side.tone[0] as Biquad).set('lowshelf', m.bassAt, 0.7, knob('bass'), over);
      (side.tone[1] as Biquad).set('peak', m.midAt, 0.7, m.scoop + knob('mid') * 0.85, over);
      (side.tone[2] as Biquad).set('highshelf', m.trebleAt, 0.7, knob('treble'), over);
      (side.tone[3] as Biquad).set('highshelf', 4200, 0.7, knob('presence') * 0.6, over);
    }
    this.out = dbToGain(v('output')) * m.level;
    const gate = v('gate');
    this.gate = gate <= 0 ? 0 : dbToGain(-80 + gate * 0.5);
    // the cabinet, and where the microphone stands: on the cone's center (bright) out to its edge (dark)
    const cab = Math.round(v('cabinet'));
    const mic = v('mic') / 100;
    const key = `${cab}|${mic}|${sr}`;
    if (key !== this.made) {
      this.made = key;
      const shapes = CABINETS[cab] ?? [];
      this.cabCount = 0;
      for (const [kind, freq, q, db] of shapes)
        (this.cabinet[this.cabCount++] as Biquad).set(
          kind,
          kind === 'lowpass' ? freq * (1.12 - 0.3 * mic) : freq,
          q,
          db,
          sr,
        );
      if (shapes.length) (this.cabinet[this.cabCount++] as Biquad).set('highshelf', 2800, 0.7, 2.5 - 9 * mic, sr);
      if (cab !== this.cab) for (const f of this.cabinet) f.reset();
      this.cab = cab;
    }
  }
  /** One sample through the preamp, the tone controls and the power amp, at four times the rate. */
  private drive(x: number, side: Side, sag: number): number {
    const m = this.model;
    const { pre, lowCoef, highCoef } = this;
    const { low, high, tone } = side;
    let v = x;
    for (let s = 0; s < m.stages; s++) {
      // each stage turns the sound over, so its uneven clipping takes the other half next time
      const bias = s % 2 ? -m.bias : m.bias;
      v = soft(v * pre + bias) - soft(bias);
      // the coupling to the next: no standing offset, the lows held back, the fizz taken off
      const l = (low[s] as number) + (v - (low[s] as number)) * (lowCoef[s] as number);
      low[s] = l;
      v -= l;
      const h = (high[s] as number) + (v - (high[s] as number)) * highCoef;
      high[s] = h;
      v = h;
    }
    (tone[0] as Biquad).run(v);
    (tone[1] as Biquad).run((tone[0] as Biquad).y);
    (tone[2] as Biquad).run((tone[1] as Biquad).y);
    (tone[3] as Biquad).run((tone[2] as Biquad).y);
    // the power amp: pushed, it squares off gently; its supply gives a little under a held chord
    return soft((tone[3] as Biquad).y * m.power * sag) / m.power;
  }
  private one(x: number, side: Side, sag: number): number {
    const { up1, up2 } = side;
    up1.up(x);
    const p = up1.a;
    const q = up1.b;
    up2.up(p);
    const p0 = up2.a;
    const p1 = up2.b;
    const d0 = up2.down(this.pair(p0, side, sag), this.pair(p1, side, sag));
    up2.up(q);
    const q0 = up2.a;
    const q1 = up2.b;
    const d1 = up2.down(this.pair(q0, side, sag), this.pair(q1, side, sag));
    return up1.down(d0, d1);
  }
  /** One sample at four times the rate: driven as it is, or (the models that clip hardest) at twice that again. */
  private pair(x: number, side: Side, sag: number): number {
    if (this.over === 4) return this.drive(x, side, sag);
    const up3 = side.up3;
    up3.up(x);
    const a = up3.a;
    const b = up3.b;
    return up3.down(this.drive(a, side, sag), this.drive(b, side, sag));
  }
  process(l: Float32Array, r: Float32Array, n: number): void {
    const sr = this.host.sr;
    const m = this.model;
    // one side does for both when they are the same (a guitar on a stereo strip)
    let mono = true;
    for (let i = 0; i < n; i++)
      if (l[i] !== r[i]) {
        mono = false;
        break;
      }
    for (const f of this.input) f.process(l, r, n);
    const gate = this.gate;
    const open = 1 - Math.exp(-1 / (0.001 * sr));
    const shut = 1 - Math.exp(-1 / (0.09 * sr));
    const fall = Math.exp(-1 / (0.02 * sr));
    const sagUp = 1 - Math.exp(-1 / (0.012 * sr));
    const sagDown = 1 - Math.exp(-1 / (0.14 * sr));
    let { gateGain, gateEnv, sagEnv } = this;
    const out = this.out;
    for (let i = 0; i < n; i++) {
      let a = l[i] as number;
      let b = r[i] as number;
      const peak = Math.abs(a) > Math.abs(b) ? Math.abs(a) : Math.abs(b);
      if (gate > 0) {
        gateEnv = peak > gateEnv ? peak : gateEnv * fall;
        // (it opens at the threshold and stays open until the sound is half that)
        const want = gateEnv >= gate ? 1 : gateEnv < gate * 0.5 ? 0 : gateGain > 0.5 ? 1 : 0;
        gateGain += (want - gateGain) * (want > gateGain ? open : shut);
        a *= gateGain;
        b *= gateGain;
      }
      sagEnv += (peak - sagEnv) * (peak > sagEnv ? sagUp : sagDown);
      const sag = 1 / (1 + m.sag * Math.min(4, sagEnv * this.pre));
      const ya = this.one(a, this.a, sag) * out;
      l[i] = ya;
      r[i] = mono ? ya : this.one(b, this.b, sag) * out;
    }
    this.gateGain = gateGain;
    this.gateEnv = gateEnv < 1e-12 ? 0 : gateEnv;
    this.sagEnv = sagEnv < 1e-12 ? 0 : sagEnv;
    for (let c = 0; c < this.cabCount; c++) (this.cabinet[c] as Biquad).process(l, r, n);
  }
  reset(): void {
    this.a.reset();
    this.b.reset();
    for (const f of [...this.input, ...this.cabinet]) f.reset();
    this.gateGain = 1;
    this.gateEnv = this.sagEnv = 0;
  }
}

/** A cabinet's response (dB) at each of `freqs`, with the microphone at `mic` (0 center – 1 edge): for the Amp's window. */
export function cabinetResponse(cab: number, mic: number, freqs: ArrayLike<number>, sr: number): Float64Array {
  const out = new Float64Array(freqs.length);
  const shapes = CABINETS[cab] ?? [];
  if (!shapes.length) return out;
  const filters = shapes.map(([kind, freq, q, db]) => {
    const f = new Biquad();
    f.set(kind, kind === 'lowpass' ? freq * (1.12 - 0.3 * mic) : freq, q, db, sr);
    return f;
  });
  const shelf = new Biquad();
  shelf.set('highshelf', 2800, 0.7, 2.5 - 9 * mic, sr);
  filters.push(shelf);
  for (let i = 0; i < freqs.length; i++) {
    const w = (2 * Math.PI * Math.min(freqs[i] as number, sr * 0.499)) / sr;
    const c1 = Math.cos(w);
    const s1 = Math.sin(w);
    const c2 = Math.cos(2 * w);
    const s2 = Math.sin(2 * w);
    let db = 0;
    for (const f of filters) {
      const nr = f.b0 + f.b1 * c1 + f.b2 * c2;
      const ni = -(f.b1 * s1 + f.b2 * s2);
      const dr = 1 + f.a1 * c1 + f.a2 * c2;
      const di = -(f.a1 * s1 + f.a2 * s2);
      db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
    }
    out[i] = db;
  }
  return out;
}

/** The level a steady tone comes out at for the level it goes in at (dB each), through a model's stages alone: for the Amp's window. */
export function ampCurve(model: number, gain: number, inputs: ArrayLike<number>): Float64Array {
  const m = MODELS[model] ?? (MODELS[0] as Model);
  const pre = (m.gainLow * (m.gainHigh / m.gainLow) ** (gain / 100)) ** (1 / m.stages);
  const out = new Float64Array(inputs.length);
  for (let i = 0; i < inputs.length; i++) {
    let v = Math.exp((inputs[i] as number) / DB);
    for (let s = 0; s < m.stages; s++) {
      const bias = s % 2 ? -m.bias : m.bias;
      v = Math.abs(soft(v * pre + bias) - soft(bias));
    }
    v = Math.abs(soft(v * m.power) / m.power) * m.level;
    out[i] = v > 1e-9 ? DB * Math.log(v) : -180;
  }
  return out;
}
