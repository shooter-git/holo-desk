import { newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, compileTrack, meterTicks } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import { hearAs, type MONITOR_MODES, Monitor } from '../src/monitor.ts';
import type { ToWorklet } from '../src/protocol.ts';

// The studio's Listen: the mix after the master as one speaker, its side, or rough stand-ins for a
// phone, a laptop, earbuds and a car. For hearing only: nothing else goes through it.

const SR = 48000;

const sine = (f: number, seconds: number, amp = 0.25, phase = 0) =>
  Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / SR + phase));

const rms = (x: Float32Array, from = x.length / 2) => {
  let s = 0;
  for (let i = from; i < x.length; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / (x.length - from));
};
const db = (a: Float32Array, b: Float32Array) => 20 * Math.log10(rms(a) / rms(b));

describe('Listen', () => {
  it('does nothing off, and folds to one speaker or to the side alone', () => {
    const l = sine(440, 0.5);
    const r = sine(440, 0.5, 0.25, Math.PI / 3);
    const [a, b] = hearAs([l, r], SR, 'off') as [Float32Array, Float32Array];
    expect(Array.from(a)).toEqual(Array.from(l));
    expect(Array.from(b)).toEqual(Array.from(r));
    const [m1, m2] = hearAs([l, r], SR, 'mono') as [Float32Array, Float32Array];
    const [s1, s2] = hearAs([l, r], SR, 'side') as [Float32Array, Float32Array];
    for (let i = 0; i < l.length; i++) {
      expect(m1[i]).toBe(m2[i]);
      expect(s1[i]).toBe(s2[i]);
      expect(m1[i]).toBeCloseTo(((l[i] as number) + (r[i] as number)) / 2, 6);
      expect(s1[i]).toBeCloseTo(((l[i] as number) - (r[i] as number)) / 2, 6);
    }
  });

  it('plays the stand-ins roughly as their devices do: a phone drops the lows, a car lifts them', () => {
    const level = (mode: (typeof MONITOR_MODES)[number], f: number) => {
      const x = sine(f, 1);
      const [y] = hearAs([x, x.slice()], SR, mode) as [Float32Array];
      return db(y, x);
    };
    expect(level('phone', 60)).toBeLessThan(-30);
    expect(level('phone', 2500)).toBeGreaterThan(1);
    expect(level('laptop', 80)).toBeLessThan(-15);
    expect(Math.abs(level('laptop', 1000))).toBeLessThan(1.5);
    expect(level('earbuds', 3500)).toBeGreaterThan(2);
    expect(Math.abs(level('earbuds', 300))).toBeLessThan(1.5);
    expect(level('car', 60)).toBeGreaterThan(3);
    // a phone is one speaker: unlike sides become the same
    const [p1, p2] = hearAs([sine(2000, 0.5), sine(2000, 0.5, 0.25, 1)], SR, 'phone') as [Float32Array, Float32Array];
    expect(Array.from(p1)).toEqual(Array.from(p2));
  });

  it('changes what the engine plays after the master, and only when asked', () => {
    const p: Project = newProject('Listen');
    p.tempo = [{ tick: 0, bpm: 120 }];
    const bass = newTrack('Bass', { type: 'synth', preset: 'Soft Keys' });
    bass.regions = [{ ...newRegion(0, PPQ * 16), notes: [{ t: 0, d: PPQ * 16, p: 33, v: 110 }] }];
    p.tracks = [bass];
    p.buses = [];
    const render = (mode: string | null) => {
      const core = new EngineCore(SR, (m) => {
        if (m.type === 'error') throw new Error(m.message);
      });
      core.receive({ type: 'init', ring: null, meters: null, transport: null } as ToWorklet);
      const segments = compileTempo(p, SR);
      core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
      core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
      core.receive({ type: 'sequence', num: 1, events: compileTrack(bass, segments) });
      if (mode) core.receive({ type: 'monitor', mode });
      core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
      const out = new Float32Array(128 * 300);
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      for (let k = 0; k < 300; k++) {
        core.process(l, r, undefined, 0);
        out.set(l, k * 128);
      }
      return out;
    };
    const plain = render(null);
    expect(rms(plain)).toBeGreaterThan(1e-3);
    expect(Array.from(render('off'))).toEqual(Array.from(plain));
    // an A1 (55 Hz) on a phone's speaker: next to nothing
    expect(db(render('phone'), plain)).toBeLessThan(-12);
  });

  it('switches cleanly between modes, and back to nothing at all', () => {
    const m = new Monitor(SR);
    expect(m.mode).toBe('off');
    m.set('car');
    expect(m.mode).toBe('car');
    m.set('not a mode');
    expect(m.mode).toBe('off');
    const x = sine(100, 0.1);
    const y = x.slice();
    m.process(y, y.slice(), y.length);
    expect(Array.from(y)).toEqual(Array.from(x));
  });
});
