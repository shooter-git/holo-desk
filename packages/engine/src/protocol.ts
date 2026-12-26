import type { KitPadSettings, SampleMic } from '@holo/session';
import type { PreparedImpulse } from './convolver.ts';
import type { PartialSet } from './prism-sources.ts';

/**
 * What the main thread and the audio thread say to each other.
 *
 * Live MIDI and the meters don't go through messages: they share memory (SharedArrayBuffer), so a
 * note you play reaches the audio thread within one render quantum (128 frames, under 3 ms) even
 * while the screen is busy. Everything else (the song, the mixer, samples) goes by message.
 */

/** The live-MIDI ring: a write and a read index, then EVENT_INTS ints per event. */
export const RING_EVENTS = 4096;
export const EVENT_INTS = 4;
export const RING_HEADER = 2;
/** [status | d1 << 8 | d2 << 16, target track number, flags, spare] */
export const RING_INTS = RING_HEADER + RING_EVENTS * EVENT_INTS;

/** Meters: METER_FLOATS floats per channel number (0 is the master). */
export const METER_CHANNELS = 512;
export const METER_FLOATS = 4; // peak L, peak R, gain reduction (dB, ≤ 0), the watched plugin's gain reduction
/**
 * The open plugin window's readings (a meter's spectrum and loudness, a tuner's pitch, a multiband
 * compressor's reduction in each band): the last SCOPE_FLOATS floats of the meters, in place of the
 * channels numbered from METER_STRIPS up. The first says whose they are (scopeTag of the plugin's
 * id), or 0 when the plugin has none; the rest are the plugin's own (`Effect.scope`).
 */
export const SCOPE_FLOATS = 256;

/**
 * A plugin's id as the number that marks its readings (1 to 2^23, whole: a float holds it exactly).
 * A window draws readings only while they carry its plugin's mark, so never another's left from the
 * window open before it.
 */
export function scopeTag(plugin: string): number {
  let h = 2166136261;
  for (let i = 0; i < plugin.length; i++) h = Math.imul(h ^ plugin.charCodeAt(i), 16777619);
  return 1 + ((h >>> 0) % 8388608);
}
/** Channel numbers with meters of their own (and a place in the workers' shared memory): below this. */
export const METER_STRIPS = METER_CHANNELS - SCOPE_FLOATS / METER_FLOATS;
export const SCOPE_AT = METER_STRIPS * METER_FLOATS;

/**
 * After the meters (and the open window's readings): each audio track's input as it comes in, heard
 * or not (what a take records), INPUT_FLOATS per channel number: peak left, peak right. 0 for a track
 * that doesn't listen to the input. A meters array that stops short of them has none.
 */
export const INPUT_FLOATS = 2;
export const INPUT_AT = METER_CHANNELS * METER_FLOATS;
/** The meters' whole length: the channels' meters, the open window's readings, the inputs. */
export const METERS_LENGTH = INPUT_AT + METER_STRIPS * INPUT_FLOATS;

/**
 * Transport: song frame, playing (0/1), the context frame it was written at, recording (0/1), the
 * sample rate, the number of the last transport command the audio thread has taken in, and how many
 * frames the mix's sound is behind the song (plugin delays, compensated). Then the DSP load: the
 * share of each block's time the engine takes (smoothed), its peak over the last second or so, how
 * many blocks have overrun their time, and 1 when the audio thread's clock is fine-grained enough to
 * time a block (0: averages only). Then the mix as it plays, off the master before Listen: its
 * short-term loudness (LUFS, the last 3 s), its integrated loudness since play started, and its sample
 * peak since then (linear); NaN where there's none yet.
 */
export const TRANSPORT_FLOATS = 14;
export const TR_LOAD = 7;
export const TR_LOAD_PEAK = 8;
export const TR_OVERLOADS = 9;
export const TR_FINE_CLOCK = 10;
export const TR_MIX_SHORT = 11;
export const TR_MIX_LOUDNESS = 12;
export const TR_MIX_PEAK = 13;

/** Sequenced events: EVENT_SIZE numbers each, sorted by frame. */
export const EVENT_SIZE = 5;
export const EV_OFF = 0;
export const EV_ON = 1;
export const EV_CC = 2;
export const EV_BEND = 3;
export const EV_PRESSURE = 4;

/** On a controller's event, where a note has its articulation: right on its region's start (compileTrack). */
export const PART_START = 1;

/**
 * Whether an event right on a cycle's end, but for the rounding, is still the pass's own: a note's end, a pedal
 * coming up, the pitch bend back at rest. A note there, a pedal going down and what the next part starts with are
 * for what comes after, and would be heard in the next pass. Any other controller's value can be either (a swell
 * back at full, or the next section's level), and is the pass's where its frame is `before` the end.
 */
