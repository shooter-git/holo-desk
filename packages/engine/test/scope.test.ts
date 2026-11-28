import { newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { AHEAD_BLOCK, AheadLink, aheadControl, aheadData } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, meterTicks } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import { AN_BANDS, AN_PEAK_L } from '../src/meters.ts';
import {
  METER_CHANNELS,
  METER_FLOATS,
  METER_STRIPS,
  SCOPE_AT,
  SCOPE_FLOATS,
  scopeTag,
  type ToWorklet,
} from '../src/protocol.ts';

// An open plugin window's readings: its plugin's own (a spectrum, a pitch), in the last floats of
// the meters, marked as that plugin's, from whichever engine plays its strip.

const SR = 48000;

/** A lead on one note with an Analyzer, a Tuner and an EQ; a pad beside it. */
function song(): Project {
  const p = newProject('Readings');
  p.tempo = [{ tick: 0, bpm: 120 }];
  p.master.inserts = [newPlugin('analyzer')];
  const lead = newTrack('Lead', { type: 'synth', preset: 'Soft Keys' });
  lead.regions = [{ ...newRegion(0, PPQ * 16), notes: [{ t: 0, d: PPQ * 16, p: 69, v: 100 }] }];
  lead.channel.inserts = [newPlugin('analyzer'), newPlugin('tuner'), newPlugin('eq')];
  const pad = newTrack('Pad', { type: 'synth', preset: 'Warm Pad' });
  pad.regions = [{ ...newRegion(0, PPQ * 16), notes: [{ t: 0, d: PPQ * 16, p: 48, v: 90 }] }];
  p.tracks = [lead, pad];
  return p;
}

const nums = (p: Project) => (id: string) => p.tracks.findIndex((t) => t.id === id) + 1;

function setup(p: Project): ToWorklet[] {
  const segments = compileTempo(p, SR);
  const out: ToWorklet[] = [{ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) }];
  out.push({ type: 'graph', graph: compileGraph(p, nums(p), segments) });
  for (const t of p.tracks) out.push({ type: 'sequence', num: nums(p)(t.id), events: compileTrack(t, segments) });
  out.push({ type: 'play', frame: 0, record: false, countIn: 0 });
  return out;
}

const metersBuffer = () => new SharedArrayBuffer(METER_CHANNELS * METER_FLOATS * 4);

function engine(
  meters: SharedArrayBuffer | null,
  ahead?: Parameters<AheadLink['setData']> extends never ? never : object,
) {
  const core = new EngineCore(SR, (m) => {
    if (m.type === 'error') throw new Error(m.message);
  });
  core.receive({ type: 'init', ring: null, meters, transport: null, ...(ahead ? { ahead } : {}) } as ToWorklet);
  return core;
}

const l = new Float32Array(AHEAD_BLOCK);
const r = new Float32Array(AHEAD_BLOCK);

