/**
 * Audio files for audio tracks: uploaded with the song, cached on the device, decoded at the
 * engine's rate, stretched when a region asks (in a worker), and handed to the audio thread. Each file
 * also gets its waveform peaks, for the regions to draw.
 */

import { encodeWav } from '@holo/engine';
import type { AudioClip, AudioFile } from '@holo/session';
import { type Compact, compactChannels } from './compact.ts';
import StretchWorker from './stretch.worker.ts?worker';

export { clipKey } from '@holo/engine';

export const CACHE = 'holo-audio-v1';

/** A song's file in the device's cache: its download, or its peaks (kept-audio.ts decides what goes). */
export interface CachedFile {
  url: string;
  project: string;
  file: string;
  peaks: boolean;
  /** Its size (0: not known, one kept before sizes were). */
  bytes: number;
  /** When it was kept (0: not known). */
  at: number;
}

/** The song and file an address in the cache is of (null: not one of a song's files). */
export function cachedFileOf(url: string): Omit<CachedFile, 'bytes' | 'at'> | null {
  const u = new URL(url, 'http://x');
  const m = /^\/api\/projects\/([^/]+)\/files\/([^/]+)$/.exec(u.pathname);
  if (!m) return null;
  return {
    url,
    project: decodeURIComponent(m[1] as string),
    file: decodeURIComponent(m[2] as string),
    peaks: u.searchParams.has('peaks'),
  };
}

/** A response kept in the cache, with its size and when (kept-audio.ts reads them). */
export function keeping(body: BodyInit, bytes: number): Response {
  return new Response(body, { headers: { 'x-holo-size': String(bytes), 'x-holo-at': String(Date.now()) } });
}

export interface Peaks {
  /** Frames (at the decoded rate) per peak pair. */
  step: number;
  rate: number;
  min: Float32Array;
  max: Float32Array;
}

const fileUrl = (project: string, file: string) => `/api/projects/${project}/files/${file}`;
/** Where a file's peaks are kept in the device's cache (never fetched: no such address on the server). */
const peaksUrl = (project: string, file: string) => `${fileUrl(project, file)}?peaks=1`;
/** Where the host hands out a file's peaks, made from the file itself. */
const hostPeaksUrl = (project: string, file: string) => `${fileUrl(project, file)}/peaks`;
/**
 * How long the host is waited for: it makes a song's peaks one file at a time the first time they're
 * asked for, and a slow one with many long takes needs a while. Past this, the file is decoded here.
 */
const HOST_PEAKS_MS = 30_000;

let worker: Worker | null = null;
let jobs = 0;
const waiting = new Map<number, (c: Float32Array[]) => void>();

function stretchInWorker(channels: Float32Array[], ratio: number, sr: number): Promise<Float32Array[]> {
  if (!worker) {
    worker = new StretchWorker();
    worker.onmessage = (e: MessageEvent<{ id: number; channels: Float32Array[] }>) => {
      waiting.get(e.data.id)?.(e.data.channels);
      waiting.delete(e.data.id);
    };
  }
  const id = ++jobs;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    worker?.postMessage(
      { id, channels, ratio, sr },
      channels.map((c) => c.buffer as ArrayBuffer),
    );
  });
}

function computePeaks(chans: Float32Array[], rate: number, step = 256): Peaks {
  const length = chans[0]?.length ?? 0;
  const n = Math.ceil(length / step);
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    let lo = 0;
    let hi = 0;
    const end = Math.min(length, (p + 1) * step);
    for (const ch of chans) {
      for (let i = p * step; i < end; i++) {
        const v = ch[i] as number;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    min[p] = lo;
    max[p] = hi;
  }
  return { step, rate, min, max };
}

const channelsOf = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));

/**
 * How much audio is decoded at once, in seconds of one channel: about five stereo minutes. A file
 * being decoded is held several times over for a moment (its bytes, its samples, the engine's copy),
 * and a song may have dozens: short clips go many at a time, long takes one or two.
 */
const DECODING_AT_ONCE = 1000;

