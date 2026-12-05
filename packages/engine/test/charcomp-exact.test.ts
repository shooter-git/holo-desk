import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compressorCurve } from '../src/charcomp.ts';
import { createEffect, type Host } from '../src/fx.ts';

const SR = 48000;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
};

/** Chords that swell past full scale and fall away, with a little noise (fx-unchanged.test.ts's signal). */
function signal(seconds: number, seed0 = 12345): [Float32Array, Float32Array] {
  const n = SR * seconds;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let seed = seed0;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = seed / 4294967296 - 0.5;
    const t = i / SR;
    const k = Math.floor(t / 0.5);
    const tt = t - k * 0.5;
    const env = (tt < 0.35 ? Math.exp(-tt * 6) : 0) * (0.4 + 0.5 * (k % 3));
    const f = [110, 147, 196, 262][k % 4] as number;
    l[i] = (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(2 * Math.PI * f * 2.01 * t) + 0.1 * noise) * env;
    r[i] = (Math.sin(2 * Math.PI * f * 1.002 * t + 0.3) + 0.1 * noise) * env * 0.9;
  }
  return [l, r];
}

const sha = (...arrays: ArrayBufferView[]): string => {
  const h = createHash('sha256');
  for (const a of arrays) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  return h.digest('hex').slice(0, 16);
};

/** The output of the fixed signal, 128 frames at a time as the studio plays it, and the meter's readings. */
function digest(params: Record<string, number>, keyed = false): string {
  const fx = createEffect('charcomp', host);
  if (!fx) throw new Error('charcomp');
  fx.setParams(params);
  const [l, r] = signal(3);
  const [kl, kr] = signal(3, 777);
  const grs = new Float64Array(l.length / 128);
  for (let at = 0, k = 0; at < l.length; at += 128, k++) {
    if (keyed) fx.listen?.(kl.subarray(at, at + 128), kr.subarray(at, at + 128));
    fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    grs[k] = fx.gr;
  }
  return sha(l, r, grs);
}

const OLD: [string, Record<string, number>, boolean?][] = [
  ['defaults', {}],
  [
    'Clean, RMS, auto gain, hard, mixed',
    {
      circuit: 0,
      threshold: -30,
      ratio: 6,
      knee: 80,
      detector: 1,
      autoGain: 1,
      saturation: 2,
      mix: 70,
      attack: 3,
      release: 200,
    },
  ],
  [
    'FET, soft, limited',
    {
      circuit: 1,
      threshold: -28,
      ratio: 8,
      attack: 0.5,
      release: 90,
      knee: 20,
      makeup: 9,
      saturation: 1,
      limiter: 1,
      limit: -2,
    },
  ],
  [
    'VCA, RMS, clipped',
    { circuit: 2, threshold: -24, ratio: 3, attack: 15, release: 300, knee: 50, detector: 1, makeup: 6, saturation: 3 },
  ],
  [
    'Opto, auto gain, limited',
    { circuit: 3, threshold: -26, ratio: 4, attack: 2, release: 120, knee: 60, autoGain: 1, limiter: 1, limit: -6 },
  ],
  ['VCA keyed', { circuit: 2, threshold: -30, ratio: 10, attack: 1, release: 80 }, true],
  ['FET keyed', { circuit: 1, threshold: -36, ratio: 4, attack: 1, release: 80 }, true],
];

const CURVES: [string, Record<string, number>][] = [
  ['Clean', { circuit: 0, threshold: -30, ratio: 6, knee: 80, autoGain: 1, saturation: 2, mix: 70 }],
  ['FET', { circuit: 1, threshold: -28, ratio: 8, knee: 20, makeup: 9, saturation: 1, limiter: 1, limit: -2 }],
  ['VCA', { circuit: 2, threshold: -24, ratio: 3, knee: 50, makeup: 6, saturation: 3 }],
  ['Opto', { circuit: 3, threshold: -26, ratio: 4, knee: 60, autoGain: 1, limiter: 1, limit: -6 }],
];

/** The digests before the Table and Feedback circuits came (a change here changes saved songs). */
const BEFORE: Record<string, string> = {
  defaults: 'd89703f556f380e4',
  'Clean, RMS, auto gain, hard, mixed': '59312dc424caf97c',
  'FET, soft, limited': '14029746f710ff6e',
  'VCA, RMS, clipped': '7e6e366111974d8e',
  'Opto, auto gain, limited': 'f30d112caec96997',
  'VCA keyed': '3815b6a3e4111b4e',
  'FET keyed': '31ac1d8e1e9e3511',
  'curve Clean': 'cbb23db5bafefb3e',
  'curve FET': '792c682589342044',
  'curve VCA': 'e36d91505b5720ca',
  'curve Opto': '1ba48b729c3a66a9',
};

