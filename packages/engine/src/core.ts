/**
 * The engine: the whole studio's sound in one object, the same code wherever it runs (the studio's
 * audio thread, its bounces, and headless renders on a server or the command line). Live MIDI is read from shared
 * memory at the start of every render quantum, so a key you press sounds in the very next block.
 * The song plays from event lists the main thread compiles; tracks run their MIDI effects, their
 * instruments and their channel strips; buses and the master follow.
 */

import { sidechainOf } from '@holo/session';
import { AHEAD_BLOCK, type AheadEdge, AheadLink, aheadPlan } from './ahead.ts';
import { FAT_PRESETS, FatSynth } from './analog.ts';
import { CHOIR_PRESETS, ChoirSynth } from './choir.ts';
import { Click, type ClickSound, isClickSound } from './click.ts';
import type { PreparedImpulse } from './convolver.ts';
import { DRONE_PRESETS, DroneSynth } from './drone.ts';
import { DrumSynth } from './drums.ts';
import { Biquad, dbToGain, gainToDb, Smooth } from './dsp.ts';
import { ETHEREAL_PRESETS, EtherealSynth } from './ethereal.ts';
import { FM_PRESETS, FmSynth } from './fm.ts';
import { FM6_PRESETS, Fm6Synth } from './fm6.ts';
import { createEffect, type Effect, type Host } from './fx.ts';
import { GlassLineVoice, GlassVoice } from './glass.ts';
import { type HostedBridge, HostedInstrument, HostedMidiEffect, type HostedTransport } from './hosted.ts';
import type { Instrument } from './instrument.ts';
import { ElectricKeys, KEYS_PRESETS } from './keys.ts';
import { LanesBack } from './lanes-back.ts';
import { DrumMachine, MACHINE_PRESETS } from './machine.ts';
import { createMidiEffect, EventList, type MidiEffect, type MidiHost } from './midifx.ts';
import { MixMeter } from './mixmeter.ts';
import { Monitor } from './monitor.ts';
import { MORPH_PRESETS, MorphSynth } from './morph.ts';
import { ORGAN_PRESETS, TonewheelOrgan } from './organ.ts';
import type { PartPlans } from './parts.ts';
import { type DynamicsHand, PlanVoice, prepareLengthened, type SampleData } from './performance.ts';
import { PLUCKED_PRESETS, PluckedSynth } from './plucked.ts';
import { PRISM_PRESETS, PrismSynth } from './prism.ts';
import {
  type ChannelSpec,
  type ClipSpec,
  EV_BEND,
  EV_CC,
  EV_OFF,
  EV_ON,
  EV_PRESSURE,
  EVENT_INTS,
  EVENT_SIZE,
  type FromWorklet,
  type GraphSpec,
  INPUT_AT,
  INPUT_FLOATS,
  type InputSpec,
  type InstrumentSpec,
  METER_CHANNELS,
  METER_FLOATS,
  METER_STRIPS,
  METERS_LENGTH,
  type MeterSpan,
  type MixChange,
  type PluginSpec,
  RING_EVENTS,
  RING_HEADER,
  type SampleFrames,
  type SamplerSpec,
  SCOPE_AT,
  SCOPE_FLOATS,
  type SeatSpec,
  sampleScale,
  scopeTag,
  type TempoSegment,
  type ToWorklet,
  TR_FINE_CLOCK,
  TR_LOAD,
  TR_LOAD_PEAK,
  TR_MIX_LOUDNESS,
  TR_MIX_PEAK,
  TR_MIX_SHORT,
  TR_OVERLOADS,
  TRANSPORT_FLOATS,
  type TrackSpec,
} from './protocol.ts';
import { REED_PRESETS, ReedSynth } from './reeds.ts';
import { Sampler } from './sampler.ts';
import { StreamPool, streamPageFrames } from './stream.ts';
import { STRUCK_PRESETS, StruckSynth } from './struck.ts';
import { Synth } from './synth.ts';
import { WIND_PRESETS, WindSynth } from './wind.ts';

const MAX_BLOCK = 1024;
/**
 * Frames faded where a clip cuts into its audio (not where the audio itself starts or ends), even
 * without a fade, so a cut mid-wave never clicks; a whole recording plays untouched, so a loop's
 * audio meets itself at the seam.
 */
const DECLICK = 64;
/**
 * An audition taken over fades out over this long, and one that follows it (the same note, edited
 * again as it sounds) fades in over the same, seconds. A cut over DECLICK's frames in the middle of a
 * held note is a click (a phone's speaker hears it plainly); over 10 ms it's a note let go.
 */
const AUDITION_FADE_S = 0.01;
/**
 * A clips crossfade while the song plays (a note edit's patch coming in or going, A/B) starts within
 * this long of when it's asked for, where what it fades from and what it fades to agree best (seconds).
 * They're one voice at two pitches: where they're out of phase, a crossfade dips to nothing; a moment
 * later they're in phase, and it doesn't.
 */
const SWAP_LOOK_S = 0.25;
/** The most of a crossfade that's read to find where they agree, seconds. */
const SWAP_READ_S = 0.03;
/** They agree enough here to start at once (energy through the crossfade's middle: (1 + this) / 2 of theirs). */
const SWAP_AGREE = 0.9;
/**
 * Played live, where the song jumps (stopped, located while it plays, around a cycle), what it was
 * playing goes on from where it was this long, fading out, and what it plays from the new place (a
 * recording already under way there) fades in over the same, seconds. Cut at once, a held note or a
 * recording's sound clicks.
 */
const TRANSPORT_FADE_S = 0.015;
/** A monitored input comes in or goes out (monitoring switched, automatic monitoring at a play or a stop) over this, seconds. */
const MONITOR_FADE_S = 0.01;
/** No voices (what a track's transport tail holds when it has none). */
const NO_VOICES: Sounding[] = [];
const METER_FALL = 0.9939; // about 20 dB a second at 48 kHz, 128-frame blocks

/**
 * Rendering ahead (ahead.ts): how an engine plays a strip. Its own: all of it (the song, and live
 * notes on the audio thread). A twin (on the audio thread, for a strip a worker plays): only what
 * comes in live. Not at all (on a worker, a strip another engine plays).
 */
const ROLE_OWN = 0;
const ROLE_TWIN = 1;
const ROLE_NONE = 2;

/**
 * What an engine does with one of a strip's connections: nothing; add it here; hand it to the engine
 * that plays where it goes; take it in from the engine that played it; take it in and add the twin's
 * sound; or add the twin's sound only.
 */
const EDGE_SKIP = 0;
const EDGE_LOCAL = 1;
const EDGE_HAND = 2;
const EDGE_TAKE = 3;
const EDGE_TAKE_TWIN = 4;
const EDGE_TWIN = 5;

/**
 * A twin falls asleep after this long without a sound (longer than any delay's echo, or a hall's
 * pre-delay); and so does a strip with nothing to play, where strips rest (EngineCore.rest).
 */
const TWIN_HOLD_SECONDS = 4;
/** Quieter than this is silence, for a twin (-140 dB). */
const TWIN_SILENT = 1e-7;

interface EdgePlan {
  kind: 0 | 1 | 2 | 3 | 4;
  /** The send (kind 1) or seat send (kind 2) it is, or which of the strip's side chains it feeds (kind 3). */
  index: number;
  dest: Strip;
  mode: number;
  slot: number;
}

interface Insert {
  id: string;
  type: string;
  bypass: boolean;
  effect: Effect;
  json: string;
  /**
   * The parameters as set (automation changes one at a time on top of them: its own copy once it
   * has, `owned`, so the graph's stays as sent).
   */
  params: Record<string, number>;
  owned: boolean;
  /** The parameters as last set (by a graph or a `mix`), under automation's: what a lane taken away leaves. */
  base: Record<string, number>;
  settings: Record<string, string> | undefined;
  /** Its side chain, when it listens to another strip (null: to itself). */
  key: KeyIn | null;
}

/**
 * A plugin's side chain: the strip it listens to (by id), and the two channels the mixer fills for
 * it at the end of every block with what that strip played, before its fader. So the plugin hears
 * the other strip a block behind, whichever of the two the mixer plays first and whichever thread
 * plays each.
 */
interface KeyIn {
  source: string;
  readonly l: Float32Array;
  readonly r: Float32Array;
  /** What holds the side chain back to meet the strip's own sound, where plugins delay that more. */
  readonly comp: Compensation;
}

/** A side chain as this engine fills it: where its sound comes from here. */
interface KeyEdge {
  key: KeyIn;
  ins: Insert;
  dst: Strip;
  /** The strip it listens to (null: one that isn't in the mix, so silence). */
  src: Strip | null;
  /** This engine plays the source (or its twin): what it played here is the side chain, or part of it. */
  local: boolean;
  /** Rendering ahead: another engine plays the source, and hands it over here (-1: no). */
  slot: number;
}

interface Lane {
  param: string;
  points: number[];
  stepped: boolean;
  smooth: boolean;
  /**
   * The last value applied, so a plugin is only re-tuned when its value moves (a lane that moves
   * every frame: its value at the end of the last block).
   */
  last: number;
  /** A mute lane; or a plugin's parameter: the insert and the parameter's id (found once, when the strip is set up). */
  mute: boolean;
  insert: Insert | null;
  id: string;
  /** A hosted instrument's parameter (`inst:<index>`): its place in the plugin's list, else -1. */
  inst: number;
  /** A hand has the control (a `touch`): the setting as set is heard, not the lane. */
  touched: boolean;
  /** Let go as the song plays: frames left of the glide from the hand's value back to the lane's, and that value. */
  glide: number;
  glideFrom: number;
}

/** A control let go as the song plays comes back to its lane over this, seconds. */
const GLIDE_SECONDS = 0.1;

/** A lane's values for a block, gliding from where the hand left the control for the frames still to go. */
function glideIn(lane: Lane, out: Float64Array, n: number, length: number): void {
  const from = lane.glideFrom;
  for (let i = 0; i < n; i++) {
    const left = lane.glide - i;
    if (left <= 0) break;
    out[i] = from + ((out[i] as number) - from) * (1 - left / length);
  }
  lane.glide = Math.max(0, lane.glide - n);
}

/** A lane's value at a frame: a straight line (or a cosine ease) between points, held outside them. */
function laneAt(points: number[], frame: number, stepped: boolean, smooth = false): number {
  if (frame <= (points[0] as number)) return points[1] as number;
  // the last point at or before the frame
  let lo = 0;
  let hi = points.length / 2 - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((points[mid * 2] as number) <= frame) lo = mid;
    else hi = mid - 1;
  }
  const i = lo * 2 + 2;
  if (i >= points.length) return points[points.length - 1] as number;
  const f0 = points[i - 2] as number;
  const v0 = points[i - 1] as number;
  const f1 = points[i] as number;
  if (stepped || f1 === f0) return v0;
  let u = (frame - f0) / (f1 - f0);
  if (smooth) u = 0.5 - 0.5 * Math.cos(Math.PI * u);
  return v0 + ((points[i + 1] as number) - v0) * u;
}

/**
 * A lane's value at every frame of a block, into `out`: through the block's spans of the song (two
 * across a cycle jump), or held where the playhead stands when there are none.
 */
function fillLane(lane: Lane, spans: Float64Array, count: number, n: number, at: number, out: Float64Array): void {
  const { points, stepped, smooth } = lane;
  if (count === 0) {
    out.fill(laneAt(points, at, stepped, smooth), 0, n);
    return;
  }
  for (let s = 0; s < count; s++) {
    const o = spans[s * 3] as number;
    const f = spans[s * 3 + 1] as number;
    const c = spans[s * 3 + 2] as number;
    // the segment the span starts in, then forward
    let lo = 0;
    let hi = points.length / 2 - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((points[mid * 2] as number) <= f) lo = mid;
      else hi = mid - 1;
    }
    let seg = lo;
    const last = points.length / 2 - 1;
    for (let i = 0; i < c; ) {
      const frame = f + i;
      while (seg < last && frame >= (points[seg * 2 + 2] as number)) seg++;
      const f0 = points[seg * 2] as number;
      const v0 = points[seg * 2 + 1] as number;
      if (frame <= f0) {
        // on the point, or before the first
        out[o + i++] = frame <= (points[0] as number) ? (points[1] as number) : v0;
        continue;
      }
      if (seg >= last) {
        // past the last point, for good
        out.fill(v0, o + i, o + c);
        break;
      }
      // the frames before the next point, together
      const f1 = points[seg * 2 + 2] as number;
      const end = Math.min(c, Math.ceil(f1 - f));
      const by = (points[seg * 2 + 3] as number) - v0;
      // (a flat stretch, as most are: the line's own numbers, added up once)
      if (stepped || by === 0) out.fill(stepped ? v0 : v0 + 0, o + i, o + end);
      else if (smooth)
        for (let j = i; j < end; j++)
          out[o + j] = v0 + by * (0.5 - 0.5 * Math.cos(Math.PI * ((f + j - f0) / (f1 - f0))));
      else for (let j = i; j < end; j++) out[o + j] = v0 + by * ((f + j - f0) / (f1 - f0));
      i = end;
    }
  }
  // frames outside the spans (before the song starts, in a count-in) hold the first value
  if (count && (spans[0] as number) > 0) out.fill(points[1] as number, 0, spans[0] as number);
}

/**
 * One connection's share of plugin delay compensation: a stereo delay that holds a path back by as
 * much as the slowest path into the same place is behind it, so everything arrives together.
 */
class Compensation {
  delay = 0;
  private bl = new Float32Array(0);
  private br = new Float32Array(0);
  private w = 0;
  readonly l = new Float32Array(MAX_BLOCK);
  readonly r = new Float32Array(MAX_BLOCK);
  set(delay: number): void {
    if (delay === this.delay) return;
    this.delay = delay;
    let size = 1;
    while (size < delay + MAX_BLOCK) size <<= 1;
    if (this.bl.length < size) {
      this.bl = new Float32Array(size);
      this.br = new Float32Array(size);
    } else {
      this.bl.fill(0);
      this.br.fill(0);
    }
    this.w = 0;
  }
  /** `n` frames in; the same many, `delay` frames older, out in l and r. */
  run(inL: Float32Array, inR: Float32Array, n: number): void {
    const { bl, br, l, r, delay, w: from } = this;
    const mask = bl.length - 1;
    for (let i = 0; i < n; i++) {
      const w = (from + i) & mask;
      bl[w] = inL[i] as number;
      br[w] = inR[i] as number;
      const rd = (w - delay) & mask;
      l[i] = bl[rd] as number;
      r[i] = br[rd] as number;
    }
    this.w = (this.w + n) & mask;
  }
}

/**
 * Whether a block is nothing but zeros: added to a mix, whatever its gains, it changes nothing (a mix
 * is never -0, which 0 would turn into 0). A sounding block says so at its first frame.
 */
function allZero(l: Float32Array, r: Float32Array, n: number): boolean {
  for (let i = 0; i < n; i++) if (l[i] !== 0 || r[i] !== 0) return false;
  return true;
}

/** One seat of a stage, running: its depth filter and gain, and its sends. */
interface SeatNode {
  lp: Biquad;
  gain: number;
  sends: Map<string, number>;
}

/** A send from a stage's seats to a bus: both seats' levels for it, and its gain at each frame. */
interface SeatSend {
  bus: string;
  near: number;
  far: number;
  gain: Float64Array;
  comp: Compensation;
}

const seatDepth = (s: SeatSpec, sr: number): SeatNode => {
  const lp = new Biquad();
  lp.set('lowpass', 18000 - 8000 * s.depth, 0.6, 0, sr);
  return { lp, gain: 10 ** ((-7 * s.depth) / 20), sends: new Map(s.sends.map((x) => [x.bus, dbToGain(x.level)])) };
};

class Strip {
  readonly l = new Float32Array(MAX_BLOCK);
  readonly r = new Float32Array(MAX_BLOCK);
  readonly preL = new Float32Array(MAX_BLOCK);
  readonly preR = new Float32Array(MAX_BLOCK);
  /** With a stage: the sound after the fader, before the seats set it back (what sends hear). */
  readonly postL = new Float32Array(MAX_BLOCK);
  readonly postR = new Float32Array(MAX_BLOCK);
  num = 0;
  id = '';
  vol: Smooth;
  /** Its stack's level (a VCA) on top of the fader and its lane: a gain, 1 when there's none. */
  trim: Smooth;
  panL: Smooth;
  panR: Smooth;
  mute = false;
  audible = true;
  inserts: Insert[] = [];
  sends: {
    bus: string;
    gain: Smooth;
    pre: boolean;
    comp: Compensation;
    lane: Lane | null;
    frames: Float64Array;
    /** A lane's last value and its gain (worked out again only when it moves). */
    lastDb: number;
    lastGain: number;
  }[] = [];
  output = 'master';
  /** The delay compensation on the way to the output. */
  readonly outComp = new Compensation();
  /** Frames this strip's sound is behind the song when it leaves (plugin delays on the way, its own too). */
  outLatency = 0;
  /**
   * Frames its sound arrives behind the song (the delay compensation of what comes into it): its
   * automation is read that much later, so a lane moves with the sound it acts on.
   */
  inLatency = 0;
  /** This block's spans of the song, moved back by inLatency (automateFrames). */
  private lateSpans = new Float64Array(0);
  gr = 0;
  /** The plugin whose window is open, and its own gain reduction. */
  watch = '';
  watchGr = 0;
  /** That plugin's mark on its readings (scopeTag). */
  watchTag = 0;
  /** Lanes taken once a block (mute, plugins); the fader, balance, sends and distance move every frame. */
  lanes: Lane[] = [];
  /** The settings a hand has now (`touch`), by lane param: kept from one graph to the next. */
  private readonly held = new Set<string>();
  private autoMute = false;
  private volLane: Lane | null = null;
  private panLane: Lane | null = null;
  private distLane: Lane | null = null;
  private readonly volFrames = new Float64Array(MAX_BLOCK);
  private readonly panFrames = new Float64Array(MAX_BLOCK);
  private readonly distFrames = new Float64Array(MAX_BLOCK);
  /** A stage: its two seats, the distance between them, and what they send. */
  private near: SeatNode | null = null;
  private far: SeatNode | null = null;
  private distance: Smooth;
  seatSends: SeatSend[] = [];
  /** Rendering ahead: how this engine plays the strip, its connections' plans, and its twin's state. */
  role = ROLE_OWN;
  plan: EdgePlan[] = [];
  /** Connections it hands to another engine (its progress is published once they're out). */
  hands = false;
  /** It was another worker's to hand over until the block about to play: that one finishes its blocks first. */
  handover = false;
  /** Where strips rest: the block it last made a sound in (or was last changed), and whether it's resting now. */
  heard = 0;
  resting = false;
  /** Connections it takes in from other engines' strips (as a source: how many of its own this engine takes in). */
  takes = 0;
  /** Milliseconds this block spent taking in what other engines sent it (timed with it: the work is this strip's). */
  tookMs = 0;
  /** It has been played here (its plugins' state is its own), and for how many blocks it has been timed. */
  ran = false;
  timed = 0;
  /** It was played this block (what it holds before its fader is this block's: a side chain takes it). */
  fresh = false;
  /** The block its twin last made a sound, and whether a twin's sound reached it this block. */
  twinSeen = -1e9;
  twinIn = false;
  private stageKey = '';
  private readonly nearL = new Float32Array(MAX_BLOCK);
  private readonly nearR = new Float32Array(MAX_BLOCK);
  private readonly farL = new Float32Array(MAX_BLOCK);
  private readonly farR = new Float32Array(MAX_BLOCK);
  private readonly cn = new Float64Array(MAX_BLOCK);
  private readonly cf = new Float64Array(MAX_BLOCK);

  readonly sr: number;
  /** Whether it has had its settings yet (apply). */
  private placed = false;
  constructor(sr: number) {
    this.sr = sr;
    this.vol = new Smooth(1, sr);
    this.trim = new Smooth(1, sr);
    this.panL = new Smooth(1, sr);
    this.panR = new Smooth(1, sr);
    this.distance = new Smooth(0, sr);
  }

  apply(spec: ChannelSpec, host: Host): void {
    // (its first settings are where it starts, its plugins' with them: a fader set low isn't heard
    // gliding down from unity at the start of a render, or of a track added as the song plays)
    const first = !this.placed;
    this.placed = true;
    this.num = spec.num;
    this.id = spec.id;
    this.vol.set(dbToGain(spec.volume), first);
    this.trim.set(dbToGain(spec.trim ?? 0), first);
    // balance: the center is unity; turning left fades the right side out, and the reverse
    this.panL.set(Math.min(1, 1 - spec.pan), first);
    this.panR.set(Math.min(1, 1 + spec.pan), first);
    this.mute = spec.mute;
    this.output = spec.output || 'master';
    this.inserts = reconcile(this.inserts, spec.inserts, host, spec.id);
    if (first) for (const ins of this.inserts) ins.effect.settle?.();
    this.sends = spec.sends.map((s) => {
      const old = this.sends.find((x) => x.bus === s.bus);
      const gain = old?.gain ?? new Smooth(dbToGain(s.level), this.sr);
      gain.set(dbToGain(s.level));
      return {
        bus: s.bus,
        gain,
        pre: s.pre,
        comp: old?.comp ?? new Compensation(),
        lane: null,
        frames: old?.frames ?? new Float64Array(MAX_BLOCK),
        lastDb: Number.NaN,
        lastGain: 0,
      };
    });
    this.setLanes(spec.automation, !!spec.stage);
    this.autoMute = false;
    this.applyStage(spec);
  }

  /** A `mix` message's settings for this strip: as `apply` would take them from the whole spec. */
  adjust(c: MixChange): void {
    if (c.volume !== undefined) this.vol.set(dbToGain(c.volume));
    if (c.trim !== undefined) this.trim.set(dbToGain(c.trim));
    if (c.pan !== undefined) {
      this.panL.set(Math.min(1, 1 - c.pan));
      this.panR.set(Math.min(1, 1 + c.pan));
    }
    if (c.mute !== undefined) this.mute = c.mute;
    for (const x of c.sends ?? []) {
      const send = this.sends[x.index];
      if (!send) continue;
      send.gain.set(dbToGain(x.level));
      send.lastDb = Number.NaN;
      send.lastGain = 0;
    }
    for (const x of c.params ?? []) {
      const ins = this.inserts.find((i) => i.id === x.id);
      if (!ins) continue;
      const json = JSON.stringify([x.params, ins.settings ?? null]);
      if (ins.json !== json) {
        ins.effect.setParams(x.params, ins.settings);
        ins.json = json;
        ins.params = x.params;
        ins.owned = false;
        ins.base = x.params;
      }
      // a lane on one of its settings has the last word again from the next block (as after a graph)
      for (const lane of this.lanes) if (lane.insert === ins) lane.last = Number.NaN;
    }
    if (c.automation) {
      // (a plugin's setting whose lane has gone goes back to where it's set)
      const had = this.lanes.filter((l) => l.insert && l.id);
      this.setLanes(c.automation, this.near !== null);
      for (const old of had) {
        const ins = old.insert as Insert;
        if (this.lanes.some((l) => l.insert === ins && l.id === old.id) || !this.inserts.includes(ins)) continue;
        const v = ins.base[old.id];
        if (v === undefined || ins.params[old.id] === v) continue;
        if (!ins.owned) {
          ins.params = { ...ins.params };
          ins.owned = true;
        }
        ins.params[old.id] = v;
        if (ins.effect.setParam) ins.effect.setParam(old.id, ins.params, ins.settings);
        else ins.effect.setParams(ins.params, ins.settings);
      }
    }
  }

  /**
   * The lanes to play, from a graph or a `mix`: those that move every frame (fader, balance,
   * distance, sends) apart, the rest taken once a block. A setting a hand has stays the hand's.
   */
  private setLanes(automation: ChannelSpec['automation'], staged: boolean): void {
    const lanes: Lane[] = automation.map((a) => {
      const fx = a.param.startsWith('fx:') ? a.param.split(':') : null;
      return {
        param: a.param,
        points: a.points,
        stepped: a.stepped,
        smooth: a.smooth ?? false,
        last: Number.NaN,
        mute: a.param === 'mute',
        insert: fx ? (this.inserts.find((x) => x.id === fx[1]) ?? null) : null,
        id: fx?.[2] ?? '',
        inst: a.param.startsWith('inst:') ? Number(a.param.slice(5)) : -1,
        touched: this.held.has(a.param),
        glide: 0,
        glideFrom: 0,
      };
    });
    const take = (param: string) => lanes.find((l) => l.param === param) ?? null;
    this.volLane = take('volume');
    this.panLane = take('pan');
    this.distLane = staged ? take('distance') : null;
    for (const send of this.sends) {
      send.lane = take(`send:${send.bus}`);
      send.lastDb = Number.NaN;
    }
    this.lanes = lanes.filter(
      (l) => l.param !== 'volume' && l.param !== 'pan' && l.param !== 'distance' && !l.param.startsWith('send:'),
    );
  }

  /** The lane of a setting, if it has one. */
  private laneOf(param: string): Lane | null {
    if (param === 'volume') return this.volLane;
    if (param === 'pan') return this.panLane;
    if (param === 'distance') return this.distLane;
    if (param.startsWith('send:')) return this.sends.find((s) => s.lane?.param === param)?.lane ?? null;
    return this.lanes.find((l) => l.param === param) ?? null;
  }

  /**
   * A hand takes a control (`on`) or lets it go. While it has it, the setting as set is heard in
   * place of its lane, starting from where the lane had it; let go as the song plays, the lane takes
   * over again, gliding back from the hand's value in 100 ms.
   */
  touch(param: string, on: boolean, playing: boolean): void {
    if (on) this.held.add(param);
    else this.held.delete(param);
    const lane = this.laneOf(param);
    if (!lane || lane.touched === on) return;
    lane.touched = on;
    lane.glide = 0;
    if (on) this.handFrom(lane);
    else if (playing && !lane.stepped && !lane.mute) {
      lane.glideFrom = this.handValue(lane);
      lane.glide = Math.round(GLIDE_SECONDS * this.sr);
    }
    // (a lane taken once a block has its say again from the next)
    if (lane.insert || lane.mute) lane.last = Number.NaN;
  }

  /** A hand's control starts where its lane last had it (a plugin's setting is there already). */
  private handFrom(lane: Lane): void {
    const v = lane.last;
    if (Number.isNaN(v)) return;
    if (lane === this.volLane) this.vol.set(dbToGain(v), true);
    else if (lane === this.panLane) {
      const pan = Math.max(-1, Math.min(1, v));
      this.panL.set(Math.min(1, 1 - pan), true);
      this.panR.set(Math.min(1, 1 + pan), true);
    } else if (lane === this.distLane) this.distance.set(Math.max(0, Math.min(1, v)), true);
    else {
      const send = this.sends.find((s) => s.lane === lane);
      if (send) send.gain.set(dbToGain(v), true);
    }
  }

