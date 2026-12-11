import { newBus, newPlugin, newProject, newTrack, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo } from '../src/compile.ts';
import { createEffect, type Effect, type Host } from '../src/fx.ts';
import { LINEAR_TWICE_LATENCY } from '../src/oversample.ts';
import { warmthCurve, warmthHarmonics } from '../src/warmth.ts';

// Console Warmth: a quiet sound passes as it came and nothing gets louder; tape adds odd harmonics,
// valves even ones too, the more the harder it's hit; Tone changes how the highs bend, never a quiet
// sound's level; late by exactly its latency; at rest in silence; on the strips that take it.

const SR = 48000;
const LATE = LINEAR_TWICE_LATENCY;
const host = (lowLatency = false): Host => ({
  sr: SR,
  lowLatency,
  beatSeconds: () => 0.5,
  impulse: () => undefined,
  songFrame: () => 0,
  clip: () => undefined,
});
function make(drive: number, tone = 0, live = false): Effect {
  const fx = createEffect('warmth', host(live));
  if (!fx) throw new Error('warmth');
  fx.setParams({ drive, tone });
  return fx;
}
function run(fx: Effect, x: Float32Array): Float32Array {
  const l = x.slice();
  const r = x.slice();
  for (let at = 0; at < l.length; at += 128) {
    const n = Math.min(128, l.length - at);
    fx.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return l;
}
const sine = (f: number, dbfs: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 10 ** (dbfs / 20) * Math.sin((2 * Math.PI * f * i) / SR),
  );
const rmsDb = (x: Float32Array, from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return 10 * Math.log10(s / (to - from) + 1e-24);
};
/** A harmonic's level (dB) against the fundamental. */
const harmonic = (x: Float32Array, f: number, k: number, from: number, to: number) => {
  const at = (h: number) => {
    let c = 0;
    let s = 0;
    for (let i = from; i < to; i++) {
      const w = (2 * Math.PI * f * h * i) / SR;
      c += (x[i] as number) * Math.cos(w);
      s += (x[i] as number) * Math.sin(w);
    }
    return Math.hypot(c, s);
  };
  return 20 * Math.log10(at(k) / at(1) + 1e-12);
};

describe('Console Warmth', () => {
  it("doesn't make anything louder, and a quiet sound passes almost as it came", () => {
    for (const drive of [-5, -2, 2, 5]) {
      const quiet = run(make(drive), sine(1000, -40, 0.5));
      expect(Math.abs(rmsDb(quiet, SR / 4, SR / 2) - (-40 - 3)), `drive ${drive}`).toBeLessThan(0.1);
      expect(harmonic(quiet, 1000, 3, SR / 4, SR / 2), `drive ${drive}`).toBeLessThan(-60);
      const body = run(make(drive), sine(1000, -18, 0.5));
      expect(Math.abs(rmsDb(body, SR / 4, SR / 2) - (-18 - 3)), `drive ${drive}`).toBeLessThan(0.3);
    }
  });

  it('adds odd harmonics as tape, the even too as valves, more the harder it is hit', () => {
    const from = SR / 4;
    const to = SR / 2;
    const tape = run(make(-4), sine(500, -6, 0.5));
    const valves = run(make(4), sine(500, -6, 0.5));
    expect(harmonic(tape, 500, 3, from, to)).toBeGreaterThan(-40);
    expect(harmonic(tape, 500, 2, from, to)).toBeLessThan(harmonic(tape, 500, 3, from, to) - 20);
    expect(harmonic(valves, 500, 2, from, to)).toBeGreaterThan(-40);
    // more drive, more; louder in, more
    const third = (drive: number, db: number) => harmonic(run(make(drive), sine(500, db, 0.5)), 500, 3, from, to);
    expect(third(-5, -6)).toBeGreaterThan(third(-1, -6) + 10);
    expect(third(-3, -6)).toBeGreaterThan(third(-3, -24) + 20);
    // and the window's picture says as much
    const [h2, h3] = warmthHarmonics(-3, -6) as [number, number];
    expect(h3).toBeGreaterThan(h2 + 20);
    expect(warmthCurve(0.3, 0)).toBe(0.3);
  });

  it("changes how the highs bend with Tone, but not a quiet sound's level", () => {
    const loud = (tone: number) => rmsDb(run(make(-4, tone), sine(6000, -3, 0.5)), SR / 4, SR / 2);
    // darker: the highs bend sooner (quieter, rounder); brighter: later
    expect(loud(-3)).toBeLessThan(loud(3) - 0.3);
    const quiet = (tone: number) => rmsDb(run(make(-4, tone), sine(6000, -50, 0.5)), SR / 4, SR / 2);
    expect(Math.abs(quiet(-3) - quiet(3))).toBeLessThan(0.05);
  });

  it('is late by exactly its latency, and by nothing in Low Latency Mode', () => {
    const fx = make(3);
    expect(fx.latency).toBe(LATE);
    expect(make(3, 0, true).latency).toBe(0);
    const x = sine(440, -40, 0.25);
    const out = run(fx, x);
    let worst = 0;
    for (let i = 2000; i < x.length; i++)
      worst = Math.max(worst, Math.abs((out[i] as number) - (x[i - LATE] as number)));
    // (a quiet tone: next to nothing added, so what comes out is what went in, as late)
    expect(worst).toBeLessThan(2e-4);
  });

  it('rests in a long silence, and starts again cleanly', () => {
    const x = new Float32Array(SR);
    x.set(sine(200, -6, 0.25));
    x.set(sine(200, -6, 0.25), (SR * 3) / 4);
    const out = run(make(-3), x);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
    // silence after the tail: exactly nothing
    let tail = 0;
    for (let i = SR / 2; i < (SR * 3) / 4; i++) tail = Math.max(tail, Math.abs(out[i] as number));
    expect(tail).toBe(0);
    expect(rmsDb(out, (SR * 3) / 4 + 4800, SR)).toBeGreaterThan(-12);
  });

  it('moves Drive and Tone while it plays without a click', () => {
    const fx = make(-2, 0);
    const x = sine(3000, -6, 0.5);
    const l = x.slice();
    const r = x.slice();
    for (let at = 0; at < l.length; at += 128) {
      if (at === 12800) fx.setParams({ drive: -4, tone: 2 });
      if (at === 19200) fx.setParams({ drive: 3, tone: -3 });
      fx.process(l.subarray(at, at + 128), r.subarray(at, at + 128), 128);
    }
    // the most a sample moves from the last stays about what the tone itself moves (no spike)
    const step = 2 * Math.PI * (3000 / SR) * 10 ** (-6 / 20);
    let jump = 0;
    for (let i = 4800; i < l.length; i++) jump = Math.max(jump, Math.abs((l[i] as number) - (l[i - 1] as number)));
    expect(jump).toBeLessThan(step * 1.3);
  });

  it('is on the strips that take it: tracks after their plugins, buses and Stereo Out that ask', () => {
    const p: Project = newProject('Warm');
    const a = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
    a.channel.inserts.push(newPlugin('compressor'));
    const b = newTrack('Bass', { type: 'synth', preset: 'FM Bass' });
    b.channel.warmth = 'before';
    b.channel.inserts.push(newPlugin('eq'));
    const c = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' });
    c.channel.warmth = 'off';
    const bus = newBus('Drums');
    const room = newBus('Room');
    room.channel.warmth = 'after';
    p.tracks = [a, b, c];
    p.buses = [bus, room];
    const graph = (song: Project) => {
      const ids = ['master', ...song.tracks.map((t) => t.id), ...song.buses.map((x) => x.id)];
      return compileGraph(song, (id) => ids.indexOf(id), compileTempo(song, SR));
    };
    const types = (g: ReturnType<typeof graph>) => [
      ...g.tracks.map((t) => t.inserts.map((i) => i.type).join(',')),
      ...g.buses.map((x) => x.inserts.map((i) => i.type).join(',')),
      g.master.inserts.map((i) => i.type).join(','),
    ];
    // never switched on, or off, or no drive: nowhere
    expect(types(graph(p))).toEqual(['compressor', 'eq', '', '', '', 'limiter']);
    expect(types(graph({ ...p, warmth: { drive: -2, tone: 0, off: true } }))).toEqual(types(graph(p)));
    expect(types(graph({ ...p, warmth: { drive: 0, tone: 2 } }))).toEqual(types(graph(p)));
    const on = graph({ ...p, warmth: { drive: -2, tone: 1 } });
    // (the buses in their mixing order: Drums then Room)
    expect(types(on)).toEqual(['compressor,warmth', 'warmth,eq', '', '', 'warmth', 'limiter']);
    expect(on.tracks[0]?.inserts[1]?.params).toEqual({ drive: -2, tone: 1 });
    // Stereo Out takes it only when it says so, before its plugins or after them, with the song's settings
    const before = graph({ ...p, warmth: { drive: -2, tone: 1 }, master: { ...p.master, warmth: 'before' } });
    expect(types(before)).toEqual(['compressor,warmth', 'warmth,eq', '', '', 'warmth', 'warmth,limiter']);
    expect(before.master.inserts[0]).toMatchObject({ id: 'warmth~master', params: { drive: -2, tone: 1 } });
    const after = graph({ ...p, warmth: { drive: 3, tone: 0 }, master: { ...p.master, warmth: 'after' } });
    expect(types(after)).toEqual(['compressor,warmth', 'warmth,eq', '', '', 'warmth', 'limiter,warmth']);
    // (and nowhere while the song's is off, wherever Stereo Out says)
    const off = graph({ ...p, warmth: { drive: -2, tone: 0, off: true }, master: { ...p.master, warmth: 'before' } });
    expect(types(off)).toEqual(types(graph(p)));
  });
});
