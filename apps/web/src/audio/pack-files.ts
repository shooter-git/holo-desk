/**
 * Pack files the studio fetches: an instrument's manifest (with its Performance data), and sample
 * files, each fetched once and kept in the browser's cache storage (so the next session, or the
 * next restart of the audio thread, loads from disk instead of the network), decoded once each at
 * the context's rate.
 */
import type { InstrumentManifest } from '@holo/engine';
import { fetchPackFile, forgetCache, forgetLegacy, LEGACY_CLOCK, StalePack } from './pack-fetch.ts';
import { askOf, cacheNamed, LEGACY_CACHE, PACK_META, type PackInstall } from './pack-urls.ts';

/** Sample files on their way at once, the whole library over (a song opens many instruments at once). */
const IN_FLIGHT = 6;

/** A sample file decoded at a context's rate, by pack and file (Performance instruments share them). */
const decoded = new Map<string, Promise<[Float32Array, Float32Array]>>();

/** An instrument's map as the studio reads it: what the engine plays, and what the studio shows of it. */
export type InstrumentMap = InstrumentManifest &
  PackInstall & {
    /** Its name in the Library ("Rock Kit"). */
    title?: string;
    /** The sha256 of each file it plays, by path (their addresses), where it's known. */
    hashes?: Record<string, string>;
    /** What a page holds of it: another once its map or its files are. */
    stamp?: string;
    /**
     * What each zone holds in a page's memory once loaded, bytes at its file's own rate (null where
     * its host can't say; left out by a host before this): phone-budget.ts adds them up.
     */
    held?: (number | null)[];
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

/** Let an instrument's manifest go, so the next ask fetches it again (its pack's files were renamed). */
export function forgetInstrumentManifest(pack: string, name: string): void {
  manifests.delete(`${pack}/${name}`);
  known.delete(`${pack}/${name}`);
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

/** Which install of each pack this is, as the library last listed them (each install's files kept apart). */
const gens = new Map<string, string>();
/** Each pack's spaces' sha256, by name (their addresses), as the library last listed them. */
const impulseHashes = new Map<string, Record<string, string>>();
/** The stamp of what this page holds of each instrument (its map, its decoded files), by `pack/name`. */
const held = new Map<string, string>();
/** The same of each space, by `pack/name`. */
const heldSpaces = new Map<string, string>();
/** The caches of each pack's other installs this device has (what's in them is moved over as it's asked for). */
const others = new Map<string, string[]>();
/** Each pack's caches deleted so many times: a file fetched before isn't kept after (its cache isn't made again for it). */
const generations = new Map<string, number>();
const generation = (pack: string) => generations.get(pack) ?? 0;
const letGo = (pack: string) => generations.set(pack, generation(pack) + 1);

/** What a worker needs of the library (it has none): each pack's install, the caches of its others, its spaces' sha256. */
export const packImpulses = (): {
  impulses: Record<string, Record<string, string>>;
  gens: Record<string, string>;
  others: Record<string, string[]>;
} => ({
  impulses: Object.fromEntries(impulseHashes),
  gens: Object.fromEntries(gens),
  others: Object.fromEntries(others),
});

/** How a pack's space is asked for: by its sha256, as the library lists it (none yet: as it is). */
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

/** Lets go of what this page holds of an instrument (`pack/name`): its map, and the files it decoded. */
export function forgetInstrument(key: string): void {
  const map = known.get(key);
  manifests.delete(key);
  known.delete(key);
  held.delete(key);
  if (map) {
    const pack = key.slice(0, key.indexOf('/'));
    const files = new Set(map.zones.map((z) => `${pack}/${z.file}`));
    for (const k of [...decoded.keys()]) if (files.has(k.slice(0, k.lastIndexOf('#')))) decoded.delete(k);
  }
}

/** Lets go of what this page holds of a pack: its maps, its decoded files (what it has now is fetched next). */
export function forgetHeld(pack: string): void {
  const prefix = `${pack}/`;
  for (const k of [...manifests.keys()]) if (k.startsWith(prefix)) manifests.delete(k);
  for (const k of [...known.keys()]) if (k.startsWith(prefix)) known.delete(k);
  for (const k of [...decoded.keys()]) if (k.startsWith(prefix)) decoded.delete(k);
  for (const k of [...held.keys()]) if (k.startsWith(prefix)) held.delete(k);
}

/** The device's caches of packs' files, by name (the names alone: what's in them is never looked through). */
async function packCaches(): Promise<{ name: string; pack: string; gen: string }[]> {
  if (!('caches' in globalThis)) return [];
  try {
    return (await caches.keys()).flatMap((name) => {
      const of = cacheNamed(name);
      return of ? [{ name, ...of }] : [];
    });
  } catch {
    return [];
  }
}

/** Where the time a cache stopped being an install the library lists is kept. */
const goneKey = (name: string) => `/gone/${encodeURIComponent(name)}`;

/** Let go of what this device kept of a pack (it was removed here): every install's. How many caches went. */
export async function forgetPackFiles(pack: string): Promise<number> {
  forgetHeld(pack);
  letGo(pack);
  others.delete(pack);
  let n = 0;
  const meta = 'caches' in globalThis ? await caches.open(PACK_META).catch(() => null) : null;
  for (const c of await packCaches())
    if (c.pack === pack) {
      forgetCache(c.name);
      if (await caches.delete(c.name).catch(() => false)) n++;
      await meta?.delete(goneKey(c.name)).catch(() => false);
    }
  return n;
}

/**
 * How long a pack's other install's cache is kept once it isn't the one listed (what's in it is moved
 * over as it's asked for: a file no song played for a while still comes from the device, not again).
 */
const OTHER_KEPT = 60 * 24 * 3600 * 1000;
/** How long the caches of a pack the library doesn't list are kept (a list without it may be a moment's). */
const ABSENT_KEPT = 60 * 24 * 3600 * 1000;
/** How full the device's storage for this studio may be before what's kept of other installs goes sooner. */
const FULL = 0.8;

/**
 * Each cache of a pack's that isn't the install listed: its clock started the first time that's seen,
 * and deleted, by its name, once it has run (OTHER_KEPT, or ABSENT_KEPT for a pack not listed), or
 * sooner, the longest gone first, while the device's storage for this studio is more than FULL. A cache
 * that's the install listed again has its clock let go of.
 */
async function tendCaches(listed: ReadonlyMap<string, string>): Promise<void> {
  if (!('caches' in globalThis)) return;
  try {
    const all = await packCaches();
    const meta = await caches.open(PACK_META);
    const now = Date.now();
    others.clear();
    /** The caches that aren't the install listed, and since when. */
    const gone: { name: string; pack: string; gen: string; since: number }[] = [];
    for (const c of all) {
      const gen = listed.get(c.pack);
      if (gen === c.gen) {
        await meta.delete(goneKey(c.name));
        continue;
      }
      const since = Number(await (await meta.match(goneKey(c.name)))?.text());
      if (!Number.isFinite(since) || since <= 0) await meta.put(goneKey(c.name), new Response(String(now)));
      else if (now - since > (gen === undefined ? ABSENT_KEPT : OTHER_KEPT)) {
        // (what's on its way of a pack not listed isn't kept after: its cache isn't made again; a listed
        // pack's files on their way go to the install listed, whose cache stays)
        if (gen === undefined) letGo(c.pack);
        forgetCache(c.name);
        await caches.delete(c.name);
        await meta.delete(goneKey(c.name));
        continue;
      }
      gone.push({ ...c, since: Number.isFinite(since) && since > 0 ? since : now });
      if (gen !== undefined) others.set(c.pack, [...(others.get(c.pack) ?? []), c.name]);
    }
    // the device's storage nearly full: what was kept before files were kept by what they are goes
    // first (nothing in it is any install's: a file asked for again comes from the server), then what's
    // kept of other installs, the longest gone first
    if ((await caches.has(LEGACY_CACHE)) && (await fuller(FULL))) {
      forgetLegacy();
      await caches.delete(LEGACY_CACHE);
      await meta.delete(LEGACY_CLOCK.key);
    }
    gone.sort((x, y) => x.since - y.since);
    while (gone.length && (await fuller(FULL))) {
      const c = gone.shift() as (typeof gone)[number];
      if (!listed.has(c.pack)) letGo(c.pack);
      forgetCache(c.name);
      await caches.delete(c.name);
      await meta.delete(goneKey(c.name));
      const left = (others.get(c.pack) ?? []).filter((n) => n !== c.name);
      if (left.length) others.set(c.pack, left);
      else others.delete(c.pack);
    }
  } catch {
    // (asked again next time)
  }
}

/** Whether the device's storage for this studio is fuller than `share` of what it may use (false: it doesn't say). */
async function fuller(share: number): Promise<boolean> {
  try {
    const e = await navigator.storage?.estimate?.();
    return Boolean(e?.quota && e.usage !== undefined && e.usage / e.quota > share);
  } catch {
    return false;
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
      forgetLegacy();
      await caches.delete(LEGACY_CACHE);
      await clock.delete(LEGACY_CLOCK.key);
    }
  } catch {
    // (asked again next time)
  }
}

/** A pack as the library lists it, as far as what a device holds and keeps of it goes. */
export type ListedPack = { id: string } & PackInstall & {
    instruments?: readonly { name: string; stamp?: string }[];
    impulses?: readonly { name: string; h?: string; stamp?: string }[];
  };

/**
 * The packs the server has now (the library's list). An instrument or space whose stamp isn't the one
 * this page holds of it has what the page holds of it let go (its map, its decoded files: its files may
 * be others), and is said (`changed`, `spaces`); one of a pack not listed before is said too (`arrived`:
 * what failed of it while it wasn't here may load now). Instruments of the same pack that didn't change
 * are left as they are (one added by a song file changes nothing of the others). A pack that isn't listed
 * (removed elsewhere, or the list came before the data folder did) has only what the page holds let go:
 * what this device kept of it goes after a while, and of an install that isn't the one listed, after a
 * shorter one (both by their caches' names).
 */
export async function followPacks(
  list: readonly ListedPack[],
): Promise<{ changed: string[]; spaces: string[]; arrived: string[] }> {
  const changed: string[] = [];
  const spaces: string[] = [];
  const arrived: string[] = [];
  const listed = new Map<string, string>();
  for (const p of list) {
    if (!gens.has(p.id)) arrived.push(p.id);
    if (p.gen) {
      listed.set(p.id, p.gen);
      gens.set(p.id, p.gen);
    }
    impulseHashes.set(p.id, Object.fromEntries((p.impulses ?? []).flatMap((i) => (i.h ? [[i.name, i.h]] : []))));
    for (const i of p.instruments ?? []) {
      if (!i.stamp) continue;
      const key = `${p.id}/${i.name}`;
      const was = held.get(key);
      if (was !== undefined && was !== i.stamp) {
        changed.push(key);
        forgetInstrument(key);
      }
      held.set(key, i.stamp);
    }
    for (const i of p.impulses ?? []) {
      if (!i.stamp) continue;
      const key = `${p.id}/${i.name}`;
      const was = heldSpaces.get(key);
      if (was !== undefined && was !== i.stamp) spaces.push(key);
      heldSpaces.set(key, i.stamp);
    }
  }
  const ids = new Set(list.map((p) => p.id));
  for (const id of [...gens.keys()])
    if (!ids.has(id)) {
      gens.delete(id);
      impulseHashes.delete(id);
      forgetHeld(id);
      for (const k of [...heldSpaces.keys()]) if (k.startsWith(`${id}/`)) heldSpaces.delete(k);
    }
  await tendCaches(listed);
  await tendLegacy();
  return { changed, spaces, arrived };
}

/**
 * A pack's file, from the device's cache when it has it (else fetched and kept there): asked for by its
 * sha256 as `map` says it (the instrument's map it's of), kept with its pack's install as the library
 * lists it. The server saying it's another file now asks for the library again.
 */
export async function packFileData(
  pack: string,
  file: string,
  priority = 1,
  map: { hashes?: Record<string, string>; gen?: string } | null = null,
): Promise<ArrayBuffer> {
  const ask = askOf(pack, file, map?.hashes, gens.get(pack) ?? map?.gen);
  const since = generation(pack);
  try {
    return await fetchPackFile(ask, {
      still: () => generation(pack) === since,
      others: others.get(pack) ?? [],
      // Local CacheStorage hits bypass the network semaphore; only misses take a network turn.
      beforeFetch: () => turn(priority),
    });
  } catch (err) {
    if (err instanceof StalePack) stale(pack);
    throw err;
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

/** Whether `data` is a 16-bit FLAC file (STREAMINFO bits-per-sample === 16), safe to store losslessly as Int16Array. */
export function flac16(data: ArrayBuffer): boolean {
  if (data.byteLength < 42) return false;
  const b = new Uint8Array(data, 0, 42);
  // "fLaC" magic + metadata block type 0 (STREAMINFO, lower 7 bits of byte 4) + length >= 34
  if (b[0] !== 0x66 || b[1] !== 0x4c || b[2] !== 0x61 || b[3] !== 0x43) return false;
  if (((b[4] as number) & 0x7f) !== 0) return false;
  // In STREAMINFO (starts at byte 8), bits-per-sample minus 1 is 5 bits spanning byte 20 low bit + byte 21 top 4 bits
  const bps = ((((b[20] as number) & 0x01) << 4) | ((b[21] as number) >> 4)) + 1;
  return bps === 16;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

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
  const count = to - from;
  const out = int16(count);
  if (count === 0) return out;
  const base = wav.offset + from * wav.channels * 2;
  // Fast typed-array path on little-endian CPUs when 2-byte aligned
  if (LITTLE_ENDIAN && (base & 1) === 0) {
    const src = new Int16Array(data, base, count * wav.channels);
    if (wav.channels === 1) {
      out.set(src);
      return out;
    }
    const ch = wav.channels;
    for (let i = 0, s = channel; i < count; i++, s += ch) out[i] = src[s] as number;
    return out;
  }
  const view = new DataView(data);
  const stride = wav.channels * 2;
  let p = base + channel * 2;
  for (let i = 0; i < count; i++, p += stride) out[i] = view.getInt16(p, true);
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

let sampleDecodeActive = 0;
const sampleDecodeQueue: (() => void)[] = [];
function sampleDecodeLimit(): number {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 2 : 4;
}
async function runSampleDecode<T>(fn: () => Promise<T>): Promise<T> {
  if (sampleDecodeActive >= sampleDecodeLimit()) {
    await new Promise<void>((r) => sampleDecodeQueue.push(r));
  }
  sampleDecodeActive++;
  try {
    return await fn();
  } finally {
    sampleDecodeActive--;
    sampleDecodeQueue.shift()?.();
  }
}

/** A pack's sample file, decoded (the decoder resamples it to the context's rate); `map`: the instrument's map it's of. */
export function sampleFile(
  pack: string,
  file: string,
  ctx: BaseAudioContext,
  map: { hashes?: Record<string, string>; gen?: string } | null = null,
): Promise<[Float32Array, Float32Array]> {
  const ask = askOf(pack, file, map?.hashes);
  const key = `${pack}/${file}#${ask.h ?? ''}@${ctx.sampleRate}`;
  let d = decoded.get(key);
  if (!d) {
    d = (async () => {
      const raw = await packFileData(pack, file, 1, map);
      const audio = await runSampleDecode(() => ctx.decodeAudioData(raw));
      const left = channelData(audio, 0, 0, audio.length);
      const right = audio.numberOfChannels > 1 ? channelData(audio, 1, 0, audio.length) : left;
      return [left, right] as [Float32Array, Float32Array];
    })();
    d.catch(() => decoded.delete(key));
    decoded.set(key, d);
  }
  return d;
}
