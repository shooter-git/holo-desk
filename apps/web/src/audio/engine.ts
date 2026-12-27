/**
 * The audio engine as the rest of the app sees it: starts the AudioContext and the audio thread,
 * keeps the audio thread's copy of the song in step with the session, plays, stops and records,
 * and answers "where is the playhead" and "how loud is this channel" without a round trip.
 */

import {
  type AheadPool,
  type AheadTiming,
  aheadPartGuess,
  aheadTrackGuess,
  type ClickSound,
  clipKey,
  compileClips,
  compileGraph,
  compileTempo,
  compileTrack,
  EV_OFF,
  EV_ON,
  EVENT_INTS,
  EVENT_SIZE,
  type FromWorklet,
  frameToTick,
  type GraphSpec,
  graphKits,
  type ImpulseSource,
  INPUT_AT,
  INPUT_FLOATS,
  type InputSpec,
  impulseBuffers,
  instrumentSpec,
  isPlanned,
  METER_FLOATS,
  METERS_LENGTH,
  type MonitorMode,
  meterTicks,
  mixChanges,
  type PartPlans,
  type PatchJob,
  type PerformanceManifest,
  partArticulations,
  partInstruments,
  partSamples,
  pluginClips,
  RING_EVENTS,
  RING_HEADER,
  RING_INTS,
  regionPatches,
  type SampleFrames,
  type SamplerSpec,
  SCOPE_AT,
  SCOPE_FLOATS,
  type StreamSpec,
  sampleScale,
  scopeTag,
  sharedImpulse,
  songClips,
  songImpulses,
  songPatches,
  streamCounts,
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
  tickToFrame,
  toShared,
} from '@holo/engine';
import type { CompanionDevice } from '@holo/engine/companion';
import {
  type AudioClip,
  type AudioNotes,
  barToTick,
  frozenState,
  type PlayMap,
  type Project,
  performed,
  playedAt,
  playedTimes,
  playMap,
  projectEnd,
  soundingInstrument,
  type Track,
  tickToBarBeat,
  writtenAt,
} from '@holo/session';
import { aheadThreads, loadAheadScale, loadAheadTimings, saveAhead, startAhead, warmAhead } from './ahead.ts';
import { auditionClips, auditionPatches, auditionRange } from './audition.ts';
import { type Compact, compactClip } from './compact.ts';
import { companion, STUDIO_ENGINE } from './companion.ts';
import { engineRate } from './engine-rate.ts';
import { audioFiles } from './files.ts';
import { hosted } from './hosted.ts';
import type { ImpulseMade } from './impulse.worker.ts';
import ImpulseWorker from './impulse.worker.ts?worker';
import { keepImpulse } from './impulse-cache.ts';
import { Latest } from './latest.ts';
import { type Listening, listeningCopy } from './listening.ts';
import { OnceAFrame } from './once-a-frame.ts';
import {
  forgetSampleFiles,
  type InstrumentMap,
  impulseAsk,
  instrumentManifest,
  sampleFile,
  stalePack,
} from './pack-files.ts';
import { PatchStore } from './patch-store.ts';
import { PatchRenderer, type PatchWorker, patchesWithin, planPatches, recordingOf } from './patches.ts';
import PlanPart from './plan.worker.ts?worker';
import { PartPlanner } from './planner.ts';
import { streamStore } from './store.ts';
import { copyOf, streamKey } from './stream-file.ts';
import { type StreamChoice, streamShares, streamsClip, streamsOnDevice } from './stream-policy.ts';
import processorUrl from './worklet/processor.ts?worker&url';

export type LatencyMode = 'lowest' | 'balanced' | 'safe';

/** An audio context at the engine's rate for this device (engineRate). */
async function openContext(
  hint: AudioContextLatencyCategory | number,
  song?: number,
  chosen?: number | null,
): Promise<AudioContext> {
  const ctx = new AudioContext({ latencyHint: hint });
  const rate = engineRate(ctx.sampleRate, song, chosen);
  if (rate === ctx.sampleRate) return ctx;
  try {
    const paced = new AudioContext({ latencyHint: hint, sampleRate: rate });
    await ctx.close().catch(() => undefined);
    return paced;
  } catch {
    // (a browser that won't run at another rate than the device's: the device's it is)
    return ctx;
  }
}

/** Workers making halls (or planning parts) at once on a device of `cores`: three on a computer with eight or more, else one. */
function impulseWorkersFor(cores: number): number {
  return cores >= 8 ? Math.min(3, cores - 2) : 1;
}

/** How long an instrument no track plays keeps its samples (an undo often brings it back). */
const FORGET_AFTER = 30_000;

/**
 * What waits out that grace besides samplers, by its key under a prefix no sampler key has: a hall
 * (a Convolution Reverb's or Shimmer's response) no plugin plays, a Performance instrument no part plays.
 */
const HALL = '\u0000hall:';
const PERFORMANCE = '\u0000performance:';

/**
 * Seconds a track's clips crossfade over when a note edit's patch comes in or goes while the song
 * plays (A/B, an edit's sound arriving, an edit undone). The two sides are one voice at two pitches:
 * over 5 ms, where they were out of phase, the sound dipped by as much as 6 dB at once; over 20 ms,
 * started where they agree (the engine finds where), it's a quick blend.
 */
const PATCH_FADE_S = 0.02;
/** How long the engines keep a patch the song no longer plays, ms (the crossfade away from it, and the workers' lead). */
const PATCH_FORGET_AFTER = 1000;
/** How long past an audition's end the patches it plays are kept with the engines, ms (rendering ahead, messages arrive a few blocks late). */
const AUDITION_KEEP = 500;

/** Whether this page has shared memory (cross-origin isolated). */
const sharedMemory = () => globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined';

/** The audio thread's and the workers' scripts into the browser's cache, so the Start click doesn't wait for them. */
export function warmEngine(): void {
  if (typeof fetch !== 'function') return;
  void fetch(processorUrl).catch(() => undefined);
  warmAhead();
}

let isolationWarned = false;

const HINT: Record<LatencyMode, AudioContextLatencyCategory | number> = {
  lowest: 0,
  balanced: 'interactive',
  safe: 'playback',
};

export interface LatencyInfo {
  /** The browser's own processing latency, ms. */
  base: number;
  /** From the audio thread to your ears (the device and the OS), ms. */
  output: number;
  sampleRate: number;
  /** Shared memory in use: live MIDI skips the message queue. */
  sharedMemory: boolean;
  /** HO[LO] Engine's device, while the companion plays (the browser's figures don't count then). */
  companion: CompanionDevice | null;
}

/** A take recorded on an audio track, ready to keep. */
export interface RecordedTake {
  trackId: string;
  /** Song frame of its first sample, before the round trip is taken off. */
  frame: number;
  channels: Float32Array[];
  sampleRate: number;
}

/** Where the audio thread's messages go: the worklet's port, or HO[LO] Engine. */
interface EnginePort {
  postMessage(msg: ToWorklet, transfer?: Transferable[]): void;
}

const NO_IDS: ReadonlySet<string> = new Set();

export class AudioEngine {
  ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private port: EnginePort | null = null;
  /** HO[LO] Engine plays (this context then only decodes, at the companion's rate). */
  remote = false;
  private ring: Int32Array | null = null;
  private meters: Float32Array<ArrayBufferLike> = new Float32Array(METERS_LENGTH);
  private transport: Float64Array<ArrayBufferLike> = new Float64Array(TRANSPORT_FLOATS);
  private nums = new Map<string, number>();
  private nextNum = 1;
  /** Numbers whose track or bus has left the song: used again, lowest first (the engine has room for METER_CHANNELS). */
  private freeNums: number[] = [];
  private sentTracks = new Map<string, Track['regions']>();
  /** The tempo and meter lists the audio thread has (the session shares what an edit leaves alone, so the same lists are the same tempo). */
  private sentTempo: { tempo: Project['tempo']; meter: Project['meter'] } | null = null;
  /** Goes up with each tempo map sent: the cycle's frames and the graph's automation depend on it. */
  private tempoGen = 0;
  private sentGraph = '';
  /** The graph the engines have (as last sent whole, with the mixer's settings sent since). */
  private sentMix: GraphSpec | null = null;
  /** What the graph was last compiled from: the same lists make the same graph. */
  private graphFrom: {
    tracks: Project['tracks'];
    buses: Project['buses'];
    master: Project['master'];
    tempoGen: number;
    listen: string;
  } | null = null;
  /** Listen's A/B and streaming level: what the graph plays instead of the mix as it is (none: the mix). */
  private listening: Listening | null = null;
  private sentCycle = '';
  /** The song last brought up to date (the same one again has nothing new). */
  private synced: Project | null = null;
  /** A gesture's sync left planned parts for its end. */
  private partsDeferred = false;
  /** A gesture's changes on their way to the audio thread (see syncSoon). */
  private readonly following = new OnceAFrame<Project>((p) => this.syncNow(p, true));
  segments: TempoSegment[] = [{ frame: 0, tick: 0, framesPerTick: 25 }];
  /** The song as written: what the studio shows and edits. */
  private project: Project | null = null;
  /**
   * How the song as written plays (its repeats and jumps), null when straight through. The audio
   * thread plays the song as heard, so its frames and ticks are the played song's; the studio's
   * ticks are the written song's, and go between them here.
   */
  private map: PlayMap | null = null;
  /** The played song's cycle. */
  private cycle: Project['cycle'] | null = null;
  private liveFallback: number[] = [];
  private liveScheduled = false;
  private samplers = new Set<string>();
  /** How many microphones each loaded instrument sounds a hit on (what a hit costs, rendering ahead). */
  private samplerMics = new Map<string, number>();
  /**
   * Samplers whose samples are in shared memory, and the rate they were loaded at: they outlive the
   * threads, so a restart at the same rate needn't load them again.
   */
  private kept = new Map<string, { spec: SamplerSpec; rate: number }>();
  /**
   * The song's clips as the audio thread was handed them in shared memory, by clip and rate: a new
   * audio thread (new latency settings) is handed the same, where a clip decoded again would be held
   * twice until the browser let go of the first.
   */
  private keptAudio = new Map<string, { channels: SampleFrames[]; scale?: number }>();
  /**
   * A phone's or a tablet's recordings are held as 16-bit, half the memory (compact.ts): set by the
   * app before the audio starts, as the rate is.
   */
  compactRecordings = false;
  /** The clips the engines hold as 16-bit, by key (the patch workers render from floats: `recordings` has none of these). */
  private compactSent = new Set<string>();
  /**
   * Settings › Audio's "Play recordings from" (stream-policy.ts): set by the app before the audio
   * starts, as the rate is.
   */
  streamChoice: StreamChoice = 'auto';
  /** Whether the audio running now plays recordings from the device's storage (store.ts). */
  private streaming = false;
  /** Clips the engines play from the device's storage, by key: each one's key in the store. */
  private streamSent = new Map<string, string>();
  /** Clips sent to be played from the device's storage (found or being written), by key: each one's key in the store. */
  private streamIntent = new Map<string, string>();
  /**
   * Clips played from the device's storage until their notes were edited (held now, holdRecording):
   * each one's file kept open in the store, to be played from again once the edits are gone (restream).
   */
  private streamParked = new Map<string, string>();
  /** Called when the device's storage is full (the app lets go of what nothing wants now: kept-audio.ts). */
  storageFull: (() => Promise<void>) | null = null;
  /**
   * Asked when a recording can't be written to the device's storage even with all else let go of
   * (app/heavy-songs.ts asks): 'without' leaves its tracks out on this device, 'anyway' holds it in
   * memory instead. Unset: held, as ever.
   */
  noRoom: ((ask: NoRoom) => Promise<'without' | 'anyway'>) | null = null;
  private streamFailures: (() => void) | null = null;
  /** Sampler keys the song's tracks play (as of the last graph). */
  private usedSamplers = new Set<string>();
  /** Samplers no track plays, and since when: let go after a grace (and halls and Performance data, prefixed). */
  private unused = new Map<string, number>();
  private unusedTimer: ReturnType<typeof setTimeout> | null = null;
  private restartListeners = new Set<(keys: string[]) => void>();
  private forgetListeners = new Set<(keys: string[]) => void>();
  private errorListeners = new Set<(message: string) => void>();
  latencyMode: LatencyMode = 'balanced';
  /** The rate Settings › Audio asks for (null: the device's own, as engineRate has it). */
  chosenRate: number | null = null;
  private lowLatency = true;
  private monitorMode: MonitorMode = 'off';
  /** The sound device to play through ('' = the system's default). */
  private output = '';
  private idleTick = 0;
  /** Clip audio the audio thread has (or is being given), by key. */
  private audioSent = new Set<string>();
  /** The tracks the engines have clips for, by id (a frozen track's render among them, while it plays it). */
  private clipsSent = new Set<string>();
  /** Clip audio the engines have (loaded and handed over), by key. */
  private audioLoaded = new Set<string>();
  /** Rendering ahead, the recordings the engines read in shared memory, by key: the patch workers read them too. */
  private recordings = new Map<string, Float32Array[]>();
  /** Note edits' patches: rendered on workers as the song asks for them, and kept a while (patches.ts). */
  private patchRenderer: PatchRenderer | null = null;
  /** Patch audio the engines have, by key. */
  private patchSent = new Set<string>();
  /** The patches the song plays, by key (as last planned). */
  private patchWanted = new Set<string>();
  /** The recordings those are rendered from, by key. */
  private patchBases = new Set<string>();
  /** Patches the song no longer plays, and since when: the engines let go of them a second later. */
  private patchUnused = new Map<string, number>();
  private patchTimer: ReturnType<typeof setTimeout> | null = null;
  private patchSoonTimer: ReturnType<typeof setTimeout> | null = null;
  /** Recordings decoded again for the patch workers (the audio thread was given its own whole), on their way. */
  private patchLoading = new Map<string, object>();
  /** The patches each audio track's clips were last compiled with (those the engines had then). */
  private clipsReady = new Map<string, string>();
  /** The region the Audio Editor shows: its patches are rendered first. */
  private patchFocus: string | null = null;
  private patchListeners = new Set<() => void>();
  /** Goes up whenever the patches' state does (what the Notes view reads). */
  patchVersion = 0;
  /**
   * The audition last sent (hearNote): the patches it plays, kept with the engines till it's over, its
   * clips as text (the same again, as a drag's patch comes in, isn't sent again), and the note it's of
   * (its track, its number and where it starts: a drag's next follows it).
   */
  private heard: { keys: Set<string>; until: number; text: string; track: string; index: number; from: number } | null =
    null;
  /**
   * A note being dragged in the Notes view (previewNote): its track and region, the region's recording
   * as the drag leaves its notes, the note, and the patches its audition plays. `released`: the drag is
   * over, and the note is heard once more when they're in.
   */
  private previewing: {
    track: string;
    region: string;
    clip: AudioClip;
    index: number;
    jobs: PatchJob[];
    released: boolean;
  } | null = null;
  /** The recording the region shown in the Notes view plays: held by the patch workers, for a drag's patches. */
  private previewBase: { key: string; base: PatchJob['base'] } | null = null;
  /** Convolution Reverb responses the audio thread has (or is being given), by key. */
  private impulsesSent = new Set<string>();
  private sentInputs = '';
  /** Whether an audio track listens to an input (armed, or monitoring it). */
  get listens(): boolean {
    return this.sentInputs !== '';
  }
  /** The track list the inputs were last worked out from. */
  private inputTracks: Project['tracks'] | null = null;
  /** Automatic monitoring (on this device): an armed track's monitored input isn't heard while the song plays back. */
  private autoMonitor = true;
  /** Armed tracks not monitored, by id: their meters show their input (nothing else would show it). */
  private unheardInputs = new Map<string, number>();
  private inputDevice = '';
  private inputStream: MediaStream | null = null;
  private inputSource: MediaStreamAudioSourceNode | null = null;
  private inputWanted = false;
  /** An armed track records it (else it's only monitored). */
  private inputRecorded = false;
  private inputOpening: Promise<void> | null = null;
  private inputNotWaitedFor: Promise<void> | null = null;
  private takes = new Map<string, { num: number; frame: number; chunks: Float32Array[][] }>();
  private takeListeners = new Set<(take: RecordedTake) => void>();
  private inputListeners = new Set<(message: string) => void>();
  /** Rendering ahead: workers on the other cores play the song ahead of the playhead (null: the audio thread plays it all). */
  private ahead: AheadPool | null = null;
  private aheadTimer: ReturnType<typeof setInterval> | null = null;

