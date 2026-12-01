/**
 * Pack files the studio fetches: an instrument's manifest (with its Performance data), and sample
 * files, each fetched once and kept in the browser's cache storage (so the next session, or the
 * next restart of the audio thread, loads from disk instead of the network), decoded once each at
 * the context's rate.
 */
import type { InstrumentManifest } from '@holo/engine';
import { fetchPackFile, LEGACY_CLOCK, StalePack } from './pack-fetch.ts';
import { askOf, LEGACY_CACHE, PACK_META, type PackInstall, packCache } from './pack-urls.ts';

/** Sample files on their way at once, the whole library over (a song opens many instruments at once). */
const IN_FLIGHT = 6;

/** A sample file decoded at a context's rate, by pack and file (Performance instruments share them). */
const decoded = new Map<string, Promise<[Float32Array, Float32Array]>>();

/** An instrument's map as the studio reads it: what the engine plays, and what the studio shows of it. */
export type InstrumentMap = InstrumentManifest &
  PackInstall & {
    /** Its name in the Library ("Rock Kit"). */
    title?: string;
    /** The sha256 of each file it plays, by path (their addresses). */
    hashes?: Record<string, string>;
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

// ---- what the library says of each pack ----

/** Each pack's spaces' sha256, by name (their addresses), as the library last listed them. */
const impulseHashes = new Map<string, Record<string, string>>();
/** The stamp of what this page holds of each pack (its maps, its decoded files). */
const held = new Map<string, string>();
/** Each pack's cache deleted so many times: a file fetched before isn't kept after (its cache isn't made again for it). */
const generations = new Map<string, number>();
const generation = (pack: string) => generations.get(pack) ?? 0;
const letGo = (pack: string) => generations.set(pack, generation(pack) + 1);

/** Every pack's spaces' sha256 (for a worker, which has no library). */
export const packImpulses = (): { impulses: Record<string, Record<string, string>> } => ({
  impulses: Object.fromEntries(impulseHashes),
});

/** How a pack's space is asked for: by its sha256, as the library lists it. */
export function impulseAsk(pack: string, name: string): { h?: string } {
  const h = impulseHashes.get(pack)?.[name];
  return h ? { h } : {};
}

/** Called when the server says a pack's file isn't the one the page asked by (the library asks for the list again). */
let stale: (pack: string) => void = () => undefined;
export function onStalePack(fn: (pack: string) => void): void {
  stale = fn;
}
/** The server said a pack's file is another now (a space's worker found it). */
export const stalePack = (pack: string): void => stale(pack);

/** Lets go of what this page holds of a pack: its manifests, its decoded files (what it has now is fetched next). */
export function forgetHeld(pack: string): void {
  const prefix = `${pack}/`;
  for (const k of [...manifests.keys()]) if (k.startsWith(prefix)) manifests.delete(k);
  for (const k of [...known.keys()]) if (k.startsWith(prefix)) known.delete(k);
  for (const k of [...decoded.keys()]) if (k.startsWith(prefix)) decoded.delete(k);
}

/** Where this device says which pack of your own it last kept the files of under an id. */
const uidKey = (pack: string) => `/uid/${encodeURIComponent(pack)}`;
/** The uids this page has seen said already (not asked of the device again). */
const uidsSaid = new Map<string, string>();

/** Lets go of what this device kept of a pack (it was removed here): its cache, by its name. Whether there was one. */
export async function forgetPackFiles(pack: string): Promise<boolean> {
  forgetHeld(pack);
  letGo(pack);
  uidsSaid.delete(pack);
  if (!('caches' in globalThis)) return false;
  try {
    await (await caches.open(PACK_META)).delete(uidKey(pack));
    return await caches.delete(packCache(pack));
  } catch {
    return false;
  }
}

/**
 * A pack of your own that's another than the one this device kept the files of under its id (another
 * uid): what's kept of that one goes (its files are other files: nothing would ask for them again). A
 * pack without a uid, or one this device hasn't kept a uid for, lets go of nothing: its files are kept
 * by their sha256, so what's kept is never taken for another's whatever its uid says.
 */
async function followUids(list: readonly ({ id: string } & PackInstall)[]): Promise<void> {
  if (!('caches' in globalThis)) return;
  try {
    let meta: Cache | null = null;
    for (const p of list) {
      if (!p.uid || uidsSaid.get(p.id) === p.uid) continue;
      meta ??= await caches.open(PACK_META);
      const was = await (await meta.match(uidKey(p.id)))?.text();
      if (was !== p.uid) {
        if (was) {
          letGo(p.id);
          await caches.delete(packCache(p.id));
        }
        await meta.put(uidKey(p.id), new Response(p.uid));
      }
      uidsSaid.set(p.id, p.uid);
    }
  } catch {
    // (asked again next time)
  }
}

/** How long the old cache is kept once nothing has come from it (pack-fetch.ts takes from it). */
const LEGACY_KEPT = 30 * 24 * 3600 * 1000;

/**
 * The old cache (files kept by their plain addresses, before they were kept by what they are): each
 * file is taken from it once, as it's asked for, so a device fetches nothing it had. It goes once
 * nothing has come from it for a month (its clock starts the first time this is asked).
 */
async function tendLegacy(): Promise<void> {
  if (!('caches' in globalThis)) return;
  try {
    if (!(await caches.has(LEGACY_CACHE))) return;
    const clock = await caches.open(LEGACY_CLOCK.cache);
    const at = Number(await (await clock.match(LEGACY_CLOCK.key))?.text());
    if (!Number.isFinite(at) || at <= 0) await clock.put(LEGACY_CLOCK.key, new Response(String(Date.now())));
    else if (Date.now() - at > LEGACY_KEPT) {
      await caches.delete(LEGACY_CACHE);
      await clock.delete(LEGACY_CLOCK.key);
    }
  } catch {
    // (asked again next time)
  }
}

/**
 * The packs the server has now (the library's list). A pack whose stamp isn't the one this page holds
 * of it has what the page holds let go (its maps, its decoded files: its files may be others); a pack of
 * your own that's another pack than the one this device kept under its id has what's kept of that one
 * deleted (by its cache's name). A pack that isn't listed (removed elsewhere, or the list came before the
 * data folder did) has only what the page holds let go: what this device kept of it stays. Says which
 * packs changed.
 */
export async function followPacks(
  list: readonly ({ id: string; impulses?: { name: string; h?: string }[] } & PackInstall)[],
): Promise<string[]> {
  const changed: string[] = [];
  const listed = new Set<string>();
  for (const p of list) {
    listed.add(p.id);
    impulseHashes.set(p.id, Object.fromEntries((p.impulses ?? []).flatMap((i) => (i.h ? [[i.name, i.h]] : []))));
    if (!p.stamp) continue;
    const was = held.get(p.id);
    if (was !== undefined && was !== p.stamp) {
      changed.push(p.id);
      forgetHeld(p.id);
    }
    held.set(p.id, p.stamp);
  }
  for (const id of [...held.keys()])
    if (!listed.has(id)) {
      held.delete(id);
      impulseHashes.delete(id);
      forgetHeld(id);
    }
  await followUids(list);
  await tendLegacy();
  return changed;
}

/**
 * A pack's file, from the device's cache when it has it (else fetched and kept there): asked for by its
 * sha256 as `map` says it (the instrument's map it's of). The server saying it's another file now asks
 * for the library again.
 */
export async function packFileData(
  pack: string,
  file: string,
  priority = 1,
  map: { hashes?: Record<string, string> } | null = null,
): Promise<ArrayBuffer> {
  const ask = askOf(pack, file, map?.hashes);
  const since = generation(pack);
  const release = await turn(priority);
  try {
    return await fetchPackFile(ask, () => generation(pack) === since);
  } catch (err) {
    if (err instanceof StalePack) stale(pack);
    throw err;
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

/** Lets go of a pack's decoded sample files, at every rate and of every sha256 (a Performance instrument no part plays any more). */
export function forgetSampleFiles(pack: string, files: Iterable<string>): void {
  const names = new Set([...files].map((f) => `${pack}/${f}`));
  for (const key of [...decoded.keys()]) if (names.has(key.slice(0, key.lastIndexOf('#')))) decoded.delete(key);
}

/** A pack's sample file, decoded (the decoder resamples it to the context's rate); `map`: the instrument's map it's of. */
export function sampleFile(
  pack: string,
  file: string,
  ctx: BaseAudioContext,
  map: { hashes?: Record<string, string> } | null = null,
): Promise<[Float32Array, Float32Array]> {
  const ask = askOf(pack, file, map?.hashes);
  const key = `${pack}/${file}#${ask.h ?? ''}@${ctx.sampleRate}`;
  let d = decoded.get(key);
  if (!d) {
    d = (async () => {
      const audio = await ctx.decodeAudioData(await packFileData(pack, file, 1, map));
      const left = channelData(audio, 0, 0, audio.length);
      const right = audio.numberOfChannels > 1 ? channelData(audio, 1, 0, audio.length) : left;
      return [left, right] as [Float32Array, Float32Array];
    })();
    d.catch(() => decoded.delete(key));
    decoded.set(key, d);
  }
  return d;
}