describe('Character Compressor circuits saved songs use', () => {
  for (const [label, params, keyed] of OLD) {
    it(`${label} renders as it always has`, () => {
      expect(digest(params, keyed)).toBe(BEFORE[label]);
    });
  }
  const inputs = new Float64Array(133).map((_, i) => -60 + (66 * i) / 132);
  for (const [label, params] of CURVES) {
    it(`${label} draws the same transfer curve`, () => {
      expect(sha(compressorCurve(params, inputs))).toBe(BEFORE[`curve ${label}`]);
    });
  }
});

const DB = 20 / Math.LN10;
const lin = (db: number) => Math.exp(db / DB);
const dbOf = (x: number) => DB * Math.log(x);

/** The plugin over a signal, 128 frames at a time; the meter's lowest reading too. */
function run(
  params: Record<string, number>,
  l: Float32Array,
  r: Float32Array,
  settings?: Record<string, string>,
): { l: Float32Array; r: Float32Array; gr: number } {
  const fx = createEffect('charcomp', host);
  if (!fx) throw new Error('charcomp');
  fx.setParams(params, settings);
  let gr = 0;
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
    gr = Math.min(gr, fx.gr);
  }
  return { l, r, gr };
}

/** A steady level (dB) for `seconds`: what comes out at the end, against what went in (dB). */
function steadyGain(params: Record<string, number>, level: number, settings?: Record<string, string>): number {
  const n = Math.round(SR * 1.5);
  const l = new Float32Array(n).fill(lin(level));
  const r = l.slice();
  run(params, l, r, settings);
  return dbOf((l[n - 1] as number) / lin(level));
}

const tone = (level: number, seconds: number, f: number): [Float32Array, Float32Array] => {
  const l = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < l.length; i++) l[i] = lin(level) * Math.sin((2 * Math.PI * f * i) / SR);
  return [l, l.slice()];
};

describe('Character Compressor: Table', () => {
  const table = { circuit: 4, attack: 1, release: 50, detTime: 20 };

  it('reads Ratio and Knee from its table: a steady level comes out where the curve says', () => {
    // hard knee: (x / threshold)^-(1 - 1/ratio) over it, exact at a step of the table (here 512/1023)
    const p = { ...table, threshold: -30, ratio: 4, knee: 0 };
    const x = dbOf(512 / 1023);
    const want = -(1 - 1 / 4) * (x + 30);
    expect(steadyGain(p, x)).toBeCloseTo(want, 6);
    // and the window's curve says the same, soft knee too
    for (const knee of [0, 70]) {
      const q = { ...p, knee };
      for (const level of [-40, -24, -12, -3]) {
        const [curve] = compressorCurve(q, [level]);
        expect(steadyGain(q, level)).toBeCloseTo((curve as number) - level, 4);
      }
    }
  });

  it("follows a song's own curve, its last point at Curve Top over the threshold", () => {
    // 51 points, 0 dB falling half a decibel each: -25 dB at the top
    const curve = Array.from({ length: 51 }, (_, k) => -0.5 * k).join(',');
    const p = { ...table, threshold: -20, curveTop: 10, ratio: 30, knee: 0 };
    expect(steadyGain(p, -10, { curve })).toBeCloseTo(-25, 6);
    // 20 dB under the top: the 31st point (read between the table's steps)
    expect(steadyGain(p, -30, { curve })).toBeCloseTo(-15, 1);
    // above its top it holds the last point; far below, the first
    expect(steadyGain(p, 0, { curve })).toBeCloseTo(-25, 6);
    expect(steadyGain(p, -70, { curve })).toBeCloseTo(0, 6);
    // a curve it can't read: Ratio and Knee again
    expect(steadyGain(p, -10, { curve: '0' })).toBeCloseTo(steadyGain(p, -10), 9);
    expect(steadyGain(p, -10, { curve: '0,x,1' })).toBeCloseTo(steadyGain(p, -10), 9);
  });

  it('follows the waveform with Detector Time off, and holds the level with it on', () => {
    const swing = (detTime: number) => {
      const [l, r] = tone(-6, 1, 55);
      const dry = l.slice();
      run({ circuit: 4, threshold: -30, ratio: 8, knee: 0, attack: 0.05, release: 5, detTime }, l, r);
      // the gain over the last cycles, where the tone is loud enough to read it
      let lo = Infinity;
      let hi = 0;
      for (let i = SR / 2; i < SR; i++) {
        if (Math.abs(dry[i] as number) < 0.3) continue;
        const g = Math.abs((l[i] as number) / (dry[i] as number));
        lo = Math.min(lo, g);
        hi = Math.max(hi, g);
      }
      return dbOf(hi / lo);
    };
    expect(swing(0)).toBeGreaterThan(3);
    expect(swing(300)).toBeLessThan(0.5);
  });

  it('lets go faster with Release 2 once the reduction is light', () => {
    const recover = (release2: number) => {
      const n = SR * 3;
      const l = new Float32Array(n);
      for (let i = 0; i < n; i++) l[i] = i < SR / 2 ? 0.9 : 0.01;
      const r = l.slice();
      run({ circuit: 4, threshold: -30, ratio: 8, knee: 0, attack: 1, release: 800, release2, detTime: 0 }, l, r);
      // from the drop: how long until the gain is within 0.05 dB of none
      for (let i = SR / 2; i < n; i++) if (dbOf((l[i] as number) / 0.01) > -0.05) return i - SR / 2;
      return n;
    };
    expect(recover(20)).toBeLessThan(recover(0) * 0.8);
  });
});

