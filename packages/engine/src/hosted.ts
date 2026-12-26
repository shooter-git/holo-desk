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
import { EventList } from './midifx.ts';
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
  /** The notes and controllers a MIDI effect played in the last block it has done, into `out`. */
  events?(key: string, out: { push(offset: number, kind: number, a: number, b: number): void }): void;
  /**
   * Whether it's done with the block it had, so it can have another (`wait`: waited for a moment). Not done, a
   * MIDI effect isn't sent the next: the engine keeps its notes. Absent: it always is.
   */
  free?(key: string, wait: boolean): boolean;
  /** The last block it had, it's done with but never ran (its state was being set): its notes did nothing. */
  unrun?(key: string): boolean;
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

/** Blocks in a row (some 85 ms) an installed MIDI effect may be at one before the notes go on without it. */
const PATIENCE = 32;
const NO_SOUND: Float32Array[] = [];

/** Where a MIDI effect's notes go. */
interface EventSink {
  push(offset: number, kind: number, a: number, b: number): void;
}

const addTo = (list: EventList, notes: HostedEvents, offset = -1): void => {
  for (let i = 0; i < notes.count; i++)
    list.push(
      offset < 0 ? (notes.offset[i] as number) : offset,
      notes.kind[i] as number,
      notes.a[i] as number,
      notes.b[i] as number,
    );
};

