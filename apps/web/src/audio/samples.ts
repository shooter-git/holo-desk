/**
 * Sample packs: what the server has, and loading an instrument's samples into the audio thread.
 * Each file is fetched once and kept in the browser's cache storage, so the next session (or the
 * next device restart of the audio thread) loads from disk instead of the network.
 */

import {
  fadeTail,
  partialZone,
  playingExtras,
  type SampleFrames,
  type SamplerSpec,
  type SampleZone,
  synthExtras,
  type ZoneManifest,
  zoneExtras,
} from '@holo/engine';
import {
  type Instrument,
  type PackLookup,
  type PackSound,
  type ParamDef,
  packLookup,
  type SampleMic,
  sampleKeyFile,
  samplerKnobs,
} from '@holo/session';
import { engine } from './engine.ts';
import { Turns } from './files.ts';
import { StalePack } from './pack-fetch.ts';
import {
  channelData,
  channelPcm,
  followPacks,
  forgetHeld,
  forgetInstrumentManifest,
  instrumentManifest,
  onStalePack,
  packFileData,
  pcm16,
  pcmChannel,
} from './pack-files.ts';
import { zonesForKeys } from './song-samples.ts';

/**
 * Sample files the decoder works on at once, the whole library over. Each leaves its decoded file
 * behind for the browser to clear away when it gets round to it, and a song opens many instruments
 * at once: unchecked, what's left over can be more than the samples kept (a phone's browser closes
 * the page).
 */
const decodes = new Turns(4);

export interface InstrumentSummary {
  name: string;
  title: string;
  category: string;
  zones: number;
  /** What a page holds of it: let go of when this changes (its map, or its files). */
  stamp?: string;
  /** Megabytes the samples take on disk. */
  size: number;
  /** A kit (pads of its pieces, or one sound): it has Tune and Decay knobs. */
  kit?: boolean;
  /** The microphones it was recorded with: a level knob for each. */
  mics?: SampleMic[];
  /** It plays through a built-in synth (Prism): that synth's window, not the sampler's. */
  synth?: string;
  /** It plays a Performance part too, and how ("sus" a sustain, "short"…): a Performance track is offered it. */
  performance?: string;
}

export interface PackSummary {
  id: string;
  name: string;
  license: string;
  credit: string;
  /** Where its samples came from: `imported` for a pack of your own. */
  source?: { kind: string };
  /** Which install of it this is (a device keeps each one's files apart, and lets go of another's). */
  gen?: string;
  /** A pack of your own's uid (which pack it is). */
  uid?: string;
  /** Its folder's size on disk (what removing it frees). */
  bytes?: number;
  instruments: InstrumentSummary[];
  /** Impulse responses for Convolution Reverb. */
  impulses?: { name: string; title: string; seconds: number | null; h?: string; stamp?: string }[];
  /** A palette's ready-made sounds, the packs they play, and what it is in a line. */
  sounds?: PackSound[];
  requires?: string[];
  description?: string;
}

export type LoadState =
  | { state: 'loading'; done: number; total: number }
  | { state: 'ready' }
  | { state: 'error'; message: string };

/**
 * An instrument loaded in part (a song's samples first, on a phone): the zones that have come, by
 * their place in the instrument, and the rate they were loaded at.
 */
interface Part {
  rate: number;
  zones: Map<number, SampleZone>;
  spec: Omit<SamplerSpec, 'zones'>;
  /** Zones that came while the song played, not yet handed over (that would cut what rings). */
  waiting: boolean;
}

export class SampleLibrary {
  packs: PackSummary[] = [];
  readonly states = new Map<string, LoadState>();
  private loading = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  /** Instruments loaded in part, and the keys asked of each (null: the whole of it). */
  private parts = new Map<string, Part>();
  private asked = new Map<string, Set<number> | null>();
  /** How many times each instrument (`pack/name`) has changed while this page was open: a load begun before is let go. */
  private installs = new Map<string, number>();
  private changedListeners = new Set<(packs: string[]) => void>();