export function endsPass(kind: number, a: number, b: number, art: number, before: boolean): boolean {
  if (kind === EV_ON || kind === EV_OFF) return kind === EV_OFF;
  if (kind === EV_BEND) return a === 0;
  if (kind === EV_CC && (a === 64 || a === 66 || a === 67)) return b < 64;
  return before && art !== PART_START;
}

export type InstrumentSpec =
  /** `params`: its knobs (each microphone's level in dB, tune, decay), taken as it plays. */
  | { kind: 'sampler'; key: string; params?: Record<string, number> }
  | { kind: 'synth'; preset: string; params?: Record<string, number> }
  | { kind: 'drums' }
  /**
   * An installed plugin (VST3, CLAP, AU, LV2…) loaded by HO[LO] Engine under `key`; `channel` is the
   * MIDI channel its notes go on (0-15). Silent in an engine without the plugin bridge.
   */
  | { kind: 'hosted'; key: string; channel?: number; feed?: boolean }
  | { kind: 'none' };

export interface PluginSpec {
  id: string;
  type: string;
  bypass: boolean;
  params: Record<string, number>;
  /** `sidechain`: the id of the track or bus it listens to in place of its own sound (plugins that can). */
  settings?: Record<string, string>;
}

export interface ChannelSpec {
  /** Stable number: meters and live MIDI use it. 0 is the master. */
  num: number;
  id: string;
  volume: number;
  pan: number;
  mute: boolean;
  inserts: PluginSpec[];
  sends: { bus: string; level: number; pre: boolean }[];
  output: string;
  /** Lanes to play: flat [frame, value, frame, value…], frames on the song's timeline. */
  automation: { param: string; points: number[]; stepped: boolean; smooth?: boolean }[];
  /** A stage: near and far seats and the distance between them (see the session's Stage). */
  stage?: { distance: number; near: SeatSpec; far: SeatSpec };
  /**
   * dB on top of its fader (and what its volume automation plays): a track's stack's level, a VCA
   * fader. Its post-fader sends hear it; its pre-fader ones don't. Absent is 0.
   */
  trim?: number;
}

export interface SeatSpec {
  depth: number;
  sends: { bus: string; level: number }[];
}

export interface TrackSpec extends ChannelSpec {
  instrument: InstrumentSpec;
  /** Articulation instruments, by index (1, 2…) as notes' `art` field. */
  articulations: InstrumentSpec[];
  midiFx: PluginSpec[];
  /** An installed plugin's other stereo outputs (pair 1: its second), each into a bus at unity. */
  outputs?: { pair: number; bus: string }[];
}

/**
 * What has moved on one strip of the mixer, by its channel number (0: the master): only the
 * settings that are there. A send by its place among the strip's sends, a plugin by its id.
 */
export interface MixChange {
  num: number;
  volume?: number;
  trim?: number;
  pan?: number;
  mute?: boolean;
  sends?: { index: number; level: number }[];
  params?: { id: string; params: Record<string, number> }[];
  /** Its lanes, all of them, when they've changed (a recorded pass written as the song plays). */
  automation?: ChannelSpec['automation'];
}

export interface GraphSpec {
  tracks: TrackSpec[];
  buses: ChannelSpec[];
  master: ChannelSpec;
  /** Ids of channels heard because something is soloed (the soloed ones and what they feed). */
  soloed: string[] | null;
}

/**
 * A sample's frames: floats, or 16-bit PCM (full scale 32768) at half the memory, for samples that
 * were 16-bit to begin with. A big multi-sampled instrument is hundreds of megabytes as floats, more
 * than a phone's browser lets a page hold.
 */
export type SampleFrames = Float32Array | Int16Array;

/** What a 16-bit sample's frames are multiplied by to play at full scale (1 for floats). */
export function sampleScale(data: SampleFrames): number {
  return data instanceof Int16Array ? 1 / 32768 : 1;
}

