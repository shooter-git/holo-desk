/**
 * A recording kept in the device's storage, to be played from it (store.worker.ts): its frames at
 * the engine's rate, exactly as they'd be held, in pages of 64 KB, each a page of the engine's slots
 * (a stereo page's left channel, then its right; the last page filled out with silence). A header
 * says what the file holds and whose it is, and whether it was written to the end.
 *
 * Since the second format, a page that's silence through and through (every bit zero: a frozen
 * track's render between its notes, say) isn't written: a map after the header says where each page
 * is, 0 for silence, which is read as the zeros it is. The same frames, a third smaller for a song of
 * frozen tracks. Files of the first format (every page, in order) are read as they are.
 */
import { STREAM_SLOT_BYTES, streamPageFrames } from '@holo/engine';

/** The header's room: the pages start after it. */
export const HEADER_BYTES = 4096;
export const PAGE_BYTES = STREAM_SLOT_BYTES;
const MAGIC = 'HOLOSTRM';
/** The file's own version, as written now: one of another can't be read, and is written again. */
export const STREAM_FORMAT = 2;
/** The versions read: the first (every page in order) and the second (silent pages left out). */
const FORMATS_READ = [1, 2];
/** The frames' kind: 32-bit floats (16-bit, for samples, to come). */
export const SAMPLE_FLOAT32 = 1;

export interface StreamHeader {
  /** What it's the frames of (streamKey): one whose key isn't the one asked for is another's. */
  key: string;
  /** How its pages are laid out (STREAM_FORMAT: absent, as written now). */
  format?: number;
  frames: number;
  channels: number;
  rate: number;
  sampleType: number;
  /** Written to the end: a file whose writing stopped part way is never read. */
  complete: boolean;
}

/**
 * The key's own version: it names the same recording in every format the file may be written in, so
 * a new format (silent pages left out, say) never has a phone take its recordings again.
 */
export const KEY_VERSION = 1;

/**
 * What a recording's frames depend on, as a name: the song and its file, the stretch, the rate it's
 * decoded at, and for a stretched one the engine (it stretches). Not the engine for a plain recording
 * (an update would have every phone decode every recording again), nor the browser: a phone keeps
 * the frames it decoded through a browser update (they're what it played until then), where the
 * browser in the name had a phone take every recording of the song again after each update.
 */
export function streamKey(o: { project: string; file: string; stretch: number; rate: number; engine: string }): string {
  const plain = Math.abs(o.stretch - 1) < 1e-4;
  return [
    `k${KEY_VERSION}`,
    `p${PAGE_BYTES}`,
    o.project,
    o.file,
    plain ? 's1' : `s${o.stretch}@${o.engine}`,
    `r${o.rate}`,
  ].join('|');
}

/** Which recording a copy is of, whatever its key's version: its song, its file, and how it was made. */
export interface CopyOf {
  project: string;
  file: string;
  /**
   * The copy itself, as one name: the song, the file, the stretch, the rate and the page size. Two
   * keys with the same `copy` hold the same frames (an older key's browser left out: see streamKey).
   */
  copy: string;
}

/**
 * The recording a key names (null: not one of a store's keys). Takes this version's keys and the
 * first's (`v1|p…|song|file|s…|r…|browser`), whose files a phone still has.
 */
export function copyOf(key: string): CopyOf | null {
  const parts = key.split('|');
  const [version, page, project, file, stretch, rate] = parts;
  const known = (version === `k${KEY_VERSION}` && parts.length === 6) || (version === 'v1' && parts.length >= 7);
  if (!known || !page?.startsWith('p') || !project || !file || !stretch?.startsWith('s') || !rate?.startsWith('r'))
    return null;
  return { project, file, copy: [page, project, file, stretch, rate].join('|') };
}

/** The name the file is kept under: the key's SHA-256 (a key holds characters no file name may). */
export async function streamFileName(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `rec-${hex}.holostream`;
}

/** Pages a recording takes. */
export function pagesOf(frames: number, channels: number): number {
  return Math.ceil(frames / streamPageFrames(channels));
}

/** The file's length: the header and every page. */
export function fileBytes(frames: number, channels: number): number {
  return HEADER_BYTES + pagesOf(frames, channels) * PAGE_BYTES;
}

/** Where a page starts in a file of the first format (every page, in order). */
export function pageAt(page: number): number {
  return HEADER_BYTES + page * PAGE_BYTES;
}

/**
 * Where a file's pages are: how many it has, where its map is (the second format: a 32-bit number a
 * page, its place among the pages written counting from 1, or 0 for silence; none in the first), and
 * where the pages written begin.
 */
export function layoutOf(h: Pick<StreamHeader, 'format' | 'frames' | 'channels'>): {
  pages: number;
  map: number | null;
  mapBytes: number;
  data: number;
} {
  const pages = pagesOf(h.frames, h.channels);
  if ((h.format ?? STREAM_FORMAT) < 2) return { pages, map: null, mapBytes: 0, data: HEADER_BYTES };
  const mapBytes = Math.ceil((pages * 4) / HEADER_BYTES) * HEADER_BYTES;
  return { pages, map: HEADER_BYTES, mapBytes, data: HEADER_BYTES + mapBytes };
}

