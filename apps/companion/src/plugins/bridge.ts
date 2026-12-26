/**
 * The render thread's side of installed plugins: each block, an instance's events go into its
 * helper's shared memory, the helper is kicked and the engine goes on; where the track mixes, the
 * bridge waits for the helper (a few tens of microseconds, usually) and copies the sound back. No
 * buffer between them: a plugin is heard in the same block as HO[LO]'s own instruments.
 *
 * A helper that's late (the plugin took longer than the device's period) leaves that block silent
 * there, and is never written to again until it has finished (whatever it was given waits); one late
 * for long is reported to the main thread, which takes it as hung (hub.ts).
 */
import type { HostedBridge, HostedEvents, HostedParamChange, HostedTransport } from '@holo/engine';
import { EV_BEND, EV_CC, EV_OFF, EV_ON, EV_PRESSURE, hostedEvent } from '@holo/engine';
import { EventList } from '@holo/engine/midifx';
import type { Native } from '../native.ts';
import { HelperMemory, HP, helperBytes, LAYOUT, type TransportIn } from './layout.ts';

/** How an instance is placed: the helper's memory and its slot there (main thread → render thread). */
export interface HostedAttach {
  type: 'hostedAttach';
  key: string;
  shm: string;
  slots: number;
  slot: number;
  /** Channels in (an effect's main pair, then its side chain) and out (pairs: main first). */
  ins: number;
  outs: number;
  latency: number;
  offline?: boolean;
}

interface EventSink {
  push(offset: number, kind: number, a: number, b: number): void;
}

interface Helper {
  id: number;
  mem: HelperMemory;
  shm: string;
  /** The block it was last kicked for, and whether it has finished it. */
  go: number;
  busy: boolean;
  keys: number;
}

interface Placed {
  helper: Helper;
  slot: number;
  ins: number;
  outs: number;
  latency: number;
  /** Blocks in a row it didn't answer in time. */
  late: number;
  /** Started this block and not yet taken back. */
  pending: boolean;
  sleep: boolean;
  offline: boolean;
  /** Events and changes that couldn't go in yet (the helper was still busy): they go with the next block. */
  carry: { type: number; key: number; value: number; channel: number }[];
  carryParams: HostedParamChange[];
  /**
   * A MIDI effect's: it was late with a block, so what it says of it is still to come; it never ran one (its
   * state was being set), whose events are still in its slot; it answered this one; and what it said of the
   * blocks it was late with, not taken yet.
   */
  owes: boolean;
  unrun: boolean;
  answered: boolean;
  said: EventList | null;
}

export type BridgeReport =
  | { type: 'hostedLate'; key: string; blocks: number }
  | { type: 'hostedEdits'; key: string; edits: number[] };

export class PluginBridge implements HostedBridge {
  private readonly native: Native;
  private readonly report: (msg: BridgeReport) => void;
  private readonly helpers = new Map<string, Helper>();
  private readonly placed = new Map<string, Placed>();
  private transportIn: TransportIn = {
    tempo: 120,
    ppq: 0,
    barPpq: 0,
    frame: 0,
    cycleStart: 0,
    cycleEnd: 0,
    num: 4,
    den: 4,
    flags: 0,
  };
  /** How long a block may wait for a helper, µs (most of the device's period). */
  budgetUs = 2500;
  /** Blocks in a row late before the main thread hears it's hung (about two seconds of them). */
  lateLimit = 750;

  constructor(native: Native, report: (msg: BridgeReport) => void) {
    this.native = native;
    this.report = report;
  }

  attach(a: HostedAttach): void {
    this.detach(a.key);
    let h = this.helpers.get(a.shm);
    if (!h) {
      const id = this.native.pluginAttach(a.shm, helperBytes(a.slots));
      h = {
        id,
        mem: new HelperMemory(this.native.pluginBuffer(id), a.slots),
        shm: a.shm,
        go: 0,
        busy: false,
        keys: 0,
      };
      this.helpers.set(a.shm, h);
    }
    h.keys++;
    this.placed.set(a.key, {
      helper: h,
      slot: a.slot,
      ins: Math.min(HP.MAX_IN, a.ins),
      outs: Math.min(HP.MAX_OUT, Math.max(2, a.outs)),
      latency: a.latency,
      late: 0,
      pending: false,
      sleep: false,
      offline: a.offline === true,
      carry: [],
      carryParams: [],
      owes: false,
      unrun: false,
      answered: false,
      said: null,
    });
  }

