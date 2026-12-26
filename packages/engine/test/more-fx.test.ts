import { defaultParams, PLUGINS, presetParams } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { ampCurve, cabinetResponse } from '../src/amp.ts';
import { dynEqBand } from '../src/bands.ts';
import { CLIPPER_LATENCY, clipCurve } from '../src/clipper.ts';
import { fft } from '../src/fft.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import {
  AN_BANDS,
  AN_CORRELATION,
  AN_INTEGRATED,
  AN_MOMENTARY,
  AN_PEAK_L,
  AN_SHORT,
  AN_TRUE_PEAK,
} from '../src/meters.ts';
import { createMidiEffect, EventList, type MidiHost } from '../src/midifx.ts';
import { EV_OFF, EV_ON } from '../src/protocol.ts';
import { autoFilterResponse } from '../src/sweeps.ts';

// The plugins added beside the first thirty-two: what each one does to a sound, measured.

const SR = 48000;
let frame = 0;
const host: Host = {
  sr: SR,
  lowLatency: false,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => frame,
  clip: () => undefined,
  beatAt: () => frame / (SR * 0.5),
};

const NEW = [
  'dyneq',
  'multiband',
  'deesser',
  'transient',
  'flanger',
  'autofilter',
  'vocoder',
  'amp',
  'pitchshift',
  'gain',
  'tuner',
  'analyzer',
  'imager',
  'clipper',
  'tapecolor',
  'vinylcolor',
  'shaper',
  'tamer',
  'precisioneq',
  'buscomp',
  'passiveeq',
  'expander',
  'punchcomp',
  'colorbox',
  'wrecker',
];

type Keyed = Effect & { listen?: (l: Float32Array | null, r: Float32Array | null) => void };

function make(type: string, params: Record<string, number> = {}): Keyed {
  const fx = createEffect(type, host);
  if (!fx) throw new Error(type);
  fx.setParams({ ...defaultParams(type), ...params });
  return fx;
}

/** A plugin over two channels in place, 128 frames at a time (with a side chain, if given); its deepest reduction. */
function run(fx: Keyed, l: Float32Array, r: Float32Array, key?: Float32Array): number {
  const kl = new Float32Array(128);
  const kr = new Float32Array(128);
  if (key) fx.listen?.(kl, kr);
  let gr = 0;
  frame = 0;
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    if (key) {
      kl.set(key.subarray(at, at + n));
      kr.set(key.subarray(at, at + n));
    }
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
    gr = Math.min(gr, fx.gr);
    frame += n;
  }
  return gr;
}

const sine = (f: number, db: number, seconds: number, phase = 0) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (db / 20) * Math.sin((2 * Math.PI * f * i) / SR + phase),
  );

function noiseOf(seed: number) {
  let s = seed >>> 0 || 1;
  return (db: number, seconds: number) =>
    Float32Array.from({ length: Math.round(SR * seconds) }, () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return ((s / 0x100000000) * 2 - 1) * 10 ** (db / 20) * Math.sqrt(3);
    });
}

const rmsDb = (x: Float32Array, from = 0, to = x.length) => {
  const a = Math.round(from);
  const b = Math.round(to);
  let sum = 0;
  for (let i = a; i < b; i++) sum += (x[i] as number) ** 2;
  return 10 * Math.log10(sum / (b - a) + 1e-30);
};
const peakDb = (x: Float32Array, from = 0, to = x.length) => {
  const a = Math.round(from);
  const b = Math.round(to);
  let p = 0;
  for (let i = a; i < b; i++) p = Math.max(p, Math.abs(x[i] as number));
  return 20 * Math.log10(p + 1e-30);
};

const N = 32768;
const binOf = (f: number) => Math.round((f * N) / SR);
/** The last 32768 frames as a spectrum (dB; a full-scale sine's peak bin reads 0). */
function spectrum(x: Float32Array): Float64Array {
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const o = x.length - N;
  for (let i = 0; i < N; i++) re[i] = (x[o + i] as number) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  fft(re, im);
  return Float64Array.from(
    { length: N / 2 },
    (_, i) => 10 * Math.log10(((re[i] as number) ** 2 + (im[i] as number) ** 2) / (N / 4) ** 2 + 1e-30),
  );
}
/** A tone's level in a spectrum: the power around its bin, as the level of the tone that put it there. */
function toneDb(s: Float64Array, f: number): number {
  let p = 0;
  for (let i = binOf(f) - 4; i <= binOf(f) + 4; i++) p += 10 ** ((s[i] as number) / 10);
  // (the window spreads a tone's power over one and a half bins' worth)
  return 10 * Math.log10(p / 1.5 + 1e-30);
}
/** The power within a few bins of any of `freqs`, and everywhere else (dB). */
function near(s: Float64Array, freqs: number[], width = 10): { tones: number; rest: number } {
  const bins = freqs.map(binOf);
  let tones = 0;
  let rest = 0;
  for (let i = binOf(20); i < N / 2; i++) {
    const p = 10 ** ((s[i] as number) / 10);
    if (bins.some((b) => Math.abs(i - b) <= width)) tones += p;
    else rest += p;
  }
  return { tones: 10 * Math.log10(tones + 1e-30), rest: 10 * Math.log10(rest + 1e-30) };
}
/** A plugin's response to a click at each of `freqs` (dB). */
function response(type: string, params: Record<string, number>, freqs: number[]): number[] {
  const size = 65536;
  const l = new Float32Array(size);
  const r = new Float32Array(size);
  l[0] = r[0] = 1;
  run(make(type, params), l, r);
  const re = Float64Array.from(l);
  const im = new Float64Array(size);
  fft(re, im);
  return freqs.map((f) => {
    const b = Math.round((f * size) / SR);
    return 10 * Math.log10((re[b] as number) ** 2 + (im[b] as number) ** 2 + 1e-30);
  });
}