  get started(): boolean {
    return this.ctx !== null && (this.remote || this.ctx.state === 'running');
  }

  /**
   * Must be called from a user gesture (a click or a key) the first time. `chosen`: the rate
   * Settings › Audio asks for (null: the device's own); HO[LO] Engine plays at its device's.
   */
  async start(mode: LatencyMode = this.latencyMode, chosen: number | null = this.chosenRate): Promise<void> {
    const remote = companion.device;
    if (
      this.ctx &&
      this.latencyMode === mode &&
      (remote !== null || this.chosenRate === chosen) &&
      this.remote === (remote !== null) &&
      this.sampleRate === (remote?.rate ?? this.sampleRate) &&
      this.streaming === this.streamsWanted(remote !== null)
    ) {
      if (!this.remote && this.ctx.state !== 'running') await this.ctx.resume();
      return;
    }
    // the playhead stays where it was (a link to a bar, or a restart with new latency settings)
    const keep = this.positionTick();
    if (this.ctx) await this.close();
    this.idleTick = keep;
    this.latencyMode = mode;
    this.chosenRate = chosen;
    if (remote) {
      // HO[LO] Engine plays: this context decodes the samples at its rate and plays nothing
      this.ctx = new AudioContext({ sampleRate: remote.rate });
      // (suspended, it holds no sound device: HO[LO] Engine may want it to itself)
      void this.ctx.suspend();
      this.remote = true;
      this.port = companion;
      companion.onmessage = (msg) => this.onMessage(msg);
      this.ring = null;
      this.meters = new Float32Array(METERS_LENGTH);
      this.transport = new Float64Array(TRANSPORT_FLOATS);
      // (HO[LO] Engine renders ahead on its own threads, laid out by itself, from what it's sent)
      this.stallsSeen = this.ioStallsSeen = 0;
      // (and holds what it plays: nothing from the device's storage)
      this.setStreaming(null);
      this.post({ type: 'init', ring: null, meters: null, transport: null });
      this.resend();
      this.locate(Math.max(0, keep));
      return;
    }
    const ctx = await openContext(HINT[mode], this.project?.sampleRate, chosen);
    await ctx.audioWorklet.addModule(processorUrl);
    const node = new AudioWorkletNode(ctx, 'holo-engine', {
      // the input is for audio tracks: monitoring and recording
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.connect(ctx.destination);
    node.port.onmessage = (e: MessageEvent<FromWorklet>) => this.onMessage(e.data);
    const shared = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined';
    if (!shared && window.isSecureContext && !isolationWarned) {
      isolationWarned = true;
      console.warn(
        '[engine] This page is not cross-origin isolated (no Cross-Origin-Opener-Policy / Cross-Origin-Embedder-Policy headers): without shared memory, live MIDI and the meters go by message, and the song is not rendered ahead on worker threads.',
      );
    }
    let ring: SharedArrayBuffer | null = null;
    let meters: SharedArrayBuffer | null = null;
    let transport: SharedArrayBuffer | null = null;
    if (shared) {
      ring = new SharedArrayBuffer(RING_INTS * 4);
      meters = new SharedArrayBuffer(METERS_LENGTH * 4);
      transport = new SharedArrayBuffer(TRANSPORT_FLOATS * 8);
      this.ring = new Int32Array(ring);
      this.meters = new Float32Array(meters);
      this.transport = new Float64Array(transport);
    }
    this.ctx = ctx;
    this.node = node;
    // with shared memory, the song plays ahead on the other cores and only the master (and what's
    // played live) on the audio thread
    const threads = shared ? aheadThreads() : 0;
    if (threads > 0) {
      this.stallsSeen = this.ioStallsSeen = 0;
      // (recordings from the device's storage, when this device plays them so: slots for every engine)
      const streams = this.streamsWanted(false);
      this.ahead = startAhead(
        threads,
        ctx.sampleRate,
        (message) => {
          for (const fn of this.errorListeners) fn(message);
        },
        streams ? streamShares(threads, ctx.sampleRate) : undefined,
      );
      // what this device learned of its own speed the last time (the layout's guesses come from another's)
      this.ahead.setCalibration(loadAheadScale() ?? {});
      this.aheadSong = null;
      // when a worker has too much to do (the first layout is a guess), the strips laid out again;
      // and what the strips take as they play, kept for the next time the song is opened here
      let ticks = 0;
      this.aheadTimer = setInterval(() => {
        for (const m of this.ahead?.check(this.playing, performance.now()) ?? []) this.post(m);
        if (this.playing && ++ticks % 8 === 0) this.keepAhead();
      }, 2000);
    }
    this.setStreaming(this.ahead?.stream ?? null);
    this.port = node.port;
    // (the workers have their own init: post() would hand them this one too)
    node.port.postMessage({ type: 'init', ring, meters, transport, ahead: this.ahead?.spec(-1) ?? null });
    this.resend();
    if (this.output) await this.setOutput(this.output).catch(() => undefined);
    this.locate(Math.max(0, keep));
    if (ctx.state !== 'running') await ctx.resume();
  }

  /** A new audio thread (or HO[LO] Engine) knows nothing yet: the whole song again. */
  private resend(): void {
    this.sentTracks.clear();
    this.sentParts.clear();
    this.perfSent.clear();
    this.sentTempo = null;
    this.graphFrom = null;
    this.synced = null;
    this.inputTracks = null;
    this.sentGraph = this.sentCycle = this.sentInputs = '';
    this.sentMix = null;
    this.audioSent.clear();
    this.audioLoaded.clear();
    this.clipsSent.clear();
    this.recordings.clear();
    this.compactSent.clear();
    // (the store's files let go of: those played from it again are found again, at once)
    for (const stored of new Set([
      ...this.streamSent.values(),
      ...this.streamIntent.values(),
      ...this.streamParked.values(),
    ]))
      streamStore.release(stored);
    this.streamSent.clear();
    this.streamIntent.clear();
    this.streamParked.clear();
    // note edits: the engines have no patches, and the workers' recordings go (perhaps at another
    // rate); those rendered are kept, under keys that say their rate
    this.patchSent.clear();
    this.patchUnused.clear();
    this.patchLoading.clear();
    this.clipsReady.clear();
    this.patchRenderer?.releaseAll();
    this.impulsesSent.clear();
    this.closeInput();
    // a new audio thread needs its samples again: those in shared memory are handed over as they
    // are (the memory outlives the threads); whoever loaded the rest loads them anew
    const again: string[] = [];
    const keys = [...this.samplers];
    this.samplers.clear();
    for (const key of keys) {
      // (samples are at the rate they were loaded at: at another, they're loaded again)
      const kept = this.kept.get(key);
      if (kept && kept.rate === this.sampleRate) this.addSampler(kept.spec, kept.rate);
      else {
        this.kept.delete(key);
        again.push(key);
      }
    }
    if (again.length) for (const fn of this.restartListeners) fn(again);
    if (this.project) this.sync(this.project);
    this.post({ type: 'lowLatency', on: this.lowLatency });
    this.post({ type: 'monitor', mode: this.monitorMode });
  }

  async close(): Promise<void> {
    this.closeInput();
    if (this.aheadTimer) clearInterval(this.aheadTimer);
    this.aheadTimer = null;
    this.setStreaming(null);
    this.ahead?.close();
    this.ahead = null;
    this.node?.disconnect();
    if (this.remote) companion.onmessage = null;
    await this.ctx?.close();
    this.ctx = null;
    this.node = null;
    this.port = null;
    this.remote = false;
    this.ring = null;
  }

  onError(fn: (message: string) => void): () => void {
    this.errorListeners.add(fn);
    return () => this.errorListeners.delete(fn);
  }

  private onMessage(msg: FromWorklet): void {
    if (msg.type === 'state') {
      this.transport.set(msg.transport);
      this.meters.set(msg.meters);
      // (HO[LO] Engine sends the open window's readings apart from the meters; none: the window has none)
      if (msg.scope) this.meters.set(msg.scope.subarray(0, SCOPE_FLOATS), SCOPE_AT);
      else if (msg.meters.length <= SCOPE_AT) this.meters[SCOPE_AT] = 0;
      // the inputs' levels: with the meters, apart from them (HO[LO] Engine's), or none (no track listens)
      if (msg.inputs) {
        const inputs = msg.inputs.subarray(0, this.meters.length - INPUT_AT);
        this.meters.set(inputs, INPUT_AT);
        this.meters.fill(0, INPUT_AT + inputs.length);
      } else if (msg.meters.length <= INPUT_AT) this.meters.fill(0, INPUT_AT);
    } else if (msg.type === 'error') {
      for (const fn of this.errorListeners) fn(msg.message);
    } else if (msg.type === 'recorded') {
      this.onRecorded(msg);
    }
  }

  private onRecorded(msg: Extract<FromWorklet, { type: 'recorded' }>): void {
    const id = `${msg.num}:${msg.take}`;
    let take = this.takes.get(id);
    if (!take) {
      take = { num: msg.num, frame: msg.frame, chunks: [] };
      this.takes.set(id, take);
    }
    if (take.frame < 0) take.frame = msg.frame;
    if (msg.channels[0]?.length) take.chunks.push(msg.channels);
    if (!msg.last) return;
    this.takes.delete(id);
    const total = take.chunks.reduce((n, c) => n + (c[0]?.length ?? 0), 0);
    const trackId = [...this.nums].find(([, n]) => n === take.num)?.[0];
    if (!total || !trackId || take.frame < 0) return;
    const count = take.chunks[0]?.length ?? 1;
    const channels = Array.from({ length: count }, () => new Float32Array(total));
    let at = 0;
    for (const chunk of take.chunks) {
      for (let c = 0; c < count; c++) (channels[c] as Float32Array).set(chunk[c] as Float32Array, at);
      at += chunk[0]?.length ?? 0;
    }
    const done: RecordedTake = { trackId, frame: take.frame, channels, sampleRate: this.sampleRate };
    for (const fn of this.takeListeners) fn(done);
  }

  /** Audio takes, as each finishes. */
  onTake(fn: (take: RecordedTake) => void): () => void {
    this.takeListeners.add(fn);
    return () => this.takeListeners.delete(fn);
  }

  /** The input couldn't open (no permission, no device). */
  onInputError(fn: (message: string) => void): () => void {
    this.inputListeners.add(fn);
    return () => this.inputListeners.delete(fn);
  }

  private post(msg: ToWorklet, transfer: Transferable[] = []): void {
    if (this.ahead) {
      // every engine takes in the same messages, in the same order (samples and the like are in
      // shared memory, so nothing big is copied)
      this.ahead.post(msg);
      this.node?.port.postMessage(msg);
      return;
    }
    this.port?.postMessage(msg, transfer);
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  /** A stable number for a track or bus: meters and live MIDI address channels by it. */
  numOf(id: string): number {
    let n = this.nums.get(id);
    if (n === undefined) {
      n = this.freeNums.pop() ?? this.nextNum++;
      this.nums.set(id, n);
    }
    return n;
  }

  /**
   * The numbers of tracks and buses no longer in the song, free to be used again: a tab that opens
   * song after song (or a song whose tracks come and go) stays within the numbers the engine has
   * room for. The engine takes a number under another track's id as a new track.
   */
  private releaseNums(project: Project): void {
    const kept = new Set<string>();
    for (const t of project.tracks) kept.add(t.id);
    for (const b of project.buses) kept.add(b.id);
    let freed = false;
    for (const [id, n] of this.nums) {
      if (kept.has(id)) continue;
      this.nums.delete(id);
      this.freeNums.push(n);
      // (should it come back, an undo say, it is a new track to the engine: its notes go out again)
      this.sentTracks.delete(id);
      this.sentArts.delete(id);
      this.sentParts.delete(id);
      // a part still being planned for it is out of date (its number may soon be another track's)
      this.partVersion.set(id, (this.partVersion.get(id) ?? 0) + 1);
      freed = true;
    }
    // (lowest first: pop takes from the end)
    if (freed) this.freeNums.sort((a, b) => b - a);
  }

  /** Bring the audio thread up to date with the session: only what changed is sent. */
  sync(project: Project): void {
    // (a full pass covers whatever a gesture still had waiting)
    this.following.drop();
    this.syncNow(project, false);
  }

  /**
   * A gesture's change (a fader, a knob, the tempo being dragged): the audio thread follows once a
   * frame, with the slow work (planning parts) left for the gesture's end. Where no frames are
   * drawn, the studio's tab hidden while a remote moves its faders, it follows at once.
   */
  syncSoon(project: Project): void {
    this.given = project;
    this.project = this.playedHere(project);
    this.following.ask(project);
  }

  /**
   * A hand takes a control of a track's, bus's or the master's (`on`) or lets it go: while it has it,
   * the setting as set is heard in place of its lane (recording automation over it). An engine that
   * doesn't take it (an older HO[LO] Engine) plays the lane.
   */
  touch(id: string, param: string, on: boolean): void {
    if (this.remote && companion.snapshot().matches !== true) return;
    // (the mix the hand has moved so far goes first: the engine starts the hand from there)
    this.following.flush();
    this.post({ type: 'touch', num: id === 'master' ? 0 : this.numOf(id), param, on });
  }

  /**
   * A hand on a Performance part's dynamics (the mod wheel, recording its Dynamics lane): heard at
   * `value` (0 to 1) in place of the part's curve, until null. An engine that doesn't take it (an
   * older HO[LO] Engine) plays the curve; the lane is recorded all the same.
   */
  dynamics(id: string, value: number | null): void {
    if (this.remote && companion.snapshot().matches !== true) return;
    this.post({ type: 'dynamics', num: this.numOf(id), value });
  }

  // ---- tracks this device leaves out ----

  /** The song as the studio last gave it (before what this device leaves out). */
  private given: Project | null = null;
  /** Tracks this device leaves out (app/heavy-songs.ts), or 'all' while a song is weighed first. */
  private heldBack: ReadonlySet<string> | 'all' = NO_IDS;
  private heardOf: { from: Project; held: ReadonlySet<string> | 'all'; out: Project } | null = null;
  private readonly heldTracks = new WeakMap<Track, Track>();

  /**
   * Leave tracks out on this device (a phone too small for the song): each played here as an inactive
   * track (nothing of it loaded, nothing played), the song itself as it is. 'all' leaves every track
   * out, while the studio works out what the song would hold here.
   */
  setHeldBack(held: ReadonlySet<string> | 'all'): void {
    if (held === this.heldBack) return;
    this.heldBack = held;
    this.heardOf = null;
    if (this.given) this.sync(this.given);
  }

  /** Whether recordings play from this device's storage now. */
  get streamsRecordings(): boolean {
    return this.streaming;
  }

  /** Whether this device leaves a track out (or every track, while a song is weighed). */
  heldBackHere(id: string): boolean {
    return this.heldBack === 'all' || this.heldBack.has(id);
  }

  /**
   * The song as this device plays it: the tracks it leaves out inactive (a track frozen to a current
   * render isn't one: its render costs next to nothing). The same object while nothing changes.
   */
  playedHere(written: Project): Project {
    const held = this.heldBack;
    if (held !== 'all' && !held.size) return written;
    if (this.heardOf?.from === written && this.heardOf.held === held) return this.heardOf.out;
    let changed = false;
    const tracks = written.tracks.map((t) => {
      if (t.inactive || (held !== 'all' && !held.has(t.id))) return t;
      if (held !== 'all' && t.frozen && frozenState(written, t.id) === 'fresh') return t;
      changed = true;
      let off = this.heldTracks.get(t);
      if (!off) {
        off = { ...t, inactive: true };
        this.heldTracks.set(t, off);
      }
      return off;
    });
    const out = changed ? { ...written, tracks } : written;
    this.heardOf = { from: written, held, out };
    return out;
  }

  /**
   * What changed is found by what the session shares: an edit keeps every list it leaves alone, so
   * the same tempo list, track list or regions are the same music, without reading through them.
   */
  private syncNow(given: Project, live: boolean): void {
    this.given = given;
    // (as this device plays it: the tracks it leaves out, inactive)
    const written = this.playedHere(given);
    this.project = written;
    if (written.tracks !== this.inactiveFrom) {
      this.inactiveFrom = written.tracks;
      this.inactive = new Set(written.tracks.filter((t) => t.inactive).map((t) => t.id));
    }
    this.rendered = written.tracks.some((t) => t.frozen)
      ? new Set(written.tracks.filter((t) => t.frozen && frozenState(written, t.id) === 'fresh').map((t) => t.id))
      : NO_IDS;
    // installed plugins: HO[LO] Engine here loads the ones the song plays on this computer
    hosted.sync(written);
    if (!this.port) return;
    const sr = this.sampleRate;
    // what plays: the song with its repeats played out (the very same song when it has none)
    const project = performed(written, hosted.plays);
    const map = playMap(written);
    if (project !== this.synced || (this.partsDeferred && !live)) {
      this.synced = project;
      if (!live) this.partsDeferred = false;
      if (!this.sentTempo || this.sentTempo.tempo !== project.tempo || this.sentTempo.meter !== project.meter) {
        const was = this.sentTempo ? this.playedTick() : null;
        // (where the playhead was in the music, when the repeats have changed)
        const tick = was !== null && map !== this.map ? playedAt(map, writtenAt(this.map, was).tick) : was;
        this.map = map;
        this.segments = compileTempo(project, sr);
        this.post({ type: 'tempo', segments: this.segments, ppq: 960, ...meterTicks(project) });
        this.sentTempo = { tempo: project.tempo, meter: project.meter };
        this.tempoGen++;
        this.sentTracks.clear();
        this.sentCycle = '';
        // the playhead keeps its place in the music (its frame alone would have moved with the tempo)
        if (tick !== null && tick >= 0 && Math.round(tickToFrame(this.segments, tick)) !== this.songFrame())
          this.locateAt(tick, tick === was);
        // (the cycle straight after, before the song is laid out again: HO[LO] Engine plays on meanwhile,
        // and could pass the cycle's end where it is now, and never go round)
        this.syncCycle(project);
      }
      const from = this.graphFrom;
      const listen = this.listening ? JSON.stringify(this.listening) : '';
      if (
        !from ||
        from.tracks !== project.tracks ||
        from.buses !== project.buses ||
        from.master !== project.master ||
        from.tempoGen !== this.tempoGen ||
        from.listen !== listen
      ) {
        this.graphFrom = {
          tracks: project.tracks,
          buses: project.buses,
          master: project.master,
          tempoGen: this.tempoGen,
          listen,
        };
        this.releaseNums(project);
        const graph = compileGraph(listeningCopy(project, this.listening), (id) => this.numOf(id), this.segments);
        // the mixer's settings alone (a fader or a knob being dragged: a graph a frame): only what
        // moved goes to the engines, where the whole graph would have each of them go through the
        // whole mix again. (An older HO[LO] Engine takes the graph.)
        const was = this.sentMix;
        const mix = was && (!this.remote || companion.snapshot().matches === true) ? mixChanges(was, graph) : null;
        // (the whole graph when it isn't the settings alone, or to an engine that doesn't take them:
        // its text says whether anything in it changed)
        const graphKey = mix ? '' : JSON.stringify(graph);
        if (mix) {
          if (mix.changes.length || mix.soloed !== undefined) this.post({ type: 'mix', ...mix });
          this.sentMix = graph;
          this.sentGraph = '';
        } else if (was === null || (this.sentGraph || JSON.stringify(was)) !== graphKey) {
          this.post({ type: 'graph', graph });
          this.sentMix = graph;
          this.sentGraph = graphKey;
          if (this.ahead) {
            // the first layout of a song: by what its strips took the last time it played here
            const known = this.aheadSong === project.id ? undefined : this.knownAhead(project.id, graph);
            this.aheadSong = project.id;
            for (const m of this.ahead.layout(graph, this.playing, known)) this.post(m);
          }
          this.pruneSamplers(graph);
        }
        this.syncAudio(project);
        this.syncImpulses(project);
        this.prunePerformances(project);
        this.syncPatches(project);
      }
      for (const t of project.tracks) {
        const planned = isPlanned(t);
        if (planned && this.partChanged(t, project)) {
          if (live) this.partsDeferred = true;
          else void this.syncPart(t, project);
        }
        if (!planned && this.sentParts.has(t.id)) {
          this.sentParts.delete(t.id);
          // (nor what's being planned of it now)
          this.partVersion.set(t.id, (this.partVersion.get(t.id) ?? 0) + 1);
          this.post({ type: 'plans', num: this.numOf(t.id), plans: null });
        }
        if (this.sentTracks.get(t.id) === t.regions && this.sentArts.get(t.id) === t.articulations) continue;
        let events = compileTrack(t, this.segments);
        if (this.ahead && !planned) {
          const length = tickToFrame(this.segments, projectEnd(project));
          const inst = instrumentSpec(t.instrument);
          const mics = inst.kind === 'sampler' ? (this.samplerMics.get(inst.key) ?? 1) : 1;
          this.ahead.setPart(this.numOf(t.id), aheadTrackGuess(events, inst, length, sr, mics));
        }
        // a planned part's notes play as its plans; its sequence keeps only its controllers
        if (planned) events = withoutNotes(events);
        // rendering ahead, every engine reads the one copy in shared memory; else it's transferred
        if (this.ahead) this.post({ type: 'sequence', num: this.numOf(t.id), events: sharedEvents(events) });
        else this.post({ type: 'sequence', num: this.numOf(t.id), events }, [events.buffer]);
        // (note edits play as recorded until their patches are rendered)
        if (t.kind === 'audio') {
          this.postClips(t);
          this.clipsSent.add(t.id);
        } else if (this.clipsSent.delete(t.id)) {
          // an audio track no more (a frozen track playing live again: unfrozen, or edited since): its
          // clips go, or the engine, which keeps the track as it was, would play them under it
          this.post({ type: 'clips', num: this.numOf(t.id), clips: [] });
          this.clipsReady.delete(t.id);
        }
        this.sentTracks.set(t.id, t.regions);
        this.sentArts.set(t.id, t.articulations);
      }
      this.refreshPatchClips(project);
    }
    this.syncInputs(written);
    this.syncCycle(project);
  }

  private syncCycle(project: Project): void {
    const c = project.cycle;
    this.cycle = c;
    const cycleKey = `${c.on}:${c.start}:${c.end}:${this.tempoGen}`;
    if (cycleKey !== this.sentCycle) {
      this.post({
        type: 'cycle',
        on: c.on && c.end > c.start,
        start: Math.round(tickToFrame(this.segments, c.start)),
        end: Math.round(tickToFrame(this.segments, c.end)),
      });
      this.sentCycle = cycleKey;
    }
  }
  private sentArts = new Map<string, Track['articulations']>();
  /** The song's inactive tracks (by id), and the track list they're from: nothing is sent to one. */
  private inactive = new Set<string>();
  private inactiveFrom: readonly Track[] | null = null;
  /** The frozen tracks playing their renders (by id): what's played into one isn't heard. */
  private rendered: ReadonlySet<string> = NO_IDS;
  /** Planned parts: what they were planned from (the pieces, and their text), the newest planning, and the sample files sent. */
  private sentParts = new Map<string, { from: readonly unknown[]; key: string }>();
  private partVersion = new Map<string, number>();
  private perfSent = new Map<string, Set<number>>();
  /** The pack and sample files each Performance instrument was handed (decoded once, in the page too). */
  private perfFiles = new Map<string, { pack: string; files: Set<string> }>();

  /**
   * Performance instruments no part plays any more (its track gone, switched off, or on another
   * instrument): their samples are let go after the same grace as a sampler's, in every thread.
   */
  private prunePerformances(project: Project): void {
    const playing = new Set<string>();
    for (const t of project.tracks)
      if (t.instrument.type === 'performance' && isPlanned(t)) {
        playing.add(`${t.instrument.pack}/${t.instrument.name}`);
        // (and the articulations its notes play on)
        for (const a of partArticulations(t))
          if (a.instrument.type === 'performance') playing.add(`${a.instrument.pack}/${a.instrument.name}`);
      }
    for (const key of this.perfSent.keys()) {
      if (playing.has(key)) this.unused.delete(PERFORMANCE + key);
      else this.markUnused(PERFORMANCE + key);
    }
  }

  private readonly planner = new PartPlanner({
    make: () => new PlanPart(),
    most: impulseWorkersFor(navigator.hardwareConcurrency || 2),
  });

  /** Whether a part needs planning again: the pieces it's planned from have changed, by their text if not the same objects. */
  private partChanged(t: Track, project: Project): boolean {
    const sent = this.sentParts.get(t.id);
    if (!sent) return true;
    const from = partFrom(t, project);
    if (from.every((x, i) => x === sent.from[i])) return false;
    // other objects (a song opened again): their text says whether they're the same part
    if (sent.key !== partKey(t, project)) return true;
    sent.from = from;
    return false;
  }

  /**
   * Plan a part (a Performance instrument's or Glass's) and hand it over, with the sample files its
   * notes play; a newer change while it's planning takes over.
   */
  private async syncPart(t: Track, project: Project): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    this.sentParts.set(t.id, { from: partFrom(t, project), key: partKey(t, project) });
    const version = (this.partVersion.get(t.id) ?? 0) + 1;
    this.partVersion.set(t.id, version);
    const current = () => this.partVersion.get(t.id) === version;
    try {
      const inst = t.instrument;
      let perf: PerformanceManifest | undefined;
      /** Each Performance instrument it plays ("pack/name"): its data, and the map it's from. */
      const perfs = new Map<string, { pack: string; perf: PerformanceManifest; map: InstrumentMap }>();
      const arts = new Map<string, PerformanceManifest>();
      if (inst.type === 'performance') {
        const map = await instrumentManifest(inst.pack, inst.name);
        perf = map.performance;
        if (!perf) throw new Error(`${inst.pack}/${inst.name} has no Performance data`);
        perf = atRate(perf, ctx.sampleRate);
        perfs.set(`${inst.pack}/${inst.name}`, { pack: inst.pack, perf, map });
        // the articulations its notes play on (one without the data plays on the track's own instrument)
        for (const a of partArticulations(t)) {
          if (a.instrument.type !== 'performance') continue;
          const { pack, name } = a.instrument;
          const artMap = await instrumentManifest(pack, name).catch(() => null);
          if (!artMap?.performance) continue;
          const data = atRate(artMap.performance, ctx.sampleRate);
          arts.set(a.id, data);
          perfs.set(`${pack}/${name}`, { pack, perf: data, map: artMap });
        }
      }
      if (!current()) return;
      const { regions, articulations } = t;
      let plans: PartPlans | null;
      this.partsComing++;
      this.pendingChanged();
      try {
        plans = await this.planner.plan(t.id, {
          part: { instrument: inst, regions, articulations },
          song: { performance: project.performance },
          segments: this.segments,
          rate: ctx.sampleRate,
          perf,
          arts,
        });
        if (!current()) return;
        if (plans?.kind === 'performance') {
          for (const key of partInstruments(plans)) {
            const from = perfs.get(key);
            if (!from) continue;
            const sent = this.perfSent.get(key) ?? new Set<number>();
            this.perfSent.set(key, sent);
            const wanted = partSamples(plans, key).filter((i) => !sent.has(i));
            const samples = await Promise.all(
              wanted.map(async (index) => {
                const file = from.perf.files[index] as string;
                const files = this.perfFiles.get(key) ?? { pack: from.pack, files: new Set<string>() };
                this.perfFiles.set(key, files);
                files.files.add(file);
                // (as the install its map is of)
                const [left, right] = await sampleFile(from.pack, file, ctx, from.map);
                const l = this.share(left);
                return { index, left: l, right: right === left ? l : this.share(right) };
              }),
            );
            if (!current()) return;
            for (const x of samples) sent.add(x.index);
            if (samples.length)
              this.post({ type: 'performance', key, samples }, transferable(samples.flatMap((x) => [x.left, x.right])));
          }
        }
      } finally {
        this.partsComing--;
        this.pendingChanged();
      }
      if (!current()) return;
      this.post({ type: 'plans', num: this.numOf(t.id), plans });
      const length = tickToFrame(this.segments, projectEnd(project));
      this.ahead?.setPart(this.numOf(t.id), plans ? aheadPartGuess(plans, length) : null);
    } catch (err) {
      if (!current()) return;
      this.sentParts.delete(t.id);
      for (const fn of this.errorListeners) fn(err instanceof Error ? err.message : String(err));
    }
  }

  /** Clip audio: load what the song's regions play, let go of what they no longer do. */
  private syncAudio(project: Project): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const wanted = songClips(project);
    audioFiles.know(project.files ?? []);
    const keys = new Set(wanted.map(clipKey));
    for (const key of this.audioSent) {
      if (keys.has(key)) continue;
      this.audioSent.delete(key);
      this.audioLoaded.delete(key);
      this.recordings.delete(key);
      this.compactSent.delete(key);
      const stored = this.streamSent.get(key) ?? this.streamIntent.get(key);
      this.streamSent.delete(key);
      this.streamIntent.delete(key);
      if (stored) streamStore.release(stored);
      const parked = this.streamParked.get(key);
      if (parked) {
        this.streamParked.delete(key);
        streamStore.release(parked);
      }
      this.post({ type: 'forgetAudio', key });
    }
    // held as 16-bit, or played from the device's storage: which clips aren't a plain recording's
    // (known before any is loaded)
    const sorting = (this.compactRecordings && !this.remote) || this.streaming;
    const pluginData = sorting ? new Set(pluginClips(project).map(clipKey)) : null;
    const edited = sorting ? this.basesOf(songPatches(project, ctx.sampleRate)) : null;
    const users = this.streaming ? this.clipUsers(project) : null;
    // (and what was kept at another rate: a clip is loaded again at this one)
    for (const key of this.keptAudio.keys()) {
      const at = key.lastIndexOf('@');
      if (!keys.has(key.slice(0, at)) || Number(key.slice(at + 1)) !== ctx.sampleRate) this.keptAudio.delete(key);
    }
    for (const clip of wanted) {
      const key = clipKey(clip);
      if (this.audioSent.has(key)) continue;
      this.audioSent.add(key);
      // from the device's storage, a page at a time as it plays (store.ts), when this device plays so
      if (
        users &&
        streamsClip({
          device: true,
          pluginData: pluginData?.has(key) ?? false,
          patchBase: edited?.has(key) ?? false,
          tracks: users.get(key) ?? [],
          owners: this.ahead?.laidOut ?? [],
        })
      ) {
        this.streamClip(project, clip, key, ctx);
        continue;
      }
      const compact = compactClip({
        touch: this.compactRecordings,
        remote: this.remote,
        pluginData: pluginData?.has(key) ?? false,
        patchBase: edited?.has(key) ?? false,
      });
      // in shared memory from the last audio thread (new latency settings, the same rate): handed over as it is
      // (but one kept as 16-bit whose notes have been edited since: that's loaded again, as floats)
      const kept = this.keptAudio.get(`${key}@${ctx.sampleRate}`);
      const keptFloats = kept ? floatChannels(kept.channels) : null;
      if (kept && this.ahead && (keptFloats || compact)) {
        if (keptFloats) this.recordings.set(key, keptFloats);
        else this.compactSent.add(key);
        this.post({ type: 'audio', key, ...kept });
        this.audioLoaded.add(key);
        if (this.patchBases.has(key)) this.patchesSoon();
        continue;
      }
      this.loadHeld(project, clip, key, compact, ctx);
    }
  }

  /** A clip's audio decoded and held (as 16-bit, `compact`), and handed to the engines. */
  private loadHeld(
    project: Project,
    clip: Pick<AudioClip, 'file' | 'stretch'>,
    key: string,
    compact: boolean,
    ctx: AudioContext,
  ): void {
    this.clipsComing++;
    this.pendingChanged();
    const loading: Promise<Float32Array[] | Compact> = compact
      ? audioFiles.loadCompact(project.id, clip, ctx, this.ahead !== null)
      : audioFiles.load(project.id, clip, ctx, this.ahead !== null);
    void loading
      .then((loaded) => {
        // still wanted, and still the same audio thread?
        if (this.ctx !== ctx || !this.audioSent.has(key)) return;
        if (!Array.isArray(loaded)) {
          // as 16-bit: the engines' alone (the patch workers get floats of their own, should its notes be edited)
          this.compactSent.add(key);
          if (this.ahead) {
            this.keptAudio.set(`${key}@${ctx.sampleRate}`, loaded);
            this.post({ type: 'audio', key, ...loaded });
          } else {
            this.post(
              { type: 'audio', key, ...loaded },
              loaded.channels.map((c) => c.buffer as ArrayBuffer),
            );
          }
          this.audioLoaded.add(key);
          if (this.patchBases.has(key)) this.patchesSoon();
          return;
        }
        const channels = loaded;
        if (this.ahead) {
          const shared = channels.map((c) => toShared(c));
          this.recordings.set(key, shared);
          this.keptAudio.set(`${key}@${ctx.sampleRate}`, { channels: shared });
          this.post({ type: 'audio', key, channels: shared });
        } else {
          // a recording with note edits: a copy for the patch workers (the audio thread takes this one whole)
          if (this.patchBases.has(key))
            this.patches().hold(
              key,
              channels.map((c) => (sharedMemory() ? toShared(c) : c.slice())),
            );
          this.post(
            { type: 'audio', key, channels },
            channels.map((c) => c.buffer as ArrayBuffer),
          );
        }
        this.audioLoaded.add(key);
        if (this.patchBases.has(key)) this.patchesSoon();
      })
      .catch((err: unknown) => {
        this.audioSent.delete(key);
        for (const fn of this.errorListeners) fn(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.clipsComing--;
        this.pendingChanged();
      });
  }

  // ---- recordings played from the device's storage (store.ts) ----

  /** Whether the audio, started now, would play recordings from the device's storage (stream-policy.ts). */
  private streamsWanted(remote: boolean, choice: StreamChoice = this.streamChoice): boolean {
    return streamsOnDevice({
      choice,
      touch: typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
      shared: sharedMemory(),
      workers: aheadThreads(),
      probed: streamStore.usable,
      remote,
    });
  }

  /**
   * Whether this device plays recordings from its storage, or will once its audio starts with
   * Settings › Audio's `choice` (Automatic is the storage on a phone or a tablet): what a song is
   * weighed by before anything of it loads (app/heavy-songs.ts). Known once the store has been probed.
   */
  wouldStream(choice: StreamChoice): boolean {
    return this.streaming || this.streamsWanted(companion.device !== null, choice);
  }

  /** The engines' slots for the store to fill (null: recordings held), and decoding as it suits. */
  private setStreaming(spec: StreamSpec | null): void {
    this.streaming = spec !== null;
    streamStore.attach(spec);
    // (a file another tab or a page reloaded a moment ago still has open: on a phone, where holding the
    // recording is what this is for, waited for a minute; elsewhere a few seconds, then held)
    if (spec)
      streamStore.patience(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 60_000 : 8000);
    audioFiles.oneAtATime(this.streaming);
    if (spec && !this.streamFailures) this.streamFailures = streamStore.onFailed((stored) => this.streamFailed(stored));
  }

  /** The tracks each clip is played on, by key (their channel numbers): it streams only where a worker plays every one. */
  private clipUsers(project: Project): Map<string, number[]> {
    const users = new Map<string, number[]>();
    for (const t of project.tracks) {
      if (t.kind !== 'audio') continue;
      const num = this.numOf(t.id);
      for (const r of t.regions) {
        if (!r.audio) continue;
        const key = clipKey(r.audio);
        const list = users.get(key);
        if (!list) users.set(key, [num]);
        else if (!list.includes(num)) list.push(num);
      }
    }
    return users;
  }

  /** A clip's key in the store: its song, file, stretch, the rate, the engine (stream-file.ts). */
  private storeKey(projectId: string, clip: Pick<AudioClip, 'file' | 'stretch'>, rate: number): string {
    return streamKey({ project: projectId, file: clip.file, stretch: clip.stretch, rate, engine: STUDIO_ENGINE });
  }

  /**
   * A clip played from the device's storage: its file found there, or written from the decoder's
   * frames (one at a time: each let go of before the next), then handed to the engines by the
   * store's number. Should the store refuse it (full, say), held as ever.
   */
  private streamClip(
    project: Project,
    clip: Pick<AudioClip, 'file' | 'stretch'>,
    key: string,
    ctx: AudioContext,
  ): void {
    const stored = this.storeKey(project.id, clip, ctx.sampleRate);
    this.streamIntent.set(key, stored);
    this.clipsComing++;
    this.pendingChanged();
    const ensure = () => streamStore.ensure(stored, () => audioFiles.frames(project.id, clip, ctx), ctx.sampleRate);
    void ensure()
      .catch(async (err: unknown) => {
        // the device's storage full: what this device keeps that nothing wants now let go of, and once more
        if ((err as Error)?.name !== 'QuotaExceededError' || !this.storageFull) throw err;
        await this.storageFull();
        return ensure();
      })
      .then((f) => {
        if (this.ctx !== ctx || !this.audioSent.has(key) || !this.streaming) return;
        this.streamSent.set(key, stored);
        // (held in shared memory before, by an audio thread that held recordings: let go of)
        this.keptAudio.delete(`${key}@${ctx.sampleRate}`);
        this.post({ type: 'stream', key, file: f.index, frames: f.frames, channels: f.channels });
        this.audioLoaded.add(key);
        if (this.patchBases.has(key)) this.patchesSoon();
      })
      .catch(async (err: unknown) => {
        if (this.streamIntent.get(key) === stored) this.streamIntent.delete(key);
        if (this.ctx !== ctx || !this.audioSent.has(key)) return;
        // no room for it even with all else let go of: asked, never held without a word (a phone holding
        // a big song's recordings in memory closes the page)
        if ((err as Error)?.name === 'QuotaExceededError' && this.noRoom) {
          const tracks = project.tracks
            .filter((t) => t.regions.some((r) => r.audio && clipKey(r.audio) === key))
            .map((t) => t.id);
          const file = project.files?.find((f) => f.id === clip.file);
          const frames = file ? Math.ceil(file.seconds * clip.stretch * ctx.sampleRate) : 0;
          const answer = await this.noRoom({
            project: project.id,
            tracks,
            bytes: frames * Math.min(2, file?.channels ?? 2) * 4,
          });
          if (answer === 'without' || this.ctx !== ctx || !this.audioSent.has(key)) return;
        }
        console.warn(`[engine] ${err instanceof Error ? err.message : String(err)}: this recording is held`);
        // (as a recording is held here: as 16-bit on a phone or a tablet)
        this.loadHeld(project, clip, key, this.compactRecordings && !this.remote, ctx);
      })
      .finally(() => {
        this.clipsComing--;
        this.pendingChanged();
      });
  }

  /** A recording whose file the store couldn't read: held, from the song's file, in its place. */
  private streamFailed(stored: string): void {
    const ctx = this.ctx;
    const written = this.project;
    if (!ctx || !written) return;
    const project = performed(written, hosted.plays);
    for (const [key, s] of this.streamSent) {
      if (s !== stored) continue;
      this.streamSent.delete(key);
      this.streamIntent.delete(key);
      const clip = songClips(project).find((c) => clipKey(c) === key);
      if (clip && this.audioSent.has(key))
        this.loadHeld(project, clip, key, this.compactRecordings && !this.remote, ctx);
    }
  }

  /**
   * A recording held for its note edits (holdRecording) that has none now: played from the device's
   * storage again, where it was, and its floats let go of.
   */
  private restream(key: string): void {
    const ctx = this.ctx;
    const written = this.project;
    if (!ctx || !written || !this.streaming || this.streamSent.has(key) || !this.audioSent.has(key)) return;
    const clip = songClips(performed(written, hosted.plays)).find((c) => clipKey(c) === key);
    if (!clip) return;
    const stored = this.storeKey(written.id, clip, ctx.sampleRate);
    const parked = this.streamParked.get(key);
    this.streamParked.delete(key);
    if (parked && parked !== stored) streamStore.release(parked);
    // (its file as it was kept open, or found again: the store has it, or makes it from the song's file)
    const job =
      streamStore.stored(stored) ??
      streamStore.ensure(stored, () => audioFiles.frames(written.id, clip, ctx), ctx.sampleRate);
    void job.then(
      (f) => {
        if (this.ctx !== ctx || !this.streaming || this.streamSent.has(key) || this.patchBases.has(key)) return;
        this.streamSent.set(key, stored);
        this.streamIntent.set(key, stored);
        this.recordings.delete(key);
        this.keptAudio.delete(`${key}@${ctx.sampleRate}`);
        this.post({ type: 'stream', key, file: f.index, frames: f.frames, channels: f.channels });
      },
      () => undefined,
    );
  }

  /** The patch renderer, made the first time a song has note edits. */
  private patches(): PatchRenderer {
    if (!this.patchRenderer) {
      const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
      const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
      const renderer = new PatchRenderer({
        workers: Math.max(1, Math.min(3, cores - 2)),
        budget: (phone ? 96 : 256) * 2 ** 20,
        shared: sharedMemory(),
        make: () =>
          new Worker(new URL('./patch.worker.ts', import.meta.url), { type: 'module' }) as unknown as PatchWorker,
        // (kept on the device too, under the engine that renders them)
        store: new PatchStore({ engine: STUDIO_ENGINE, budget: (phone ? 128 : 512) * 2 ** 20 }),
      });
      renderer.onRendered(() => {
        this.previewReady();
        this.patchesSoon();
      });
      renderer.onError((message) => {
        for (const fn of this.errorListeners) fn(message);
      });
      this.patchRenderer = renderer;
    }
    return this.patchRenderer;
  }

  /**
   * Note edits: the patches the song plays, rendered from their recordings (the region the Audio
   * Editor shows first, then what the playhead comes to), handed to the engines as they're ready,
   * and let go of a second after the song stops playing them. A song without edits costs nothing.
   */
  private syncPatches(project: Project): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const sr = this.sampleRate;
    const jobs = songPatches(project, sr);
    if (!jobs.length && !this.readied.size && !this.patchRenderer) return;
    const renderer = this.patches();
    // the recordings they're rendered from: given to the workers, let go when no patch needs them
    // (nor a drag in the Notes view)
    const bases = this.basesOf(jobs);
    this.patchBases = new Set(bases.keys());
    for (const key of renderer.held())
      if (!bases.has(key)) {
        renderer.release(key);
        // (one played from the device's storage before its notes were edited: from there again)
        this.restream(key);
      }
    for (const [key, base] of bases) if (!renderer.holds(key)) this.holdRecording(project, key, base, ctx);
    const plan = planPatches(project, this.segments, sr, {
      loaded: (key) => this.audioLoaded.has(key) && renderer.holds(key),
      rendered: (key) => renderer.has(key),
      sent: this.patchSent,
      focus: this.focusClip(),
      playhead: this.songFrame(),
    });
    renderer.want(plan.render);
    // (on the device, what the song plays: a drag's patch once it's let go where it landed)
    renderer.keep(plan.wanted.keys());
    // (a drag's patches, whose recording may only now be held)
    const p = this.previewing;
    if (p && !p.released) renderer.preview(p.region, p.jobs);
    for (const key of plan.send) {
      const channels = renderer.get(key);
      if (!channels) continue;
      // (in shared memory every engine reads the one copy; else the audio thread gets a copy, and the cache keeps this one)
      this.post({ type: 'audio', key, channels });
      this.patchSent.add(key);
    }
    const now = performance.now();
    for (const key of plan.forget) if (!this.patchUnused.has(key)) this.patchUnused.set(key, now);
    for (const key of [...this.patchUnused.keys()]) if (plan.wanted.has(key)) this.patchUnused.delete(key);
    this.forgetPatchesSoon();
    this.patchWanted = new Set(plan.wanted.keys());
    this.emitPatches();
  }

  /**
   * The recordings patches are rendered from: those of the song's note edits (`jobs`), the one a drag
   * in the Notes view plays, and those of versions readied to be compared.
   */
  private basesOf(jobs: readonly PatchJob[]): Map<string, PatchJob['base']> {
    const bases = new Map<string, PatchJob['base']>();
    for (const j of jobs) bases.set(recordingOf(j), j.base);
    if (this.previewBase) bases.set(this.previewBase.key, this.previewBase.base);
    for (const readied of this.readied.values()) for (const j of readied) bases.set(recordingOf(j), j.base);
    return bases;
  }

  /**
   * A recording for the patch workers: the engines' own copy in shared memory; else, once the audio
   * thread has its own (handed over whole, or held as 16-bit), decoded again. One still loading is
   * given as it comes (syncAudio).
   *
   * Where the engines held it as 16-bit and read shared memory, they take these floats in its place:
   * a recording whose notes are edited is one copy of floats, as it always was, and its patches
   * join it to the sample.
   */
  private holdRecording(project: Project, key: string, base: PatchJob['base'], ctx: AudioContext): void {
    const kept = this.recordings.get(key);
    if (kept) {
      this.patches().hold(key, kept);
      return;
    }
    if (!this.audioLoaded.has(key) || this.patchLoading.has(key)) return;
    const token = {};
    this.patchLoading.set(key, token);
    const shared = sharedMemory();
    void audioFiles
      .load(project.id, base, ctx, shared)
      .then((channels) => {
        if (this.ctx !== ctx || this.patchLoading.get(key) !== token || !this.patchBases.has(key)) return;
        const held = shared ? channels.map((c) => toShared(c)) : channels;
        // (held as 16-bit, or played from the device's storage: the engines take these floats in its place)
        if (this.ahead && (this.compactSent.has(key) || this.streamSent.has(key)) && this.audioSent.has(key)) {
          this.compactSent.delete(key);
          const stored = this.streamSent.get(key);
          if (stored) {
            // (its file kept open: played from it again once its notes are as they were: restream)
            this.streamParked.set(key, stored);
            this.streamSent.delete(key);
            this.streamIntent.delete(key);
          }
          this.recordings.set(key, held);
          this.keptAudio.set(`${key}@${ctx.sampleRate}`, { channels: held });
          this.post({ type: 'audio', key, channels: held });
        }
        this.patches().hold(key, held);
        this.patchesSoon();
      })
      .catch((err: unknown) => {
        for (const fn of this.errorListeners) fn(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (this.patchLoading.get(key) === token) this.patchLoading.delete(key);
      });
  }

  /** The clip of the region the Audio Editor shows (its patches render first). */
  private focusClip(): AudioClip | null {
    if (!this.patchFocus) return null;
    for (const t of this.project?.tracks ?? [])
      for (const r of t.regions) if (r.id === this.patchFocus) return r.audio ?? null;
    return null;
  }

  /** The patches brought up to date in a moment (one rendered, a recording loaded): those that come together, at once. */
  private patchesSoon(): void {
    if (this.patchSoonTimer) return;
    this.patchSoonTimer = setTimeout(() => {
      this.patchSoonTimer = null;
      const project = this.synced;
      if (!project || !this.port) return;
      this.syncPatches(project);
      this.refreshPatchClips(project);
    }, 10);
  }

  /** The patches the song no longer plays, let go of by the engines a second after it stopped. */
  private forgetPatchesSoon(): void {
    if (this.patchTimer || !this.patchUnused.size) return;
    const due = Math.min(...this.patchUnused.values()) + PATCH_FORGET_AFTER - performance.now();
    this.patchTimer = setTimeout(
      () => {
        this.patchTimer = null;
        const now = performance.now();
        let gone = false;
        for (const [key, since] of this.patchUnused) {
          if (now - since < PATCH_FORGET_AFTER) continue;
          if (this.heard?.keys.has(key) && now < this.heard.until) {
            // (an audition still plays it: asked again in a second)
            this.patchUnused.set(key, now);
            continue;
          }
          this.patchUnused.delete(key);
          if (!this.patchSent.delete(key)) continue;
          this.post({ type: 'forgetAudio', key });
          gone = true;
        }
        if (gone && this.synced) this.refreshPatchClips(this.synced);
        if (gone) this.emitPatches();
        this.forgetPatchesSoon();
      },
      Math.max(0, due),
    );
  }

  /** The patches of a track's regions the engines have (what its clips play), as one text. */
  private readyPatches(t: Track): string {
    let out = '';
    if (!this.patchSent.size) return out;
    for (const r of t.regions) {
      const a = r.audio;
      if (!a?.notes || r.muted) continue;
      for (const j of regionPatches(a, this.sampleRate)) if (this.patchSent.has(j.key)) out += `${j.key} `;
    }
    return out;
  }

  /**
   * An audio track's clips, playing the patches the engines have: crossfaded from what it played
   * when a patch comes in or goes (an edit's sound arriving, an edit undone, A/B), so it doesn't click.
   */
  private postClips(t: Track): void {
    const ready = this.readyPatches(t);
    const was = this.clipsReady.get(t.id);
    const clips = compileClips(t, this.segments, this.sampleRate, (key) => this.patchSent.has(key));
    const fade = was !== undefined && was !== ready ? { fade: Math.round(PATCH_FADE_S * this.sampleRate) } : {};
    this.post({ type: 'clips', num: this.numOf(t.id), clips, ...fade });
    this.clipsReady.set(t.id, ready);
  }

  /** The audio tracks whose patches have come in or gone since their clips went out: their clips again. */
  private refreshPatchClips(project: Project): void {
    for (const t of project.tracks) {
      // (a track whose regions haven't gone out yet gets its clips with them)
      if (t.kind !== 'audio' || this.sentTracks.get(t.id) !== t.regions) continue;
      if (this.readyPatches(t) !== (this.clipsReady.get(t.id) ?? '')) this.postClips(t);
    }
  }

  private emitPatches(): void {
    this.patchVersion++;
    for (const fn of this.patchListeners) fn();
  }

  /**
   * The note patches a song plays from one tick to another (the open song, or a version of it): what
   * Play and an A/B wait for, so those bars are heard as they're edited from their first note.
   */
  patchesWithin(project: Project, fromTick: number, toTick: number): PatchJob[] {
    const sr = this.sampleRate;
    const segments = compileTempo(project, sr);
    return patchesWithin(project, segments, sr, tickToFrame(segments, fromTick), tickToFrame(segments, toTick));
  }

  /**
   * Patches about to be played that the song as it is doesn't play (a version an A/B plays), rendered
   * before the song's own (`group`: what asks for them; null: no longer).
   */
  preparePatches(group: string, jobs: readonly PatchJob[] | null): void {
    if (jobs?.length) this.readied.set(group, [...jobs]);
    else if (!this.readied.delete(group)) return;
    this.patches().ready(group, jobs);
    // their recordings held for the workers, as the song's own are: the song as it is may not edit
    // the recording a version does (a version kept as it was, its edits played again)
    if (this.synced && this.port) this.syncPatches(this.synced);
  }
  /** Patches about to be played besides the song's own, by what asks for them (preparePatches). */
  private readied = new Map<string, PatchJob[]>();

  /** How many of these patches are still to come: neither with the engines nor rendered (nor given up on). */
  patchesComing(jobs: readonly PatchJob[]): number {
    let n = 0;
    for (const j of jobs) if (!this.patchSent.has(j.key) && !this.patchRenderer?.over(j.key)) n++;
    return n;
  }

  /** The Audio Editor shows a region (null: none): its patches are rendered first. */
  focusPatches(regionId: string | null): void {
    if (this.patchFocus === regionId) return;
    this.patchFocus = regionId;
    // (the recording a drag rendered from is let go with it)
    this.previewBase = null;
    this.previewing = null;
    if (this.patchRenderer) this.patchesSoon();
  }

  /**
   * A note heard now through its track, as the song plays it edited (a press in the Notes view): from
   * just before it starts to its end (auditionRange). Where its patch isn't rendered yet, the recording
   * plays there as it is, and that's all: nothing waits for it. A press again, or on another note,
   * takes over. Never while the song plays. `notes`: the region's, or those found in its recording
   * before its first edit.
   */
  hearNote(trackId: string, clip: AudioClip, notes: AudioNotes, index: number): void {
    this.previewing = null;
    if (this.playing) return;
    this.sendAudition(trackId, { ...clip, notes }, index, true);
    // a drag may follow: its recording held by the patch workers from now on
    this.holdPreviewBase(clip);
  }

  /**
   * A note being dragged (`notes`: the region's as the drag leaves them): the patches of that state are
   * rendered before anything else (patches.ts' preview: one at a time for the region, the latest after
   * it), and the note is heard again as they come in. They're the patches the song plays once the drag
   * is let go, under the same keys, so its sound is usually there already.
   */
  previewNote(trackId: string, regionId: string, clip: AudioClip, notes: AudioNotes, index: number): void {
    if (!this.ctx || this.playing) return;
    const heard = { ...clip, notes };
    const range = auditionRange(notes, index);
    if (!range) return;
    const jobs = auditionPatches(heard, range, this.sampleRate);
    this.previewing = { track: trackId, region: regionId, clip: heard, index, jobs, released: false };
    this.holdPreviewBase(clip);
    this.patches().preview(regionId, jobs);
    this.previewReady();
  }

  /**
   * The drag is over. Let go (`kept`), the note is heard once more when the patches of where it landed
   * are in (unless they are already, and it has been); cancelled, those not begun are dropped.
   */
  endPreview(kept: boolean): void {
    const p = this.previewing;
    if (!p) return;
    if (kept) {
      p.released = true;
      this.previewReady();
      return;
    }
    this.previewing = null;
    this.patchRenderer?.preview(p.region, []);
  }

  /**
   * A drag's patches, once all are rendered: handed to the engines (not yet the song's: let go of a
   * second after, unless the edit is let go there), and the note heard with them, if it sounds other
   * than it last did.
   */
  private previewReady(): void {
    const p = this.previewing;
    const renderer = this.patchRenderer;
    if (!p || !renderer) return;
    if (!p.jobs.every((j) => this.patchSent.has(j.key) || renderer.has(j.key))) return;
    const now = performance.now();
    for (const j of p.jobs) {
      if (this.patchSent.has(j.key)) continue;
      const channels = renderer.get(j.key);
      if (!channels) continue;
      this.post({ type: 'audio', key: j.key, channels });
      this.patchSent.add(j.key);
      if (!this.patchWanted.has(j.key)) this.patchUnused.set(j.key, now);
    }
    this.forgetPatchesSoon();
    if (!this.playing) this.sendAudition(p.track, p.clip, p.index, false);
    if (p.released) this.previewing = null;
  }

  /**
   * An audition of a note to the engines, as `clip` plays it: its pieces cut where the patches the
   * engines have start and end. Not sent when it's the one last sent, unless `again`. Not `again` (a
   * drag's patches come in) and the same note from the same place, it follows the one sounding: it
   * goes on from where that has got to, edited, instead of from the top.
   */
  private sendAudition(trackId: string, clip: AudioClip, index: number, again: boolean): void {
    const track = this.project?.tracks.find((t) => t.id === trackId);
    const range = clip.notes ? auditionRange(clip.notes, index) : null;
    // (a frozen track playing its render has none of its effects to play it through)
    if (!this.port || !track || !range || this.rendered.has(trackId)) return;
    const sr = this.sampleRate;
    const clips = auditionClips(track, clip, range, sr, (key) => this.patchSent.has(key));
    const text = JSON.stringify(clips);
    if (!again && text === this.heard?.text) return;
    const frames = clips.reduce((n, c) => Math.max(n, c.end), 0);
    const last = this.heard;
    const follow = !again && last?.track === trackId && last.index === index && last.from === range[0];
    this.heard = {
      keys: new Set(clips.flatMap((c) => (c.base === undefined ? [] : [c.key]))),
      until: performance.now() + (frames / sr) * 1000 + AUDITION_KEEP,
      text,
      track: trackId,
      index,
      from: range[0],
    };
    this.post({ type: 'audition', num: this.numOf(trackId), clips, ...(follow ? { follow } : {}) });
  }

  /** The recording a region plays, held by the patch workers while the Notes view shows it (a drag renders from it). */
  private holdPreviewBase(clip: AudioClip): void {
    const ctx = this.ctx;
    const project = this.project;
    const base = { file: clip.file, stretch: clip.stretch };
    const key = clipKey(base);
    if (!ctx || !project || this.previewBase?.key === key) return;
    this.previewBase = { key, base };
    this.patchBases.add(key);
    const renderer = this.patches();
    if (!renderer.holds(key)) this.holdRecording(project, key, base, ctx);
  }

  /**
   * A note edit's patch (by key): 'ready' when the engines play it, 'pending' while its sound is still
   * to come (the recording plays there as it was), null when the song doesn't play it.
   */
  patchState(key: string): 'ready' | 'pending' | null {
    if (!this.patchWanted.has(key)) return null;
    return this.patchSent.has(key) ? 'ready' : 'pending';
  }

  /** How long the last patches took to render, ms. */
  patchTimes(): number[] {
    return [...(this.patchRenderer?.times ?? [])];
  }

  /** Called whenever the patches' state changes. */
  onPatches(fn: () => void): () => void {
    this.patchListeners.add(fn);
    return () => this.patchListeners.delete(fn);
  }

  /**
   * Convolution Reverb's spaces: made (or read) in a worker, then handed to the audio thread. One no
   * plugin plays any more isn't made if it's still waiting, and is let go after a grace if it was.
   */
  private syncImpulses(project: Project): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const wanted = songImpulses(project, ctx.sampleRate);
    const keys = new Set(wanted.map((w) => w.key));
    for (const j of this.impulseQueue) if (!keys.has(j.key)) this.impulsesSent.delete(j.key);
    this.impulseQueue = this.impulseQueue.filter((j) => keys.has(j.key));
    for (const key of this.impulsesSent) {
      if (keys.has(key)) this.unused.delete(HALL + key);
      else this.markUnused(HALL + key);
    }
    for (const { key, source } of wanted) {
      if (this.impulsesSent.has(key)) continue;
      this.impulsesSent.add(key);
      // (a new audio thread asks again for what's still waiting)
      if (!this.impulseQueue.some((j) => j.key === key))
        this.impulseQueue.push({
          key,
          source,
          rate: ctx.sampleRate,
          engine: STUDIO_ENGINE,
          // (a pack's response: by its sha256, else its pack's install, as the library knows it)
          ask: source.kind === 'file' ? impulseAsk(source.pack, source.name) : {},
          // (this job's, for the key: one made for an install let go of meanwhile isn't handed over)
          made: this.impulseMade.next(key),
        });
    }
    this.makeImpulses();
    this.pendingChanged();
  }

  /**
   * The halls waiting, each made (or read) in a worker of its own that goes when it's done: making
   * a long hall takes a few hundred megabytes for a moment, and a worker kept on keeps what it took.
   * On a computer with cores to spare up to three are made side by side (each is a few seconds of
   * work); elsewhere one after another: three at once, on top of a song's samples coming in, were
   * more than a phone's browser allows a page.
   */
  private makeImpulses(): void {
    const most = impulseWorkersFor(navigator.hardwareConcurrency || 2);
    while (this.impulsesMaking < most) {
      const job = this.impulseQueue.shift();
      if (!job) return;
      this.impulsesMaking++;
      const w = new ImpulseWorker();
      const done = () => {
        w.terminate();
        this.impulsesMaking--;
        this.makeImpulses();
        this.pendingChanged();
      };
      const failed = (key: string, error: string) => {
        this.impulsesSent.delete(key);
        for (const fn of this.errorListeners) fn(error);
      };
      w.onmessage = (e: MessageEvent<ImpulseMade>) => {
        const { key: k, data, packed, error, stale } = e.data;
        // (only the latest job for the key: an older one's, for an install let go of since, is dropped)
        const latest = this.impulseMade.is(k, job.made);
        // (kept from here: the worker goes as soon as its hall is in, and a save of its own would go with it; not
        // one that a knob has been turned past since)
        if (packed && latest && this.impulsesSent.has(k) && !this.unused.has(HALL + k))
          void keepImpulse(job.engine, k, packed);
        if (data && latest && this.impulsesSent.has(k)) {
          if (this.ahead) this.post({ type: 'impulse', key: k, data: sharedImpulse(data) });
          else this.post({ type: 'impulse', key: k, data }, impulseBuffers(data));
        }
        if (stale && job.source.kind === 'file') {
          // its pack is another install than the library said: the library asks again (and it comes again)
          if (latest) this.impulsesSent.delete(k);
          stalePack(job.source.pack);
        } else if (error && latest) failed(k, error);
        done();
      };
      w.onerror = (e) => {
        failed(job.key, `A space couldn’t be made: ${e.message}`);
        done();
      };
      w.postMessage(job);
    }
  }
  private impulseQueue: {
    key: string;
    source: ImpulseSource;
    rate: number;
    engine: string;
    ask: { h?: string };
    made: number;
  }[] = [];
  /** Each response's latest job, by key. */
  private impulseMade = new Latest();
  private impulsesMaking = 0;

  /**
   * The song's sounds on their way to the audio thread besides its instruments' samples: clips being
   * decoded, halls being made, a Performance part's samples.
   */
  get pending(): number {
    return this.clipsComing + this.impulseQueue.length + this.impulsesMaking + this.partsComing;
  }
  private clipsComing = 0;
  private partsComing = 0;

  /**
   * What of the song's audio this device plays now (kept-audio.ts keeps it, and lets the rest go):
   * each clip the engines were sent, loaded or on its way, with its file, its copy in the device's
   * storage (stream-file.ts copyOf), whether it plays from there, and whether it needs the song's
   * file itself (a recording whose notes are edited: the notes view and its patches read the file;
   * a plugin's data); and each Sampler's file on a track that plays. Null until the audio has
   * started and what this device plays is known (not while a song is weighed). Known while its
   * clips are still on their way: they're sent (and so wanted) the moment the song is, and a copy
   * still being written keeps its download. So the device's storage full while a song loads can
   * make room from that song's own spare downloads.
   */
  wantedAudio(): WantedAudio | null {
    const ctx = this.ctx;
    const written = this.project;
    if (!ctx || !this.port || !written || this.heldBack === 'all') return null;
    const project = performed(written, hosted.plays);
    const plugin = new Set(pluginClips(project).map(clipKey));
    const clips: WantedClip[] = [];
    for (const clip of songClips(project)) {
      const key = clipKey(clip);
      if (!this.audioSent.has(key)) continue;
      clips.push({
        file: clip.file,
        copy: copyOf(this.storeKey(written.id, clip, ctx.sampleRate))?.copy ?? null,
        streamed: this.streamSent.has(key) || this.streamIntent.has(key),
        needsFile: this.patchBases.has(key) || plugin.has(key),
      });
    }
    for (const t of written.tracks) {
      if (t.inactive) continue;
      for (const i of [t.instrument, ...(t.articulations ?? []).map((a) => a.instrument)])
        if (i.type === 'sample' && i.file) clips.push({ file: i.file, copy: null, streamed: false, needsFile: true });
    }
    return { project: written.id, rate: ctx.sampleRate, clips };
  }
  private pendingListeners = new Set<() => void>();
  onPending(fn: () => void): () => void {
    this.pendingListeners.add(fn);
    return () => this.pendingListeners.delete(fn);
  }
  private pendingChanged(): void {
    for (const fn of this.pendingListeners) fn();
  }

  /**
   * Audio tracks that are armed or monitoring listen to this device's input (not an inactive one, nor
   * one playing its frozen render).
   */
  private syncInputs(project: Project): void {
    if (project.tracks !== this.inputTracks) {
      this.inputTracks = project.tracks;
      const hears = (t: Track) =>
        t.kind === 'audio' && !t.inactive && (!t.frozen || frozenState(project, t.id) !== 'fresh');
      const specs: InputSpec[] = project.tracks
        .filter((t) => hears(t) && (t.armed || t.audioInput?.monitor))
        .map((t) => ({
          num: this.numOf(t.id),
          input: t.audioInput?.input ?? 0,
          channels: t.audioInput?.channels ?? 1,
          monitor: t.audioInput?.monitor ?? false,
          record: t.armed,
          auto: this.autoMonitor,
        }));
      this.unheardInputs.clear();
      for (const t of project.tracks)
        if (hears(t) && t.armed && !t.audioInput?.monitor) this.unheardInputs.set(t.id, this.numOf(t.id));
      const key = specs
        .map((s) => `${s.num}:${s.input}:${s.channels}:${s.monitor ? 1 : 0}:${s.record ? 1 : 0}:${s.auto ? 1 : 0}`)
        .join(' ');
      if (key !== this.sentInputs) {
        this.post({ type: 'inputs', tracks: specs });
        this.sentInputs = key;
      }
      // (HO[LO] Engine records from the system's default input itself)
      this.inputWanted = specs.length > 0 && !this.remote;
      this.inputRecorded = this.inputWanted && specs.some((s) => s.record);
    }
    if (this.inputWanted && !this.inputSource && this.started) void this.openInput();
    else if (!this.inputWanted && this.inputSource) this.closeInput();
  }

  /** The input opened, once: asked again while it opens (the browser may be asking the user), it's the same one. */
  private openInput(): Promise<void> {
    if (!this.inputOpening) {
      this.inputOpening = this.openChosen().finally(() => {
        this.inputOpening = null;
        this.pendingChanged();
      });
      this.pendingChanged();
    }
    return this.inputOpening;
  }

  /** The input chosen by the time it's there: another chosen while one opens is opened in its place. */
  private async openChosen(): Promise<void> {
    while (this.ctx && this.node) {
      const device = this.inputDevice;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(device ? { deviceId: { exact: device } } : {}),
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: { ideal: 2 },
          },
        });
        // (the audio thread as it is now: the audio may have started again meanwhile)
        const { ctx, node } = this;
        const wanted = ctx && node && this.inputWanted;
        if (!wanted || device !== this.inputDevice) {
          for (const t of stream.getTracks()) t.stop();
          if (wanted) continue;
          return;
        }
        this.inputStream = stream;
        this.inputSource = ctx.createMediaStreamSource(stream);
        this.inputSource.connect(node);
      } catch (err) {
        // (one no longer asked for couldn't be opened: the one that is gets its turn)
        if (device !== this.inputDevice && this.inputWanted) continue;
        const message = err instanceof Error ? err.message : String(err);
        for (const fn of this.inputListeners) fn(message);
      }
      return;
    }
  }

  /** The input a track records is on its way (the browser may be asking the user for the microphone). */
  get recordInputComing(): boolean {
    return this.inputOpening !== null && this.inputRecorded && this.inputOpening !== this.inputNotWaitedFor;
  }

  /** The input that's opening isn't waited for any more. */
  dontWaitForInput(): void {
    this.inputNotWaitedFor = this.inputOpening;
  }

  private closeInput(): void {
    this.inputSource?.disconnect();
    this.inputSource = null;
    for (const t of this.inputStream?.getTracks() ?? []) t.stop();
    this.inputStream = null;
  }

  /**
   * Automatic monitoring, on this device: an armed track's monitored input is heard while the song is
   * stopped or recording, and its takes (not the input) while it plays back. Off: the input is heard
   * whenever it's monitored.
   */
  setAutoMonitor(on: boolean): void {
    if (on === this.autoMonitor) return;
    this.autoMonitor = on;
    // (worked out again, and sent if the audio thread has them)
    this.inputTracks = null;
    if (this.project && this.port) this.syncInputs(this.project);
  }

  /** The input audio tracks record from ('' = the system's default). */
  async setInput(deviceId: string): Promise<void> {
    this.inputDevice = deviceId;
    if (this.inputOpening) return this.inputOpening;
    if (!this.inputSource) return;
    this.closeInput();
    if (this.inputWanted) await this.openInput();
  }

  /** The input's own latency as the browser reports it, ms (null when it doesn't). */
  inputLatency(): number | null {
    const settings = this.inputStream?.getAudioTracks()[0]?.getSettings() as
      | (MediaTrackSettings & { latency?: number })
      | undefined;
    return typeof settings?.latency === 'number' ? settings.latency * 1000 : null;
  }

  /** Whether the input is open (the browser shows its microphone light). */
  get inputOpen(): boolean {
    return this.inputSource !== null;
  }

  /** Punch in or out while playing: audio tracks start or end their takes. */
  setRecording(on: boolean): void {
    this.post({ type: 'record', on });
  }

  /**
   * Hand an instrument's samples to the audio thread. In shared memory (rendering ahead, or decoded
   * there to begin with) the audio thread and every worker play the one copy, and this side keeps
   * it for the next audio thread; otherwise they're transferred, and this side keeps no copy.
   * `rate`: the rate they were loaded at. Loaded for an audio thread at another (the rate changed
   * while they came), they're loaded again, and this says false.
   */
  addSampler(spec: SamplerSpec, rate = this.sampleRate): boolean {
    if (rate !== this.sampleRate) {
      for (const fn of this.restartListeners) fn([spec.key]);
      return false;
    }
    this.samplers.add(spec.key);
    this.samplerMics.set(spec.key, Math.max(1, spec.mics?.length ?? 1));
    if (this.usedSamplers.has(spec.key)) this.unused.delete(spec.key);
    else this.markUnused(spec.key);
    let own = spec;
    if (this.ahead)
      own = {
        ...spec,
        zones: spec.zones.map((z) => ({ ...z, left: toShared(z.left), right: z.right ? toShared(z.right) : null })),
      };
    const arrays = own.zones.flatMap((z) => (z.right ? [z.left, z.right] : [z.left]));
    if (arrays.every(isShared)) this.kept.set(spec.key, { spec: own, rate });
    else this.kept.delete(spec.key);
    if (this.remote) {
      // HO[LO] Engine gets floats: one built before 16-bit samples would play their numbers as they are
      const sent = {
        ...own,
        zones: own.zones.map((z) => ({ ...z, left: floats(z.left), right: z.right && floats(z.right) })),
      };
      this.post({ type: 'sampler', spec: sent });
      return true;
    }
    this.post({ type: 'sampler', spec: own }, transferable(arrays));
    return true;
  }

  /** In shared memory as it is, or as a copy there when rendering ahead; otherwise a copy to transfer. */
  private share(a: Float32Array): Float32Array {
    if (isShared(a)) return a;
    return this.ahead ? toShared(a) : a.slice();
  }

  /** Samplers the song's tracks no longer play are let go after a grace, in every thread. */
  private pruneSamplers(graph: GraphSpec): void {
    this.usedSamplers = new Set<string>();
    for (const t of graph.tracks)
      for (const i of [t.instrument, ...t.articulations]) if (i.kind === 'sampler') this.usedSamplers.add(i.key);
    // and the kits plugins play (a Drum Replacer's)
    for (const kit of graphKits(graph)) this.usedSamplers.add(kit);
    for (const key of this.samplers) {
      if (this.usedSamplers.has(key)) this.unused.delete(key);
      else this.markUnused(key);
    }
  }

  private markUnused(key: string): void {
    if (!this.unused.has(key)) this.unused.set(key, Date.now());
    this.scheduleForget();
  }

  private scheduleForget(): void {
    if (this.unusedTimer || !this.unused.size) return;
    const due = Math.min(...this.unused.values()) + FORGET_AFTER - Date.now();
    this.unusedTimer = setTimeout(
      () => {
        this.unusedTimer = null;
        this.forgetUnused();
      },
      Math.max(0, due),
    );
  }

  private forgetUnused(): void {
    const now = Date.now();
    const gone: string[] = [];
    for (const [key, since] of this.unused) {
      if (now - since < FORGET_AFTER) continue;
      this.unused.delete(key);
      if (key.startsWith(HALL)) {
        const hall = key.slice(HALL.length);
        if (this.impulsesSent.delete(hall)) this.post({ type: 'forgetImpulse', key: hall });
        continue;
      }
      if (key.startsWith(PERFORMANCE)) {
        const perf = key.slice(PERFORMANCE.length);
        if (this.perfSent.delete(perf)) this.post({ type: 'forgetPerformance', key: perf });
        const files = this.perfFiles.get(perf);
        this.perfFiles.delete(perf);
        if (files) forgetSampleFiles(files.pack, files.files);
        continue;
      }
      if (!this.samplers.delete(key)) continue;
      this.kept.delete(key);
      this.post({ type: 'forgetSampler', key });
      gone.push(key);
    }
    if (gone.length) for (const fn of this.forgetListeners) fn(gone);
    this.scheduleForget();
  }

  /**
   * Instruments (`pack/name`) whose map or files changed, and spaces (`pack/name`, or `pack/` for every
   * one of a pack): what this side and the audio thread hold of them (the instruments, their Performance
   * parts' samples, the spaces' responses) let go, and the song's spaces and parts asked for again; its
   * instruments are loaded again by whoever loads them (the library says so). Nothing else of their packs
   * is let go.
   */
  forgetInstruments(instruments: readonly string[], spaces: readonly string[]): void {
    const of = new Set(instruments);
    const gone: string[] = [];
    for (const key of [...this.samplers]) {
      if (!of.has(key)) continue;
      this.samplers.delete(key);
      this.kept.delete(key);
      this.unused.delete(key);
      this.post({ type: 'forgetSampler', key });
      gone.push(key);
    }
    // a space's response (its key "file:pack/name@rate"): made again from the file there now
    const fromThem = (key: string) => {
      if (!key.startsWith('file:')) return false;
      const space = key.slice(5, key.lastIndexOf('@'));
      return spaces.some((s) => (s.endsWith('/') ? space.startsWith(s) : space === s));
    };
    for (const key of [...this.impulsesSent]) {
      if (!fromThem(key)) continue;
      this.impulsesSent.delete(key);
      // (a job still on its way for it is of the file let go of: what it brings is dropped)
      this.impulseMade.forget(key);
      this.unused.delete(HALL + key);
      this.post({ type: 'forgetImpulse', key });
    }
    this.impulseQueue = this.impulseQueue.filter((j) => !fromThem(j.key));
    for (const key of [...this.perfSent.keys()]) {
      if (!of.has(key)) continue;
      this.perfSent.delete(key);
      this.unused.delete(PERFORMANCE + key);
      this.post({ type: 'forgetPerformance', key });
      const files = this.perfFiles.get(key);
      this.perfFiles.delete(key);
      if (files) forgetSampleFiles(files.pack, files.files);
    }
    for (const t of this.project?.tracks ?? [])
      if (t.instrument.type === 'performance' && of.has(`${t.instrument.pack}/${t.instrument.name}`))
        this.sentParts.delete(t.id);
    if (gone.length) for (const fn of this.forgetListeners) fn(gone);
    if (this.project) {
      // (the song's parts planned again where theirs were let go, and its spaces asked for again: the
      // same song otherwise, so nothing else is sent again)
      this.synced = null;
      this.sync(this.project);
      this.syncImpulses(performed(this.project, hosted.plays));
    }
  }

  /** Called with the sampler keys a restarted audio thread needs again. */
  onRestart(fn: (keys: string[]) => void): () => void {
    this.restartListeners.add(fn);
    return () => this.restartListeners.delete(fn);
  }

  /** Called with the sampler keys let go because no track plays them any more. */
  onForget(fn: (keys: string[]) => void): () => void {
    this.forgetListeners.add(fn);
    return () => this.forgetListeners.delete(fn);
  }

  hasSampler(key: string): boolean {
    return this.samplers.has(key);
  }

  /**
   * Transport commands are numbered. Until the audio thread reports it has taken in the latest (it
   * can be a moment behind, for instance while a song is first handed to it), the playhead is where
   * the page last put it, so a Play pressed meanwhile starts from the right place.
   */
  private cmd = 0;
  private told = { frame: 0, playing: false };

  private caughtUp(): boolean {
    return (this.transport[5] ?? 0) >= this.cmd;
  }

  /** Frames the mix's sound is behind the song (its plugins' look-ahead, compensated): what's heard is that far back. */
  private lookahead(): number {
    return this.caughtUp() && this.transport[1] === 1 ? (this.transport[6] ?? 0) : 0;
  }

  /**
   * The audio thread's load: the share of each block's time the engine takes (smoothed), its recent
   * peak, how many blocks have overrun their time, and whether its clock can time a single block
   * (if not, the average is all there is).
   */
  dsp(): {
    load: number;
    peak: number;
    overloads: number;
    fine: boolean;
    ahead: { loads: number[]; stalls: number } | null;
    stream: { clips: number; waits: number; stalls: number; failed: number } | null;
  } {
    const t = this.transport;
    const ahead = this.aheadNow();
    const spec = this.ahead?.stream;
    const counts = spec ? streamCounts(spec) : null;
    return {
      load: (t[TR_LOAD] as number | undefined) ?? 0,
      peak: (t[TR_LOAD_PEAK] as number | undefined) ?? 0,
      overloads: (t[TR_OVERLOADS] as number | undefined) ?? 0,
      fine: t[TR_FINE_CLOCK] === 1,
      // (HO[LO] Engine's last stats may be from before its pool started afresh: never below zero)
      ahead: ahead ? { loads: ahead.loads, stalls: Math.max(0, ahead.stalls - this.stallsSeen) } : null,
      // recordings from the device's storage: how many, the workers' waits for a page, the blocks
      // the song waited for one, pages that couldn't be read
      stream:
        counts && this.ahead
          ? {
              clips: this.streamSent.size,
              waits: counts.waits,
              stalls: Math.max(0, this.ahead.ioStalls() - this.ioStallsSeen),
              failed: counts.failed,
            }
          : null,
    };
  }

  /** The workers rendering ahead: the page's own, or HO[LO] Engine's (as it last said). */
  private aheadNow(): { loads: number[]; stalls: number } | null {
    if (this.ahead) return { loads: this.ahead.loads(), stalls: this.ahead.stalls() };
    return this.remote ? (companion.snapshot().stats?.ahead ?? null) : null;
  }

  resetLoad(): void {
    this.post({ type: 'resetLoad' });
    this.stallsSeen = this.aheadNow()?.stalls ?? 0;
    this.ioStallsSeen = this.ahead?.ioStalls() ?? 0;
  }
  private stallsSeen = 0;
  /** The storage's stalls when the readings were last reset (Settings › Audio, Reset). */
  private ioStallsSeen = 0;

  private songFrame(): number {
    return this.caughtUp() ? (this.transport[0] as number) - this.lookahead() : this.told.frame;
  }

  play(fromTick: number, record = false, countInBars = 0): void {
    // (a drag's note isn't heard again once the song plays: the song stops any audition itself)
    this.previewing = null;
    // starting: the strips laid out afresh by how long each has been taking, if that helps a good deal
    // (a strip that moves builds what it plays with as it starts)
    if (this.ahead && !this.playing) for (const m of this.ahead.rebalance(1.25)) this.post(m);
    const played = this.toPlayed(fromTick);
    const frame = Math.round(tickToFrame(this.segments, played));
    // the count-in: the bars before where playing starts, each in its own time signature and at its own
    // tempo, as the song plays them (its clicks are the song's beats there; before the song's start,
    // bars of its first)
    const meter = this.project?.meter ?? [];
    const bar = tickToBarBeat(meter, fromTick).bar;
    const lead = barToTick(meter, bar) - barToTick(meter, bar - countInBars);
    const countIn = countInBars > 0 ? Math.max(0, frame - Math.round(tickToFrame(this.segments, played - lead))) : 0;
    this.post({ type: 'play', frame, record, countIn, cmd: ++this.cmd });
    this.told = { frame: frame - countIn, playing: true };
  }

  stop(): void {
    const frame = this.songFrame();
    this.post({ type: 'stop', cmd: ++this.cmd });
    this.told = { frame, playing: false };
    this.keepAhead();
  }

  /** The song whose strips' timings the workers' layout began from (null: none yet on these workers). */
  private aheadSong: string | null = null;

  /** A song's strips as they were last timed playing here, by the numbers they have now. */
  private knownAhead(project: string, graph: GraphSpec): Map<number, AheadTiming> | undefined {
    const kept = loadAheadTimings(project, this.sampleRate);
    if (!kept) return undefined;
    const known = new Map<number, AheadTiming>();
    for (const s of [...graph.tracks, ...graph.buses]) {
      const t = kept.get(s.id);
      if (t) known.set(s.num, t);
    }
    return known;
  }

  /** What the song's strips take as they play here, kept for the next time it's opened (and how this device runs against the guesses). */
  private keepAhead(): void {
    const project = this.project;
    if (!this.ahead || !project || this.aheadSong !== project.id) return;
    const ids = new Map([...this.nums].map(([id, n]) => [n, id]));
    const strips = new Map<string, AheadTiming>();
    for (const [num, t] of this.ahead.timings()) {
      const id = ids.get(num);
      if (id) strips.set(id, t);
    }
    saveAhead(project.id, this.sampleRate, strips, this.ahead.calibration());
  }

  /** The playhead to a tick of the song as written. */
  locate(tick: number): void {
    if (!this.port) {
      // before the audio starts the playhead is kept in ticks (the tempo map needs the device's rate)
      this.idleTick = tick;
      return;
    }
    this.locateAt(this.toPlayed(tick));
  }

  /**
   * Where a tick of the song as written plays: of the times it does (a repeat plays it more than
   * once), the one nearest the playhead, so the second time through stays the second.
   */
  private toPlayed(tick: number): number {
    const map = this.map;
    if (!map || tick < 0 || !this.port) return tick;
    const times = playedTimes(map, tick);
    if (!times.length) return playedAt(map, tick);
    const now = this.playedTick();
    return times.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
  }

  /** The playhead to a tick of the song as played (`same`: the one it's on, whose frame a new tempo has moved). */
  private locateAt(tick: number, same = false): void {
    const frame = Math.round(tickToFrame(this.segments, tick));
    const playing = this.playing;
    this.post({ type: 'locate', frame, cmd: ++this.cmd, ...(same ? { same } : {}) });
    this.told = { frame, playing };
  }

  /** Whether this browser can choose the sound device (Chrome and Edge can). */
  get canChooseOutput(): boolean {
    return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
  }

  /** Play through a particular sound device (a USB interface, wired headphones); '' is the default. */
  async setOutput(deviceId: string): Promise<void> {
    this.output = deviceId;
    // (HO[LO] Engine plays through the system's default device)
    const ctx = (this.remote ? null : this.ctx) as
      | (AudioContext & { setSinkId?: (id: string) => Promise<void> })
      | null;
    if (ctx?.setSinkId) await ctx.setSinkId(deviceId);
  }

  /** Low Latency Mode: plugins that would delay what you play (the limiter's look-ahead) don't. */
  setLowLatency(on: boolean): void {
    this.lowLatency = on;
    this.post({ type: 'lowLatency', on });
  }

  /**
   * The real round trip on this device: clicks out of the speakers, heard again by the microphone
   * (echo cancellation, noise suppression and automatic gain off). Resolves with the median in ms,
   * the input's own latency where the browser reports it, and how many clicks were heard.
   */
  async measureRoundTrip(seconds = 5): Promise<{ roundTrip: number | null; input: number | null; heard: number }> {
    const ctx = this.ctx;
    if (!ctx) throw new Error('Start the studio first');
    // HO[LO] Engine measures its own device, with the system's default microphone
    if (this.remote) return companion.measure(seconds);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'holo-loopback', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    const echoes: number[] = [];
    node.port.onmessage = (e: MessageEvent<{ type: string; frames: number }>) => {
      if (e.data.type === 'echo') echoes.push((e.data.frames / ctx.sampleRate) * 1000);
    };
    source.connect(node);
    node.connect(ctx.destination);
    await new Promise((r) => setTimeout(r, seconds * 1000));
    node.disconnect();
    source.disconnect();
    const settings = stream.getAudioTracks()[0]?.getSettings() as MediaTrackSettings & { latency?: number };
    for (const t of stream.getTracks()) t.stop();
    echoes.sort((a, b) => a - b);
    return {
      roundTrip: echoes.length ? (echoes[Math.floor(echoes.length / 2)] as number) : null,
      input: typeof settings?.latency === 'number' ? settings.latency * 1000 : null,
      heard: echoes.length,
    };
  }

  /** `audition`: one click now, to hear the sound and level. */
  /**
   * Listen's A/B and streaming level, on this device: a reference track heard alone in place of the
   * mix, past the master's plugins, at a level (B), or the mix turned up or down (streaming level).
   * Null for the mix as it is. The song never changes: only what the engine is given to play.
   */
  setListening(l: Listening | null): void {
    this.listening = l;
    this.graphFrom = null;
    this.synced = null;
    if (this.given) this.syncNow(this.given, false);
  }

  /** The mix as it plays, off the master: its loudness in the last 3 s and since play started (LUFS), its peak (dBFS); null where there's none yet. */
  mixLoudness(): { short: number | null; integrated: number | null; peak: number | null } {
    const t = this.transport;
    const v = (i: number) => {
      const x = t[i];
      return x !== undefined && Number.isFinite(x) ? x : null;
    };
    const peak = v(TR_MIX_PEAK);
    return {
      short: v(TR_MIX_SHORT),
      integrated: v(TR_MIX_LOUDNESS),
      peak: peak !== null && peak > 0 ? 20 * Math.log10(peak) : null,
    };
  }

  /** Listen: what's heard after the master (monitor.ts), on this device; "off" for the mix as it is. */
  setMonitor(mode: MonitorMode): void {
    this.monitorMode = mode;
    this.post({ type: 'monitor', mode });
  }

  setMetronome(on: boolean, level = 0.6, sound: ClickSound = 'beep', audition = false): void {
    this.post({ type: 'metronome', on, level, sound, ...(audition ? { audition } : {}) });
  }

  panic(): void {
    this.post({ type: 'panic' });
  }

  get playing(): boolean {
    return this.caughtUp() ? this.transport[1] === 1 : this.told.playing;
  }

  /** The playhead in ticks of the song as written (negative during a count-in). */
  positionTick(): number {
    if (!this.port) return this.idleTick;
    return writtenAt(this.map, this.playedTick()).tick;
  }

  /** Which time through the music under the playhead this is (1, 2… where it repeats). */
  positionPass(): number {
    return this.port ? writtenAt(this.map, this.playedTick()).n : 1;
  }

  /** The playhead in ticks of the song as played (a recording's end). */
  playedPosition(): number {
    return this.port ? this.playedTick() : this.idleTick;
  }

  /** The playhead in ticks of the song as played. */
  private playedTick(): number {
    const frame = this.songFrame();
    if (frame < 0) return frame / (this.segments[0]?.framesPerTick ?? 25);
    // (a tick's place is the nearest whole frame: there, it's that tick, not one a little off it. Taken
    // for that at a new tempo, or another sample rate, the playhead would leave the beat it stands on)
    // (while it plays, its place is what has been played, to the frame)
    const tick = frameToTick(this.segments, frame);
    if (this.playing) return tick;
    const whole = Math.round(tick);
    return Math.round(tickToFrame(this.segments, whole)) === frame ? whole : tick;
  }

  /** Where a tick of the song as played is in the song as written, and which time through. */
  writtenOf(played: number): { tick: number; n: number } {
    return writtenAt(this.map, played);
  }

  /** How the song plays (its repeats and jumps), as of the last sync; null when straight through. */
  get playMap(): PlayMap | null {
    return this.map;
  }

  /**
   * The song tick that was being heard at a performance.now() time: what a played note lines up
   * with. HO[LO] Engine says itself which of its frames was being heard (`frame`).
   */
  heardTick(performanceTime: number, frame?: number): number | null {
    const played = this.heardPlayedTick(performanceTime, frame);
    return played === null ? null : writtenAt(this.map, played).tick;
  }

  /** The same, in ticks of the song as played (a recording keeps these, to place each pass's notes). */
  heardPlayedTick(performanceTime: number, frame?: number): number | null {
    const ctx = this.ctx;
    if (!ctx || !this.playing) return null;
    if (!this.caughtUp()) return frameToTick(this.segments, Math.max(0, this.told.frame));
    let heardFrame: number;
    if (this.remote) heardFrame = frame !== undefined && frame >= 0 ? frame : (this.transport[2] as number);
    else {
      const ts = ctx.getOutputTimestamp();
      const contextTime = ts.contextTime ?? ctx.currentTime;
      const perf = ts.performanceTime ?? performance.now();
      heardFrame = (contextTime + (performanceTime - perf) / 1000) * ctx.sampleRate;
    }
    let song = (this.transport[0] as number) - this.lookahead() + (heardFrame - (this.transport[2] as number));
    const c = this.cycle;
    if (c?.on && c.end > c.start) {
      const s = tickToFrame(this.segments, c.start);
      const e = tickToFrame(this.segments, c.end);
      if (song >= e) song = s + ((song - s) % (e - s));
      if (song < s && (this.transport[0] as number) >= s && heardFrame < (this.transport[2] as number)) {
        // heard before the last jump back: it belongs at the cycle's end
        song = e - (s - song);
      }
    }
    if (song < 0) return song / (this.segments[0]?.framesPerTick ?? 25);
    return frameToTick(this.segments, song);
  }

  /**
   * Live MIDI to a track, straight into the audio thread (shared memory when there is). An inactive
   * track has nothing to play it, nor has a frozen one playing its render.
   */
  live(status: number, d1: number, d2: number, trackId: string): void {
    if (this.inactive.has(trackId) || this.rendered.has(trackId)) return;
    this.liveNum(status, d1, d2, this.numOf(trackId));
  }

  liveNum(status: number, d1: number, d2: number, num: number): void {
    const word = (status & 0xff) | ((d1 & 0x7f) << 8) | ((d2 & 0x7f) << 16);
    const ring = this.ring;
    if (ring) {
      const w = Atomics.load(ring, 0);
      const next = (w + 1) % RING_EVENTS;
      if (next === Atomics.load(ring, 1)) return; // full: the audio thread has stopped reading
      const i = RING_HEADER + w * EVENT_INTS;
      ring[i] = word;
      ring[i + 1] = num;
      Atomics.store(ring, 0, next);
      return;
    }
    this.liveFallback.push(status, d1, d2, num);
    if (!this.liveScheduled) {
      this.liveScheduled = true;
      queueMicrotask(() => {
        this.liveScheduled = false;
        this.post({ type: 'live', events: this.liveFallback });
        this.liveFallback = [];
      });
    }
  }

  /** Where each track's live notes play, as the audio thread was last told (by track id), and the port it was told on. */
  private liveArts = new Map<string, number>();
  private liveArtsPort: unknown = null;

  /** The articulation a track's live notes play on: an index into its list, 1 its first (0: its own instrument). */
  setLiveArt(trackId: string, art: number): void {
    if (!this.port) return;
    if (this.liveArtsPort !== this.port) {
      this.liveArts.clear();
      this.liveArtsPort = this.port;
    }
    if ((this.liveArts.get(trackId) ?? 0) === art) return;
    this.liveArts.set(trackId, art);
    this.post({ type: 'liveArt', num: this.numOf(trackId), art });
  }

  /** Play a note on a track for a moment (clicking a key or drawing a note). */
  audition(trackId: string, pitch: number, velocity = 96, ms = 300): void {
    if (!this.started) return;
    const p = Math.max(0, Math.min(127, Math.round(pitch)));
    this.live(0x90, p, velocity, trackId);
    setTimeout(() => this.live(0x80, p, 0, trackId), ms);
  }

  /** Peak left, peak right (0..1+) and gain reduction (dB) of a track, bus or "master". */
  meter(id: string): [number, number, number] {
    return this.meterInto(id, [0, 0, 0]);
  }

  /** A channel's meter read into an array of the caller's (what reads every channel many times a second makes none). */
  meterInto(id: string, out: [number, number, number]): [number, number, number] {
    const num = id === 'master' ? 0 : this.nums.get(id);
    const at = num === undefined ? -1 : num * METER_FLOATS;
    out[0] = at < 0 ? 0 : (this.meters[at] ?? 0);
    out[1] = at < 0 ? 0 : (this.meters[at + 1] ?? 0);
    out[2] = at < 0 ? 0 : (this.meters[at + 2] ?? 0);
    return out;
  }

  /**
   * What a channel's meter shows: its sound as meterInto reads it, and an armed track's input on top
   * while it isn't monitored (unheard, nothing else would show it).
   */
  shownMeterInto(id: string, out: [number, number, number]): [number, number, number] {
    this.meterInto(id, out);
    const num = this.unheardInputs.get(id);
    if (num === undefined) return out;
    const at = INPUT_AT + num * INPUT_FLOATS;
    out[0] = Math.max(out[0], this.meters[at] ?? 0);
    out[1] = Math.max(out[1], this.meters[at + 1] ?? 0);
    return out;
  }

  /** A track's input as it comes in, heard or not (what a take records): peak left and right, read into the caller's array. */
  inputLevelInto(id: string, out: [number, number]): [number, number] {
    const num = this.nums.get(id);
    const at = num === undefined ? -1 : INPUT_AT + num * INPUT_FLOATS;
    out[0] = at < 0 ? 0 : (this.meters[at] ?? 0);
    out[1] = at < 0 ? 0 : (this.meters[at + 1] ?? 0);
    return out;
  }

  /** A plugin window opened: meter that plugin's own gain reduction (not the whole channel's). */
  watchPlugin(target: string, plugin: string): void {
    if (this.inactive.has(target)) return;
    const num = target === 'master' ? 0 : this.numOf(target);
    this.post({ type: 'watch', num, plugin });
  }

  /**
   * The open plugin window's readings (its plugin's own: a spectrum, a pitch, each band's
   * reduction), or null while it has none: the plugin doesn't give any, or isn't playing.
   */
  pluginScope(plugin: string): Float32Array | null {
    const m = this.meters;
    // (only this plugin's own: for a moment after a window opens, the last one's are still there)
    if (m.length < SCOPE_AT + SCOPE_FLOATS || m[SCOPE_AT] !== scopeTag(plugin)) return null;
    if (this.scopeOf !== m) {
      this.scopeOf = m;
      this.scopeView = m.subarray(SCOPE_AT + 1, SCOPE_AT + SCOPE_FLOATS);
    }
    return this.scopeView;
  }
  private scopeOf: Float32Array<ArrayBufferLike> | null = null;
  private scopeView: Float32Array<ArrayBufferLike> | null = null;

  /** The watched plugin's gain reduction on a channel, dB. */
  pluginGr(target: string): number {
    const num = target === 'master' ? 0 : this.nums.get(target);
    if (num === undefined) return 0;
    return this.meters[num * METER_FLOATS + 3] ?? 0;
  }

  latency(): LatencyInfo {
    const ctx = this.ctx;
    const remote = this.remote ? companion.device : null;
    if (remote)
      return {
        base: 0,
        output: (remote.buffer / remote.rate) * 1000,
        sampleRate: remote.rate,
        sharedMemory: false,
        companion: remote,
      };
    return {
      base: (ctx?.baseLatency ?? 0) * 1000,
      output: ((ctx as AudioContext & { outputLatency?: number })?.outputLatency ?? 0) * 1000,
      sampleRate: this.sampleRate,
      sharedMemory: this.ring !== null,
      companion: null,
    };
  }
}

