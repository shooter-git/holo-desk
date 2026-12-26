/**
 * Installed plugins (VST3, CLAP, AU, LV2…), as the engine sees them. The plugins themselves run in
 * HO[LO] Engine's helper processes (apps/companion/plugins); the engine that plays a track or bus
 * with one only hands each block over through a bridge and takes the sound back, in the same block.
 *
 * Only an engine given a bridge (HO[LO] Engine's render thread) plays them: everywhere else (the
 * browser, a worker rendering ahead, a render on the host) a hosted instrument is silent and a hosted
 * insert passes its sound through, which is what a song plays where the plugin isn't (it plays the
 * track's frozen render instead: `performed()`). One instance hears both the song and what's played
 * live: a strip with one is played by the render thread (ahead.ts), never twinned or rendered ahead.
 */
import { EV_BEND, EV_CC, EV_OFF, EV_ON, EV_PRESSURE } from './protocol.ts';

/** Where the song is, for plugins that keep time with it (an arpeggiator, a tempo-synced delay). */
export interface HostedTransport {
  playing: boolean;
  recording: boolean;
  /** Song frame at the block's start. */
  frame: number;
  /** Quarter notes a minute. */
  tempo: number;
  /** Song position in quarter notes, and where the bar it's in starts. */
  ppq: number;
  barPpq: number;
  num: number;
  den: number;
  cycle: boolean;
  cycleStart: number;
  cycleEnd: number;
}

/** A block's notes and controllers, as the engine's event lists hold them (offset, kind, a, b). */
export interface HostedEvents {
  count: number;
  readonly offset: Int32Array;
  readonly kind: Uint8Array;
  readonly a: Float32Array;
  readonly b: Float32Array;
}

/** A parameter change in a block: the parameter's place in the plugin's list, normalized 0-1. */
export interface HostedParamChange {
  index: number;
  value: number;
  offset: number;
}

export interface HostedBridge {
  /** Whether the plugin for this key is loaded and playing here. */
  ready(key: string): boolean;
  /** Frames it delays its sound by, as it reports now. */
  latency(key: string): number;
  /** The block's transport (once a block, before any plugin runs). */
  setTransport(t: HostedTransport): void;
  /**
   * Hand one block over and start it: its events (an instrument's notes), parameter changes, and its
   * input channels (an effect's: the strip's sound, then its side chain). `channel` is the MIDI channel
   * notes go on (0-15). The plugin runs while the engine goes on with other strips.
   */
  start(
    key: string,
    n: number,
    events: HostedEvents | null,
    channel: number,
    params: HostedParamChange[] | null,
    inputs: (Float32Array | null)[] | null,
    reset: boolean,
    more?: { events: HostedEvents; channel: number }[],
  ): boolean;
  /**
   * Take its sound back into `outs` (the main pair first, then any more it has), added to what's there
   * (`add`) or in its place. False when it didn't answer in time: the block is silence there.
   */
  finish(key: string, outs: Float32Array[], n: number, add: boolean): boolean;
  /** It has nothing to play until something comes in (it may rest). */
  sleeping(key: string): boolean;
  /**
   * Frames its sound comes back late by because it plays on another computer (a networked plugin
   * host): the song's events go to it this far ahead, so the song stays in time, and what's played
   * live is heard that late. Absent or 0: it plays here.
   */
  ahead?(key: string): number;
  /** The notes and controllers it played this block (a MIDI effect's), into `out`. */
  events?(key: string, out: { push(offset: number, kind: number, a: number, b: number): void }): void;
}

/** HO[LO]'s MIDI controllers as the plugin bridge's events: kind, number, value 0-1 (bend -1..1). */
export function hostedEvent(kind: number, a: number, b: number): { type: number; key: number; value: number } | null {
  switch (kind) {
    case EV_ON:
      return { type: HP_EV_NOTE_ON, key: a, value: Math.max(1, Math.min(127, b)) / 127 };
    case EV_OFF:
      return { type: HP_EV_NOTE_OFF, key: a, value: 0 };
    case EV_CC:
      return { type: HP_EV_CC, key: a, value: Math.max(0, Math.min(127, b)) / 127 };
    case EV_BEND:
      return { type: HP_EV_BEND, key: 0, value: Math.max(-1, Math.min(1, a / 8192)) };
    case EV_PRESSURE:
      return { type: HP_EV_PRESSURE, key: 0, value: Math.max(0, Math.min(127, a)) / 127 };
    default:
      return null;
  }
}

/** The helper protocol's event types (plugin_ipc.h). */
export const HP_EV_NOTE_ON = 1;
export const HP_EV_NOTE_OFF = 2;
export const HP_EV_CC = 3;
export const HP_EV_BEND = 4;
export const HP_EV_PRESSURE = 5;
export const HP_EV_POLY = 6;
export const HP_EV_PROGRAM = 7;
export const HP_EV_EXPRESSION = 8;
export const HP_EV_MIDI = 9;
export const HP_EV_ALL_OFF = 10;