/** One instrument's samples. Channel data is transferred, not copied. */
export interface SampleZone {
  left: SampleFrames;
  right: SampleFrames | null;
  /** The sample's true pitch (MIDI, fractional). */
  root: number;
  lo: number;
  hi: number;
  lovel: number;
  hivel: number;
  /** Linear gain that levels this sample with its neighbors. */
  gain: number;
  /** Loop in frames (at the context's rate); loopEnd 0 = no loop. */
  loopStart: number;
  loopEnd: number;
  /** Round-robin slot (0 = always). */
  rr: number;
  /** The choke group its notes belong to (absent: none). */
  group?: number;
  /** A note of this group silences this zone's sounding notes (the open hi-hat, by the closed one). */
  offBy?: number;
  /**
   * When it plays, if not when a key is struck: when a note is let go (a piano's damper falling on the
   * string, its key coming back up), or when the sustain pedal goes down or comes up (its own sound).
   */
  trigger?: 'release' | 'pedalDown' | 'pedalUp';
  /** Release samples of different parts sound together (one of each part per note let go). */
  part?: number;
  /** A release sample's dB lost for each second its note was held, in place of the instrument's releaseDecay. */
  decay?: number;
  /** Seconds its notes take to fade when let go, in place of the instrument's (a bass string's damper is slower). */
  release?: number;
  /**
   * The microphone it was recorded with (one of the instrument's `mics`): a hit sounds the zone of
   * every microphone that has one for its key, velocity and round robin, together.
   */
  mic?: string;
  /** Where a mono sample sits, -1 (left) to 1 (right): its microphone's pan when absent. */
  pan?: number;
  /** An instrument that plays through a synth (SamplerSpec.synth): the synth's source it is for (1…). */
  source?: number;
  /** A partial set (the synth's partials source plays it), in place of frames (left is then empty). */
  partials?: PartialSet;
}

export interface SamplerSpec {
  key: string;
  zones: SampleZone[];
  /** Seconds a released note takes to fade. */
  release: number;
  /** Notes play to their end whatever the key does (drums, plucks that ring). */
  oneShot: boolean;
  /** False for unpitched sounds (drums): every key plays the sample at its own pitch. */
  pitched: boolean;
  /** dB between the softest and the hardest velocity inside one layer. */
  velocityRange: number;
  /** Seconds to fade a note in: just enough to avoid a click, the sample keeps its own attack. */
  attack: number;
  /** Notes it sounds at once (64 when absent); past that the oldest let-go note is cut. */
  polyphony?: number;
  /** Notes one key sounds at once: struck again past this, its oldest fades (in offTime). */
  notePolyphony?: number;
  /** Seconds a choked or re-struck note takes to fade (0.02 when absent). */
  offTime?: number;
  /** Keys from this one up have no dampers: letting them go doesn't stop them (a piano's top strings). */
  undamped?: number;
  /** dB a release sample loses for each second its note was held (the string has quietened under it). */
  releaseDecay?: number;
  /** dB between the softest and the hardest velocity for release samples (velocityRange when absent). */
  releaseVelocityRange?: number;
  /** The microphones its zones were recorded with, each at its own level (a multi-microphone kit). */
  mics?: SampleMic[];
  /**
   * A built-in synth it plays through instead of the sampler (Prism's sounds): its zones are the
   * synth's samples and partial sets, and `params` its patch (the track's params go over it).
   */
  synth?: string;
  params?: Record<string, number>;
  /**
   * A kit's pads that have settings of their own (level, tune, pan, saturator, velocity curve, pitch
   * envelope, filter, one-shot or gated: see packages/session/src/kit-pads.ts), by key. Only those
   * that set something: a kit without them plays as it always did.
   */
  pads?: KitPadSettings[];
}

/**
 * Audio heard from one region on an audio track, in frames of the song's timeline. Where regions
 * overlap only the top one plays, so a region may be heard in pieces.
 */
export interface ClipSpec {
  /** The audio it plays (a file, or a file stretched). */
  key: string;
  /** The stretch of song this piece plays. */
  start: number;
  end: number;
  /** The frame in that audio heard at `start`. */
  source: number;
  /** The whole region (fades are measured from its edges). */
  regionStart: number;
  regionEnd: number;
  /** Linear. */
  gain: number;
  fadeIn: number;
  fadeOut: number;
  /**
   * Where it meets the piece before or after it of the same region (a note edit's patch, notes/plan.ts):
   * the two join sample to sample, with no ramp there.
   */
  seamIn?: true;
  seamOut?: true;
  /**
   * A piece that plays a patch: the recording it's a part of (its key) and that recording's frame at
   * `start`. A ramp where the piece starts or stops is where the recording would have one.
   */
  base?: string;
  at?: number;
}

/** An audio track's input: what it monitors and records. */
export interface InputSpec {
  num: number;
  /** First input channel, and how many. */
  input: number;
  channels: 1 | 2;
  monitor: boolean;
  record: boolean;
  /**
   * Automatic monitoring: an armed track's input, monitored, is heard while the song is stopped or
   * recording, and not while it plays back (the takes are heard then instead).
   */
  auto?: boolean;
}