describe('an open plugin window’s readings', () => {
  it('are its own plugin’s, marked as that plugin’s, and none for a plugin that has none', () => {
    const p = song();
    const [analyzer, tuner, eq] = (p.tracks[0] as Project['tracks'][number]).channel.inserts;
    const shared = metersBuffer();
    const m = new Float32Array(shared);
    const core = engine(shared);
    for (const msg of setup(p)) core.receive(msg);
    const play = (blocks: number) => {
      for (let k = 0; k < blocks; k++) core.process(l, r, undefined, 0);
    };
    play(40);
    // nothing watched: no readings
    expect(m[SCOPE_AT]).toBe(0);
    core.receive({ type: 'watch', num: 1, plugin: analyzer?.id ?? '' });
    play(400);
    expect(m[SCOPE_AT]).toBe(scopeTag(analyzer?.id ?? ''));
    expect(m[SCOPE_AT + 1 + AN_PEAK_L]).toBeGreaterThan(-40);
    // the A it plays is the loudest band
    let top = 0;
    for (let b = 1; b < 120; b++)
      if ((m[SCOPE_AT + 1 + AN_BANDS + b] as number) > (m[SCOPE_AT + 1 + AN_BANDS + top] as number)) top = b;
    expect(Math.abs(20 * 1000 ** ((top + 0.5) / 120) - 440)).toBeLessThan(40);
    // another window: its readings, under its mark (never the last one's under the new mark)
    core.receive({ type: 'watch', num: 1, plugin: tuner?.id ?? '' });
    expect(m[SCOPE_AT]).toBe(0);
    play(300);
    expect(m[SCOPE_AT]).toBe(scopeTag(tuner?.id ?? ''));
    // (an A, in whichever octave the synth's wave repeats: it has a voice an octave away from the key)
    const cents = 1200 * Math.log2((m[SCOPE_AT + 1] as number) / 440);
    expect(Math.abs(cents - 1200 * Math.round(cents / 1200))).toBeLessThan(15);
    core.receive({ type: 'watch', num: 1, plugin: eq?.id ?? '' });
    play(20);
    expect(m[SCOPE_AT]).toBe(0);
    // the master's
    core.receive({ type: 'watch', num: 0, plugin: p.master.inserts[0]?.id ?? '' });
    play(100);
    expect(m[SCOPE_AT]).toBe(scopeTag(p.master.inserts[0]?.id ?? ''));
    expect(scopeTag('fx_a')).not.toBe(scopeTag('fx_b'));
    expect(Number.isInteger(scopeTag('fx_anything')) && scopeTag('fx_anything') >= 1).toBe(true);
  });

  it('come from the worker that plays the strip, rendering ahead', () => {
    const p = song();
    const analyzer = (p.tracks[0] as Project['tracks'][number]).channel.inserts[0];
    const control = aheadControl();
    const data = aheadData(64);
    const link = new AheadLink(control, data, 64);
    const shared = metersBuffer();
    const m = new Float32Array(shared);
    const spec = (self: number) => ({ control, data, edges: 64, workers: 2, self });
    const cores = [engine(null, spec(0)), engine(null, spec(1)), engine(shared, spec(-1))];
    // the lead on the first worker, the pad on the second
    const owners = [-1, 0, 1];
    for (const core of cores) {
      core.receive({ type: 'ahead', owners });
      for (const msg of setup(p)) core.receive(structuredClone(msg));
      core.receive({ type: 'watch', num: 1, plugin: analyzer?.id ?? '' });
    }
    for (let k = 0; k < 400; k++) {
      link.open(k, 0);
      cores.forEach((core, i) => {
        core.aheadBlock(k);
        core.process(l, r, undefined, 0);
        if (i < 2) link.finish(i, k + 1);
        else link.setConsumed(k + 1);
      });
    }
    expect(m[SCOPE_AT]).toBe(scopeTag(analyzer?.id ?? ''));
    expect(m[SCOPE_AT + 1 + AN_PEAK_L]).toBeGreaterThan(-40);
  });

  it('take the place of the channels numbered past the strips’ room: a strip numbered there has no meter', () => {
    const p = song();
    const shared = metersBuffer();
    const m = new Float32Array(shared);
    const core = engine(shared);
    const segments = compileTempo(p, SR);
    const high = (id: string) => (id === p.tracks[0]?.id ? METER_STRIPS + 3 : 1);
    core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, high, segments) });
    for (const t of p.tracks) core.receive({ type: 'sequence', num: high(t.id), events: compileTrack(t, segments) });
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
    for (let k = 0; k < 60; k++) core.process(l, r, undefined, 0);
    expect(SCOPE_AT + SCOPE_FLOATS).toBe(METER_CHANNELS * METER_FLOATS);
    for (let i = SCOPE_AT; i < SCOPE_AT + SCOPE_FLOATS; i++) expect(m[i]).toBe(0);
    // (and the one numbered within it has)
    expect(m[METER_FLOATS]).toBeGreaterThan(0);
  });
});