/** Every channel a hosted node may give back: its main pair and the rest (a multi-output instrument's). */
export const HOSTED_MAX_OUT = 64;

/** Whoever has the bridge (the engine): asked each block, so a bridge given later is used from then on. */
export interface HostedHost {
  hosted?: HostedBridge | null;
  /** Low Latency Mode: nothing may delay the sound (a plugin that does is bypassed). */
  lowLatency?: boolean;
}

/**
 * An installed plugin playing a track: its notes go to the plugin once a block, its sound comes back
 * into the track's channels (the main pair), and into the buses its other outputs are routed to.
 */
export class HostedInstrument {
  readonly key: string;
  channel: number;
  /** Its other outputs (pairs 1, 2…), filled each block for the buses they feed (empty: not used). */
  extra: Float32Array[] = [];
  private readonly host: HostedHost;
  private started = false;
  private fresh = true;
  private pendingParams: HostedParamChange[] = [];

  constructor(key: string, channel: number, host: HostedHost) {
    this.key = key;
    this.channel = channel;
    this.host = host;
  }

  get latency(): number {
    // (a plugin on another computer is ahead by its lead instead: the song's events go early)
    if (this.lead > 0) return 0;
    return this.host.hosted?.latency(this.key) ?? 0;
  }

  /** Frames ahead its song events go (a plugin on a networked host; 0 here). */
  get lead(): number {
    return this.host.hosted?.ahead?.(this.key) ?? 0;
  }

  /** Whether it's playing here at all (loaded in this engine's helper). */
  get here(): boolean {
    return !!this.host.hosted?.ready(this.key);
  }

  /** It may rest: nothing comes out until something goes in (the plugin says so). */
  get sleeping(): boolean {
    return this.host.hosted?.sleeping(this.key) ?? true;
  }

  /** A lane's value (a parameter by its place in the plugin's list), heard from the next block. */
  setParam(index: number, value: number): void {
    this.pendingParams.push({ index, value: Math.max(0, Math.min(1, value)), offset: 0 });
  }

  /** Everything sounding stops (a jump, a stop, panic): the plugin is told to forget it. */
  allNotesOff(): void {
    this.fresh = true;
  }

  /** Hands the block's events over and starts the plugin on them (the engine waits for it later). */
  start(events: HostedEvents, n: number, more?: { events: HostedEvents; channel: number }[]): void {
    const b = this.host.hosted;
    this.started = false;
    if (!b?.ready(this.key)) return;
    const params = this.pendingParams.length ? this.pendingParams : null;
    this.started = b.start(this.key, n, events, this.channel, params, null, this.fresh, more);
    if (params) this.pendingParams = [];
    this.fresh = false;
  }

  /** Its sound, added into the track's channels (silence where it isn't playing here). */
  finish(l: Float32Array, r: Float32Array, n: number): void {
    const b = this.host.hosted;
    for (const e of this.extra) e.fill(0, 0, n);
    if (!this.started || !b) return;
    this.started = false;
    b.finish(this.key, this.extra.length ? [l, r, ...this.extra] : [l, r], n, true);
  }
}

/**
 * An installed plugin on a track or bus (an insert): the strip's sound goes through it in place.
 * Without a bridge (or before it's loaded), the sound passes through untouched.
 */
export class HostedEffect {
  key = '';
  gr = 0;
  private readonly host: HostedHost;
  private sideL: Float32Array | null = null;
  private sideR: Float32Array | null = null;
  private pendingParams: HostedParamChange[] = [];
  private fresh = true;

  constructor(host: HostedHost) {
    this.host = host;
  }

  get latency(): number {
    // (in Low Latency Mode a plugin that delays its sound is bypassed: none)
    if (this.bypassed()) return 0;
    return this.host.hosted?.latency(this.key) ?? 0;
  }

  /** Low Latency Mode, and it delays its sound: it's left out, so nothing waits for it. */
  private bypassed(): boolean {
    return !!this.host.lowLatency && (this.host.hosted?.latency(this.key) ?? 0) > 0;
  }

  /** Which plugin instance it is (`settings.key`); its own settings are its state, kept by the plugin. */
  setParams(params: Record<string, number>, settings?: Record<string, string>): void {
    void params;
    if (settings?.key) this.key = settings.key;
  }

  /** A lane: `id` is the parameter's place in the plugin's list. */
  setParam(id: string, params: Record<string, number>): void {
    const index = Number(id);
    const value = params[id];
    if (Number.isInteger(index) && index >= 0 && typeof value === 'number')
      this.pendingParams.push({ index, value: Math.max(0, Math.min(1, value)), offset: 0 });
  }

