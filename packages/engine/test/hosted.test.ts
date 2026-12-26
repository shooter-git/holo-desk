import { newBus, newPlugin, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { aheadOwners, aheadPlan } from '../src/ahead.ts';
import { compileGraph, compileTempo, compileTrack, frameToTick, meterTicks, tickToFrame } from '../src/compile.ts';
import { EngineCore } from '../src/core.ts';
import { HostedMidiEffect } from '../src/hosted.ts';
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
import { EventList } from '../src/midifx.ts';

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

  it('among the MIDI effects, is sent the ends its keys have lost, and nothing else is cut', () => {
    const sent: { events: number[][]; reset: boolean }[] = [];
    let late = false;
    const bridge: HostedBridge = {
      ready: () => true,
      latency: () => 0,
      sleeping: () => false,
      setTransport: () => {},
      start: (_key, _n, e, _channel, _params, _inputs, reset) => {
        const events = Array.from({ length: e?.count ?? 0 }, (_, i) => [e?.offset[i], e?.kind[i], e?.a[i]] as number[]);
        sent.push({ events, reset });
        return !late;
      },
      finish: () => true,
      events: () => {},
    };
    const fx = new HostedMidiEffect('fx_x', { hosted: bridge });
    const play = (...events: [number, number, number][]) => {
      const list = new EventList();
      for (const [offset, kind, key] of events) list.push(offset, kind, key, kind === EV_ON ? 100 : 0);
      fx.process(list, new EventList(), BLOCK);
      return sent.at(-1);
    };
    expect(play([0, EV_ON, 60], [0, EV_ON, 64], [0, EV_ON, 67], [0, EV_ON, 71])).toMatchObject({ reset: true });
    // an effect before it is switched: 60's end still comes, 64 is struck again, a new key goes down
    fx.strand();
    play([5, EV_OFF, 60], [6, EV_ON, 64]);
    play([0, EV_ON, 72]);
    fx.letGo();
    // (67's comes in the very block)
    expect(play([9, EV_OFF, 67], [9, EV_ON, 74])).toEqual({
      events: [
        [0, EV_OFF, 71],
        [9, EV_OFF, 67],
        [9, EV_ON, 74],
      ],
      reset: false,
    });
    expect(play()).toEqual({ events: [], reset: false });
    // told to start afresh, it's also sent the ends of the keys it has: some kinds of plugin can only be told so
    fx.reset();
    expect(play([0, EV_ON, 72])).toEqual({
      events: [
        [0, EV_OFF, 64],
        [0, EV_OFF, 72],
        [0, EV_OFF, 74],
        [0, EV_ON, 72],
      ],
      reset: true,
    });
    // still at the block before, it's sent this one's with the next (the bridge keeps them): not twice, and known
    late = true;
    fx.reset();
    expect(play([0, EV_ON, 72], [0, EV_ON, 76])?.events).toEqual([
      [0, EV_OFF, 72],
      [0, EV_ON, 72],
      [0, EV_ON, 76],
    ]);
    late = false;
    expect(play()).toEqual({ events: [], reset: true });
    fx.strand();
    play([0, EV_OFF, 72]);
    fx.letGo();
    expect(play()).toEqual({ events: [[0, EV_OFF, 76]], reset: false });
  });

  describe('a MIDI effect that answers late', () => {
    /**
     * A MIDI effect that plays an octave up. `state`: on time; late (it answers after the block); busy (nor is it
     * done as the next one starts); unrun (its state is being set: it never runs the block); or gone (not here).
     */
    const octaves = () => {
      const s = {
        state: 'here' as 'here' | 'late' | 'busy' | 'unrun' | 'gone',
        lead: 0,
        given: [] as string[],
        asks: 0,
      };
      const said = new EventList();
      let ran = true;
      const word = (kind: number) => (kind === EV_ON ? 'on' : kind === EV_OFF ? 'off' : kind === EV_CC ? 'cc' : 'bend');
      const bridge: HostedBridge = {
        ready: () => s.state !== 'gone',
        latency: () => 0,
        ahead: () => s.lead,
        sleeping: () => false,
        setTransport: () => {},
        free: () => {
          s.asks++;
          return s.state !== 'busy';
        },
        unrun: () => !ran,
        start: (_key, _n, e) => {
          said.clear();
          ran = s.state !== 'unrun';
          for (let i = 0; ran && i < (e?.count ?? 0); i++) {
            const [kind, a, b] = [e?.kind[i], e?.a[i], e?.b[i]] as [number, number, number];
            s.given.push(`${word(kind)} ${a}`);
            said.push(e?.offset[i] as number, kind, kind === EV_CC ? a : a + 12, b);
          }
          return true;
        },
        finish: () => s.state === 'here',
        events: (_key, out) => {
          for (let i = 0; i < said.count; i++)
            out.push(said.offset[i] as number, said.kind[i] as number, said.a[i] as number, said.b[i] as number);
        },
      };
      const fx = new HostedMidiEffect('fx_x', { hosted: bridge });
      const block = (...events: [number, number, number?][]) => {
        const list = new EventList();
        for (const [kind, a, b] of events) list.push(9, kind, a, b ?? (kind === EV_ON ? 100 : 0));
        const out = new EventList();
        fx.process(list, out, BLOCK);
        return Array.from({ length: out.count }, (_, i) =>
          [`${word(out.kind[i] as number)} ${out.a[i]}`, ...(out.kind[i] === EV_CC ? [out.b[i]] : [])].join(' '),
        );
      };
      const blocks = (n: number) => Array.from({ length: n }, () => block()).flat();
      return { s, fx, block, blocks };
    };

    it('has the note a moment later: its start never goes past it, to hang there', () => {
      const { s, fx, block } = octaves();
      s.state = 'late';
      expect(block([EV_ON, 60])).toEqual([]);
      expect(fx.busy()).toBe(true);
      s.state = 'here';
      expect(block()).toEqual(['on 72']);
      expect(fx.busy()).toBe(false);
      // and late with the end
      s.state = 'late';
      expect(block([EV_OFF, 60])).toEqual([]);
      s.state = 'here';
      expect(block()).toEqual(['off 72']);
      expect(s.given).toEqual(['on 60', 'off 60']);
    });

    it('still at the block before, has this one’s notes with the next', () => {
      const { s, block } = octaves();
      s.state = 'late';
      expect(block([EV_ON, 60])).toEqual([]);
      s.state = 'busy';
      expect(block([EV_ON, 64])).toEqual([]);
      expect(block([EV_OFF, 60])).toEqual([]);
      s.state = 'here';
      expect(block()).toEqual(['on 72', 'on 76', 'off 72']);
    });

    it('that never ran a block has its notes go past it there and then, and is sent the ends of what it has', () => {
      const { s, block, blocks } = octaves();
      expect(block([EV_ON, 60])).toEqual(['on 72']);
      s.state = 'unrun';
      // a short note, heard in its time, and never again
      expect(block([EV_ON, 62])).toEqual(['on 62']);
      expect(block([EV_OFF, 62])).toEqual(['off 62']);
      // the end of what the effect has is kept for it; a key struck now is up by its own end
      expect(block([EV_OFF, 60], [EV_ON, 65])).toEqual(['off 60', 'on 65']);
      blocks(100);
      s.state = 'here';
      expect(block()).toEqual(['off 72']);
      expect(block([EV_OFF, 65])).toEqual(['off 65', 'off 77']);
      expect(s.given).toEqual(['on 60', 'off 60', 'off 65']);
    });

    it('that never runs again: what it had sounding ends by itself, and its track rests', () => {
      const { s, fx, block, blocks } = octaves();
      block([EV_ON, 60]);
      s.state = 'unrun';
      block([EV_OFF, 60]);
      expect(fx.busy()).toBe(true);
      expect(blocks(40)).toEqual(['off 72']);
      expect(fx.busy()).toBe(false);
    });

    it('that’s gone with keys down: what it had sounding ends, and what went past it does by its own key', () => {
      const { s, block } = octaves();
      expect(block([EV_ON, 60])).toEqual(['on 72']);
      s.state = 'gone';
      expect(block([EV_ON, 64], [EV_CC, 64, 127])).toEqual(['off 72', 'on 64', 'cc 64 127']);
      s.state = 'here';
      // 64 was never the effect's: its end, and the pedal's, go where their starts went
      expect(block([EV_ON, 67])).toEqual(['on 79']);
      expect(block([EV_OFF, 64], [EV_CC, 64, 0])).toEqual(['off 64', 'cc 64 0', 'off 76', 'cc 64 0']);
      expect(block([EV_OFF, 67])).toEqual(['off 79']);
    });

    it('that’s been at one block long is played without, and its track rests, until it answers again', () => {
      const { s, fx, block, blocks } = octaves();
      s.state = 'late';
      expect(block([EV_ON, 60], [EV_ON, 64], [EV_CC, 64, 127])).toEqual([]);
      s.state = 'busy';
      expect(block([EV_OFF, 64], [EV_ON, 65])).toEqual([]);
      expect(block([EV_OFF, 65])).toEqual([]);
      // (the key that waited is heard, once; those up again by now aren't, out of their time)
      expect(blocks(40)).toEqual(['cc 64 127', 'on 60']);
      expect(fx.busy()).toBe(false);
      expect(block([EV_ON, 62], [EV_CC, 64, 0])).toEqual(['on 62', 'cc 64 0']);
      s.state = 'here';
      // back: the key it has is its own again; what ended meanwhile isn't heard (its pedal's up is, again)
      expect(block()).toEqual(['cc 64 0', 'off 60', 'on 72']);
      expect(s.given).toEqual(['on 60', 'on 64', 'cc 64', 'off 64', 'cc 64']);
      expect(block([EV_OFF, 62])).toEqual(['off 62', 'off 74']);
      expect(block([EV_ON, 65])).toEqual(['on 77']);
      expect(block([EV_OFF, 60], [EV_OFF, 65])).toEqual(['off 72', 'off 77']);
    });

    it('doesn’t cut what went past it on a key it had, nor lift the pedal put down since', () => {
      const { s, block, blocks } = octaves();
      // (72, by its own key 72 and by the effect's 60)
      expect(block([EV_ON, 60], [EV_CC, 64, 127])).toEqual(['on 72', 'cc 64 127']);
      for (const away of ['unrun', 'busy'] as const) {
        s.state = away;
        if (away === 'busy') blocks(40);
        expect(block([EV_OFF, 60], [EV_CC, 64, 0]).slice(-1)).toEqual(['cc 64 0']);
        expect(block([EV_ON, 72], [EV_CC, 64, 127]).slice(-2)).toEqual(['on 72', 'cc 64 127']);
        s.state = 'here';
        // its end of 60, and its pedal up, are of before
        expect(block()).toEqual([]);
        expect(block([EV_OFF, 72])).toEqual(['off 72', 'off 84']);
        expect(block([EV_ON, 60])).toEqual(['on 72']);
        block([EV_CC, 64, 0]);
        block([EV_CC, 64, 127]);
      }
    });

    it('has as many ends as starts of a key that’s down twice', () => {
      const { s, block, blocks } = octaves();
      block([EV_ON, 60]);
      block([EV_ON, 60]);
      s.state = 'busy';
      blocks(40);
      block([EV_OFF, 60]);
      block([EV_OFF, 60]);
      s.state = 'here';
      block();
      expect(s.given).toEqual(['on 60', 'on 60', 'off 60', 'off 60']);
    });

    it('is passed by on a networked host, which gives back sound alone', () => {
      const { s, block } = octaves();
      s.lead = 2560;
      expect(block([EV_ON, 60])).toEqual(['on 60']);
      expect(block([EV_OFF, 60])).toEqual(['off 60']);
      expect(s.given).toEqual([]);
    });

    it('has nothing left to end once it’s been silenced, and says nothing more of what was before', () => {
      const { s, fx, block } = octaves();
      s.state = 'gone';
      expect(block([EV_ON, 60])).toEqual(['on 60']);
      fx.reset();
      s.state = 'here';
      expect(block([EV_ON, 60])).toEqual(['on 72']);
      expect(block([EV_OFF, 60])).toEqual(['off 72']);
      for (const away of ['late', 'unrun'] as const) {
        s.state = away;
        block([EV_ON, 60]);
        s.state = 'busy';
        block([EV_ON, 62]);
        fx.reset();
        s.given = [];
        s.state = 'here';
        expect(block().filter((e) => e.startsWith('on'))).toEqual([]);
        expect(s.given.filter((e) => e.startsWith('on'))).toEqual([]);
        if (away === 'late') expect(s.given).toEqual(['off 60']);
      }
    });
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

describe('a plugin on a networked host playing the song', () => {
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
  const played = (
    notes: ReturnType<typeof region>,
    { from = 0, cycle: to = 0, lead = LEAD, midiFx = [] as Project['tracks'][number]['midiFx'] } = {},
  ) => {
    const p = song();
    const t = p.tracks[0] as Project['tracks'][number];
    t.midiFx = midiFx;
    const bridge = new Networked();
    bridge.lead = lead;
    let segments = compileTempo(p, SR);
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
    /** The playhead (a cycle's wraps not counted). */
    let pos = 0;
    const run = (length: number): number[][] => {
      bridge.started = [];
      const end = at + Math.max(1, Math.round((length * LEAD) / BLOCK));
      for (; at < end; pos += BLOCK) core.process(l, l, undefined, BLOCK * at++);
      return bridge.started.flatMap((s) => s.events.filter(([, kind]) => kind !== EV_BEND).map(([, ...x]) => x));
    };
    const cycle = (to: number) =>
      core.receive({ type: 'cycle', on: true, start: 0, end: Math.round(tickToFrame(segments, beats(to))) });
    const frameOf = (beat: number) => Math.round(tickToFrame(segments, beats(beat)));
    const play = (beat = 0, countIn = 0) => {
      core.receive({ type: 'play', frame: frameOf(beat), record: false, countIn: countIn * LEAD });
      pos = frameOf(beat) - countIn * LEAD;
    };
    const stop = () => core.receive({ type: 'stop' });
    /** To a beat, or (null) to where it is. */
    const locate = (beat: number | null) => {
      if (beat !== null) pos = frameOf(beat);
      core.receive({ type: 'locate', frame: pos });
    };
    if (to) cycle(to);
    play(from);
    /** Plays on for so many beats: what went to the plugin, each with the beats since (to a hundredth). */
    const timed = (length: number) => {
      run(length);
      return bridge.started.flatMap((s, i) =>
        s.events
          .filter(([, kind]) => kind !== EV_BEND)
          .map(([offset, ...x]) => [Math.round(((i * BLOCK + (offset as number)) / LEAD) * 100) / 100, ...x]),
      );
    };
    /** The tempo changes as the studio does it: the playhead to its own place in the music if that has moved, the song's events anew. */
    const tempo = (bpm: number | [beat: number, bpm: number][], notes: ReturnType<typeof region>, countIn = false) => {
      const points = typeof bpm === 'number' ? [[0, bpm] as const] : bpm;
      const next = { ...p, tempo: points.map(([beat, x]) => ({ tick: beats(beat), bpm: x })) };
      const was = segments;
      segments = compileTempo(next, SR);
      core.receive({ type: 'tempo', segments, ppq: PPQ, ...meterTicks(next) });
      const frame = countIn ? pos : Math.round(tickToFrame(segments, frameToTick(was, pos)));
      if (frame !== pos) core.receive({ type: 'locate', frame, same: true });
      pos = frame;
      edit(notes);
    };
    /** Another instrument in the plugin's place. */
    const instrument = (x: Project['tracks'][number]['instrument']) => {
      const other = { ...p, tracks: [{ ...t, instrument: x }] };
      core.receive({ type: 'graph', graph: compileGraph(other, () => 1, segments) });
    };
    const live = (...events: number[]) => core.receive({ type: 'live', events });
    const uncycle = () => core.receive({ type: 'cycle', on: false, start: 0, end: 0 });
    return { bridge, core, edit, run, timed, cycle, uncycle, play, stop, locate, tempo, instrument, live };
  };

  it('lets go of its notes and its pedal when the song stops, once', () => {
    const s = played(
      region(
        [
          [0, 8, 50],
          [1.5, 8, 57],
          [3, 4, 60],
        ],
        { '64': [[beats(0.5), 127]] },
      ),
    );
    // the playhead at beat 1, the plugin sent the song up to beat 2
    expect(s.run(1)).toEqual([
      [EV_ON, 50],
      [EV_CC, 64],
      [EV_ON, 57],
    ]);
    s.stop();
    expect(s.run(1)).toEqual([
      [EV_OFF, 50],
      [EV_OFF, 57],
      [EV_CC, 64],
    ]);
    expect(s.run(4)).toEqual([]);
    // stopped again, or with nothing sent since: nothing to let go of
    s.stop();
    expect(s.run(1)).toEqual([]);
    // and it plays from there as it would have
    s.play(2.5);
    expect(s.run(1)).toContainEqual([EV_ON, 60]);
  });

  it('is sent what comes sooner than a lead from where the song starts at twice the pace, until it’s a lead ahead', () => {
    const s = played(
      region(
        [
          [0, 0.25, 50],
          [0.5, 8, 57],
          [1.5, 8, 60],
          [2.5, 8, 64],
        ],
        { '64': [[beats(1), 127]] },
      ),
    );
    // (in the song's order, a short note's end after its start: both at once, it would never sound)
    expect(s.timed(2)).toEqual([
      [0, EV_ON, 50],
      [0.12, EV_OFF, 50],
      [0.25, EV_ON, 57],
      [0.5, EV_CC, 64],
      [0.75, EV_ON, 60],
      // (a lead ahead from here on)
      [1.5, EV_ON, 64],
    ]);
  });

  it('goes on from where the song jumps to, its notes let go', () => {
    const s = played(
      region([
        [0, 8, 50],
        [16.5, 20, 60],
        [17.5, 20, 64],
      ]),
    );
    s.run(1);
    s.locate(16);
    expect(s.timed(1)).toEqual([
      [0, EV_OFF, 50],
      [0, EV_CC, 64],
      [0.25, EV_ON, 60],
      [0.75, EV_ON, 64],
    ]);
    // located where it is already: nothing is cut or sent twice
    s.locate(null);
    expect(s.run(0.5)).toEqual([]);
  });

  it('starts within a cycle whose end is nearer than a lead', () => {
    const s = played(
      region([
        [0, 0.25, 50],
        [3.75, 4, 57],
      ]),
      { cycle: 4, from: 3.5 },
    );
    expect(s.timed(1)).toEqual([
      [0.13, EV_ON, 57],
      [0.25, EV_OFF, 57],
      [0.25, EV_CC, 64],
      [0.25, EV_ON, 50],
      [0.37, EV_OFF, 50],
    ]);
    expect(s.run(2.4)).toEqual([[EV_ON, 57]]);
  });

  it('is sent every pass of a cycle shorter than its lead', () => {
    const s = played(region([[0, 0.125, 50]]), { cycle: 0.25, from: 0.1 });
    // (caught up by a beat in; four passes a beat from then on)
    s.run(1.2);
    expect(s.run(2).filter(([kind]) => kind === EV_ON)).toHaveLength(8);
    expect(s.run(2).filter(([kind]) => kind === EV_OFF)).toHaveLength(8);
  });

  it('keeps its place in the music when the tempo changes: nothing cut, and nothing sent twice', () => {
    const notes = region(
      Array.from({ length: 32 }, (_, i) => [i / 2, i / 2 + 0.25, 40 + i] as [number, number, number]),
    );
    const s = played({ ...notes, notes: [...notes.notes, ...region([[0, 20, 100]]).notes] });
    const all = [...s.run(1.1)];
    for (const bpm of [121, 124, 131, 90, 60, 119.5, 120]) {
      s.tempo(bpm, { ...notes, notes: [...notes.notes, ...region([[0, 20, 100]]).notes] });
      all.push(...s.run(0.4));
    }
    all.push(...s.run(4));
    const on = all.filter(([kind]) => kind === EV_ON).map(([, key]) => key as number);
    // each key once, in order (the song's keys go up)
    expect(on[0]).toBe(40);
    expect(on.filter((key) => key !== 100)).toEqual(Array.from({ length: on.length - 1 }, (_, i) => 40 + i));
    expect(on.length).toBeGreaterThan(14);
    // and the held one is held
    expect(all).not.toContainEqual([EV_OFF, 100]);
    // moved by hand just after, it lets go
    s.locate(8);
    expect(s.run(0)).toContainEqual([EV_OFF, 100]);
  });

  it('loses nothing when its lead grows or shrinks, or goes and comes back, as the song plays', () => {
    const notes = region([
      ...Array.from({ length: 60 }, (_, i) => [i / 4, i / 4 + 0.125, 30 + i] as [number, number, number]),
      [0, 24, 100],
    ]);
    const s = played(notes);
    const all = [...s.run(1.3)];
    for (const lead of [1.25, 0.5, 0, 1, 0, 1.5, 1]) {
      s.bridge.lead = Math.round(lead * LEAD);
      all.push(...s.run(0.9));
    }
    all.push(...s.run(2));
    const on = all.filter(([kind]) => kind === EV_ON).map(([, key]) => key as number);
    expect(on.filter((key) => key !== 100)).toEqual(Array.from({ length: on.length - 1 }, (_, i) => 30 + i));
    expect(on.length).toBeGreaterThan(36);
    expect(all).not.toContainEqual([EV_OFF, 100]);
  });

  it('reads through a count-in, so the first note is in time, and lets go of what it had', () => {
    const s = played(region([[0, 8, 50]]));
    expect(s.run(1)).toEqual([[EV_ON, 50]]);
    // two beats of count-in: the note goes a lead (a beat) before the song starts
    s.play(0, 2);
    expect(s.run(0.99)).toEqual([
      [EV_OFF, 50],
      [EV_CC, 64],
    ]);
    expect(s.run(0.02)).toEqual([[EV_ON, 50]]);
    expect(s.run(2)).toEqual([]);
    // a count-in shorter than the lead: at once
    s.stop();
    s.run(0);
    s.play(0, 0.5);
    expect(s.run(0)).toEqual([[EV_ON, 50]]);
    expect(s.run(1)).toEqual([]);
  });

  it('is in time from the first note on when the tempo changes in the count-in', () => {
    const notes = region(Array.from({ length: 16 }, (_, i) => [i / 2, i / 2 + 0.25, 50 + i]));
    for (const bpm of [240, 60, 45, 30]) {
      const s = played(notes);
      s.stop();
      s.play(0, 4);
      // (no place in the music to go to before the song's start: the studio only sends the tempo and the song)
      s.run(1);
      s.tempo(bpm, notes, true);
      // three beats of the count-in left, at 120, and the first note is a lead (one of them) ahead
      const on = s.timed(12).filter(([, kind]) => kind === EV_ON);
      expect(on.length, `at ${bpm}`).toBeGreaterThan(3);
      on.forEach(([at], i) => {
        expect(at, `note ${i + 1} at ${bpm}`).toBeCloseTo(2 + (i / 2) * (120 / bpm), 1);
      });
    }
  });

  it('leaves the playhead where every other engine has it when a cycle’s new place comes after the tempo’s', () => {
    // (the engines beside this one play no networked plugin: they go round where the last message said)
    const notes = region(rising(90));
    const [slower, faster] = [100, 150].map((bpm) => {
      const s = played(notes, { cycle: 4 });
      s.run(bpm === 100 ? 3.32 : 3.98);
      const [plain, alone] = [s, played(notes, { cycle: 4, lead: 0 })];
      alone.run(bpm === 100 ? 3.32 : 3.98);
      for (const x of [plain, alone]) {
        x.tempo(bpm, notes);
        x.run(0.04);
        x.cycle(4);
      }
      expect(plain.core).toHaveProperty('pos', (alone.core as unknown as { pos: number }).pos);
      // and the plugin goes on from there: its notes in the song's order, none of them twice
      plain.run(1.2);
      return struck(plain.run(1));
    }) as [number[], number[]];
    for (const on of [slower, faster]) {
      expect(on.length).toBeGreaterThan(2);
      on.slice(1).forEach((key, i) => {
        expect([1, -15]).toContain(key - (on[i] as number));
      });
    }
  });

  it('is sent a chord from one key at once, also while it waits for the song', () => {
    const s = played(region([[0, 16, 30]]), { midiFx: [newPlugin('chord', { chord: 0 })] });
    s.run(4);
    // half the tempo: it has been sent twice as far as it should have, and waits a lead
    s.tempo(60, region([[0, 16, 30]]));
    s.run(0.1);
    s.live(0x90, 60, 100, 1);
    expect(s.run(0)).toEqual([60, 64, 67].map((key) => [EV_ON, key]));
    s.live(0x80, 60, 0, 1);
    expect(s.run(0)).toEqual([60, 64, 67].map((key) => [EV_OFF, key]));
  });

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

  it('has its arpeggiator on the beat it’s heard on, not the playhead’s', () => {
    const s = played(region([[2, 4, 60]]), {
      midiFx: [{ id: 'mfx1', type: 'arpeggiator', bypass: false, params: {} }],
    });
    // (a lead that is no whole number of its steps)
    s.bridge.lead = 60 * BLOCK;
    const heard = s
      .timed(4)
      .filter(([, kind]) => kind === EV_ON)
      .map(([at]) => Math.round(((at as number) + s.bridge.lead / LEAD) * 100) / 100);
    expect(heard).toEqual([2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75]);
  });

  /** A note every sixteenth, each a key higher. */
  const rising = (count: number) =>
    Array.from({ length: count }, (_, i) => [i / 4, i / 4 + 0.125, 30 + i] as [number, number, number]);
  const struck = (events: number[][]) => events.filter(([kind]) => kind === EV_ON).map(([, key]) => key as number);
  const up = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

  it('takes a jump for one after an edit of the tempo further on, which moved nothing', () => {
    const notes = region([[0, 30, 100], ...rising(90)]);
    const s = played(notes);
    s.run(4);
    // the playhead stays where it is: the studio sends it nowhere
    s.tempo(
      [
        [0, 120],
        [24, 90],
      ],
      notes,
    );
    s.run(1);
    // then a hand moves it a little: back from beat 5 to 4.5
    s.locate(4.5);
    const now = s.run(0.25);
    expect(now).toContainEqual([EV_OFF, 100]);
    expect(struck(now)[0]).toBe(48);
  });

  it('sends each note once when the tempo changes between the playhead and what it has read', () => {
    const notes = region(rising(90));
    for (const bpm of [40, 240]) {
      const s = played(notes);
      const all = [...s.run(3)];
      s.tempo(
        [
          [0, 120],
          [3.3, bpm],
        ],
        notes,
      );
      all.push(...s.run(4));
      const on = struck(all);
      expect(on).toEqual(up(30, on.length));
      expect(on.length).toBeGreaterThan(15);
    }
  });

  it('goes on from where the ways part when the cycle changes under what it has read', () => {
    // the playhead half a beat before the end of a cycle of 4, the plugin sent the start again up to 0.5
    const before = () => {
      const s = played(region(rising(90)), { cycle: 4 });
      const on = struck(s.run(3.5));
      expect(on).toEqual([...up(30, 16), 30, 31]);
      return s;
    };
    // its end a little sooner: what comes next there, and nothing again
    const sooner = before();
    sooner.cycle(3.9);
    expect(struck(sooner.run(1)).slice(0, 4)).toEqual(up(32, 4));
    // off: on past what was its end
    const off = before();
    off.uncycle();
    expect(struck(off.run(1)).slice(0, 4)).toEqual(up(46, 4));
    // longer: past its old end, round the new one
    const longer = before();
    longer.cycle(5);
    expect(struck(longer.run(1.5)).slice(0, 6)).toEqual([...up(46, 4), 30, 31]);
  });

  it('has every step its drummer and arpeggiator make, from the downbeat on, however its lead changes', () => {
    for (const type of ['drummer', 'arpeggiator'] as const) {
      const steps = (leads: number[]) => {
        const s = played(region([[0, 30, 60]]), { midiFx: [{ id: 'mfx1', type, bypass: false, params: {} }] });
        const all: number[] = [];
        for (const lead of leads) {
          s.bridge.lead = Math.round((lead * LEAD) / BLOCK) * BLOCK;
          all.push(...struck(s.run(0.77)));
        }
        return all;
      };
      // (what a plugin here is sent: the same steps, in the same order, as far as each has come)
      const here = steps([0, 0, 0, 0, 0, 0, 0, 0]);
      const there = steps([0.3, 0.8, 0.4, 1, 0, 0.5, 0.1, 0.2]);
      expect(here.length).toBeGreaterThan(12);
      expect(there.length).toBeGreaterThan(12);
      const both = Math.min(here.length, there.length);
      expect(there.slice(0, both)).toEqual(here.slice(0, both));
    }
  });

  it('is sent what is played live in its place among the song’s events while it catches up', () => {
    const s = played(region(Array.from({ length: 400 }, (_, i) => [i / 100, i / 100 + 0.005, 40 + (i % 40)])));
    s.run(0);
    s.bridge.started = [];
    for (let k = 0; k < 20; k++) {
      s.live(0x90, 5, 99, 1, 0x80, 5, 0, 1);
      s.core.process(new Float32Array(BLOCK), new Float32Array(BLOCK), undefined, BLOCK * (k + 1));
    }
    expect(s.bridge.started).toHaveLength(20);
    for (const { events } of s.bridge.started) {
      const at = events.map(([offset]) => offset as number);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(at.every((x) => x >= 0 && x < BLOCK)).toBe(true);
      expect(events.filter(([, , key]) => key === 5)).toHaveLength(2);
    }
  });

  it('leaves the song to the instrument put in its place from the playhead on', () => {
    const s = played(region(rising(90)));
    s.run(2);
    s.instrument({ type: 'synth', preset: 'Soft Keys' });
    const got: number[] = [];
    const node = (s.core as unknown as { trackOrder: { events: { push: (...e: number[]) => void } }[] }).trackOrder[0];
    if (!node) throw new Error('no track');
    const push = node.events.push.bind(node.events);
    node.events.push = (...e: number[]) => {
      if (e[1] === EV_ON) got.push(e[2] as number);
      push(...e);
    };
    s.run(1);
    // the playhead at beat 2 (the plugin had the song up to 3): the notes from there
    expect(got.slice(0, 3)).toEqual([38, 39, 40]);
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
