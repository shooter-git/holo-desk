/**
 * Pack files the studio fetches: an instrument's manifest (with its Performance data), and sample
 * files, each fetched once and kept in the browser's cache storage (so the next session, or the
 * next restart of the audio thread, loads from disk instead of the network), decoded once each at
 * the context's rate.
 */
import type { InstrumentManifest } from '@holo/engine';
import { askFor, type PackStamp, packFileUrl, packOfUrl } from './pack-urls.ts';

const CACHE = 'holo-samples-v1';

/** Sample files on their way at once, the whole library over (a song opens many instruments at once). */
const IN_FLIGHT = 6;

/** A sample file decoded at a context's rate, by pack and file (Performance instruments share them). */
const decoded = new Map<string, Promise<[Float32Array, Float32Array]>>();

/** An instrument's map as the studio reads it: what the engine plays, and what the studio shows of it. */
export type InstrumentMap = InstrumentManifest &
  PackStamp & {
    /** Its name in the Library ("Rock Kit"). */
    title?: string;
  };

/** An instrument's manifest (with its Performance data), fetched once. */
const manifests = new Map<string, Promise<InstrumentMap>>();

export function instrumentManifest(pack: string, name: string): Promise<InstrumentMap> {
  const key = `${pack}/${name}`;
  let m = manifests.get(key);
  if (!m) {
    m = fetch(`/api/packs/${encodeURIComponent(pack)}/instruments/${encodeURIComponent(name)}`).then((res) => {
      if (!res.ok) throw new Error(`No instrument ${key} (${res.status})`);
      return res.json() as Promise<InstrumentMap>;
    });
    m.then(
      (map) => known.set(key, map),
      () => manifests.delete(key),
    );
    manifests.set(key, m);
  }
  return m;
}

/** The manifests that have come, for what can't wait for one. */
const known = new Map<string, InstrumentMap>();

/** An instrument's manifest if it has been fetched already (null: not yet, or never asked for). */
export function instrumentManifestNow(pack: string, name: string): InstrumentMap | null {
  return known.get(`${pack}/${name}`) ?? null;
}

let inFlight = 0;
const waiting: { priority: number; start: () => void }[] = [];

/** A turn to fetch a file, the lowest priority number first; the turn is given back by calling what resolves. */
function turn(priority: number): Promise<() => void> {
  return new Promise((resolve) => {
    const release = () => {
      inFlight--;
      if (inFlight >= IN_FLIGHT || !waiting.length) return;
      let best = 0;
      for (let i = 1; i < waiting.length; i++)
        if ((waiting[i] as { priority: number }).priority < (waiting[best] as { priority: number }).priority) best = i;
      waiting.splice(best, 1)[0]?.start();
    };
    const start = () => {
      inFlight++;
      resolve(release);
    };
    if (inFlight < IN_FLIGHT) start();
    else waiting.push({ priority, start });
  });
}

// ---- which install of each pack ----

/** Which install of each pack the library last said (setPackStamps): what's fetched of a pack is of it. */
const stamps = new Map<string, PackStamp>();

/** A pack's stamp as the library last said it (null: not known yet). */
export const packStamp = (pack: string): PackStamp | null => stamps.get(pack) ?? null;

/** Every pack's, as the library last said them (for a worker, which has no library). */
export const packStamps = (): Record<string, PackStamp> => Object.fromEntries(stamps);

