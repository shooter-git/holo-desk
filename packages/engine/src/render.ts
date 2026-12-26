/**
 * Rendering a song to audio with the engine, anywhere: the studio's Bounce (in a worker) and headless
 * renders (the server, `holo render-audio`, a creation's build) run this same function with the
 * same sample decoding, so the same session always gives the same numbers.
 */
import type { PlaysHosted } from '@holo/session';
import {
  type AudioClip,
  cleanPad,
  type KitPad,
  type KitPadSettings,
  type PlayMap,
  type Project,
  performed,
  playedAt,
  playedEnd,
  playedTimes,
  playMap,
  type SampleInstrument,
  type SampleMic,
  thawed,
} from '@holo/session';
import {
  AheadPool,
  type AheadTiming,
  aheadGuess,
  aheadMade,
  aheadPartGuess,
  aheadShared,
  aheadTrackGuess,
} from './ahead.ts';
import {
  clipKey,
  compileClips,
  compileGraph,
  compileTempo,
  compileTrack,
  instrumentSpec,
  meterTicks,
  songClips,
  songImpulses,
  songKits,
  tickToFrame,
} from './compile.ts';
import { prepareImpulse } from './convolver.ts';
import { EngineCore } from './core.ts';
import type { HostedBridge } from './hosted.ts';
import { finish } from './master.ts';
import { renderNotePatch } from './notes/patch.ts';
import { songPatches } from './notes/plan.ts';
import {
  isPlanned,
  type PerformanceManifest,
  partArticulations,
  partInstruments,
  partReach,
  partSamples,
  partWithin,
  planTrack,
  wrapPlans,
} from './parts.ts';
import { playedKeys, playedZones } from './played.ts';
import { readPartials } from './prism-sources.ts';
import {
  type AheadSpec,
  EV_BEND,
  EV_CC,
  EV_OFF,
  EV_ON,
  EVENT_SIZE,
  type GraphSpec,
  type SampleFrames,
  type SamplerSpec,
  type SampleZone,
  type ToWorklet,
} from './protocol.ts';
import { resample } from './resample.ts';
import { buildSampleSampler } from './sample-instrument.ts';
import { type ImpulseSource, impulseFromAudio } from './space.ts';
import { generateSpace } from './spaces.ts';
import { stretchAudio } from './stretch.ts';
import { decodeWav } from './wav.ts';

export interface ZoneManifest {
  file: string;
  root: number;
  lo: number;
  hi: number;
  lovel: number;
  hivel: number;
  /** dB */
  gain: number;
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  rate: number;
  rr: number;
  /** Choke group, the group that chokes it, release trigger and release time (see SampleZone). */
  group?: number;
  offBy?: number;
  trigger?: 'release' | 'pedalDown' | 'pedalUp';
  part?: number;
  decay?: number;
  release?: number;
  /** Frames (at its rate) faded out before its end, as it's loaded: a sample kept shorter than its file. */
  fadeOut?: number;
  /** The microphone it was recorded with, and where it sits if mono (see SampleZone). */
  mic?: string;
  pan?: number;
  /** An instrument that plays through a synth: the synth's source the zone is for (see SampleZone). */
  source?: number;
  /** The file is a partial set (prism-sources.ts's writePartials), not audio. */
  partials?: boolean;
}

/**
 * Fade a loaded sample's last `frames` out (an S curve to silence), in place: where a pack keeps a
 * sample shorter than its file, it ends without a click.
 */
export function fadeTail(data: SampleFrames, frames: number): void {
  const n = Math.min(Math.round(frames), data.length);
  // (16-bit frames round to the nearest step: storing would cut toward zero)
  const whole = data instanceof Int16Array;
  for (let i = 0; i < n; i++) {
    const t = (i + 1) / n;
    const j = data.length - n + i;
    const v = (data[j] as number) * (1 - t * t * (3 - 2 * t));
    data[j] = whole ? Math.round(v) : v;
  }
}

/** What a played instrument asks of the sampler besides its zones (see SamplerSpec). */
export interface PlayingManifest {
  polyphony?: number;
  notePolyphony?: number;
  offTime?: number;
  undamped?: number;
  releaseDecay?: number;
  releaseVelocityRange?: number;
  /** A multi-microphone instrument's microphones (see SamplerSpec). */
  mics?: SampleMic[];
  /** A kit's pads, every piece once, in rows of four: the key each plays, what sounds there, and its own settings. */
  pads?: KitPad[];
}

/** The zone's and the instrument's optional settings, as the sampler takes them (only those the pack has). */
type ZoneExtras = Pick<
  SampleZone,
  'group' | 'offBy' | 'trigger' | 'part' | 'decay' | 'release' | 'mic' | 'pan' | 'source'
>;

export function zoneExtras(z: ZoneManifest): ZoneExtras {
  const out: ZoneExtras = {};
  if (z.group) out.group = z.group;
  if (z.offBy) out.offBy = z.offBy;
  if (z.trigger === 'release' || z.trigger === 'pedalDown' || z.trigger === 'pedalUp') out.trigger = z.trigger;
  if (z.part) out.part = z.part;
  if (z.decay !== undefined) out.decay = z.decay;
  if (z.release !== undefined) out.release = z.release;
  if (typeof z.mic === 'string' && z.mic) out.mic = z.mic;
  if (typeof z.pan === 'number' && Number.isFinite(z.pan) && z.pan !== 0) out.pan = Math.max(-1, Math.min(1, z.pan));
  if (typeof z.source === 'number' && Number.isInteger(z.source) && z.source >= 1) out.source = z.source;
  return out;
}