/**
 * An installed plugin among a track's MIDI effects: the block's notes go through it and what it plays
 * comes back as the next effect's (or the instrument's) notes, in the same block.
 *
 * A key's start and its end go the same way, through it or past it: an end that finds no start in it becomes
 * nothing, and what the start became rings on.
 * - Late with a block, it has the notes, and what it makes of them is heard as it comes; those of the blocks
 *   it's still busy in wait here for it.
 * - A block it never ran (its state was being set) goes past it, untouched, there and then, but for the ends of
 *   what it has: it gets those with the next.
 * - At one block for long, or not playing here, it's gone past: the keys down that nobody has heard yet are
 *   heard untouched. Once it's back they're its own again, and what has ended meanwhile isn't heard late.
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

  /** It owes an answer: its track is played until it's here (a key struck as the song stands still), or it's gone past. */
  busy(): boolean {
    return this.refused < PATIENCE && (this.owes || this.refused > 0 || (this.unrun > 0 && this.unrun < PATIENCE));
  }

  /** The keys it has been sent a start of and no end; and how many times over, one by one and in all. */
  private readonly down = new Set<number>();
  private readonly pressed = new Uint8Array(128);
  private presses = 0;
  /** Those whose end may never come (see MidiEffect.strand). */
  private readonly stray = new Set<number>();
  /** Those to be let go, before what the next block brings: it ends what it plays of them, and goes on with the rest. */
  private readonly lost = new Set<number>();
  private ends: HostedEvents | null = null;
  /** What it's sent, where that's more than the block's notes. */
  private readonly whole = new EventList();
  /** The ends it's still to have (of blocks that went past it), and how many of them the block it's at has. */
  private readonly owed = new EventList(1024);
  private owedSent = 0;
  /** It has a block it hasn't answered: the notes sent with it. And those of the blocks since, that it has no room for. */
  private owes = false;
  private readonly sent = new EventList();
  private readonly held = new EventList(1024);
  /** Blocks in a row it has been at one before, and that it never ran. */
  private refused = 0;
  private unrun = 0;
  /** Starts that went past it untouched and haven't ended, by key, and all of them; the pedal and the wheel likewise. */
  private readonly past = new Uint8Array(128);
  private pasts = 0;
  private pedal = false;
  private bent = false;
  /** It has the pedal down. */
  private pedalled = false;
  /** The keys it has sounding itself. */
  private readonly own = new Uint8Array(128);
  /**
   * Back from a block it was at for so long that it was gone past, until it answers one in time: what it starts
   * meanwhile is heard then, if it hasn't ended it. `stale`: its answer to that block is still to come.
   */
  private back = false;
  private stale = false;
  private readonly later = new Float32Array(128);
  /** How hard each key was struck that hasn't been heard. */
  private readonly unheard = new Float32Array(128);
  /** It has been asked since it was last away from here. */
  private asked = false;
  /** Where what it plays goes, noted on the way; `at`: heard from there (it's late), else in its place. */
  private to: EventSink | null = null;
  private at = -1;
  private readonly played: EventSink = {
    push: (offset, kind, a, b) => {
      const { own, later } = this;
      const o = this.at < 0 ? offset : this.at;
      const key = a & 127;
      if (kind === EV_ON) {
        if (this.back) later[key] = b;
        else {
          own[key] = 1;
          this.to?.push(o, kind, a, b);
        }
      } else if (kind === EV_OFF) {
        if (later[key]) later[key] = 0;
        // (one that went past it plays there: its own key ends it)
        else if (own[key] || !this.past[key]) {
          own[key] = 0;
          this.to?.push(this.back ? 0 : o, kind, a, b);
        }
      } else if (!this.stale && !(kind === EV_CC && a === 64 && b < 64 && this.pedal)) this.to?.push(o, kind, a, b);
    },
  };

  /** The keys down once it has had `list`. */
  private after(list: EventList, keys: Set<number>): void {
    for (let i = 0; i < list.count; i++) {
      if (list.kind[i] === EV_ON) keys.add(list.a[i] as number);
      else if (list.kind[i] === EV_OFF) keys.delete(list.a[i] as number);
    }
  }

  strand(): void {
    for (const key of this.down) this.stray.add(key);
    this.after(this.sent, this.stray);
    this.after(this.held, this.stray);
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
      // (one end for a key, however many times over it's down)
      const more = (this.pressed[key & 127] as number) - 1;
      if (more > 0) {
        this.pressed[key & 127] = 1;
        this.presses -= more;
      }
    }
    lost.clear();
    for (let i = 0; i < input.count; i++, n++) {
      list.offset[n] = input.offset[i] as number;
      list.kind[n] = input.kind[i] as number;
      list.a[n] = input.a[i] as number;
      list.b[n] = input.b[i] as number;
    }
    list.count = n;
    return list;
  }

  /** It has had these: the keys, and the pedal, it has down now. */
  private had(notes: HostedEvents): void {
    const { down, pressed } = this;
    for (let i = 0; i < notes.count; i++) {
      const kind = notes.kind[i] as number;
      const a = notes.a[i] as number;
      const key = a & 127;
      if (kind === EV_ON) {
        down.add(a);
        if ((pressed[key] as number) < 255) {
          pressed[key] = (pressed[key] as number) + 1;
          this.presses++;
        }
      } else if (kind === EV_OFF) {
        down.delete(a);
        if (pressed[key]) {
          pressed[key] = (pressed[key] as number) - 1;
          this.presses--;
        }
      } else if (kind === EV_CC && a === 64) this.pedalled = (notes.b[i] as number) >= 64;
    }
  }

  /** The end of a key it has (or of its pedal), in a block it doesn't get: it's owed that. */
  private owe(kind: number, a: number): void {
    const key = a & 127;
    if (kind === EV_CC) {
      if (!this.pedalled) return;
      this.pedalled = false;
    } else {
      if (!this.pressed[key]) return;
      this.pressed[key] = (this.pressed[key] as number) - 1;
      this.presses--;
      if (!this.pressed[key]) this.down.delete(a);
    }
    this.owed.push(0, kind, a, 0);
  }

  /** Notes past it, untouched (`at`: from there on): all of them, or only the ends of what went past it before. */
  private goPast(notes: HostedEvents, output: EventSink, all: boolean, at = -1): void {
    const { past, own } = this;
    for (let i = 0; i < notes.count; i++) {
      const offset = at < 0 ? (notes.offset[i] as number) : at;
      const kind = notes.kind[i] as number;
      const a = notes.a[i] as number;
      const b = notes.b[i] as number;
      const key = a & 127;
      let goes = all;
      if (kind === EV_ON) {
        if (all) this.startPast(output, offset, key, b);
        continue;
      }
      if (kind === EV_OFF) {
        if (all) this.owe(kind, a);
        if (past[key]) {
          past[key] = (past[key] as number) - 1;
          this.pasts--;
          // (it plays that key itself by now: its own end is that one's too)
          goes = !own[key];
        } else goes &&= !own[key];
      } else if (kind === EV_CC && a === 64) {
        if (all && b < 64) this.owe(kind, a);
        goes ||= this.pedal;
        if (goes) this.pedal = b >= 64;
      } else if (kind === EV_BEND) {
        goes ||= this.bent;
        if (goes) this.bent = a !== 0;
      }
      if (goes) output.push(offset, kind, a, b);
    }
  }
  private startPast(output: EventSink, offset: number, key: number, velocity: number): void {
    const { past, own } = this;
    // (its own on that key ends as this one starts, and its end of it isn't this one's)
    if (own[key]) {
      own[key] = 0;
      output.push(offset, EV_OFF, key, 0);
    }
    if ((past[key] as number) < 255) {
      past[key] = (past[key] as number) + 1;
      this.pasts++;
    }
    output.push(offset, EV_ON, key, velocity);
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

  /**
   * On without it: the block it's at it has, and what waits for it (`held`) it never gets, but for the ends of
   * what it has. Of the keys struck in them only those still down are heard, now: one that's up again would be a
   * note out of its time.
   */
  private goOn(output: EventSink): void {
    const { unheard, sent, held } = this;
    this.had(sent);
    unheard.fill(0);
    for (const list of [sent, held])
      for (let i = 0; i < list.count; i++) {
        const kind = list.kind[i] as number;
        const a = list.a[i] as number;
        const b = list.b[i] as number;
        const key = a & 127;
        // (one it never gets: less than 0)
        if (kind === EV_ON) unheard[key] = list === held ? -b : b;
        else if (kind === EV_OFF) {
          if (list === held && (unheard[key] as number) >= 0) this.owe(kind, a);
          unheard[key] = 0;
        } else {
          if (kind === EV_CC && a === 64) {
            if (b < 64 && list === held) this.owe(kind, a);
            this.pedal = b >= 64;
          } else if (kind === EV_BEND) this.bent = a !== 0;
          output.push(0, kind, a, b);
        }
      }
    sent.clear();
    held.clear();
    for (let key = 0; key < 128; key++)
      if (unheard[key]) this.startPast(output, 0, key, Math.abs(unheard[key] as number));
  }

  /** It isn't here any more: what it had, it has no more. */
  private gone(output: EventSink): void {
    this.endOwn(output);
    this.goOn(output);
    this.forget();
    this.lost.clear();
    this.owed.clear();
    this.owedSent = 0;
    this.pressed.fill(0);
    this.presses = 0;
    this.pedalled = false;
    this.owes = false;
    this.refused = 0;
    this.unrun = 0;
    this.stale = false;
  }
  private forget(): void {
    this.down.clear();
    this.stray.clear();
    this.sent.clear();
    this.held.clear();
    this.later.fill(0);
    this.back = false;
  }

  /** The block it was late with is done: what it says of it is heard now; one it never ran after all goes past it. */
  private hearLate(b: HostedBridge, output: EventSink): void {
    const { sent } = this;
    this.owes = false;
    if (b.unrun?.(this.key)) this.goPast(sent, output, true, 0);
    else {
      this.ran(sent);
      // (told to start afresh since, that's past)
      if (!this.fresh) this.hear(b, output, 0);
    }
    sent.clear();
    this.stale = false;
  }
  /** What it has played of the last block it has done, from `at`, or in its place. */
  private hear(b: HostedBridge, output: EventSink, at: number): void {
    this.to = output;
    this.at = at;
    b.events?.(this.key, this.played);
    this.to = null;
  }
  /** It ran a block: it has had its notes, and the ends that were owed with them. */
  private ran(notes: HostedEvents): void {
    this.had(notes);
    this.unrun = 0;
    if (!this.owedSent) return;
    const { owed } = this;
    const rest = owed.count - this.owedSent;
    for (let i = 0; i < rest; i++) {
      owed.kind[i] = owed.kind[i + this.owedSent] as number;
      owed.a[i] = owed.a[i + this.owedSent] as number;
    }
    owed.count = rest;
    this.owedSent = 0;
  }

  process(input: HostedEvents, output: EventSink, n: number): void {
    const b = this.host.hosted;
    // not playing here (nor on a networked host, which gives back sound alone): its notes go on untouched
    if (!b?.ready(this.key) || !b.events || (b.ahead?.(this.key) ?? 0) > 0) {
      if (this.asked) this.gone(output);
      this.asked = false;
      this.goPast(input, output, true);
      return;
    }
    this.asked = true;
    const { held, owed, whole } = this;
    let notes = this.lost.size ? this.withEnds(input) : input;
    if (this.stray.size)
      for (let i = 0; i < input.count; i++)
        if (input.kind[i] === EV_ON || input.kind[i] === EV_OFF) this.stray.delete(input.a[i] as number);
    // still at a block before: this one's wait for it, or, waited for long enough, go past it
    if (b.free && !b.free(this.key, this.refused < PATIENCE)) {
      if (this.refused < PATIENCE) {
        if (this.pasts || this.pedal || this.bent) this.goPast(notes, output, false);
        addTo(held, notes, 0);
        if (++this.refused < PATIENCE) return;
        this.stale = this.owes;
        this.goOn(output);
      } else this.goPast(notes, output, true);
      if (!this.presses) this.endOwn(output);
      return;
    }
    if (this.refused >= PATIENCE) this.back = true;
    this.refused = 0;
    if (this.owes) this.hearLate(b, output);
    // (its ends come first, then what waited)
    let all = notes;
    if (held.count) {
      addTo(held, notes);
      notes = held;
      all = held;
    }
    if (owed.count) {
      whole.clear();
      addTo(whole, owed);
      addTo(whole, notes);
      all = whole;
    }
    this.owedSent = owed.count;
    const { fresh } = this;
    const started = b.start(this.key, n, all, 0, null, null, fresh);
    if (started) this.fresh = false;
    const answered = started && b.finish(this.key, NO_SOUND, n, false);
    if (!answered && started && b.unrun?.(this.key)) {
      this.owedSent = 0;
      this.fresh = fresh;
      this.goPast(notes, output, true);
      held.clear();
      if (++this.unrun >= PATIENCE && !this.presses) this.endOwn(output);
      return;
    }
    if (this.pasts || this.pedal || this.bent) this.goPast(notes, output, false);
    if (answered) {
      this.ran(notes);
      this.hear(b, output, -1);
      if (this.back) this.comeBack(output);
    } else {
      // (not started though it was free: a bridge that can't be asked keeps them for the next)
      this.owes = true;
      addTo(this.sent, notes);
    }
    held.clear();
  }

  /** It answers again: the keys it has that were heard without it are its own, and what it has started is heard. */
  private comeBack(output: EventSink): void {
    const { past, pressed, later, own } = this;
    this.back = false;
    for (let key = 0; key < 128; key++) {
      if (!pressed[key] || !past[key]) continue;
      this.pasts -= past[key] as number;
      past[key] = 0;
      if (!own[key]) output.push(0, EV_OFF, key, 0);
    }
    for (let key = 0; key < 128; key++) {
      const velocity = later[key] as number;
      if (!velocity) continue;
      later[key] = 0;
      own[key] = 1;
      output.push(0, EV_ON, key, velocity);
    }
  }

  /**
   * (Not every kind of plugin can be told to start afresh: the keys it has down are let go one by one as well.)
   * What comes after it has been silenced: nothing of it, or past it, sounds any more, and what waits for it is past.
   */
  reset(): void {
    this.had(this.sent);
    for (const key of this.down) this.lost.add(key);
    this.forget();
    this.past.fill(0);
    this.pasts = 0;
    this.own.fill(0);
    this.fresh = true;
  }
}