/** What a planned part is planned from: its notes, its instrument, the song's tempo and shared settings. */
function partFrom(t: Track, project: Project): readonly unknown[] {
  return [t.instrument, t.regions, project.tempo, project.performance ?? null, t.articulations];
}

function partKey(t: Track, project: Project): string {
  // (a Dynamics lane's mode is only how the studio records over it: the same part)
  return JSON.stringify(partFrom({ ...t, instrument: soundingInstrument(t.instrument) }, project));
}

/** A sample as floats (a copy, when it's 16-bit). */
function floats(a: SampleFrames): Float32Array {
  if (a instanceof Float32Array) return a;
  const out = new Float32Array(a.length);
  const scale = sampleScale(a);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] as number) * scale;
  return out;
}

/** A clip's channels when they're floats (null: held as 16-bit). */
function floatChannels(channels: SampleFrames[]): Float32Array[] | null {
  return channels[0] instanceof Int16Array ? null : (channels as Float32Array[]);
}

function isShared(a: ArrayBufferView): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && a.buffer instanceof SharedArrayBuffer;
}

/** The buffers to transfer with a message: shared memory goes by reference and can't be. */
function transferable(arrays: ArrayBufferView[]): Transferable[] {
  const out: Transferable[] = [];
  for (const a of arrays) if (!isShared(a) && !out.includes(a.buffer as ArrayBuffer)) out.push(a.buffer as ArrayBuffer);
  return out;
}