/** An instrument's synth, when it plays through one (its zones are then that synth's data, see SamplerSpec). */
export function synthExtras(m: { synth?: unknown; params?: unknown }): {
  synth?: string;
  params?: Record<string, number>;
} {
  if (typeof m.synth !== 'string' || !m.synth) return {};
  const params: Record<string, number> = {};
  if (m.params && typeof m.params === 'object')
    for (const [k, v] of Object.entries(m.params)) if (typeof v === 'number' && Number.isFinite(v)) params[k] = v;
  return { synth: m.synth, params };
}

/** A partial-set zone, loaded: its data in place of frames. */
export function partialZone(z: ZoneManifest, bytes: Uint8Array): SampleZone | null {
  const partials = readPartials(bytes);
  if (!partials) return null;
  return {
    left: new Float32Array(0),
    right: null,
    root: z.root,
    lo: z.lo,
    hi: z.hi,
    lovel: z.lovel,
    hivel: z.hivel,
    gain: 10 ** (z.gain / 20),
    loopStart: 0,
    loopEnd: 0,
    rr: z.rr,
    ...zoneExtras(z),
    partials,
  };
}

/** What a played instrument asks of the sampler, as the sampler takes it (its pads only those with settings). */
export type PlayingExtras = Omit<PlayingManifest, 'pads'> & { pads?: KitPadSettings[] };

export function playingExtras(m: PlayingManifest): PlayingExtras {
  const out: PlayingExtras = {};
  if (m.polyphony) out.polyphony = m.polyphony;
  if (m.notePolyphony) out.notePolyphony = m.notePolyphony;
  if (m.offTime !== undefined) out.offTime = m.offTime;
  if (m.undamped !== undefined) out.undamped = m.undamped;
  if (m.releaseDecay !== undefined) out.releaseDecay = m.releaseDecay;
  if (m.releaseVelocityRange !== undefined) out.releaseVelocityRange = m.releaseVelocityRange;
  if (Array.isArray(m.mics) && m.mics.length) {
    out.mics = m.mics
      .filter((x) => typeof x?.id === 'string' && x.id)
      .map((x) => ({
        id: x.id,
        name: typeof x.name === 'string' && x.name ? x.name : x.id,
        ...(typeof x.level === 'number' && Number.isFinite(x.level) ? { level: x.level } : {}),
        ...(typeof x.pan === 'number' && Number.isFinite(x.pan) && x.pan !== 0
          ? { pan: Math.max(-1, Math.min(1, x.pan)) }
          : {}),
      }));
  }
  // only the pads with settings of their own (their names are the screen's)
  if (Array.isArray(m.pads)) {
    const pads = m.pads.map(cleanPad).filter((p): p is KitPadSettings => p !== null);
    if (pads.length) out.pads = pads;
  }
  return out;
}

export interface InstrumentManifest extends PlayingManifest {
  pack: string;
  name: string;
  /** A built-in synth it plays through (Prism's sounds), and its patch. */
  synth?: string;
  params?: Record<string, number>;
  /** How a Performance instrument plays it (the creation's own sampler), when the pack has it. */
  performance?: PerformanceManifest;
  release: number;
  attack: number;
  oneShot: boolean;
  pitched?: boolean;
  velocityRange: number;
  zones: ZoneManifest[];
}

/** Where a render gets what it plays: instruments and their samples, and the song's audio files. */
export interface RenderSource {
  instrument(pack: string, name: string): Promise<InstrumentManifest>;
  /** A sample file of a pack (WAV). */
  sample(pack: string, file: string): Promise<Uint8Array>;
  /** One of the song's audio files (WAV). */
  audio(file: string): Promise<Uint8Array>;
  /** An impulse response file of a pack (WAV: 1, 2 or 4 channels). */
  impulse(pack: string, name: string): Promise<Uint8Array>;
}

export interface RenderOptions {
  /** Frames a second of the result (and of the engine). */
  sampleRate: number;
  /** Ticks; the whole song by default. */
  from?: number;
  to?: number;
  /**
   * `to` is where the whole song ends as it's written: the render goes on to where it ends as it's played,
   * with the repeat of its last bars. Otherwise it ends the first time the song gets to `to`.
   */
  whole?: boolean;
  /** Seconds after the end for reverb and ringing notes. */
  tail?: number;
  /** false: the mix as it plays, without the song's finish (mastering). */
  finish?: boolean;
  /** false: from..to as it plays, even when the song is a loop. */
  loop?: boolean;
  /**
   * 'all': every zone of every instrument is loaded. Otherwise only those the song can sound
   * (played.ts), which renders the same to the byte in less time and memory.
   */
  samples?: 'played' | 'all';
  /**
   * Engines side by side, on threads the caller starts (a host with cores to spare): the same
   * render to the byte, sooner. Without it, one engine on this thread, as ever.
   */
  split?: RenderSplit;
  onProgress?: (text: string) => void;
  /**
   * Installed plugins (HO[LO] Engine's renders): the bridge to their helpers, and which of the song's
   * play here. Without them, a plugin track plays its render and an insert is left out (performed()).
   */
  hosted?: HostedBridge;
  plays?: PlaysHosted;
  /**
   * Strips (by id) whose sound before their fader is kept apart too, in the same pass: a freeze's
   * installed plugin's other outputs, each into a bus of its own (muted there, so the mix is the track's
   * alone). On one engine (a split render has none).
   */
  taps?: readonly string[];
}