describe('every new plugin', () => {
  it('is in the table and in the engine, with its presets', () => {
    for (const type of NEW) {
      const def = PLUGINS.find((p) => p.type === type);
      expect(def, type).toBeTruthy();
      expect(createEffect(type, host), type).toBeTruthy();
      for (const preset of def?.presets ?? []) {
        // a preset names settings the plugin has, within their ranges
        for (const [id, value] of Object.entries(preset.params)) {
          const p = def?.params.find((x) => x.id === id);
          expect(p, `${type} "${preset.name}" ${id}`).toBeTruthy();
          expect(value, `${type} "${preset.name}" ${id}`).toBeGreaterThanOrEqual(p?.min ?? 0);
          expect(value, `${type} "${preset.name}" ${id}`).toBeLessThanOrEqual(p?.max ?? 0);
        }
      }
    }
    for (const type of ['chord', 'repeat']) {
      expect(PLUGINS.find((p) => p.type === type)?.kind).toBe('midi');
    }
  });

  it('gives silence for silence and stays finite and under control, at its defaults and in every preset', () => {
    const noise = noiseOf(5);
    for (const type of NEW) {
      const def = PLUGINS.find((p) => p.type === type);
      const sets = [{ name: 'default', params: {} }, ...(def?.presets ?? [])];
      for (const set of sets) {
        const params = set.name === 'default' ? {} : (presetParams(type, set.name) ?? {});
        const zl = new Float32Array(SR / 2);
        const zr = new Float32Array(SR / 2);
        run(make(type, params), zl, zr);
        expect(peakDb(zl), `${type} "${set.name}" on silence`).toBeLessThan(-100);
        const l = sine(220, -12, 1);
        const r = sine(220, -12, 1, 0.3);
        const hiss = noise(-28, 1);
        for (let i = 0; i < l.length; i++) {
          l[i] = (l[i] as number) + (hiss[i] as number);
          r[i] = (r[i] as number) + (hiss[i] as number);
        }
        run(make(type, params), l, r);
        expect(
          l.every((v) => Number.isFinite(v)) && r.every((v) => Number.isFinite(v)),
          `${type} "${set.name}" finite`,
        ).toBe(true);
        expect(peakDb(l), `${type} "${set.name}" peak`).toBeLessThan(6);
      }
    }
  }, 60_000);

  it('starts again from nothing on reset', () => {
    const noise = noiseOf(9);
    for (const type of NEW) {
      const fx = make(type);
      const first = noise(-18, 0.25);
      const firstR = first.slice();
      const again = first.slice();
      const againR = first.slice();
      run(fx, first, firstR);
      fx.reset();
      // (a reset plugin plays the same sound the same way again; the analyzer and tuner pass it through anyway)
      run(fx, again, againR);
      let worst = 0;
      for (let i = 0; i < first.length; i++)
        worst = Math.max(worst, Math.abs((first[i] as number) - (again[i] as number)));
      // the flanger's and auto filter's sweeps start where they were set down: those two are let off
      if (type !== 'vocoder') expect(worst, type).toBeLessThan(type === 'pitchshift' ? 0.5 : 1e-3);
    }
  });
});

describe('Multiband Compressor', () => {
  const F = [30, 60, 120, 250, 500, 900, 2000, 5000, 8000, 12000, 18000];
  it('adds its four bands back up flat, mixed with the dry sound too', () => {
    const flat = { r1: 1, r2: 1, r3: 1, r4: 1 };
    for (const db of response('multiband', flat, F)) expect(Math.abs(db)).toBeLessThan(0.01);
    for (const db of response('multiband', { ...flat, mix: 50 }, F)) expect(Math.abs(db)).toBeLessThan(0.01);
    // and wherever its crossovers are put, in any order
    for (const db of response('multiband', { ...flat, xLow: 400, xMid: 320, xHigh: 2100 }, F))
      expect(Math.abs(db)).toBeLessThan(0.01);
  });

  it('compresses the band a sound is in and leaves the others', () => {
    const l = sine(60, -6, 2);
    const high = sine(3000, -40, 2);
    for (let i = 0; i < l.length; i++) l[i] = (l[i] as number) + (high[i] as number);
    const r = l.slice();
    const fx = make('multiband', { t1: -30, r1: 10, a1: 5 });
    const gr = run(fx, l, r);
    const s = spectrum(l);
    expect(toneDb(s, 60)).toBeLessThan(-20);
    expect(toneDb(s, 60)).toBeGreaterThan(-26);
    expect(Math.abs(toneDb(s, 3000) + 40)).toBeLessThan(0.3);
    expect(gr).toBeLessThan(-14);
    // its readings: the low band's reduction, none in the others; then each band's level
    const scope = fx.scope as Float32Array;
    expect(scope[0]).toBeLessThan(-14);
    expect(scope[1]).toBe(0);
    expect(scope[2]).toBe(0);
    expect(scope[4]).toBeGreaterThan(-8);
    expect(scope[6]).toBeLessThan(-36);
  });

  it('leaves a band that is switched off as it is', () => {
    const l = sine(60, -6, 1);
    const r = l.slice();
    run(make('multiband', { t1: -40, r1: 20, on1: 0 }), l, r);
    expect(Math.abs(rmsDb(l, SR / 2) + 9.03)).toBeLessThan(0.1);
  });
});

describe('De-esser', () => {
  const both = () => {
    const l = sine(7000, -12, 1);
    const low = sine(300, -12, 1);
    for (let i = 0; i < l.length; i++) l[i] = (l[i] as number) + (low[i] as number);
    return l;
  };
  it('turns the top down and leaves the body (Split), or turns it all down (Wide), by no more than its range', () => {
    const l = both();
    const gr = run(make('deesser', { freq: 6500, threshold: -30, range: 10 }), l, l.slice());
    const s = spectrum(l);
    expect(gr).toBeCloseTo(-10, 1);
    expect(toneDb(s, 7000)).toBeLessThan(-12 - 7);
    expect(Math.abs(toneDb(s, 300) + 12)).toBeLessThan(0.3);
    const w = both();
    run(make('deesser', { freq: 6500, threshold: -30, range: 10, mode: 1 }), w, w.slice());
    const sw = spectrum(w);
    expect(Math.abs(toneDb(sw, 7000) + 22)).toBeLessThan(1);
    expect(Math.abs(toneDb(sw, 300) + 22)).toBeLessThan(1);
  });

  it('does nothing to a sound with no top, and is flat while it waits', () => {
    const l = sine(300, -6, 1);
    const gr = run(make('deesser'), l, l.slice());
    expect(gr).toBeGreaterThan(-0.01);
    expect(Math.abs(rmsDb(l, SR / 2) + 9.03)).toBeLessThan(0.05);
    for (const db of response('deesser', { threshold: 0 }, [60, 500, 4000, 6500, 12000]))
      expect(Math.abs(db)).toBeLessThan(0.01);
  });

  it('plays what it hears on Listen', () => {
    const l = both();
    run(make('deesser', { listen: 1 }), l, l.slice());
    const s = spectrum(l);
    expect(toneDb(s, 300)).toBeLessThan(-60);
    expect(toneDb(s, 7000)).toBeGreaterThan(-16);
  });
});

