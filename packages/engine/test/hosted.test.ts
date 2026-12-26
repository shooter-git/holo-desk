import { newBus, newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { aheadOwners, aheadPlan } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, meterTicks, tickToFrame } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import {
  EV_BEND,
  EV_CC,
  EV_OFF,
  EV_ON,
  type HostedBridge,
  type HostedEvents,
  type HostedTransport,
  renderSession,
} from '../src/index.ts';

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

  it('lets go of what a MIDI effect before it had it sound when that comes or goes', () => {
    for (const type of ['harmonizer', 'scale', 'chord', 'arpeggiator', 'drummer'] as const) {
      const p = song();
      const t = p.tracks[0] as Project['tracks'][number];
      t.midiFx = [newPlugin(type, type === 'scale' ? { transpose: 5 } : {})];
      const bridge = new FakeBridge();
      const segments = compileTempo(p, SR);
      const core = new EngineCore(SR, () => {});
      core.hosted = bridge;
      const graph = () => core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
      core.receive({ type: 'init', ring: null, meters: null, transport: null });
      core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
      graph();
      core.receive({ type: 'sequence', num: 1, events: compileTrack(t, segments) });
      core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
      const l = new Float32Array(BLOCK);
      let at = 0;
      const sounding = new Set<number>();
      const run = (blocks: number) => {
        bridge.started = [];
        for (let b = 0; b < blocks; b++) core.process(l, l, undefined, BLOCK * at++);
        for (const { events } of bridge.started)
          for (const [, kind, key] of events)
            if (kind === EV_ON) sounding.add(key as number);
            else if (kind === EV_OFF) sounding.delete(key as number);
      };
      run(20);
      expect(sounding.size, type).toBeGreaterThan(0);
      t.midiFx = [{ ...(t.midiFx[0] as (typeof t.midiFx)[number]), bypass: true }];
      graph();
      run(1);
      expect([...sounding], `${type} bypassed`).toEqual([]);
      // (once: nothing more until the song's own next event, the note's end)
      run(20);
      expect(bridge.started.flatMap((s) => s.events)).toEqual([]);
      // and put back with a note played by hand held
      core.receive({ type: 'live', events: [0x90, 72, 100, 1] });
      run(2);
      expect([...sounding], type).toEqual([72]);
      t.midiFx = [{ ...(t.midiFx[0] as (typeof t.midiFx)[number]), bypass: false }];
      graph();
      run(1);
      expect(sounding.has(72), `${type} back`).toBe(false);
    }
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

describe('an edit while a plugin on a networked host plays the song', () => {
  /** A beat ahead of the song, at 120 bpm (its sound takes that long to come back). */
  const LEAD = SR / 2;
  class Networked extends FakeBridge {
    lead = LEAD;
    ahead(): number {
      return this.lead;
    }
  }
  const beats = (n: number) => n * PPQ;
  const region = (notes: [from: number, to: number, key: number][], cc: Record<string, [number, number][]> = {}) => ({
    ...newRegion(0, beats(32)),
    notes: notes.map(([from, to, p]) => ({ t: beats(from), d: beats(to - from), p, v: 100 })),
    cc,
  });

  /** The song played: `run` plays on for so many beats and says the notes and pedal that went to the plugin, `edit` changes its notes. */
  const played = (notes: ReturnType<typeof region>) => {
    const p = song();
    const t = p.tracks[0] as Project['tracks'][number];
    const bridge = new Networked();
    const segments = compileTempo(p, SR);
    const core = new EngineCore(SR, () => {});
    core.hosted = bridge;
    core.receive({ type: 'init', ring: null, meters: null, transport: null });
    core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(p) });
    core.receive({ type: 'graph', graph: compileGraph(p, () => 1, segments) });
    const edit = (r: ReturnType<typeof region>) =>
      core.receive({ type: 'sequence', num: 1, events: compileTrack({ ...t, regions: [r] }, segments) });
    edit(notes);
    const l = new Float32Array(BLOCK);
    let at = 0;
    const run = (length: number): number[][] => {
      bridge.started = [];
      const end = at + Math.max(1, Math.round((length * LEAD) / BLOCK));
      while (at < end) core.process(l, l, undefined, BLOCK * at++);
      return bridge.started.flatMap((s) => s.events.filter(([, kind]) => kind !== EV_BEND).map(([, ...x]) => x));
    };
    const cycle = (to: number) =>
      core.receive({ type: 'cycle', on: true, start: 0, end: Math.round(tickToFrame(segments, beats(to))) });
    core.receive({ type: 'play', frame: 0, record: false, countIn: 0 });
    return { bridge, edit, run, cycle };
  };

  it('ends a note that has gone, once, and no other', () => {
    const s = played(
      region([
        [1, 8, 50],
        [1, 8, 57],
      ]),
    );
    expect(s.run(1)).toEqual([
      [EV_ON, 50],
      [EV_ON, 57],
    ]);
    s.edit(region([[1, 8, 57]]));
    expect(s.run(1)).toEqual([[EV_OFF, 50]]);
    s.edit(
      region([
        [1, 8, 57],
        [16, 17, 60],
      ]),
    );
    expect(s.run(1)).toEqual([]);
  });

  it('goes by what the plugin has been sent, a lead ahead of the playhead', () => {
    // the playhead at beat 1, the plugin sent the song up to beat 2: a note and the pedal start between them
    const was = region([[1.5, 8, 50]], { '64': [[beats(1.5), 127]] });
    const s = played(was);
    expect(s.run(1)).toEqual([
      [EV_ON, 50],
      [EV_CC, 64],
    ]);
    // an edit somewhere else leaves them
    s.edit({ ...was, notes: [...was.notes, ...region([[16, 17, 60]]).notes] });
    expect(s.run(0)).toEqual([]);
    // the note ending sooner, but after the playhead: its end won't be sent, so it ends now
    s.edit(region([[1.5, 1.8, 50]], was.cc));
    expect(s.run(0)).toEqual([[EV_OFF, 50]]);
    s.edit(region([]));
    expect(s.run(1)).toEqual([[EV_CC, 64]]);
  });

  it('counts from the start of a cycle once it has read around its end', () => {
    const was = region([
      [0, 2, 50],
      [0.5, 1, 57],
    ]);
    const s = played(was);
    s.cycle(4);
    // the playhead just before the cycle's end; the plugin has been sent the start again
    s.run(3.25);
    s.edit({ ...was, notes: [...was.notes, ...region([[16, 17, 60]]).notes] });
    // (and what comes next there is still sent)
    expect(s.run(0.5)).toEqual([[EV_ON, 57]]);
  });

  it('goes by the playhead once the plugin plays here again', () => {
    const was = region([[0, 2, 50]]);
    const s = played(was);
    s.run(0.5);
    s.bridge.lead = 0;
    s.run(1.25);
    // (sent afresh from here on: a note under the playhead that it holds)
    const now = region([[1.8, 6, 57]]);
    s.edit(now);
    expect(s.run(0.25)).toContainEqual([EV_ON, 57]);
    s.run(1);
    s.edit({ ...now, notes: [...now.notes, ...region([[16, 17, 60]]).notes] });
    expect(s.run(0)).toEqual([]);
  });
});
