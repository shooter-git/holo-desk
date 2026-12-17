import { newBus, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { aheadOwners, aheadPlan } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, meterTicks } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import { EV_ON, type HostedBridge, type HostedEvents, type HostedTransport, renderSession } from '../src/index.ts';

// An installed plugin as the engine sees it: a bridge takes each block's notes and gives its sound
// back in the same block; the strip with it is the render thread's (never a worker's ahead); without a
// bridge it's silent, and an insert passes its sound through.

const SR = 48000;
const BLOCK = 128;

/** A plugin that answers each note with a constant of its key's size, on its first output pair. */
class FakeBridge implements HostedBridge {
  started: { key: string; events: number[][]; channel: number; inputs: number }[] = [];
  transports: HostedTransport[] = [];
  private level = new Map<string, number>();
  /** The frames each plugin delays its sound by. */
  delays = new Map<string, number>();
  ready(key: string): boolean {
    return key.startsWith('t:') || key === 'fx_x';
  }
  latency(key: string): number {
    return this.delays.get(key) ?? 0;
  }
  sleeping(): boolean {
    return false;
  }
  setTransport(t: HostedTransport): void {
    this.transports.push(t);
  }
  start(
    key: string,
    n: number,
    events: HostedEvents | null,
    channel: number,
    _params: unknown,
    inputs: (Float32Array | null)[] | null,
  ): boolean {
    const ev: number[][] = [];
    if (events)
      for (let i = 0; i < events.count; i++)
        ev.push([events.offset[i] as number, events.kind[i] as number, events.a[i] as number]);
    for (const [, kind, a] of ev) if (kind === EV_ON) this.level.set(key, (a as number) / 100);
    this.started.push({ key, events: ev, channel, inputs: inputs?.length ?? 0 });
    void n;
    return true;
  }
  finish(key: string, outs: Float32Array[], n: number, add: boolean): boolean {
    const v = key === 'fx_x' ? 0.5 : (this.level.get(key) ?? 0);
    for (const o of outs.slice(0, 2))
      for (let i = 0; i < n; i++) {
        if (key === 'fx_x') o[i] = (o[i] as number) * v;
        else o[i] = (add ? (o[i] as number) : 0) + v;
      }
    // (its second pair: a fifth of the first, wherever the engine wants it)
    for (const o of outs.slice(2)) for (let i = 0; i < n; i++) o[i] = (add ? (o[i] as number) : 0) + v * 0.4;
    return true;
  }
}

function song(): Project {
  const p = newProject('Hosted');
  p.buses = [];
  p.master.inserts = [];
  const t = newTrack('Lead', {
    type: 'plugin',
    plugin: { format: 'clap', uid: 'x', name: 'X', vendor: 'V', version: '1', kind: 'instrument' },
    host: 'hst_a',
    hostName: 'Here',
  });
  t.id = 'trk_a';
  t.channel.sends = [];
  t.channel.inserts = [];
  t.regions = [{ ...newRegion(0, PPQ * 4), notes: [{ t: 0, d: PPQ, p: 50, v: 100 }] }];
  p.tracks = [t];
  return p;
}

function run(p: Project, bridge: HostedBridge | null, blocks: number, lowLatency = false): Float32Array {
  const segments = compileTempo(p, SR);
  const core = new EngineCore(SR, () => {});
  core.hosted = bridge;
  core.receive({ type: 'init', ring: null, meters: null, transport: null });
  if (lowLatency) core.receive({ type: 'lowLatency', on: true });
  core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
  core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
  core.receive({ type: 'sequence', num: 1, events: compileTrack(p.tracks[0] as Project['tracks'][number], segments) });
  core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
  const out = new Float32Array(blocks * BLOCK);
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  for (let b = 0; b < blocks; b++) {
    core.process(l, r, undefined, b * BLOCK);
    out.set(l, b * BLOCK);
  }
  return out;
}