describe('Transient Shaper', () => {
  /** Hits of a decaying tone, every other one a quarter as loud. */
  const hits = () => {
    const x = new Float32Array(SR * 2);
    for (let k = 0; k < 4; k++)
      for (let i = 0; i < 20000; i++)
        x[k * 24000 + 100 + i] =
          (x[k * 24000 + 100 + i] as number) +
          Math.sin((2 * Math.PI * 180 * i) / SR) * Math.exp(-i / 4000) * 0.4 * (k % 2 ? 0.25 : 1);
    return x;
  };
  const shape = (params: Record<string, number>) => {
    const l = hits();
    run(make('transient', params), l, l.slice());
    const at = (o: number) => ({ front: peakDb(l, o, o + 400), tail: rmsDb(l, o + 6000, o + 12000) });
    return { loud: at(48100), quiet: at(72100) };
  };
  it('lifts or softens the front of a hit, a quiet one as much as a loud one', () => {
    const flat = shape({});
    const up = shape({ attack: 100 });
    const down = shape({ attack: -100 });
    for (const which of ['loud', 'quiet'] as const) {
      expect(up[which].front - flat[which].front, which).toBeGreaterThan(9);
      expect(down[which].front - flat[which].front, which).toBeLessThan(-7);
    }
    expect(Math.abs(up.loud.front - flat.loud.front - (up.quiet.front - flat.quiet.front))).toBeLessThan(1.5);
  });

  it('lifts or drops what rings after it, and leaves a steady sound alone', () => {
    const flat = shape({});
    expect(shape({ sustain: 100 }).loud.tail - flat.loud.tail).toBeGreaterThan(10);
    expect(shape({ sustain: -100 }).loud.tail - flat.loud.tail).toBeLessThan(-10);
    const l = sine(440, -12, 2);
    run(make('transient', { attack: 100, sustain: 100 }), l, l.slice());
    expect(Math.abs(rmsDb(l, SR) + 15.05)).toBeLessThan(0.3);
  });
});

describe('Flanger', () => {
  it('is a comb: notches where the copy is half a wave late', () => {
    const [a, notch, peak, notch2] = response(
      'flanger',
      { depth: 0, delay: 1, feedback: 0, rate: 0.02 },
      [250, 500, 1000, 1500],
    ) as [number, number, number, number];
    expect(notch).toBeLessThan(-40);
    expect(notch2).toBeLessThan(-40);
    // (half way at equal power: where the two agree they add to 3 dB over)
    expect(peak).toBeCloseTo(3, 0);
    expect(a).toBeCloseTo(0, 0);
  });

  it('keeps a sound about as loud at its defaults, and stays in hand with the feedback all the way up', () => {
    const noise = noiseOf(3);
    const l = noise(-18, 3);
    const r = noise(-18, 3);
    run(make('flanger'), l, r);
    expect(Math.abs(rmsDb(l, SR) + 18)).toBeLessThan(2.5);
    const hard: Record<string, number>[] = [
      { feedback: 95, depth: 100 },
      { feedback: -95, depth: 100, mode: 1 },
    ];
    for (const params of hard) {
      const x = noise(-18, 3);
      run(make('flanger', params), x, x.slice());
      expect(peakDb(x)).toBeLessThan(0);
    }
  });
});

describe('Auto Filter', () => {
  const at = [100, 500, 1000, 2000, 4000, 8000];
  it('is the filter its window draws, still', () => {
    for (const [type, slope, resonance] of [
      [0, 1, 0],
      [0, 0, 0],
      [1, 1, 0],
      [2, 0, 50],
      [3, 0, 30],
    ] as const) {
      const got = response('autofilter', { type, slope, cutoff: 1000, resonance, lfoDepth: 0 }, at);
      const drawn = autoFilterResponse(type, slope === 1, 1000, resonance, at);
      // (what resonance costs the rest of the sound is in the plugin, not the drawing)
      const q = Math.SQRT1_2 * (24 / Math.SQRT1_2) ** (resonance / 100);
      const cost = 20 * Math.log10((Math.SQRT1_2 / q) ** 0.35);
      got.forEach((db, i) => {
        // (the drawing is the filter as a circuit; the plugin's bends a little toward the top of the band)
        if ((drawn[i] as number) > -30)
          expect(Math.abs(db - cost - (drawn[i] as number)), `type ${type} at ${at[i]} Hz`).toBeLessThan(1.2);
      });
    }
    // 24 dB an octave: two octaves up, 48 dB down
    const [, , , , two] = response('autofilter', { type: 0, slope: 1, cutoff: 1000, resonance: 0, lfoDepth: 0 }, at);
    expect(two).toBeCloseTo(-48, -1);
  });

  it('opens to its side chain and closes again', () => {
    const pad = noiseOf(4)(-18, 2);
    const key = new Float32Array(SR * 2);
    for (let i = SR; i < SR * 1.25; i++) key[i] = 0.5 * Math.sin((2 * Math.PI * 100 * i) / SR);
    const fx = make('autofilter', { cutoff: 200, lfoDepth: 0, envDepth: 70, attack: 2, release: 100, resonance: 0 });
    run(fx, pad, pad.slice(), key);
    const before = rmsDb(pad, SR / 2, SR - 1000);
    expect(rmsDb(pad, SR + 2000, SR * 1.25) - before).toBeGreaterThan(8);
    expect(Math.abs(rmsDb(pad, SR * 1.6, SR * 1.95) - before)).toBeLessThan(1.5);
  });

  it('sweeps with its LFO, and says where it is', () => {
    const l = noiseOf(6)(-18, 2);
    const fx = make('autofilter', { cutoff: 800, lfoDepth: 100, rate: 3, resonance: 20 });
    const seen: number[] = [];
    for (let o = 0; o < l.length; o += 128) {
      const part = l.subarray(o, o + 128);
      fx.process(part, part.slice(), 128);
      seen.push((fx.scope as Float32Array)[0] as number);
    }
    expect(Math.min(...seen)).toBeLessThan(120);
    expect(Math.max(...seen)).toBeGreaterThan(5000);
  });
});

