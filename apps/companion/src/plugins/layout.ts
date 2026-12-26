/**
 * The shared memory between HO[LO] Engine and a plugin helper (native/plugin_ipc.h), as JavaScript
 * reads and writes it. The offsets are the C structs' (a test checks them against the helper's own
 * `holo-plugins layout`).
 */

export const HP = {
  /** The helper protocol's version: an Engine and a helper (or a format module) of another major don't talk. */
  VERSION_MAJOR: 1,
  BLOCK: 128,
  MAX_SLOTS: 64,
  MAX_EVENTS: 512,
  MAX_PARAMS: 512,
  MAX_OUT_EVENTS: 256,
  MAX_OUT_PARAMS: 128,
  MAX_IN: 8,
  MAX_OUT: 64,
  // flags of a block
  RUN_BYPASS: 1,
  RUN_RESET: 2,
  RUN_OFFLINE: 4,
  // transport flags
  TR_PLAYING: 1,
  TR_RECORDING: 2,
  TR_CYCLE: 4,
  TR_TEMPO: 8,
  // what the helper says of a block
  ST_OK: 0,
  ST_SILENT: 1,
  ST_ERROR: 2,
} as const;

export const LAYOUT = {
  header: 512,
  slot: 71936,
  go: 32,
  done: 96,
  beat: 160,
  n_jobs: 224,
  jobs: 228,
  chain: 356,
  frames: 0,
  n_events: 4,
  n_params: 8,
  flags: 12,
  in_channels: 16,
  out_channels: 20,
  transport: 64,
  status: 144,
  latency: 148,
  tail: 152,
  sleep: 156,
  out_n_events: 160,
  out_n_params: 164,
  silent: 168,
  events: 208,
  params: 16592,
  out_events: 24784,
  out_params: 32976,
  in: 35024,
  out: 39120,
  event_size: 32,
  param_size: 16,
  transport_size: 80,
} as const;

/** Bytes a helper with this many slots shares. */
export function helperBytes(slots: number): number {
  return LAYOUT.header + LAYOUT.slot * slots;
}

export interface TransportIn {
  tempo: number;
  ppq: number;
  barPpq: number;
  frame: number;
  cycleStart: number;
  cycleEnd: number;
  num: number;
  den: number;
  flags: number;
}

/** One helper's memory: its counters, its job list and its slots. */
export class HelperMemory {
  readonly u8: Uint8Array;
  readonly u16: Uint16Array;
  readonly u32: Uint32Array;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
  readonly slots: number;
  private readonly inViews: Float32Array[][] = [];
  private readonly outViews: Float32Array[][] = [];

  constructor(buffer: ArrayBuffer, slots: number) {
    this.u8 = new Uint8Array(buffer);
    this.u16 = new Uint16Array(buffer);
    this.u32 = new Uint32Array(buffer);
    this.i32 = new Int32Array(buffer);
    this.f32 = new Float32Array(buffer);
    this.f64 = new Float64Array(buffer);
    this.slots = slots;
    for (let s = 0; s < slots; s++) {
      const base = this.base(s);
      this.inViews.push(
        Array.from(
          { length: HP.MAX_IN },
          (_, k) => new Float32Array(buffer, base + LAYOUT.in + k * HP.BLOCK * 4, HP.BLOCK),
        ),
      );
      this.outViews.push(
        Array.from(
          { length: HP.MAX_OUT },
          (_, k) => new Float32Array(buffer, base + LAYOUT.out + k * HP.BLOCK * 4, HP.BLOCK),
        ),
      );
    }
  }

  base(slot: number): number {
    return LAYOUT.header + LAYOUT.slot * slot;
  }

  get done(): number {
    return Atomics.load(this.u32, LAYOUT.done / 4);
  }

  /** The jobs of the next kick: these slots in order (none chained). */
  setJobs(slots: readonly number[]): void {
    this.u32[LAYOUT.n_jobs / 4] = slots.length;
    for (let i = 0; i < slots.length; i++) {
      this.u16[LAYOUT.jobs / 2 + i] = slots[i] as number;
      this.u8[LAYOUT.chain + i] = 0;
    }
  }