/** Where page `page` is in the file (`map`: the second format's), or null: silence, not written. */
export function placeOf(page: number, data: number, map: Uint32Array | null): number | null {
  const slot = map ? (map[page] ?? 0) : page + 1;
  return slot ? data + (slot - 1) * PAGE_BYTES : null;
}

/**
 * A file's pages as runs to read at once, each of pages that follow one another in the file (at most
 * `most` pages a run): silent pages are in none (they're the zeros the reader starts from).
 */
export function runsOf(
  pages: number,
  data: number,
  map: Uint32Array | null,
  most = 64,
): { first: number; count: number; at: number }[] {
  const runs: { first: number; count: number; at: number }[] = [];
  for (let first = 0; first < pages; ) {
    const at = placeOf(first, data, map);
    if (at === null) {
      first++;
      continue;
    }
    let count = 1;
    while (count < most && first + count < pages && placeOf(first + count, data, map) === at + count * PAGE_BYTES)
      count++;
    runs.push({ first, count, at });
    first += count;
  }
  return runs;
}

/**
 * The pages of a stretch laid out (layPages, pages `first` on, `count` of them) that aren't silence
 * through and through, moved to the front of it in order (silent ones are left out of the file): their
 * numbers. A page of zeros with a negative zero in it isn't silence: it's written as it is.
 */
export function packSound(chunk: Float32Array, first: number, count: number): number[] {
  const bits = new Uint32Array(chunk.buffer, chunk.byteOffset, chunk.length);
  const floats = PAGE_BYTES / 4;
  const sound: number[] = [];
  for (let p = 0; p < count; p++) {
    let silent = true;
    for (let i = p * floats, end = i + floats; i < end; i++)
      if (bits[i] !== 0) {
        silent = false;
        break;
      }
    if (silent) continue;
    if (sound.length !== p) chunk.copyWithin(sound.length * floats, p * floats, (p + 1) * floats);
    sound.push(first + p);
  }
  return sound;
}

export function encodeHeader(h: StreamHeader): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES);
  const key = new TextEncoder().encode(h.key);
  if (key.length > HEADER_BYTES - 40) throw new Error('A recording’s name is too long to keep');
  out.set(new TextEncoder().encode(MAGIC), 0);
  const v = new DataView(out.buffer);
  v.setUint32(8, h.format ?? STREAM_FORMAT, true);
  v.setUint32(12, h.complete ? 1 : 0, true);
  v.setFloat64(16, h.frames, true);
  v.setUint32(24, h.channels, true);
  v.setUint32(28, h.rate, true);
  v.setUint32(32, h.sampleType, true);
  v.setUint32(36, key.length, true);
  out.set(key, 40);
  return out;
}

/** The header those bytes hold (null: not one, or another format's). */
export function decodeHeader(bytes: Uint8Array): StreamHeader | null {
  if (bytes.length < 40) return null;
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== MAGIC) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = v.getUint32(8, true);
  if (!FORMATS_READ.includes(format)) return null;
  const length = v.getUint32(36, true);
  if (40 + length > bytes.length) return null;
  const frames = v.getFloat64(16, true);
  const channels = v.getUint32(24, true);
  if (!Number.isInteger(frames) || frames < 0 || (channels !== 1 && channels !== 2)) return null;
  return {
    key: new TextDecoder().decode(bytes.subarray(40, 40 + length)),
    format,
    frames,
    channels,
    rate: v.getUint32(28, true),
    sampleType: v.getUint32(32, true),
    complete: v.getUint32(12, true) === 1,
  };
}

/**
 * Pages `first` on, laid out as the file holds them, into `out` (whole pages; the frames past the
 * recording's end silence): what's written, a stretch at a time.
 */
export function layPages(channels: readonly Float32Array[], first: number, out: Float32Array): number {
  const count = channels.length > 1 ? 2 : 1;
  const pf = streamPageFrames(count);
  const frames = channels[0]?.length ?? 0;
  const pageFloats = PAGE_BYTES / 4;
  const pages = Math.min(Math.floor(out.length / pageFloats), pagesOf(frames, count) - first);
  out.fill(0, 0, pages * pageFloats);
  for (let p = 0; p < pages; p++) {
    const from = (first + p) * pf;
    const to = Math.min(frames, from + pf);
    for (let c = 0; c < count; c++) out.set((channels[c] as Float32Array).subarray(from, to), p * pageFloats + c * pf);
  }
  return Math.max(0, pages);
}

/**
 * Whole pages read back from a file (`chunk`, pages `first` on) into a recording's channels, as
 * layPages laid them out: `out` is as long as the recording (the silence the last page is filled out
 * with stays behind).
 */
export function unlayPages(chunk: Float32Array, first: number, out: readonly Float32Array[]): void {
  const count = out.length > 1 ? 2 : 1;
  const pf = streamPageFrames(count);
  const frames = out[0]?.length ?? 0;
  const pageFloats = PAGE_BYTES / 4;
  const pages = Math.floor(chunk.length / pageFloats);
  for (let p = 0; p < pages; p++) {
    const from = (first + p) * pf;
    const n = Math.min(pf, frames - from);
    if (n <= 0) return;
    for (let c = 0; c < count; c++) {
      const at = p * pageFloats + c * pf;
      (out[c] as Float32Array).set(chunk.subarray(at, at + n), from);
    }
  }
}