describe('Vocoder', () => {
  const saw = (f: number, seconds: number) =>
    Float32Array.from({ length: SR * seconds }, (_, i) => 2 * (((f * i) / SR) % 1) - 1);
  it('plays its carrier where the voice is', () => {
    const carrier = noiseOf(8)(-12, 2);
    const voice = sine(1000, -12, 2);
    run(make('vocoder', { sibilance: 0 }), carrier, carrier.slice(), voice);
    const s = spectrum(carrier);
    const band = (lo: number, hi: number) => {
      let p = 0;
      for (let i = binOf(lo); i <= binOf(hi); i++) p += 10 ** ((s[i] as number) / 10);
      return 10 * Math.log10(p);
    };
    expect(band(800, 1250) - band(100, 600)).toBeGreaterThan(18);
    expect(band(800, 1250) - band(2000, 8000)).toBeGreaterThan(18);
  });

  it('is silent while the voice is, and about as loud as its carrier under an ordinary voice', () => {
    const carrier = new Float32Array(SR * 3);
    for (const f of [110, 164.8, 220, 277.2, 329.6]) {
      const s = saw(f, 3);
      for (let i = 0; i < carrier.length; i++) carrier[i] = (carrier[i] as number) + (s[i] as number) * 0.1;
    }
    const voice = noiseOf(2)(-18, 3);
    let lp = 0;
    for (let i = 0; i < voice.length; i++) {
      lp += ((voice[i] as number) - lp) * 0.15;
      voice[i] = i < SR ? 0 : lp * 2.2;
    }
    const level = rmsDb(carrier);
    for (const bands of [0, 2, 5]) {
      const l = carrier.slice();
      run(make('vocoder', { bands, sibilance: 0 }), l, l.slice(), voice);
      expect(rmsDb(l, SR / 4, SR - 2000), `${bands}`).toBeLessThan(-90);
      expect(Math.abs(rmsDb(l, SR * 1.5) - level), `${bands}`).toBeLessThan(6);
    }
  });

  it('alone on a track, is the track speaking through a buzz', () => {
    const voice = noiseOf(7)(-18, 2);
    const fx = make('vocoder', { voice: 1, carrier: 3, note: 45, sibilance: 0 });
    run(fx, voice, voice.slice());
    const s = spectrum(voice);
    // the buzz's note (A2, 110 Hz) and its overtones, not the noise that went in
    const q = near(
      s,
      Array.from({ length: 80 }, (_, k) => 110 * (k + 1)),
      4,
    );
    expect(q.tones - q.rest).toBeGreaterThan(8);
    expect((fx.scope as Float32Array)[0]).toBe(16);
  });
});

describe('Amp', () => {
  it('adds overtones and next to nothing else: what it makes above the top of hearing does not come back down', () => {
    for (const [model, gain] of [
      [0, 50],
      [1, 50],
      [2, 60],
      [2, 100],
      [3, 50],
    ] as const) {
      for (const f of [220.3, 4186.3]) {
        const l = sine(f, -12, 1.5);
        run(make('amp', { model, gain, cabinet: 0 }), l, l.slice());
        const overtones = Array.from({ length: Math.floor(23900 / f) }, (_, k) => f * (k + 1));
        const q = near(spectrum(l), overtones, 8);
        expect(q.rest - q.tones, `model ${model} gain ${gain} at ${f} Hz`).toBeLessThan(-50);
        // and it distorts: the overtones are there
        const s = spectrum(l);
        if (gain >= 50 && model > 0 && f < 1000) expect(toneDb(s, f * 3) - toneDb(s, f)).toBeGreaterThan(-30);
      }
    }
  });

  it('keeps a played note near the level it came in at with Gain at noon, and carries no offset', () => {
    for (const model of [0, 1, 2, 3]) {
      const l = sine(196, -12, 1);
      run(make('amp', { model }), l, l.slice());
      expect(Math.abs(rmsDb(l, SR / 2) + 15), `model ${model}`).toBeLessThan(7);
      let dc = 0;
      for (let i = SR / 2; i < l.length; i++) dc += l[i] as number;
      expect(Math.abs(dc / (SR / 2)), `model ${model}`).toBeLessThan(1e-3);
    }
  });

  it('shuts its gate on the hum between notes', () => {
    const hum = () => sine(60, -60, 2);
    const open = hum();
    run(make('amp', { model: 2, gain: 80, gate: 0 }), open, open.slice());
    const shut = hum();
    run(make('amp', { model: 2, gain: 80, gate: 50 }), shut, shut.slice());
    expect(rmsDb(open, SR)).toBeGreaterThan(-80);
    expect(rmsDb(shut, SR)).toBeLessThan(-120);
  });

  it('plays each side of a stereo sound by itself, and one side for both when they are the same', () => {
    const l = sine(196, -12, 0.5);
    const r = sine(311, -12, 0.5);
    run(make('amp', { model: 1 }), l, r);
    const alone = sine(311, -12, 0.5);
    run(make('amp', { model: 1 }), alone, alone.slice());
    // (the supply both sides share gives a little more under two notes than under one)
    expect(Math.abs(rmsDb(r, 12000) - rmsDb(alone, 12000))).toBeLessThan(1);
  });

  it('draws the cabinet it plays, and its stages', () => {
    const at = [80, 200, 1000, 3000, 9000];
    for (const cab of [1, 2, 3, 4]) {
      const drawn = cabinetResponse(cab, 0.3, at, SR);
      // a cabinet has no top: far down by 9 kHz, and a bump where its cone booms
      expect(drawn[4]).toBeLessThan(-20);
      expect(Math.max(drawn[0] as number, drawn[1] as number)).toBeGreaterThan(0);
    }
    expect(Array.from(cabinetResponse(0, 0.3, at, SR))).toEqual([0, 0, 0, 0, 0]);
    // the microphone toward the edge: darker
    expect(cabinetResponse(3, 1, [4000], SR)[0] as number).toBeLessThan(
      (cabinetResponse(3, 0, [4000], SR)[0] as number) - 5,
    );
    const curve = ampCurve(2, 80, [-60, -40, -20, 0]);
    // a lead flattens off: 20 dB more in gives a lot less than 20 dB more out, up top
    expect((curve[3] as number) - (curve[2] as number)).toBeLessThan(3);
    expect((curve[1] as number) - (curve[0] as number)).toBeGreaterThan((curve[3] as number) - (curve[2] as number));
  });
});