  /** The instance is gone (unloaded, or its helper ended): its memory is let go with the helper's last one. */
  detach(key: string): void {
    const p = this.placed.get(key);
    if (!p) return;
    this.placed.delete(key);
    const h = p.helper;
    if (--h.keys <= 0) {
      this.helpers.delete(h.shm);
      // (nothing may read the memory after this: every view of it goes with the helper object)
      this.native.pluginDetach(h.id);
    }
  }

  /** A helper ended: every instance in it goes, at once. */
  helperGone(shm: string): void {
    for (const [key, p] of [...this.placed]) if (p.helper.shm === shm) this.detach(key);
  }

  setLatency(key: string, frames: number): void {
    const p = this.placed.get(key);
    if (p) p.latency = frames;
  }

  keys(): string[] {
    return [...this.placed.keys()];
  }

  // ---- HostedBridge ----

  ready(key: string): boolean {
    return this.placed.has(key);
  }

  latency(key: string): number {
    return this.placed.get(key)?.latency ?? 0;
  }

  sleeping(key: string): boolean {
    return this.placed.get(key)?.sleep ?? true;
  }

  setTransport(t: HostedTransport): void {
    const tr = this.transportIn;
    tr.tempo = t.tempo;
    tr.ppq = t.ppq;
    tr.barPpq = t.barPpq;
    tr.frame = t.frame;
    tr.cycleStart = t.cycleStart;
    tr.cycleEnd = t.cycleEnd;
    tr.num = t.num;
    tr.den = t.den;
    tr.flags =
      HP.TR_TEMPO | (t.playing ? HP.TR_PLAYING : 0) | (t.recording ? HP.TR_RECORDING : 0) | (t.cycle ? HP.TR_CYCLE : 0);
  }

  /** Waits for the helper's last block (it must be done before its memory is written again). */
  private settle(h: Helper, us: number): boolean {
    if (!h.busy) return true;
    if (this.native.pluginWait(h.id, h.go, us) === 1) {
      h.busy = false;
      return true;
    }
    return false;
  }

  start(
    key: string,
    n: number,
    events: HostedEvents | null,
    channel: number,
    params: HostedParamChange[] | null,
    inputs: (Float32Array | null)[] | null,
    reset: boolean,
    more?: { events: HostedEvents; channel: number }[],
  ): boolean {
    const p = this.placed.get(key);
    if (!p) return false;
    const h = p.helper;
    // still busy with an earlier block (late): this one waits for it, a little
    if (!this.settle(h, p.offline ? 60e6 : 200)) {
      this.keep(p, events, channel, params);
      if (more) for (const m of more) this.keep(p, m.events, m.channel, null);
      p.pending = false;
      return false;
    }
    const mem = h.mem;
    const slot = p.slot;
    const nIn = inputs ? Math.min(p.ins || inputs.length, inputs.length, HP.MAX_IN) : 0;
    // what a MIDI effect said too late, before its slot is written again (told to start afresh, that's past)
    if (p.owes) {
      p.owes = false;
      if (mem.status(slot) === HP.ST_SILENT) p.unrun = true;
      else {
        p.said ??= new EventList();
        this.read(p, p.said, true);
      }
    }
    if (reset) p.said?.clear();
    p.answered = false;
    const unrun = p.unrun ? mem.count(slot) : 0;
    p.unrun = false;
    mem.begin(slot, n, (reset ? HP.RUN_RESET : 0) | (p.offline ? HP.RUN_OFFLINE : 0), nIn, p.outs);
    if (unrun) mem.again(slot, unrun);
    mem.transport(slot, this.transportIn);
    for (const c of p.carry) mem.event(slot, 0, c.type, c.channel, c.key, c.value);
    p.carry.length = 0;
    for (const c of p.carryParams) mem.param(slot, 0, c.index, c.value);
    p.carryParams.length = 0;
    const put = (list: HostedEvents, ch: number) => {
      for (let i = 0; i < list.count; i++) {
        const e = hostedEvent(list.kind[i] as number, list.a[i] as number, list.b[i] as number);
        if (!e) continue;
        const off = Math.max(0, Math.min(n - 1, list.offset[i] as number));
        mem.event(slot, off, e.type, ch, e.key, e.value);
      }
    };
    if (events) put(events, channel);
    // a multi-timbral plugin's other parts, each on its own channel
    if (more) for (const m of more) put(m.events, m.channel);
    if (params) for (const c of params) mem.param(slot, Math.max(0, Math.min(n - 1, c.offset)), c.index, c.value);
    if (inputs)
      for (let k = 0; k < nIn; k++) {
        const src = inputs[k];
        const dst = mem.input(slot, k);
        if (src) dst.set(src.subarray(0, n));
        else dst.fill(0, 0, n);
      }
    mem.setJobs([slot]);
    h.go = this.native.pluginKick(h.id);
    h.busy = true;
    p.pending = true;
    return true;
  }

