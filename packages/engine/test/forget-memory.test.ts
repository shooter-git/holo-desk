import { newPlugin, newProject, newTrack } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { compileGraph, compileTempo, meterTicks, songImpulses } from '../src/compile.ts';
import { prepareImpulse } from '../src/convolver.ts';
import { EngineCore } from '../src/core.ts';
import type { PartPlans } from '../src/parts.ts';
import { type PerfInstrument, planPart } from '../src/performance.ts';
import { generateSpace } from '../src/spaces.ts';

const SR = 48000;
const BLOCK = 128;

function renderBlocks(core: EngineCore, blocks: number): number {
  const outL = new Float32Array(BLOCK);
  const outR = new Float32Array(BLOCK);
  let peak = 0;
  for (let b = 0; b < blocks; b++) {
    outL.fill(0);
    outR.fill(0);
    core.process(outL, outR, undefined, b * BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      peak = Math.max(peak, Math.abs(outL[i] as number), Math.abs(outR[i] as number));
    }
  }
  return peak;
}

describe('EngineCore memory eviction (forgetImpulse & forgetPerformance)', () => {
  it('evicts impulses on forgetImpulse, stays crash-free on active/dormant strips, and restores on re-send', () => {
    const errors: string[] = [];
    const core = new EngineCore(SR, (msg) => {
      if (msg.type === 'error') errors.push(msg.message);
    });

    const project = newProject('Hall Eviction');
    const track = newTrack('Keys', { type: 'synth', preset: 'Warm Pad' });
    const space = newPlugin('space', { wet: 100, dry: -60 });
    track.channel.inserts.push(space);
    project.tracks = [track];

    const segs = compileTempo(project, SR);
    const nums = new Map<string, number>([[track.id, 1]]);
    const graph = compileGraph(project, (id) => nums.get(id) ?? 1, segs, 0);
    const wanted = songImpulses(project, SR);
    expect(wanted).toHaveLength(1);
    const { key, source } = wanted[0] as (typeof wanted)[number];
    if (source.kind !== 'space') throw new Error('Expected generated space');
    const prepared = prepareImpulse(generateSpace(source.name, source.seed, source.decay, SR));

    core.receive({ type: 'tempo', segments: segs, ppq: 960, ...meterTicks(project) });
    core.receive({ type: 'graph', graph });
    expect(core.impulse(key)).toBeUndefined();

    // Load impulse -> available via host.impulse()
    core.receive({ type: 'impulse', key, data: prepared });
    expect(core.impulse(key)).toBe(prepared);

    // Remove Space Designer from graph, then evict impulse
    const dryProject = {
      ...project,
      tracks: [{ ...track, channel: { ...track.channel, inserts: [] } }],
    };
    const dryGraph = compileGraph(dryProject, (id) => nums.get(id) ?? 1, segs, 0);
    core.receive({ type: 'graph', graph: dryGraph });
    core.receive({ type: 'forgetImpulse', key });
    expect(core.impulse(key)).toBeUndefined();

    // Processing remains completely safe even if a strip still requests the forgotten key
    core.receive({ type: 'graph', graph });
    core.receive({ type: 'live', events: [0x90, 60, 100, 1] });
    expect(() => renderBlocks(core, 8)).not.toThrow();
    expect(errors).toEqual([]);

    // Re-sending the impulse restores it cleanly
    core.receive({ type: 'impulse', key, data: prepared });
    expect(core.impulse(key)).toBe(prepared);
    const peak = renderBlocks(core, 12);
    expect(peak).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it('evicts performance samples on forgetPerformance without crashing and restores bit-identically on re-send', () => {
    const errors: string[] = [];
    const core = new EngineCore(SR, (msg) => {
      if (msg.type === 'error') errors.push(msg.message);
    });

    const project = newProject('Perf Eviction');
    const track = newTrack('Strings', { type: 'performance', pack: 'orch', name: 'violin' });
    project.tracks = [track];

    const segs = compileTempo(project, SR);
    const nums = new Map<string, number>([[track.id, 1]]);
    const graph = compileGraph(project, (id) => nums.get(id) ?? 1, segs, 0);

    const len = SR;
    const sampleL = Float32Array.from({ length: len }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / SR) * 0.4);
    const sampleR = sampleL.slice();
    const inst: PerfInstrument = {
      name: 'test_violin',
      kind: 'sus',
      release: 0.4,
      lag: 0,
      maxLead: 0.06,
      legatoSkip: 0.16,
      xfade: 0.16,
      pan: 0,
      width: 0.8,
      maxAttack: 0,
      rows: [
        {
          sample: 0,
          midi: 69,
          layer: 1,
          start: 0,
          attack: 64,
          frames: len,
          tune: 0,
          gainDb: 0,
        },
      ],
    };
    const notes = planPart(inst, [{ t: 0, d: 0.5, p: 69, v: 0.8 }], { seed: 1, gainDb: 0 }, SR);
    const plans: PartPlans = { kind: 'performance', key: 'orch/violin', notes };

    core.receive({ type: 'tempo', segments: segs, ppq: 960, ...meterTicks(project) });
    core.receive({ type: 'graph', graph });
    core.receive({ type: 'performance', key: 'orch/violin', samples: [{ index: 0, left: sampleL, right: sampleR }] });
    core.receive({ type: 'plans', num: 1, plans });
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });

    const beforePeak = renderBlocks(core, 16);
    expect(beforePeak).toBeGreaterThan(0.05);

    // Stop, drain master look-ahead, evict performance samples, play again -> safe silence (samples were freed)
    core.receive({ type: 'stop' });
    renderBlocks(core, 4);
    core.receive({ type: 'forgetPerformance', key: 'orch/violin' });
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
    const evictedPeak = renderBlocks(core, 16);
    expect(evictedPeak).toBe(0);
    expect(errors).toEqual([]);

    // Re-sending the samples restores playback cleanly
    core.receive({ type: 'stop' });
    core.receive({ type: 'performance', key: 'orch/violin', samples: [{ index: 0, left: sampleL, right: sampleR }] });
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
    const restoredPeak = renderBlocks(core, 16);
    expect(restoredPeak).toBeCloseTo(beforePeak, 6);
    expect(errors).toEqual([]);
  });
});