describe('Pitch Shifter', () => {
  it('moves a note to the pitch asked for, cleanly, at every grain', () => {
    for (const grain of [0, 1, 2])
      for (const [f, semitones] of [
        [440, 12],
        [440, -12],
        [440, 7],
        [110, 12],
        [220, 3],
        [1760, -7],
      ] as const) {
        const l = sine(f, -12, 3);
        run(make('pitchshift', { semitones, grain }), l, l.slice());
        const want = f * 2 ** (semitones / 12);
        const q = near(spectrum(l), [want]);
        expect(q.rest - q.tones, `grain ${grain}: ${f} Hz by ${semitones}`).toBeLessThan(-35);
        expect(Math.abs(rmsDb(l, SR) + 15.05), `grain ${grain}: ${f} Hz by ${semitones}`).toBeLessThan(0.5);
      }
  });

  it('moves a chord, each note by the same interval', () => {
    const notes = [261.6, 329.6, 392];
    const l = new Float32Array(SR * 3);
    for (const f of notes) {
      const s = sine(f, -18, 3);
      for (let i = 0; i < l.length; i++) l[i] = (l[i] as number) + (s[i] as number);
    }
    run(make('pitchshift', { semitones: 5, grain: 2 }), l, l.slice());
    const q = near(
      spectrum(l),
      notes.map((f) => f * 2 ** (5 / 12)),
    );
    expect(q.rest - q.tones).toBeLessThan(-28);
  });

  it('spreads the two sides apart, and passes the sound through where nothing is asked', () => {
    const l = sine(440, -12, 3);
    const r = l.slice();
    run(make('pitchshift', { spread: 20 }), l, r);
    const below = near(spectrum(l), [440 * 2 ** (-20 / 1200)], 3);
    const above = near(spectrum(r), [440 * 2 ** (20 / 1200)], 3);
    expect(below.tones).toBeGreaterThan(-14);
    expect(above.tones).toBeGreaterThan(-14);
    expect(toneDb(spectrum(l), 440 * 2 ** (20 / 1200))).toBeLessThan(toneDb(spectrum(r), 440 * 2 ** (20 / 1200)) - 3);
    const same = sine(440, -12, 1);
    run(make('pitchshift'), same, same.slice());
    const q = near(spectrum(same.subarray(0, SR)), [440]);
    expect(q.rest - q.tones).toBeLessThan(-60);
  });
});

describe('Gain', () => {
  it('sets the level, turns a side over, and does what its mode says with the two sides', () => {
    const go = (params: Record<string, number>) => {
      const l = sine(300, -12, 0.5);
      const r = sine(500, -18, 0.5);
      run(make('gain', params), l, r);
      return [l, r] as const;
    };
    const [up] = go({ gain: 6 });
    expect(rmsDb(up, 12000)).toBeCloseTo(-15.05 + 6, 1);
    const [flipped] = go({ invL: 1 });
    const [plain] = go({});
    expect((flipped[20000] as number) + (plain[20000] as number)).toBeCloseTo(0, 6);
    const [ml, mr] = go({ mode: 1 });
    expect(Array.from(ml.subarray(20000, 20010))).toEqual(Array.from(mr.subarray(20000, 20010)));
    const [ll, lr] = go({ mode: 2 });
    expect(
      toneDb(spectrum(new Float32Array([...new Float32Array(N), ...lr]).subarray(lr.length)), 300),
    ).toBeGreaterThan(-30);
    expect(rmsDb(ll, 12000)).toBeCloseTo(rmsDb(lr, 12000), 3);
    const [sl, sr] = go({ mode: 4 });
    expect(rmsDb(sl, 12000)).toBeCloseTo(-21.05, 1);
    expect(rmsDb(sr, 12000)).toBeCloseTo(-15.05, 1);
    // Side: what the two share is gone
    const a = sine(300, -12, 0.5);
    run(make('gain', { mode: 5 }), a, a.slice());
    expect(peakDb(a, 12000)).toBeLessThan(-100);
  });

  it('takes out an offset with its DC filter', () => {
    const l = new Float32Array(SR).fill(0.25);
    run(make('gain', { dc: 1 }), l, l.slice());
    expect(Math.abs(l[SR - 1] as number)).toBeLessThan(1e-3);
  });
});

describe('Tuner', () => {
  const heard = (x: Float32Array, params: Record<string, number> = {}) => {
    const fx = make('tuner', params);
    run(fx, x, x.slice());
    return fx.scope as Float32Array;
  };
  it("names a pitch to well within a cent, from a bass's low B to the top of a guitar", () => {
    for (const f of [30.87, 41.2, 82.41, 110, 146.83, 196, 246.94, 329.63, 440, 987.77, 1318.5]) {
      const scope = heard(sine(f, -18, 1));
      expect(Math.abs(1200 * Math.log2((scope[0] as number) / f)), `${f} Hz`).toBeLessThan(0.1);
      expect(scope[1]).toBeGreaterThan(0.95);
    }
  });

  it('finds the note under a bright wave, and under its own overtones', () => {
    for (const f of [41.2, 82.41, 110, 196, 329.63, 440]) {
      const sawtooth = Float32Array.from({ length: SR }, (_, i) => (2 * (((f * i) / SR + 0.3) % 1) - 1) * 0.1);
      expect(Math.abs(1200 * Math.log2((heard(sawtooth)[0] as number) / f)), `saw ${f} Hz`).toBeLessThan(3);
      // a string: a weak fundamental under stronger overtones
      const string = new Float32Array(SR);
      for (const [k, a] of [
        [1, 0.3],
        [2, 1],
        [3, 0.7],
        [4, 0.4],
        [5, 0.2],
      ] as const)
        for (let i = 0; i < SR; i++)
          string[i] = (string[i] as number) + 0.05 * a * Math.sin((2 * Math.PI * f * k * i) / SR + k);
      expect(Math.abs(1200 * Math.log2((heard(string)[0] as number) / f)), `string ${f} Hz`).toBeLessThan(0.5);
    }
  });

  it('says nothing for noise or near silence, passes the sound through, and mutes it when asked', () => {
    expect(heard(noiseOf(1)(-20, 1))[0]).toBe(0);
    expect(heard(sine(440, -80, 1))[0]).toBe(0);
    const l = sine(440, -12, 0.25);
    const was = l.slice();
    const scope = heard(l, { ref: 442 });
    expect(Array.from(l)).toEqual(Array.from(was));
    expect(scope[3]).toBe(442);
    heard(l, { mute: 1 });
    expect(peakDb(l)).toBeLessThan(-200);
  });
});