/** A meter from a tick on: its beat and bar in ticks. */
export interface MeterSpan {
  tick: number;
  beatTicks: number;
  barTicks: number;
}

export interface TempoSegment {
  frame: number;
  tick: number;
  framesPerTick: number;
}

/** A planned part (a Performance instrument's, Glass's), from the compiler. */
export type { PartPlans } from './parts.ts';

/**
 * Rendering ahead (ahead.ts): the shared memory the engines hand sound over through, how many
 * connections its data holds, how many workers there are, and which one this engine is (-1: the
 * audio thread).
 */
export interface AheadSpec {
  control: SharedArrayBuffer;
  data: SharedArrayBuffer;
  edges: number;
  workers: number;
  self: number;
  /** Recordings played from the device's storage (stream.ts): the pages the engines read them through. */
  stream?: StreamSpec;
}

/**
 * The memory recordings played from the device's storage are read through (stream.ts): pages of
 * their frames in slots, each engine its own share of the slots, filled by whoever reads the store.
 */
export interface StreamSpec {
  /** The slots' frames, one slot after another (STREAM_SLOT_FLOATS floats each). */
  data: SharedArrayBuffer;
  /** Counters, then each slot's state, file and page. */
  slots: SharedArrayBuffer;
  /** Slots each engine has: the audio thread's, then each worker's. */
  shares: number[];
  /** Frames a worker reads ahead of where the song plays (and where it goes around a cycle). */
  ahead: number;
}