/** Jobs as many at a time as their weights allow (one at least, whatever it weighs), in the order they came. */
export class Turns {
  private running = 0;
  private weight = 0;
  private readonly waiting: { weight: number; start: () => void }[] = [];
  private room: number;
  constructor(room: number) {
    this.room = room;
  }
  /** As many at a time as this weighs from now on. */
  setRoom(room: number): void {
    this.room = room;
    this.next();
  }
  run<T>(job: () => Promise<T>, weight = 1): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++;
        this.weight += weight;
        (async () => job())()
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            this.weight -= weight;
            this.next();
          });
      };
      this.waiting.push({ weight, start });
      this.next();
    });
  }
  private next(): void {
    while (this.waiting.length) {
      const first = this.waiting[0] as { weight: number; start: () => void };
      if (this.running > 0 && this.weight + first.weight > this.room) return;
      this.waiting.shift();
      first.start();
    }
  }
}

/** Peaks as bytes, to keep beside the file on the device: [step, rate, count], the minima, the maxima. */
export function peaksToBytes(p: Peaks): ArrayBuffer {
  const out = new Float32Array(3 + p.min.length * 2);
  out[0] = p.step;
  out[1] = p.rate;
  out[2] = p.min.length;
  out.set(p.min, 3);
  out.set(p.max, 3 + p.min.length);
  return out.buffer;
}

/** The peaks those bytes hold (null when they aren't peaks). */
export function peaksFromBytes(bytes: ArrayBuffer): Peaks | null {
  if (bytes.byteLength < 12 || bytes.byteLength % 4) return null;
  const all = new Float32Array(bytes);
  const step = all[0] as number;
  const rate = all[1] as number;
  const n = all[2] as number;
  if (!(step >= 1) || !(rate > 0) || !Number.isInteger(n) || all.length !== 3 + n * 2) return null;
  return { step, rate, min: all.slice(3, 3 + n), max: all.slice(3 + n) };
}

/** A channel copied once, into shared memory when every engine is to read the one copy. */
function copyOf(c: Float32Array, shared: boolean): Float32Array {
  if (!shared) return c.slice();
  const out = new Float32Array(new SharedArrayBuffer(c.byteLength));
  out.set(c);
  return out;
}

export class AudioFiles {
  readonly peaks = new Map<string, Peaks>();
  private listeners = new Set<() => void>();
  version = 0;

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  private async bytes(project: string, file: string): Promise<ArrayBuffer> {
    const url = fileUrl(project, file);
    const cache = 'caches' in globalThis ? await caches.open(CACHE).catch(() => null) : null;
    // (a cache that can't be read, as Safari's on a device whose storage is full: fetched instead)
    const res = cache ? await cache.match(url).catch(() => undefined) : undefined;
    if (res) return res.arrayBuffer();
    // (the browser's own cache keeps none: this one is the device's copy)
    const got = await fetch(url, { cache: 'no-store' });
    if (!got.ok) throw new Error(`Missing audio file ${file}`);
    const bytes = await got.arrayBuffer();
    if (cache) await cache.put(url, keeping(bytes.slice(0), bytes.byteLength)).catch(() => undefined);
    return bytes;
  }

  /**
   * How a clip's frames are read from the device's storage, when a copy of them is kept there
   * (engine.ts: store.ts by the clip's key at that rate): null, none kept.
   */
  private copies:
    | ((
        project: string,
        clip: Pick<AudioClip, 'file' | 'stretch'>,
        rate: number,
        shared: boolean,
      ) => Promise<Float32Array[] | null>)
    | null = null;

  /** Read clips from their copies in the device's storage where there are any (null: never). */
  readCopiesWith(read: AudioFiles['copies']): void {
    this.copies = read;
  }