/** A thread of a split render, as the render sees it, wherever it runs. */
export interface RenderThread {
  /** A message of the song's, in the order every engine gets them. The thread plays nothing until `go`. */
  post(msg: ToWorklet): void;
  /** The whole song has been posted: play it, block after block. */
  go(): void;
  /** Stop, and say what went wrong in its engine, if anything did (null: nothing). */
  end(): Promise<string | null>;
}

/**
 * How a render is split over threads: how many, and how one is started. A thread runs an engine
 * that takes part in the pool (`spec`) with a render's own settings (every strip played through, no
 * fades at the transport), holds what it's posted until it's told to go, and then plays as a
 * render-ahead worker does (AheadWorker). `failed` is told when its engine reports an error or the
 * thread stops by itself: the render then starts over on one engine.
 */
export interface RenderSplit {
  workers: number;
  start(spec: AheadSpec, sampleRate: number, failed: (why: string) => void): RenderThread;
  /** How long the threads may go without a block before the render is made on one engine instead, ms (two minutes). */
  patience?: number;
  /**
   * What an earlier split render found each strip to cost (`learned`), for whoever keeps it: the
   * strips are shared out by it, more evenly than by guesses, so the render is sooner. It changes
   * nothing of what's rendered.
   */
  costs?: RenderCosts | null;
  /** Told, after a split render that went through, what its strips cost: to keep, and hand back as `costs`. */
  learned?(costs: RenderCosts): void;
}

/**
 * What a split render's strips cost on this computer: each one's share of a block's time, averaged
 * over the render, with what the strip was then (a strip with other plugins or another instrument
 * is guessed afresh), by the strip's id; and how far this computer's timings run from the guesses
 * (ahead.ts, AheadScale), for strips, and songs, that haven't been timed.
 */
export interface RenderCosts {
  scale: { tracks: number; buses: number };
  strips: Record<string, AheadTiming>;
}

export interface Rendered {
  sampleRate: number;
  channels: Float32Array[];
  /** What each strip of `taps` played before its fader, by id: as long as `channels`, never finished. */
  taps?: Record<string, Float32Array[]>;
  /** What the engine reported on the way (an empty list is a clean render). */
  errors: string[];
}

/**
 * The zones of an instrument to load for a song that sends it `keys` (played.ts): all of them for an
 * instrument that plays through a synth (its zones are a patch's data, found by the synth's own
 * rule) or has a partial set among them (one that can't be read is left out as it loads), and
 * where playedZones doesn't reason about a zone.
 */
function zonesFor(manifest: InstrumentManifest, keys: readonly number[]): readonly ZoneManifest[] {
  if (synthExtras(manifest).synth || manifest.zones.some((z) => z.partials)) return manifest.zones;
  const played = playedZones(
    manifest.zones.map((z) => ({ lo: z.lo, hi: z.hi, lovel: z.lovel, hivel: z.hivel, ...zoneExtras(z) })),
    (playingExtras(manifest).mics ?? []).map((m) => m.id),
    keys,
  );
  return played ? manifest.zones.filter((_z, i) => played.has(i)) : manifest.zones;
}

/**
 * An instrument's samples at a rate, trimmed to their measured start and end (moved with the rate).
 * `keys`: the keys a song sends it, to load only the zones those can sound (each loaded just as it
 * would be among all of them); without them, or with null, every zone.
 */
export async function buildSampler(
  source: RenderSource,
  pack: string,
  name: string,
  sampleRate: number,
  keys?: readonly number[] | null,
): Promise<SamplerSpec> {
  const manifest = await source.instrument(pack, name);
  const zones: SampleZone[] = [];
  // zones that play the same stretch of the same file (a drum on two pads) share one copy
  const shared = new Map<string, { left: Float32Array; right: Float32Array | null; k: number }>();
  for (const z of keys ? zonesFor(manifest, keys) : manifest.zones) {
    if (z.partials) {
      const zone = partialZone(z, await source.sample(pack, z.file));
      if (zone) zones.push(zone);
      continue;
    }
    const key = `${z.file}|${z.start}|${z.end}|${z.fadeOut ?? 0}`;
    let copy = shared.get(key);
    if (!copy) {
      const decoded = decodeWav(await source.sample(pack, z.file));
      const k = sampleRate / decoded.rate;
      const convert = (c: Float32Array) => (decoded.rate === sampleRate ? c : resample(c, decoded.rate, sampleRate));
      const left = convert(decoded.channels[0] as Float32Array);
      const right = decoded.channels[1] ? convert(decoded.channels[1]) : null;
      const start = Math.max(0, Math.round(z.start * k));
      const end = Math.min(left.length, z.end > 0 ? Math.round(z.end * k) : left.length);
      const l = left.slice(start, end);
      const r = right ? right.slice(start, end) : null;
      if (z.fadeOut) {
        fadeTail(l, Math.round(z.fadeOut * k));
        if (r) fadeTail(r, Math.round(z.fadeOut * k));
      }
      copy = { left: l, right: r, k };
      shared.set(key, copy);
    }
    const { left: l, right: r, k } = copy;
    const at = (frames: number) => Math.round(frames * k);
    const start = Math.max(0, at(z.start));
    const loops = z.loopEnd > z.loopStart;
    zones.push({
      left: l,
      right: r,
      root: z.root,
      lo: z.lo,
      hi: z.hi,
      lovel: z.lovel,
      hivel: z.hivel,
      gain: 10 ** (z.gain / 20),
      loopStart: loops ? Math.max(0, at(z.loopStart) - start) : 0,
      loopEnd: loops ? Math.max(0, at(z.loopEnd) - start) : 0,
      rr: z.rr,
      ...zoneExtras(z),
    });
  }
  return {
    key: `${pack}/${name}`,
    zones,
    release: manifest.release,
    oneShot: manifest.oneShot,
    pitched: manifest.pitched !== false,
    velocityRange: manifest.velocityRange,
    attack: manifest.attack,
    ...playingExtras(manifest),
    ...synthExtras(manifest),
  };
}

