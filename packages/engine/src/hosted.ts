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
  /**
   * The notes and controllers a MIDI effect has played, into `out`, asked for after each block started: first
   * those of a block it answered too late (at the block's start), then this one's, if `finish` had it in time.
   */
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
 * Blocks in a row an installed MIDI effect may leave unanswered (some 85 ms) before the notes go on without it,
 * until it answers again.
 */
const PATIENCE = 32;
const NO_SOUND: Float32Array[] = [];

/** Where a MIDI effect's notes go. */
interface EventSink {
  push(offset: number, kind: number, a: number, b: number): void;
}

/**
 * An installed plugin among a track's MIDI effects: the block's notes go through it and what it plays
 * comes back as the next effect's (or the instrument's) notes, in the same block.
 *
 * One that's late has its answer with its next (the bridge keeps it), so nothing is passed on for it: a key's
 * start gone past it would never end, as its end becomes another key's in the effect. Where it isn't playing,
 * or hasn't answered for long, the notes go past it untouched: what went past is ended by its own keys' ends,
 * and what the effect had sounding when it went is ended there.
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

  /** It owes an answer: its track is played until it's here (a key struck as the song stands still). */
  busy(): boolean {
    return this.quiet > 0;
  }

  /** The keys it has been sent a start of and no end. */
  private readonly down = new Set<number>();
  /** Those whose end may never come (see MidiEffect.strand). */
  private readonly stray = new Set<number>();
  /** Those to be let go, before what the next block brings: it ends what it plays of them, and goes on with the rest. */
  private readonly lost = new Set<number>();
  private ends: HostedEvents | null = null;
  /** Starts that went past it untouched and haven't ended, by key, and all of them; the pedal and the wheel likewise. */
  private readonly past = new Uint8Array(128);
  private pasts = 0;
  private pedal = false;
  private bent = false;
  /** The keys it has sounding itself. */
  private readonly own = new Uint8Array(128);
  /** Blocks in a row it hasn't answered, and how hard the keys struck in them were (0: none, or up again). */
  private quiet = 0;
  private readonly unheard = new Float32Array(128);
  /** It has been asked since it was last away from here. */
  private asked = false;
  /** Where what it plays goes, noted on the way. */
  private to: EventSink | null = null;
  private readonly played: EventSink = {
    push: (offset, kind, a, b) => {
      if (kind === EV_ON) {
        this.own[a & 127] = 1;
        // (it has answered the keys struck before this block after all)
        if (this.quiet) this.unheard.fill(0);
      } else if (kind === EV_OFF) this.own[a & 127] = 0;
      this.to?.push(offset, kind, a, b);
    },
  };

  strand(): void {
    for (const key of this.down) this.stray.add(key);
  }
  letGo(): void {
    for (const key of this.stray) this.lost.add(key);
    this.stray.clear();
  }
  /**
   * A block's notes, with the ends of the keys to be let go first (one whose end comes in the block has it
   * already). `endsOnly`: of the block, only the ends of what it has.
   */
  private withEnds(input: HostedEvents, endsOnly: boolean): HostedEvents {
    const { lost, down } = this;
    for (let i = 0; i < input.count && !endsOnly; i++) {
      const key = input.a[i] as number;
      if (!lost.has(key)) continue;
      if (input.kind[i] === EV_OFF) lost.delete(key);
      else if (input.kind[i] === EV_ON) break;
    }
    if (!lost.size && !endsOnly) return input;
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
    for (let i = 0; i < input.count; i++) {
      const kind = input.kind[i] as number;
      const a = input.a[i] as number;
      const b = input.b[i] as number;
      if (endsOnly && !(kind === EV_OFF ? down.has(a) : kind === EV_CC && a === 64 && b < 64)) continue;
      list.offset[n] = input.offset[i] as number;
      list.kind[n] = kind;
      list.a[n] = a;
      list.b[n++] = b;
    }
    list.count = n;
    return list;
  }

  /** A block's notes past it, untouched: all of them, or only the ends of what went past it before. */
  private goPast(input: HostedEvents, output: EventSink, all: boolean): void {
    const { past } = this;
    for (let i = 0; i < input.count; i++) {
      const kind = input.kind[i] as number;
      const a = input.a[i] as number;
      const b = input.b[i] as number;
      const key = a & 127;
      let goes = all;
      if (kind === EV_ON) {
        if (all && (past[key] as number) < 255) {
          past[key] = (past[key] as number) + 1;
          this.pasts++;
        }
      } else if (kind === EV_OFF) {
        if (past[key]) {
          past[key] = (past[key] as number) - 1;
          this.pasts--;
          goes = true;
        }
      } else if (kind === EV_CC && a === 64) {
        goes ||= this.pedal;
        if (goes) this.pedal = b >= 64;
      } else if (kind === EV_BEND) {
        goes ||= this.bent;
        if (goes) this.bent = a !== 0;
      }
      if (goes) output.push(input.offset[i] as number, kind, a, b);
    }
  }

  /** What it has sounding ends: it won't end it itself. */
  private endOwn(output: EventSink): void {
    const { own } = this;
    for (let key = 0; key < 128; key++) {
      if (!own[key]) continue;
      own[key] = 0;
      output.push(0, EV_OFF, key, 0);
    }
  }

  /** The keys struck while it said nothing, still down, are heard without it. */
  private startUnheard(output: EventSink): void {
    const { unheard, past } = this;
    for (let key = 0; key < 128; key++) {
      const velocity = unheard[key] as number;
      if (!velocity) continue;
      unheard[key] = 0;
      past[key] = (past[key] as number) + 1;
      this.pasts++;
      output.push(0, EV_ON, key, velocity);
    }
  }

  process(input: HostedEvents, output: EventSink, n: number): void {
    const b = this.host.hosted;
    // not playing here (nor on a networked host, which gives back sound alone): its notes go on untouched, and
    // what it had when it last was here it has no more
    if (!b?.ready(this.key) || !b.events || (b.ahead?.(this.key) ?? 0) > 0) {
      if (this.asked) {
        this.asked = false;
        this.endOwn(output);
        this.startUnheard(output);
        this.down.clear();
        this.stray.clear();
        this.lost.clear();
        this.quiet = 0;
      }
      this.goPast(input, output, true);
      return;
    }
    this.asked = true;
    const { down, past } = this;
    const away = this.quiet >= PATIENCE;
    const notes = this.lost.size || away ? this.withEnds(input, away) : input;
    const started = b.start(this.key, n, notes, 0, null, null, this.fresh);
    // (not started, still at a block before: the bridge keeps its notes for the next, so it has been sent them)
    for (const key of this.lost) down.delete(key);
    this.lost.clear();
    for (let i = 0; i < input.count; i++) {
      const key = input.a[i] as number;
      if (input.kind[i] === EV_ON) {
        if (away) continue;
        down.add(key);
      } else if (input.kind[i] === EV_OFF) down.delete(key);
      else continue;
      this.stray.delete(key);
    }
    if (away || this.pasts || this.pedal || this.bent) this.goPast(input, output, away);
    // (nothing is down in it, and it can't be waited for)
    if (away && !down.size) this.endOwn(output);
    if (started) {
      this.fresh = false;
      const answered = b.finish(this.key, NO_SOUND, n, false);
      if (answered && away)
        // the keys it has that were heard without it are its own again
        for (const key of down)
          for (; past[key]; past[key] = (past[key] as number) - 1, this.pasts--) output.push(0, EV_OFF, key, 0);
      this.to = output;
      b.events(this.key, this.played);
      this.to = null;
      if (answered) {
        if (this.quiet) this.unheard.fill(0);
        this.quiet = 0;
        return;
      }
    }
    if (away) return;
    for (let i = 0; i < input.count; i++) {
      if (input.kind[i] === EV_ON) this.unheard[(input.a[i] as number) & 127] = input.b[i] as number;
      else if (input.kind[i] === EV_OFF) this.unheard[(input.a[i] as number) & 127] = 0;
    }
    if (++this.quiet === PATIENCE) this.startUnheard(output);
  }

  /**
   * (Not every kind of plugin can be told to start afresh: the keys it has down are let go one by one as well.)
   * What comes after it has been silenced: nothing of it, or past it, sounds any more.
   */
  reset(): void {
    for (const key of this.down) this.lost.add(key);
    this.down.clear();
    this.stray.clear();
    this.past.fill(0);
    this.pasts = 0;
    this.own.fill(0);
    this.unheard.fill(0);
    this.fresh = true;
  }
}