  listen(l: Float32Array | null, r: Float32Array | null): void {
    this.sideL = l;
    this.sideR = r;
  }

  process(l: Float32Array, r: Float32Array, n: number): void {
    const b = this.host.hosted;
    if (!b || !this.key || !b.ready(this.key)) return;
    if (this.bypassed()) {
      // (back from it, it starts afresh: what it held is from before)
      this.fresh = true;
      return;
    }
    const params = this.pendingParams.length ? this.pendingParams : null;
    const inputs = this.sideL && this.sideR ? [l, r, this.sideL, this.sideR] : [l, r];
    if (!b.start(this.key, n, null, 0, params, inputs, this.fresh)) return;
    if (params) this.pendingParams = [];
    this.fresh = false;
    b.finish(this.key, [l, r], n, false);
  }

  reset(): void {
    this.fresh = true;
  }
}

/**
 * An installed plugin among a track's MIDI effects: the block's notes go through it and what it plays
 * comes back as the next effect's (or the instrument's) notes, in the same block.
 */
export class HostedMidiEffect {
  readonly key: string;
  private readonly host: HostedHost;
  private fresh = true;

  constructor(key: string, host: HostedHost) {
    this.key = key;
    this.host = host;
  }

  setParams(): void {}

  /** It may play by itself (a sequencer does) wherever it's here to. */
  get maybeAlone(): boolean {
    return this.host.hosted?.ready(this.key) ?? false;
  }

  /** The keys it has been sent a start of and no end. */
  private readonly down = new Set<number>();
  /** Those whose end may never come (see MidiEffect.strand). */
  private readonly stray = new Set<number>();
  /** Those to be let go, before what the next block brings: it ends what it plays of them, and goes on with the rest. */
  private readonly lost = new Set<number>();
  private ends: HostedEvents | null = null;
  strand(): void {
    for (const key of this.down) this.stray.add(key);
  }
  letGo(): void {
    for (const key of this.stray) this.lost.add(key);
    this.stray.clear();
  }
  /** A block's notes, with the ends of the keys to be let go first (one whose end comes in the block has it already). */
  private withEnds(input: HostedEvents): HostedEvents {
    const { lost } = this;
    for (let i = 0; i < input.count; i++) {
      const key = input.a[i] as number;
      if (!lost.has(key)) continue;
      if (input.kind[i] === EV_OFF) lost.delete(key);
      else if (input.kind[i] === EV_ON) break;
    }
    if (!lost.size) return input;
    const room = input.offset.length + 128;
    this.ends ??= {
      count: 0,
      offset: new Int32Array(room),
      kind: new Uint8Array(room),
      a: new Float32Array(room),
      b: new Float32Array(room),
    };
    const list = this.ends;
    let n = 0;
    for (const key of lost) {
      if (n === 128) break;
      list.offset[n] = 0;
      list.kind[n] = EV_OFF;
      list.a[n] = key;
      list.b[n++] = 0;
    }
    for (let i = 0; i < input.count; i++, n++) {
      list.offset[n] = input.offset[i] as number;
      list.kind[n] = input.kind[i] as number;
      list.a[n] = input.a[i] as number;
      list.b[n] = input.b[i] as number;
    }
    list.count = n;
    return list;
  }

  process(
    input: HostedEvents,
    output: { push(offset: number, kind: number, a: number, b: number): void },
    n: number,
  ): void {
    const b = this.host.hosted;
    const copy = () => {
      for (let i = 0; i < input.count; i++)
        output.push(input.offset[i] as number, input.kind[i] as number, input.a[i] as number, input.b[i] as number);
    };
    // not playing here: its notes go on untouched
    if (!b?.ready(this.key) || !b.events) {
      copy();
      return;
    }
    const notes = this.lost.size ? this.withEnds(input) : input;
    const started = b.start(this.key, n, notes, 0, null, null, this.fresh);
    // (not started, still at a block before: the bridge keeps its notes for the next, so it has been sent them)
    for (const key of this.lost) this.down.delete(key);
    this.lost.clear();
    for (let i = 0; i < input.count; i++) {
      const key = input.a[i] as number;
      if (input.kind[i] === EV_ON) this.down.add(key);
      else if (input.kind[i] === EV_OFF) this.down.delete(key);
      else continue;
      this.stray.delete(key);
    }
    if (!started) {
      copy();
      return;
    }
    this.fresh = false;
    if (!b.finish(this.key, [], n, false)) {
      copy();
      return;
    }
    b.events(this.key, output);
  }

  /** (Not every kind of plugin can be told to start afresh: the keys it has down are let go one by one as well.) */
  reset(): void {
    for (const key of this.down) this.lost.add(key);
    this.down.clear();
    this.stray.clear();
    this.fresh = true;
  }
}