/** A clip's recording at a rate, stretched if it asks. */
export async function loadClipAudio(
  source: RenderSource,
  clip: Pick<AudioClip, 'file' | 'stretch'>,
  sampleRate: number,
): Promise<Float32Array[]> {
  const decoded = decodeWav(await source.audio(clip.file));
  let channels = decoded.channels
    .slice(0, 2)
    .map((c) => (decoded.rate === sampleRate ? c : resample(c, decoded.rate, sampleRate)));
  if (Math.abs(clip.stretch - 1) >= 1e-4) channels = stretchAudio(channels, clip.stretch, sampleRate);
  return channels;
}

const BLOCK = 128;

/** A Convolution Reverb's response at a rate: generated, or read from a pack. */
export async function loadImpulse(source: RenderSource, from: ImpulseSource, rate: number) {
  if (from.kind === 'space') return generateSpace(from.name, from.seed, from.decay, rate);
  return impulseFromAudio(decodeWav(await source.impulse(from.pack, from.name)), rate);
}

/** A loop's tails must have died away before its last turn is kept: this long at least before it. */
const LOOP_SETTLE = 45;

/** How often a split render looks at its strips' timings, in blocks (about four times a second). */
const TIMED_EVERY = 94;

/**
 * What a split render's strips cost, from their timings added up over `looks` looks: each strip's
 * average share of a block, and how far the timed ones run from their guesses (tracks and buses
 * apart; with too few timed to tell, as it was).
 */
function costsOf(
  graph: GraphSpec,
  parts: ReadonlyMap<number, number>,
  timed: ReadonlyMap<number, number>,
  looks: number,
  was: RenderCosts['scale'] = { tracks: 1, buses: 1 },
): RenderCosts {
  const strips: RenderCosts['strips'] = {};
  const sum = { tracks: [0, 0, 0], buses: [0, 0, 0] };
  const tracks = new Set(graph.tracks.map((t) => t.num));
  for (const s of [...graph.tracks, ...graph.buses]) {
    const share = (timed.get(s.num) ?? 0) / looks;
    if (!(share > 0)) continue;
    strips[s.id] = { share, made: aheadMade(s) };
    const guess = aheadGuess(s, parts.get(s.num));
    // (an empty strip's guess says nothing)
    if (guess <= 0.004) continue;
    const of = tracks.has(s.num) ? sum.tracks : sum.buses;
    of[0] = (of[0] as number) + share;
    of[1] = (of[1] as number) + guess;
    of[2] = (of[2] as number) + 1;
  }
  const scale = (before: number, of: number[], least: number) =>
    (of[2] as number) >= least && (of[1] as number) > 0
      ? Math.min(4, Math.max(0.02, (of[0] as number) / (of[1] as number)))
      : before;
  return { scale: { tracks: scale(was.tracks, sum.tracks, 3), buses: scale(was.buses, sum.buses, 1) }, strips };
}

/**
 * A render's threads ended, each asked what went wrong in its engine: the last one first, and each
 * only once the one after it has stopped. A thread plays on what the threads before it hand over,
 * and waits for it without listening to anything else; one whose earlier thread had been stopped
 * under it would wait for good, never hear that it's to stop, and be taken for one that failed.
 * What each said, in the threads' order (one that couldn't be asked: that).
 */
async function endThreads(threads: readonly RenderThread[]): Promise<(string | null)[]> {
  const said = new Array<string | null>(threads.length).fill(null);
  for (let n = threads.length - 1; n >= 0; n--) {
    try {
      said[n] = await (threads[n] as RenderThread).end();
    } catch (err) {
      said[n] = err instanceof Error ? err.message : String(err);
    }
  }
  return said;
}

/** A split render that hears nothing from its threads for this long is given up (and made on one engine). */
const SPLIT_STUCK_MS = 120_000;

interface Played {
  late: number;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
}

/**
 * A render's blocks from engines side by side: the render-ahead pool (ahead.ts), run so that what
 * comes out is one engine's render to the byte. That takes what playing live doesn't do:
 *
 * - every engine has the whole song before the first block (the threads hold it until told to go,
 *   this thread's engine takes it in at once), so every message lands before block 0, as in one;
 * - who plays which strip is laid out once, with the graph, and never again (a strip that changes
 *   hands starts afresh where it lands: its notes and its plugins' tails are cut);
 * - each block is waited for, as long as it takes (playing live, a late block is silence).
 *
 * Null when it can't be trusted or didn't finish: a thread couldn't be started, an engine reported
 * an error (it hands silence on from there), a thread stopped, no block came for too long, or
 * anything at all was thrown on the way. The caller renders again on one engine, so the worst a
 * split can do is take longer than no split.
 */