  /**
   * A clip's frames from its copy in the device's storage: the frames the decoder gave when it was
   * written (stretched as it asks), so exactly what decoding the file here would give. One at a time
   * as decoding goes. Null: no copy kept.
   */
  private fromCopy(
    project: string,
    clip: Pick<AudioClip, 'file' | 'stretch'>,
    rate: number,
    shared: boolean,
  ): Promise<Float32Array[] | null> {
    const read = this.copies;
    if (!read) return Promise.resolve(null);
    return this.turns.run(
      () => read(project, clip, rate, shared).catch(() => null),
      this.sizes.get(clip.file) ?? DECODING_AT_ONCE,
    );
  }

  /** Every song's file kept in the device's cache, and its peaks (kept-audio.ts). */
  async cached(): Promise<CachedFile[]> {
    if (!('caches' in globalThis)) return [];
    try {
      const cache = await caches.open(CACHE);
      const out: CachedFile[] = [];
      for (const req of await cache.keys()) {
        const of = cachedFileOf(req.url);
        if (!of) continue;
        // (peaks are a few KB each, and opened for nothing: only downloads are sized)
        if (of.peaks) {
          out.push({ ...of, bytes: 0, at: 0 });
          continue;
        }
        const res = await cache.match(req);
        const h = res?.headers;
        out.push({
          ...of,
          bytes: Number(h?.get('x-holo-size') ?? h?.get('content-length') ?? 0) || 0,
          at: Number(h?.get('x-holo-at') ?? 0) || 0,
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  /** Files and peaks let go of from the device's cache, by address (they're fetched again when asked for). */
  async forgetCached(urls: readonly string[]): Promise<void> {
    if (!urls.length || !('caches' in globalThis)) return;
    try {
      const cache = await caches.open(CACHE);
      for (const url of urls) await cache.delete(url);
    } catch {
      // (asked again next time)
    }
  }

  /**
   * Upload a file to the song. It's decoded first (to know its length and draw it), and its bytes go
   * straight into this device's cache, so it never needs fetching back.
   */
  async upload(project: string, blob: Blob, name: string, ctx: BaseAudioContext): Promise<AudioFile> {
    let data = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(data.slice(0)).catch(() => {
      throw new Error(`This browser can’t read ${name}: try WAV, FLAC, MP3 or Ogg`);
    });
    // a song keeps its audio as WAV, so every renderer (here, a bounce, a headless render) reads the
    // same numbers; anything else is kept as this browser decoded it, in 32-bit float
    const isWav = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(12, data.byteLength))).startsWith('RIFF');
    let stored = name;
    if (!isWav) {
      data = encodeWav(channelsOf(decoded), decoded.sampleRate, 'float32').buffer as ArrayBuffer;
      stored = `${name.replace(/\.[^.]+$/, '')}.wav`;
    }
    const res = await fetch(`/api/projects/${project}/files?name=${encodeURIComponent(stored)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-holo-audio' },
      body: data,
    });
    // WAV and FLAC come back with their own length, rate and channels (decoding gives the device's rate)
    const body = (await res.json()) as {
      id?: string;
      error?: string;
      seconds?: number;
      rate?: number;
      channels?: number;
    };
    if (!res.ok || !body.id) throw new Error(body.error ?? 'The upload failed');
    try {
      const cache = await caches.open(CACHE);
      await cache.put(fileUrl(project, body.id), keeping(data, data.byteLength));
    } catch {
      // fetched again when needed
    }
    const peaks = computePeaks(channelsOf(decoded), decoded.sampleRate);
    this.peaks.set(body.id, peaks);
    this.emit();
    void this.keepPeaks(project, body.id, peaks);
    return {
      id: body.id,
      name,
      seconds: body.seconds ?? decoded.duration,
      rate: body.rate ?? decoded.sampleRate,
      channels: body.channels ?? decoded.numberOfChannels,
    };
  }

  /** A recording, uploaded as it was captured (32-bit float, nothing lost). */
  async uploadRecording(project: string, channels: Float32Array[], rate: number, name: string): Promise<AudioFile> {
    const wav = new Blob([encodeWav(channels, rate, 'float32') as BlobPart], { type: 'audio/wav' });
    const res = await fetch(`/api/projects/${project}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-holo-audio' },
      body: wav,
    });
    const body = (await res.json()) as { id?: string; error?: string };
    if (!res.ok || !body.id) throw new Error(body.error ?? 'The recording couldn’t be saved');
    try {
      const cache = await caches.open(CACHE);
      await cache.put(fileUrl(project, body.id), keeping(wav, wav.size));
    } catch {
      // fetched again when needed
    }
    const peaks = computePeaks(channels, rate);
    this.peaks.set(body.id, peaks);
    this.emit();
    void this.keepPeaks(project, body.id, peaks);
    return { id: body.id, name, seconds: (channels[0]?.length ?? 0) / rate, rate, channels: channels.length };
  }

  /**
   * A file decoded at a context's rate: once for everyone who asks while it's on its way (the engine
   * for its clips, the screen for its waveform), a few files at a time, and not kept afterwards (the
   * engine has its copy). Its peaks are taken on the way, and kept on the device.
   */
  private decode(project: string, file: string, ctx: BaseAudioContext): Promise<AudioBuffer> {
    const key = `${file}@${ctx.sampleRate}`;
    let job = this.decoding.get(key);
    if (!job) {
      // (a file of unknown length waits for the others and goes alone)
      job = this.turns
        .run(async () => {
          const decoded = await ctx.decodeAudioData(await this.bytes(project, file));
          if (!this.peaks.has(file)) {
            const peaks = computePeaks(channelsOf(decoded), decoded.sampleRate);
            this.peaks.set(file, peaks);
            this.emitSoon();
            void this.keepPeaks(project, file, peaks);
          }
          return decoded;
        }, this.sizes.get(file) ?? DECODING_AT_ONCE)
        .finally(() => this.decoding.delete(key));
      this.decoding.set(key, job);
    }
    return job;
  }
  private readonly decoding = new Map<string, Promise<AudioBuffer>>();
  private readonly turns = new Turns(DECODING_AT_ONCE);
  /** Each file's length in seconds of one channel, as the song says (know). */
  private readonly sizes = new Map<string, number>();

  /**
   * Recordings played from the device's storage (store.ts) are decoded one at a time: each is
   * written there and let go of before the next, so a phone holds one decoded at most.
   */
  oneAtATime(on: boolean): void {
    this.turns.setRoom(on ? 1 : DECODING_AT_ONCE);
  }

  /** The song's files and how long each is: what decides how many are decoded at once. */
  know(files: readonly AudioFile[]): void {
    for (const f of files) this.sizes.set(f.id, Math.max(1, f.seconds * f.channels));
  }

  /** Tell whoever draws that peaks have come: once for those that arrive together. */
  private emitSoon(): void {
    if (this.emitting) return;
    this.emitting = true;
    setTimeout(() => {
      this.emitting = false;
      this.emit();
    }, 60);
  }
  private emitting = false;

  /**
   * A clip's audio at a context's rate (stretched if it asks), and its file's peaks on the way.
   * `shared`: in shared memory, copied there straight from the decoder (for engines that all read
   * the one copy).
   */
  async load(
    project: string,
    clip: Pick<AudioClip, 'file' | 'stretch'>,
    ctx: BaseAudioContext,
    shared = false,
  ): Promise<Float32Array[]> {
    const kept = await this.fromCopy(project, clip, ctx.sampleRate, shared);
    if (kept) return kept;
    const decoded = await this.decode(project, clip.file, ctx);
    const plain = Math.abs(clip.stretch - 1) < 1e-4;
    const channels = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, c) =>
      copyOf(decoded.getChannelData(c), shared && plain),
    );
    if (plain) return channels;
    return stretchInWorker(channels, clip.stretch, decoded.sampleRate);
  }