/** The stamps this device saw last, kept from one visit to the next. */
const RECORD = 'holo-pack-stamps-v1';
function recorded(): Record<string, string> {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(RECORD) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
function record(now: Record<string, string>): void {
  try {
    globalThis.localStorage?.setItem(RECORD, JSON.stringify(now));
  } catch {
    // (no storage: a pack's change is seen within the visit, and its files at other addresses go anyway)
  }
}

/** Lets go of what this page holds of a pack: its manifests, its decoded files (another install's are fetched next). */
function forgetHeld(pack: string): void {
  const prefix = `${pack}/`;
  for (const k of [...manifests.keys()]) if (k.startsWith(prefix)) manifests.delete(k);
  for (const k of [...known.keys()]) if (k.startsWith(prefix)) known.delete(k);
  for (const k of [...decoded.keys()]) if (k.startsWith(prefix)) decoded.delete(k);
}

/**
 * Let go of packs' files kept on this device, in one look through what's kept: for each pack, all of
 * them (`null`), or those at addresses of another install than `v`'s. Says how many went.
 */
async function forgetKept(packs: ReadonlyMap<string, string | null>): Promise<number> {
  if (!packs.size || !('caches' in globalThis)) return 0;
  try {
    const cache = await caches.open(CACHE);
    let n = 0;
    for (const req of await cache.keys()) {
      const of = packOfUrl(req.url);
      if (!of || !packs.has(of.pack)) continue;
      const keep = packs.get(of.pack);
      if (keep && of.v === keep) continue;
      if (await cache.delete(req)) n++;
    }
    return n;
  } catch {
    return 0;
  }
}

/** Let go of a pack's files kept on this device (it was removed; with `keep`, those of other installs than it): how many went. */
export function forgetPackFiles(pack: string, keep?: string): Promise<number> {
  return forgetKept(new Map([[pack, keep ?? null]]));
}

/**
 * The packs the server has now, with which install of each (the library's list). A pack whose stamp
 * isn't the one this device last saw (another was installed under its id), or that's gone, has what
 * this page holds of it and what this device kept of it let go: the next play fetches the files of the
 * pack that's there. A pack of your own seen for the first time has what's kept of it at another
 * install's address let go (from before its addresses said one). Says which packs changed.
 */
export async function setPackStamps(list: readonly ({ id: string } & PackStamp)[]): Promise<string[]> {
  const before = recorded();
  const now: Record<string, string> = {};
  const changed: string[] = [];
  const clear = new Map<string, string | null>();
  const listed = new Set<string>();
  for (const p of list) {
    listed.add(p.id);
    const was = stamps.get(p.id)?.stamp ?? before[p.id];
    stamps.set(p.id, { ...(p.stamp ? { stamp: p.stamp } : {}), ...(p.v ? { v: p.v } : {}) });
    if (!p.stamp) continue;
    now[p.id] = p.stamp;
    if (was !== undefined && was !== p.stamp) {
      changed.push(p.id);
      forgetHeld(p.id);
      clear.set(p.id, p.v ?? null);
    } else if (was === undefined && p.v) clear.set(p.id, p.v);
  }
  for (const id of new Set([...stamps.keys(), ...Object.keys(before)])) {
    if (listed.has(id)) continue;
    stamps.delete(id);
    changed.push(id);
    forgetHeld(id);
    clear.set(id, null);
  }
  record(now);
  await forgetKept(clear);
  return changed;
}

/** A pack's file, from the device's cache when it has it (else fetched and kept there); `stamp`: the install it's of. */
export async function packFileData(
  pack: string,
  file: string,
  priority = 1,
  stamp: PackStamp | null = packStamp(pack),
): Promise<ArrayBuffer> {
  const url = packFileUrl(pack, file, stamp);
  const release = await turn(priority);
  try {
    const cache = 'caches' in globalThis ? await caches.open(CACHE).catch(() => null) : null;
    let response = cache ? await cache.match(url) : undefined;
    if (!response) {
      response = await fetch(url, askFor(url));
      if (!response.ok) throw new Error(`Missing sample ${file}`);
      if (cache) await cache.put(url, response.clone()).catch(() => undefined);
    }
    return await response.arrayBuffer();
  } finally {
    release();
  }
}

/** Where a 16-bit PCM WAV keeps its frames (null for any other file). */
export interface Pcm16 {
  rate: number;
  channels: number;
  /** The byte its first frame starts at. */
  offset: number;
  frames: number;
}

/**
 * A 16-bit PCM WAV's layout, read from its header (plain or "extensible"): its frames can be taken
 * as they are, with nothing decoded.
 */
export function pcm16(data: ArrayBuffer): Pcm16 | null {
  const bytes = new Uint8Array(data);
  const view = new DataView(data);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let at = 12;
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let body: [number, number] | null = null;
  while (at + 8 <= bytes.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    if (id === 'fmt ' && start + 16 <= bytes.length) {
      format = view.getUint16(start, true);
      channels = view.getUint16(start + 2, true);
      rate = view.getUint32(start + 4, true);
      bits = view.getUint16(start + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format's first two bytes
      if (format === 0xfffe && size >= 26 && start + 26 <= bytes.length) format = view.getUint16(start + 24, true);
    } else if (id === 'data') {
      body = [start, Math.min(size, bytes.length - start)];
      break;
    }
    at = start + size + (size & 1);
  }
  if (format !== 1 || bits !== 16 || !body || channels < 1 || !rate) return null;
  return { rate, channels, offset: body[0], frames: Math.floor(body[1] / (2 * channels)) };
}

/** Frames as 16-bit PCM: in shared memory where the page has it (every thread plays the one copy). */
function int16(frames: number): Int16Array {
  const n = Math.max(0, frames);
  return globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined'
    ? new Int16Array(new SharedArrayBuffer(n * 2))
    : new Int16Array(n);
}

/** One channel's frames from `start` to `end`, taken straight from a 16-bit WAV's bytes. */
export function pcmChannel(data: ArrayBuffer, wav: Pcm16, channel: number, start: number, end: number): Int16Array {
  const from = Math.max(0, Math.min(start, wav.frames));
  const to = Math.max(from, Math.min(end, wav.frames));
  const out = int16(to - from);
  const view = new DataView(data);
  const stride = wav.channels * 2;
  let p = wav.offset + from * stride + channel * 2;
  for (let i = 0; i < out.length; i++, p += stride) out[i] = view.getInt16(p, true);
  return out;
}

/**
 * A stretch of a decoded channel as 16-bit PCM, for a sample that was 16-bit before the decoder
 * brought it to the context's rate: half a float's memory, and the rounding no louder than the
 * file's own.
 */
export function channelPcm(audio: AudioBuffer, channel: number, start: number, end: number): Int16Array {
  const data = audio.getChannelData(channel);
  const from = Math.max(0, Math.min(start, data.length));
  const to = Math.max(from, Math.min(end, data.length));
  const out = int16(to - from);
  for (let i = 0; i < out.length; i++) {
    const v = Math.round((data[from + i] as number) * 32768);
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
  return out;
}

/**
 * A stretch of a decoded channel: in shared memory where the page has it (the audio thread and the
 * workers then play the one copy, which outlives them), else a copy of its own.
 */
export function channelData(audio: AudioBuffer, channel: number, start: number, end: number): Float32Array {
  const data = audio.getChannelData(channel);
  if (globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined') {
    const out = new Float32Array(new SharedArrayBuffer(Math.max(0, end - start) * 4));
    out.set(data.subarray(start, end));
    return out;
  }
  return data.slice(start, end);
}

/** Lets go of a pack's decoded sample files, at every rate and of every install (a Performance instrument no part plays any more). */
export function forgetSampleFiles(pack: string, files: Iterable<string>): void {
  const names = new Set([...files].map((f) => `${pack}/${f}`));
  for (const key of [...decoded.keys()]) if (names.has(key.slice(0, key.lastIndexOf('#')))) decoded.delete(key);
}

/** A pack's sample file, decoded (the decoder resamples it to the context's rate); `stamp`: the install it's of. */
export function sampleFile(
  pack: string,
  file: string,
  ctx: BaseAudioContext,
  stamp: PackStamp | null = packStamp(pack),
): Promise<[Float32Array, Float32Array]> {
  const key = `${pack}/${file}#${stamp?.stamp ?? ''}@${ctx.sampleRate}`;
  let d = decoded.get(key);
  if (!d) {
    d = (async () => {
      const audio = await ctx.decodeAudioData(await packFileData(pack, file, 1, stamp));
      const left = channelData(audio, 0, 0, audio.length);
      const right = audio.numberOfChannels > 1 ? channelData(audio, 1, 0, audio.length) : left;
      return [left, right] as [Float32Array, Float32Array];
    })();
    d.catch(() => decoded.delete(key));
    decoded.set(key, d);
  }
  return d;
}