async function playSplit(
  split: RenderSplit,
  sr: number,
  song: readonly ToWorklet[],
  graph: GraphSpec,
  parts: ReadonlyMap<number, number>,
  play: (from: EngineCore, before: (k: number) => Promise<void>, after: (k: number) => void) => Promise<Played>,
): Promise<Played | null> {
  let failure: string | null = null;
  const threads: RenderThread[] = [];
  // (never more threads than there are strips to share out; with one strip, one engine)
  const workers = Math.min(Math.round(split.workers), graph.tracks.length + graph.buses.length);
  if (!(workers >= 2)) return null;
  const failed = (why: string) => {
    failure ??= why;
  };
  const patience = split.patience ?? SPLIT_STUCK_MS;
  let pool: AheadPool | null = null;
  class GivenUp extends Error {}
  try {
    pool = new AheadPool(
      workers,
      (spec) => {
        const thread = split.start(spec, sr, failed);
        threads.push(thread);
        // (the pool only posts and closes; a render's threads are ended below, each asked what went wrong)
        return { post: (msg) => thread.post(msg), close: () => undefined };
      },
      sr,
    );
    const link = pool.link;
    const mixer = new EngineCore(sr, (msg) => {
      if (msg.type === 'error') failed(msg.message);
    });
    mixer.receive({ type: 'init', ring: null, meters: null, transport: null, ahead: pool.spec(-1) });
    for (const [num, guess] of parts) pool.setPart(num, guess);
    // shared out by what the strips cost the last time, where that's known, and by guesses elsewhere
    const strips = [...graph.tracks, ...graph.buses];
    const known = new Map<number, AheadTiming>();
    if (split.costs) {
      pool.setCalibration(split.costs.scale);
      for (const s of strips) {
        const timing = split.costs.strips[s.id];
        if (timing && typeof timing.share === 'number' && typeof timing.made === 'string') known.set(s.num, timing);
      }
    }
    const laid = pool.layout(graph, false, known);
    for (const msg of song) {
      pool.post(msg);
      mixer.receive(msg);
      if (msg.type !== 'graph') continue;
      for (const own of laid) {
        pool.post(own);
        mixer.receive(own);
      }
    }
    for (const t of threads) t.go();
    let heard = Date.now();
    const timed = new Map<number, number>();
    let looks = 0;
    const played = await play(
      mixer,
      async (k) => {
        while (!link.ready(k, workers)) {
          if (failure !== null) throw new GivenUp(failure);
          if (Date.now() - heard > patience) throw new GivenUp('The render threads stopped answering');
          await link.untilReady(k, workers, 50);
        }
        if (failure !== null) throw new GivenUp(failure);
        heard = Date.now();
        // (each strip's timing, a few times a second: averaged, what the next render lays out by)
        if (k % TIMED_EVERY === 0 && k > 0) {
          looks++;
          for (const s of strips) timed.set(s.num, (timed.get(s.num) ?? 0) + link.cost(s.num));
        }
        mixer.aheadBlock(k);
      },
      (k) => link.setConsumed(k + 1),
    );
    // an engine that failed handed silence on from there: each thread is asked before its blocks are kept
    const said = await endThreads(threads.splice(0));
    if (failure !== null || said.some((error) => error !== null)) return null;
    if (split.learned && looks > 0) {
      try {
        split.learned(costsOf(graph, parts, timed, looks, split.costs?.scale));
      } catch {
        // (whoever keeps them couldn't: the render is what was asked for)
      }
    }
    return played;
  } catch {
    // given up, or anything else that went wrong on the way (a thread that couldn't be started, a
    // computer without what the threads share memory through): the caller's one engine makes the
    // render, and says what's wrong with the song if it was the song
    return null;
  } finally {
    await endThreads(threads.splice(0));
    pool?.close();
  }
}