  /** Where the hand has left a control, in its lane's units. */
  private handValue(lane: Lane): number {
    if (lane === this.volLane) return gainToDb(this.vol.value);
    if (lane === this.panLane) return this.panL.value < 1 ? 1 - this.panL.value : this.panR.value - 1;
    if (lane === this.distLane) return this.distance.value;
    if (lane.insert && lane.id) return lane.insert.params[lane.id] ?? lane.last;
    const send = this.sends.find((s) => s.lane === lane);
    return send ? gainToDb(send.gain.value) : lane.last;
  }

  /** The stage's seats, kept (filters and all) while they stay as they are. */
  private applyStage(spec: ChannelSpec): void {
    const st = spec.stage;
    if (!st) {
      this.near = this.far = null;
      this.seatSends = [];
      this.stageKey = '';
      return;
    }
    this.distance.set(Math.max(0, Math.min(1, st.distance)), !this.near);
    const key = JSON.stringify([st.near, st.far]);
    if (key === this.stageKey && this.near) return;
    this.stageKey = key;
    this.near = seatDepth(st.near, this.sr);
    this.far = seatDepth(st.far, this.sr);
    const buses = [...new Set([...this.near.sends.keys(), ...this.far.sends.keys()])];
    this.seatSends = buses.map((bus) => ({
      bus,
      near: this.near?.sends.get(bus) ?? 0,
      far: this.far?.sends.get(bus) ?? 0,
      gain: new Float64Array(MAX_BLOCK),
      comp: this.seatSends.find((x) => x.bus === bus)?.comp ?? new Compensation(),
    }));
  }

  /**
   * Automation in Read: the settings at the playhead (playing or not). True when a
   * plugin's setting moved (a resting strip wakes: the plugin may have something to say now).
   */
  automate(frame: number): boolean {
    this.autoMute = false;
    let moved = false;
    const late = frame - this.inLatency;
    for (const lane of this.lanes) {
      // (a hand has it: the setting as set)
      if (lane.touched) continue;
      let v = laneAt(lane.points, late, lane.stepped, lane.smooth);
      if (lane.glide > 0) v = lane.glideFrom + (v - lane.glideFrom) * (1 - lane.glide / (GLIDE_SECONDS * this.sr));
      if (lane.mute) this.autoMute = v >= 0.5;
      else if (v !== lane.last && lane.inst >= 0) {
        this.instParam(lane.inst, v);
        moved = true;
      } else if (v !== lane.last) {
        const ins = lane.insert;
        if (ins && lane.id) {
          if (!ins.owned) {
            ins.params = { ...ins.params };
            ins.owned = true;
          }
          ins.params[lane.id] = v;
          // only what the one setting changes, where the plugin knows; else the whole
          if (ins.effect.setParam) ins.effect.setParam(lane.id, ins.params, ins.settings);
          else ins.effect.setParams(ins.params, ins.settings);
          moved = true;
        }
      }
      lane.last = v;
    }
    return moved;
  }

  /**
   * Waking from a rest: the fader, the balance and the sends are where they were set meanwhile (as
   * they would be had it played on: they settle in a fraction of a second), not gliding there from
   * where they were when it fell asleep.
   */
  wake(): void {
    this.resting = false;
    this.vol.value = this.vol.target;
    this.trim.value = this.trim.target;
    this.panL.value = this.panL.target;
    this.panR.value = this.panR.target;
    this.distance.value = this.distance.target;
    for (const send of this.sends) send.gain.value = send.gain.target;
  }

  /** Whether it made a sound this block, before the fader (a muted strip's plugins still ring). */
  loud(n: number): boolean {
    const { preL, preR } = this;
    for (let i = 0; i < n; i++) {
      const a = preL[i] as number;
      const b = preR[i] as number;
      if (a > TWIN_SILENT || a < -TWIN_SILENT || b > TWIN_SILENT || b < -TWIN_SILENT) return true;
    }
    return false;
  }

  /** Whether anything has come into it this block (a bus: what its strips sent). */
  fed(n: number): boolean {
    const { l, r } = this;
    for (let i = 0; i < n; i++) {
      const a = l[i] as number;
      const b = r[i] as number;
      if (a > TWIN_SILENT || a < -TWIN_SILENT || b > TWIN_SILENT || b < -TWIN_SILENT) return true;
    }
    return false;
  }

  /** The lanes that move every frame (fader, balance, sends, distance), across this block's spans of the song. */
  automateFrames(spans: Float64Array, count: number, n: number, at: number): void {
    if (this.inLatency > 0) {
      if (this.lateSpans.length < count * 3) this.lateSpans = new Float64Array(count * 3);
      for (let s = 0; s < count; s++) {
        this.lateSpans[s * 3] = spans[s * 3] as number;
        this.lateSpans[s * 3 + 1] = (spans[s * 3 + 1] as number) - this.inLatency;
        this.lateSpans[s * 3 + 2] = spans[s * 3 + 2] as number;
      }
      spans = this.lateSpans;
      at -= this.inLatency;
    }
    if (this.volLane) this.fillHeard(this.volLane, spans, count, n, at, this.volFrames);
    if (this.panLane) this.fillHeard(this.panLane, spans, count, n, at, this.panFrames);
    if (this.distLane) this.fillHeard(this.distLane, spans, count, n, at, this.distFrames);
    for (const s of this.sends) if (s.lane) this.fillHeard(s.lane, spans, count, n, at, s.frames);
    // (a plugin's lane let go glides back block by block: automate)
    for (const lane of this.lanes) if (lane.glide > 0) lane.glide = Math.max(0, lane.glide - n);
  }

  /** A lane that moves every frame, as heard: its values (gliding back from a hand), unless a hand has it. */
  private fillHeard(lane: Lane, spans: Float64Array, count: number, n: number, at: number, out: Float64Array): void {
    if (lane.touched) return;
    fillLane(lane, spans, count, n, at, out);
    if (lane.glide > 0) glideIn(lane, out, n, Math.round(GLIDE_SECONDS * this.sr));
    lane.last = out[n - 1] as number;
  }

  /** A send's gain at each frame of the block, into `out` (its lane's, worked out again only when it moves; else its smoothed level). */
  sendGains(s: Strip['sends'][number], n: number, out: Float64Array): void {
    if (!s.lane || s.lane.touched) {
      const gain = s.gain;
      // (arrived at its level: the same number every frame, as stepping would give)
      if (gain.still) {
        out.fill(gain.value, 0, n);
        return;
      }
      for (let i = 0; i < n; i++) {
        gain.step();
        out[i] = gain.value;
      }
      return;
    }
    const frames = s.frames;
    for (let i = 0; i < n; i++) {
      const d = frames[i] as number;
      if (d !== s.lastDb) {
        s.lastDb = d;
        s.lastGain = dbToGain(d);
      }
      out[i] = s.lastGain;
    }
  }

  /** An installed plugin's parameter on its instrument (a track's): see TrackNode. */
  protected instParam(index: number, value: number): void {
    void index;
    void value;
  }

  /** Whether an installed plugin is among its inserts (it never rests: the plugin rings on its own). */
  get hostedInserts(): boolean {
    for (const ins of this.inserts) if (ins.type === 'hosted') return true;
    return false;
  }

  /** Frames the strip's plugins delay its sound by. */
  latency(): number {
    let total = 0;
    for (const ins of this.inserts) if (!ins.bypass) total += ins.effect.latency ?? 0;
    return total;
  }

  /** Inserts, then fader and balance (and a stage's seats); fills the pre-fader copy for pre sends. */
  run(n: number): void {
    let gr = 0;
    this.watchGr = 0;
    this.fresh = true;
    for (const ins of this.inserts) {
      if (ins.bypass) continue;
      ins.effect.process(this.l, this.r, n);
      if (ins.effect.gr < gr) gr = ins.effect.gr;
      if (ins.id === this.watch) this.watchGr = ins.effect.gr;
    }
    this.gr = gr;
    const { preL, preR } = this;
    const { l, r } = this;
    for (let i = 0; i < n; i++) {
      preL[i] = l[i] as number;
      preR[i] = r[i] as number;
    }
    const on = this.audible && !this.mute && !this.autoMute ? 1 : 0;
    const { volFrames, panFrames, vol, trim, panL, panR } = this;
    // (a lane a hand has isn't heard: the setting as set is)
    const volLane = this.volLane?.touched ? null : this.volLane;
    const panLane = this.panLane?.touched ? null : this.panLane;
    vol.land();
    trim.land();
    panL.land();
    panR.land();
    if (!volLane && !panLane && vol.still && trim.still && panL.still && panR.still) {
      // the fader and the balance where they were set (as nearly always): the same three numbers
      // for every frame, multiplied in the same order as when they move (a trim of 1 changes none)
      const v = vol.value * trim.value * on;
      const pl = panL.value;
      const pr = panR.value;
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) * v * pl;
        r[i] = (r[i] as number) * v * pr;
      }
      if (this.near && this.far) this.seat(this.near, this.far, n);
      return;
    }
    // a lane's gain, worked out again only when its value moves
    let lastDb = Number.NaN;
    let lastGain = 0;
    for (let i = 0; i < n; i++) {
      let g: number;
      if (volLane) {
        const d = volFrames[i] as number;
        if (d !== lastDb) {
          lastDb = d;
          lastGain = dbToGain(d);
        }
        g = lastGain;
      } else {
        vol.step();
        g = vol.value;
      }
      trim.step();
      const v = g * trim.value * on;
      let pl: number;
      let pr: number;
      if (panLane) {
        const pan = Math.max(-1, Math.min(1, panFrames[i] as number));
        pl = Math.min(1, 1 - pan);
        pr = Math.min(1, 1 + pan);
      } else {
        panL.step();
        panR.step();
        pl = panL.value;
        pr = panR.value;
      }
      l[i] = (l[i] as number) * v * pl;
      r[i] = (r[i] as number) * v * pr;
    }
    if (this.near && this.far) this.seat(this.near, this.far, n);
  }

  /**
   * The stage: the sound shared between the seats at equal power by distance, each seat's share set
   * back by its depth (darker, quieter) and the two summed for the direct sound; the seats' sends take
   * the sound before that, each at its seats' levels.
   */
  private seat(near: SeatNode, far: SeatNode, n: number): void {
    const { l, r, cn, cf, nearL, nearR, farL, farR, postL, postR, distance, distFrames } = this;
    const distLane = this.distLane?.touched ? null : this.distLane;
    for (let i = 0; i < n; i++) {
      postL[i] = l[i] as number;
      postR[i] = r[i] as number;
    }
    // (worked out again only when the distance moves)
    let at = Number.NaN;
    let a = 0;
    let b = 0;
    for (let i = 0; i < n; i++) {
      let d: number;
      if (distLane) d = Math.max(0, Math.min(1, distFrames[i] as number));
      else {
        distance.step();
        d = distance.value;
      }
      if (d !== at) {
        at = d;
        a = Math.cos((d * Math.PI) / 2);
        b = Math.sin((d * Math.PI) / 2);
      }
      cn[i] = a;
      cf[i] = b;
      nearL[i] = (l[i] as number) * a;
      nearR[i] = (r[i] as number) * a;
      farL[i] = (l[i] as number) * b;
      farR[i] = (r[i] as number) * b;
    }
    near.lp.process(nearL, nearR, n);
    far.lp.process(farL, farR, n);
    for (let i = 0; i < n; i++) {
      l[i] = (nearL[i] as number) * near.gain + (farL[i] as number) * far.gain;
      r[i] = (nearR[i] as number) * near.gain + (farR[i] as number) * far.gain;
    }
    for (const { gain, near: a, far: b } of this.seatSends) {
      for (let i = 0; i < n; i++) gain[i] = (cn[i] as number) * a + (cf[i] as number) * b;
    }
  }

  /** What a post-fader send hears: with a stage, the sound before its seats set it back. */
  get sendL(): Float32Array {
    return this.near ? this.postL : this.l;
  }
  get sendR(): Float32Array {
    return this.near ? this.postR : this.r;
  }

  /** It has left the song: what its plugins hold goes back. */
  letGo(): void {
    for (const ins of this.inserts) ins.effect.letGo?.();
  }

  clear(n: number): void {
    this.l.fill(0, 0, n);
    this.r.fill(0, 0, n);
  }
}

function reconcile(old: Insert[], specs: PluginSpec[], host: Host, self: string): Insert[] {
  const out: Insert[] = [];
  for (const s of specs) {
    const json = JSON.stringify([s.params, s.settings ?? null]);
    let ins = old.find((x) => x.id === s.id && x.type === s.type);
    if (!ins) {
      const effect = createEffect(s.type, host);
      if (!effect) continue;
      effect.setParams(s.params, s.settings);
      ins = {
        id: s.id,
        type: s.type,
        bypass: s.bypass,
        effect,
        json,
        params: s.params,
        owned: false,
        base: s.params,
        settings: s.settings,
        key: null,
      };
    } else if (ins.json !== json) {
      ins.effect.setParams(s.params, s.settings);
      ins.json = json;
      ins.params = s.params;
      ins.owned = false;
      ins.base = s.params;
      ins.settings = s.settings;
    }
    ins.bypass = s.bypass;
    // its side chain: another strip's sound in place of its own (a strip can't listen to itself)
    const source = ins.effect.listen ? sidechainOf(s) : undefined;
    const from = source && source !== self ? source : null;
    if (from !== (ins.key?.source ?? null)) {
      ins.key = from
        ? { source: from, l: new Float32Array(MAX_BLOCK), r: new Float32Array(MAX_BLOCK), comp: new Compensation() }
        : null;
      ins.effect.listen?.(ins.key?.l ?? null, ins.key?.r ?? null);
    }
    out.push(ins);
  }
  for (const ins of old) if (!out.includes(ins)) ins.effect.letGo?.();
  return out;
}

interface MidiFxSlot {
  id: string;
  type: string;
  bypass: boolean;
  fx: MidiEffect;
  json: string;
}

/** A take being recorded on an audio track, sent to the page a second at a time. */
interface Capture {
  take: number;
  /** Song frame of the chunk's first sample. */
  frame: number;
  left: Float32Array;
  right: Float32Array | null;
  fill: number;
  done: boolean;
}

/** A note of a planned part, sounding. */
interface Sounding {
  done: boolean;
  skip(count: number): void;
  play(l: Float32Array, r: Float32Array, offset: number, count: number): boolean;
}

/**
 * A planned note let in, or let go of, part way through (the cycle changed around it): over the transport's
 * fade, a clock of its own, whatever the song does meanwhile.
 */
class FadedVoice implements Sounding {
  done = false;
  /** How far into the fade it is. */
  at: number;
  /** The song's frame its note starts on. */
  readonly start: number;
  private readonly voice: Sounding;
  /** How long its fade is, frames. */
  readonly length: number;
  /** Let go of (else let in). */
  readonly out: boolean;
  private readonly l: Float32Array;
  private readonly r: Float32Array;
  /** `l`, `r`: scratch, a block of each. */
  constructor(
    voice: Sounding,
    start: number,
    at: number,
    length: number,
    out: boolean,
    l: Float32Array,
    r: Float32Array,
  ) {
    this.voice = voice;
    this.start = start;
    this.at = at;
    this.length = length;
    this.out = out;
    this.l = l;
    this.r = r;
  }
  skip(count: number): void {
    this.voice.skip(count);
    this.at += count;
  }
  play(l: Float32Array, r: Float32Array, offset: number, count: number): boolean {
    const { voice, length, out } = this;
    if (this.done) return false;
    if (!out && this.at >= length) voice.play(l, r, offset, count);
    else {
      this.l.fill(0, 0, count);
      this.r.fill(0, 0, count);
      voice.play(this.l, this.r, 0, count);
      for (let i = 0; i < count; i++) {
        const g = Math.min(1, (this.at + i + 1) / length);
        const gain = out ? 1 - g : g;
        l[offset + i] = (l[offset + i] as number) + (this.l[i] as number) * gain;
        r[offset + i] = (r[offset + i] as number) + (this.r[i] as number) * gain;
      }
    }
    this.at += count;
    this.done = voice.done || (out && this.at >= length);
    return !this.done;
  }
  /** Whether its fade is still under way. */
  get fading(): boolean {
    return !this.done && this.at < this.length;
  }
}

/** Of a part's voices, those a change to the cycle has fading in or out. */
function fadingOf(voices: readonly Sounding[]): readonly FadedVoice[] {
  let found: FadedVoice[] | null = null;
  for (const v of voices)
    if (v instanceof FadedVoice && v.fading) {
      found ??= [];
      found.push(v);
    }
  return found ?? NO_FADES;
}
const NO_FADES: readonly FadedVoice[] = [];

/** A planned note: its first frame, the frame it's written on, how long it sounds (frames), and a voice for it. */
interface PartEntry {
  at: number;
  on: number;
  length: number;
  make: () => Sounding | null;
}

const NO_ENTRIES: readonly PartEntry[] = [];

/** A track's planned part: what starts when, the next to start, and what's sounding. */
interface PartRuntime {
  plans: PartPlans;
  /** The Performance instruments whose samples it plays ("pack/name"). */
  keys: Set<string>;
  /** Its notes, in the order they start. */
  entries: PartEntry[];
  /** The furthest one starts before the frame its note is written on. */
  lead: number;
  next: number;
  /** Around a cycle: the notes on its start that have begun at the end of this pass, for the next. */
  begun: { entry: PartEntry; voice: Sounding | null }[];
  /** And the ones on its end that would have begun in this pass: past it, unless the song goes on from there. */
  held: PartEntry[];
  voices: Sounding[];
  /** The song frame it has played up to: a span that starts elsewhere has jumped (around a cycle). */
  until: number;
  /** The cycle has changed where the song has only just been put: its place is to be found again before it plays. */
  again?: boolean;
}

/** Whether a part had a note of these sounding: due by where it had got to, and not held back. */
function wasPlaying(part: PartRuntime, e: PartEntry): boolean {
  for (let i = 0; i < part.next; i++)
    if ((part.entries[i] as PartEntry).at === e.at) return !part.held.some((h) => h.at === e.at);
  return false;
}

/** A clip's audio played from the device's storage: the store's number for its file, its frames, channels, and frames a page. */
interface StreamedClip {
  file: number;
  frames: number;
  channels: number;
  pageFrames: number;
}

/** Frames of the song asked for ahead at a time, across every track, before the next stretch (nearest first). */
const FETCH_STEP = 8192;

class TrackNode extends Strip {
  clips: ClipSpec[] = [];
  /** The first clip not yet past (the clips are in order and don't overlap), and the song frame it was found for. */
  clipCursor = 0;
  clipFrom = Number.NEGATIVE_INFINITY;
  /**
   * The clips it played before clips came with a `fade`, with their own place: they fade out as the
   * new ones fade in, over `fadeLength` frames from the engine's frame `fadeStart` (null: no fade).
   */
  oldClips: ClipSpec[] | null = null;
  oldCursor = 0;
  oldFrom = Number.NEGATIVE_INFINITY;
  fadeStart = 0;
  fadeLength = 0;
  /**
   * Clips that came with a `fade` while a crossfade was still under way, and their fade: they wait for
   * it to end (a few ms), so no list sounding is ever dropped part way (null: none waiting).
   */
  nextClips: ClipSpec[] | null = null;
  nextFade = 0;
  /**
   * What it last played of the song (its clips, its planned part's voices), and what goes on fading
   * out where the song jumps (the engine's transport tail; null and none: nothing), with the place
   * in those clips it has got to.
   */
  heardClips: ClipSpec[] | null = null;
  heardVoices: Sounding[] = NO_VOICES;
  tailClips: ClipSpec[] | null = null;
  tailVoices: Sounding[] = NO_VOICES;
  tailCursor = 0;
  tailFrom = Number.NEGATIVE_INFINITY;
  /**
   * An audition ('audition'): pieces of held audio heard once, laid out from its own frame 0, and the
   * frame it has got to and ends at (null: none sounding). The one it took over from fades out over
   * the engine's audition fade from where it was (`auditionFading` frames of it left); one that
   * follows it fades in over the same (`auditionRising` frames left).
   */
  audition: ClipSpec[] | null = null;
  auditionPos = 0;
  auditionEnd = 0;
  auditionRising = 0;
  auditionOld: ClipSpec[] | null = null;
  auditionOldPos = 0;
  auditionFading = 0;
  /** One that came while a fade was under way waits for it to end: its pieces (null: stop) and whether it follows. */
  auditionWaiting = false;
  auditionNext: ClipSpec[] | null = null;
  auditionNextFollows = false;
  part: PartRuntime | null = null;
  /** The hand on its planned part's dynamics, while they're being recorded ('dynamics'). */
  readonly dynamicsHand: DynamicsHand = { on: false, value: 0 };
  input: InputSpec | null = null;
  /** How much of the input is heard through the track, 0 to 1: it moves to where monitoring is over MONITOR_FADE_S. */
  monitorGain = 0;
  capture: Capture | null = null;
  instKey = '';
  /** What each instrument was made from (a synth whose knobs move is told, not made again). */
  instSpecs: InstrumentSpec[] = [];
  instruments: (Instrument | null)[] = [];
  /** An installed plugin playing the track (in place of its instruments), and whether its block has started. */
  hosted: HostedInstrument | null = null;
  /** It plays another track's plugin (a part on its own channel): its notes go there, it sounds nothing itself. */
  hostedFeed = false;
  /** Its plugin's other outputs, each into a bus (TrackSpec's outputs). */
  hostedOutputs: { pair: number; bus: string }[] = [];
  hostedStarted = false;
  hostedList: EventList | null = null;
  /** The keys its plugin has been sent a start of and no end, and whether they're to be let go at the next block. */
  readonly hostedHeld = new Set<number>();
  hostedLetGo = false;
  midiFx: MidiFxSlot[] = [];
  seq: Float64Array<ArrayBufferLike> = new Float64Array(0);
  cursor = 0;
  /** A plugin on a networked host is being sent the song ahead of the playhead (gatherAhead). */
  ahead = false;
  /** The song's frame it has been read up to, and how far ahead of the playhead that is, in frames played (round the cycle, however often). */
  aheadAt = 0;
  aheadBy = 0;
  /** What's read of the song this block: from where, and how many frames of it (none while it waits, two blocks to catch up). */
  aheadFrom = 0;
  aheadSpan = 0;
  /** Whether that place is one the song was put at, nothing read there yet (EngineCore's landed). */
  aheadLanded = false;
  /** Whether what this block read of the song (aheadFrom) began at such a place. */
  aheadFresh = false;
  /** The frames of it before it goes around the cycle (0: it doesn't within it). */
  aheadTurn = 0;
  /**
   * Notes the song started and hasn't ended, by the articulation that plays them (each has its own
   * instrument, so a note's end goes where it started): ended on stop, locate or a cycle jump.
   */
  readonly seqHeld: Set<number>[] = [];
  /** What its controllers go back to as the song goes around the cycle. */
  readonly back = new LanesBack();
  /** The keys down as they come in, before its MIDI effects (kept while it has any). */
  readonly keysIn = new Set<number>();
  /** Those down when a MIDI effect came or went, until they're all up (null: none waited for). */
  keysAwaited: Set<number> | null = null;
  /**
   * The articulation live notes play on (0: the instrument's own), and the one each key held now
   * started on, so its end goes where it started when the choice changes under it.
   */
  liveArt = 0;
  readonly liveArtOf = new Uint8Array(128);
  events = new EventList();
  work = new EventList();
  /** What its MIDI effects made of this block, where it was asked for before the track played (trackRests). */
  through: EventList | null = null;
  spec: TrackSpec | null = null;

  forgetHeld(): void {
    for (const keys of this.seqHeld) keys?.clear();
    this.keysIn.clear();
    if (this.keysAwaited) this.strandedGo();
  }

  /** The keys coming in this block. */
  readKeys(): void {
    const { events, keysIn, keysAwaited } = this;
    for (let i = 0; i < events.count; i++) {
      const key = events.a[i] as number;
      if (events.kind[i] === EV_ON) keysIn.add(key);
      else if (events.kind[i] === EV_OFF) {
        keysIn.delete(key);
        keysAwaited?.delete(key);
      }
    }
    if (keysAwaited && !keysAwaited.size) this.strandedGo();
  }

  /** The keys that were down when a MIDI effect came or went are up: so is what the ones after it made of them. */
  strandedGo(): void {
    this.keysAwaited = null;
    for (const s of this.midiFx) s.fx.letGo?.();
  }

  protected override instParam(index: number, value: number): void {
    this.hosted?.setParam(index, value);
  }

  /** Its instrument's delay (an installed plugin may report one) and its plugins'. */
  override latency(): number {
    return super.latency() + (this.hosted?.latency ?? 0);
  }
}

/** The MIDI effects a track's notes go through, in order (a bypassed one isn't in the way). */
function chainKey(slots: readonly MidiFxSlot[]): string {
  let key = '';
  for (const s of slots) if (!s.bypass) key += `${s.type}:${s.id} `;
  return key;
}

/**
 * The MIDI effects before one that a note may change keys in (or that make notes): should they change while
 * it has a key down, that key's end takes another road than its start did, and misses it.
 */
function roadTo(slots: readonly MidiFxSlot[], slot: MidiFxSlot): string {
  let road = '';
  for (const s of slots) {
    if (s === slot) break;
    if (!s.bypass && !s.fx.keeps) road += `${s.id} `;
  }
  return road;
}

/** What the engine says back: to the page's thread in the studio, to the caller elsewhere. */
export type EnginePost = (msg: FromWorklet, transfer?: ArrayBuffer[]) => void;

/** Rendering ahead: this engine (a worker, or -1 for the audio thread) among the others. */
interface Split {
  self: number;
  link: AheadLink;
  /** As the page sent them, by channel number. */
  owners: number[];
  /** The block being played: its place in the ring. */
  block: number;
  warned: boolean;
  /** Workers in the pool. */
  workers: number;
  /**
   * Who handed each strip's sound over (by channel number; only strips that were handed) under the
   * owners in force at the last block played here, and under the ones now: a strip that comes to
   * this engine from another waits for that one to finish the blocks before the change.
   */
  handedBefore: Map<number, number>;
  handedNow: Map<number, number>;
  /** A block has been played since the owners (or the graph) last changed. */
  played: boolean;
}

/** Whether a track has a MIDI effect at work. */
function effectsOn(t: TrackNode): boolean {
  for (const slot of t.midiFx) if (!slot.bypass) return true;
  return false;
}

/** Where in a block of n frames a frame of the song read in it goes (gatherAhead: up to two blocks of it, or the last of a wait). */
function blockOffset(at: number, frames: number, n: number): number {
  return frames > n ? Math.floor((at * n) / frames) : Math.min(n - 1, n - frames + at);
}

/** The other way about: what's played live at a block's frame, by the song's frames read in it. */
function readOffset(at: number, frames: number, n: number): number {
  return frames > n ? Math.ceil((at * frames) / n) : Math.max(0, at - (n - frames));
}

/**
 * Notes are at fractions of a frame; where the song is put (Play, a locate, a cycle's ends) is a place in
 * the music at the nearest whole one. So the note on that very beat may be up to this much before it.
 */
const NEAREST = 0.5;