  /** A block's settings for a slot. */
  begin(slot: number, frames: number, flags: number, inChannels: number, outChannels: number): void {
    const b = this.base(slot) / 4;
    this.u32[b + LAYOUT.frames / 4] = frames;
    this.u32[b + LAYOUT.n_events / 4] = 0;
    this.u32[b + LAYOUT.n_params / 4] = 0;
    this.u32[b + LAYOUT.flags / 4] = flags;
    this.u32[b + LAYOUT.in_channels / 4] = inChannels;
    this.u32[b + LAYOUT.out_channels / 4] = outChannels;
  }

  /** The events in the slot's list. */
  count(slot: number): number {
    return Math.min(HP.MAX_EVENTS, this.u32[(this.base(slot) + LAYOUT.n_events) / 4] as number);
  }

  /** The first events of its list as it was, for the block now begun, from its start. */
  again(slot: number, count: number): void {
    const b = this.base(slot);
    for (let i = 0; i < count; i++) this.u32[(b + LAYOUT.events + i * LAYOUT.event_size) / 4] = 0;
    this.u32[(b + LAYOUT.n_events) / 4] = count;
  }

  /** An event in the slot's list (false when the list is full). */
  event(
    slot: number,
    offset: number,
    type: number,
    channel: number,
    key: number,
    value: number,
    noteId = -1,
    data = 0,
  ): boolean {
    const b = this.base(slot);
    const n = this.u32[(b + LAYOUT.n_events) / 4] as number;
    if (n >= HP.MAX_EVENTS) return false;
    const e = b + LAYOUT.events + n * LAYOUT.event_size;
    this.u32[e / 4] = offset;
    this.u16[(e + 4) / 2] = type;
    this.u8[e + 6] = channel & 15;
    this.u8[e + 7] = 0;
    this.i32[(e + 8) / 4] = noteId;
    this.u16[(e + 12) / 2] = key;
    this.u16[(e + 14) / 2] = 0;
    this.f32[(e + 16) / 4] = value;
    this.u32[(e + 20) / 4] = data;
    this.u32[(b + LAYOUT.n_events) / 4] = n + 1;
    return true;
  }

  /** A parameter change in the slot's list (false when the list is full). */
  param(slot: number, offset: number, index: number, value: number): boolean {
    const b = this.base(slot);
    const n = this.u32[(b + LAYOUT.n_params) / 4] as number;
    if (n >= HP.MAX_PARAMS) return false;
    const p = b + LAYOUT.params + n * LAYOUT.param_size;
    this.u32[p / 4] = offset;
    this.u32[(p + 4) / 4] = index;
    this.f64[(p + 8) / 8] = value;
    this.u32[(b + LAYOUT.n_params) / 4] = n + 1;
    return true;
  }

  transport(slot: number, t: TransportIn): void {
    const at = this.base(slot) + LAYOUT.transport;
    const d = at / 8;
    this.f64[d] = t.tempo;
    this.f64[d + 1] = t.ppq;
    this.f64[d + 2] = t.barPpq;
    this.f64[d + 3] = t.frame;
    this.f64[d + 4] = t.cycleStart;
    this.f64[d + 5] = t.cycleEnd;
    this.i32[(at + 48) / 4] = t.num;
    this.i32[(at + 52) / 4] = t.den;
    this.u32[(at + 56) / 4] = t.flags;
  }

  input(slot: number, channel: number): Float32Array {
    return (this.inViews[slot] as Float32Array[])[channel] as Float32Array;
  }

  output(slot: number, channel: number): Float32Array {
    return (this.outViews[slot] as Float32Array[])[channel] as Float32Array;
  }

  status(slot: number): number {
    return this.i32[(this.base(slot) + LAYOUT.status) / 4] as number;
  }
  latency(slot: number): number {
    return this.u32[(this.base(slot) + LAYOUT.latency) / 4] as number;
  }
  sleep(slot: number): boolean {
    return this.u32[(this.base(slot) + LAYOUT.sleep) / 4] === 1;
  }
  /** Changes the plugin made itself this block (an edit in its window): [index, value]… */
  outParams(slot: number): number[] {
    const b = this.base(slot);
    const n = Math.min(HP.MAX_OUT_PARAMS, this.u32[(b + LAYOUT.out_n_params) / 4] as number);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = b + LAYOUT.out_params + i * LAYOUT.param_size;
      out.push(this.u32[(p + 4) / 4] as number, this.f64[(p + 8) / 8] as number);
    }
    return out;
  }
}