describe('Analyzer', () => {
  const read = (l: Float32Array, r: Float32Array) => {
    const fx = make('analyzer');
    const was = l.slice();
    run(fx, l, r);
    expect(Array.from(l.subarray(0, 64))).toEqual(Array.from(was.subarray(0, 64)));
    return fx.scope as Float32Array;
  };
  it('reads loudness as BS.1770 defines it: a 997 Hz sine on both sides at -23 dBFS is -23 LUFS', () => {
    const l = sine(997, -23, 6);
    const scope = read(l, l.slice());
    expect(scope[AN_MOMENTARY]).toBeCloseTo(-23, 1);
    expect(scope[AN_SHORT]).toBeCloseTo(-23, 1);
    expect(scope[AN_INTEGRATED]).toBeCloseTo(-23, 1);
    expect(scope[AN_PEAK_L]).toBeCloseTo(-23, 1);
    expect(scope[AN_TRUE_PEAK]).toBeCloseTo(-23, 1);
    expect(scope[AN_CORRELATION]).toBeCloseTo(1, 2);
    // the spectrum: the tone's band at the tone's level, and nothing far from it
    let top = -200;
    let at = 0;
    for (let b = 0; b < 120; b++)
      if ((scope[AN_BANDS + b] as number) > top) {
        top = scope[AN_BANDS + b] as number;
        at = b;
      }
    expect(Math.abs(20 * 1000 ** ((at + 0.5) / 120) - 997)).toBeLessThan(60);
    expect(top).toBeCloseTo(-23, 0);
    expect(scope[AN_BANDS + 20]).toBeLessThan(-100);
    expect(scope[AN_BANDS + 100]).toBeLessThan(-100);
  });

  it('gates the integrated loudness: silence after the music does not pull it down', () => {
    const l = new Float32Array(SR * 8);
    l.set(sine(997, -20, 4));
    const scope = read(l, l.slice());
    expect(scope[AN_INTEGRATED]).toBeCloseTo(-20, 0);
    expect(scope[AN_MOMENTARY]).toBeLessThan(-60);
  });

  it('reads the peak between the samples, and how alike the two sides are', () => {
    // a quarter of the sample rate, its crests between the samples: 3 dB over what the samples show
    const l = sine(12000, 0, 1, Math.PI / 4);
    const scope = read(l, l.slice());
    expect(scope[AN_PEAK_L]).toBeCloseTo(-3.01, 1);
    expect(Math.abs(scope[AN_TRUE_PEAK] as number)).toBeLessThan(0.3);
    expect(read(sine(300, -12, 1), sine(300, -12, 1, Math.PI))[AN_CORRELATION]).toBeCloseTo(-1, 2);
    const noise = noiseOf(11);
    expect(Math.abs(read(noise(-20, 2), noise(-20, 2))[AN_CORRELATION] as number)).toBeLessThan(0.1);
  });
});

describe('Dynamic EQ', () => {
  it('moves a band only while that band is loud, by its Dynamic at most', () => {
    const params = { on1: 0, on2: 0, on4: 0, f3: 3000, q3: 2, th3: -30, rg3: -9 };
    const loud = sine(3000, -12, 1);
    const low = sine(200, -12, 1);
    for (let i = 0; i < loud.length; i++) loud[i] = (loud[i] as number) + (low[i] as number);
    const fx = make('dyneq', params);
    run(fx, loud, loud.slice());
    const s = spectrum(loud.subarray(0, SR));
    expect(toneDb(s, 3000)).toBeCloseTo(-21, 0);
    expect(Math.abs(toneDb(s, 200) + 12)).toBeLessThan(0.3);
    expect((fx.scope as Float32Array)[2]).toBeCloseTo(-9, 0);
    const quiet = sine(3000, -40, 1);
    run(make('dyneq', params), quiet, quiet.slice());
    expect(toneDb(spectrum(quiet.subarray(0, SR)), 3000)).toBeCloseTo(-40, 0);
  });

  it('is a plain equalizer where a band has a gain and no Dynamic, as its window draws it', () => {
    const at = [100, 1000, 3000, 9000];
    const got = response('dyneq', { on1: 0, on2: 0, on4: 0, f3: 3000, q3: 2, g3: 6 }, at);
    const drawn = dynEqBand(0, 3000, 2, 6, at, SR);
    for (const [i, db] of got.entries()) expect(db).toBeCloseTo(drawn[i] as number, 1);
    for (const [kind, f] of [
      [1, 150],
      [2, 6000],
    ] as const) {
      const shelf = response('dyneq', { on2: 0, on3: 0, on4: 0, t1: kind, f1: f, g1: -6 }, at);
      const want = dynEqBand(kind, f, Math.SQRT1_2, -6, at, SR);
      for (const [i, db] of shelf.entries()) expect(db, `shelf ${kind} at ${at[i]}`).toBeCloseTo(want[i] as number, 1);
    }
  });

  it('listens to its side chain instead: a bass that gives way to the kick where the kick is', () => {
    const bass = sine(80, -12, 2);
    const kick = new Float32Array(SR * 2);
    for (let i = SR; i < SR * 1.3; i++) kick[i] = 0.7 * Math.sin((2 * Math.PI * 60 * i) / SR);
    run(
      make('dyneq', { t1: 1, f1: 120, th1: -36, rg1: -9, on2: 0, on3: 0, on4: 0, attack: 2, release: 60 }),
      bass,
      bass.slice(),
      kick,
    );
    expect(rmsDb(bass, SR / 2, SR - 500)).toBeCloseTo(-15.05, 0);
    expect(rmsDb(bass, SR * 1.1, SR * 1.3)).toBeLessThan(-15.05 - 5);
    expect(rmsDb(bass, SR * 1.7, SR * 1.95)).toBeCloseTo(-15.05, 0);
  });
});