export async function renderSession(given: Project, source: RenderSource, opts: RenderOptions): Promise<Rendered> {
  const sr = opts.sampleRate;
  // a loop's frozen tracks played live: a loop's tails ring around into its start, a render's file's can't
  const loops = opts.loop !== false && opts.from === undefined && opts.to === undefined && given.loop !== undefined;
  const written = loops ? thawed(given) : given;
  // the song as it's heard: its repeats and jumps played out (`from` and `to` are where they first play)
  const map = playMap(written);
  const project = performed(written, opts.plays);
  const segments = compileTempo(project, sr);
  const loop = loops ? project.loop : undefined;
  const from = loop ? loop.start : opts.from !== undefined ? playedAt(map, opts.from) : 0;
  const songEnd = playedEnd(written);
  const reached = opts.to !== undefined ? playedTimes(map, opts.to, true).filter((t) => t > from) : [];
  const to = loop
    ? loop.end
    : opts.to === undefined
      ? // (where the music ends: a frozen track's render runs on past it, its tail)
        songEnd
      : map && opts.whole
        ? lastPlayed(map, opts.to)
        : reached.length
          ? Math.min(...reached)
          : from + Math.max(0, opts.to - (opts.from ?? 0));
  const start = Math.round(tickToFrame(segments, from));
  const stop = Math.round(tickToFrame(segments, to));
  const turn = stop - start;
  const errors: string[] = [];
  /** One engine, as a render has always had: it says what goes wrong in it. */
  const engine = () => {
    const made = new EngineCore(sr, (msg) => {
      if (msg.type === 'error') errors.push(msg.message);
    });
    made.receive({ type: 'init', ring: null, meters: null, transport: null });
    if (opts.hosted) made.hosted = opts.hosted;
    return made;
  };
  // split over threads (two at least: one costs more than it saves), the song is kept as its
  // messages until it's whole, then given to every engine at once; else it goes straight to the one
  // (and only where engines can share memory: without it, as if no split were asked for)
  // (installed plugins are one instance each: their render is one engine's)
  const split =
    opts.split &&
    opts.split.workers >= 2 &&
    typeof SharedArrayBuffer !== 'undefined' &&
    !opts.hosted &&
    !opts.taps?.length
      ? opts.split
      : null;
  const song: ToWorklet[] = [];
  const core = split ? null : engine();
  const send = (msg: ToWorklet) => {
    if (core) core.receive(msg);
    else song.push(aheadShared(msg));
  };
  /** Split: each instrument's share of the work, guessed from what it plays (by channel number). */
  const parts = new Map<number, number>();
  const mics = new Map<string, number>();
  let graph: GraphSpec | null = null;
  const nums = new Map<string, number>();
  const numOf = (id: string) => {
    let n = nums.get(id);
    if (n === undefined) {
      n = nums.size + 1;
      nums.set(id, n);
    }
    return n;
  };

  send({ type: 'tempo', segments, ppq: 960, ...meterTicks(project) });
  // the samples first: the mixer builds each track's instrument from them (a planned part plays its
  // own voices, so its instrument's plain sampler, there for live playing, isn't needed here)
  const keys = new Set<string>();
  /** The Sampler instruments among them (each built from one of the song's own files), by key. */
  const samples = new Map<string, SampleInstrument>();
  for (const t of project.tracks) {
    if (isPlanned(t)) continue;
    for (const i of [t.instrument, ...t.articulations.map((a) => a.instrument)]) {
      const spec = instrumentSpec(i);
      if (spec.kind === 'sampler') keys.add(spec.key);
      if (spec.kind === 'sampler' && i.type === 'sample') samples.set(spec.key, i);
    }
  }
  // and the kits plugins play (a Drum Replacer's)
  for (const kit of songKits(project)) keys.add(kit);
  // of each, the zones the song can sound (an instrument whose keys can't be told is loaded whole)
  const played = opts.samples === 'all' ? null : playedKeys(project);
  let k = 0;
  for (const key of keys) {
    opts.onProgress?.(`Loading instruments (${++k}/${keys.size})`);
    const own = samples.get(key);
    if (own) {
      const spec = buildSampleSampler(own, await loadClipAudio(source, { file: own.file, stretch: 1 }, sr), sr);
      mics.set(key, 1);
      send({ type: 'sampler', spec });
      continue;
    }
    const [pack = '', ...rest] = key.split('/');
    const spec = await buildSampler(source, pack, rest.join('/'), sr, played?.get(key) ?? null);
    mics.set(key, Math.max(1, spec.mics?.length ?? 1));
    send({ type: 'sampler', spec });
  }
  const clips = songClips(project);
  const recordings = new Map<string, Float32Array[]>();
  let c = 0;
  for (const clip of clips) {
    opts.onProgress?.(`Loading audio (${++c}/${clips.length})`);
    const channels = await loadClipAudio(source, clip, sr);
    recordings.set(clipKey(clip), channels);
    send({ type: 'audio', key: clipKey(clip), channels });
  }
  // note edits: each stretch they change, rendered from its recording (notes/plan.ts)
  const patches = songPatches(project, sr);
  let edited = 0;
  for (const job of patches) {
    opts.onProgress?.(`Rendering note edits (${++edited}/${patches.length})`);
    const base = recordings.get(clipKey(job.base));
    if (base) send({ type: 'audio', key: job.key, channels: renderNotePatch(base, sr, job.spec) });
  }
  const impulses = songImpulses(project, sr);
  let q = 0;
  for (const { key, source: from } of impulses) {
    opts.onProgress?.(`Preparing spaces (${++q}/${impulses.length})`);
    send({ type: 'impulse', key, data: prepareImpulse(await loadImpulse(source, from, sr)) });
  }
  graph = compileGraph(project, numOf, segments);
  send({ type: 'graph', graph });
  /** The song's length in frames, for the guesses. */
  const songFrames = Math.round(tickToFrame(segments, songEnd));
  // planned parts: planned whole, their samples loaded, handed over as voices to start
  let pp = 0;
  /** How far past the loop's start its voices sound (a voice can outlast a turn, and come around onto itself). */
  let reach = turn;
  const planned = project.tracks.filter(isPlanned);
  for (const t of planned) {
    opts.onProgress?.(`Planning parts (${++pp}/${planned.length})`);
    const inst = t.instrument;
    let perf: PerformanceManifest | undefined;
    /** Each Performance instrument it plays ("pack/name"), and the articulations' data by their id. */
    const perfs = new Map<string, { pack: string; perf: PerformanceManifest }>();
    const arts = new Map<string, PerformanceManifest>();
    if (inst.type === 'performance') {
      perf = (await source.instrument(inst.pack, inst.name)).performance;
      if (!perf) {
        errors.push(`${inst.pack}/${inst.name} has no Performance data: ${t.name} is silent`);
        continue;
      }
      perfs.set(`${inst.pack}/${inst.name}`, { pack: inst.pack, perf });
      // (an articulation without it plays on the track's own instrument)
      for (const a of partArticulations(t)) {
        if (a.instrument.type !== 'performance') continue;
        const { pack, name } = a.instrument;
        const data = (await source.instrument(pack, name)).performance;
        if (!data) {
          errors.push(`${pack}/${name} has no Performance data: ${t.name}'s ${a.name} notes play on ${inst.name}`);
          continue;
        }
        arts.set(a.id, data);
        perfs.set(`${pack}/${name}`, { pack, perf: data });
      }
    }
    let plans = planTrack(t, project, segments, sr, perf, arts);
    if (!plans) continue;
    // (what began before a stretch of the song is joined where it has got to; a loop begins without it.
    // Nothing is left out at the end of the whole song: a note of it can be played late, past there)
    plans = partWithin(
      plans,
      loop ? start : Number.NEGATIVE_INFINITY,
      loop || (opts.to !== undefined && !opts.whole) ? stop : Number.POSITIVE_INFINITY,
      sr,
      loop !== undefined,
    );
    if (loop) {
      plans = wrapPlans(plans, start, stop);
      reach = Math.max(reach, partReach(plans) - start);
    }
    for (const key of partInstruments(plans)) {
      const from = perfs.get(key);
      if (!from) continue;
      const samples: { index: number; left: Float32Array; right: Float32Array }[] = [];
      for (const index of partSamples(plans, key)) {
        const decoded = decodeWav(await source.sample(from.pack, from.perf.files[index] as string));
        const conv = (c: Float32Array) => (decoded.rate === sr ? c : resample(c, decoded.rate, sr));
        const left = conv(decoded.channels[0] as Float32Array);
        samples.push({ index, left, right: decoded.channels[1] ? conv(decoded.channels[1]) : left });
      }
      send({ type: 'performance', key, samples });
    }
    if (split) parts.set(numOf(t.id), aheadPartGuess(plans, songFrames));
    send({ type: 'plans', num: numOf(t.id), plans });
  }
  for (const t of project.tracks) {
    // nothing starts after the end; what started before it rings out into the tail; a planned part's
    // notes are its plans (its sequence keeps only its controllers)
    const all = compileTrack(t, segments);
    const kept: number[] = [];
    const notesPlanned = isPlanned(t);
    for (let i = 0; i < all.length; i += EVENT_SIZE) {
      const kind = all[i + 1] as number;
      if (notesPlanned && (kind === EV_ON || kind === EV_OFF)) continue;
      // (the end is on a whole frame, a note there on it but for the rounding)
      if (kind === EV_ON && Math.round(all[i] as number) >= stop) continue;
      for (let j = 0; j < EVENT_SIZE; j++) kept.push(all[i + j] as number);
    }
    if (split && !notesPlanned) {
      const inst = instrumentSpec(t.instrument);
      const sounding = inst.kind === 'sampler' ? (mics.get(inst.key) ?? 1) : 1;
      parts.set(numOf(t.id), aheadTrackGuess(all, inst, songFrames, sr, sounding));
    }
    send({
      type: 'sequence',
      num: numOf(t.id),
      events: loop ? wrapNotes(kept, start, stop) : new Float64Array(kept),
    });
    if (t.kind === 'audio') send({ type: 'clips', num: numOf(t.id), clips: compileClips(t, segments, sr) });
  }
  // a loop plays turn after turn until everything that rings past its end has come around (its longest
  // voice, and the halls after it), and keeps the last
  const turns = loop ? Math.ceil((reach + LOOP_SETTLE * sr) / Math.max(1, turn)) : 1;
  const length = loop ? turn * turns : Math.max(1, stop - start + Math.round((opts.tail ?? 4) * sr));
  if (loop) send({ type: 'cycle', on: true, start, end: stop, wrap: true });
  send({ type: 'play', frame: start, record: false, countIn: 0, ...(loop ? {} : { end: stop }) });

  // the mix's sound comes out behind the song by its plugins' look-ahead: render that much more, and
  // keep from where the song begins. Whole blocks only (the convolution works in them).
  const blockL = new Float32Array(BLOCK);
  const blockR = new Float32Array(BLOCK);
  const tenth = Math.max(BLOCK, Math.floor(length / 10));
  /**
   * Every block of the render out of an engine that has the whole song. `before` a block: split,
   * the wait for the threads' share of it.
   */
  /** What each tapped strip played, by id, block by block (play fills them). */
  const tapped = new Map<string, [Float32Array, Float32Array]>();
  const play = async (
    from: EngineCore,
    before?: (k: number) => Promise<void>,
    after?: (k: number) => void,
  ): Promise<Played> => {
    const late = from.measureLatency();
    const blocks = Math.ceil((length + late) / BLOCK);
    const left = new Float32Array(blocks * BLOCK);
    const right = new Float32Array(blocks * BLOCK);
    if (opts.taps?.length) {
      from.tap(opts.taps);
      for (const id of opts.taps) tapped.set(id, [new Float32Array(blocks * BLOCK), new Float32Array(blocks * BLOCK)]);
    }
    for (let at = 0, k = 0; at < blocks * BLOCK; at += BLOCK, k++) {
      if (before) await before(k);
      from.process(blockL, blockR, undefined, at);
      after?.(k);
      left.set(blockL, at);
      right.set(blockR, at);
      for (const [id, [l, r]] of tapped) {
        const t = from.tapped(id);
        if (!t) continue;
        l.set(t.l.subarray(0, BLOCK), at);
        r.set(t.r.subarray(0, BLOCK), at);
      }
      if (at % tenth < BLOCK && at > 0)
        opts.onProgress?.(`Rendering… ${Math.min(100, Math.round((at / length) * 100))}%`);
    }
    return { late, left, right };
  };
  let mixed = core ? await play(core) : null;
  if (!mixed && split && graph) {
    mixed = await playSplit(split, sr, song, graph, parts, play);
    if (!mixed) {
      // a thread failed, or nothing came of them: the same song from its first block on one engine
      const one = engine();
      for (const msg of song) one.receive(msg);
      mixed = await play(one);
    }
  }
  if (!mixed) throw new Error('Nothing was rendered');
  const { late, left, right } = mixed;
  // a loop keeps its last turn
  const keep = loop ? late + turn * (turns - 1) : late;
  const keepLength = loop ? turn : length;
  let channels: Float32Array[] = [left.slice(keep, keep + keepLength), right.slice(keep, keep + keepLength)];
  // (each tapped strip from where the mix is kept from: the same frames)
  const taps = tapped.size
    ? Object.fromEntries(
        [...tapped].map(([id, [l, r]]) => [id, [l.slice(keep, keep + keepLength), r.slice(keep, keep + keepLength)]]),
      )
    : undefined;
  const done = project.finish && opts.finish !== false ? project.finish : null;
  if (done) {
    opts.onProgress?.('Mastering…');
    const f = finish(channels, sr, {
      lufs: done.lufs,
      ceiling: done.ceiling,
      glue: done.glue,
      lowcut: done.lowcut,
      tilt: done.tilt,
      circular: !!loop,
    });
    channels = f.channels.map((c) => Float32Array.from(c));
  }
  if (loop && loop.tail > 0) {
    // the loop, then its start again for a player to cross into
    const tail = Math.min(turn, Math.round(loop.tail * sr));
    channels = channels.map((c) => {
      const out = new Float32Array(c.length + tail);
      out.set(c, 0);
      out.set(c.subarray(0, tail), c.length);
      return out;
    });
  }
  return { sampleRate: sr, channels, errors, ...(taps ? { taps } : {}) };
}