describe('Character Compressor: Feedback', () => {
  const loop = { circuit: 5, attack: 1, release: 80, knee: 0 };

  it('rises 1 dB for every Ratio dB just over the threshold, either cell', () => {
    for (const cell of [0, 1]) {
      const p = { ...loop, cell, threshold: -30, ratio: 3, cellFloor: -60 };
      const [a, b] = compressorCurve(p, [-29.99, -29.98]);
      expect(((b as number) - (a as number)) / 0.01).toBeCloseTo(1 / 3, 2);
    }
  });

  it('settles where its curve says, and never goes under its floor', () => {
    const p = { ...loop, threshold: -30, ratio: 8, knee: 60, cellFloor: -12 };
    for (const level of [-40, -28, -18, -6, 0]) {
      const [curve] = compressorCurve(p, [level]);
      expect(steadyGain(p, level)).toBeCloseTo((curve as number) - level, 3);
    }
    const [deep] = compressorCurve({ ...p, threshold: -60, ratio: 30 }, [6]);
    expect(6 - (deep as number)).toBeLessThan(12);
    expect(6 - (deep as number)).toBeGreaterThan(11);
  });

  it('hears a side chain through its own gain', () => {
    const fx = createEffect('charcomp', host);
    if (!fx) throw new Error('charcomp');
    fx.setParams({ ...loop, threshold: -40, ratio: 10 });
    const n = SR;
    const l = new Float32Array(n).fill(0.01);
    const r = l.slice();
    const key = new Float32Array(n).fill(0.9);
    for (let at = 0; at < n; at += 128) {
      fx.listen?.(key.subarray(at, at + 128), key.subarray(at, at + 128));
      fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    }
    expect(dbOf((l[n - 1] as number) / 0.01)).toBeLessThan(-10);
    expect(fx.gr).toBeLessThan(-10);
  });
});

describe('Character Compressor: Table and Feedback together', () => {
  for (const circuit of [4, 5]) {
    const name = circuit === 4 ? 'Table' : 'Feedback';

    it(`${name}: its limiter holds the output at its level, grabbing at once`, () => {
      const [l, r] = tone(0, 1, 200);
      run({ circuit, threshold: -30, ratio: 2, makeup: 18, limiter: 1, limit: -3, release: 40 }, l, r);
      let peak = 0;
      for (const v of l) peak = Math.max(peak, Math.abs(v));
      expect(dbOf(peak)).toBeLessThanOrEqual(-3 + 1e-6);
    });

    it(`${name}: gives a full-scale level back with auto gain`, () => {
      expect(Math.abs(steadyGain({ circuit, threshold: -24, ratio: 4, autoGain: 1, release: 50 }, 0))).toBeLessThan(
        1e-3,
      );
    });

    it(`${name}: passes the sound untouched at a mix of none, and stays finite`, () => {
      const [l, r] = signal(1);
      const dry = l.slice();
      run({ circuit, threshold: -40, ratio: 10, mix: 0, saturation: 1 }, l, r);
      expect(l.every((v, i) => v === dry[i])).toBe(true);
      const [a, b] = signal(1);
      const { gr } = run({ circuit, threshold: -60, ratio: 30, attack: 0.05, release: 5, makeup: 24 }, a, b);
      expect(a.every(Number.isFinite) && b.every(Number.isFinite)).toBe(true);
      expect(gr).toBeLessThan(-6);
    });
  }
});