describe('MIDI effects: Chord Trigger and Note Repeat', () => {
  const midiHost: MidiHost = { sr: SR, beatSeconds: () => 0.5, beatAt: () => 0, playing: () => false };
  const fx = (type: string, params: Record<string, number>) => {
    const made = createMidiEffect(type, midiHost);
    if (!made) throw new Error(type);
    made.setParams({ ...defaultParams(type), ...params });
    return made;
  };
  type Ev = [frame: number, kind: 'on' | 'off', key: number, vel: number];
  /** Events in (by frame), blocks of 128 for `frames`: every note on and off that comes out, by frame. */
  function play(effect: ReturnType<typeof fx>, events: Ev[], frames: number): Ev[] {
    const out: Ev[] = [];
    const input = new EventList();
    const output = new EventList();
    for (let at = 0; at < frames; at += 128) {
      input.clear();
      output.clear();
      for (const [f, kind, key, vel] of events)
        if (f >= at && f < at + 128) input.push(f - at, kind === 'on' ? EV_ON : EV_OFF, key, vel);
      effect.process(input, output, 128);
      for (let i = 0; i < output.count; i++)
        out.push([
          at + (output.offset[i] as number),
          output.kind[i] === EV_ON ? 'on' : 'off',
          output.a[i] as number,
          output.b[i] as number,
        ]);
    }
    return out;
  }
  const ons = (events: Ev[]) => events.filter((e) => e[1] === 'on').map((e) => e[2]);

  it('plays a chord from one key, and lets all of it go with the key', () => {
    const out = play(
      fx('chord', { chord: 0 }),
      [
        [10, 'on', 60, 100],
        [5000, 'off', 60, 0],
      ],
      6000,
    );
    expect(ons(out)).toEqual([60, 64, 67]);
    expect(
      out
        .filter((e) => e[1] === 'off')
        .map((e) => e[2])
        .sort(),
    ).toEqual([60, 64, 67]);
    // the key struck keeps its velocity; the notes added take a share
    expect(out.find((e) => e[2] === 60)?.[3]).toBe(100);
    expect(out.find((e) => e[2] === 64)?.[3]).toBe(85);
  });

  it('leaves no note of a strum sounding when its key goes in the very block one is due', () => {
    for (let letGo = 1000; letGo < 4200; letGo += 7) {
      const out = play(
        fx('chord', { chord: 0, strum: 30 }),
        [
          [1000, 'on', 60, 100],
          [letGo, 'off', 60, 0],
          // (struck again, and let go again)
          [letGo + 40, 'on', 60, 100],
          [letGo + 1500, 'off', 60, 0],
        ],
        8000,
      );
      const sounding = new Map<number, number>();
      for (const [, kind, key] of out) sounding.set(key, kind === 'on' ? (sounding.get(key) ?? 0) + 1 : 0);
      expect([...sounding.values()], `let go at ${letGo}`).toEqual([...sounding.values()].map(() => 0));
    }
  });

  it('inverts, opens and widens the chord, adds a bass note, and finds the chord in a key', () => {
    const chord = (params: Record<string, number>, key = 60) =>
      ons(play(fx('chord', params), [[0, 'on', key, 100]], 128)).sort((a, b) => a - b);
    expect(chord({ chord: 8 })).toEqual([60, 64, 67, 71]);
    expect(chord({ chord: 0, inversion: 1 })).toEqual([64, 67, 72]);
    expect(chord({ chord: 0, inversion: 2 })).toEqual([67, 72, 76]);
    expect(chord({ chord: 8, voicing: 1 })).toEqual([55, 60, 64, 71]);
    expect(chord({ chord: 0, voicing: 2 })).toEqual([60, 67, 76]);
    expect(chord({ chord: 6, bass: 1 })).toEqual([48, 60, 67]);
    // in C major: a major triad on C, a minor on D, a diminished on B; sevenths and ninths the same way
    expect(chord({ mode: 1, size: 0, key: 0, scale: 0 }, 60)).toEqual([60, 64, 67]);
    expect(chord({ mode: 1, size: 0, key: 0, scale: 0 }, 62)).toEqual([62, 65, 69]);
    expect(chord({ mode: 1, size: 0, key: 0, scale: 0 }, 71)).toEqual([71, 74, 77]);
    expect(chord({ mode: 1, size: 1, key: 0, scale: 0 }, 67)).toEqual([67, 71, 74, 77]);
    expect(chord({ mode: 1, size: 2, key: 0, scale: 0 }, 60)).toEqual([60, 64, 67, 71, 74]);
  });

  it('strums: a note every so often, up, down or turn about, and none after the key is let go', () => {
    const effect = fx('chord', { chord: 0, strum: 20 });
    const out = play(effect, [[0, 'on', 60, 100]], 4096).filter((e) => e[1] === 'on');
    expect(out.map((e) => e[2])).toEqual([60, 64, 67]);
    expect(out.map((e) => e[0])).toEqual([0, 960, 1920]);
    expect(ons(play(fx('chord', { chord: 0, strum: 20, direction: 1 }), [[0, 'on', 60, 100]], 4096))).toEqual([
      67, 64, 60,
    ]);
    const turn = play(
      fx('chord', { chord: 0, strum: 5, direction: 2 }),
      [
        [0, 'on', 60, 100],
        [2000, 'off', 60, 0],
        [3000, 'on', 60, 100],
      ],
      5000,
    );
    expect(ons(turn)).toEqual([60, 64, 67, 67, 64, 60]);
    // let go half way through the strum: the rest never sounds, and what did is let go
    const cut = play(
      fx('chord', { chord: 0, strum: 20 }),
      [
        [0, 'on', 60, 100],
        [1200, 'off', 60, 0],
      ],
      4096,
    );
    expect(ons(cut)).toEqual([60, 64]);
    expect(
      cut
        .filter((e) => e[1] === 'off')
        .map((e) => e[2])
        .sort(),
    ).toEqual([60, 64]);
    expect(effect.busy?.()).toBe(false);
  });

  it('repeats a held key in time, and stops with it', () => {
    // sixteenths at 120: every 6000 frames
    const effect = fx('repeat', { rate: 3, gate: 50 });
    const out = play(
      effect,
      [
        [0, 'on', 60, 100],
        [20000, 'off', 60, 0],
      ],
      30000,
    );
    const hits = out.filter((e) => e[1] === 'on');
    expect(hits.map((e) => e[0])).toEqual([0, 6000, 12000, 18000]);
    expect(hits.every((e) => e[2] === 60 && e[3] === 100)).toBe(true);
    // every note that started ended, each half a step long but the last, cut by the key
    const offs = out.filter((e) => e[1] === 'off').map((e) => e[0]);
    expect(offs).toEqual([3000, 9000, 15000, 20000]);
    expect(effect.busy?.()).toBe(false);
  });

  it('echoes a note a number of times, softer and higher each time, held or not', () => {
    const out = play(
      fx('repeat', { rate: 3, count: 3, ramp: -25, pitch: 2, gate: 50 }),
      [
        [0, 'on', 60, 100],
        [500, 'off', 60, 0],
      ],
      40000,
    );
    const hits = out.filter((e) => e[1] === 'on');
    expect(hits.map((e) => e[2])).toEqual([60, 62, 64, 66]);
    expect(hits.map((e) => e[0])).toEqual([0, 6000, 12000, 18000]);
    expect(hits.map((e) => Math.round(e[3]))).toEqual([100, 75, 56, 42]);
    expect(out.filter((e) => e[1] === 'off').length).toBe(4);
    // with a swing, every other one is late
    const swung = play(
      fx('repeat', { rate: 3, swing: 50 }),
      [
        [0, 'on', 60, 100],
        [20000, 'off', 60, 0],
      ],
      22000,
    );
    expect(swung.filter((e) => e[1] === 'on').map((e) => e[0])).toEqual([0, 7500, 12000, 19500]);
  });
});