  /**
   * A clip's audio as `load` gives it, but the decoder's own frames (no copy of them: whoever asks
   * reads them through and lets them go), at most two channels: what's written to the device's
   * storage (store.ts). A stretched clip is stretched first.
   */
  async frames(
    project: string,
    clip: Pick<AudioClip, 'file' | 'stretch'>,
    ctx: BaseAudioContext,
  ): Promise<Float32Array[]> {
    const decoded = await this.decode(project, clip.file, ctx);
    const channels = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, c) => decoded.getChannelData(c));
    if (Math.abs(clip.stretch - 1) < 1e-4) return channels;
    return stretchInWorker(
      channels.map((c) => c.slice()),
      clip.stretch,
      decoded.sampleRate,
    );
  }

  /**
   * A clip's audio as `load` gives it, held as 16-bit (compact.ts): a phone's or a tablet's copy of a
   * recording, half the memory. Taken straight from the decoder's frames, with no copy of them as
   * floats between (a stretched clip is stretched as floats first).
   */
  async loadCompact(
    project: string,
    clip: Pick<AudioClip, 'file' | 'stretch'>,
    ctx: BaseAudioContext,
    shared = false,
  ): Promise<Compact> {
    const kept = await this.fromCopy(project, clip, ctx.sampleRate, false);
    if (kept) return compactChannels(kept, shared);
    const decoded = await this.decode(project, clip.file, ctx);
    const channels = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, c) => decoded.getChannelData(c));
    if (Math.abs(clip.stretch - 1) < 1e-4) return compactChannels(channels, shared);
    const stretched = await stretchInWorker(
      channels.map((c) => c.slice()),
      clip.stretch,
      decoded.sampleRate,
    );
    return compactChannels(stretched, shared);
  }

  /**
   * Peaks for drawing: as kept on this device from the last time, else as the host makes them from
   * the file (so a long take isn't decoded here just to be drawn), else taken from the file here: a
   * file the host doesn't read, or a host that doesn't answer (the engine's own decoding of it when
   * that's on its way or can be; before the audio starts, one of its own). `keptOnly`: never decode
   * for them (a recording that isn't loaded, an inactive track's).
   */
  ensurePeaks(project: string, file: string, ctx?: BaseAudioContext, keptOnly = false): void {
    if (this.peaks.has(file) || this.pending.has(file)) return;
    if (keptOnly && this.notKept.has(file)) return;
    this.pending.add(file);
    void this.keptPeaks(project, file)
      .then(async (kept) => {
        if (this.peaks.has(file)) return;
        const peaks = kept ?? (await this.hostPeaks(project, file));
        // (the engine's decoding of the file may have brought its own meanwhile)
        if (this.peaks.has(file)) return;
        if (peaks) {
          this.peaks.set(file, peaks);
          this.emitSoon();
          if (!kept) void this.keepPeaks(project, file, peaks);
          return;
        }
        if (keptOnly) {
          // (asked once: the drawing comes back for them each frame)
          this.notKept.add(file);
          return;
        }
        // (decode takes the peaks on its way)
        await this.decode(project, file, ctx ?? new OfflineAudioContext(1, 1, 48000));
      })
      .catch(() => undefined)
      .finally(() => this.pending.delete(file));
  }
  private pending = new Set<string>();
  /** Files this device keeps no peaks for, as asked without decoding them. */
  private notKept = new Set<string>();

  private async keptPeaks(project: string, file: string): Promise<Peaks | null> {
    if (!('caches' in globalThis)) return null;
    try {
      const res = await (await caches.open(CACHE)).match(peaksUrl(project, file));
      return res ? peaksFromBytes(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }

  /** A file's peaks as the host makes them (null: it has none for this file, or didn't answer in time). */
  private async hostPeaks(project: string, file: string): Promise<Peaks | null> {
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), HOST_PEAKS_MS);
    try {
      const res = await fetch(hostPeaksUrl(project, file), { signal: giveUp.signal, cache: 'no-store' });
      return res.ok ? peaksFromBytes(await res.arrayBuffer()) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async keepPeaks(project: string, file: string, peaks: Peaks): Promise<void> {
    if (!('caches' in globalThis)) return;
    try {
      const bytes = peaksToBytes(peaks);
      await (await caches.open(CACHE)).put(peaksUrl(project, file), keeping(bytes, bytes.byteLength));
    } catch {
      // taken from the file again next time
    }
  }
}

export const audioFiles = new AudioFiles();