export type ToWorklet =
  | {
      type: 'init';
      ring: SharedArrayBuffer | null;
      meters: SharedArrayBuffer | null;
      transport: SharedArrayBuffer | null;
      ahead?: AheadSpec | null;
    }
  /**
   * Rendering ahead: who plays each strip, by channel number (a worker's index, or -1 for the
   * audio thread; the master is always the audio thread's).
   */
  | { type: 'ahead'; owners: number[] }
  /** Rendering ahead: room for more connections, from the block this is taken in at. */
  | { type: 'aheadData'; data: SharedArrayBuffer; edges: number }
  | { type: 'graph'; graph: GraphSpec }
  /**
   * The mixer's settings alone have moved (a fader, a balance, a mute, a solo, a send's level, a
   * plugin's knobs): just those, where a `graph` would say the whole mix again. Whoever sends it
   * knows the engine takes it (an engine from before it takes the graph).
   */
  | { type: 'mix'; changes: MixChange[]; soloed?: string[] | null }
  /**
   * A hand takes a control (`on`) or lets it go: a strip's setting by its lane's param ("volume",
   * "pan", "mute", "distance", "send:<bus id>", "fx:<plugin id>:<parameter id>"). While it's held
   * the setting as set is heard in place of its lane, from where the lane had it; let go as the song
   * plays, the lane takes over again in 100 ms. Kept through graphs and `mix` messages. Only sent to
   * an engine that takes it (one from before lets it go by).
   */
  | { type: 'touch'; num: number; param: string; on: boolean }
  | { type: 'sequence'; num: number; events: Float64Array }
  /** `meters`: where each meter starts (older engines click the first meter's beat throughout). */
  | { type: 'tempo'; segments: TempoSegment[]; ppq: number; beatTicks: number; barTicks: number; meters?: MeterSpan[] }
  | { type: 'sampler'; spec: SamplerSpec }
  /** No track plays this instrument any more: its samples are let go. */
  | { type: 'forgetSampler'; key: string }
  /** A Convolution Reverb's response, prepared (transferred). */
  | { type: 'impulse'; key: string; data: PreparedImpulse }
  /** No plugin plays this response any more: it's let go (engines before it keep it). */
  | { type: 'forgetImpulse'; key: string }
  /**
   * Audio for clips: one or two channels at the context's rate (transferred), all of one kind.
   * 16-bit channels are a recording held small (a phone's): `scale` is what one step of theirs is
   * worth, a power of two so they play exactly as the floats they stand for (without it, a full
   * scale of 32768, as samples'). Floats are played as they are, and `scale` isn't read.
   */
  | { type: 'audio'; key: string; channels: SampleFrames[]; scale?: number }
  /**
   * A clip's audio played from the device's storage (stream.ts), in place of holding it: the store's
   * number for its file, its length and its channels (rendering ahead only; it replaces an `audio`
   * under the key, and an `audio` replaces it).
   */
  | { type: 'stream'; key: string; file: number; frames: number; channels: number }
  | { type: 'forgetAudio'; key: string }
  /**
   * A track's clips. `fade`: frames to crossfade from the clips it played to these, both playing
   * meanwhile (the studio's, when a note edit's patch comes in or goes, so the switch doesn't click);
   * absent, or with the song stopped, they take over at once (a bounce never fades). Clips that come
   * while a crossfade is under way wait for it to end.
   */
  | { type: 'clips'; num: number; clips: ClipSpec[]; fade?: number }
  /**
   * A stretch of a track's audio heard now, once, through its channel, while the song is stopped (the
   * Notes view's audition: a note as it sounds edited). `clips` are laid out from the audition's own
   * frame 0 and play audio the engine already holds (a recording, a patch). They take over from one
   * still sounding, which fades out over 10 ms; an empty list stops it, and so does the song starting.
   * `follow`: they're the stretch sounding, edited again (a note being dragged), and take over from the
   * frame it has got to, fading in as it fades out, instead of from their start. The engine that plays
   * live notes plays it (the audio thread, not a worker rendering ahead). Engines from before it let it
   * go by (and before `follow`, start again from the top).
   */
  | { type: 'audition'; num: number; clips: ClipSpec[]; follow?: boolean }
  | { type: 'inputs'; tracks: InputSpec[] }
  /** The articulation a track's live notes play on (its index: 0 the instrument's own, 1 its first articulation…). */
  | { type: 'liveArt'; num: number; art: number }
  /** Punching in and out while playing. */
  | { type: 'record'; on: boolean }
  /**
   * `cmd` numbers transport commands, so the page knows when the audio thread has caught up. Played
   * live (`transportFades`), a stop, a locate while playing and a cycle's jump fade what was playing
   * out over 15 ms, and a recording under way where the song lands fades in; 'panic' ends a fade at once.
   * `end`: a render's, the frame the song ends on: what plays along with it (an arpeggio, the drummer)
   * begins nothing from there.
   */
  | { type: 'play'; frame: number; record: boolean; countIn: number; cmd?: number; end?: number }
  | { type: 'stop'; cmd?: number }
  /** `same`: the playhead's own place in the music, whose frame a new tempo has moved. */
  | { type: 'locate'; frame: number; cmd?: number; same?: boolean }
  /** `wrap`: a loop being rendered, whose notes ring on across the jump (their ends come around again). */
  | { type: 'cycle'; on: boolean; start: number; end: number; wrap?: boolean }
  /** A track's planned part (null: it has none). */
  | { type: 'plans'; num: number; plans: import('./parts.ts').PartPlans | null }
  /** Sample files of a Performance instrument (`pack/name`), by their index in its manifest. */
  | { type: 'performance'; key: string; samples: { index: number; left: Float32Array; right: Float32Array }[] }
  /** No part plays this Performance instrument any more: its sample files are let go (engines before it keep them). */
  | { type: 'forgetPerformance'; key: string }
  /**
   * `sound`: the click's (engines before it play the beep); `audition`: one click now, to hear the
   * sound and level being chosen.
   */
  | { type: 'metronome'; on: boolean; level: number; sound?: import('./click.ts').ClickSound; audition?: boolean }
  /** Live MIDI without shared memory (and the AI's played notes): [status, d1, d2, track num]… */
  | { type: 'live'; events: number[] }
  | { type: 'panic' }
  /** Answered with a pong once everything sent before it has been taken in. */
  | { type: 'ping'; id: number }
  | { type: 'lowLatency'; on: boolean }
  /** The studio's Listen: the mix as a mode plays it, after the master (monitor.ts); "off" for as it is. */
  | { type: 'monitor'; mode: string }
  /** Count overloads from zero again. */
  | { type: 'resetLoad' }
  /** A plugin window is open: report that plugin's own gain reduction in its channel's meter. */
  | { type: 'watch'; num: number; plugin: string };

export type FromWorklet =
  | { type: 'ready' }
  /** Without shared memory: the transport and meters, a few times a second. */
  /**
   * `scope`: the open plugin window's readings, and `inputs`: the inputs' levels (from INPUT_AT, a
   * channel's INPUT_FLOATS each), where the meters sent stop short of them (HO[LO] Engine's).
   */
  | { type: 'state'; transport: Float64Array; meters: Float32Array; scope?: Float32Array; inputs?: Float32Array }
  | { type: 'error'; message: string }
  | { type: 'pong'; id: number }
  /**
   * Audio recorded on a track, a second at a time: `frame` is the song frame its first sample was
   * captured at (the round trip not yet taken off); `last` ends the take.
   */
  | { type: 'recorded'; num: number; take: number; frame: number; channels: Float32Array[]; last: boolean };