/** A sequence in shared memory (toShared, for events): every engine reads the one copy instead of taking its own. */
function sharedEvents(events: Float64Array): Float64Array {
  if (isShared(events)) return events;
  const s = new Float64Array(new SharedArrayBuffer(events.byteLength));
  s.set(events);
  return s;
}

/** A sequence without its notes (its controllers stay). */
function withoutNotes(events: Float64Array): Float64Array {
  const kept: number[] = [];
  for (let i = 0; i < events.length; i += EVENT_SIZE) {
    const kind = events[i + 1] as number;
    if (kind === EV_ON || kind === EV_OFF) continue;
    for (let j = 0; j < EVENT_SIZE; j++) kept.push(events[i + j] as number);
  }
  return new Float64Array(kept);
}

/** A Performance instrument's measurements at another rate (the decoder resamples its files to the context's). */
function atRate(perf: PerformanceManifest, sr: number): PerformanceManifest {
  const k = sr / 44100;
  if (k === 1) return perf;
  const at = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * k));
  return {
    ...perf,
    rows: perf.rows.map((r) => ({
      ...r,
      start: at(r.start) as number,
      attack: at(r.attack) as number,
      frames: at(r.frames) as number,
      cleanEnd: at(r.cleanEnd),
      loopStart: at(r.loopStart),
      loopEnd: at(r.loopEnd),
    })),
  };
}

export const engine = new AudioEngine();

/** A recording the device's storage has no room for (AudioEngine.noRoom). */
export interface NoRoom {
  project: string;
  /** The tracks that play it. */
  tracks: string[];
  /** About how much it needs there (bytes). */
  bytes: number;
}

/** A clip of the song's audio this device plays now (AudioEngine.wantedAudio). */
export interface WantedClip {
  file: string;
  /** Its copy in the device's storage at this rate (stream-file.ts copyOf), whether or not one is kept. */
  copy: string | null;
  /** Played from the device's storage (its copy is what's played). */
  streamed: boolean;
  /** The song's file itself is read (the notes view, a Sampler, a plugin's data). */
  needsFile: boolean;
}

export interface WantedAudio {
  project: string;
  rate: number;
  clips: WantedClip[];
}

// a clip held here is read from its copy in the device's storage when one is kept: exactly what
// decoding its file would give, with no download (Settings › Audio's choice changed, say)
audioFiles.readCopiesWith((project, clip, rate, shared) =>
  streamStore.read(streamKey({ project, file: clip.file, stretch: clip.stretch, rate, engine: STUDIO_ENGINE }), shared),
);