  constructor() {
    // the server said a pack is another install than a file was asked by: the list asked for again
    onStalePack((pack) => this.refreshFor(pack));
    engine.onRestart((keys) => {
      for (const key of keys) {
        // (a Sampler instrument's is one of the song's own files: sample-instruments.ts loads those)
        if (sampleKeyFile(key)) continue;
        this.loading.delete(key);
        // (samples are at the rate they came at: at another, the song's are loaded again)
        const part = this.parts.get(key);
        if (part && part.rate !== engine.sampleRate) this.parts.delete(key);
        const asked = this.asked.get(key);
        this.asked.delete(key);
        const [pack, ...rest] = key.split('/');
        void this.ensure(pack ?? '', rest.join('/'), 1, asked ?? undefined);
      }
    });
    // let go by the engine (no track plays them): loaded again when one does
    engine.onForget((keys) => {
      for (const key of keys) {
        this.states.delete(key);
        this.loading.delete(key);
        this.parts.delete(key);
        this.asked.delete(key);
      }
      this.emit();
    });
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Goes up whenever anything here changes (for the screen to follow). */
  version = 0;

  private emit(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** Once a frame at most: a load's progress comes file by file, and the screen needn't follow each. */
  private emitDue = false;
  private emitSoon(): void {
    if (this.emitDue) return;
    this.emitDue = true;
    const flush = () => {
      this.emitDue = false;
      this.emit();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    else setTimeout(flush, 16);
  }

  /** Packs the server said are another install, and when each last was (a few times a minute at most). */
  private stale = new Set<string>();
  private staleAt = new Map<string, number[]>();
  private staleTimer: ReturnType<typeof setTimeout> | null = null;

  /** The list asked for again soon (once for many files), for a pack the server says is another install. */
  private refreshFor(pack: string): void {
    const now = Date.now();
    const recent = (this.staleAt.get(pack) ?? []).filter((t) => now - t < 60_000);
    // (the server saying so again and again: left as it is, its instruments' loads failing as they do)
    if (recent.length >= 3) return;
    this.staleAt.set(pack, [...recent, now]);
    this.stale.add(pack);
    this.staleTimer ??= setTimeout(() => {
      this.staleTimer = null;
      void this.refresh();
    }, 300);
  }

  /** The list asked for again soon (the server says packs changed: one installed, removed, brought by a song file). */
  refreshSoon(): void {
    this.staleTimer ??= setTimeout(() => {
      this.staleTimer = null;
      void this.refresh();
    }, 300);
  }

  async refresh(): Promise<void> {
    let listed = false;
    try {
      const res = await fetch('/api/packs');
      if (res.ok) {
        this.packs = (await res.json()) as PackSummary[];
        listed = true;
      }
    } catch {
      this.packs = [];
    }
    // an instrument whose map or files changed (a pack installed again, a file written again): what this
    // page holds of it is let go, the audio thread's too, and the song's instruments on it are loaded
    // again. The others of its pack are left as they are (one added by a song file changes none of them).
    // A pack that's come (installed from another device, say) has what failed of it while it wasn't here
    // asked for again. A pack that isn't listed has only what the page holds let go
    if (listed) {
      // (and every instrument of a pack the server refused a file of, whatever the list says: the page
      // held a map of its from before)
      const stale = [...this.stale];
      this.stale.clear();
      for (const pack of stale) forgetHeld(pack);
      const { changed, spaces, arrived } = await followPacks(this.packs);
      const keys = new Set(changed);
      const of = (packs: readonly string[], key: string) => packs.some((pack) => key.startsWith(`${pack}/`));
      for (const key of [...this.states.keys(), ...this.asked.keys(), ...this.parts.keys()])
        if (of(stale, key) || (of(arrived, key) && this.states.get(key)?.state === 'error')) keys.add(key);
      if (keys.size || spaces.length) {
        for (const key of keys) this.installs.set(key, (this.installs.get(key) ?? 0) + 1);
        // (what's asked of it, what's loading and what came: asked for again from the start)
        for (const map of [this.states, this.loading, this.parts, this.asked] as Map<string, unknown>[])
          for (const key of keys) map.delete(key);
        engine.forgetInstruments([...keys], [...spaces, ...stale.map((pack) => `${pack}/`)]);
        const packs = [...new Set([...keys, ...spaces].map((k) => k.slice(0, k.indexOf('/'))))];
        for (const fn of this.changedListeners) fn(packs);
      }
    }
    this.emit();
  }

  /** Called with the packs some instruments or spaces of changed (or came), once what was kept of those is let go. */
  onPacksChanged(fn: (packs: string[]) => void): () => void {
    this.changedListeners.add(fn);
    return () => this.changedListeners.delete(fn);
  }

  state(pack: string, name: string): LoadState | undefined {
    return this.states.get(`${pack}/${name}`);
  }

  /** The instruments that couldn't load (their pack wasn't installed, say), asked for again from the start next time. */
  forgetFailed(): void {
    for (const [key, s] of this.states)
      if (s.state === 'error') {
        this.states.delete(key);
        this.asked.delete(key);
        this.parts.delete(key);
      }
    this.emit();
  }

  /**
   * Load an instrument into the audio thread unless it's there already (or on its way). Files are
   * fetched a few at a time the library over, the lowest `priority` first (0: the track about to be
   * played). With `keys`, only the samples that play them (each key's own and those beside it):
   * more come as more keys are asked for, and a key not loaded plays the nearest samples there are.
   */
  ensure(pack: string, name: string, priority = 1, keys?: ReadonlySet<number>): Promise<void> {
    const key = `${pack}/${name}`;
    const asked = this.asked.get(key);
    // nothing new asked of what's there or on its way
    if (asked === null || (asked && keys && [...keys].every((k) => asked.has(k))))
      return this.loading.get(key) ?? Promise.resolve();
    if (asked === undefined && !keys && engine.hasSampler(key) && !this.parts.has(key)) return Promise.resolve();
    this.asked.set(key, keys ? new Set([...(asked ?? []), ...keys]) : null);
    // (one load at a time for an instrument: a later ask waits for the one before)
    const before = this.loading.get(key) ?? Promise.resolve();
    const p: Promise<void> = before
      .then(() => this.load(pack, name, priority))
      .catch((err: unknown) => {
        // another install than its map was of: loaded again as the one there, once the list is (no error)
        if (err instanceof StalePack) {
          this.states.delete(key);
          this.asked.delete(key);
          this.parts.delete(key);
          return;
        }
        this.states.set(key, { state: 'error', message: err instanceof Error ? err.message : String(err) });
        this.emit();
      })
      .finally(() => {
        if (this.loading.get(key) === p) this.loading.delete(key);
        // (what's still on its way is read from here: say so once this one isn't)
        this.emitSoon();
      });
    this.loading.set(key, p);
    return p;
  }

  private async load(pack: string, name: string, priority: number, again = true): Promise<void> {
    const key = `${pack}/${name}`;
    const install = this.installs.get(key) ?? 0;
    const ctx = engine.ctx;
    if (!ctx) throw new Error('Start the audio first');
    const asked = this.asked.get(key);
    if (asked === undefined) return;
    let part = this.parts.get(key);
    if (part && part.rate !== ctx.sampleRate) {
      this.parts.delete(key);
      part = undefined;
    }
    // (there whole already: nothing to come)
    if (asked === null && !part && engine.hasSampler(key)) return;
    // the zones still to come: those of the keys asked for (all of them, for the whole instrument)
    const manifest = await instrumentManifest(pack, name);
    const want = asked === null ? manifest.zones.map((_, i) => i) : [...zonesForKeys(manifest.zones, asked)];
    const only = want.filter((i) => !part?.zones.has(i));
    // nothing new to fetch: done, unless it has no samples at all (a synth's patch, all its sources
    // drawn) and the audio thread hasn't had it yet: it goes over as it is, its patch in its params
    if (!only.length && (manifest.zones.length > 0 || engine.hasSampler(key))) return;
    const had = part?.zones.size ?? 0;
    const progress = (done: number, total: number) => {
      this.states.set(key, { state: 'loading', done: had + done, total: had + total });
      this.emitSoon();
    };
    let built: Awaited<ReturnType<SampleLibrary['build']>>;
    try {
      built = await this.build(pack, name, ctx, progress, priority, only);
    } catch (err) {
      if (!again || !missingSample(err)) throw err;
      // its pack's files were renamed since its map came (a new HO[LO]): its map again, and the zones it
      // needs worked out from that one, once
      forgetInstrumentManifest(pack, name);
      this.parts.delete(key);
      return this.load(pack, name, priority, false);
    }
    // (the instrument changed while these came: they're let go, and its own are loaded)
    if ((this.installs.get(key) ?? 0) !== install) return;
    const { indices, zones, ...rest } = built;
    // what came joins what had (if any), in the instrument's order
    let all = zones;
    if (part || asked !== null) {
      const p = part ?? { rate: ctx.sampleRate, zones: new Map<number, SampleZone>(), spec: rest, waiting: false };
      for (const [i, at] of indices.entries()) p.zones.set(at, zones[i] as SampleZone);
      all = [...p.zones.keys()].sort((x, y) => x - y).map((i) => p.zones.get(i) as SampleZone);
      if (asked === null) this.parts.delete(key);
      else this.parts.set(key, p);
      // (handing an instrument over again starts it afresh: while the song plays, what rings would stop)
      if (asked !== null && engine.hasSampler(key) && engine.playing) {
        this.handOverLater(key);
        return;
      }
    }
    // (the audio thread's rate changed while they came: they're on their way again, at the new one)
    if (!engine.addSampler({ ...rest, zones: all }, ctx.sampleRate)) return;
    this.states.set(key, { state: 'ready' });
    this.emit();
  }

  /** Instruments whose samples are on their way. */
  get pending(): number {
    return this.loading.size;
  }

  /** A part's new zones handed over once the song stops. */
  private handOverLater(key: string): void {
    const part = this.parts.get(key);
    if (!part || part.waiting) return;
    part.waiting = true;
    const look = () => {
      const p = this.parts.get(key);
      if (p !== part) return;
      if (engine.playing) {
        setTimeout(look, 500);
        return;
      }
      part.waiting = false;
      if (part.rate !== engine.sampleRate) return;
      const zones = [...part.zones.keys()].sort((a, b) => a - b).map((i) => part.zones.get(i) as SampleZone);
      if (engine.addSampler({ ...part.spec, zones }, part.rate)) this.states.set(key, { state: 'ready' });
      this.emit();
    };
    setTimeout(look, 500);
  }

  /**
   * An instrument's samples, decoded at a context's rate and trimmed to their measured start and
   * end (from the device's cache when it has them). Used for the live engine and for bouncing. For the
   * whole instrument, a sample missing from its pack has its map fetched again, once: a new HO[LO] may
   * have renamed its files (`only`, zones by their place in the map, is worked out again by its caller).
   */
  async build(
    pack: string,
    name: string,
    ctx: BaseAudioContext,
    progress?: (done: number, total: number) => void,
    priority = 1,
    only?: readonly number[],
  ): Promise<SamplerSpec & { indices: number[] }> {
    try {
      return await this.buildOnce(pack, name, ctx, progress, priority, only);
    } catch (err) {
      if (only || !missingSample(err)) throw err;
      forgetInstrumentManifest(pack, name);
      return await this.buildOnce(pack, name, ctx, progress, priority);
    }
  }

  private async buildOnce(
    pack: string,
    name: string,
    ctx: BaseAudioContext,
    progress?: (done: number, total: number) => void,
    priority = 1,
    only?: readonly number[],
  ): Promise<SamplerSpec & { indices: number[] }> {
    const key = `${pack}/${name}`;
    const manifest = await instrumentManifest(pack, name);
    // (`only`: those zones, by their place in the instrument; the spec lists them in that order)
    const indices = only ? [...only].sort((a, b) => a - b) : manifest.zones.map((_, i) => i);
    const total = indices.length;
    let done = 0;
    progress?.(done, total);
    const zones: SampleZone[] = new Array(total);
    // zones that play the same stretch of the same file (a drum on two pads) share one copy
    const shared = new Map<string, Promise<{ left: SampleFrames; right: SampleFrames | null; k: number }>>();
    const load = (z: ZoneManifest) => {
      const key = `${z.file}|${z.start}|${z.end}|${z.fadeOut ?? 0}`;
      let p = shared.get(key);
      if (!p) {
        p = (async () => {
          // (fetched as the install its map is of)
          const bytes = await packFileData(pack, z.file, priority, manifest);
          // (read before decoding: the decoder takes the bytes)
          const wav = pcm16(bytes);
          let left: SampleFrames;
          let right: SampleFrames | null;
          let k: number;
          if (wav && wav.rate === ctx.sampleRate && z.rate === wav.rate) {
            // 16-bit at the context's own rate: its frames as they are, with nothing decoded (and
            // nothing left over for the browser to clear away)
            k = 1;
            const start = Math.max(0, Math.round(z.start));
            const end = Math.min(wav.frames, z.end > 0 ? Math.round(z.end) : wav.frames);
            left = pcmChannel(bytes, wav, 0, start, end);
            right = wav.channels > 1 ? pcmChannel(bytes, wav, 1, start, end) : null;
          } else {
            const audio = await decodes.run(() => ctx.decodeAudioData(bytes));
            // the decoder resampled to the context's rate: move the manifest's frames with it
            k = audio.sampleRate / z.rate;
            const start = Math.max(0, Math.round(z.start * k));
            const end = Math.min(audio.length, z.end > 0 ? Math.round(z.end * k) : audio.length);
            // (in shared memory where the page has it: the audio thread and the workers play the one
            // copy; a sample that was 16-bit stays 16-bit, at half a float's memory)
            const take = wav ? channelPcm : channelData;
            left = take(audio, 0, start, end);
            right = audio.numberOfChannels > 1 ? take(audio, 1, start, end) : null;
          }
          if (z.fadeOut) {
            fadeTail(left, Math.round(z.fadeOut * k));
            if (right) fadeTail(right, Math.round(z.fadeOut * k));
          }
          return { left, right, k };
        })();
        shared.set(key, p);
      }
      return p;
    };
    let next = 0;
    const worker = async () => {
      while (next < total) {
        const index = next++;
        const z = manifest.zones[indices[index] as number] as ZoneManifest;
        if (z.partials) {
          // a partial set for a synth's source: data, not audio
          const zone = partialZone(z, new Uint8Array(await packFileData(pack, z.file, priority, manifest)));
          if (!zone) throw new Error(`${z.file} isn't a partial set`);
          zones[index] = zone;
          done++;
          progress?.(done, total);
          continue;
        }
        const { left, right, k } = await load(z);
        const start = Math.max(0, Math.round(z.start * k));
        zones[index] = {
          left,
          right,
          root: z.root,
          lo: z.lo,
          hi: z.hi,
          lovel: z.lovel,
          hivel: z.hivel,
          gain: 10 ** (z.gain / 20),
          loopStart: z.loopEnd > z.loopStart ? Math.max(0, Math.round(z.loopStart * k) - start) : 0,
          loopEnd: z.loopEnd > z.loopStart ? Math.max(0, Math.round(z.loopEnd * k) - start) : 0,
          rr: z.rr,
          ...zoneExtras(z),
        };
        done++;
        progress?.(done, total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, total) }, worker));
    return {
      key,
      zones,
      indices,
      release: manifest.release,
      oneShot: manifest.oneShot,
      pitched: manifest.pitched !== false,
      velocityRange: manifest.velocityRange,
      attack: manifest.attack,
      ...playingExtras(manifest),
      ...synthExtras(manifest),
    };
  }
}

export const library = new SampleLibrary();

/** What the installed packs say of their instruments (a category, a title): a track's icon and colour go by it. */
export const libraryLookup = (packs: readonly PackSummary[] = library.packs): PackLookup => packLookup(packs);

/** A sample its pack doesn't have (pack-files.ts says so). */
function missingSample(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('Missing sample');
}

/**
 * A sampled instrument's knobs (a level for each microphone it was recorded with, then its tune and
 * decay), from what the library knows of it: none for one not installed, or one that plays through
 * a synth (that synth's window is its own).
 */
export function samplerKnobDefs(i: Instrument, packs: PackSummary[] = library.packs): ParamDef[] | null {
  if (i.type !== 'sampler') return null;
  const summary = packs.find((p) => p.id === i.pack)?.instruments.find((x) => x.name === i.name);
  if (!summary || summary.synth) return null;
  return samplerKnobs(summary.mics);
}