/** Where the song, as played, last plays anything before a written tick. */
function lastPlayed(map: PlayMap, tick: number): number {
  let end = 0;
  for (const p of map) if (p.from < tick) end = Math.max(end, p.at + Math.min(p.to, tick) - p.from);
  return end;
}

/**
 * A loop's notes as the loop plays them forever: a note still sounding at the end goes on into the
 * start, and stops there where it would have (its end comes around again; the loop is a whole number of
 * frames, so by that place alone it could come just after the same key's next note, and end that one). The
 * sustain pedal coming up right on the end, or the bend back at rest there, is the loop's own where it starts
 * with them so; else each turn after the first would start with the pedal down.
 */
function wrapNotes(events: number[], start: number, stop: number): Float64Array {
  const turn = stop - start;
  const extra: number[] = [];
  let moved = false;
  /** What the loop starts with. */
  let pedal = false;
  let bent = false;
  /** The same key's note struck in the frame before one, or none (-1). */
  const struck = (frame: number, pitch: number, art: number): number => {
    for (let i = 0; i < events.length; i += EVENT_SIZE) {
      const at = events[i] as number;
      if (at > frame) break;
      if (at > frame - 1 && events[i + 1] === EV_ON && events[i + 2] === pitch && events[i + 4] === art) return at;
    }
    return -1;
  };
  for (let i = 0; i < events.length; i += EVENT_SIZE) {
    const kind = events[i + 1] as number;
    const at = events[i] as number;
    if (kind === EV_BEND || (kind === EV_CC && events[i + 2] === 64)) {
      const rests = kind === EV_BEND ? events[i + 2] === 0 : (events[i + 3] as number) < 64;
      if (Math.round(at) <= start) {
        if (kind === EV_BEND) bent = !rests;
        else pedal = !rests;
      } else if (rests && at >= stop && Math.round(at) === stop && !(kind === EV_BEND ? bent : pedal)) {
        events[i] = stop - 0.001;
        moved = true;
      }
    }
    if (kind !== EV_ON) continue;
    const pitch = events[i + 2] as number;
    const art = events[i + 4] as number;
    for (let j = i + EVENT_SIZE; j < events.length; j += EVENT_SIZE) {
      if ((events[j + 1] as number) !== EV_OFF || events[j + 2] !== pitch || events[j + 4] !== art) continue;
      const off = events[j] as number;
      if (off < stop) break;
      const next = struck(off - turn, pitch, art);
      // (one that ends with the loop, but for the rounding, ends before its start is struck again)
      if (off < stop + 0.5 || (next >= 0 && next - 0.001 < start)) {
        events[j] = stop - 0.001;
        moved = true;
      } else if (off - turn >= start) extra.push(next < 0 ? off - turn : next - 0.001, EV_OFF, pitch, 0, art);
      break;
    }
  }
  if (!extra.length && !moved) return new Float64Array(events);
  const rows: number[][] = [];
  for (const list of [events, extra])
    for (let i = 0; i < list.length; i += EVENT_SIZE) rows.push(list.slice(i, i + EVENT_SIZE));
  rows.sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
  return new Float64Array(rows.flat());
}