describe('an installed plugin in the engine', () => {
  it('gets the track’s notes once a block, and its sound is the track’s', () => {
    const bridge = new FakeBridge();
    const out = run(song(), bridge, 8);
    const firstNote = bridge.started.find((s) => s.events.length);
    expect(firstNote?.key).toBe('t:trk_a');
    expect(firstNote?.events[0]?.[1]).toBe(EV_ON);
    expect(firstNote?.events[0]?.[2]).toBe(50);
    // the track's fader at 0 dB: the plugin's 0.5 comes through (the master's own gain is unity too)
    expect(Math.max(...out)).toBeGreaterThan(0.3);
    expect(bridge.transports.length).toBe(8);
    expect(bridge.transports[0]?.playing).toBe(true);
  });

  it('is silent where there’s no bridge (a browser, a render on the host)', () => {
    const out = run(song(), null, 4);
    expect(Math.max(...out.map(Math.abs))).toBe(0);
  });

  it('as an insert, has the strip’s sound go through it', () => {
    const p = song();
    (p.tracks[0] as Project['tracks'][number]).channel.inserts = [
      {
        id: 'fx_x',
        type: 'hosted',
        bypass: false,
        params: {},
        hosted: {
          plugin: { format: 'clap', uid: 'y', name: 'Y', vendor: 'V', version: '1', kind: 'effect' },
          host: 'hst_a',
          hostName: 'Here',
        },
      },
    ];
    const bridge = new FakeBridge();
    const out = run(p, bridge, 8);
    expect(bridge.started.some((s) => s.key === 'fx_x' && s.inputs === 2)).toBe(true);
    // the instrument's 0.5, halved by the insert
    expect(Math.max(...out)).toBeCloseTo(0.25, 2);
    // one that delays its sound, in Low Latency Mode: left out, its strip plays on without it
    const late = new FakeBridge();
    late.delays.set('fx_x', 64);
    const now = run(p, late, 8, true);
    expect(late.started.some((s) => s.key === 'fx_x')).toBe(false);
    expect(Math.max(...now)).toBeCloseTo(0.5, 2);
  });

  it('keeps its strip, and what that feeds, on the render thread', () => {
    const p = song();
    const other = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
    other.id = 'trk_b';
    p.tracks.push(other);
    const segments = compileTempo(p, SR);
    const graph = compileGraph(p, (id) => (id === 'trk_a' ? 1 : 2), segments);
    const owners = aheadOwners(graph, 4, () => 0.1);
    expect(owners[1]).toBe(-1);
    expect(owners[2]).toBeGreaterThanOrEqual(0);
  });

  it('renders its other outputs apart in the same pass: each bus tapped before its muted fader', async () => {
    // (a freeze's song: the track alone to the master, each other output into a muted bus of its own)
    const p = song();
    const bus = newBus('Output 2');
    bus.id = 'bus_out2';
    bus.channel.inserts = [];
    bus.channel.mute = true;
    p.buses = [bus];
    const lead = p.tracks[0] as Project['tracks'][number];
    if (lead.instrument.type === 'plugin') lead.instrument.outputs = [{ pair: 1, bus: 'bus_out2' }];
    const nothing = () => Promise.reject(new Error('nothing to load'));
    const out = await renderSession(
      p,
      { instrument: nothing, sample: nothing, audio: nothing, impulse: nothing },
      {
        sampleRate: SR,
        from: 0,
        to: PPQ * 4,
        tail: 0,
        finish: false,
        hosted: new FakeBridge(),
        plays: () => true,
        taps: ['bus_out2'],
      },
    );
    const peak = (c: Float32Array | undefined) => Math.max(...(c ?? [0]));
    // the mix is its first pair's alone; the tap holds its second pair, frame for frame as long
    expect(peak(out.channels[0])).toBeCloseTo(0.5, 2);
    const tap = out.taps?.bus_out2;
    expect(tap).toHaveLength(2);
    expect(peak(tap?.[0])).toBeCloseTo(0.2, 2);
    expect(tap?.[0]?.length).toBe(out.channels[0]?.length);
  });

  it('sends its other outputs into their buses, which play where it does', () => {
    const p = song();
    const bus = newBus('Kick');
    bus.id = 'bus_kick';
    bus.channel.inserts = [];
    p.buses = [bus];
    const lead = p.tracks[0] as Project['tracks'][number];
    if (lead.instrument.type === 'plugin') lead.instrument.outputs = [{ pair: 1, bus: 'bus_kick' }];
    // the main pair's 0.5 and the second pair's 0.2, through its bus
    expect(Math.max(...run(p, new FakeBridge(), 8))).toBeCloseTo(0.7, 2);
    // (a bus fed by it is on the render thread too)
    const segments = compileTempo(p, SR);
    const graph = compileGraph(p, (id) => (id === 'trk_a' ? 1 : id === 'bus_kick' ? 3 : 2), segments);
    expect(graph.tracks[0]?.outputs).toEqual([{ pair: 1, bus: 'bus_kick' }]);
    const plan = aheadPlan(
      graph,
      aheadOwners(graph, 4, () => 0.1),
    );
    expect(plan.owners[1]).toBe(-1);
    expect(plan.edges[0]?.some((e) => e.kind === 4 && e.to === 1)).toBe(true);
  });
});