  /** What couldn't go in this block, kept for the next (note-offs are never dropped). */
  private keep(p: Placed, events: HostedEvents | null, channel: number, params: HostedParamChange[] | null): void {
    if (events)
      for (let i = 0; i < events.count && p.carry.length < 256; i++) {
        const e = hostedEvent(events.kind[i] as number, events.a[i] as number, events.b[i] as number);
        if (e) p.carry.push({ ...e, channel });
      }
    if (params) for (const c of params) if (p.carryParams.length < 256) p.carryParams.push(c);
  }

  finish(key: string, outs: Float32Array[], n: number, add: boolean): boolean {
    const p = this.placed.get(key);
    if (!p?.pending) return false;
    p.pending = false;
    const h = p.helper;
    if (!this.settle(h, p.offline ? 60e6 : this.budgetUs)) {
      if (++p.late === this.lateLimit) this.report({ type: 'hostedLate', key, blocks: p.late });
      p.owes = outs.length === 0;
      return false;
    }
    p.late = 0;
    const mem = h.mem;
    const slot = p.slot;
    p.sleep = mem.sleep(slot);
    const latency = mem.latency(slot);
    if (latency !== p.latency) p.latency = latency;
    if (mem.status(slot) === HP.ST_SILENT) {
      p.unrun = outs.length === 0;
      return false;
    }
    p.answered = true;
    const count = Math.min(outs.length, p.outs);
    for (let k = 0; k < count; k++) {
      const src = mem.output(slot, k);
      const dst = outs[k] as Float32Array;
      if (add) for (let i = 0; i < n; i++) dst[i] = (dst[i] as number) + (src[i] as number);
      else dst.set(src.subarray(0, n));
    }
    const edits = mem.outParams(slot);
    if (edits.length) this.report({ type: 'hostedEdits', key, edits });
    return true;
  }

  /** What a plugin has played (a MIDI effect's notes), as the engine's events: of the blocks it was late with, then this one's. */
  events(key: string, out: EventSink): void {
    const p = this.placed.get(key);
    if (!p) return;
    const { said } = p;
    if (said?.count) {
      for (let i = 0; i < said.count; i++)
        out.push(0, said.kind[i] as number, said.a[i] as number, said.b[i] as number);
      said.clear();
    }
    if (p.answered) this.read(p, out, false);
  }

  /** What's in its slot of a block it has finished (`late`: heard from the start of one after it). */
  private read(p: Placed, out: EventSink, late: boolean): void {
    const mem = p.helper.mem;
    const b = mem.base(p.slot);
    const n = Math.min(HP.MAX_OUT_EVENTS, mem.u32[(b + LAYOUT.out_n_events) / 4] as number);
    for (let i = 0; i < n; i++) {
      const e = b + LAYOUT.out_events + i * LAYOUT.event_size;
      const offset = late ? 0 : (mem.u32[e / 4] as number);
      const type = mem.u16[(e + 4) / 2] as number;
      const key = mem.u16[(e + 12) / 2] as number;
      const value = mem.f32[(e + 16) / 4] as number;
      if (type === 1) out.push(offset, EV_ON, key, Math.max(1, Math.round(value * 127)));
      else if (type === 2) out.push(offset, EV_OFF, key, 0);
      else if (type === 3) out.push(offset, EV_CC, key, Math.round(value * 127));
      else if (type === 4) out.push(offset, EV_BEND, Math.round(value * 8192), 0);
      else if (type === 5) out.push(offset, EV_PRESSURE, Math.round(value * 127), 0);
      else if (type === 9) {
        const data = mem.u32[(e + 20) / 4] as number;
        const st = data & 0xf0;
        const d1 = (data >> 8) & 0x7f;
        const d2 = (data >> 16) & 0x7f;
        if (st === 0x90 && d2) out.push(offset, EV_ON, d1, d2);
        else if (st === 0x80 || st === 0x90) out.push(offset, EV_OFF, d1, 0);
        else if (st === 0xb0) out.push(offset, EV_CC, d1, d2);
        else if (st === 0xe0) out.push(offset, EV_BEND, ((d2 << 7) | d1) - 8192, 0);
        else if (st === 0xd0) out.push(offset, EV_PRESSURE, d1, 0);
      }
    }
  }
}