describe('Imager', () => {
  const side = (l: Float32Array, r: Float32Array) => l.map((v, i) => (v - (r[i] as number)) / 2);
  const mid = (l: Float32Array, r: Float32Array) => l.map((v, i) => (v + (r[i] as number)) / 2);
  /** A stereo test sound at `f`: unlike sides (one a quarter turn on), so it has as much side as middle. */
  const stereo = (f: number) => [sine(f, -12, 1), sine(f, -12, 1, Math.PI / 2)] as const;

  it('lets the sound through untouched with every band at 100 %', () => {
    const [a, b] = stereo(440);
    const l = a.slice();
    const r = b.slice();
    run(make('imager'), l, r);
    expect(Array.from(l)).toEqual(Array.from(a));
    expect(Array.from(r)).toEqual(Array.from(b));
  });

  it('moves only the side: mono stays mono, and the middle keeps its level at every frequency', () => {
    for (const f of [40, 150, 900, 3000, 12000]) {
      const x = sine(f, -12, 1);
      const l = x.slice();
      const r = x.slice();
      run(make('imager', { w1: 0, w2: 160, w3: 40, w4: 200 }), l, r);
      for (let i = 0; i < l.length; i++) expect(l[i]).toBe(r[i]);
      expect(rmsDb(l, SR / 2)).toBeCloseTo(rmsDb(x, SR / 2), 1);
    }
  });

  it('narrows or widens each band’s side by its width', () => {
    const at = (f: number, params: Record<string, number>) => {
      const [a, b] = stereo(f);
      const l = a.slice();
      const r = b.slice();
      run(make('imager', params), l, r);
      return {
        side: rmsDb(side(l, r), SR / 2) - rmsDb(side(a, b), SR / 2),
        mid: rmsDb(mid(l, r), SR / 2) - rmsDb(mid(a, b), SR / 2),
      };
    };
    // the lows to mono, the top twice as wide; the bands between as they were
    const p = { w1: 0, w4: 200 };
    expect(at(50, p).side).toBeLessThan(-30);
    expect(at(12000, p).side).toBeCloseTo(6, 0);
    expect(Math.abs(at(1000, p).side)).toBeLessThan(0.5);
    for (const f of [50, 1000, 12000]) expect(Math.abs(at(f, p).mid)).toBeLessThan(0.3);
  });

  it('reads each band’s correlation and side against its middle', () => {
    const fx = make('imager', { w1: 0 });
    const [a, b] = stereo(60);
    run(fx, a, b);
    // the lows made mono: correlation 1, next to no side
    expect(fx.scope?.[0] ?? 0).toBeGreaterThan(0.99);
    expect(fx.scope?.[4] ?? 0).toBeLessThan(-40);
    const wide = make('imager');
    const [c, d] = stereo(3000);
    run(wide, c, d);
    expect(Math.abs(wide.scope?.[2] ?? 1)).toBeLessThan(0.1);
    expect(Math.abs(wide.scope?.[6] ?? 9)).toBeLessThan(1);
  });
});

describe('Clipper', () => {
  it('cuts peaks at its ceiling at once, and leaves what’s under it alone', () => {
    // a hard clip, no oversampling: never past the ceiling, and a quiet sine untouched
    const loud = sine(220, 0, 0.5);
    const l = loud.slice();
    const r = loud.slice();
    const gr = run(make('clipper', { drive: 6, ceiling: -3, softness: 0, oversample: 0 }), l, r);
    expect(peakDb(l)).toBeLessThanOrEqual(-3 + 1e-6);
    expect(gr).toBeCloseTo(-9, 1);
    const quiet = sine(220, -20, 0.5);
    const q = quiet.slice();
    run(make('clipper', { softness: 30, oversample: 0 }), q, q.slice());
    expect(Array.from(q)).toEqual(Array.from(quiet));
  });

  it('rounds the corner with softness, and never passes the ceiling without oversampling', () => {
    for (const softness of [0, 30, 100]) {
      const x = sine(220, 3, 0.5);
      const l = x.slice();
      run(make('clipper', { ceiling: -1, softness, oversample: 0 }), l, l.slice());
      expect(peakDb(l)).toBeLessThanOrEqual(-1 + 1e-6);
    }
    expect(clipCurve(0.5, 1, 0.3)).toBe(0.5);
    expect(clipCurve(0.75, 1, 0.3)).toBeLessThan(0.75);
    expect(clipCurve(10, 1, 0.3)).toBeLessThanOrEqual(1);
    expect(clipCurve(-10, 1, 0)).toBe(-1);
  });

  it('oversampled, makes less of the overtones that fold back down', () => {
    // a high sine clipped hard: its odd overtones above half the rate fold down between the notes
    const f = 7000;
    const aliased = (oversample: number) => {
      const x = sine(f, 6, 1);
      const l = x.slice();
      run(make('clipper', { ceiling: -6, softness: 0, oversample }), l, l.slice());
      // 3 × 7 kHz = 21 kHz stays; 5 × 7 = 35 kHz folds to 13 kHz
      return { fold: toneDb(spectrum(l), 48000 - 5 * f), peak: peakDb(l) };
    };
    const off = aliased(0);
    const twice = aliased(1);
    const four = aliased(2);
    expect(twice.fold).toBeLessThan(off.fold - 12);
    expect(four.fold).toBeLessThan(off.fold - 12);
    // a high note clipped hard and filtered comes out over the ceiling (its fundamental alone is
    // larger than the clip): what a limiter after it is for
    expect(four.peak).toBeGreaterThan(-6);
  });

  it('oversampled, passes the ceiling only by a fraction of a dB on a low note', () => {
    for (const oversample of [1, 2]) {
      const x = sine(110, 6, 1);
      const l = x.slice();
      run(make('clipper', { ceiling: -3, softness: 30, oversample }), l, l.slice());
      expect(peakDb(l, SR / 2)).toBeLessThan(-3 + 0.5);
    }
  });

  it('says how long its oversampling holds the sound back, for the mixer to make up', () => {
    expect(make('clipper', { oversample: 0 }).latency).toBe(0);
    expect(make('clipper', { oversample: 1 }).latency).toBe(CLIPPER_LATENCY[1]);
    expect(make('clipper', { oversample: 2 }).latency).toBe(CLIPPER_LATENCY[2]);
  });
});