/** How many of the song's events are read in a block for the controllers around a cycle (some 20 µs of it). */
const LANES_A_BLOCK = 1024;

export class EngineCore implements Host {
  /** Installed plugins' bridge: HO[LO] Engine's render thread sets it; null elsewhere (they're silent there). */
  hosted: HostedBridge | null = null;
  readonly sr: number;
  lowLatency = false;
  /**
   * Strips with nothing to play rest: a track with no notes, clip or input and nothing ringing, a
   * bus nothing is sent to, once they have been silent (below -140 dB before the fader) for a few
   * seconds, are skipped whole (their plugins too) until something comes. For playing live, where
   * every block has a deadline: set by whoever runs the engine live (the studio's audio thread and
   * its workers, HO[LO] Engine). A bounce or a headless render leaves it off and plays every strip
   * through, to the same numbers as ever.
   */
  rest = false;
  /**
   * Where the song jumps (stopped, located while it plays, around a cycle), what was playing fades
   * out over TRANSPORT_FADE_S from where it was, and a recording under way where it lands fades in:
   * for playing live, set by whoever runs the engine live (as `rest`). A bounce or a headless render
   * leaves it off: it never stops part way, and a loop's jump is the music's own.
   */
  transportFades = false;
  /**
   * The transport's tail: the song frame what was playing goes on from, the frames of its fade left
   * (0: none) and its length, and where in this block it starts (a cycle's jump is part way in).
   */
  private tailSong = 0;
  private tailLeft = 0;
  private tailOut = 0;
  private readonly transportFade: number;
  /** A recording under way where the song landed fades in from this song frame, until the engine's frame `enterEnd`. */
  private enterSong = 0;
  private enterEnd = Number.NEGATIVE_INFINITY;
  /** What a tail's planned voices play into before their fade (made once). */
  private readonly tailL = new Float32Array(MAX_BLOCK);
  private readonly tailR = new Float32Array(MAX_BLOCK);
  /** Blocks played (what a strip's rest is counted in). */
  private tick = 0;
  /** Frames an audition fades out over when another takes over (and one following it fades in over). */
  private readonly auditionFade: number;
  /** Where a clips crossfade starts: the two lists' sound ahead, read into these (made once). */
  private readonly swapFrom: Float32Array;
  private readonly swapTo: Float32Array;
  /** Frames played, and where this block starts among them (what a clips crossfade is counted in). */
  private frames = 0;
  private blockFrame = 0;
  private tracks = new Map<number, TrackNode>();
  private trackOrder: TrackNode[] = [];
  private buses: Strip[] = [];
  /** The tracks and buses in mix order (and with the master), kept with the graph. */
  private mixStrips: Strip[] = [];
  private allStrips: Strip[] = [];
  private busById = new Map<string, Strip>();
  private master: Strip;
  private samplers = new Map<string, SamplerSpec>();
  private ring: Int32Array | null = null;
  private meters: Float32Array | null = null;
  private transport: Float64Array | null = null;
  private fallbackMeters = new Float32Array(METERS_LENGTH);
  private fallbackTransport = new Float64Array(TRANSPORT_FLOATS);
  private liveQueue: number[] = [];
  private playing = false;
  private recording = false;
  /** Some track listens to the input (armed or monitoring). */
  private listening = false;
  private pos = 0;
  /**
   * The song has been put where it is (Play, a locate, around a cycle) and hasn't played from there yet:
   * what is there but for the rounding (NEAREST) is still to be played.
   */
  private landed = false;
  /** Whether it had been when this block began. */
  private blockLanded = false;
  /** Where a render of the song ends (a frame of it): what plays along with the song begins nothing from there. */
  private songEnd = Number.POSITIVE_INFINITY;
  private cycle = { on: false, start: 0, end: 0, wrap: false };
  private tempo: TempoSegment[];
  private ppq = 960;
  private beatTicks = 960;
  private barTicks = 3840;
  /** Where each meter starts (none: the one beat and bar above throughout). */
  private meterSpans: MeterSpan[] = [];
  private metronome = false;
  /** Where a count-in ends (the frame recording starts at): its beats click, whatever the metronome says. */
  private countInTo = 0;
  /**
   * The first frame a beat may click at: where the last block ended, or a frame before where playing
   * starts (the start and a count-in's length are each rounded to a frame, and may pass a beat by one).
   */
  private clickFrom = 0;
  private clickLevel = 0.5;
  /** The studio's Listen: what's heard after the master (nothing done unless asked). */
  private monitor: Monitor;
  /** The mix's loudness as it plays, for the studio's A/B and streaming level. */
  private mixMeter: MixMeter;
  private clickSound: ClickSound = 'beep';
  private click: Click;
  private sendCounter = 0;
  private failed = false;
  /** Audio for clips, by key. */
  private audio = new Map<string, SampleFrames[]>();
  /** What one step is worth in each buffer held as 16-bit (every one of them, and no buffer of floats). */
  private audioScale = new Map<string, number>();
  /** Audio for clips played from the device's storage (stream.ts), by key: never also held. */
  private streams = new Map<string, StreamedClip>();
  /** This engine's share of the slots they're read through (rendering ahead with them only). */
  private stream: StreamPool | null = null;
  /** The pages ahead to be asked for at the next block, not a few blocks on (the song moved, or what it plays did). */
  private fetchSoon = false;
  /** Convolution Reverb responses, prepared, by key. */
  private impulses = new Map<string, PreparedImpulse>();
  /** Performance instruments' sample files, by instrument and file index. */
  private perfData = new Map<string, Map<number, SampleData>>();
  private takes = 0;
  /** This block on the song's timeline: up to two spans (two across a cycle jump) of [block offset, song frame, frames]. */
  private spans = new Float64Array(6);
  private spanCount = 0;
  /** The last transport command taken in (the page waits for it before trusting the playhead). */
  private lastCmd = 0;
  /** Frames the mix's sound is behind the song (plugin delays, compensated across every path). */
  latency = 0;
  /** Rendering ahead (ahead.ts): this engine's share of the mix, and the memory it hands sound over through. */
  private split: Split | null = null;
  /** While a strip this engine doesn't play is set up: its plugins don't build what only playing needs. */
  private dormant = false;
  /** Notes sounding, by articulation and key: endGone's count (made once; good for the keys it asks after). */
  private readonly soundingAt = new Int32Array(256 * 128);
  /** A connection's gains for a block, and twins' meters (rendering ahead). */
  private readonly gains = new Float64Array(MAX_BLOCK);
  private readonly twinMeters = new Float32Array(METER_CHANNELS * METER_FLOATS);

  private readonly send: EnginePost;
  private readonly midiHost: MidiHost;

  constructor(sr: number, post: EnginePost) {
    this.sr = sr;
    this.send = post;
    this.auditionFade = Math.max(DECLICK, Math.round(AUDITION_FADE_S * sr));
    this.transportFade = Math.max(DECLICK, Math.round(TRANSPORT_FADE_S * sr));
    const ahead = Math.ceil((SWAP_LOOK_S + SWAP_READ_S) * sr);
    this.swapFrom = new Float32Array(ahead);
    this.swapTo = new Float32Array(ahead);
    this.master = new Strip(sr);
    this.click = new Click(sr);
    this.monitor = new Monitor(sr);
    this.mixMeter = new MixMeter(sr);
    this.allStrips = [this.master];
    this.tempo = [{ frame: 0, tick: 0, framesPerTick: sr / 960 / 2 }];
    this.midiHost = {
      sr,
      beatSeconds: () => this.beatSeconds(this.midiPos ?? this.pos),
      beatAt: () => this.beatAt(this.midiPos ?? this.pos),
      playing: () => this.playing,
      landed: () => this.midiLanded,
      // (the block's notes are picked by now: landed is of what comes after it)
      turning: () => this.playing && (this.midiTurns ?? this.landed),
      bends: (n) => {
        if (!this.playing || this.tempo.length < 2) return false;
        const at = this.midiPos ?? this.pos;
        return this.segmentAt(at) !== this.segmentAt(at + n);
      },
      beatIn: (n) => this.beatAt((this.midiPos ?? this.pos) + n),
      frameOf: (beat) => this.frameAtSigned(beat * this.ppq) - (this.midiPos ?? this.pos),
      ends: (n) => this.playing && this.songEnd <= (this.midiPos ?? this.pos) + n,
      stops: () => this.songEnd - (this.midiPos ?? this.pos),
      barAt: () => this.barAt(this.midiPos ?? this.pos),
      barBeats: (n = 0) => this.barBeats((this.midiPos ?? this.pos) + n),
    };
    this.post({ type: 'ready' });
  }

  /** A message from the page (or the renderer): a failing one is reported, and the ones after it still arrive. */
  receive(msg: ToWorklet): void {
    try {
      this.onMessage(msg);
    } catch (err) {
      this.post({
        type: 'error',
        message: `${msg.type}: ${err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)}`,
      });
    }
  }

  private post(msg: FromWorklet, transfer?: ArrayBuffer[]): void {
    this.send(msg, transfer);
  }

  // ---- hosts for plugins ----

  /** The tempo segment a frame falls in: the last that starts at or before it (the first, before any). */
  private segmentAt(frame: number): TempoSegment {
    const tempo = this.tempo;
    let lo = 0;
    let hi = tempo.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((tempo[mid] as TempoSegment).frame <= frame) lo = mid;
      else hi = mid - 1;
    }
    return tempo[lo] as TempoSegment;
  }
  private tickAt(frame: number): number {
    const s = this.segmentAt(frame);
    return s.tick + (frame - s.frame) / s.framesPerTick;
  }
  impulse(key: string): PreparedImpulse | undefined {
    return this.dormant ? undefined : this.impulses.get(key);
  }
  /** A pack instrument's samples for a plugin (a Drum Replacer's kit): none for a strip this engine doesn't play. */
  sampler(key: string): SamplerSpec | undefined {
    return this.dormant ? undefined : this.samplers.get(key);
  }
  songFrame(): number {
    return this.pos;
  }
  /** The cycle, while it's on: plugins that keep time with a loop (Shimmer's grains) count from its start. */
  loopRange(): { start: number; end: number } | null {
    const c = this.cycle;
    return c.on && c.end > c.start ? { start: c.start, end: c.end } : null;
  }
  clip(key: string): Float32Array[] | undefined {
    // (a plugin reads its data as the numbers they are: nothing for a recording held as 16-bit)
    return this.audioScale.has(key) ? undefined : (this.audio.get(key) as Float32Array[] | undefined);
  }

  beatSeconds(at = this.pos): number {
    return (this.segmentAt(at).framesPerTick * this.ppq) / this.sr;
  }
  beatAt(at = this.pos): number {
    return this.tickAt(at) / this.ppq;
  }
  /** The bar the playhead is in, from 0 by the song's meters, and how far into it (4.5: half way through the fifth). */
  barAt(at = this.pos): number {
    const tick = this.tickAt(at);
    const spans = this.meterSpans;
    if (!spans.length) return tick / this.barTicks;
    let bars = 0;
    for (let i = 0; i < spans.length; i++) {
      const m = spans[i] as MeterSpan;
      const next = spans[i + 1];
      if (!next || tick < next.tick) return bars + (tick - m.tick) / m.barTicks;
      bars += (next.tick - m.tick) / m.barTicks;
    }
    return bars;
  }
  /** Quarter notes in the bar the playhead is in. */
  barBeats(at = this.pos): number {
    const tick = this.tickAt(at);
    let bar = this.barTicks;
    for (const m of this.meterSpans) {
      if (m.tick > tick) break;
      bar = m.barTicks;
    }
    return bar / this.ppq;
  }
  private tickAtSigned(frame: number): number {
    return frame < 0 ? frame / (this.tempo[0] as TempoSegment).framesPerTick : this.tickAt(frame);
  }
  private frameAtSigned(tick: number): number {
    if (tick < 0) return tick * (this.tempo[0] as TempoSegment).framesPerTick;
    const tempo = this.tempo;
    let lo = 0;
    let hi = tempo.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((tempo[mid] as TempoSegment).tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const seg = tempo[lo] as TempoSegment;
    return seg.frame + (tick - seg.tick) * seg.framesPerTick;
  }

  // ---- messages ----

  private onMessage(msg: ToWorklet): void {
    switch (msg.type) {
      case 'init': {
        this.ring = msg.ring ? new Int32Array(msg.ring) : null;
        this.meters = msg.meters ? new Float32Array(msg.meters) : null;
        this.transport = msg.transport ? new Float64Array(msg.transport) : null;
        const a = msg.ahead;
        this.split = a
          ? {
              self: a.self,
              link: new AheadLink(a.control, a.data, a.edges),
              owners: [],
              block: 0,
              warned: false,
              workers: a.workers,
              handedBefore: new Map(),
              handedNow: new Map(),
              played: false,
            }
          : null;
        if (this.split) this.planSplit();
        this.stream = a?.stream ? new StreamPool(a.stream, a.self) : null;
        if (this.stream && this.split) {
          const link = this.split.link;
          this.stream.waiting = (on) => link.ioWaiting(on);
          this.stream.waited = (ms) => {
            this.waited += ms;
            this.ioWaited += ms;
          };
          this.stream.clock = () => (this.clock ? this.clock() : 0);
        }
        break;
      }
      case 'ahead':
        if (this.split) {
          this.split.owners = msg.owners;
          this.planSplit();
        }
        break;
      case 'aheadData':
        this.split?.link.setData(msg.data, msg.edges);
        break;
      case 'graph':
        this.applyGraph(msg.graph);
        this.lanesDue = 0;
        break;
      case 'mix':
        this.applyMix(msg.changes, msg.soloed);
        break;
      case 'touch': {
        const s = msg.num === 0 ? this.master : (this.tracks.get(msg.num) ?? this.buses.find((b) => b.num === msg.num));
        if (s) {
          s.touch(msg.param, msg.on, this.playing);
          s.heard = this.tick;
        }
        break;
      }
      case 'dynamics': {
        const hand = this.tracks.get(msg.num)?.dynamicsHand;
        if (hand) {
          hand.on = msg.value !== null;
          if (msg.value !== null) hand.value = msg.value;
        }
        break;
      }
      case 'sequence': {
        const t = this.tracks.get(msg.num);
        if (t) {
          const was = t.seq;
          // (a plugin on a networked host has read its events up to a lead ahead: they go on from there)
          const from = t.ahead ? t.aheadAt : this.pos;
          t.seq = msg.events;
          this.lanesDue = 0;
          this.seek(t, from, true, t.ahead ? t.aheadLanded : this.landed);
          if (this.playing && (!this.split || t.role === ROLE_OWN)) this.endGone(t, was, from);
        }
        break;
      }
      case 'tempo': {
        const was = this.tempo;
        this.tempo = msg.segments.length ? msg.segments : this.tempo;
        this.tempoAhead(was);
        this.ppq = msg.ppq;
        this.beatTicks = msg.beatTicks;
        this.barTicks = msg.barTicks;
        this.meterSpans = msg.meters ?? [];
        break;
      }
      case 'audio': {
        this.unstream(msg.key);
        this.audio.set(msg.key, msg.channels);
        const first = msg.channels[0];
        if (first instanceof Int16Array) this.audioScale.set(msg.key, msg.scale ?? sampleScale(first));
        else this.audioScale.delete(msg.key);
        break;
      }
      case 'stream': {
        // (in place of the audio held under the key: its scale too, or the floats would play at a 16-bit step's)
        this.audio.delete(msg.key);
        this.audioScale.delete(msg.key);
        const was = this.streams.get(msg.key);
        if (was && was.file !== msg.file) this.stream?.forget(was.file);
        this.streams.set(msg.key, {
          file: msg.file,
          frames: msg.frames,
          channels: msg.channels,
          pageFrames: streamPageFrames(msg.channels),
        });
        this.fetchSoon = true;
        break;
      }
      case 'impulse': {
        this.impulses.set(msg.key, msg.data);
        // the plugins waiting for it pick it up (those this engine plays)
        this.refreshed();
        break;
      }
      case 'forgetAudio':
        this.audio.delete(msg.key);
        this.audioScale.delete(msg.key);
        this.unstream(msg.key);
        break;
      case 'forgetImpulse':
        // (the studio lets one go once no plugin plays it: a plugin that still did keeps its own copy)
        this.impulses.delete(msg.key);
        break;
      case 'forgetPerformance':
        this.perfData.delete(msg.key);
        break;
      case 'audition': {
        // (a worker rendering ahead plays nothing live: the audio thread does, its twin if need be)
        if (this.split && this.split.self >= 0) break;
        const t = this.tracks.get(msg.num);
        if (t) this.auditionTo(t, msg.clips.length && !this.playing ? msg.clips : null, msg.follow === true);
        break;
      }
      case 'clips': {
        const t = this.tracks.get(msg.num);
        if (!t) break;
        // (stopped, nothing sounds to fade from)
        const fade = msg.fade && msg.fade > 0 && t.clips.length && this.playing ? msg.fade : 0;
        // a crossfade still under way: these wait for it to end, and take over from what it ends on
        if (fade && t.oldClips && this.frames - t.fadeStart < t.fadeLength) {
          t.nextClips = msg.clips;
          t.nextFade = fade;
          break;
        }
        t.nextClips = null;
        this.swapClips(t, msg.clips, fade, this.frames, this.pos);
        this.fetchSoon = true;
        break;
      }
      case 'plans': {
        const t = this.tracks.get(msg.num);
        if (t) {
          const was = t.part;
          t.part = msg.plans ? this.partRuntime(msg.plans, t.dynamicsHand) : null;
          if (t.part && this.playsSong(t)) {
            this.prepareLengthened(t.part.plans);
            this.seekPart(t.part, Math.max(0, this.pos), this.playing, was);
          }
        }
        break;
      }
      case 'performance': {
        let files = this.perfData.get(msg.key);
        if (!files) {
          files = new Map();
          this.perfData.set(msg.key, files);
        }
        for (const x of msg.samples) files.set(x.index, [x.left, x.right]);
        for (const t of this.trackOrder)
          if (t.part?.keys.has(msg.key) && this.playsSong(t)) this.prepareLengthened(t.part.plans);
        break;
      }
      case 'liveArt': {
        // (from the next note on: a key held now ends where it started)
        const t = this.tracks.get(msg.num);
        if (t) t.liveArt = Math.max(0, Math.min(255, Math.round(msg.art)));
        break;
      }
      case 'inputs':
        this.listening = msg.tracks.length > 0;
        for (const t of this.trackOrder) {
          const spec = msg.tracks.find((x) => x.num === t.num) ?? null;
          if (t.capture && !spec?.record) this.finishCapture(t);
          // (no longer listening: its input's level goes, and it's heard again from silence)
          if (t.input && !spec) {
            this.clearInputLevel(t);
            t.monitorGain = 0;
          }
          t.input = spec;
          if (spec?.record && this.recording && !t.capture) this.beginCapture(t);
        }
        break;
      case 'record':
        if (msg.on && !this.recording) {
          this.recording = true;
          for (const t of this.trackOrder) if (t.input?.record) this.beginCapture(t);
        } else if (!msg.on && this.recording) {
          this.recording = false;
          for (const t of this.trackOrder) this.finishCapture(t);
        }
        break;
      case 'sampler':
        this.samplers.set(msg.spec.key, msg.spec);
        for (const t of this.trackOrder)
          if (t.spec && usesSampler(t.spec, msg.spec.key)) this.buildInstruments(t, t.spec, true);
        // plugins that play it (a Drum Replacer's kit) pick it up (those this engine plays)
        this.refreshed();
        break;
      case 'forgetSampler':
        // (a track still on it, if any, keeps a silent instrument until the samples come again)
        this.samplers.delete(msg.key);
        for (const t of this.trackOrder)
          if (t.spec && usesSampler(t.spec, msg.key)) this.buildInstruments(t, t.spec, true);
        this.refreshed();
        break;
      case 'play':
        this.lastCmd = msg.cmd ?? this.lastCmd;
        // (playing on from elsewhere: what was playing fades out; whatever plays there fades in)
        if (this.playing && msg.frame - msg.countIn !== this.pos) {
          this.jumped(this.pos, 0, true);
          for (const t of this.trackOrder) this.letGoAhead(t);
        }
        if (!this.playing || msg.frame - msg.countIn !== this.pos) {
          this.landed = true;
          this.unheard = true;
          this.elsewhere = true;
        }
        this.pos = msg.frame - msg.countIn;
        // (where the song begins to sound: at the count-in's start, from further in than it's long)
        this.entered(Math.max(0, this.pos), this.frames + Math.max(0, -this.pos));
        // (from the song's start the count-in is before it; from further in, it's the bar before)
        this.countInTo = msg.countIn > 0 ? msg.frame : 0;
        this.clickFrom = this.pos - 1;
        // (the mix's loudness, since play started)
        if (!this.playing) this.mixMeter.reset();
        this.playing = true;
        this.songEnd = msg.end ?? Number.POSITIVE_INFINITY;
        this.recording = msg.record;
        for (const t of this.trackOrder) {
          // (an audition is for the song stopped: the song takes over)
          if (t.audition || t.auditionWaiting) this.auditionTo(t, null, false);
          if (t.nextClips) {
            this.swapClips(t, t.nextClips, 0, this.frames, this.pos);
            t.nextClips = null;
          }
          this.seek(t, Math.max(0, this.pos), true, this.landed);
          if (msg.record && t.input?.record) this.beginCapture(t);
        }
        this.timeAfresh();
        this.fetchSoon = true;
        break;
      case 'stop':
        this.lastCmd = msg.cmd ?? this.lastCmd;
        // what was playing fades out from where it was (the take, if recording, ends here all the same)
        if (this.playing) {
          this.jumped(this.pos, 0, true);
          for (const t of this.trackOrder) this.letGoAhead(t);
        }
        this.playing = false;
        this.recording = false;
        this.countInTo = 0;
        for (const t of this.trackOrder) {
          if (this.playsSong(t)) this.endSeqNotes(t, 0);
          this.finishCapture(t);
          if (t.part) t.part.voices = [];
        }
        this.fetchSoon = true;
        break;
      case 'locate':
        this.lastCmd = msg.cmd ?? this.lastCmd;
        if (this.playing && msg.frame !== this.pos) {
          this.jumped(this.pos, 0, true);
          this.entered(msg.frame, this.frames);
          // (a new tempo moves the frame, not the place: it's elsewhere only if it was put there just before)
          if (!msg.same) this.elsewhere = true;
          else if (!this.unheard) this.elsewhere = false;
          this.unheard = true;
          if (!msg.same) for (const t of this.trackOrder) this.letGoAhead(t);
        }
        // (a new tempo moves the frame, not the place in the music: what has been played there has been)
        if (msg.same) this.keepAhead(msg.frame);
        else this.landed = true;
        for (const t of this.trackOrder) {
          if (this.playsSong(t)) this.endSeqNotes(t, 0);
          this.seek(t, msg.frame, true, this.landed);
        }
        this.pos = msg.frame;
        this.countInTo = 0;
        this.clickFrom = this.pos - 1;
        this.fetchSoon = true;
        break;
      case 'cycle': {
        const moved = msg.on !== this.cycle.on || msg.start !== this.cycle.start || msg.end !== this.cycle.end;
        // (the song just put here, nothing of it heard yet: as if the cycle had been so when it was)
        const anew = this.playing && this.unheard;
        if (moved && !anew) for (const t of this.trackOrder) if (t.part?.begun.length) this.letGoBegun(t.part);
        this.cycleAhead({ on: msg.on, start: msg.start, end: msg.end, wrap: msg.wrap ?? false });
        this.lanesDue = 0;
        // (once, before the next block: a new tempo sends each track's events after the cycle, which finds it too)
        if (moved && anew) for (const t of this.trackOrder) if (t.part) t.part.again = true;
        this.fetchSoon = true;
        break;
      }
      case 'metronome':
        this.metronome = msg.on;
        this.clickLevel = msg.level;
        // (a studio from before the sounds sends none: the beep)
        this.clickSound = isClickSound(msg.sound) ? msg.sound : 'beep';
        if (msg.audition) this.click.start(this.clickSound, false);
        break;
      case 'live':
        this.liveQueue.push(...msg.events);
        break;
      case 'ping':
        this.post({ type: 'pong', id: msg.id });
        break;
      case 'lowLatency':
        this.lowLatency = msg.on;
        break;
      case 'monitor':
        this.monitor.set(msg.mode);
        break;
      case 'resetLoad':
        this.overloads = 0;
        this.loadPeak = 0;
        break;
      case 'watch': {
        const strip =
          msg.num === 0 ? this.master : (this.tracks.get(msg.num) ?? this.buses.find((b) => b.num === msg.num));
        if (strip) {
          strip.watch = msg.plugin;
          strip.watchTag = scopeTag(msg.plugin);
        }
        // (the window just opened: its readings, when it has them, come from this strip)
        this.scoped = strip ?? null;
        (this.meters ?? this.fallbackMeters)[SCOPE_AT] = 0;
        break;
      }
      case 'panic':
        // (a tail still fading stops too: at once)
        this.endTail();
        for (const t of this.trackOrder) {
          for (const inst of t.instruments) inst?.allNotesOff(true);
          t.hosted?.allNotesOff();
          for (const m of t.midiFx) m.fx.reset();
          t.forgetHeld();
        }
        // and what plugins play themselves (a Drum Replacer's hits)
        for (const s of this.allStrips) for (const ins of s.inserts) ins.effect.silence?.();
        break;
    }
  }

  /**
   * The mixer's settings alone, moved: each strip takes what's there for it, as it would from the
   * whole graph (the same numbers), and nothing else is touched. A strip that rests wakes: what
   * was set may give it something to say.
   */
  private applyMix(changes: MixChange[], soloed?: string[] | null): void {
    for (const c of changes) {
      const s = c.num === 0 ? this.master : (this.tracks.get(c.num) ?? this.buses.find((b) => b.num === c.num));
      if (!s) continue;
      s.adjust(c);
      s.heard = this.tick;
    }
    if (soloed !== undefined) {
      const heard = soloed ? new Set(soloed) : null;
      for (const t of this.trackOrder) {
        t.audible = !heard || heard.has(t.id);
        t.heard = this.tick;
      }
    }
  }

  private applyGraph(g: GraphSpec): void {
    const soloed = g.soloed ? new Set(g.soloed) : null;
    const next = new Map<number, TrackNode>();
    const order: TrackNode[] = [];
    for (const spec of g.tracks) {
      // (a channel number is used again once its track has gone: another track's is a new track)
      const had = this.tracks.get(spec.num);
      const other = had?.id ? had.id !== spec.id : false;
      if (had && other) for (const i of had.instruments) i?.allNotesOff(true);
      const node = had && !other ? had : new TrackNode(this.sr);
      this.dormant = !this.mayPlay(spec.num);
      node.apply(spec, this);
      this.dormant = false;
      node.audible = !soloed || soloed.has(spec.id);
      this.buildInstruments(node, spec, false);
      const chain = chainKey(node.midiFx);
      const roads = new Map<MidiFxSlot, string>();
      for (const s of node.midiFx) if (!s.bypass) roads.set(s, roadTo(node.midiFx, s));
      node.midiFx = spec.midiFx.flatMap((s): MidiFxSlot[] => {
        const json = JSON.stringify(s.params);
        const old = node.midiFx.find((x) => x.id === s.id && x.type === s.type);
        if (old) {
          if (old.json !== json) old.fx.setParams(s.params);
          old.json = json;
          // bypassed, it starts afresh when it comes back (its notes are let go below)
          if (s.bypass && !old.bypass) old.fx.reset();
          old.bypass = s.bypass;
          return [old];
        }
        const fx = s.type === 'hosted' ? new HostedMidiEffect(s.id, this) : createMidiEffect(s.type, this.midiHost);
        if (!fx) return [];
        fx.setParams(s.params);
        return [{ id: s.id, type: s.type, bypass: s.bypass, fx, json }];
      });
      // a MIDI effect in or out of the way (added, removed, bypassed): a note's end would now take
      // another road than its start did and miss what it became (a harmony, a transposed note, an
      // arpeggio's step) and that would ring on, so what's sounding is let go. The effects after it have
      // keys down too, whose ends may be lost as well: an arpeggio plays on over them until the keys down
      // on the track now are up, and no longer
      if (chainKey(node.midiFx) !== chain) {
        let stranded = false;
        for (const s of node.midiFx) {
          const road = roads.get(s);
          if (s.bypass || road === undefined || road === roadTo(node.midiFx, s)) continue;
          if (s.fx.strand) {
            s.fx.strand();
            stranded = true;
          } else s.fx.reset();
        }
        if (stranded) {
          node.keysAwaited = new Set(node.keysIn);
          if (!node.keysIn.size) node.strandedGo();
        }
        if (!node.midiFx.length) {
          node.keysIn.clear();
          node.keysAwaited = null;
        }
        for (const i of node.instruments) i?.allNotesOff(false);
        node.hostedLetGo = node.hosted !== null;
      }
      node.spec = spec;
      next.set(spec.num, node);
      order.push(node);
    }
    // tracks that left: silence them
    for (const [num, node] of this.tracks) if (!next.has(num)) for (const i of node.instruments) i?.allNotesOff(true);
    for (const node of this.tracks.values()) if (!order.includes(node)) node.letGo();
    this.tracks = next;
    this.trackOrder = order;
    const buses = this.buses;
    this.buses = g.buses.map((spec) => {
      const strip = this.busById.get(spec.id) ?? new Strip(this.sr);
      this.dormant = !this.mayPlay(spec.num);
      strip.apply(spec, this);
      this.dormant = false;
      strip.audible = true;
      return strip;
    });
    for (const b of buses) if (!this.buses.includes(b)) b.letGo();
    this.busById = new Map(this.buses.map((b) => [b.id, b]));
    this.master.apply(g.master, this);
    this.mixStrips = [...this.trackOrder, ...this.buses];
    this.allStrips = [...this.mixStrips, this.master];
    this.latencyGraph++;
    this.graph = g;
    // (a change to the mix: every strip plays on a while, whatever was changed about it)
    for (const st of this.mixStrips) st.heard = this.tick;
    if (this.scoped && !this.allStrips.includes(this.scoped)) this.scoped = null;
    if (this.split) this.planSplit();
    else this.planKeys(null);
  }
  private graph: GraphSpec | null = null;

  /** The strip whose open plugin window takes readings (`Effect.scope`), if any. */
  private scoped: Strip | null = null;
  /** Rendering ahead: the scoped strip's twin sounded this block (its own readings are the ones shown). */
  private twinScoped = false;

  /** Side chains, as this engine fills them. */
  private keys: KeyEdge[] = [];
  private readonly keyL = new Float32Array(MAX_BLOCK);
  private readonly keyR = new Float32Array(MAX_BLOCK);

  /**
   * The side chains there are, and where each one's sound comes from on this engine: a strip it
   * plays itself, or (rendering ahead) one another engine plays and hands over, or both (the audio
   * thread: the song from a worker, and what's played live on the strip's twin).
   */
  private planKeys(plan: { edges: AheadEdge[][]; owners: number[] } | null): void {
    const sp = this.split;
    const strips = this.allStrips;
    const at = new Map(strips.map((s, i) => [s.id, i]));
    const keys: KeyEdge[] = [];
    strips.forEach((dst, to) => {
      let index = 0;
      for (const ins of dst.inserts) {
        const key = ins.key;
        if (!key) continue;
        const nth = index++;
        // (a track or a bus: nothing listens to the master, which everything feeds)
        const i = at.get(key.source);
        const src = i !== undefined && i !== to && i < strips.length - 1 ? (strips[i] as Strip) : null;
        let slot = -1;
        let local = src !== null;
        if (sp && plan && src && i !== undefined) {
          const needs = dst.role !== ROLE_NONE;
          const owner = plan.owners[i] ?? -1;
          const e = (plan.edges[i] ?? []).find((x) => x.kind === 3 && x.to === to && x.index === nth);
          local = needs && src.role !== ROLE_NONE;
          if (needs && e && owner >= 0 && owner !== sp.self && e.slot >= 0 && e.slot < sp.link.edges) slot = e.slot;
        }
        if (!src) {
          key.l.fill(0);
          key.r.fill(0);
        }
        keys.push({ key, ins, dst, src, local, slot });
      }
    });
    this.keys = keys;
    // (how long each waits is worked out with the mix's other delays)
    this.latencyKeyGraph = -1;
  }

  /**
   * The end of a block: every side chain takes what its strip played in it, before the fader (a
   * muted strip still plays its side chains; one resting, or not in the mix, plays silence). It is
   * heard from the next block on, by every engine alike: a bounce, the studio's one audio thread,
   * and its worker threads give the same numbers.
   */
  private keyPass(n: number): void {
    const sp = this.split;
    const { keyL, keyR } = this;
    for (const k of this.keys) {
      const { key, src } = k;
      if (!src) continue;
      let got = false;
      if (k.local && src.fresh) {
        const { preL, preR } = src;
        for (let i = 0; i < n; i++) {
          keyL[i] = preL[i] as number;
          keyR[i] = preR[i] as number;
        }
        got = true;
      }
      if (k.slot >= 0 && sp) {
        const link = sp.link;
        const b = sp.block;
        // (a worker waits for the strip's player to have this block out; the audio thread plays a
        // block only once every worker has)
        if (sp.self >= 0 && link.progress(src.num) <= b) {
          const t0 = this.clock ? this.clock() : 0;
          link.await(src.num, b + 1);
          if (this.clock) this.waited += this.clock() - t0;
        }
        if (link.i32[link.silentAt(b, k.slot)] !== 1) {
          const f = link.f32;
          const o = link.signalAt(b, k.slot);
          if (got) {
            for (let i = 0; i < n; i++) {
              keyL[i] = (keyL[i] as number) + (f[o + i] as number);
              keyR[i] = (keyR[i] as number) + (f[o + AHEAD_BLOCK + i] as number);
            }
          } else {
            for (let i = 0; i < n; i++) {
              keyL[i] = f[o + i] as number;
              keyR[i] = f[o + AHEAD_BLOCK + i] as number;
            }
            got = true;
          }
        }
      }
      if (!got) {
        keyL.fill(0, 0, n);
        keyR.fill(0, 0, n);
      }
      let l = keyL;
      let r = keyR;
      if (key.comp.delay) {
        key.comp.run(keyL, keyR, n);
        l = key.comp.l;
        r = key.comp.r;
      }
      const { l: kl, r: kr } = key;
      for (let i = 0; i < n; i++) {
        kl[i] = l[i] as number;
        kr[i] = r[i] as number;
      }
    }
    // (what a render keeps apart, before every strip's played-this-block is let go)
    if (this.taps.size) this.takeTaps(n);
    for (const s of this.allStrips) s.fresh = false;
  }

  /**
   * Strips whose sound before their fader a render keeps apart (by id: a freeze's installed plugin's
   * other outputs, each into a bus of its own): what each played in the last block, silence where it
   * didn't play.
   */
  private taps = new Map<string, { l: Float32Array; r: Float32Array }>();
  tap(ids: readonly string[]): void {
    this.taps = new Map(ids.map((id) => [id, { l: new Float32Array(MAX_BLOCK), r: new Float32Array(MAX_BLOCK) }]));
  }
  tapped(id: string): { l: Float32Array; r: Float32Array } | undefined {
    return this.taps.get(id);
  }
  private takeTaps(n: number): void {
    for (const [id, t] of this.taps) {
      const s = this.busById.get(id) ?? this.allStrips.find((x) => x.id === id);
      // (played this block: one resting plays silence, whatever it held before)
      if (s?.fresh && !s.resting) {
        t.l.set(s.preL.subarray(0, n));
        t.r.set(s.preR.subarray(0, n));
      } else {
        t.l.fill(0, 0, n);
        t.r.fill(0, 0, n);
      }
    }
  }

  /** The scoped strip's open plugin's readings, into the meters' last floats (none: marked so). */
  private scopeOut(s: Strip, m: Float32Array): void {
    if (m.length < SCOPE_AT + SCOPE_FLOATS) return;
    let scope: Float32Array | undefined;
    for (const ins of s.inserts) {
      if (ins.id !== s.watch) continue;
      if (!ins.bypass) scope = ins.effect.scope;
      break;
    }
    if (!scope) {
      m[SCOPE_AT] = 0;
      return;
    }
    m[SCOPE_AT] = s.watchTag;
    for (const ins of s.inserts) if (ins.id === s.watch) ins.effect.onRead?.();
    const count = Math.min(scope.length, SCOPE_FLOATS - 1);
    for (let i = 0; i < count; i++) m[SCOPE_AT + 1 + i] = scope[i] as number;
  }

  private makeInstrument(spec: InstrumentSpec): Instrument | null {
    switch (spec.kind) {
      case 'synth':
        if (FAT_PRESETS.includes(spec.preset)) return new FatSynth(this.sr, spec.preset, spec.params);
        if (ETHEREAL_PRESETS.includes(spec.preset)) return new EtherealSynth(this.sr, spec.preset, spec.params);
        if (ORGAN_PRESETS.includes(spec.preset)) return new TonewheelOrgan(this.sr, spec.preset, spec.params);
        if (KEYS_PRESETS.includes(spec.preset)) return new ElectricKeys(this.sr, spec.preset, spec.params);
        if (FM_PRESETS.includes(spec.preset)) return new FmSynth(this.sr, spec.preset, spec.params);
        if (FM6_PRESETS.includes(spec.preset)) return new Fm6Synth(this.sr, spec.preset, spec.params);
        if (MORPH_PRESETS.includes(spec.preset)) return new MorphSynth(this.sr, spec.preset, spec.params);
        if (DRONE_PRESETS.includes(spec.preset)) return new DroneSynth(this.sr, spec.preset, spec.params);
        if (MACHINE_PRESETS.includes(spec.preset)) return new DrumMachine(this.sr, spec.preset, spec.params);
        if (WIND_PRESETS.includes(spec.preset)) return new WindSynth(this.sr, spec.preset, spec.params);
        if (PLUCKED_PRESETS.includes(spec.preset)) return new PluckedSynth(this.sr, spec.preset, spec.params);
        if (REED_PRESETS.includes(spec.preset)) return new ReedSynth(this.sr, spec.preset, spec.params);
        if (CHOIR_PRESETS.includes(spec.preset)) return new ChoirSynth(this.sr, spec.preset, spec.params);
        if (STRUCK_PRESETS.includes(spec.preset)) return new StruckSynth(this.sr, spec.preset, spec.params);
        if (PRISM_PRESETS.includes(spec.preset))
          return new PrismSynth(this.sr, spec.preset, spec.params, this.midiHost);
        return new Synth(this.sr, spec.preset, spec.params);
      case 'drums':
        return new DrumSynth(this.sr);
      case 'sampler': {
        const s = this.samplers.get(spec.key);
        if (!s) return null;
        // an instrument that plays through Prism: its zones are the sources' data, its params its patch
        if (s.synth && PRISM_PRESETS.includes(s.synth))
          return new PrismSynth(this.sr, s.synth, { 'patch:blank': 1, ...s.params, ...spec.params }, this.midiHost, s);
        return new Sampler(this.sr, s, spec.params);
      }
      default:
        return null;
    }
  }

  private buildInstruments(node: TrackNode, spec: TrackSpec, force: boolean): void {
    // an installed plugin: one instance in the helper, whichever engine plays the track (ahead.ts
    // has the render thread play it); its node here is a handle on it
    if (spec.instrument.kind === 'hosted') {
      const { key, channel, feed } = spec.instrument;
      for (const i of node.instruments) i?.allNotesOff(false);
      node.instruments = [];
      node.instSpecs = [spec.instrument];
      node.instKey = JSON.stringify([spec.instrument]);
      if (node.hosted?.key !== key) {
        node.hosted = new HostedInstrument(key, channel ?? 0, this);
        node.ahead = false;
      }
      node.hosted.channel = channel ?? 0;
      node.hostedFeed = feed === true;
      // its other outputs: a pair of channels each, filled as it plays, for the buses they go into
      node.hostedOutputs = spec.outputs ?? [];
      const pairs = Math.max(0, ...node.hostedOutputs.map((o) => o.pair));
      if (node.hosted.extra.length !== pairs * 2)
        node.hosted.extra = Array.from({ length: pairs * 2 }, () => new Float32Array(MAX_BLOCK));
      return;
    }
    if (node.hosted) {
      node.hosted.allNotesOff();
      node.hosted = null;
      // (what plays the track now has the song from the playhead)
      if (node.ahead) this.seek(node, this.pos, false, this.landed);
      node.ahead = false;
    }
    const key = JSON.stringify([spec.instrument, spec.articulations]);
    if (!force && key === node.instKey && node.instruments.every((x) => x !== null)) return;
    const specs = [spec.instrument, ...spec.articulations];
    // the same synths (or the same kit) with their knobs turned: each takes its new settings as it
    // plays (made again, its notes and its hall's tail would be cut at every move of a knob)
    if (
      !force &&
      specs.length === node.instSpecs.length &&
      specs.every((s, i) => {
        const was = node.instSpecs[i];
        const inst = node.instruments[i];
        const same =
          (s.kind === 'synth' && was?.kind === 'synth' && s.preset === was.preset) ||
          (s.kind === 'sampler' && was?.kind === 'sampler' && s.key === was.key);
        return same && inst !== null && inst?.update !== undefined;
      })
    ) {
      for (let i = 0; i < specs.length; i++) {
        const s = specs[i] as InstrumentSpec;
        node.instruments[i]?.update?.(s.kind === 'synth' || s.kind === 'sampler' ? s.params : undefined);
      }
      node.instSpecs = specs;
      node.instKey = key;
      return;
    }
    for (const i of node.instruments) i?.allNotesOff(false);
    node.instruments = specs.map((s) => this.makeInstrument(s));
    node.instSpecs = specs;
    node.instKey = key;
  }

  // ---- the song ----

  /** A planned part's voices, made as they're due (a Performance note needs its sample loaded). */
  private partRuntime(plans: PartPlans, hand: DynamicsHand): PartRuntime {
    const sr = this.sr;
    const entries: PartRuntime['entries'] = [];
    if (plans.kind === 'performance') {
      for (const p of plans.notes) {
        entries.push({
          at: p.at,
          // (a studio from before `on` sends none)
          on: p.on ?? p.at,
          length: p.length,
          make: () => {
            const data = this.perfData.get(p.key ?? plans.key)?.get(p.row.sample);
            if (!data) return null;
            const voice = new PlanVoice(p, data, sr);
            voice.hand = hand;
            return voice;
          },
        });
      }
    } else {
      for (const p of plans.glass)
        entries.push({ at: p.at, on: p.on ?? p.at, length: p.n, make: () => new GlassVoice(p, sr) });
      for (const p of plans.lines)
        entries.push({ at: p.at, on: p.on ?? p.at, length: p.n, make: () => new GlassLineVoice(p, sr) });
    }
    entries.sort((a, b) => a.at - b.at);
    const keys = new Set<string>();
    if (plans.kind === 'performance') {
      keys.add(plans.key);
      for (const p of plans.notes) if (p.key) keys.add(p.key);
    }
    let lead = 0;
    for (const e of entries) lead = Math.max(lead, e.on - e.at);
    return { plans, keys, entries, lead, next: 0, begun: [], held: [], voices: [], until: 0 };
  }

  /**
   * A Performance part's sustains lengthened ahead of their notes (seconds of audio copied and
   * measured each: not for the block a note starts in), once its samples are here.
   */
  private prepareLengthened(plans: PartPlans): void {
    if (plans.kind !== 'performance') return;
    prepareLengthened(plans.notes, (sample, key) => this.perfData.get(key ?? plans.key)?.get(sample), this.sr);
  }

  /** The first of a part's entries that starts at a frame or after it. */
  private partFrom(part: PartRuntime, frame: number): number {
    let lo = 0;
    let hi = part.entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((part.entries[mid] as PartEntry).at < frame) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * From a frame: what's due next, and (playing) what should already be sounding, joined late. `was`: the part
   * as it played until now (the same one, or the one these plans take over from): what it had sounding goes
   * on. Where the song has only just been put, none of it did here (that's in the transport's tail), and what
   * is under way fades in, as a recording does.
   */
  private seekPart(part: PartRuntime, frame: number, late: boolean, was: PartRuntime | null = part): void {
    const { unheard } = this;
    part.again = false;
    const before = late && !unheard && was ? { ...was, fading: fadingOf(was.voices) } : null;
    const fading = before?.fading ?? NO_FADES;
    part.voices = fading.filter((f) => f.out);
    part.begun = [];
    part.held = [];
    part.until = frame;
    const next = this.partFrom(part, frame);
    part.next = next;
    if (!late) return;
    // (put right on the cycle's end, the song goes around before it plays: nothing there is heard)
    const c = this.cycle;
    if (unheard && c.on && !c.wrap && c.end > c.start && frame === c.end) return;
    const end = this.cycleEnd(frame);
    for (let i = 0; i < next; i++) {
      const e = part.entries[i] as PartEntry;
      if (e.at + e.length <= frame) continue;
      const rising = fading.find((f) => !f.out && f.start === e.at);
      if (e.on >= end) {
        part.held.push(e);
        // (the cycle ends here only now, and its attack was sounding: let go)
        if (before && this.transportFades && wasPlaying(before, e))
          this.joinLate(part, e, frame, e.at, rising ? Math.max(0, rising.length - rising.at) : 0, undefined, true);
      } else if (!unheard) this.joinLate(part, e, frame, e.at, rising?.at, rising?.length);
      else this.joinLate(part, e, frame, e.at, 0);
    }
    // (and what has begun by then for the cycle's next pass; not begun until now, it fades in)
    if (end < Number.POSITIVE_INFINITY)
      for (const e of this.earlyOnes(part, c.start, frame)) {
        const had = before?.begun.find((b) => b.entry.at === e.at)?.voice;
        const rising = had instanceof FadedVoice && had.fading ? had : null;
        const voice = this.joinLate(part, e, frame, e.at + c.end - c.start, had ? rising?.at : 0, rising?.length);
        part.begun.push({ entry: e, voice });
      }
  }

  /**
   * A planned note that started before a frame (at `at`), sounding from there on (`fade`: fading in, or `out`,
   * from so far into it, over `length` frames). Where the song has just been put, one written right there or a
   * moment later keeps its onset: it has faded in by then, over at least just long enough not to click. (Anywhere
   * else the same note can be fading out from before, and the two add up to it over the same length.)
   */
  private joinLate(
    part: PartRuntime,
    e: PartEntry,
    frame: number,
    at: number,
    fade?: number,
    length?: number,
    out = false,
  ): Sounding | null {
    if (at + e.length <= frame) return null;
    const made = e.make();
    if (!made) return null;
    made.skip(frame - at);
    if (fade === 0 && !out && length === undefined && this.elsewhere) {
      const ahead = at + e.on - e.at - frame;
      if (ahead >= -1 && ahead < this.transportFade) length = Math.max(DECLICK, Math.round(ahead));
    }
    const v = fade !== undefined && this.transportFades ? this.faded(made, at, fade, out, length) : made;
    part.voices.push(v);
    return v;
  }

  /**
   * Playing from a frame, where the song goes around: a planned note written there or later isn't in this
   * pass, however early its attack (the frames of both are rounded, each its own way: one apart is the
   * same place). Nowhere: Infinity. Standing right on its end, it goes around next. An export's loop has its
   * plans laid out already (wrapPlans).
   */
  private cycleEnd(frame: number): number {
    const c = this.cycle;
    return c.on && !c.wrap && c.end > c.start && frame <= c.end ? c.end - 1 : Number.POSITIVE_INFINITY;
  }

  /**
   * The notes on the cycle's start whose attack begins before it, that haven't begun for the next pass,
   * where theirs begins in the frames given: at the end of this pass, as if the start came right after the
   * end. The same list each time (NO_ENTRIES: none), good until the next call.
   */
  private earlyOnes(part: PartRuntime, from: number, to: number): readonly PartEntry[] {
    const { start, end } = this.cycle;
    if (to <= end - part.lead - 1) return NO_ENTRIES;
    const found = this.earlyFound;
    found.length = 0;
    for (let i = this.partFrom(part, start) - 1; i >= 0; i--) {
      const e = part.entries[i] as PartEntry;
      if (e.at < start - part.lead - 1) break;
      const at = e.at + end - start;
      // (in a cycle shorter than an attack, the notes past its end begin before its start too)
      if (e.on < start - 1 || e.on >= end - 1 || at < from || at >= to) continue;
      let begun = false;
      for (const b of part.begun) if (b.entry === e) begun = true;
      if (!begun) found.push(e);
    }
    return found;
  }
  private readonly earlyFound: PartEntry[] = [];

  /**
   * The cycle has moved, or is off: what had begun for its next pass isn't coming around there. It fades
   * out, as at a stop, and begins again where it's due now.
   */
  private letGoBegun(part: PartRuntime): void {
    for (const { entry, voice } of part.begun) {
      const i = voice ? part.voices.indexOf(voice) : -1;
      if (i < 0) continue;
      if (this.transportFades) part.voices[i] = this.faded(voice as Sounding, entry.at, 0, true);
      else part.voices.splice(i, 1);
    }
    part.begun = [];
  }
  private faded(voice: Sounding, start: number, at: number, out: boolean, length = this.transportFade): Sounding {
    // (one still fading in can be let go of: a fade inside another, each with its own scratch)
    return out
      ? new FadedVoice(voice, start, at, length, out, this.goneL, this.goneR)
      : new FadedVoice(voice, start, at, length, out, this.fadeL, this.fadeR);
  }
  private readonly fadeL = new Float32Array(MAX_BLOCK);
  private readonly fadeR = new Float32Array(MAX_BLOCK);
  private readonly goneL = new Float32Array(MAX_BLOCK);
  private readonly goneR = new Float32Array(MAX_BLOCK);

  /** A planned part over this block: what's sounding plays on; what's due starts at its frame. */
  private playPart(t: TrackNode, part: PartRuntime): void {
    for (let s = 0; s < this.spanCount; s++) {
      const out = this.spans[s * 3] as number;
      const song = this.spans[s * 3 + 1] as number;
      const count = this.spans[s * 3 + 2] as number;
      // around a cycle's jump, the part goes on from its start (what's sounding rings on)
      if (song !== part.until) {
        const keep = part.voices;
        // (a note there whose attack begins before it has begun by now, at the end of the pass before: or
        // the song wasn't there to begin it)
        const around = song === this.cycle.start && this.cycleEnd(song) < Number.POSITIVE_INFINITY;
        const early = around ? this.earlyOnes(part, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY) : NO_ENTRIES;
        this.seekPart(part, song, false);
        part.voices = keep;
        for (const e of early) this.joinLate(part, e, song, e.at, 0);
      }
      part.until = song + count;
      const cycleEnd = this.cycleEnd(song);
      if (part.held.length) {
        const { held } = part;
        part.held = [];
        // (the cycle has changed: they are in this pass after all)
        for (const e of held)
          if (e.on >= cycleEnd) part.held.push(e);
          else this.joinLate(part, e, song, e.at, 0);
      }
      t.heardVoices = part.voices;
      for (const v of part.voices) v.play(t.l, t.r, out, count);
      while (part.next < part.entries.length) {
        const e = part.entries[part.next] as PartEntry;
        if (e.at >= song + count) break;
        part.next++;
        if (e.at + e.length <= song) continue;
        if (e.on >= cycleEnd) {
          part.held.push(e);
          continue;
        }
        const v = e.make();
        if (!v) continue;
        if (e.at < song) {
          v.skip(song - e.at);
          v.play(t.l, t.r, out, count);
        } else v.play(t.l, t.r, out + (e.at - song), count - (e.at - song));
        part.voices.push(v);
      }
      if (cycleEnd < Number.POSITIVE_INFINITY)
        for (const e of this.earlyOnes(part, song, song + count)) {
          const voice = e.make();
          part.begun.push({ entry: e, voice });
          if (!voice) continue;
          const at = e.at + this.cycle.end - this.cycle.start - song;
          voice.play(t.l, t.r, out + at, count - at);
          part.voices.push(voice);
        }
      // the voices that have finished, out (in place: nothing new to collect)
      const voices = part.voices;
      let kept = 0;
      for (const v of voices) if (!v.done) voices[kept++] = v;
      voices.length = kept;
    }
  }

  /**
   * The track's place in its events from a frame (and its planned part's, unless `part` is false).
   * `landed`: the song has been put there, so from what is there but for the rounding.
   */
  private seek(t: TrackNode, frame: number, part = true, landed = false): void {
    // (in a count-in the song is before its start, and the part waits at it)
    if (t.part && part && this.playsSong(t)) this.seekPart(t.part, Math.max(0, frame), this.playing);
    if (landed) frame -= NEAREST;
    const ev = t.seq;
    let lo = 0;
    let hi = ev.length / EVENT_SIZE;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((ev[mid * EVENT_SIZE] as number) < frame) lo = mid + 1;
      else hi = mid;
    }
    t.cursor = lo;
  }

  private endSeqNotes(t: TrackNode, offset: number): void {
    this.endSeqKeys(t, offset);
    // controllers back to rest so a jump never leaves the pedal down
    t.events.push(offset, EV_CC, 64, 0);
    t.events.push(offset, EV_BEND, 0, 0);
  }

  /** The next track whose controllers' way back around the cycle may not be worked out yet, in trackOrder. */
  private lanesDue = 0;

  /** Works out on, a little each block, what the tracks this engine plays go back to: it's there as the cycle turns. */
  private lanesSoon(): void {
    const c = this.cycle;
    let room = LANES_A_BLOCK;
    for (; this.lanesDue < this.trackOrder.length; this.lanesDue++) {
      const t = this.trackOrder[this.lanesDue] as TrackNode;
      if (!c.on || !(this.playsSong(t) || t.ahead || (t.hosted && t.hosted.lead > 0))) continue;
      room = this.lanesAround(t, c).read(room);
      if (!t.back.done) return;
    }
  }

  private lanesAround(t: TrackNode, c: { start: number; end: number; wrap: boolean }): LanesBack {
    // (a value that rounds to the cycle's end has been sent in it, unlike a note: `gather`)
    return t.back.set(t.seq, c.end, c.start - NEAREST, c.end, c.wrap, t.hosted !== null);
  }

  /** The song goes around the cycle: a track's controllers are as they're written at its start. */
  private lanesBack(t: TrackNode, c: { start: number; end: number; wrap: boolean }, offset: number): void {
    this.sendLanes(t, this.lanesAround(t, c), offset);
  }

  private sendLanes(t: TrackNode, back: LanesBack, offset: number): void {
    // (all of it, where the cycle was only just set)
    back.read();
    const { list } = back;
    for (let i = 0; i < list.length; i += 3)
      t.events.push(offset, list[i] as number, list[i + 1] as number, list[i + 2] as number);
  }

  /** The ends of the notes the song holds on a track. */
  private endSeqKeys(t: TrackNode, offset: number): void {
    const held = t.seqHeld;
    for (let art = 0; art < held.length; art++) {
      const keys = held[art];
      if (!keys) continue;
      for (const key of keys) t.events.push(offset, EV_OFF, key, 0, art);
      keys.clear();
    }
  }

  /**
   * An edit as the song plays (`was`: the track's events before it, `from`: the frame it has played
   * them up to): a note the song holds that the new events don't have sounding there (deleted, moved,
   * shortened, on another key, its region muted) ends now, as its own end isn't coming. One they do
   * have there plays on to wherever it now ends. The pedal comes up the same way.
   */
  private endGone(t: TrackNode, was: Float64Array, from: number): void {
    const ev = t.seq;
    const held = t.seqHeld;
    const sounding = this.soundingAt;
    let any = false;
    for (let art = 0; art < held.length; art++) {
      const keys = held[art];
      if (!keys) continue;
      for (const key of keys) sounding[art * 128 + key] = 0;
      if (keys.size) any = true;
    }
    if (any) {
      // the notes sounding there, by key: the ends still to come, less those of notes still to start
      // (counted, as notes on one key may overlap; an end before there isn't coming: gather)
      for (let i = t.cursor * EVENT_SIZE; i < ev.length; i += EVENT_SIZE) {
        const kind = ev[i + 1] as number;
        if (kind !== EV_ON && kind !== EV_OFF) continue;
        if (kind === EV_OFF && (ev[i] as number) < from) continue;
        const at = (ev[i + 4] as number) * 128 + (ev[i + 2] as number);
        sounding[at] = (sounding[at] as number) + (kind === EV_OFF ? 1 : -1);
      }
      for (let art = 0; art < held.length; art++) {
        const keys = held[art];
        if (!keys) continue;
        for (const key of keys) {
          if ((sounding[art * 128 + key] as number) > 0) continue;
          t.events.push(0, EV_OFF, key, 0, art);
          keys.delete(key);
        }
      }
    }
    if (pedalAt(was, from) >= 64 && pedalAt(ev, from) < 64) t.events.push(0, EV_CC, 64, 0);
  }

  /**
   * The song's events between two frames, at block offsets from `base`. `landed`: the song has been put at
   * `from`, so with what is there but for the rounding (no note's end: none is sounding). `turns`: `to` is
   * the cycle's end, so of what is there but for the rounding, either way, with the notes' ends and without the
   * notes, which stay to come, should the song go on from there after all (a controller goes by its frame).
   */
  private gather(t: TrackNode, from: number, to: number, base: number, landed = false, turns = false): void {
    const ev = t.seq;
    const count = ev.length / EVENT_SIZE;
    const first = landed ? from - NEAREST : from;
    const last = turns ? to - NEAREST : to;
    const past = turns ? to + NEAREST : to;
    let left = -1;
    while (t.cursor < count) {
      const i = t.cursor * EVENT_SIZE;
      const frame = ev[i] as number;
      if (frame >= past) break;
      const kind = ev[i + 1] as number;
      const a = ev[i + 2] as number;
      const b = ev[i + 3] as number;
      const art = ev[i + 4] as number;
      if (frame >= last && kind !== EV_OFF && (kind === EV_ON || frame >= to)) {
        if (left < 0) left = t.cursor;
        t.cursor++;
        continue;
      }
      t.cursor++;
      if (frame < from && (frame < first || kind === EV_OFF)) continue;
      const note = kind === EV_ON || kind === EV_OFF;
      if (kind === EV_ON) {
        const keys = t.seqHeld[art];
        if (keys) keys.add(a);
        else t.seqHeld[art] = new Set([a]);
      } else if (kind === EV_OFF) t.seqHeld[art]?.delete(a);
      const at = Math.max(0, Math.min(to - from - 1, Math.floor(frame - from)));
      t.events.push(base + at, kind, a, b, note ? art : 0);
    }
    if (left >= 0) t.cursor = left;
  }

  /** A live MIDI message (its bytes packed in a word), to its track's events for this block. */
  private pushLive(word: number, num: number): void {
    const t = this.tracks.get(num);
    if (!t) return;
    const status = word & 0xff;
    const d1 = (word >> 8) & 0x7f;
    const d2 = (word >> 16) & 0x7f;
    const kind = status & 0xf0;
    if (kind === 0x90 && d2 > 0) {
      t.liveArtOf[d1] = t.liveArt;
      t.events.push(0, EV_ON, d1, d2, t.liveArt);
    } else if (kind === 0x80 || kind === 0x90) t.events.push(0, EV_OFF, d1, 0, t.liveArtOf[d1] as number);
    else if (kind === 0xb0) t.events.push(0, EV_CC, d1, d2);
    else if (kind === 0xe0) t.events.push(0, EV_BEND, ((d2 << 7) | d1) - 8192, 0);
    else if (kind === 0xd0) t.events.push(0, EV_PRESSURE, d1, 0);
  }

  private readLive(): void {
    const ring = this.ring;
    if (ring) {
      let read = Atomics.load(ring, 1);
      const write = Atomics.load(ring, 0);
      while (read !== write) {
        const i = RING_HEADER + read * EVENT_INTS;
        this.pushLive(ring[i] as number, ring[i + 1] as number);
        read = (read + 1) % RING_EVENTS;
      }
      Atomics.store(ring, 1, read);
    }
    const q = this.liveQueue;
    // a worker plays no live notes: the audio thread does, at once
    if (this.split && this.split.self >= 0) q.length = 0;
    for (let i = 0; i + 3 < q.length; i += 4) {
      this.pushLive(
        ((q[i] as number) & 0xff) | (((q[i + 1] as number) & 0x7f) << 8) | (((q[i + 2] as number) & 0x7f) << 16),
        q[i + 3] as number,
      );
    }
    q.length = 0;
  }

  private dispatch(inst: Instrument, kind: number, a: number, b: number): void {
    switch (kind) {
      case EV_ON:
        inst.noteOn(a, b);
        break;
      case EV_OFF:
        inst.noteOff(a);
        break;
      case EV_CC:
        inst.cc(a, b);
        break;
      case EV_BEND:
        inst.pitchBend(a);
        break;
      case EV_PRESSURE:
        inst.pressure(a);
        break;
    }
  }

  // ---- audio tracks ----

  private beginCapture(t: TrackNode): void {
    this.finishCapture(t);
    // a worker hears no input: the audio thread records
    if (this.split && this.split.self >= 0) return;
    const stereo = t.input?.channels === 2;
    t.capture = {
      take: ++this.takes,
      frame: -1,
      left: new Float32Array(this.sr),
      right: stereo ? new Float32Array(this.sr) : null,
      fill: 0,
      done: false,
    };
  }

  private flushCapture(t: TrackNode, last: boolean): void {
    const c = t.capture;
    if (!c) return;
    const channels = [c.left.slice(0, c.fill), ...(c.right ? [c.right.slice(0, c.fill)] : [])];
    this.post(
      { type: 'recorded', num: t.num, take: c.take, frame: c.frame, channels, last },
      channels.map((x) => x.buffer as ArrayBuffer),
    );
    c.frame = c.frame < 0 ? -1 : c.frame + c.fill;
    c.fill = 0;
  }

  private finishCapture(t: TrackNode): void {
    if (!t.capture) return;
    this.flushCapture(t, true);
    t.capture = null;
  }

  /** The input this track listens to, for this block, in inA and inB (false when nothing is plugged in). */
  private inputOf(t: TrackNode, input: Float32Array[] | undefined): boolean {
    const spec = t.input;
    if (!spec || !input?.length) return false;
    const a = input[spec.input] ?? (input[0] as Float32Array);
    this.inA = a;
    this.inB = spec.channels === 2 ? (input[spec.input + 1] ?? a) : a;
    return true;
  }
  private inA: Float32Array = new Float32Array(0);
  private inB: Float32Array = new Float32Array(0);

  private record(t: TrackNode, srcL: Float32Array, srcR: Float32Array, n: number): void {
    const c = t.capture;
    if (!c || c.done || !this.playing || this.spanCount === 0) return;
    // the first span only: a cycle jump ends the take (it plays back from where it began)
    const from = this.spans[0] as number;
    const song = this.spans[1] as number;
    const count = Math.min(this.spans[2] as number, n - from);
    if (c.frame < 0) c.frame = song;
    for (let i = 0; i < count; i++) {
      c.left[c.fill] = srcL[from + i] as number;
      if (c.right) c.right[c.fill] = srcR[from + i] as number;
      if (++c.fill === c.left.length) this.flushCapture(t, false);
    }
    if (this.spanCount > 1) {
      c.done = true;
      this.finishCapture(t);
    }
  }

  /** The track's audio regions over this block (through a crossfade, its clips before and after it). */
  private playClips(t: TrackNode): void {
    let old = t.oldClips;
    if (old && this.blockFrame - t.fadeStart >= t.fadeLength) {
      old = null;
      t.oldClips = null;
      if (t.nextClips) {
        this.swapClips(t, t.nextClips, t.nextFade, this.blockFrame, this.spans[1] as number);
        t.nextClips = null;
        old = t.oldClips;
      }
    }
    t.heardClips = t.clips;
    if (!old) {
      this.playClipList(t, t.clips, false, 0);
      return;
    }
    this.playClipList(t, t.clips, false, 1);
    this.playClipList(t, old, true, -1);
  }

  /**
   * The song jumps (from the song frame `from`, `out` frames into this block): played live, what each
   * track last played goes on from there, fading out over the transport's fade (`voices`: its
   * planned part's voices too, which a stop or a locate lets go of; around a cycle they ring on).
   * One under way gives way to it. A stop or a locate also ends a clips crossfade there and then
   * (clips that came for one are played at once): what played fades out anyway, from where it was,
   * and a version of the song played from a new place (an A/B's next pass) starts there as it is.
   * A second one before a block has played from the first leaves the fade to what was heard before both.
   */
  private jumped(from: number, out: number, voices: boolean): void {
    if (!this.transportFades) return;
    const again = voices && this.unheard;
    if (!again) {
      this.endTail();
      this.tailSong = from;
      this.tailLeft = this.transportFade;
      this.tailOut = out;
    }
    for (const t of this.trackOrder) {
      if (!this.playsSong(t)) continue;
      if (!again) {
        t.tailClips = t.heardClips;
        t.tailCursor = 0;
        t.tailFrom = Number.NEGATIVE_INFINITY;
        if (voices) t.tailVoices = t.heardVoices;
      }
      if (!voices) continue;
      t.oldClips = null;
      if (t.nextClips) {
        this.swapClips(t, t.nextClips, 0, this.frames, from);
        t.nextClips = null;
      }
    }
  }

  /** Whether the song has been put where it is (Play, a locate) since the last block: nothing from there has been heard yet. */
  private unheard = false;
  /** And it's another place in the music than it was at (a new tempo moves only the frame), until that block has played. */
  private elsewhere = false;

  /** Played live, the song lands on the song frame `at` at the engine's frame `frame`: a recording under way there fades in. */
  private entered(at: number, frame: number): void {
    if (!this.transportFades) return;
    this.enterSong = at;
    this.enterEnd = frame + this.transportFade;
  }

  /** The transport's tail, let go of. */
  private endTail(): void {
    this.tailLeft = 0;
    for (const t of this.trackOrder) {
      t.tailClips = null;
      t.tailVoices = NO_VOICES;
    }
  }

  /**
   * A track's transport tail over this block: its clips from the song frame the tail has got to, and
   * its planned voices, fading out together from the frame the tail starts at in this block.
   */
  private playTail(t: TrackNode, n: number): void {
    const out = this.tailOut;
    const count = Math.min(n - out, this.tailLeft);
    if (count <= 0) return;
    const clips = t.tailClips;
    if (clips?.length) this.clipSpan(t, clips, 2, out, this.tailSong, count, 0);
    const voices = t.tailVoices;
    if (!voices.length) return;
    const { tailL, tailR } = this;
    tailL.fill(0, 0, count);
    tailR.fill(0, 0, count);
    for (const v of voices) if (!v.done) v.play(tailL, tailR, 0, count);
    const done = this.transportFade - this.tailLeft;
    for (let i = 0; i < count; i++) {
      const g = 1 - (done + i + 1) / this.transportFade;
      t.l[out + i] = (t.l[out + i] as number) + (tailL[i] as number) * g;
      t.r[out + i] = (t.r[out + i] as number) + (tailR[i] as number) * g;
    }
  }

  /**
   * A track's clips become `clips`: at once (`fade` 0), or crossfaded from what it plays over `fade`
   * frames, from the engine's frame `from` (the song's frame `song`) or a little after, where the two
   * agree (agreeAt).
   */
  private swapClips(t: TrackNode, clips: ClipSpec[], fade: number, from: number, song: number): void {
    if (fade > 0) {
      // a crossfade: what it played goes on, fading out, while these fade in (from where they agree)
      t.oldClips = t.clips;
      t.oldCursor = t.clipCursor;
      t.oldFrom = t.clipFrom;
      // (rendering ahead, the audio thread plays no track's clips: the workers read where, every one alike)
      const ahead = this.split !== null && this.split.self < 0;
      t.fadeStart = from + (ahead ? 0 : this.agreeAt(t.clips, clips, Math.max(0, song), fade));
      t.fadeLength = fade;
    } else t.oldClips = null;
    t.clips = clips;
    t.clipCursor = 0;
    t.clipFrom = Number.NEGATIVE_INFINITY;
  }

  /**
   * How many frames after the song frame `at` two lists of a track's clips agree best over a crossfade
   * of `fade` frames (within SWAP_LOOK_S): 0 where they agree enough at once (the same sound there, or
   * silence). Their sound ahead is read (the first channel, at the clips' gains) into the scratch made
   * for it; nothing is made.
   */
  private agreeAt(from: ClipSpec[], to: ClipSpec[], at: number, fade: number): number {
    const x = this.swapFrom;
    const y = this.swapTo;
    const win = Math.min(fade, Math.round(SWAP_READ_S * this.sr));
    const look = x.length - win;
    this.soundOf(from, at, x);
    this.soundOf(to, at, y);
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let i = 0; i < win; i++) {
      const a = x[i] as number;
      const b = y[i] as number;
      xy += a * b;
      xx += a * a;
      yy += b * b;
    }
    let best = 0;
    let most = Number.NEGATIVE_INFINITY;
    for (let d = 0; ; d++) {
      // (silence, or as good as: nothing to dip)
      const agree = xx + yy < 1e-9 * win ? 1 : (2 * xy) / (xx + yy);
      if (agree >= SWAP_AGREE) return d;
      if (agree > most) {
        most = agree;
        best = d;
      }
      if (d >= look) return best;
      const a0 = x[d] as number;
      const b0 = y[d] as number;
      const a1 = x[d + win] as number;
      const b1 = y[d + win] as number;
      xy += a1 * b1 - a0 * b0;
      xx += a1 * a1 - a0 * a0;
      yy += b1 * b1 - b0 * b0;
    }
  }

  /**
   * A clip's gain over its audio as it's held: its own over floats (exactly as ever), and over 16-bit
   * frames that times what one step of theirs is worth (as a sampler's layers fold theirs in).
   */
  private clipGain(clip: ClipSpec): number {
    const scale = this.audioScale.get(clip.key);
    return scale === undefined ? clip.gain : clip.gain * scale;
  }

  /** A list of clips' sound from the song frame `at` on (the first channel, at their gains), into `out`. */
  private soundOf(clips: ClipSpec[], at: number, out: Float32Array): void {
    out.fill(0);
    const end = at + out.length;
    for (let c = 0; c < clips.length; c++) {
      const clip = clips[c] as ClipSpec;
      if (clip.end <= at) continue;
      if (clip.start >= end) break;
      const L = this.audio.get(clip.key)?.[0];
      if (!L) {
        const s = this.streams.get(clip.key);
        if (s) this.streamSound(clip, s, at, end, out);
        continue;
      }
      const gain = this.clipGain(clip);
      const f1 = Math.min(end, clip.end);
      for (let f = Math.max(at, clip.start); f < f1; f++) {
        const i = clip.source + (f - clip.start);
        if (i >= 0 && i < L.length) out[f - at] = (L[i] as number) * gain;
      }
    }
  }

  /** soundOf's read of a clip played from the device's storage: the same frames at the same gain, a page at a time. */
  private streamSound(clip: ClipSpec, s: StreamedClip, at: number, end: number, out: Float32Array): void {
    const pool = this.stream;
    if (!pool) return;
    const gain = this.clipGain(clip);
    // (the frames the recording has: i from 0 to its length)
    const lo = Math.max(at, clip.start, clip.start - clip.source);
    const hi = Math.min(end, clip.end, clip.start - clip.source + s.frames);
    const data = pool.data;
    const pf = s.pageFrames;
    for (let fa = lo; fa < hi; ) {
      const i0 = clip.source + (fa - clip.start);
      const page = Math.floor(i0 / pf);
      const fb = Math.min(hi, fa + ((page + 1) * pf - i0));
      const where = pool.need(s.file, page);
      if (where >= 0) {
        const shift = where - page * pf;
        for (let f = fa; f < fb; f++) out[f - at] = (data[clip.source + (f - clip.start) + shift] as number) * gain;
      } else if (where === -1) pool.missed();
      fa = fb;
    }
  }

  /**
   * One list of a track's clips over this block: its current one, or (`old`) the one it fades out
   * from. `fade`: 1 fading in, -1 fading out, 0 neither.
   */
  private playClipList(t: TrackNode, clips: ClipSpec[], old: boolean, fade: number): void {
    for (let s = 0; s < this.spanCount; s++)
      this.clipSpan(
        t,
        clips,
        old ? 1 : 0,
        this.spans[s * 3] as number,
        this.spans[s * 3 + 1] as number,
        this.spans[s * 3 + 2] as number,
        fade,
      );
  }

  /**
   * A list of a track's clips from the song frame `song`, `count` frames, into the block from `out`.
   * `slot`: whose place in the list it keeps (0 the clips it plays, 1 those a crossfade fades out from,
   * 2 the transport's tail, which fades out); `fade` as playClipList's. The list it plays fades in
   * where the song has landed (entered) on a recording already under way there.
   */
  private clipSpan(
    t: TrackNode,
    clips: ClipSpec[],
    slot: number,
    out: number,
    song: number,
    count: number,
    fade: number,
  ): void {
    const songEnd = song + count;
    // from the first clip not yet past (from the first of all, when the song has gone back)
    const seen = slot === 0 ? t.clipFrom : slot === 1 ? t.oldFrom : t.tailFrom;
    let c = song < seen ? 0 : slot === 0 ? t.clipCursor : slot === 1 ? t.oldCursor : t.tailCursor;
    while (c < clips.length && (clips[c] as ClipSpec).end <= song) c++;
    if (slot === 0) {
      t.clipFrom = song;
      t.clipCursor = c;
    } else if (slot === 1) {
      t.oldFrom = song;
      t.oldCursor = c;
    } else {
      t.tailFrom = song;
      t.tailCursor = c;
    }
    // the transport's: its tail's fade so far (slot 2), and where the song landed (the rest)
    const tailDone = slot === 2 ? this.transportFade - this.tailLeft : 0;
    const entering = slot !== 2 && this.blockFrame + out < this.enterEnd;
    for (let i = c; i < clips.length; i++) {
      const clip = clips[i] as ClipSpec;
      if (clip.start >= songEnd) break;
      if (clip.end <= song) continue;
      const data = this.audio.get(clip.key);
      const L = data?.[0];
      if (!L) {
        const s = this.streams.get(clip.key);
        if (s) this.streamSpan(t, clip, s, slot, out, song, songEnd, fade, tailDone, entering);
        continue;
      }
      const R = data[1] ?? L;
      const f0 = Math.max(song, clip.start);
      const f1 = Math.min(songEnd, clip.end);
      // a ramp where it cuts into its recording (a patch's: where the recording itself would be cut),
      // none where it meets the next piece of the same region
      const whole = clip.base === undefined ? L.length : this.recordingLength(clip.base);
      const from = clip.base === undefined ? clip.source : (clip.at as number);
      const cutIn = !clip.seamIn && from > 0;
      const cutOut = !clip.seamOut && (whole === undefined || from + (clip.end - clip.start) < whole);
      const gain = this.clipGain(clip);
      for (let f = f0; f < f1; f++) {
        const i = clip.source + (f - clip.start);
        if (i < 0 || i >= L.length) continue;
        let g = gain;
        // the region's fades, then a short ramp wherever this piece starts or stops
        const fromStart = f - clip.regionStart;
        const toEnd = clip.regionEnd - f;
        if (fromStart < clip.fadeIn) g *= fromStart / clip.fadeIn;
        if (toEnd < clip.fadeOut) g *= toEnd / clip.fadeOut;
        const a = f - clip.start;
        const b = clip.end - f;
        if (cutIn && a < DECLICK) g *= a / DECLICK;
        if (cutOut && b < DECLICK) g *= b / DECLICK;
        const o = out + (f - song);
        if (fade !== 0) {
          // linear across the crossfade: the new list's share from its first frame on
          // (none of it before the crossfade starts)
          const k = this.blockFrame + o - t.fadeStart + 1;
          const x = k <= 0 ? 0 : k >= t.fadeLength ? 1 : k / t.fadeLength;
          g *= fade > 0 ? x : 1 - x;
        }
        if (slot === 2) g *= 1 - (tailDone + (f - song) + 1) / this.transportFade;
        else if (entering && clip.start < this.enterSong && f >= this.enterSong) {
          // (a recording already under way where the song landed: in over the transport's fade)
          const k = f - this.enterSong + 1;
          if (k < this.transportFade && this.blockFrame + o < this.enterEnd) g *= k / this.transportFade;
        }
        t.l[o] = (t.l[o] as number) + (L[i] as number) * g;
        t.r[o] = (t.r[o] as number) + (R[i] as number) * g;
      }
    }
  }

  /**
   * clipSpan's read of a clip played from the device's storage: the same frames through the same
   * gains, in the same order, a page at a time. A worker waits for a page not there yet; the audio
   * thread made sure of its pages before the block (streamReady), and counts one missing.
   */
  private streamSpan(
    t: TrackNode,
    clip: ClipSpec,
    s: StreamedClip,
    slot: number,
    out: number,
    song: number,
    songEnd: number,
    fade: number,
    tailDone: number,
    entering: boolean,
  ): void {
    const pool = this.stream;
    if (!pool) return;
    // (the frames the recording has: i from 0 to its length)
    const f0 = Math.max(song, clip.start, clip.start - clip.source);
    const f1 = Math.min(songEnd, clip.end, clip.start - clip.source + s.frames);
    if (f1 <= f0) return;
    const whole = clip.base === undefined ? s.frames : this.recordingLength(clip.base);
    const from = clip.base === undefined ? clip.source : (clip.at as number);
    const cutIn = !clip.seamIn && from > 0;
    const cutOut = !clip.seamOut && (whole === undefined || from + (clip.end - clip.start) < whole);
    const gain = this.clipGain(clip);
    const data = pool.data;
    const pf = s.pageFrames;
    for (let fa = f0; fa < f1; ) {
      const i0 = clip.source + (fa - clip.start);
      const page = Math.floor(i0 / pf);
      const fb = Math.min(f1, fa + ((page + 1) * pf - i0));
      const where = pool.need(s.file, page);
      if (where < 0) {
        if (where === -1) pool.missed();
        fa = fb;
        continue;
      }
      // (a page's left channel, then its right: the frame i of the recording is at i + shift)
      const lShift = where - page * pf;
      const rShift = s.channels > 1 ? lShift + pf : lShift;
      for (let f = fa; f < fb; f++) {
        const i = clip.source + (f - clip.start);
        let g = gain;
        const fromStart = f - clip.regionStart;
        const toEnd = clip.regionEnd - f;
        if (fromStart < clip.fadeIn) g *= fromStart / clip.fadeIn;
        if (toEnd < clip.fadeOut) g *= toEnd / clip.fadeOut;
        const a = f - clip.start;
        const b = clip.end - f;
        if (cutIn && a < DECLICK) g *= a / DECLICK;
        if (cutOut && b < DECLICK) g *= b / DECLICK;
        const o = out + (f - song);
        if (fade !== 0) {
          const k = this.blockFrame + o - t.fadeStart + 1;
          const x = k <= 0 ? 0 : k >= t.fadeLength ? 1 : k / t.fadeLength;
          g *= fade > 0 ? x : 1 - x;
        }
        if (slot === 2) g *= 1 - (tailDone + (f - song) + 1) / this.transportFade;
        else if (entering && clip.start < this.enterSong && f >= this.enterSong) {
          const k = f - this.enterSong + 1;
          if (k < this.transportFade && this.blockFrame + o < this.enterEnd) g *= k / this.transportFade;
        }
        t.l[o] = (t.l[o] as number) + (data[i + lShift] as number) * g;
        t.r[o] = (t.r[o] as number) + (data[i + rShift] as number) * g;
      }
      fa = fb;
    }
  }

  /** A recording's length in frames, held or played from the device's storage (undefined: neither). */
  private recordingLength(key: string): number | undefined {
    const held = this.audio.get(key)?.[0];
    return held ? held.length : this.streams.get(key)?.frames;
  }

  /** A key's audio is no longer played from the device's storage: its pages let go of. */
  private unstream(key: string): void {
    const s = this.streams.get(key);
    if (!s) return;
    this.streams.delete(key);
    this.stream?.forget(s.file);
  }

  /**
   * For each page of the clips in `clips` played from the device's storage over the song's frames
   * [from, to): `check`, whether every one is there (each one that isn't asked for), else asked for
   * ahead, until there's no room (false). `ordered`: the clips are in time order, none overlapping
   * the next (a track's), so the first that matters is found by halving.
   */
  private pagesOver(clips: ClipSpec[] | null, from: number, to: number, check: boolean, ordered = true): boolean {
    if (!clips?.length || to <= from) return true;
    const pool = this.stream as StreamPool;
    let c = 0;
    if (ordered) {
      let lo = 0;
      let hi = clips.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((clips[mid] as ClipSpec).end <= from) lo = mid + 1;
        else hi = mid;
      }
      c = lo;
    }
    let ok = true;
    for (; c < clips.length; c++) {
      const clip = clips[c] as ClipSpec;
      if (clip.start >= to) break;
      if (clip.end <= from) continue;
      const s = this.streams.get(clip.key);
      if (!s) continue;
      const i0 = Math.max(0, clip.source + (Math.max(from, clip.start) - clip.start));
      const i1 = Math.min(s.frames, clip.source + (Math.min(to, clip.end) - clip.start));
      if (i1 <= i0) continue;
      const last = Math.floor((i1 - 1) / s.pageFrames);
      for (let p = Math.floor(i0 / s.pageFrames); p <= last; p++) {
        if (!check) {
          if (!pool.fetch(s.file, p)) return false;
        } else if (pool.ready(s.file, p) === -1) ok = false;
      }
    }
    return ok;
  }

  /**
   * Rendering ahead with recordings from the device's storage: the pages ahead of where this engine
   * plays its tracks' clips, asked for nearest first, a step at a time across the tracks, until its
   * share of the slots is full. Ahead of the song as it plays (and where it goes around a cycle,
   * and what the transport's tail plays out); stopped, a little of where it would start.
   */
  private fetchAhead(): void {
    const pool = this.stream;
    this.fetchSoon = false;
    if (!pool || pool.ahead <= 0) return;
    const c = this.cycle;
    const cyc = c.on && c.end > c.start;
    const reach = this.playing ? pool.ahead : Math.ceil(pool.ahead / 4);
    const a0 = this.pos;
    let a1 = a0 + reach;
    let b0 = 0;
    let b1 = 0;
    if (cyc && (!this.playing || (a0 < c.end && a1 > c.end))) {
      b0 = c.start;
      b1 = c.start + (this.playing ? a1 - c.end : reach);
      // (what plays past the cycle's end fades out over the transport's fade, as the start fades in)
      if (this.playing) a1 = c.end + this.transportFade;
    }
    if (this.tailLeft > 0)
      for (const t of this.trackOrder)
        if (this.playsSong(t) && !this.pagesOver(t.tailClips, this.tailSong, this.tailSong + this.tailLeft, false))
          return;
    const span = Math.max(a1 - a0, b1 - b0);
    for (let w = 0; w < span; w += FETCH_STEP) {
      for (const t of this.trackOrder) {
        if (!this.playsSong(t)) continue;
        const x0 = a0 + w;
        const x1 = Math.min(a1, x0 + FETCH_STEP);
        if (
          x1 > x0 &&
          !(
            this.pagesOver(t.clips, x0, x1, false) &&
            this.pagesOver(t.oldClips, x0, x1, false) &&
            this.pagesOver(t.nextClips, x0, x1, false)
          )
        )
          return;
        const y0 = b0 + w;
        const y1 = Math.min(b1, y0 + FETCH_STEP);
        if (y1 > y0 && !(this.pagesOver(t.clips, y0, y1, false) && this.pagesOver(t.nextClips, y0, y1, false))) return;
      }
    }
  }

  /**
   * Rendering ahead, the audio thread: whether the pages the next block plays from the device's
   * storage are there, for tracks it plays itself (one numbered past the workers' room, or where a
   * side chain keeps it). The audio thread never waits: short of one, the block isn't played (the
   * song waits, a stall of the storage's), and what's missing is asked for.
   */
  streamReady(): boolean {
    const pool = this.stream;
    const sp = this.split;
    if (!pool || !this.streams.size || !sp || sp.self >= 0) return true;
    if (!this.playing && this.tailLeft <= 0) return true;
    pool.tick = this.tick + 1;
    const n = AHEAD_BLOCK;
    const c = this.cycle;
    const cyc = this.playing && c.on && c.end > c.start;
    let ok = true;
    for (const t of this.trackOrder) {
      if (t.role !== ROLE_OWN) continue;
      if (this.playing) {
        ok = this.pagesOver(t.clips, this.pos, this.pos + n, true) && ok;
        ok = this.pagesOver(t.oldClips, this.pos, this.pos + n, true) && ok;
        ok = this.pagesOver(t.nextClips, this.pos, this.pos + n, true) && ok;
      }
      if (cyc) {
        ok = this.pagesOver(t.clips, c.start, c.start + n, true) && ok;
        ok = this.pagesOver(t.nextClips, c.start, c.start + n, true) && ok;
        // (what plays on past the end as the cycle goes around)
        if (this.pos + n >= c.end) ok = this.pagesOver(t.clips, c.end, c.end + this.transportFade, true) && ok;
      }
      if (this.tailLeft > 0) ok = this.pagesOver(t.tailClips, this.tailSong, this.tailSong + n, true) && ok;
    }
    return ok;
  }

  /**
   * A track's audition becomes these pieces (null: none): at once, or once a fade under way has ended
   * (a few ms on), so the one fading is never cut short.
   */
  private auditionTo(t: TrackNode, clips: ClipSpec[] | null, follow: boolean): void {
    if (t.auditionOld || t.auditionRising > 0) {
      t.auditionWaiting = true;
      t.auditionNext = clips;
      t.auditionNextFollows = follow;
      return;
    }
    this.startAudition(t, clips, follow);
  }

  /**
   * A track's audition becomes these pieces (null: none), the one sounding fading out from where it
   * is. `follow`: they're the same stretch edited again, and take over from the frame the one sounding
   * has got to, fading in as it fades out (none sounding: from their start). Nothing is made: the
   * pieces are the message's own.
   */
  private startAudition(t: TrackNode, clips: ClipSpec[] | null, follow: boolean): void {
    t.auditionWaiting = false;
    t.auditionNext = null;
    const sounding = t.audition !== null && t.auditionPos < t.auditionEnd;
    if (sounding) {
      t.auditionOld = t.audition;
      t.auditionOldPos = t.auditionPos;
      t.auditionFading = this.auditionFade;
    }
    t.audition = clips;
    t.auditionPos = sounding && follow ? t.auditionOldPos : 0;
    t.auditionRising = sounding && follow ? this.auditionFade : 0;
    t.auditionEnd = 0;
    if (clips)
      for (let i = 0; i < clips.length; i++) t.auditionEnd = Math.max(t.auditionEnd, (clips[i] as ClipSpec).end);
    // pieces from the device's storage: their pages asked for now, to be there by the time it's heard
    const pool = this.stream;
    if (clips && pool && this.streams.size) {
      pool.tick = this.tick;
      this.pagesOver(clips, t.auditionPos, t.auditionPos + pool.ahead, false, false);
    }
  }

  /** A track's audition over this block (and the one it took over from, fading out), whether or not the song plays. */
  private playAudition(t: TrackNode, n: number): void {
    if (t.auditionWaiting && !t.auditionOld && t.auditionRising <= 0)
      this.startAudition(t, t.auditionNext, t.auditionNextFollows);
    // pieces from the device's storage: the block's pages there before it's heard (the audio thread
    // never waits; the audition holds where it is meanwhile), the ones after it asked for
    if (this.stream && this.streams.size && !this.auditionReady(t, n)) return;
    const old = t.auditionOld;
    if (old) {
      const count = Math.min(n, t.auditionFading);
      this.auditionPieces(t, old, t.auditionOldPos, count, t.auditionFading, 0);
      t.auditionOldPos += count;
      t.auditionFading -= count;
      if (t.auditionFading <= 0) t.auditionOld = null;
    }
    const now = t.audition;
    if (now) {
      this.auditionPieces(t, now, t.auditionPos, n, 0, t.auditionRising);
      t.auditionRising = Math.max(0, t.auditionRising - n);
      t.auditionPos += n;
      if (t.auditionPos >= t.auditionEnd) {
        t.audition = null;
        t.auditionRising = 0;
      }
    }
  }

  /** Whether an audition's pages for this block are there (those that aren't, and the ones after, asked for). */
  private auditionReady(t: TrackNode, n: number): boolean {
    const pool = this.stream as StreamPool;
    pool.tick = this.tick;
    let ok = true;
    const old = t.auditionOld;
    if (old) ok = this.pagesOver(old, t.auditionOldPos, t.auditionOldPos + Math.min(n, t.auditionFading), true, false);
    const now = t.audition;
    if (now) {
      ok = this.pagesOver(now, t.auditionPos, t.auditionPos + n, true, false) && ok;
      this.pagesOver(now, t.auditionPos + n, t.auditionPos + n + pool.ahead, false, false);
    }
    return ok;
  }

  /**
   * An audition's pieces from its frame `pos`, `count` frames, into the track's channels: each as a
   * clip plays (its gain, its fades, a ramp where it cuts into its recording, none at a seam).
   * `fading`: the frames left of a fade-out over the audition fade; `rising`: of a fade-in (0: none).
   */
  private auditionPieces(
    t: TrackNode,
    clips: ClipSpec[],
    pos: number,
    count: number,
    fading: number,
    rising: number,
  ): void {
    const fade = this.auditionFade;
    const end = pos + count;
    for (let c = 0; c < clips.length; c++) {
      const clip = clips[c] as ClipSpec;
      if (clip.start >= end) break;
      if (clip.end <= pos) continue;
      const data = this.audio.get(clip.key);
      const L = data?.[0];
      if (!L) {
        const s = this.streams.get(clip.key);
        if (s) this.streamAudition(t, clip, s, pos, end, fading, rising);
        continue;
      }
      const R = data[1] ?? L;
      const whole = clip.base === undefined ? L.length : this.recordingLength(clip.base);
      const from = clip.base === undefined ? clip.source : (clip.at as number);
      const cutIn = !clip.seamIn && from > 0;
      const cutOut = !clip.seamOut && (whole === undefined || from + (clip.end - clip.start) < whole);
      const f1 = Math.min(end, clip.end);
      const gain = this.clipGain(clip);
      for (let f = Math.max(pos, clip.start); f < f1; f++) {
        const i = clip.source + (f - clip.start);
        if (i < 0 || i >= L.length) continue;
        let g = gain;
        const fromStart = f - clip.regionStart;
        const toEnd = clip.regionEnd - f;
        if (fromStart < clip.fadeIn) g *= fromStart / clip.fadeIn;
        if (toEnd < clip.fadeOut) g *= toEnd / clip.fadeOut;
        const a = f - clip.start;
        const b = clip.end - f;
        if (cutIn && a < DECLICK) g *= a / DECLICK;
        if (cutOut && b < DECLICK) g *= b / DECLICK;
        const o = f - pos;
        if (fading > 0) g *= (fading - o) / fade;
        if (rising > o) g *= 1 - (rising - o) / fade;
        t.l[o] = (t.l[o] as number) + (L[i] as number) * g;
        t.r[o] = (t.r[o] as number) + (R[i] as number) * g;
      }
    }
  }

  /** auditionPieces' read of a piece played from the device's storage: the same frames through the same gains, a page at a time. */
  private streamAudition(
    t: TrackNode,
    clip: ClipSpec,
    s: StreamedClip,
    pos: number,
    end: number,
    fading: number,
    rising: number,
  ): void {
    const pool = this.stream;
    if (!pool) return;
    const fade = this.auditionFade;
    const f0 = Math.max(pos, clip.start, clip.start - clip.source);
    const f1 = Math.min(end, clip.end, clip.start - clip.source + s.frames);
    if (f1 <= f0) return;
    const whole = clip.base === undefined ? s.frames : this.recordingLength(clip.base);
    const from = clip.base === undefined ? clip.source : (clip.at as number);
    const cutIn = !clip.seamIn && from > 0;
    const cutOut = !clip.seamOut && (whole === undefined || from + (clip.end - clip.start) < whole);
    const gain = this.clipGain(clip);
    const data = pool.data;
    const pf = s.pageFrames;
    for (let fa = f0; fa < f1; ) {
      const i0 = clip.source + (fa - clip.start);
      const page = Math.floor(i0 / pf);
      const fb = Math.min(f1, fa + ((page + 1) * pf - i0));
      const where = pool.need(s.file, page);
      if (where < 0) {
        if (where === -1) pool.missed();
        fa = fb;
        continue;
      }
      const lShift = where - page * pf;
      const rShift = s.channels > 1 ? lShift + pf : lShift;
      for (let f = fa; f < fb; f++) {
        const i = clip.source + (f - clip.start);
        let g = gain;
        const fromStart = f - clip.regionStart;
        const toEnd = clip.regionEnd - f;
        if (fromStart < clip.fadeIn) g *= fromStart / clip.fadeIn;
        if (toEnd < clip.fadeOut) g *= toEnd / clip.fadeOut;
        const a = f - clip.start;
        const b = clip.end - f;
        if (cutIn && a < DECLICK) g *= a / DECLICK;
        if (cutOut && b < DECLICK) g *= b / DECLICK;
        const o = f - pos;
        if (fading > 0) g *= (fading - o) / fade;
        if (rising > o) g *= 1 - (rising - o) / fade;
        t.l[o] = (t.l[o] as number) + (data[i + lShift] as number) * g;
        t.r[o] = (t.r[o] as number) + (data[i + rShift] as number) * g;
      }
      fa = fb;
    }
  }

  /** A track's notes through its MIDI effects: the list its instruments play this block. */
  private midiThrough(t: TrackNode, n: number, song: boolean): EventList {
    if (t.midiFx.length) t.readKeys();
    let list = t.events;
    let spare = t.work;
    // (before a plugin on a networked host they play the part of the song read for it: gatherAhead)
    const ahead = t.ahead && this.playing && effectsOn(t);
    const frames = ahead ? t.aheadSpan : n;
    if (ahead) {
      this.midiPos = t.aheadFrom;
      this.midiTurns = t.aheadLanded;
    }
    const landed = ahead ? t.aheadFresh : this.blockLanded;
    // (where the song goes around its cycle in the block, or in what was read)
    const turn = ahead ? t.aheadTurn : this.turn;
    for (const slot of t.midiFx) {
      if (slot.bypass) continue;
      spare.clear();
      this.midiLanded = landed;
      if (turn > 0 && slot.fx.follows) this.throughTurn(slot.fx, list, spare, frames, ahead ? t : null, song);
      else slot.fx.process(list, spare, frames, song);
      const tmp = list;
      list = spare;
      spare = tmp;
    }
    if (ahead) {
      this.midiPos = null;
      this.midiTurns = null;
      for (let i = 0; i < list.count; i++) list.offset[i] = blockOffset(list.offset[i] as number, frames, n);
    }
    return list;
  }
  /**
   * An effect that plays along with the song, over a block in which the song goes around its cycle: up to the
   * cycle's end, then from its start, each with what comes in there. `t`: a track whose song is read ahead.
   */
  private throughTurn(
    fx: MidiEffect,
    list: EventList,
    out: EventList,
    frames: number,
    t: TrackNode | null,
    song: boolean,
  ): void {
    const { pieceIn, pieceOut } = this;
    const c = (t ? this.readCycle : null) ?? this.cycle;
    const { midiPos, midiTurns } = this;
    let at = t ? t.aheadFrom : this.pos;
    let end = c.end;
    for (let done = 0; done < frames; ) {
      const to = done + Math.min(frames - done, end - at);
      pieceIn.clear();
      pieceOut.clear();
      for (let i = 0; i < list.count; i++) {
        const o = list.offset[i] as number;
        if (o < done || (o >= to && to < frames)) continue;
        pieceIn.push(o - done, list.kind[i] as number, list.a[i] as number, list.b[i] as number, list.art[i] as number);
      }
      this.midiPos = at;
      this.midiTurns = at + to - done === end;
      if (done > 0) this.midiLanded = true;
      fx.process(pieceIn, pieceOut, to - done, song);
      for (let i = 0; i < pieceOut.count; i++)
        out.push(
          done + (pieceOut.offset[i] as number),
          pieceOut.kind[i] as number,
          pieceOut.a[i] as number,
          pieceOut.b[i] as number,
          pieceOut.art[i] as number,
        );
      done = to;
      at = c.start;
      // (the block goes around once, as the song does in it; a read, as often as it has to)
      if (!t) end = Number.POSITIVE_INFINITY;
    }
    this.midiPos = midiPos;
    this.midiTurns = midiTurns;
  }
  private readonly pieceIn = new EventList();
  private readonly pieceOut = new EventList();
  /** The frames of this block before the song goes around its cycle (0: it doesn't within it). */
  private turn = 0;
  /** Where the song is for the MIDI effects at work (null: at the playhead). */
  private midiPos: number | null = null;
  /** Whether the song has just been put there. */
  private midiLanded = false;
  /** Whether what they play of it ends on the cycle's end (null: as the block does). */
  private midiTurns: boolean | null = null;

  /**
   * Installed plugins playing tracks start their block before any strip plays (each in its own
   * process, beside this thread), and are waited for only where their track mixes. So their time
   * overlaps HO[LO]'s own instruments' instead of adding to it.
   */
  private startHosted(n: number, ownedOnly: boolean): void {
    const b = this.hosted;
    if (!b) return;
    b.setTransport(this.hostedTransport());
    // parts that play another track's plugin: their notes go with that track's, each on its channel
    let feeds: Map<string, { events: EventList; channel: number }[]> | null = null;
    for (const t of this.trackOrder) {
      const h = t.hosted;
      if (!h || !t.hostedFeed || !h.here) continue;
      feeds ??= new Map();
      const list = feeds.get(h.key) ?? [];
      list.push({ events: this.hostedNotes(t, n, true), channel: h.channel });
      feeds.set(h.key, list);
      t.hostedStarted = true;
    }
    for (const t of this.trackOrder) {
      const h = t.hosted;
      if (!h || t.hostedFeed || (ownedOnly && t.role !== ROLE_OWN) || !h.here) continue;
      const list = this.hostedNotes(t, n, true);
      h.start(list, n, feeds?.get(h.key));
      t.hostedStarted = true;
      t.hostedList = list;
    }
  }

  /**
   * What an installed plugin plays this block. It's told of notes alone (the built-in instruments let go of
   * all they sound by themselves): when a MIDI effect before it has come or gone, each note it still holds
   * is ended, before what the block brings.
   */
  private hostedNotes(t: TrackNode, n: number, song: boolean): EventList {
    const list = this.midiThrough(t, n, song);
    const held = t.hostedHeld;
    let ended = 0;
    if (t.hostedLetGo) {
      t.hostedLetGo = false;
      for (const key of held) {
        list.push(-1, EV_OFF, key, 0);
        ended++;
      }
      held.clear();
      for (let i = 0; i < list.count && (list.offset[i] as number) < 0; i++) list.offset[i] = 0;
    }
    for (let i = ended; i < list.count; i++) {
      if (list.kind[i] === EV_ON) held.add(list.a[i] as number);
      else if (list.kind[i] === EV_OFF) held.delete(list.a[i] as number);
    }
    return list;
  }

  /** Where the song is, as plugins see it. */
  private hostedTransport(): HostedTransport {
    const tick = this.tickAt(Math.max(0, this.pos));
    const at = this.meterIndexAt(tick);
    const m = this.meterSpans[at];
    const beatTicks = m?.beatTicks ?? this.beatTicks;
    const barTicks = m?.barTicks ?? this.barTicks;
    const ppq = tick / this.ppq;
    const bar = this.barAt();
    const barBeats = barTicks / this.ppq;
    const loop = this.loopRange();
    return {
      playing: this.playing,
      recording: this.recording,
      frame: Math.max(0, this.pos),
      tempo: 60 / this.beatSeconds(),
      ppq,
      barPpq: ppq - (bar - Math.floor(bar)) * barBeats,
      num: Math.max(1, Math.round(barTicks / beatTicks)),
      den: Math.max(1, Math.round((4 * this.ppq) / beatTicks)),
      cycle: loop !== null,
      cycleStart: loop ? this.tickAt(loop.start) / this.ppq : 0,
      cycleEnd: loop ? this.tickAt(loop.end) / this.ppq : 0,
    };
  }

  private meterIndexAt(tick: number): number {
    let at = 0;
    while (at + 1 < this.meterSpans.length && (this.meterSpans[at + 1] as MeterSpan).tick <= tick) at++;
    return at;
  }

  private renderTrack(t: TrackNode, n: number, input: Float32Array[] | undefined, song = true): void {
    t.clear(n);
    if (t.hosted) {
      // started before the strips played (startHosted), or now: a twin, a block without the pre-pass
      if (!t.hostedStarted && song && !t.hostedFeed) t.hosted.start(this.hostedNotes(t, n, song), n);
      t.hostedStarted = false;
      t.hostedList = null;
      if (!t.hostedFeed) t.hosted.finish(t.l, t.r, n);
    }
    const list = t.hosted ? t.events : (t.through ?? this.midiThrough(t, n, song));
    t.through = null;
    let at = 0;
    const insts = t.instruments;
    for (let e = 0; e <= list.count; e++) {
      const off = e < list.count ? Math.min(n, Math.max(0, list.offset[e] as number)) : n;
      if (off > at) {
        for (const inst of insts) inst?.render(t.l, t.r, at, off);
        at = off;
      }
      if (e === list.count) break;
      const kind = list.kind[e] as number;
      const art = list.art[e] as number;
      if (kind === EV_ON || kind === EV_OFF) {
        const inst = insts[art] ?? insts[0];
        if (inst) this.dispatch(inst, kind, list.a[e] as number, list.b[e] as number);
      } else {
        for (const inst of insts) if (inst) this.dispatch(inst, kind, list.a[e] as number, list.b[e] as number);
      }
    }
    t.events.clear();
    t.work.clear();
    if ((t.clips.length || t.oldClips) && this.playing && song) this.playClips(t);
    else t.heardClips = null;
    if (this.tailLeft > 0 && song && (t.tailClips || t.tailVoices.length)) this.playTail(t, n);
    if (t.audition || t.auditionOld || t.auditionWaiting) this.playAudition(t, n);
    if (t.part && this.playing && song) this.playPart(t, t.part);
    else t.heardVoices = NO_VOICES;
    if (t.input && this.inputOf(t, input)) {
      const { inA, inB } = this;
      if (t.capture) this.record(t, inA, inB, n);
      this.inputLevel(t, inA, inB, n);
      this.monitorInput(t, inA, inB, n);
    } else if (t.input) this.inputLevel(t, null, null, n);
    t.run(n);
  }

  /**
   * Whether a track's input is heard through it now: monitored, and (automatic monitoring, an armed
   * track) not while the song plays back without recording, when its takes are heard instead.
   */
  private hearsInput(spec: InputSpec): boolean {
    if (!spec.monitor) return false;
    return !(spec.auto && spec.record && this.playing && !this.recording);
  }

  /** The input into the track where it's heard, coming in and going out over MONITOR_FADE_S. */
  private monitorInput(t: TrackNode, inA: Float32Array, inB: Float32Array, n: number): void {
    const to = t.input && this.hearsInput(t.input) ? 1 : 0;
    let g = t.monitorGain;
    if (g === 0 && to === 0) return;
    if (g === 1 && to === 1) {
      for (let i = 0; i < n; i++) {
        t.l[i] = (t.l[i] as number) + (inA[i] as number);
        t.r[i] = (t.r[i] as number) + (inB[i] as number);
      }
      return;
    }
    const step = 1 / Math.max(1, MONITOR_FADE_S * this.sr);
    for (let i = 0; i < n; i++) {
      g = to === 1 ? Math.min(1, g + step) : Math.max(0, g - step);
      t.l[i] = (t.l[i] as number) + (inA[i] as number) * g;
      t.r[i] = (t.r[i] as number) + (inB[i] as number) * g;
    }
    t.monitorGain = g;
  }

  /**
   * A track's input as it comes in, heard or not (what a take records), into the meters after the
   * channels': its peaks this block, falling as the meters do. No input this block: falling.
   */
  private inputLevel(t: TrackNode, inA: Float32Array | null, inB: Float32Array | null, n: number): void {
    const m = this.meters ?? this.fallbackMeters;
    const at = INPUT_AT + t.num * INPUT_FLOATS;
    if (t.num >= METER_STRIPS || at + 1 >= m.length) return;
    let pl = 0;
    let pr = 0;
    if (inA && inB)
      for (let i = 0; i < n; i++) {
        const a = Math.abs(inA[i] as number);
        const b = Math.abs(inB[i] as number);
        if (a > pl) pl = a;
        if (b > pr) pr = b;
      }
    m[at] = Math.max(pl, (m[at] as number) * METER_FALL);
    m[at + 1] = Math.max(pr, (m[at + 1] as number) * METER_FALL);
  }

  private clearInputLevel(t: TrackNode): void {
    const m = this.meters ?? this.fallbackMeters;
    const at = INPUT_AT + t.num * INPUT_FLOATS;
    if (t.num >= METER_STRIPS || at + 1 >= m.length) return;
    m[at] = 0;
    m[at + 1] = 0;
  }

  private destOf(s: Strip): Strip {
    return s.output === 'master' || !s.output ? this.master : (this.busById.get(s.output) ?? this.master);
  }

  /**
   * Plugin delay compensation: how far behind the song each strip's sound is when it leaves, and
   * how long each connection waits so that whatever meets in a bus (or the master) meets in time.
   * Buses are taken in the order they're mixed in. In Low Latency Mode nothing waits.
   */
  measureLatency(): number {
    // as it was, while nothing it depends on has changed (the routing, Low Latency Mode, the plugins' delays)
    const strips = this.mixStrips;
    const key = this.latencyKey;
    let same = this.latencyKeyGraph === this.latencyGraph && key.length === strips.length + 2;
    if (same) {
      if (key[strips.length] !== this.master.latency() || key[strips.length + 1] !== (this.lowLatency ? 1 : 0))
        same = false;
      else
        for (let i = 0; i < strips.length; i++)
          if ((strips[i] as Strip).latency() !== key[i]) {
            same = false;
            break;
          }
    }
    if (same) return this.latency;
    if (key.length !== strips.length + 2) this.latencyKey = new Float64Array(strips.length + 2);
    strips.forEach((s, i) => {
      this.latencyKey[i] = s.latency();
    });
    this.latencyKey[strips.length] = this.master.latency();
    this.latencyKey[strips.length + 1] = this.lowLatency ? 1 : 0;
    this.latencyKeyGraph = this.latencyGraph;
    const into = new Map<Strip, number>();
    const arrive = (dest: Strip, at: number) => into.set(dest, Math.max(into.get(dest) ?? 0, at));
    for (const s of strips) {
      s.inLatency = this.lowLatency ? 0 : (into.get(s) ?? 0);
      s.outLatency = (into.get(s) ?? 0) + (this.lowLatency ? 0 : s.latency());
      const dest = this.destOf(s);
      if (dest !== s) arrive(dest, s.outLatency);
      for (const send of [...s.sends, ...s.seatSends]) {
        const bus = this.busById.get(send.bus);
        if (bus && bus !== s) arrive(bus, s.outLatency);
      }
    }
    for (const s of strips) {
      const dest = this.destOf(s);
      s.outComp.set(this.lowLatency || dest === s ? 0 : (into.get(dest) ?? 0) - s.outLatency);
      for (const send of [...s.sends, ...s.seatSends]) {
        const bus = this.busById.get(send.bus);
        send.comp.set(this.lowLatency || !bus || bus === s ? 0 : (into.get(bus) ?? 0) - s.outLatency);
      }
    }
    this.master.inLatency = this.lowLatency ? 0 : (into.get(this.master) ?? 0);
    this.latency = (into.get(this.master) ?? 0) + (this.lowLatency ? 0 : this.master.latency());
    // a side chain waits where the strip it's for is further behind the song than the one it hears
    // (plugins before it that look ahead, or on the way in); one that is itself further behind isn't
    // brought forward
    for (const k of this.keys) {
      let behind = 0;
      if (!this.lowLatency && k.src) {
        let own = into.get(k.dst) ?? 0;
        for (const ins of k.dst.inserts) {
          if (ins === k.ins) break;
          if (!ins.bypass) own += ins.effect.latency ?? 0;
        }
        behind = Math.max(0, own - k.src.outLatency);
      }
      k.key.comp.set(behind);
    }
    return this.latency;
  }

  /** What the delay compensation was last worked out from: the graph, then each strip's delay and Low Latency Mode. */
  private latencyGraph = 0;
  private latencyKeyGraph = -1;
  private latencyKey = new Float64Array(0);

  private route(s: Strip, n: number): void {
    const dest = this.destOf(s);
    if (dest !== s) {
      let l = s.l;
      let r = s.r;
      if (s.outComp.delay) {
        s.outComp.run(l, r, n);
        l = s.outComp.l;
        r = s.outComp.r;
      }
      this.pL = l;
      this.pR = r;
      this.addInto(dest, null, n);
    }
    for (const send of s.sends) {
      const bus = this.busById.get(send.bus);
      if (!bus || bus === s) continue;
      let srcL = send.pre ? s.preL : s.sendL;
      let srcR = send.pre ? s.preR : s.sendR;
      if (send.comp.delay) {
        send.comp.run(srcL, srcR, n);
        srcL = send.comp.l;
        srcR = send.comp.r;
      }
      s.sendGains(send, n, this.gains);
      this.pL = srcL;
      this.pR = srcR;
      this.addInto(bus, this.gains, n);
    }
    for (const seat of s.seatSends) {
      const bus = this.busById.get(seat.bus);
      if (!bus || bus === s) continue;
      let srcL = s.postL;
      let srcR = s.postR;
      if (seat.comp.delay) {
        seat.comp.run(srcL, srcR, n);
        srcL = seat.comp.l;
        srcR = seat.comp.r;
      }
      this.pL = srcL;
      this.pR = srcR;
      this.addInto(bus, seat.gain, n);
    }
    // an installed plugin's other outputs, each into its bus at unity
    if (s instanceof TrackNode && s.hosted && s.hostedOutputs.length) {
      for (const o of s.hostedOutputs) {
        const bus = this.busById.get(o.bus);
        const l = s.hosted.extra[(o.pair - 1) * 2];
        const r = s.hosted.extra[(o.pair - 1) * 2 + 1];
        if (!bus || !l || !r) continue;
        for (let i = 0; i < n; i++) {
          bus.l[i] = (bus.l[i] as number) + (l[i] as number);
          bus.r[i] = (bus.r[i] as number) + (r[i] as number);
        }
      }
    }
  }

  /**
   * Whether a track rests this block (where strips rest): nothing to play (trackBusy), and silent for `hold`
   * blocks. An installed MIDI effect that may play by itself is asked while the song plays, and only what it
   * brings wakes the track (its instrument and its plugins, which cost far more than the asking).
   */
  private trackRests(t: TrackNode, n: number, hold: number): boolean {
    if (this.tick - t.heard < hold || this.trackBusy(t)) return false;
    if (!this.playing || !t.midiFx.some((m) => !m.bypass && m.fx.maybeAlone)) return true;
    // (before an installed instrument it has been: startHosted)
    if (t.hosted) return !t.hostedList?.count;
    const list = this.midiThrough(t, n, true);
    if (!list.count) return true;
    t.through = list;
    return false;
  }

  /**
   * Whether a track has something to play this block: a note or a controller, a voice sounding, a
   * MIDI effect at work, a clip under the playhead, a planned part's note, an input.
   * (Asked before it plays: playing empties its events.)
   */
  private trackBusy(t: TrackNode): boolean {
    if ((t.hosted?.here && !t.hosted.sleeping) || t.hostedInserts) return true;
    if (t.events.count > 0 || t.input || t.capture || t.audition || t.auditionOld || t.auditionWaiting) return true;
    if (this.tailLeft > 0 && (t.tailClips || t.tailVoices.length)) return true;
    for (const inst of t.instruments) if (inst && inst.active > 0) return true;
    for (const m of t.midiFx) if (!m.bypass && m.fx.busy?.()) return true;
    if (!this.playing) return false;
    for (const m of t.midiFx) if (!m.bypass && m.fx.alone) return true;
    return (t.part !== null && this.partAhead(t.part)) || (t.clips.length > 0 && this.clipsAhead(t));
  }

  /**
   * Whether a planned part has something to play this block: a note sounding or starting, or its place
   * to find (the song has jumped). Resting, it's kept up with the song (restStrip), so its next note
   * wakes it in the block it starts in.
   */
  private partAhead(part: PartRuntime): boolean {
    if (part.voices.length > 0 || part.held.length > 0) return true;
    const next = part.entries[part.next];
    let until = part.until;
    for (let s = 0; s < this.spanCount; s++) {
      const song = this.spans[s * 3 + 1] as number;
      if (song !== until) return true;
      until = song + (this.spans[s * 3 + 2] as number);
      if (next && next.at < until) return true;
      if (this.cycleEnd(song) < Number.POSITIVE_INFINITY && this.earlyOnes(part, song, until).length) return true;
    }
    return false;
  }

  /** Whether one of the track's audio regions sounds in this block (playClips' own search, kept for it). */
  private clipsAhead(t: TrackNode): boolean {
    const clips = t.clips;
    for (let s = 0; s < this.spanCount; s++) {
      const song = this.spans[s * 3 + 1] as number;
      const songEnd = song + (this.spans[s * 3 + 2] as number);
      let c = song < t.clipFrom ? 0 : t.clipCursor;
      while (c < clips.length && (clips[c] as ClipSpec).end <= song) c++;
      if (this.spanCount === 1) {
        t.clipFrom = song;
        t.clipCursor = c;
      }
      if (c < clips.length && (clips[c] as ClipSpec).start < songEnd) return true;
    }
    return false;
  }

  /** Whether a bus rests this block: nothing sent to it, and silent for `hold` blocks. */
  private busRests(b: Strip, n: number, hold: number): boolean {
    if (this.tick - b.heard < hold || b.hostedInserts) return false;
    if (b.fed(n)) {
      b.heard = this.tick;
      return false;
    }
    return true;
  }

  /** A resting strip's block: nothing played, its meters falling. */
  private restStrip(s: Strip): void {
    s.resting = true;
    s.gr = 0;
    s.watchGr = 0;
    if (s instanceof TrackNode) {
      s.events.clear();
      s.work.clear();
      // (a planned part has played this far: nothing of it, see partAhead)
      if (s.part && this.playing && this.spanCount) {
        const last = (this.spanCount - 1) * 3;
        s.part.until = (this.spans[last + 1] as number) + (this.spans[last + 2] as number);
      }
    }
    const m = this.meters ?? this.fallbackMeters;
    const at = s.num * METER_FLOATS;
    if (at + 3 >= SCOPE_AT || at + 3 >= m.length) return;
    m[at] = (m[at] as number) * METER_FALL;
    m[at + 1] = (m[at + 1] as number) * METER_FALL;
    m[at + 2] = 0;
    m[at + 3] = 0;
  }

  private meter(s: Strip, n: number): void {
    const m = this.meters ?? this.fallbackMeters;
    if (s === this.scoped) this.scopeOut(s, m);
    const at = s.num * METER_FLOATS;
    if (at + 3 >= SCOPE_AT || at + 3 >= m.length) return;
    let pl = 0;
    let pr = 0;
    const { l, r } = s;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(l[i] as number);
      const b = Math.abs(r[i] as number);
      if (a > pl) pl = a;
      if (b > pr) pr = b;
    }
    m[at] = Math.max(pl, (m[at] as number) * METER_FALL);
    m[at + 1] = Math.max(pr, (m[at + 1] as number) * METER_FALL);
    m[at + 2] = s.gr;
    m[at + 3] = s.watchGr;
  }

  /** The first beat at or after a tick, and whether it starts a bar: by the meter there (a count-in by the first). */
  private nextBeat(tick: number): [number, boolean] {
    let at = 0;
    while (at + 1 < this.meterSpans.length && (this.meterSpans[at + 1] as MeterSpan).tick <= tick) at++;
    const m = this.meterSpans[at] ?? { tick: 0, beatTicks: this.beatTicks, barTicks: this.barTicks };
    const from = tick < m.tick ? 0 : m.tick;
    let beat = from + Math.ceil((tick - from) / m.beatTicks - 1e-9) * m.beatTicks;
    const next = this.meterSpans[at + 1];
    // a meter that starts before the next beat would have come: its first beat is where it starts
    if (next && beat > next.tick) beat = next.tick;
    const start = next && beat === next.tick ? next.tick : from;
    const bar = next && beat === next.tick ? next.barTicks : m.barTicks;
    return [beat, Math.round(beat - start) % bar === 0];
  }

  /**
   * Clicks on the beats (an accent on each bar), in the metronome's sound; during a count-in they play
   * whatever the metronome says.
   */
  private clicks(out0: Float32Array, out1: Float32Array, n: number): void {
    let startAt = -1;
    let accent = false;
    if (this.playing && (this.metronome || this.pos < this.countInTo)) {
      // each beat clicks in the block its frame (rounded) lands in, or at once where playing has just
      // started a frame past it
      const from = Math.min(this.clickFrom, this.pos);
      const [beat, bar] = this.nextBeat(this.tickAtSigned(from - 0.5));
      const frame = Math.round(this.frameAtSigned(beat));
      if (frame < this.pos + n && (this.metronome || frame < this.countInTo)) {
        startAt = Math.max(0, frame - this.pos);
        accent = bar;
      }
    }
    this.clickFrom = this.pos + n;
    const click = this.click;
    if (startAt < 0 && !click.active) return;
    const gain = this.clickLevel * 0.5;
    for (let i = 0; i < n; i++) {
      if (i === startAt) click.start(this.clickSound, accent);
      if (!click.active) continue;
      const y = click.next() * gain;
      out0[i] = (out0[i] as number) + y;
      out1[i] = (out1[i] as number) + y;
    }
  }

  /**
   * One block of the mix into two channels: `input` is the audio input (for audio tracks), and
   * `contextFrame` the audio clock's frame at the block's start (the studio reads where the playhead
   * was heard from it).
   */
  process(out0: Float32Array, out1: Float32Array, input: Float32Array[] | undefined, contextFrame: number): void {
    const n = Math.min(out0.length, MAX_BLOCK);
    this.contextFrame = contextFrame;
    if (this.failed) {
      this.handSilence();
      return;
    }
    const t0 = this.clock ? this.clock() : 0;
    try {
      this.block(out0, out1, n, input);
    } catch (err) {
      this.failed = true;
      this.post({ type: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
      this.handSilence();
    }
    if (this.clock) this.measure(this.clock() - t0, n);
  }
  private contextFrame = 0;

  /**
   * The audio thread's clock (milliseconds), when it has one: then the engine times every block
   * against the time it has (its frames at the rate). A renderer leaves it unset and pays nothing.
   */
  clock: (() => number) | null = null;
  /** Whether that clock resolves well under a block (else only its averages mean anything). */
  fineClock = false;
  private load = 0;
  private loadPeak = 0;
  private overloads = 0;

  /** Frames a block has to be rendered in, when it isn't the block itself (HO[LO] Engine: the device's period). */
  budgetFrames: number | null = null;

  private measure(ms: number, n: number): void {
    const budget = ((this.budgetFrames ?? n) / this.sr) * 1000;
    const share = ms / budget;
    // about half a second to settle; the peak falls back over about a second and a half
    const blocksPerSecond = this.sr / n;
    this.load += (share - this.load) * (2 / blocksPerSecond);
    this.loadPeak = Math.max(share, this.loadPeak * Math.exp(-1 / (1.5 * blocksPerSecond)));
    if (share > 1 && this.fineClock) this.overloads++;
    const tr = this.transport ?? this.fallbackTransport;
    tr[TR_LOAD] = this.load;
    tr[TR_LOAD_PEAK] = this.fineClock ? this.loadPeak : this.load;
    tr[TR_OVERLOADS] = this.overloads;
    tr[TR_FINE_CLOCK] = this.fineClock ? 1 : 0;
  }

  /** The mix through its meter, off the master (before Listen), and its readings for the studio. */
  private meterMix(out0: Float32Array, out1: Float32Array, n: number): void {
    this.mixMeter.push(out0, out1, n);
    // (read a few times a second: the integrated reading goes through its histogram)
    if (++this.mixReads % 32 !== 0) return;
    const tr = this.transport ?? this.fallbackTransport;
    tr[TR_MIX_SHORT] = this.mixMeter.shortTerm();
    tr[TR_MIX_LOUDNESS] = this.mixMeter.integrated();
    tr[TR_MIX_PEAK] = this.mixMeter.peak;
  }
  private mixReads = 0;

  // ---- rendering ahead ----

  /** Whether this engine plays a track's song (every engine plays all of its own; a twin none of it). */
  private playsSong(t: TrackNode): boolean {
    // (a plugin on a networked host reads its song events ahead, gatherAhead)
    if (t.ahead || (t.hosted && t.hosted.lead > 0)) return false;
    return !this.split || t.role === ROLE_OWN;
  }

  /**
   * A plugin on a networked host: its song events read a lead ahead of the song (its sound comes back
   * that late, in time), through the cycle as the song will go round it, and through a count-in. The read
   * keeps its own place in the song (aheadAt, aheadBy ahead of the playhead) and goes on from there: at
   * twice the pace while it's less than a lead ahead (the song has just started there, or jumped there, or
   * the lead has grown), not at all while it's more. So every event is sent once, in its order; what comes
   * too soon to be in time is heard a little late and quick, not left out.
   *
   * With MIDI effects before the plugin, the block's events are left by their frames in what was read, for
   * the effects to play that much of the song (midiThrough); without, by the block's own.
   */
  private gatherAhead(t: TrackNode, n: number, lead: number): void {
    if (!t.ahead) {
      t.ahead = true;
      // (in a count-in there's nothing to read before the song's start)
      t.aheadAt = this.pos < 0 ? Math.min(0, this.pos + lead) : this.pos;
      t.aheadBy = t.aheadAt - this.pos;
      t.aheadLanded = this.landed;
    }
    const c = this.readCycle ?? this.cycle;
    const looped = c.on && c.end > c.start && this.pos < c.end;
    const frames = Math.max(0, Math.min(lead + n - t.aheadBy, 2 * n));
    t.aheadBy += frames - n;
    t.aheadFrom = looped && t.aheadAt >= c.end ? c.start : t.aheadAt;
    t.aheadFresh = t.aheadLanded || (looped && t.aheadAt >= c.end);
    t.aheadSpan = frames;
    t.aheadTurn = looped && t.aheadFrom + frames > c.end ? c.end - t.aheadFrom : 0;
    // (the song's own, apart from what's played live)
    const live = t.events;
    const song = t.work;
    song.clear();
    t.events = song;
    for (let done = 0; done < frames; ) {
      if (looped && t.aheadAt >= c.end) {
        if (!c.wrap) this.endSeqNotes(t, done);
        this.lanesBack(t, c, done);
        t.aheadAt = c.start;
        t.aheadLanded = true;
      }
      const to = Math.min(t.aheadAt + frames - done, looped ? c.end : Number.POSITIVE_INFINITY);
      const turns = looped && to === c.end;
      this.seek(t, t.aheadAt, false, t.aheadLanded);
      this.gather(t, t.aheadAt, to, done, t.aheadLanded, turns);
      done += to - t.aheadAt;
      t.aheadAt = to;
      t.aheadLanded = turns;
    }
    t.events = live;
    const through = effectsOn(t);
    if (through && frames !== n)
      for (let i = 0; i < live.count; i++) live.offset[i] = readOffset(live.offset[i] as number, frames, n);
    for (let i = 0; i < song.count; i++) {
      const at = song.offset[i] as number;
      live.push(
        through ? at : blockOffset(at, frames, n),
        song.kind[i] as number,
        song.a[i] as number,
        song.b[i] as number,
        song.art[i] as number,
      );
    }
    song.clear();
  }

  /** The song stops or goes on elsewhere: a plugin on a networked host lets go of what it was sent. */
  private letGoAhead(t: TrackNode): void {
    // (one whose host has just come back holds what it was sent from here)
    if (!t.ahead && !(t.hosted && t.hosted.lead > 0)) return;
    this.endSeqNotes(t, 0);
    t.ahead = false;
  }

  /** How often a read has gone round the cycle since where the playhead is (on the cycle's end, it's yet to go round). */
  private roundsAhead(t: TrackNode): number {
    const { on, start, end } = this.readCycle ?? this.cycle;
    if (!on || end <= start) return 0;
    return Math.max(0, Math.round((t.aheadBy - (t.aheadAt - this.pos)) / (end - start)));
  }

  /**
   * A new tempo, as the song plays: what has been sent to plugins on networked hosts was sent up to a place
   * in the music, whose frame has moved. They go on from that place, and none is sent a note again that it
   * has already been sent. They go round the cycle where it is now (readCycle), before its own message comes;
   * the playhead doesn't, as every engine playing the song has it go round at the same frame.
   */
  private tempoAhead(was: TempoSegment[]): void {
    if (!this.playing || this.tempo === was || !this.trackOrder.some((t) => t.ahead)) return;
    const now = this.tempo;
    const tick = (f: number) => {
      this.tempo = was;
      const at = this.tickAtSigned(f);
      this.tempo = now;
      return at;
    };
    const moved = (f: number) => Math.round(this.frameAtSigned(tick(f)));
    const c = this.readCycle ?? this.cycle;
    const cycle = { ...c, start: moved(c.start), end: moved(c.end) };
    // (a count-in before the song's start goes on as it was)
    const pos = this.pos < 0 ? this.pos : moved(this.pos);
    for (const t of this.trackOrder) {
      if (!t.ahead || t.aheadAt < 0) continue;
      const rounds = this.roundsAhead(t);
      // (the first place in the music not read yet, to a quarter of a tick, and the last whole frame before
      // it: notes are at fractions of a frame, and end a thousandth of one early)
      const next = Math.ceil(tick(t.aheadAt - (t.aheadLanded ? NEAREST : 0)) * 4 - 1e-6) / 4;
      t.aheadAt = Math.floor(this.frameAtSigned(next) - 0.002);
      t.aheadLanded = false;
      t.aheadBy = t.aheadAt - pos + rounds * (cycle.end - cycle.start);
    }
    this.readCycle = cycle;
    this.tempoMoved = pos - this.pos;
  }
  /** Where a new tempo has moved the cycle, until its own message comes (null: it's where it says). */
  private readCycle: EngineCore['cycle'] | null = null;
  /** How far the last new tempo moved the playhead's place in the music, in frames, until the studio moves it there. */
  private tempoMoved = 0;

  /**
   * The playhead moves to its own place in the music, whose frame a new tempo has moved: the plugins on
   * networked hosts go on from theirs. (The studio's playhead is the one heard, a little behind this one.)
   */
  private keepAhead(frame: number): void {
    const { on, start, end } = this.readCycle ?? this.cycle;
    const looped = on && end > start && frame <= end;
    let back = this.pos + this.tempoMoved - frame;
    if (looped && back < (start - end) / 2) back += end - start;
    this.tempoMoved = 0;
    for (const t of this.trackOrder) {
      if (!t.ahead) continue;
      const by = t.aheadAt - frame;
      const rounds = looped ? Math.max(0, Math.round((t.aheadBy + back - by) / (end - start))) : 0;
      t.aheadBy = by + rounds * (end - start);
    }
  }

  /**
   * The cycle is set as the song plays. What has been read ahead went round the one before: where that's no
   * longer the way the song will go, the read goes on from where the two part (the cycle's end, or its
   * start), its notes let go.
   */
  private cycleAhead(now: { on: boolean; start: number; end: number; wrap: boolean }): void {
    const was = this.readCycle ?? this.cycle;
    this.tempoMoved = 0;
    if (!this.playing) {
      this.cycle = now;
      this.readCycle = null;
      return;
    }
    const { pos } = this;
    const looped = now.on && now.end > now.start && pos <= now.end;
    const length = now.end - now.start;
    for (const t of this.trackOrder) {
      if (!t.ahead) continue;
      const read = t.aheadAt;
      const rounds = this.roundsAhead(t);
      const straight = rounds > 0 ? was.end : t.aheadAt;
      // (a frame or two is the same place, rounded after a new tempo)
      if (looped && (rounds > 0 ? straight > now.end - 3 : straight > now.end)) {
        const same = rounds > 0 && Math.abs(now.start - was.start) < 3;
        if (same && t.aheadAt < now.end) {
          t.aheadBy = t.aheadAt - pos + rounds * length;
          continue;
        }
        t.aheadAt = now.start;
        t.aheadLanded = true;
        t.aheadBy = now.end - pos + (same ? rounds * length : 0);
      } else if (rounds > 0) {
        t.aheadAt = was.end;
        t.aheadLanded = true;
        t.aheadBy = was.end - pos;
      } else {
        t.aheadBy = t.aheadAt - pos;
        continue;
      }
      this.endSeqNotes(t, 0);
      // (its controllers were sent up to there)
      const until = looped ? now.end : Number.POSITIVE_INFINITY;
      this.sendLanes(t, t.back.set(t.seq, read, t.aheadAt - NEAREST, until, false, t.hosted !== null), 0);
    }
    this.cycle = now;
    this.readCycle = null;
  }

  /** Whether this engine may play a strip, by channel number (the audio thread plays every twin). */
  private mayPlay(num: number): boolean {
    const sp = this.split;
    if (!sp || sp.self < 0) return true;
    return (sp.owners[num] ?? -1) === sp.self;
  }

  get isPlaying(): boolean {
    return this.playing;
  }
  /** Whether what was playing is still fading out where the song stopped or jumped (the transport's tail). */
  get fading(): boolean {
    return this.tailLeft > 0;
  }

  /**
   * Something a plugin was waiting for has arrived (a hall's response, a kit's samples): each plugin
   * told, and the strips timed afresh (a hall is timed with its response from here on, not as the
   * empty thing it was while it waited). A resting strip rests on: nothing is sent to it, and what
   * arrived makes no sound of its own.
   */
  private refreshed(): void {
    for (const s of this.allStrips) {
      if (s.role !== ROLE_NONE) for (const ins of s.inserts) ins.effect.refresh?.();
    }
    this.timeAfresh();
  }

  /**
   * Rendering ahead: the strips this engine plays are timed afresh from here (a song starting, a
   * hall's response arriving). What they took before says nothing of what they take playing: a song
   * being loaded has every thread building what it plays with, and a block timed then can read
   * several times what the strip takes. The layout goes by timings taken while the song plays.
   */
  private timeAfresh(): void {
    const sp = this.split;
    if (!sp || sp.self < 0) return;
    for (const s of this.mixStrips) {
      if (s.role !== ROLE_OWN) continue;
      s.timed = 0;
      sp.link.setCost(s.num, 0);
    }
  }

  /** Strips of this engine's resting now (where strips rest: `rest`). */
  get resting(): number {
    let count = 0;
    for (const s of this.mixStrips) if (s.resting && s.role === ROLE_OWN) count++;
    return count;
  }

  /** This engine's share of the slots recordings from the device's storage are read through (none: it reads none). */
  get streamPool(): StreamPool | null {
    return this.stream;
  }

  /** Rendering ahead: the workers in the pool (0: none). */
  get aheadWorkers(): number {
    return this.split?.workers ?? 0;
  }

  /** Rendering ahead: the block about to be played (its place in the ring). */
  aheadBlock(k: number): void {
    if (this.split) this.split.block = k;
  }

  /** Milliseconds this engine has spent waiting for other engines' sound (since it was last asked). */
  aheadWaited(): number {
    const w = this.waited;
    this.waited = 0;
    return w;
  }
  private waited = 0;
  /** Of which, waiting for pages from the device's storage (stream.ts). */
  private ioWaited = 0;

  /** Each strip's role here and what this engine does with its connections, from the graph and the owners. */
  private planSplit(): void {
    const sp = this.split;
    if (!sp) return;
    const strips: Strip[] = [...this.trackOrder, ...this.buses, this.master];
    const g = this.graph;
    const plan = g ? aheadPlan(g, sp.owners) : null;
    if (plan && plan.handed > sp.link.edges && !sp.warned) {
      sp.warned = true;
      this.post({
        type: 'error',
        message: `Rendering ahead: ${plan.handed} connections between threads, room for ${sp.link.edges}`,
      });
    }
    const owner = (i: number) => (plan ? (plan.owners[i] ?? -1) : -1);
    strips.forEach((s, i) => {
      const o = owner(i);
      const role = o === sp.self ? ROLE_OWN : sp.self < 0 ? ROLE_TWIN : ROLE_NONE;
      if (role !== s.role) {
        const was = s.role;
        s.role = role;
        this.recast(s, was);
      }
    });
    // (the owners in force at the last block played: several changes may come before the next one)
    if (sp.played) {
      sp.handedBefore = sp.handedNow;
      sp.played = false;
    }
    sp.handedNow = new Map();
    strips.forEach((s, i) => {
      s.plan = (plan?.edges[i] ?? []).map((e) => ({
        kind: e.kind,
        index: e.index,
        dest: strips[e.to] as Strip,
        // (a side chain is taken in at the end of the block, keyPass: here its strip's player only
        // hands it to the engines that need it)
        mode:
          e.kind === 3
            ? sp.self >= 0 && owner(e.from) === sp.self && e.slot >= 0 && e.slot < sp.link.edges
              ? EDGE_HAND
              : EDGE_SKIP
            : this.edgeMode(e, owner(e.from), owner(e.to), sp),
        slot: e.slot,
      }));
      s.hands = s.role === ROLE_OWN && s.plan.some((e) => e.mode === EDGE_HAND);
      s.takes = s.plan.reduce((count, e) => count + (e.mode === EDGE_TAKE ? 1 : 0), 0);
      // (as its owner sees it: the same connections, the same room)
      const o = owner(i);
      if (o >= 0 && (plan?.edges[i] ?? []).some((e) => e.slot >= 0 && e.slot < sp.link.edges))
        sp.handedNow.set(s.num, o);
      const before = sp.handedBefore.get(s.num);
      s.handover = s.hands && before !== undefined && before !== sp.self;
    });
    this.planKeys(plan);
  }

  private edgeMode(e: AheadEdge, from: number, to: number, sp: Split): number {
    const self = sp.self;
    const room = e.slot >= 0 && e.slot < sp.link.edges;
    // into a strip already mixed this block: lost, as in one engine
    if (e.to < e.from) return from === self && to === self ? EDGE_LOCAL : EDGE_SKIP;
    if (self >= 0) {
      if (from === self) return to === self ? EDGE_LOCAL : room ? EDGE_HAND : EDGE_SKIP;
      return to === self && room ? EDGE_TAKE : EDGE_SKIP;
    }
    if (from === -1) return to === -1 ? EDGE_LOCAL : EDGE_SKIP;
    return to === -1 && room ? EDGE_TAKE_TWIN : EDGE_TWIN;
  }

  /** A strip changes hands: what it was playing here stops; what it now plays here starts where the song is. */
  private recast(s: Strip, was: number): void {
    const t = s instanceof TrackNode ? s : null;
    if (was === ROLE_OWN && t) {
      for (const inst of t.instruments) inst?.allNotesOff(true);
      t.hosted?.allNotesOff();
      // (its MIDI effects have the song's keys down, whose ends now come elsewhere. What a hand holds there, a key or the wheel, is still theirs)
      if (s.role === ROLE_TWIN && t.midiFx.length) this.endSeqKeys(t, 0);
      else {
        for (const m of t.midiFx) m.fx.reset();
        t.forgetHeld();
      }
      if (t.part) t.part.voices = [];
    }
    s.timed = 0;
    s.heard = this.tick;
    if (s.role === ROLE_OWN) {
      if (s.ran) for (const ins of s.inserts) ins.effect.reset();
      if (t) {
        t.events.clear();
        if (t.part) this.prepareLengthened(t.part.plans);
        this.seek(t, Math.max(0, this.pos), true, this.landed);
      }
    }
    s.twinSeen = -1e9;
  }

  /**
   * One block of this engine's share: the strips it owns played in full, what other engines played
   * taken in where it goes, and (on the audio thread) the twins that have something live to play.
   */
  private mixSplit(
    out0: Float32Array,
    out1: Float32Array,
    n: number,
    input: Float32Array[] | undefined,
    sp: Split,
  ): void {
    if (n !== AHEAD_BLOCK) throw new Error(`Rendering ahead plays blocks of ${AHEAD_BLOCK} frames, not ${n}`);
    sp.played = true;
    const k = sp.block;
    const live = sp.self < 0;
    this.measureLatency();
    this.master.clear(n);
    for (const b of this.buses) {
      b.clear(n);
      b.twinIn = false;
    }
    const at = Math.max(0, this.pos);
    for (const t of this.trackOrder) if (t.role === ROLE_OWN && t.lanes.length && t.automate(at)) t.heard = this.tick;
    for (const b of this.buses) if (b.role === ROLE_OWN && b.lanes.length && b.automate(at)) b.heard = this.tick;
    if (this.master.role === ROLE_OWN && this.master.lanes.length) this.master.automate(at);
    if (this.master.role === ROLE_OWN) this.master.automateFrames(this.spans, this.spanCount, n, at);
    const hold = Math.round((TWIN_HOLD_SECONDS * this.sr) / n);
    const rest = this.rest;
    const clock = live ? null : this.clock;
    this.startHosted(n, true);
    for (const t of this.trackOrder) {
      const t0 = clock ? clock() : 0;
      if (t.role === ROLE_OWN) {
        if (rest && this.trackRests(t, n, hold)) {
          // (resting: silence handed on where another engine takes it in, and not timed: what it
          // takes is what it takes playing)
          this.restStrip(t);
          this.routeSplit(t, n, sp, false, true);
          continue;
        }
        if (t.resting) t.wake();
        // (timed while it has something to play: what a track takes is what it takes playing, not
        // idling between its notes or while the song is stopped)
        const busy = clock !== null && (t.through !== null || this.trackBusy(t));
        // (the time it waited for the device's storage isn't the time it takes)
        const w0 = this.ioWaited;
        t.automateFrames(this.spans, this.spanCount, n, at);
        this.renderTrack(t, n, input);
        if (rest && t.loud(n)) t.heard = this.tick;
        this.meter(t, n);
        this.routeSplit(t, n, sp, true);
        t.ran = true;
        if (clock && busy) this.timeStrip(sp, t, clock() - t0 - (this.ioWaited - w0));
      } else if (t.role === ROLE_TWIN) {
        const awake = this.twinAwake(t, k, hold);
        if (awake) {
          if (t.lanes.length) t.automate(at);
          t.automateFrames(this.spans, this.spanCount, n, at);
          this.renderTrack(t, n, input, false);
          this.twinMeter(t, n, k);
          t.ran = true;
        } else this.twinRest(t);
        this.routeSplit(t, n, sp, awake);
      } else {
        t.events.clear();
        if (clock && t.takes) {
          const w0 = this.waited;
          this.routeSplit(t, n, sp, false);
          this.tookFrom(t, clock() - t0 - (this.waited - w0));
        } else this.routeSplit(t, n, sp, false);
      }
    }
    for (const b of this.buses) {
      const t0 = clock ? clock() : 0;
      if (b.role === ROLE_OWN) {
        if (rest && this.busRests(b, n, hold)) {
          this.restStrip(b);
          this.routeSplit(b, n, sp, false, true);
          b.tookMs = 0;
          continue;
        }
        if (b.resting) b.wake();
        b.automateFrames(this.spans, this.spanCount, n, at);
        b.run(n);
        if (rest && b.loud(n)) b.heard = this.tick;
        this.meter(b, n);
        this.routeSplit(b, n, sp, true);
        b.ran = true;
        if (clock) this.timeStrip(sp, b, clock() - t0 + b.tookMs);
        b.tookMs = 0;
      } else if (b.role === ROLE_TWIN) {
        const awake = b.twinIn || k - b.twinSeen < hold;
        if (awake) {
          if (b.lanes.length) b.automate(at);
          b.automateFrames(this.spans, this.spanCount, n, at);
          b.run(n);
          this.twinMeter(b, n, k);
          b.ran = true;
        } else this.twinRest(b);
        this.routeSplit(b, n, sp, awake);
      } else if (clock && b.takes) {
        const w0 = this.waited;
        this.routeSplit(b, n, sp, false);
        this.tookFrom(b, clock() - t0 - (this.waited - w0));
      } else this.routeSplit(b, n, sp, false);
    }
    if (this.master.role === ROLE_OWN) {
      this.master.run(n);
      this.meter(this.master, n);
      for (let i = 0; i < n; i++) {
        out0[i] = this.master.l[i] as number;
        out1[i] = this.master.r[i] as number;
      }
      this.meterMix(out0, out1, n);
      this.monitor.process(out0, out1, n);
      this.clicks(out0, out1, n);
    }
    this.keyPass(n);
    if (live) this.takeMeters(sp);
    else this.handMeters(sp);
  }

  /**
   * The time a block spent taking in another engine's strip, shared among the strips here it went
   * into: fetching a few hundred connections from other threads' memory is real work on the thread
   * that plays the buses, and it's those buses' (they are laid out by it).
   */
  private tookFrom(s: Strip, ms: number): void {
    if (!(ms > 0)) return;
    const each = ms / s.takes;
    for (const e of s.plan) if (e.mode === EDGE_TAKE) e.dest.tookMs += each;
  }

  /** A twin plays while something live comes in or still sounds (its voices, its plugins' tails). */
  private twinAwake(t: TrackNode, k: number, hold: number): boolean {
    if (t.events.count > 0 || t.input || t.audition || t.auditionOld || t.auditionWaiting || k - t.twinSeen < hold)
      return true;
    for (const inst of t.instruments) if (inst && inst.active > 0) return true;
    for (const m of t.midiFx) if (!m.bypass && m.fx.busy?.()) return true;
    return false;
  }

  /**
   * A strip's connections this block, as this engine plays its part in them, in the order one engine
   * adds them (so whatever meets in a bus adds up in the same order, to the same numbers).
   */
  private routeSplit(s: Strip, n: number, sp: Split, active: boolean, resting = false): void {
    const link = sp.link;
    const k = sp.block;
    let waited = false;
    for (const e of s.plan) {
      switch (e.mode) {
        case EDGE_LOCAL:
          if (active) this.addInto(e.dest, this.produce(s, e, n), n);
          break;
        case EDGE_HAND:
          // (resting: marked silent, nothing written)
          if (resting) link.i32[link.silentAt(k, e.slot)] = 1;
          else this.hand(link, k, e, this.produce(s, e, n), n);
          break;
        case EDGE_TAKE:
          if (!waited) {
            if (link.progress(s.num) <= k) {
              const t0 = this.clock ? this.clock() : 0;
              link.await(s.num, k + 1);
              if (this.clock) this.waited += this.clock() - t0;
            }
            waited = true;
          }
          this.take(link, k, e, n);
          break;
        case EDGE_TAKE_TWIN:
          this.take(link, k, e, n);
          if (active) this.addInto(e.dest, this.produce(s, e, n), n);
          break;
        case EDGE_TWIN:
          if (active) {
            this.addInto(e.dest, this.produce(s, e, n), n);
            e.dest.twinIn = true;
          }
          break;
      }
    }
    if (s.hands) {
      if (s.handover) {
        // it was another worker's until this block: that one's blocks before it are out first (it may
        // be behind), so whoever takes those in never finds this one's count in their place
        s.handover = false;
        if (link.progress(s.num) < k) {
          const t0 = this.clock ? this.clock() : 0;
          link.await(s.num, k);
          if (this.clock) this.waited += this.clock() - t0;
        }
      }
      link.publish(s.num, k + 1);
    }
  }

  /** The channels of the connection `produce` worked out last. */
  private pL: Float32Array<ArrayBufferLike> = new Float32Array(0);
  /** A block of silence, for an output that isn't there. */
  private readonly silent = new Float32Array(MAX_BLOCK);
  private pR: Float32Array<ArrayBufferLike> = new Float32Array(0);

  /**
   * One of a strip's connections for this block, as the mixer sends it: its channels (after delay
   * compensation) in pL and pR, and its gains (null: as they are).
   */
  private produce(s: Strip, e: EdgePlan, n: number): Float64Array | null {
    if (e.kind === 4) {
      // one of an installed plugin's other outputs, at unity
      const t = s as TrackNode;
      const o = t.hostedOutputs[e.index];
      const l = o && t.hosted?.extra[(o.pair - 1) * 2];
      const r = o && t.hosted?.extra[(o.pair - 1) * 2 + 1];
      this.pL = l || this.silent;
      this.pR = r || this.silent;
      return null;
    }
    if (e.kind === 3) {
      // a side chain: the strip before its fader, as it is (whoever takes it holds it back if need be)
      this.pL = s.preL;
      this.pR = s.preR;
      return null;
    }
    if (e.kind === 0) {
      let l = s.l;
      let r = s.r;
      if (s.outComp.delay) {
        s.outComp.run(l, r, n);
        l = s.outComp.l;
        r = s.outComp.r;
      }
      this.pL = l;
      this.pR = r;
      return null;
    }
    if (e.kind === 1) {
      const send = s.sends[e.index] as Strip['sends'][number];
      let srcL = send.pre ? s.preL : s.sendL;
      let srcR = send.pre ? s.preR : s.sendR;
      if (send.comp.delay) {
        send.comp.run(srcL, srcR, n);
        srcL = send.comp.l;
        srcR = send.comp.r;
      }
      const g = this.gains;
      s.sendGains(send, n, g);
      this.pL = srcL;
      this.pR = srcR;
      return g;
    }
    const seat = s.seatSends[e.index] as SeatSend;
    let srcL = s.postL;
    let srcR = s.postR;
    if (seat.comp.delay) {
      seat.comp.run(srcL, srcR, n);
      srcL = seat.comp.l;
      srcR = seat.comp.r;
    }
    this.pL = srcL;
    this.pR = srcR;
    return seat.gain;
  }

  private addInto(dest: Strip, g: Float64Array | null, n: number): void {
    const { pL, pR } = this;
    if (allZero(pL, pR, n)) return;
    const { l, r } = dest;
    if (g) {
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) + (pL[i] as number) * (g[i] as number);
        r[i] = (r[i] as number) + (pR[i] as number) * (g[i] as number);
      }
    } else {
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) + (pL[i] as number);
        r[i] = (r[i] as number) + (pR[i] as number);
      }
    }
  }

  /** A connection handed to the engine that plays where it goes: its channels and gains, as they are. */
  private hand(link: AheadLink, k: number, e: EdgePlan, g: Float64Array | null, n: number): void {
    const { pL, pR } = this;
    if (allZero(pL, pR, n)) {
      // (nothing to add there: marked, and the other thread fetches none of it)
      link.i32[link.silentAt(k, e.slot)] = 1;
      return;
    }
    const f = link.f32;
    const o = link.signalAt(k, e.slot);
    for (let i = 0; i < n; i++) {
      f[o + i] = pL[i] as number;
      f[o + AHEAD_BLOCK + i] = pR[i] as number;
    }
    if (g) {
      const d = link.f64;
      const go = link.gainAt(k, e.slot);
      for (let i = 0; i < n; i++) d[go + i] = g[i] as number;
    }
    link.i32[link.silentAt(k, e.slot)] = 0;
  }

  /** A connection another engine played, added where it goes (the same sums as adding it here). */
  private take(link: AheadLink, k: number, e: EdgePlan, n: number): void {
    // (its strip rests this block: nothing to add, and nothing fetched from the other thread's memory)
    if (link.i32[link.silentAt(k, e.slot)] === 1) return;
    const f = link.f32;
    const o = link.signalAt(k, e.slot);
    const { l, r } = e.dest;
    if (e.kind === 0) {
      for (let i = 0; i < n; i++) {
        l[i] = (l[i] as number) + (f[o + i] as number);
        r[i] = (r[i] as number) + (f[o + AHEAD_BLOCK + i] as number);
      }
      return;
    }
    const d = link.f64;
    const go = link.gainAt(k, e.slot);
    for (let i = 0; i < n; i++) {
      l[i] = (l[i] as number) + (f[o + i] as number) * (d[go + i] as number);
      r[i] = (r[i] as number) + (f[o + AHEAD_BLOCK + i] as number) * (d[go + i] as number);
    }
  }

  /** A failed worker still hands over every block (silence), so the others don't wait on it. */
  private handSilence(): void {
    const sp = this.split;
    if (!sp || sp.self < 0) return;
    const k = sp.block;
    for (const s of this.mixStrips) {
      if (!s.hands) continue;
      for (const e of s.plan) {
        if (e.mode !== EDGE_HAND) continue;
        sp.link.i32[sp.link.silentAt(k, e.slot)] = 1;
      }
      sp.link.publish(s.num, k + 1);
    }
  }

  /**
   * A strip's share of a block's time, smoothed over a second or two (the page divides the work by
   * it): from its 64th block here on (the first ones build what it plays with, and warm up).
   */
  private timeStrip(sp: Split, s: Strip, ms: number): void {
    if (++s.timed < 64) return;
    const share = ms / ((AHEAD_BLOCK / this.sr) * 1000);
    const prev = sp.link.cost(s.num);
    sp.link.setCost(s.num, s.timed > 64 ? prev + (share - prev) * (2 / ((2 * this.sr) / AHEAD_BLOCK)) : share);
  }

  /** A twin's meter (its own, on top of what the strip's player meters). */
  private twinMeter(s: Strip, n: number, k: number): void {
    const m = this.twinMeters;
    const at = s.num * METER_FLOATS;
    if (at + 3 >= m.length) return;
    let pl = 0;
    let pr = 0;
    const { l, r } = s;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(l[i] as number);
      const b = Math.abs(r[i] as number);
      if (a > pl) pl = a;
      if (b > pr) pr = b;
    }
    if (pl > TWIN_SILENT || pr > TWIN_SILENT) {
      s.twinSeen = k;
      // (its open window's readings are of what's played live, while that sounds)
      if (s === this.scoped) {
        this.scopeOut(s, m);
        this.twinScoped = true;
      }
    }
    m[at] = Math.max(pl, (m[at] as number) * METER_FALL);
    m[at + 1] = Math.max(pr, (m[at + 1] as number) * METER_FALL);
    m[at + 2] = s.gr;
  }

  private twinRest(s: Strip): void {
    const m = this.twinMeters;
    const at = s.num * METER_FLOATS;
    if (at + 3 >= m.length) return;
    m[at] = (m[at] as number) * METER_FALL;
    m[at + 1] = (m[at + 1] as number) * METER_FALL;
    m[at + 2] = 0;
  }

  /** A worker's meters for the strips it plays, into the block's place in the ring. */
  private handMeters(sp: Split): void {
    const f = sp.link.f32;
    const base = sp.link.meterAt(sp.block);
    const m = this.fallbackMeters;
    for (const s of this.mixStrips) {
      if (s.role !== ROLE_OWN) continue;
      const at = s.num * METER_FLOATS;
      if (at + 3 >= m.length) continue;
      for (let j = 0; j < METER_FLOATS; j++) f[base + at + j] = m[at + j] as number;
    }
    // (and the open window's readings, from whoever plays its strip)
    if (this.scoped?.role === ROLE_OWN)
      for (let j = 0; j < SCOPE_FLOATS; j++) f[base + SCOPE_AT + j] = m[SCOPE_AT + j] as number;
  }

  /** The audio thread's meters: each strip as its player metered it, with its twin's sound on top. */
  private takeMeters(sp: Split): void {
    const f = sp.link.f32;
    const base = sp.link.meterAt(sp.block);
    const m = this.meters ?? this.fallbackMeters;
    const tm = this.twinMeters;
    for (const s of this.mixStrips) {
      if (s.role !== ROLE_TWIN) continue;
      const at = s.num * METER_FLOATS;
      if (at + 3 >= m.length) continue;
      m[at] = Math.max(f[base + at] as number, tm[at] as number);
      m[at + 1] = Math.max(f[base + at + 1] as number, tm[at + 1] as number);
      m[at + 2] = Math.min(f[base + at + 2] as number, tm[at + 2] as number);
      m[at + 3] = f[base + at + 3] as number;
    }
    // the open window's readings: its strip's player's, or its twin's while something live sounds there
    if (this.scoped?.role === ROLE_TWIN && m.length >= SCOPE_AT + SCOPE_FLOATS) {
      if (this.twinScoped) for (let j = 0; j < SCOPE_FLOATS; j++) m[SCOPE_AT + j] = tm[SCOPE_AT + j] as number;
      else for (let j = 0; j < SCOPE_FLOATS; j++) m[SCOPE_AT + j] = f[base + SCOPE_AT + j] as number;
    }
    this.twinScoped = false;
  }

  private span(i: number, out: number, song: number, count: number): void {
    this.spans[i * 3] = out;
    this.spans[i * 3 + 1] = song;
    this.spans[i * 3 + 2] = count;
    this.spanCount = i + 1;
  }

  private block(out0: Float32Array, out1: Float32Array, n: number, input: Float32Array[] | undefined): void {
    this.tick++;
    this.blockFrame = this.frames;
    this.frames += n;
    this.readLive();
    if (this.lanesDue < this.trackOrder.length) this.lanesSoon();
    const cyc = this.cycle;
    if (
      this.readCycle &&
      this.playing &&
      cyc.on &&
      cyc.end > cyc.start &&
      this.pos <= cyc.end &&
      this.pos + n > cyc.end
    ) {
      // (around where the cycle was before a new tempo, its new place not here yet: a plugin on a networked
      // host, sent the song on past there, goes with the playhead)
      for (const t of this.trackOrder) this.letGoAhead(t);
      this.readCycle = null;
    }
    if (this.playing && this.unheard)
      for (const t of this.trackOrder)
        if (t.part?.again && this.playsSong(t)) this.seekPart(t.part, Math.max(0, this.pos), true);
    if (this.playing && cyc.on && cyc.end > cyc.start && this.pos === cyc.end) {
      // the last block ended right on the cycle's end: around to its start before this one plays (or the
      // song has just been put there: what it played before that is fading out already)
      if (!this.unheard) this.jumped(cyc.end, 0, false);
      this.entered(cyc.start, this.blockFrame);
      for (const t of this.trackOrder) {
        // (a plugin whose networked host is only now back holds what it was sent from here)
        if (!cyc.wrap && (this.playsSong(t) || (!t.ahead && t.hosted && t.hosted.lead > 0))) this.endSeqNotes(t, 0);
        if (this.playsSong(t)) this.lanesBack(t, cyc, 0);
        this.seek(t, cyc.start, false, true);
        if (t.capture && !t.capture.done) {
          t.capture.done = true;
          this.finishCapture(t);
        }
      }
      this.pos = cyc.start;
      this.landed = true;
    }
    this.elsewhere = this.elsewhere && this.unheard;
    this.unheard = false;
    const startPos = this.pos;
    // (plugins on networked hosts: their song events a lead ahead)
    for (const t of this.trackOrder) {
      const lead = t.hosted?.lead ?? 0;
      if (!this.playing || (lead <= 0 && !t.ahead)) continue;
      if (lead <= 0 && Math.abs(t.aheadBy) < 1) {
        // (it plays here again, and the playhead has reached what the plugin was sent: from there)
        if (t.aheadAt !== this.pos) this.endSeqNotes(t, 0);
        t.ahead = false;
        this.seek(t, this.pos, false, this.landed);
      } else this.gatherAhead(t, n, lead);
    }
    if (this.stream) {
      this.stream.tick = this.tick;
      if (this.streams.size && (this.fetchSoon || (this.tick & 7) === 0)) this.fetchAhead();
    }
    this.spanCount = 0;
    this.blockLanded = this.landed;
    this.turn = 0;
    if (this.playing) {
      // the song's events for this block, through a cycle jump if there is one
      const c = this.cycle;
      const end = this.pos + n;
      const { landed } = this;
      this.landed = false;
      if (this.pos >= 0) {
        const looped = c.on && c.end > c.start && this.pos < c.end;
        if (looped && end > c.end) {
          const first = c.end - this.pos;
          this.turn = first;
          this.span(0, 0, this.pos, first);
          this.span(1, first, c.start, n - first);
          // what plays past the end goes on a moment, fading, as the start fades in
          this.jumped(c.end, first, false);
          this.entered(c.start, this.blockFrame + first);
          for (const t of this.trackOrder) if (this.playsSong(t)) this.gather(t, this.pos, c.end, 0, landed, true);
          for (const t of this.trackOrder) {
            const song = this.playsSong(t);
            if (!c.wrap && song) this.endSeqNotes(t, first);
            if (song) this.lanesBack(t, c, first);
            // (a planned part goes around in playPart, where what's sounding rings on)
            this.seek(t, c.start, false, true);
            if (song) this.gather(t, c.start, c.start + (n - first), first, true);
          }
        } else {
          this.span(0, 0, this.pos, n);
          // (a block that ends right on the cycle's end leaves the jump to the next)
          const turns = looped && end === c.end;
          for (const t of this.trackOrder) if (this.playsSong(t)) this.gather(t, this.pos, end, 0, landed, turns);
          this.landed = turns;
        }
      } else if (end > 0) {
        this.span(0, -this.pos, 0, end);
        for (const t of this.trackOrder) if (this.playsSong(t)) this.gather(t, 0, end, -this.pos);
      }
    }
    if (this.split) {
      this.mixSplit(out0, out1, n, input, this.split);
      this.advance(startPos, n);
      return;
    }

    this.measureLatency();
    this.master.clear(n);
    for (const b of this.buses) b.clear(n);
    const at = Math.max(0, this.pos);
    const hold = this.rest ? Math.round((TWIN_HOLD_SECONDS * this.sr) / n) : 0;
    for (const t of this.trackOrder) if (t.lanes.length && t.automate(at)) t.heard = this.tick;
    for (const b of this.buses) if (b.lanes.length && b.automate(at)) b.heard = this.tick;
    if (this.master.lanes.length) this.master.automate(at);
    this.startHosted(n, false);
    for (const t of this.trackOrder) {
      if (hold && this.trackRests(t, n, hold)) {
        this.restStrip(t);
        continue;
      }
      if (t.resting) t.wake();
      t.automateFrames(this.spans, this.spanCount, n, at);
      this.renderTrack(t, n, input);
      if (hold && t.loud(n)) t.heard = this.tick;
      this.meter(t, n);
      this.route(t, n);
    }
    for (const b of this.buses) {
      if (hold && this.busRests(b, n, hold)) {
        this.restStrip(b);
        continue;
      }
      if (b.resting) b.wake();
      b.automateFrames(this.spans, this.spanCount, n, at);
      b.run(n);
      if (hold && b.loud(n)) b.heard = this.tick;
      this.meter(b, n);
      this.route(b, n);
    }
    this.master.automateFrames(this.spans, this.spanCount, n, at);
    this.master.run(n);
    this.meter(this.master, n);
    for (let i = 0; i < n; i++) {
      out0[i] = this.master.l[i] as number;
      out1[i] = this.master.r[i] as number;
    }
    this.meterMix(out0, out1, n);
    this.monitor.process(out0, out1, n);
    this.clicks(out0, out1, n);
    if (this.keys.length) this.keyPass(n);
    // (what a render keeps apart: keyPass takes it where there are side chains)
    else if (this.taps.size) this.takeTaps(n);
    this.advance(startPos, n);
  }

  /** The playhead past this block (around the cycle), and the transport as it now stands. */
  private advance(startPos: number, n: number): void {
    if (this.tailLeft > 0) {
      const count = Math.max(0, Math.min(n - this.tailOut, this.tailLeft));
      this.tailSong += count;
      this.tailLeft -= count;
      this.tailOut = 0;
      if (this.tailLeft <= 0) this.endTail();
    }
    if (this.playing) {
      this.pos = startPos + n;
      const c = this.cycle;
      // (a block that ends right on the cycle's end leaves the jump to the next, before it plays)
      if (c.on && c.end > c.start && startPos < c.end && this.pos > c.end) this.pos = c.start + (this.pos - c.end);
    }
    const tr = this.transport ?? this.fallbackTransport;
    tr[0] = this.pos;
    tr[1] = this.playing ? 1 : 0;
    tr[2] = this.contextFrame + n;
    tr[3] = this.recording ? 1 : 0;
    tr[4] = this.sr;
    tr[5] = this.lastCmd;
    tr[6] = this.latency;
    if (!this.transport && (!this.split || this.split.self < 0) && ++this.sendCounter % 8 === 0) {
      // (the inputs' levels only while a track listens to the input: short of them, the studio has none)
      const meters = this.listening ? this.fallbackMeters.slice() : this.fallbackMeters.slice(0, INPUT_AT);
      this.post({ type: 'state', transport: this.fallbackTransport.slice(), meters });
    }
  }
}

/** Where a track's events have the sustain pedal just before a frame (0: up, or never touched). */
function pedalAt(events: Float64Array, frame: number): number {
  let value = 0;
  for (let i = 0; i < events.length && (events[i] as number) < frame; i += EVENT_SIZE)
    if (events[i + 1] === EV_CC && events[i + 2] === 64) value = events[i + 3] as number;
  return value;
}

function usesSampler(spec: TrackSpec, key: string): boolean {
  return [spec.instrument, ...spec.articulations].some((i) => i.kind === 'sampler' && i.key === key);
}
