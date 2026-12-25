/**
 * Bringing your own sample packs in: an SFZ instrument (or a folder of them), a folder of WAV files
 * named by note, a drum kit's folder (a folder for each piece, its microphones in folders of their own
 * or named in its files), or a ZIP of any of them. The result is a HO[LO] pack of your own, its id
 * starting with mine-: the files hard-linked (else copied) under the data folder, and a holo-pack.json
 * describing every sample's key, velocity, pitch, level, loop and microphone, and what sets it off (a key
 * struck or let go, the sustain pedal going down or coming up).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { type DecodedInput, decodeInput, loudness, onset, packPaths, peakDb, spreadLayers } from '@holo/music';
import { MIC_OFF, type SampleMic } from '@holo/session';
import { type ExsGroup, type ExsSample, readExs } from './exs.ts';
import type { Pack, PackInstrument, Zone } from './packs.ts';
import { openZip, zipEntries } from './zip-read.ts';

const AUDIO = new Set(['.wav', '.flac', '.ogg', '.mp3']);
/** The kinds of sample a pack of your own plays (what an import takes in). */
export const SAMPLE_TYPES: ReadonlySet<string> = AUDIO;
/** The files a kit's hits are measured from (decoded here); others play, placed by their names alone. */
const DECODABLE = new Set(['.wav', '.flac']);

// ---- audio file headers ----

export interface AudioInfo {
  rate: number;
  frames: number;
  channels: number;
}

function readHead(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(bytes);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0));
  } finally {
    closeSync(fd);
  }
}

/** Sample rate and length from a WAV or FLAC header (other formats: their length is found when loaded). */
export function audioInfo(path: string): AudioInfo {
  const b = readHead(path, 64 * 1024);
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') {
    let at = 12;
    let rate = 44100;
    let block = 4;
    let channels = 2;
    while (at + 8 <= b.length) {
      const id = b.toString('ascii', at, at + 4);
      const size = b.readUInt32LE(at + 4);
      if (id === 'fmt ') {
        // (a header cut short is no WAV: what it says is read only where it's there)
        if (at + 24 > b.length) break;
        channels = b.readUInt16LE(at + 10) || 2;
        rate = b.readUInt32LE(at + 12);
        block = b.readUInt16LE(at + 20) || 4;
      } else if (id === 'data') {
        const dataSize = Math.min(size, statSync(path).size - at - 8);
        return { rate, frames: Math.floor(dataSize / block), channels };
      }
      at += 8 + size + (size & 1);
    }
    return { rate, frames: 0, channels };
  }
  if (b.toString('ascii', 0, 4) === 'fLaC' && b.length >= 26) {
    // STREAMINFO: sample rate (20 bits) and total samples (36 bits)
    const s = 8;
    const rate = (b.readUInt8(s + 10) << 12) | (b.readUInt8(s + 11) << 4) | (b.readUInt8(s + 12) >> 4);
    const hi = b.readUInt8(s + 13) & 0x0f;
    const frames = hi * 2 ** 32 + b.readUInt32BE(s + 14);
    const channels = ((b.readUInt8(s + 12) >> 1) & 7) + 1;
    return { rate, frames, channels };
  }
  return { rate: 44100, frames: 0, channels: 2 };
}

/** A sample as it's loaded: its frames, its channels, and the bytes each channel takes a frame. */
export interface SampleLength {
  frames: number;
  channels: number;
  bytes: number;
}

/** What nearly every header fits in, and how far into a WAV its sound is looked for (behind its tags). */
const HEAD = 4 * 1024;
const LONG_HEAD = 64 * 1024;

/**
 * How long a sample is once loaded, read from its header alone: each channel takes 2 bytes a frame for a
 * 16-bit WAV (kept as it is) and 4 for anything else (decoded to floats). Null for a file whose length its
 * header doesn't say.
 */
export function sampleLength(path: string): SampleLength | null {
  const fd = openSync(path, 'r');
  try {
    const read = (bytes: number) => {
      const b = Buffer.allocUnsafe(bytes);
      return b.subarray(0, readSync(fd, b, 0, bytes, 0));
    };
    const head = read(HEAD);
    const size = fstatSync(fd).size;
    const found = lengthIn(head, size);
    // (the whole file read, or no WAV: there's no more to find)
    if (found || head.length < HEAD || head.toString('ascii', 0, 4) !== 'RIFF') return found;
    return lengthIn(read(LONG_HEAD), size);
  } finally {
    closeSync(fd);
  }
}

/** The same, from the start of a file of `fileSize` bytes. */
function lengthIn(b: Buffer, fileSize: number): SampleLength | null {
  let frames = 0;
  let channels = 2;
  let bytes = 4;
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') {
    let at = 12;
    let block = 4;
    let format = 1;
    let bits = 16;
    while (at + 8 <= b.length) {
      const id = b.toString('ascii', at, at + 4);
      const size = b.readUInt32LE(at + 4);
      if (id === 'fmt ') {
        if (at + 24 > b.length) break;
        format = b.readUInt16LE(at + 8);
        channels = b.readUInt16LE(at + 10) || 2;
        block = b.readUInt16LE(at + 20) || 4;
        bits = b.readUInt16LE(at + 22);
      } else if (id === 'data') {
        frames = Math.floor(Math.min(size, fileSize - at - 8) / block);
        break;
      }
      at += 8 + size + (size & 1);
    }
    // (a 16-bit PCM file stays 16-bit in memory; WAVE_FORMAT_EXTENSIBLE is 0xFFFE)
    if (bits === 16 && (format === 1 || format === 0xfffe)) bytes = 2;
  } else if (b.toString('ascii', 0, 4) === 'fLaC' && b.length >= 26) {
    const s = 8;
    const hi = b.readUInt8(s + 13) & 0x0f;
    frames = hi * 2 ** 32 + b.readUInt32BE(s + 14);
    channels = ((b.readUInt8(s + 12) >> 1) & 7) + 1;
  }
  return frames ? { frames, channels, bytes } : null;
}

/**
 * What a sample of this length holds in a page's memory once loaded, in bytes at its file's own rate: its
 * frames from `start` to `end` (to its end when `end` isn't above 0).
 */
export function heldBytes(length: SampleLength, start: number, end: number): number {
  const from = Math.max(0, Math.round(start));
  const to = end > 0 ? Math.min(length.frames, Math.round(end)) : length.frames;
  return Math.max(0, to - from) * length.channels * length.bytes;
}

/** The same, of a file: null where its header doesn't say how long it is. */
export function sampleHeldBytes(path: string, start: number, end: number): number | null {
  const length = sampleLength(path);
  return length && heldBytes(length, start, end);
}

/** An AIFF header's sample rate: an 80-bit extended float. */
function extended80(b: Buffer, at: number): number {
  const exp = ((b.readUInt8(at) & 0x7f) << 8) | b.readUInt8(at + 1);
  const mantissa = b.readUInt32BE(at + 2) * 2 ** 32 + b.readUInt32BE(at + 6);
  if (!exp && !mantissa) return 0;
  return (b.readUInt8(at) & 0x80 ? -1 : 1) * mantissa * 2 ** (exp - 16383 - 63);
}

/** What an audio file's header says (format, bits, channels, rate, length): for the BFD inventory. */
export function describeAudio(path: string): string {
  const b = readHead(path, 64 * 1024);
  const tag = (at: number) => b.toString('latin1', at, at + 4);
  const length = (frames: number, rate: number) => (rate ? `${(frames / rate).toFixed(2)} s` : '?');
  if (b.length >= 12 && (tag(0) === 'RIFF' || tag(0) === 'RF64') && tag(8) === 'WAVE') {
    const chunks: string[] = [];
    let at = 12;
    let fmt = '';
    let block = 0;
    let rate = 0;
    while (at + 8 <= b.length) {
      const id = tag(at);
      const size = b.readUInt32LE(at + 4);
      chunks.push(id.trim());
      if (id === 'fmt ' && at + 24 <= b.length) {
        const format = b.readUInt16LE(at + 8);
        const channels = b.readUInt16LE(at + 10);
        rate = b.readUInt32LE(at + 12);
        block = b.readUInt16LE(at + 20);
        const bits = b.readUInt16LE(at + 22);
        const kind =
          format === 1 ? 'PCM' : format === 3 ? 'float' : format === 0xfffe ? 'extensible' : `format ${format}`;
        fmt = `${tag(0)} WAV ${kind}, ${bits}-bit, ${channels} channel(s), ${rate} Hz`;
      } else if (id === 'data') {
        const frames = block ? Math.floor(Math.min(size, statSync(path).size - at - 8) / block) : 0;
        return `${fmt || `${tag(0)} WAV`}, ${length(frames, rate)} (chunks: ${chunks.join(' ')})`;
      }
      at += 8 + size + (size & 1);
    }
    return `${fmt || `${tag(0)} WAV`} (chunks: ${chunks.join(' ')}; no data chunk in its first 64 KB)`;
  }
  if (b.length >= 12 && tag(0) === 'FORM' && (tag(8) === 'AIFF' || tag(8) === 'AIFC')) {
    let at = 12;
    while (at + 8 <= b.length) {
      const id = tag(at);
      const size = b.readUInt32BE(at + 4);
      if (id === 'COMM' && at + 26 <= b.length) {
        const channels = b.readUInt16BE(at + 8);
        const frames = b.readUInt32BE(at + 10);
        const bits = b.readUInt16BE(at + 14);
        const rate = extended80(b, at + 16);
        const compression = tag(8) === 'AIFC' && at + 30 <= b.length ? ` (${tag(at + 26)})` : '';
        return `${tag(8)}${compression}, ${bits}-bit, ${channels} channel(s), ${rate} Hz, ${length(frames, rate)}`;
      }
      at += 8 + size + (size & 1);
    }
    return `${tag(8)} without a COMM chunk in its first 64 KB`;
  }
  if (tag(0) === 'fLaC') {
    const i = audioInfo(path);
    return `FLAC, ${i.channels} channel(s), ${i.rate} Hz, ${length(i.frames, i.rate)}`;
  }
  return 'not a WAV, AIFF or FLAC header';
}

// ---- note names ----

const PC: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** "c4", "C#4", "db3", "60": MIDI note numbers (SFZ and most packs: middle C is c4 = 60). */
export function noteNumber(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^([a-g])([#b]?)(-?\d)$/.exec(t);
  if (!m) return null;
  const [, l = 'c', acc, oct = '4'] = m;
  return (Number(oct) + 1) * 12 + (PC[l] ?? 0) + (acc === '#' ? 1 : acc === 'b' ? -1 : 0);
}

// ---- SFZ ----

type Opcodes = Record<string, string>;

/**
 * An SFZ file's text as a player reads it: comments gone, each #include read in where it stands (its
 * path from the .sfz file's folder, in included files too), and each $variable replaced by its #define
 * at that point. A later #define changes only what follows it: multi-file kits define $RR or $MIC again
 * before each include of the same region list.
 */
function preprocessSfz(text: string, base: string, defines: Map<string, string>, depth = 0): string {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // the longest name defined ("$MIC_$ART" is $MIC and an underscore, then $ART)
  const put = (s: string) =>
    s.replace(/\$\w+/g, (m) => {
      for (let n = m.length; n > 1; n--) {
        const v = defines.get(m.slice(0, n));
        if (v !== undefined) return v + m.slice(n);
      }
      return m;
    });
  return src.replace(/#define\s+(\$\w+)\s+(\S+)|#include\s+"([^"]+)"|\$\w+/g, (m, name, value, inc) => {
    if (name) {
      defines.set(name as string, put(value as string));
      return '';
    }
    if (inc) {
      const p = join(base, put(inc as string).replace(/\\/g, '/'));
      if (depth > 16 || !existsSync(p) || !statSync(p).isFile()) return '';
      return preprocessSfz(readFileSync(p, 'utf8'), base, defines, depth + 1);
    }
    return put(m);
  });
}

function parseSfzText(file: string): { header: string; ops: Opcodes }[] {
  const src = preprocessSfz(readFileSync(file, 'utf8'), dirname(file), new Map());
  const out: { header: string; ops: Opcodes }[] = [];
  const re = /<(\w+)>|([\w.]+)=([\s\S]*?)(?=\s+[\w.]+=|\s*<|\s*$)/g;
  let current: { header: string; ops: Opcodes } | null = null;
  for (const m of src.matchAll(re)) {
    if (m[1]) {
      current = { header: m[1].toLowerCase(), ops: {} };
      out.push(current);
    } else if (current && m[2]) {
      current.ops[m[2].toLowerCase()] = (m[3] ?? '').trim();
    }
  }
  return out;
}

/**
 * Every region with the headers above it applied, the control header's settings (labels, defaults), and
 * each region's group: the header block it's under (each <global>, <master> or <group> starts one).
 */
function sfzRegions(file: string): { regions: Opcodes[]; control: Opcodes; groupOf: number[] } {
  const blocks = parseSfzText(file);
  let control: Opcodes = {};
  let global: Opcodes = {};
  let master: Opcodes = {};
  let group: Opcodes = {};
  let block = 0;
  const regions: Opcodes[] = [];
  const groupOf: number[] = [];
  for (const b of blocks) {
    switch (b.header) {
      case 'control':
        control = { ...control, ...b.ops };
        break;
      case 'global':
        global = b.ops;
        master = {};
        group = {};
        block++;
        break;
      case 'master':
        master = b.ops;
        group = {};
        block++;
        break;
      case 'group':
        group = b.ops;
        block++;
        break;
      case 'region':
        regions.push({ ...control, ...global, ...master, ...group, ...b.ops });
        groupOf.push(block);
        break;
    }
  }
  return { regions, control, groupOf };
}

const num = (v: string | undefined, d: number) => (v === undefined || Number.isNaN(Number(v)) ? d : Number(v));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** Opcodes by which a controller sets a region's level: in percent of its amplitude, or in dB. */
const LEVEL_CC = /^(amplitude_oncc|amplitude_cc|gain_cc|gain_oncc|volume_oncc)(\d+)$/;

/** The controllers that set a region's level (a multi-microphone kit's faders), and how much each moves it. */
function levelCcs(ops: Opcodes): Map<number, { db: boolean; depth: number }> {
  const out = new Map<number, { db: boolean; depth: number }>();
  for (const [k, v] of Object.entries(ops)) {
    const m = LEVEL_CC.exec(k);
    if (!m || !num(v, 0)) continue;
    out.set(Number(m[2]), { db: !(m[1] ?? '').startsWith('amplitude'), depth: num(v, 0) });
  }
  return out;
}

/** What players start a controller at (volume, pan and expression have their MIDI defaults). */
const CC_START: Record<number, number> = { 7: 100 / 127, 10: 64 / 127, 11: 1 };

/** A controller's value (0 to 1) before anything moves it: set_hdccN or set_ccN, else null. */
function ccDefault(ops: Opcodes, control: Opcodes, cc: number): number | null {
  const hd = ops[`set_hdcc${cc}`] ?? control[`set_hdcc${cc}`];
  if (hd !== undefined) return clamp(num(hd, 0), 0, 1);
  const v = ops[`set_cc${cc}`] ?? control[`set_cc${cc}`];
  if (v !== undefined) return clamp(num(v, 0) / 127, 0, 1);
  return null;
}

/** What sets a region off: a key struck or let go, or the sustain pedal going down or coming up. */
type RegionTrigger = 'attack' | 'release' | 'pedalDown' | 'pedalUp';

const ON_CC = /^on_(lo|hi)(hd)?cc(\d+)$/;

/**
 * What sets a region off, or null for what HO[LO] doesn't play (a legato or first-note region, or one a
 * controller other than the sustain pedal sets off). A region the pedal's controller (CC 64) sets off
 * as it moves into a range (on_locc64, on_hicc64) is the pedal's own sound: going down into its upper
 * half, coming up into its lower half.
 */
function regionTrigger(ops: Opcodes): RegionTrigger | null {
  const on = Object.keys(ops).filter((k) => ON_CC.test(k));
  if (on.length) {
    let lo = 0;
    let hi = 1;
    for (const k of on) {
      const [, side, hd, cc] = ON_CC.exec(k) as RegExpExecArray;
      if (cc !== '64') return null;
      const v = hd ? num(ops[k], 0) : num(ops[k], 0) / 127;
      if (side === 'lo') lo = v;
      else hi = v;
    }
    if (lo >= 0.5 - 1e-9) return 'pedalDown';
    if (hi < 0.5 - 1e-9) return 'pedalUp';
    return null;
  }
  const t = ops.trigger ?? 'attack';
  if (t === 'attack') return 'attack';
  if (t === 'release' || t === 'release_key') return 'release';
  return null;
}

/**
 * Whether a region plays with the controllers where they start, and the key switch its SFZ starts on: a
 * hi-hat's pedal positions, say, are regions on one key that each need the pedal's controller in a
 * range. A microphone's own fader (a controller setting its level) doesn't count: its microphone is
 * there at whatever level. A region a controller sets off as it moves (on_locc) plays only then (the
 * pedal's own sounds are read by regionTrigger, and checked here without those opcodes).
 */
function playsAtStart(ops: Opcodes, control: Opcodes, faders: Map<number, unknown>): boolean {
  if (Object.keys(ops).some((k) => ON_CC.test(k))) return false;
  const sw = noteNumber(ops.sw_default ?? control.sw_default ?? '');
  if (sw !== null) {
    const last = ops.sw_last !== undefined ? noteNumber(ops.sw_last) : null;
    const lo = noteNumber(ops.sw_lolast ?? '') ?? last;
    const hi = noteNumber(ops.sw_hilast ?? '') ?? last;
    if ((lo !== null && sw < lo) || (hi !== null && sw > hi)) return false;
  }
  for (const [k, v] of Object.entries(ops)) {
    const m = /^(lo|hi)(hd)?cc(\d+)$/.exec(k);
    if (!m) continue;
    const cc = Number(m[3]);
    if (faders.has(cc)) continue;
    const at = ccDefault(ops, control, cc) ?? CC_START[cc] ?? 0;
    const bound = m[2] ? num(v, 0) : num(v, 0) / 127;
    if (m[1] === 'lo' ? at < bound - 1e-9 : at > bound + 1e-9) return false;
  }
  return true;
}

/**
 * Release samples a player sounds together (a damper's thud and a key's knock, both on the key let go)
 * as parts of their own: the engine sounds one of each part, its zone nearest the key let go, and a
 * part's tied zones take turns. A family of release samples (an SFZ group, an EXS group) stays in one
 * part, so a part covers the keys its families do; families that overlap (one microphone, the same
 * round robin, keys and velocities in common) can't share one.
 */
export function numberReleaseParts(zones: Zone[], familyOf: (zone: Zone, index: number) => number | string): void {
  const families = new Map<string, Zone[]>();
  zones.forEach((z, i) => {
    if (z.trigger !== 'release') return;
    const k = String(familyOf(z, i));
    families.set(k, [...(families.get(k) ?? []), z]);
  });
  const clash = (a: Zone, b: Zone) =>
    (a.mic ?? '') === (b.mic ?? '') &&
    a.rr === b.rr &&
    a.lo <= b.hi &&
    b.lo <= a.hi &&
    a.lovel <= b.hivel &&
    b.lovel <= a.hivel;
  const parts: Zone[][] = [];
  for (const family of families.values()) {
    let p = parts.findIndex((part) => !family.some((z) => part.some((o) => clash(z, o))));
    if (p < 0) {
      p = parts.length;
      parts.push([]);
    }
    (parts[p] as Zone[]).push(...family);
    for (const z of family) {
      if (p) z.part = p;
      else delete z.part;
    }
  }
}

/**
 * The key a piano's dampers stop below, from its samples: where its release samples (its dampers
 * falling) cover its lowest keys but stop short of its highest, the keys above them have no dampers and
 * ring on when let go, as a grand's top strings do (and no damper sound plays for them).
 */
export function undampedFrom(zones: readonly Zone[]): number | undefined {
  let lo = 127;
  let hi = 0;
  let relLo = 127;
  let relHi = -1;
  for (const z of zones) {
    if (!z.trigger) {
      lo = Math.min(lo, z.lo);
      hi = Math.max(hi, z.hi);
    } else if (z.trigger === 'release') {
      relLo = Math.min(relLo, z.lo);
      relHi = Math.max(relHi, z.hi);
    }
  }
  return relHi >= 0 && relLo <= lo && relHi < hi ? relHi + 1 : undefined;
}

/** An SFZ instrument as a HO[LO] instrument; its samples are listed so they can be copied. */
export function instrumentFromSfz(file: string): { inst: PackInstrument; files: string[] } {
  const { regions, control, groupOf } = sfzRegions(file);
  interface Found {
    zone: Zone;
    ops: Opcodes;
    /** The SFZ group it's under (a family of release samples stays in one part). */
    family: number;
    faders: Map<number, { db: boolean; depth: number }>;
    take: [number, number];
    group: number;
    offBy: number;
  }
  const found: Found[] = [];
  const files = new Set<string>();
  let release = 0.3;
  let attack = 0.002;
  let oneShot = false;
  let pitched = true;
  for (const [index, ops] of regions.entries()) {
    const trigger = regionTrigger(ops);
    if (!trigger || !ops.sample) continue;
    const faders = levelCcs(ops);
    const pedal = trigger === 'pedalDown' || trigger === 'pedalUp';
    const atStart = pedal ? Object.fromEntries(Object.entries(ops).filter(([k]) => !ON_CC.test(k))) : ops;
    if (!playsAtStart(atStart, control, faders)) continue;
    const samplePath = normalize(
      join(dirname(file), (ops.default_path ?? '').replace(/\\/g, '/'), ops.sample.replace(/\\/g, '/')),
    );
    if (!existsSync(samplePath) || !AUDIO.has(extname(samplePath).toLowerCase())) continue;
    files.add(samplePath);
    const key = ops.key !== undefined ? noteNumber(ops.key) : null;
    // the pedal's own sound is on no key: it plays whatever is held
    const lo = pedal ? 0 : (noteNumber(ops.lokey ?? '') ?? key ?? 0);
    const hi = pedal ? 127 : (noteNumber(ops.hikey ?? '') ?? key ?? 127);
    const center = noteNumber(ops.pitch_keycenter ?? '') ?? key ?? (lo === hi ? lo : 60);
    const untracked = ops.pitch_keytrack === '0';
    const info = audioInfo(samplePath);
    const loopMode = ops.loop_mode ?? ops.loopmode;
    if (trigger === 'attack') {
      // how the instrument plays is its struck notes': a key's release noise doesn't make it a drum
      if (untracked) pitched = false;
      if (loopMode === 'one_shot') oneShot = true;
      release = Math.max(release, num(ops.ampeg_release, 0));
      attack = Math.max(attack, Math.min(0.05, num(ops.ampeg_attack, 0)));
    }
    const looped = loopMode === 'loop_continuous' || loopMode === 'loop_sustain';
    const pan = clamp(num(ops.pan, 0) / 100, -1, 1);
    const zone: Zone = {
      file: samplePath,
      root: center - num(ops.transpose, 0) - num(ops.tune, 0) / 100,
      lo,
      hi,
      lovel: num(ops.lovel, 1),
      hivel: num(ops.hivel, 127),
      gain: num(ops.volume, 0),
      start: num(ops.offset, 0),
      end: num(ops.end, info.frames),
      loopStart: looped ? num(ops.loop_start ?? ops.loopstart, 0) : 0,
      loopEnd: looped ? num(ops.loop_end ?? ops.loopend, 0) : 0,
      rate: info.rate,
      rr: 1,
      ...(trigger !== 'attack' ? { trigger } : {}),
      // a release sample quietens the longer its note was held (dB a second)
      ...(trigger === 'release' && ops.rt_decay !== undefined ? { decay: num(ops.rt_decay, 0) } : {}),
      ...(pan ? { pan } : {}),
    };
    const base = {
      ops,
      family: groupOf[index] ?? 0,
      faders,
      // its turn: seq_position, then where it sits in the random range (lorand/hirand)
      take: [num(ops.seq_position, 1), num(ops.lorand, 0)] as [number, number],
      group: Math.trunc(num(ops.group, 0)),
      offBy: Math.trunc(num(ops.off_by, 0)),
    };
    // a release noise that doesn't follow the key (a key coming back up): each key plays it as it is
    if (trigger === 'release' && untracked && lo !== hi) {
      for (let k = lo; k <= hi; k++) found.push({ ...base, zone: { ...zone, root: k, lo: k, hi: k } });
    } else found.push({ ...base, zone });
  }

  // microphones: a region whose level controllers set is one microphone's, each set of controllers
  // one microphone (a controller on every region is the instrument's own volume, not a microphone)
  // (read from the struck notes: a pedal's own sound in a block of its own needn't have the volume's)
  const struck = found.filter((f) => !f.zone.trigger);
  const basis = struck.length ? struck : found;
  const common = [...(basis[0]?.faders.keys() ?? [])].filter((cc) => basis.every((f) => f.faders.has(cc)));
  const micKey = (f: Found) =>
    [...f.faders.keys()]
      .filter((cc) => !common.includes(cc))
      .sort((a, b) => a - b)
      .join(',');
  const keys = [...new Set(found.map(micKey))].filter(Boolean);
  const micId = new Map<string, string>();
  const mics: SampleMic[] = [];
  if (keys.length >= 2) {
    // named by their controllers' labels, the controller fewest regions share first ("Kick In (Direct)")
    const uses = new Map<number, number>();
    for (const f of found) for (const cc of f.faders.keys()) uses.set(cc, (uses.get(cc) ?? 0) + 1);
    const label = (cc: number) => (control[`label_cc${cc}`] ?? '').trim() || `CC ${cc}`;
    for (const key of keys) {
      const ccs = key
        .split(',')
        .map(Number)
        .sort((a, b) => (uses.get(a) ?? 0) - (uses.get(b) ?? 0) || a - b);
      const [first = 'Microphone', ...more] = ccs.map(label);
      const name = more.length ? `${first} (${more.join(', ')})` : first;
      let id = slug(name);
      for (let n = 2; mics.some((m) => m.id === id); n++) id = `${slug(name)}-${n}`;
      micId.set(key, id);
      // its level where the SFZ starts its faders (one it leaves unset starts at full)
      const one = found.find((f) => micKey(f) === key) as Found;
      let level = 0;
      for (const cc of ccs) {
        const how = one.faders.get(cc) ?? { db: false, depth: 100 };
        const v = ccDefault(one.ops, control, cc) ?? 1;
        level += how.db ? v * how.depth : 20 * Math.log10(Math.max(1e-6, (v * how.depth) / 100));
      }
      level = round(clamp(level, MIC_OFF, 12), 1);
      mics.push({ id, name, ...(level ? { level } : {}) });
    }
  }

  // round robins: on each key and velocity range, every distinct turn (seq_position, lorand) in order,
  // numbered alike on every microphone so a hit's microphones play the same take (a key's release and
  // pedal samples take turns among their own)
  const slot = (z: Zone) => `${z.trigger ?? ''}:${z.lo}:${z.hi}:${z.lovel}:${z.hivel}`;
  const turns = new Map<string, [number, number][]>();
  for (const f of found) {
    const list = turns.get(slot(f.zone)) ?? [];
    if (!list.some(([s, r]) => s === f.take[0] && r === f.take[1])) list.push(f.take);
    turns.set(slot(f.zone), list);
  }
  for (const list of turns.values()) list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const f of found)
    f.zone.rr = (turns.get(slot(f.zone)) ?? []).findIndex(([s, r]) => s === f.take[0] && r === f.take[1]) + 1;

  // choke groups: the zones one hit sounds share a group (an SFZ gives each microphone's regions a
  // group of their own), numbered from 1; off_by keeps pointing at whatever group it named
  const up = new Map<number, number>();
  const find = (g: number): number => {
    const p = up.get(g);
    if (p === undefined || p === g) return g;
    const r = find(p);
    up.set(g, r);
    return r;
  };
  const hits = new Map<string, Found[]>();
  for (const f of found) {
    const k = `${slot(f.zone)}|${f.zone.rr}`;
    hits.set(k, [...(hits.get(k) ?? []), f]);
  }
  for (const hit of hits.values()) {
    const gs = hit.map((f) => f.group).filter((g) => g !== 0);
    for (const g of gs.slice(1)) {
      const a = find(gs[0] as number);
      const b = find(g);
      if (a !== b) up.set(Math.max(a, b), Math.min(a, b));
    }
  }
  const groups = [...new Set(found.filter((f) => f.group !== 0).map((f) => find(f.group)))].sort((a, b) => a - b);
  const groupNo = new Map(groups.map((g, i) => [g, i + 1]));
  for (const hit of hits.values()) {
    const g = hit.find((f) => f.group !== 0)?.group;
    const off = hit.find((f) => f.offBy !== 0 && groupNo.has(find(f.offBy)))?.offBy;
    // a hit's microphones at one level (the SFZ's own differences between them averaged)
    const gain = mics.length ? round(hit.reduce((s, f) => s + f.zone.gain, 0) / hit.length, 2) : null;
    for (const f of hit) {
      if (g !== undefined) f.zone.group = groupNo.get(find(g)) as number;
      if (off !== undefined) f.zone.offBy = groupNo.get(find(off)) as number;
      if (gain !== null) f.zone.gain = gain;
      const id = micId.get(micKey(f));
      if (id) f.zone.mic = id;
    }
  }

  const zones = found.map((f) => f.zone);
  numberReleaseParts(zones, (_, i) => (found[i] as Found).family);
  const undamped = pitched && !oneShot ? undampedFrom(zones) : undefined;
  const name = basename(file, extname(file));
  return {
    inst: {
      name: slug(name),
      title: name.replace(/[_-]+/g, ' ').trim(),
      category: 'Imported',
      pitched,
      release: Math.min(8, release || 0.3),
      attack,
      oneShot,
      velocityRange: zones.some((z) => !z.trigger && z.lovel > 1) ? 12 : 20,
      ...(undamped !== undefined ? { undamped } : {}),
      ...(mics.length ? { mics } : {}),
      zones,
    },
    files: [...files],
  };
}

// ---- EXS (sampler instruments) ----

/**
 * Finds an EXS instrument's samples where they are now. Each sample names the folder it was in on the
 * machine the instrument was made on (".../Sampler Instruments/Piano/samples/layer01"): the
 * folder's last parts are looked for beside the instrument and in the folders above it, the most of
 * them first ("Piano/samples/layer01", then "samples/layer01", then "layer01"), then the instrument's
 * own folder. Each old folder is found once.
 */
function exsSampleFinder(exsFile: string): (s: ExsSample) => string | null {
  const own = dirname(resolve(exsFile));
  const ancestors: string[] = [];
  for (let d = own; ; d = dirname(d)) {
    ancestors.push(d);
    if (dirname(d) === d) break;
  }
  const found = new Map<string, string>();
  return (s) => {
    // an old Mac's path is "Macintosh HD:Users:…"; Windows' "C:\Samples\…"
    const path = /[\\/]/.test(s.folder) ? s.folder.replace(/\\/g, '/') : s.folder.replace(/:/g, '/');
    const parts = path.split('/').filter((p) => p && p !== '.' && !/^[a-z]:$/i.test(p));
    const key = parts.join('/');
    const known = found.get(key);
    if (known && existsSync(join(known, s.file))) return join(known, s.file);
    for (let n = parts.length; n >= 1; n--) {
      const tail = parts.slice(parts.length - n);
      for (const a of ancestors) {
        const p = join(a, ...tail, s.file);
        if (existsSync(p)) {
          found.set(key, dirname(p));
          return p;
        }
      }
    }
    const beside = join(own, s.file);
    return existsSync(beside) ? beside : null;
  };
}

/** What players start a controller at, 0 to 127 (volume, pan and expression have their MIDI defaults). */
const CC_REST: Record<number, number> = { 7: 100, 10: 64, 11: 127 };

/**
 * Whether a group plays with the controls where they start: one a controller chooses plays if the
 * controller's starting value is in its range (a piano's notes for the sustain pedal up, not down).
 * Groups a key switch, an articulation or anything else chooses all play.
 */
function exsGroupPlays(g: ExsGroup | undefined): boolean {
  if (g?.select.type !== 3) return true;
  const at = CC_REST[g.select.number] ?? 0;
  return at >= g.select.lo && at <= g.select.hi;
}

/**
 * An EXS instrument as a HO[LO] instrument: its zones as the controls start them (groups a controller
 * chooses, as it starts), their keys, velocities, tuning, level and loop, its release-triggered groups'
 * zones as release samples, and its exclusive groups as choke groups. A zone that doesn't follow the key
 * plays as recorded on each of its keys. Zones whose sample can't be found, isn't WAV, FLAC, OGG or MP3,
 * or plays backwards are left out (and counted in `skipped`).
 */
export function instrumentFromExs(file: string): {
  inst: PackInstrument;
  files: string[];
  /** Every sample it names that was found, played where its controls start or not. */
  referenced: string[];
  skipped: { missing: number; format: number; reverse: number };
} {
  const program = readExs(file);
  const find = exsSampleFinder(file);
  const where = new Map<number, string | null>();
  const skipped = { missing: 0, format: 0, reverse: 0 };
  const files = new Set<string>();
  const referenced = new Set<string>();
  const zones: Zone[] = [];
  const familyOf: number[] = [];
  let struck = 0;
  let oneShots = 0;
  let untracked = 0;
  for (const z of program.zones) {
    const g = z.group >= 0 ? program.groups[z.group] : undefined;
    const sample = program.samples[z.sample];
    if (!sample) continue;
    if (!where.has(z.sample)) where.set(z.sample, find(sample));
    const path = where.get(z.sample);
    if (path) referenced.add(path);
    if (!exsGroupPlays(g)) continue;
    if (z.reverse) {
      skipped.reverse++;
      continue;
    }
    if (!path) {
      skipped.missing++;
      continue;
    }
    if (!AUDIO.has(extname(path).toLowerCase())) {
      skipped.format++;
      continue;
    }
    const velLo = Math.max(1, z.velocityOn ? z.velLo : 1, g ? g.velLo : 1);
    const velHi = Math.min(127, z.velocityOn ? z.velHi : 127, g ? g.velHi || 127 : 127);
    if (velHi < velLo) continue;
    files.add(path);
    const info = audioInfo(path);
    const release = g?.release === true;
    if (!release) {
      struck++;
      if (z.oneShot) oneShots++;
      if (!z.pitch) untracked++;
    }
    const lo = Math.min(z.keyLo, z.keyHi);
    const hi = Math.max(z.keyLo, z.keyHi);
    const end = z.end > z.start && z.end <= info.frames ? z.end : info.frames;
    const pan = clamp((z.pan + (g?.pan ?? 0)) / 64, -1, 1);
    const zone: Zone = {
      file: path,
      root: z.key - z.coarse - z.fine / 100,
      lo,
      hi,
      lovel: velLo,
      hivel: velHi,
      gain: z.volume + (g?.volume ?? 0),
      start: Math.min(z.start, Math.max(0, end - 1)),
      end,
      loopStart: z.loopOn && z.loopEnd > z.loopStart ? z.loopStart : 0,
      loopEnd: z.loopOn && z.loopEnd > z.loopStart ? Math.min(z.loopEnd, end) : 0,
      rate: info.rate,
      rr: 1,
      ...(release ? { trigger: 'release' as const } : {}),
      ...(g?.exclusive ? { group: g.exclusive, offBy: g.exclusive } : {}),
      ...(pan ? { pan } : {}),
    };
    // a zone that doesn't follow the key: each of its keys plays it as recorded
    const spread = z.pitch ? [zone] : range(lo, hi).map((k) => ({ ...zone, root: k, lo: k, hi: k }));
    for (const s of spread) {
      zones.push(s);
      familyOf.push(z.group);
    }
  }
  // round robins: zones on the same keys and velocities take turns, numbered in their order
  const turns = new Map<string, number>();
  for (const z of zones) {
    const slot = `${z.trigger ?? ''}:${z.lo}:${z.hi}:${z.lovel}:${z.hivel}`;
    const n = (turns.get(slot) ?? 0) + 1;
    turns.set(slot, n);
    z.rr = n;
  }
  numberReleaseParts(zones, (_, i) => familyOf[i] ?? -1);
  const name = basename(file, extname(file));
  // a drum kit plays its hits through as recorded (every zone one-shot, none following the key)
  const kit = struck > 0 && oneShots === struck && untracked === struck;
  const oneShot = struck > 0 && oneShots === struck;
  const undamped = !kit && !oneShot ? undampedFrom(zones) : undefined;
  return {
    inst: {
      name: slug(name),
      title: name.replace(/[_-]+/g, ' ').trim(),
      category: 'Imported',
      pitched: !kit,
      release: 0.3,
      attack: 0.002,
      oneShot,
      velocityRange: zones.some((z) => !z.trigger && z.lovel > 1) ? 12 : 20,
      ...(undamped !== undefined ? { undamped } : {}),
      zones,
    },
    files: [...files],
    referenced: [...referenced],
    skipped,
  };
}

const range = (lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

// ---- the words in sample names ----

/**
 * A name's words: split at spaces and _ - . ( ) [ ] + , &, and between a lower-case letter and a
 * capital ("KickIn", "SnareTop").
 */
function words(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[\s_\-.()[\]+,&]+/)
    .filter(Boolean);
}

const LAYER = /^(v|vl|vel|velo|velocity|layer|lyr|dyn)(\d+)$/;
const RR = /^(rr|rnd|alt|take|tk|var|seq|hit)(\d+)$/;
const NOTE = /^[a-g][#b]?-?\d$/i;
const DYN: Record<string, number> = {
  ppp: 1,
  pp: 2,
  p: 3,
  mp: 4,
  mf: 5,
  f: 6,
  ff: 7,
  fff: 8,
  ghost: 1,
  soft: 3,
  light: 3,
  medium: 5,
  med: 5,
  hard: 7,
  loud: 7,
  accent: 8,
};

/** Drum pieces by the words that name them, in the order a name with two is read ("ride bell", "crash ride"). */
const PIECES: [RegExp, string][] = [
  [/^(hat|hats|hihat|hihats|hh|chh|ohh|phh|hhc|hho|hhp)$/, 'hat'],
  [/^rides?$/, 'ride'],
  [/^(china|chinas|chinese)$/, 'china'],
  [/^splash(es)?$/, 'splash'],
  [/^crash(es)?$/, 'crash'],
  [/^stacks?$/, 'stack'],
  [/^(cymbal|cymbals|cym|cyms)$/, 'cymbal'],
  [/^(kick|kicks|kik|kck|bd|bassdrum|kickdrum)$/, 'kick'],
  [/^(snare|snares|snr|sn|sd)$/, 'snare'],
  [/^(tom|toms|tomtom|floortom|racktom)$/, 'tom'],
  [/^cowbells?$/, 'cowbell'],
  [/^(tamb|tambo|tambourine)$/, 'tambourine'],
  [/^(clap|claps|handclap)$/, 'clap'],
  [/^(shaker|shakers|maraca|maracas)$/, 'shaker'],
  [/^claves?$/, 'claves'],
  [/^(block|woodblock)$/, 'block'],
  [/^congas?$/, 'conga'],
  [/^bongos?$/, 'bongo'],
  [/^triangle$/, 'triangle'],
  [/^gongs?$/, 'gong'],
];

/** The kind of drum piece some words name, or null. */
function pieceKind(ws: readonly string[]): string | null {
  for (const [re, kind] of PIECES) if (ws.some((w) => re.test(w))) return kind;
  if (ws.includes('bass') && ws.includes('drum')) return 'kick';
  if (ws.includes('floor') || ws.includes('rack')) return 'tom';
  return null;
}

/** Folders of a family of pieces, whose files name the piece ("Toms/Tom 1_v1.wav"). */
const CATEGORIES = new Set(['toms', 'cymbals', 'cyms', 'hats', 'hihats', 'kicks', 'snares', 'crashes', 'rides']);

/** Words that say which stroke or part of a piece (they make a piece of their own, not a microphone). */
const STROKES = new Set(
  (
    'closed clsd cls tight tip shank pedal foot ped chick chik stomp open opn half semi loose quarter rim ' +
    'rimshot rimclick side sidestick stick cross xstick crossstick edge bell bow center centre ctr choke ' +
    'choked mute muted flam roll buzz drag swirl brush brushes mallet mallets rod rods hot hand hands press ' +
    'sizzle hi high mid middle low lo floor rack off on'
  ).split(' '),
);

/** Microphone words: each the microphone it names (direct and close are one). */
const MIC_WORDS: Record<string, string> = {
  close: 'close',
  direct: 'close',
  dir: 'close',
  di: 'close',
  top: 'top',
  bottom: 'bottom',
  bot: 'bottom',
  btm: 'bottom',
  in: 'in',
  out: 'out',
  sub: 'sub',
  subkick: 'sub',
  oh: 'overheads',
  ohs: 'overheads',
  overhead: 'overheads',
  overheads: 'overheads',
  room: 'room',
  rooms: 'room',
  amb: 'ambient',
  ambient: 'ambient',
  ambience: 'ambient',
  far: 'far',
  near: 'near',
};
/** The microphones, in the order a mixer lays them out (close ones first, the room last). */
const MIC_ORDER = ['close', 'top', 'bottom', 'in', 'out', 'sub', 'overheads', 'room', 'near', 'far', 'ambient'];
/** Microphones that hear the whole kit (named alone; a close one is named with its drum when it has one). */
const KIT_MICS = new Set(['overheads', 'room', 'near', 'far', 'ambient']);
const SIDES: Record<string, -1 | 1> = { l: -1, left: -1, r: 1, right: 1 };
/** Words a microphone folder may have besides the microphone ("OH L", "Room Mono", "Close Mics"). */
const MIC_EXTRA = new Set(['mic', 'mics', 'mono', 'stereo', 'pair', 'l', 'r', 'left', 'right']);

/** Whether a folder's words name a microphone ("OH", "Room Far", "Overheads L"). */
function isMicName(ws: readonly string[]): boolean {
  return (
    ws.some((w) => MIC_WORDS[w] !== undefined) &&
    ws.every((w) => MIC_WORDS[w] !== undefined || MIC_EXTRA.has(w) || /^\d+$/.test(w))
  );
}

// ---- folders of samples named by note ----

interface Named {
  note: number | null;
  layer: number;
  rr: number;
  /** Its other words, lower case (numbers among them as they stand). */
  rest: string[];
}

function parseName(file: string): Named {
  let note: number | null = null;
  let layer = 0;
  let rr = 1;
  const rest: string[] = [];
  for (const t of words(basename(file, extname(file)))) {
    const lower = t.toLowerCase();
    const l = LAYER.exec(lower);
    const r = RR.exec(lower);
    if (note === null && NOTE.test(t)) note = noteNumber(t);
    else if (l) layer = Number(l[2]);
    else if (r) rr = Number(r[2]);
    else if (DYN[lower] !== undefined) layer = DYN[lower] ?? 0;
    else rest.push(lower);
  }
  return { note, layer, rr, rest };
}

/**
 * Notes named by bare number ("Keys 060.wav"): read so only when the folder's files differ in that one
 * number and nothing else, the folder isn't a drum's (a kit's numbers are its velocities and takes),
 * and the numbers aren't a count (01, 02, 03… are takes). Returns each file's note, or null.
 */
function numberedNotes(dir: string, parsed: readonly Named[]): number[] | null {
  const first = parsed[0];
  if (!first || parsed.length < 2 || parsed.some((p) => p.note !== null)) return null;
  if (pieceKind(words(basename(dir)).map((w) => w.toLowerCase())) || parsed.some((p) => pieceKind(p.rest))) return null;
  const n = first.rest.length;
  if (parsed.some((p) => p.rest.length !== n)) return null;
  for (let at = 0; at < n; at++) {
    if (!parsed.every((p) => /^\d{2,3}$/.test(p.rest[at] ?? '') && Number(p.rest[at]) <= 127)) continue;
    if (!parsed.every((p) => p.rest.every((t, i) => i === at || t === first.rest[i]))) continue;
    const values = [...new Set(parsed.map((p) => Number(p.rest[at])))].sort((a, b) => a - b);
    const lowest = values[0] ?? 0;
    if (values.length < 2 || (lowest <= 1 && values.every((v, i) => v === lowest + i))) continue;
    return parsed.map((p) => Number(p.rest[at]));
  }
  return null;
}

/** One instrument from a folder of samples: pitched if the files are named by note, else a kit. */
export function instrumentFromFolder(
  dir: string,
  files: string[],
  opts: { log?: (line: string) => void } = {},
): PackInstrument {
  const named = files.map(parseName);
  const numbered = numberedNotes(dir, named);
  const parsed = files.map((f, i) => {
    const p = named[i] as Named;
    return { file: f, ...p, note: p.note ?? numbered?.[i] ?? null, info: audioInfo(f) };
  });
  const pitched = parsed.filter((p) => p.note !== null).length >= Math.max(2, parsed.length * 0.6);
  if (!pitched) return instrumentFromKit(dir, files, { layout: 'flat', ...opts });
  const zones: Zone[] = [];
  const layers = [...new Set(parsed.map((p) => p.layer))].sort((a, b) => a - b);
  const vel = (l: number) => evenVelocities(layers.indexOf(l), layers.length);
  for (const l of layers) {
    const here = parsed.filter((p) => p.layer === l && p.note !== null).sort((a, b) => (a.note ?? 0) - (b.note ?? 0));
    const notes = [...new Set(here.map((p) => p.note as number))];
    for (const p of here) {
      const i = notes.indexOf(p.note as number);
      const prev = notes[i - 1];
      const next = notes[i + 1];
      const [lovel, hivel] = vel(l);
      zones.push({
        file: p.file,
        root: p.note as number,
        lo: prev === undefined ? 0 : Math.floor((prev + (p.note as number)) / 2) + 1,
        hi: next === undefined ? 127 : Math.floor(((p.note as number) + next) / 2),
        lovel,
        hivel,
        gain: 0,
        start: 0,
        end: p.info.frames,
        loopStart: 0,
        loopEnd: 0,
        rate: p.info.rate,
        rr: p.rr,
      });
    }
  }
  const name = basename(dir);
  return {
    name: slug(name),
    title: name.replace(/[_-]+/g, ' ').trim(),
    category: 'Imported',
    pitched: true,
    release: 0.4,
    attack: 0.002,
    oneShot: false,
    velocityRange: zones.some((z) => z.lovel > 1) ? 12 : 20,
    zones,
  };
}

/** Layer i of n spread evenly over velocities 1 to 127 (for layers that can't be measured). */
function evenVelocities(i: number, n: number): [number, number] {
  if (n <= 1) return [1, 127];
  return [i === 0 ? 1 : Math.floor((i * 126) / n) + 1, i === n - 1 ? 127 : Math.floor(((i + 1) * 126) / n)];
}

// ---- drum kits ----

/** A microphone a sample was recorded with: its id, its name, and its side when it's one of a pair. */
interface MicName {
  id: string;
  name: string;
  pan: number;
}

/** One sample of a kit, read from its folders and its name. */
interface KitSample {
  file: string;
  /** Its piece: the key it's grouped by, its name on its pad, and the words that say what it is. */
  piece: string;
  title: string;
  words: string[];
  /** Whether a folder named the piece (then its name's other words may name its microphone). */
  pieceFolder: boolean;
  /** The microphone words in its folders and its name, and the side when it's one of a pair. */
  micParts: MicName[];
  side: number;
  /** Its name's words that are none of a piece's, a microphone's, a layer's or a take's (lower case). */
  others: string[];
  /** Its name's words that say which hit of its piece it is (layer, take, numbers, others), lower case. */
  hitWords: string[];
}

const title = (s: string) => s.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A microphone's part of a name: a known word as that microphone, any other as it stands. */
function micPart(word: string): MicName {
  const known = MIC_WORDS[word.toLowerCase()];
  return known ? { id: known, name: capital(known), pan: 0 } : { id: slug(word), name: word, pan: 0 };
}

/**
 * What a kit's sample is, from its folders under the kit and its name. A folder naming a drum is its
 * piece (the deepest one: "Toms/Tom 1"), with any stroke the name adds ("Hi-Hat/HH_Open_v1"); else the
 * name's own words are ("Kick_OH_v1" is the kick). Microphone folders and words are its microphone.
 */
function kitSample(root: string, file: string, layout: KitLayout): KitSample {
  const segs = relative(root, dirname(file))
    .split(sep)
    .filter((s) => s && s !== '.');
  let pieceSegs: string[] = [];
  let folderKind: string | null = null;
  let category = false;
  const micParts: MicName[] = [];
  let side = 0;
  segs.forEach((seg, i) => {
    const ws = words(seg).map((w) => w.toLowerCase());
    const kind = pieceKind(ws);
    if (kind) {
      pieceSegs = [seg];
      folderKind = kind;
      category = kind === 'cymbal' || ws.some((w) => CATEGORIES.has(w));
    } else if (ws.length && ws.every((w) => STROKES.has(w))) {
      pieceSegs.push(seg);
    } else if (isMicName(ws)) {
      for (const w of ws) {
        if (SIDES[w] !== undefined) side = SIDES[w] ?? 0;
        else if (!MIC_EXTRA.has(w)) micParts.push(micPart(w));
      }
    } else if (i === 0 && layout === 'pieces' && !pieceSegs.length) {
      pieceSegs = [seg];
    } else {
      // any other folder below a piece is a microphone of its own ("SM57", "Trash")
      micParts.push({ id: slug(seg), name: title(seg), pan: 0 });
    }
  });

  const tokens = words(basename(file, extname(file)));
  const hasMic = micParts.length > 0 || tokens.some((t) => MIC_WORDS[t.toLowerCase()] !== undefined);
  // the name's words that name a piece, in order (and their lower-case words), and its strokes
  const nameParts: string[] = [];
  const nameWords: string[] = [];
  const strokes: string[] = [];
  const others: string[] = [];
  const hitWords: string[] = [];
  let numbered = false;
  let afterTom = false;
  for (const t of tokens) {
    const lower = t.toLowerCase();
    const glued = /^([a-z]+?)(\d+)$/.exec(lower);
    const gluedKind = glued ? pieceKind([glued[1] as string]) : null;
    // a tom's own number ("Tom 1", unpadded: "Tom 01" is a take)
    const tomNumber = afterTom && /^[1-9]\d?$/.test(lower);
    if (MIC_WORDS[lower] !== undefined) micParts.push(micPart(lower));
    else if (hasMic && SIDES[lower] !== undefined) side = SIDES[lower] ?? 0;
    else if (LAYER.test(lower) || RR.test(lower) || DYN[lower] !== undefined) hitWords.push(lower);
    else if (/^\d+$/.test(lower) && !tomNumber) hitWords.push(lower);
    else if (glued && gluedKind) {
      // "Tom1", "Crash18": the piece and its number
      nameParts.push(`${t.slice(0, (glued[1] as string).length)} ${glued[2]}`);
      nameWords.push(glued[1] as string, glued[2] as string);
      numbered = true;
    } else if (tomNumber || pieceKind([lower])) {
      nameParts.push(t);
      nameWords.push(lower);
      numbered ||= tomNumber;
    } else if (STROKES.has(lower)) {
      nameParts.push(t);
      nameWords.push(lower);
      strokes.push(lower);
    } else {
      nameParts.push(t);
      nameWords.push(lower);
      others.push(lower);
      hitWords.push(lower);
    }
    afterTom = pieceKind([lower]) === 'tom' || lower === 'floor' || lower === 'rack';
  }
  // the folder names the piece, unless it's a family's folder and the name says which ("Cymbals/Crash_v1",
  // "Toms/Tom1_v1"), or the name numbers one of its kind ("Tom/Tom 2_v1"), or the folder names no drum
  const nameKind = pieceKind(nameWords);
  const byFolder =
    pieceSegs.length > 0 && !(nameKind && (folderKind === null || category || (nameKind === folderKind && numbered)));
  let pieceTitle: string;
  let ws: string[];
  if (byFolder) {
    const folderWords = pieceSegs.flatMap((s) => words(s).map((w) => w.toLowerCase()));
    const extra = strokes.filter((w) => !folderWords.includes(w));
    pieceTitle = [...pieceSegs.map(title), ...extra.map(capital)].join(' ');
    ws = [...folderWords, ...extra];
  } else {
    pieceTitle = nameParts.join(' ');
    ws = nameWords;
  }
  if (!pieceTitle) {
    // nothing in the name says what it is: the folder it's in does ("Snare/01.wav")
    pieceTitle = title(basename(dirname(file)));
    ws = words(pieceTitle).map((w) => w.toLowerCase());
  }
  return {
    file,
    piece: ws.join(' '),
    title: pieceTitle,
    words: ws,
    pieceFolder: byFolder,
    micParts,
    side,
    others,
    hitWords,
  };
}

/** One hit of a piece: its file on each microphone, what its name says of it, and how it measures. */
interface Hit {
  key: string;
  files: Map<string, string>;
  layer: number | null;
  take: number | null;
  numbers: number[];
  measured: Measured | null;
  layerId: number;
  rr: number;
}

interface Measured {
  /** Its microphones summed as they're heard at their starting levels: loudness and peak (dB), from its onset. */
  level: number;
  peak: number;
  /** The frame its samples start from (just before the onset), at `rate`. */
  start: number;
  rate: number;
}

interface Piece {
  key: string;
  title: string;
  words: string[];
  kind: string | null;
  hits: Hit[];
  /** Its layers, soft to loud as named (measured ones are placed by their loudness). */
  layers: number[];
  measured: boolean;
  keys: number[];
}

type KitLayout = 'pieces' | 'mics' | 'flat';

/** Takes of one velocity closer than this (dB) are round robins of one layer, when nothing names them. */
const TAKE_DB = 1.5;

/** A mono microphone's gains into left and right at a pan (-1 to 1): constant power, unity in the center. */
function panGains(pan: number): [number, number] {
  const theta = ((clamp(pan, -1, 1) + 1) * Math.PI) / 4;
  return [Math.cos(theta) * Math.SQRT2, Math.sin(theta) * Math.SQRT2];
}

function decodeFile(path: string): DecodedInput | null {
  if (!DECODABLE.has(extname(path).toLowerCase())) return null;
  try {
    return decodeInput(new Uint8Array(readFileSync(path)));
  } catch {
    return null;
  }
}

/** A hit measured as it sounds: its microphones summed, each at 0 dB and its pan. */
function measureHit(files: Map<string, string>, pans: Map<string, number>): Measured | null {
  const decoded: [DecodedInput, number][] = [];
  for (const [mic, file] of files) {
    const d = decodeFile(file);
    if (!d?.channels.length) return null;
    decoded.push([d, pans.get(mic) ?? 0]);
  }
  const first = decoded[0]?.[0];
  if (!first) return null;
  const length = Math.max(...decoded.map(([d]) => d.channels[0]?.length ?? 0));
  const l = new Float64Array(length);
  const r = new Float64Array(length);
  for (const [d, pan] of decoded) {
    const a = d.channels[0] as Float32Array;
    const b = d.channels[1];
    const [gl, gr] = b ? [1, 1] : panGains(pan);
    for (let i = 0; i < a.length; i++) {
      l[i] = (l[i] as number) + (a[i] as number) * gl;
      r[i] = (r[i] as number) + ((b ?? a)[i] as number) * gr;
    }
  }
  const ch = [l, r];
  const at = onset(ch, 40);
  const level = loudness(ch, first.rate, at, 0.4);
  // silence (or as good as) can't be placed by its loudness
  if (!(level > -100)) return null;
  return { level, peak: peakDb(ch), start: Math.max(0, at - Math.round(0.0015 * first.rate)), rate: first.rate };
}

/** A tom's place from high to low: words first (high, mid, low, floor), then its number (an index, or inches). */
function tomOrder(ws: readonly string[]): [number, number] {
  const tier = ws.some((w) => w === 'floor')
    ? 3
    : ws.some((w) => w === 'low' || w === 'lo')
      ? 2
      : ws.some((w) => w === 'mid' || w === 'middle')
        ? 1
        : ws.some((w) => w === 'hi' || w === 'high' || w === 'rack')
          ? 0
          : 1;
  const n = ws.map(Number).find((x) => Number.isFinite(x) && x > 0);
  return [tier, n ?? 0];
}

/** The General MIDI keys a piece wants, the first free one taken (a second crash goes to 57). */
function wantedKeys(kind: string | null, ws: readonly string[]): number[] {
  const has = (...w: string[]) => w.some((x) => ws.includes(x));
  switch (kind) {
    case 'kick':
      return [36, 35];
    case 'snare':
      if (has('rim', 'rimshot')) return [40];
      if (has('side', 'sidestick', 'stick', 'cross', 'xstick', 'crossstick', 'rimclick')) return [37];
      if (has('edge')) return [39];
      if (has('flam', 'roll', 'buzz', 'drag', 'swirl', 'off', 'brush', 'brushes', 'choke', 'mute', 'muted')) return [];
      return [38];
    case 'hat':
      if (has('pedal', 'foot', 'ped', 'chick', 'chik', 'stomp', 'phh', 'hhp')) return [44];
      if (has('half', 'semi', 'quarter')) return [26];
      if (has('loose')) return [22];
      if (has('open', 'opn', 'ohh', 'hho')) return [46];
      if (has('bell', 'splash', 'sizzle', 'choke')) return [];
      return [42];
    case 'ride':
      if (has('bell')) return [53];
      if (has('edge', 'crash')) return [59];
      return [51, 59];
    case 'crash':
    case 'cymbal':
      return has('bell', 'choke', 'choked', 'mute', 'muted') ? [] : [49, 57];
    case 'china':
      return [52];
    case 'splash':
      return [55];
    case 'cowbell':
      return [56];
    case 'tambourine':
      return [54];
    case 'clap':
      return [39];
    case 'shaker':
      return [70, 82];
    case 'claves':
      return [75];
    case 'block':
      return [76, 77];
    case 'conga':
      return [63, 64, 62];
    case 'bongo':
      return [60, 61];
    case 'triangle':
      return [81, 80];
    default:
      return [];
  }
}

/** The order pieces claim their keys in (the kit's core first). */
const KIND_ORDER = ['kick', 'snare', 'hat', 'crash', 'ride', 'china', 'splash', 'cymbal'];
/** General MIDI's toms, high to low. */
const TOM_KEYS = [50, 48, 47, 45, 43, 41];
/** The studio's drum pads for General MIDI, in rows of four, the top row first (apps/web/src/ui/pads.ts). */
const GM_PADS = [49, 51, 46, 42, 50, 47, 45, 43, 39, 37, 38, 36, 56, 54, 70, 75];
/** Hi-hat strokes the closed hat (and the pedal) cuts off. */
const HAT_OPEN = new Set(['open', 'opn', 'ohh', 'hho', 'half', 'semi', 'quarter', 'loose']);

/**
 * A drum kit from a folder: the samples grouped into pieces (by the piece folders, else by their names
 * without their velocity, take and microphone words), each piece on its General MIDI key with its
 * velocity layers placed by their measured loudness and its takes as round robins. Where the samples
 * are on several microphones (folders, or microphone words in their names), each hit's microphones
 * sound together, each at a level of its own.
 *
 * Its levels follow HO[LO] Packs' kits (tools/kit.mjs): one velocity range for the kit (28 to 44 dB,
 * as wide as its kick, snare and toms need), the snare at -19 dB loudness at velocity 127 and peaking
 * at -2 dB at most, no piece over full scale, and otherwise each piece as loud as it was recorded.
 */
export function instrumentFromKit(
  root: string,
  files: string[],
  opts: { layout?: KitLayout; log?: (line: string) => void } = {},
): PackInstrument {
  const layout = opts.layout ?? 'pieces';
  const samples = files.map((f) => kitSample(root, f, layout));

  // pieces, and in a piece folder the name's other words that differ between its files: microphones
  const byPiece = new Map<string, KitSample[]>();
  for (const s of samples) byPiece.set(s.piece, [...(byPiece.get(s.piece) ?? []), s]);
  const micOf = new Map<KitSample, MicName | null>();
  for (const list of byPiece.values()) {
    const every = (w: string) => list.every((s) => s.others.includes(w));
    for (const s of list) {
      const parts = [...s.micParts];
      if (s.pieceFolder)
        for (const w of s.others) if (w.length > 1 && !/^\d+$/.test(w) && !every(w)) parts.push(micPart(w));
      const unique = parts.filter((p, i) => parts.findIndex((q) => q.id === p.id) === i);
      if (!unique.length) {
        micOf.set(s, null);
        continue;
      }
      const sideId = s.side < 0 ? '-l' : s.side > 0 ? '-r' : '';
      const sideName = s.side < 0 ? ' L' : s.side > 0 ? ' R' : '';
      micOf.set(s, {
        id: unique.map((p) => p.id).join('-') + sideId,
        name: capital(unique.map((p, i) => (i ? p.name.toLowerCase() : p.name)).join(' ')) + sideName,
        pan: s.side,
      });
    }
  }

  // the hits: a piece's samples whose names are the same but for their microphone words
  const mics = new Map<string, MicName>();
  const pieces: Piece[] = [];
  for (const [key, list] of byPiece) {
    const hits = new Map<string, Hit>();
    for (const s of list) {
      const mic = micOf.get(s) ?? null;
      const micWords = new Set(s.pieceFolder ? (mic?.id.split('-') ?? []) : []);
      const hw = s.hitWords.filter((w) => !micWords.has(w));
      const k = hw.join(' ');
      let hit = hits.get(k);
      if (!hit) {
        let layer: number | null = null;
        let take: number | null = null;
        const numbers: number[] = [];
        for (const w of hw) {
          const l = LAYER.exec(w);
          const r = RR.exec(w);
          if (l) layer = Number(l[2]);
          else if (r) take = Number(r[2]);
          else if (DYN[w] !== undefined) layer = DYN[w] ?? null;
          else if (/^\d+$/.test(w)) numbers.push(Number(w));
        }
        hit = { key: k, files: new Map(), layer, take, numbers, measured: null, layerId: 0, rr: 1 };
        hits.set(k, hit);
      }
      const id = mic?.id ?? '';
      if (mic) mics.set(mic.id, mic);
      if (!hit.files.has(id)) hit.files.set(id, s.file);
    }
    const first = list[0] as KitSample;
    pieces.push({
      key,
      title: first.title,
      words: first.words,
      kind: pieceKind(first.words),
      hits: [...hits.values()].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true })),
      layers: [],
      measured: false,
      keys: [],
    });
  }
  pieces.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));

  // measure every hit (each hit's microphones summed, decoded one hit at a time)
  const pans = new Map([...mics.values()].map((m) => [m.id, m.pan]));
  for (const p of pieces) {
    for (const h of p.hits) h.measured = measureHit(h.files, pans);
    p.measured = p.hits.every((h) => h.measured);
    opts.log?.(`${p.title}: ${p.hits.length} hit(s)${p.measured ? ' measured' : ', placed by their names'}`);
  }

  // layers and takes: as the names say (a bare number is the take beside a named layer, the layer
  // beside a named take, and of two numbers the first is the layer), else hits of one loudness are
  // takes of one layer
  const place = (h: Hit, layer: number, take: number) => {
    h.layerId = layer;
    h.rr = take;
  };
  for (const p of pieces) {
    const hs = p.hits;
    if (hs.some((h) => h.layer !== null)) {
      for (const h of hs) place(h, h.layer ?? 0, h.take ?? h.numbers[0] ?? 0);
    } else if (hs.some((h) => h.take !== null)) {
      for (const h of hs) place(h, h.numbers[0] ?? 0, h.take ?? 0);
    } else if (hs.every((h) => h.numbers.length >= 2)) {
      for (const h of hs) place(h, h.numbers[0] ?? 0, h.numbers[1] ?? 0);
    } else if (p.measured) {
      const sorted = [...hs].sort((a, b) => (a.measured?.level ?? 0) - (b.measured?.level ?? 0));
      let layer = 0;
      let from = sorted[0]?.measured?.level ?? 0;
      for (const h of sorted) {
        const level = h.measured?.level ?? 0;
        if (level - from > TAKE_DB) {
          layer++;
          from = level;
        }
        place(h, layer, h.numbers[0] ?? 0);
      }
    } else {
      hs.forEach((h, i) => {
        place(h, h.numbers[0] ?? i, 0);
      });
    }
    p.layers = [...new Set(hs.map((h) => h.layerId))].sort((a, b) => a - b);
    // round robins numbered from 1 in each layer, in the order their names give
    for (const l of p.layers) {
      const takes = hs
        .filter((h) => h.layerId === l)
        .sort((a, b) => a.rr - b.rr || a.key.localeCompare(b.key, undefined, { numeric: true }));
      takes.forEach((h, i) => {
        h.rr = i + 1;
      });
    }
  }

  // the kit's levels (as HO[LO] Packs' tools/kit.mjs sets them)
  const levelsOf = (p: Piece) =>
    p.layers.map((l) => {
      const of = p.hits.filter((h) => h.layerId === l);
      return of.reduce((s, h) => s + (h.measured?.level ?? 0), 0) / of.length;
    });
  const measured = pieces.filter((p) => p.measured);
  const mainSnare = (p: Piece) => p.kind === 'snare' && wantedKeys('snare', p.words)[0] === 38;
  const leads = measured.filter((p) => p.kind === 'kick' || p.kind === 'tom' || mainSnare(p));
  const needs = (leads.length ? leads : measured).map((p) => spreadLayers(levelsOf(p)).need);
  const range = measured.length ? round(Math.min(44, Math.max(28, ...needs)), 1) : 0;
  const target = new Map<Piece, number>();
  let offset = 0;
  if (measured.length) {
    const refs = new Map(measured.map((p) => [p, spreadLayers(levelsOf(p), { range }).ref]));
    // the snare sets the kit's level (else the kick, else the first piece), the rest keep their balance to it
    const anchor =
      measured.find(mainSnare) ??
      measured.find((p) => p.kind === 'snare') ??
      measured.find((p) => p.kind === 'kick') ??
      (measured[0] as Piece);
    const master = -19 - (refs.get(anchor) as number);
    const peakAtTop = (p: Piece, t: number) => {
      const spread = spreadLayers(levelsOf(p), { range, target: t });
      let peak = Number.NEGATIVE_INFINITY;
      p.layers.forEach((l, j) => {
        const v = spread.layers[j];
        if (v?.hivel !== 127 || v.unreachable) return;
        for (const h of p.hits) if (h.layerId === l) peak = Math.max(peak, (h.measured?.peak ?? 0) + v.gain);
      });
      return peak;
    };
    // headroom: the kit comes down until its snare peaks at -2 dB at full velocity, and a piece that
    // would still peak over full scale comes down alone
    const shift = Math.min(0, -2 - peakAtTop(anchor, (refs.get(anchor) as number) + master));
    for (const p of measured) {
      const t = (refs.get(p) as number) + master + shift;
      target.set(p, t + Math.min(0, -peakAtTop(p, t)));
    }
    offset = master + shift;
  }

  // keys: the General MIDI key each piece's words want, toms spread over the six tom keys high to low
  const used = new Set<number>();
  const toms = pieces
    .filter((p) => p.kind === 'tom')
    .sort((a, b) => {
      const [ta, na] = tomOrder(a.words);
      const [tb, nb] = tomOrder(b.words);
      // a number of 6 or more is its size in inches (bigger is lower), a smaller one its place (1 is highest)
      return ta - tb || na - nb;
    });
  TOM_KEYS.forEach((k, j) => {
    // fewer toms than keys: each takes its share, high to low; six or more: one each, the rest below
    const p = toms.length >= TOM_KEYS.length ? toms[j] : toms[Math.floor((j * toms.length) / TOM_KEYS.length)];
    if (p) {
      p.keys.push(k);
      used.add(k);
    }
  });
  const rank = (p: Piece) => {
    const i = KIND_ORDER.indexOf(p.kind ?? '');
    return i < 0 ? KIND_ORDER.length : i;
  };
  for (const p of [...pieces].sort((a, b) => rank(a) - rank(b))) {
    if (p.keys.length) continue;
    const k = wantedKeys(p.kind, p.words).find((x) => !used.has(x));
    if (k !== undefined) {
      p.keys.push(k);
      used.add(k);
    }
  }
  // the rest from C1 up
  let spare = 36;
  for (const p of pieces) {
    if (p.keys.length) continue;
    while (used.has(spare)) spare++;
    p.keys.push(spare);
    used.add(spare);
  }

  // the zones: every key of a piece, every reachable layer, every take, every microphone
  const multi = mics.size >= 2;
  const zones: Zone[] = [];
  for (const p of pieces) {
    const t = target.get(p);
    const spread = t !== undefined ? spreadLayers(levelsOf(p), { range, target: t }) : null;
    const hat = p.kind === 'hat';
    const choked = hat && p.words.some((w) => HAT_OPEN.has(w));
    p.layers.forEach((l, j) => {
      const v = spread?.layers[j];
      if (v?.unreachable) return;
      const [lovel, hivel] = v ? [v.lovel, v.hivel] : evenVelocities(j, p.layers.length);
      // a piece that can't be measured (OGG, MP3) at its recorded level in the middle of the velocities,
      // as a measured piece of one layer is, moved with the kit
      const gain = round(v ? v.gain : offset + range / 2, 2);
      for (const h of p.hits) {
        if (h.layerId !== l) continue;
        for (const [mic, file] of h.files) {
          const info = audioInfo(file);
          const start = h.measured ? Math.round((h.measured.start * info.rate) / h.measured.rate) : 0;
          for (const key of p.keys)
            zones.push({
              file,
              root: key,
              lo: key,
              hi: key,
              lovel,
              hivel,
              gain,
              start: Math.min(start, Math.max(0, info.frames - 1)),
              end: info.frames,
              loopStart: 0,
              loopEnd: 0,
              rate: info.rate,
              rr: h.rr,
              ...(hat ? { group: 1 } : {}),
              ...(choked ? { offBy: 1 } : {}),
              ...(multi && mic ? { mic } : {}),
            });
        }
      }
    });
  }
  const micRank = (id: string) => {
    const i = MIC_ORDER.indexOf(id.split('-')[0] ?? '');
    return i < 0 ? MIC_ORDER.length : i;
  };
  zones.sort((a, b) => a.lo - b.lo || a.lovel - b.lovel || a.rr - b.rr || micRank(a.mic ?? '') - micRank(b.mic ?? ''));

  // the microphones, close ones first; one only a single kind of drum has is named with it ("Kick In")
  const kinds = (id: string) => new Set(pieces.filter((p) => p.hits.some((h) => h.files.has(id))).map((p) => p.kind));
  const KIND_TITLE: Record<string, string> = { kick: 'Kick', snare: 'Snare', hat: 'Hi-hat', tom: 'Tom' };
  const micList: SampleMic[] = multi
    ? [...mics.values()]
        .sort((a, b) => micRank(a.id) - micRank(b.id) || a.id.localeCompare(b.id))
        .map((m) => {
          const only = [...kinds(m.id)];
          const drum = only.length === 1 && !KIT_MICS.has(m.id.split('-')[0] ?? '') ? KIND_TITLE[only[0] ?? ''] : '';
          const name = drum && !m.name.toLowerCase().startsWith(drum.toLowerCase()) ? `${drum} ${m.name}` : m.name;
          return { id: m.id, name, ...(m.pan ? { pan: m.pan } : {}) };
        })
    : [];

  // the pads: every piece once, laid out as the studio lays out General MIDI's, the rest below
  const padRank = (key: number) => {
    const i = GM_PADS.indexOf(key);
    return i < 0 ? GM_PADS.length + 127 - key : i;
  };
  const pads = pieces
    .map((p) => ({ key: p.keys[0] as number, name: p.title || `Key ${p.keys[0]}` }))
    .sort((a, b) => padRank(a.key) - padRank(b.key));

  const name = basename(root);
  return {
    name: slug(name),
    title: name.replace(/[_-]+/g, ' ').trim(),
    category: 'Imported Kits',
    pitched: false,
    release: 0.08,
    attack: 0,
    oneShot: true,
    velocityRange: range || (zones.some((z) => z.lovel > 1) ? 12 : 20),
    // as the pinned kits play: a drum struck a fourth time lets its oldest ring go (a hit counts once,
    // on however many microphones), and a choke or that fade takes 35 ms
    polyphony: 96,
    notePolyphony: 3,
    offTime: 0.035,
    pads,
    ...(micList.length ? { mics: micList } : {}),
    zones,
  };
}

// ---- ZIP files ----

/**
 * Unpack a ZIP (stored or deflated entries, ZIP64 too) into a folder, refusing any path that would
 * escape it. It's read at offsets through a file descriptor (zip-read.ts), so an archive of many
 * gigabytes is never in memory; a deflated entry is inflated whole (a sample is never near that big), a
 * stored one copied a megabyte at a time.
 */
/**
 * A ZIP unpacked into `dest`. `onFile`: each file's path as unpacked and its sha256, worked out from the
 * bytes as they're written (the files needn't be read again for it).
 */
export function extractZip(zipPath: string, dest: string, onFile?: (path: string, sha: string) => void): void {
  const zip = openZip(zipPath);
  try {
    const root = resolve(dest);
    for (const entry of zipEntries(zip)) {
      const { name, method, flags, compressed, length, dataAt: data } = entry;
      if (name.endsWith('/') || name.startsWith('__MACOSX')) continue;
      const out = resolve(root, name.replace(/\\/g, '/'));
      if (!out.startsWith(root + sep)) throw new Error(`Refusing ${name}: it points outside the pack`);
      if (flags & 1) throw new Error(`${name} is encrypted: unpack the ZIP yourself and import the folder`);
      mkdirSync(dirname(out), { recursive: true });
      const hash = onFile ? createHash('sha256') : null;
      if (method === 0) {
        const to = openSync(out, 'w');
        try {
          for (let done = 0; done < compressed; ) {
            const chunk = zip.read(data + done, Math.min(1 << 20, compressed - done));
            writeSync(to, chunk);
            hash?.update(chunk);
            done += chunk.length;
          }
        } finally {
          closeSync(to);
        }
      } else if (method === 8) {
        const body = inflateRawSync(zip.read(data, compressed));
        if (body.length !== length) throw new Error(`Damaged ZIP file (${name})`);
        writeFileSync(out, body);
        hash?.update(body);
      } else throw new Error(`${name} uses a ZIP compression this importer doesn't read (method ${method})`);
      if (hash && onFile) onFile(out, hash.digest('hex'));
    }
  } finally {
    zip.close();
  }
}

// ---- the whole import ----

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 48) || 'pack'
  );
}

/** Your own packs' ids start with this: no pack HO[LO] pins does, so installing those never overwrites yours. */
export const PRIVATE_PREFIX = 'mine-';

/** A pack id of your own: "mine-" and the name's slug (never "mine-mine-"). */
export function privateId(name: string): string {
  const s = slug(name);
  return s.startsWith(PRIVATE_PREFIX) ? s : `${PRIVATE_PREFIX}${s}`;
}

/** What the command line says after it imports a pack of your own. */
export const PRIVATE_AUDIO_NOTE =
  'Your own packs stay in your data folder. But bouncing or recording one into a song makes ordinary ' +
  "audio files, and sending that song back to an experience puts its audio in the experience's " +
  'repository (the <piece>.audio/ folder beside its session).';

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === '__MACOSX') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/**
 * The kits in a folder: each folder with a folder for two drum pieces or more (Kick, Snare, Hi-Hat
 * Closed…), or with a folder for two microphones or more and the pieces named in its files (OH/Kick_v1,
 * Room/Kick_v1). A folder is one kit with everything under it.
 */
function kitRoots(source: string, files: readonly string[]): { dir: string; layout: KitLayout }[] {
  const subs = new Map<string, Set<string>>();
  for (const f of files) {
    for (let d = dirname(f); d.startsWith(source + sep); d = dirname(d)) {
      const up = dirname(d);
      const s = subs.get(up) ?? new Set<string>();
      s.add(basename(d));
      subs.set(up, s);
    }
  }
  const roots: { dir: string; layout: KitLayout }[] = [];
  for (const dir of [...subs.keys()].sort((a, b) => a.length - b.length)) {
    if (roots.some((r) => dir.startsWith(r.dir + sep))) continue;
    const names = [...(subs.get(dir) ?? [])].map((n) => words(n).map((w) => w.toLowerCase()));
    if (names.filter((ws) => pieceKind(ws) !== null).length >= 2) {
      roots.push({ dir, layout: 'pieces' });
    } else if (names.filter(isMicName).length >= 2) {
      const under = files.filter((f) => f.startsWith(dir + sep)).map(parseName);
      const notes = under.filter((p) => p.note !== null).length;
      if (notes < under.length / 2 && under.some((p) => pieceKind(p.rest))) roots.push({ dir, layout: 'mics' });
    }
  }
  return roots;
}

/** Put a sample in the pack: hard-linked (no second copy on disk), else copied (another disk, or no links there). */
function placeSample(src: string, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true });
  try {
    linkSync(src, dest);
  } catch {
    copyFileSync(src, dest);
  }
}

/**
 * Make a pack from a folder (already unpacked): SFZ files become instruments; kit folders become one
 * drum kit each; other folders of samples without SFZ become instruments too. Its id starts with
 * mine-. Files are hard-linked (else copied) into `packsDir/<id>/samples`.
 */
export function importFolder(
  source: string,
  packsDir: string,
  opts: {
    id?: string;
    name?: string;
    license?: string;
    /** What it was imported from, as its credit says (the folder's name, else this: an upload's file name). */
    from?: string;
    trim?: boolean | TrimOptions;
    log?: (line: string) => void;
    /** Each sample put into the pack: where it was, and its path in the pack. */
    placed?: (source: string, rel: string) => void;
  },
): Pack {
  const name = opts.name ?? basename(source).replace(/\.(zip)$/i, '');
  const all = walk(source);
  const programs = all.filter((f) => PROGRAMS.has(extname(f).toLowerCase()));
  const instruments: PackInstrument[] = [];
  const used = new Set<string>();
  for (const f of programs) {
    let made: { inst: PackInstrument; files: string[]; referenced?: string[] };
    try {
      made = instrumentFromProgram(f, opts.log);
    } catch (err) {
      // a file named .exs that isn't one doesn't stop the rest
      if (extname(f).toLowerCase() !== '.exs') throw err;
      opts.log?.(`${basename(f)}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const { inst, files, referenced } = made;
    // samples a program names but doesn't play where its controls start (a piano's notes for the
    // pedal held down) are its own, not loose samples of an instrument of their own
    for (const x of referenced ?? files) used.add(x);
    if (!inst.zones.length) continue;
    for (const x of files) used.add(x);
    instruments.push(inst);
  }
  // samples no SFZ mentions: a kit for each kit folder, then one instrument for each other folder
  const loose = all.filter((f) => AUDIO.has(extname(f).toLowerCase()) && !used.has(f));
  const inKit = new Set<string>();
  for (const { dir, layout } of kitRoots(source, loose)) {
    const files = loose.filter((f) => f.startsWith(dir + sep));
    for (const f of files) inKit.add(f);
    opts.log?.(`${basename(dir)}: a drum kit of ${files.length} samples`);
    instruments.push(instrumentFromKit(dir, files, { layout, ...(opts.log ? { log: opts.log } : {}) }));
  }
  const byDir = new Map<string, string[]>();
  for (const f of loose) {
    if (inKit.has(f)) continue;
    const d = dirname(f);
    byDir.set(d, [...(byDir.get(d) ?? []), f]);
  }
  for (const [dir, files] of byDir)
    instruments.push(instrumentFromFolder(dir, files, opts.log ? { log: opts.log } : {}));
  if (!instruments.length) throw new Error('No SFZ or EXS instruments or audio files (WAV, FLAC, OGG) were found');
  if (opts.trim) trimAll(instruments, opts.trim === true ? {} : opts.trim, opts.log);
  return writeOwnPack(instruments, source, packsDir, { ...opts, name }, opts.from || basename(source));
}

/** Sampler programs: each maps its samples to keys and velocities. */
const PROGRAMS = new Set(['.sfz', '.exs']);

/** An SFZ or EXS program as an instrument (an EXS's samples it couldn't use are logged). */
function instrumentFromProgram(
  file: string,
  log?: (line: string) => void,
): { inst: PackInstrument; files: string[]; referenced?: string[] } {
  if (extname(file).toLowerCase() !== '.exs') return instrumentFromSfz(file);
  const { inst, files, referenced, skipped } = instrumentFromExs(file);
  const left = [
    skipped.missing ? `${skipped.missing} whose sample wasn't found` : '',
    skipped.format ? `${skipped.format} whose sample isn't WAV, FLAC, OGG or MP3` : '',
    skipped.reverse ? `${skipped.reverse} played backwards` : '',
  ].filter(Boolean);
  const n = inst.zones.length;
  log?.(`${basename(file)}: ${n} zone${n === 1 ? '' : 's'}${left.length ? `, left out ${left.join(', ')}` : ''}`);
  return { inst, files, referenced };
}

/** The deepest folder that holds every one of these paths. */
function commonFolder(paths: readonly string[]): string {
  let common = dirname(resolve(paths[0] as string));
  for (const p of paths) {
    const r = resolve(p);
    while (r !== common && !r.startsWith(common + sep)) {
      const up = dirname(common);
      if (up === common) break;
      common = up;
    }
  }
  return common;
}

/**
 * Make a pack from SFZ or EXS programs, exactly the ones given (a library's folders often hold many
 * more): each is an instrument, or with `mics` all of them one instrument, each program a microphone
 * (see micsFromPrograms; `mics` may name them). Its id starts with mine-. Files are hard-linked (else
 * copied) into `packsDir/<id>/samples`, with their paths below the folder they all share.
 */
export function importPrograms(
  programs: readonly string[],
  packsDir: string,
  opts: {
    id?: string;
    name?: string;
    license?: string;
    mics?: boolean | readonly string[];
    trim?: boolean | TrimOptions;
    log?: (line: string) => void;
  },
): Pack {
  if (!programs.length) throw new Error('Give the .sfz or .exs instruments to import');
  const made = programs.map((f) => instrumentFromProgram(resolve(f), opts.log));
  const playable = made.filter((m) => m.inst.zones.length);
  if (!playable.length) throw new Error('None of these instruments has a sample HO[LO] can play');
  const first = programs[0] as string;
  const name = opts.name ?? basename(first, extname(first));
  const source = commonFolder([...programs, ...made.flatMap((m) => m.files)]);
  let instruments = playable.map((m) => m.inst);
  if (opts.mics) {
    if (playable.length < programs.length) throw new Error('Every microphone needs samples HO[LO] can play');
    const names = Array.isArray(opts.mics) ? opts.mics : micNames(programs);
    instruments = [micsFromPrograms(instruments, names)];
  }
  if (opts.trim) trimAll(instruments, opts.trim === true ? {} : opts.trim, opts.log);
  return writeOwnPack(instruments, source, packsDir, { ...opts, name }, basename(first));
}

/** Trim each instrument (see trimInstrument), saying how much smaller each became. */
function trimAll(instruments: PackInstrument[], opts: TrimOptions, log?: (line: string) => void): void {
  for (const inst of instruments) {
    const { before, after } = trimInstrument(inst, opts);
    log?.(`${inst.title}: ${after} MB decoded at 48 kHz, trimmed from ${before} MB`);
  }
}

/**
 * What tells programs apart, as microphones' names: the first folder (or file name) where their paths
 * differ, less the words all of them have ("P1 player perspective", "P3 room perspective": "P1
 * player", "P3 room").
 */
export function micNames(programs: readonly string[]): string[] {
  const segs = programs.map((f) => {
    const parts = resolve(f).split(sep);
    parts[parts.length - 1] = basename(f, extname(f));
    return parts;
  });
  const shortest = Math.min(...segs.map((x) => x.length));
  let at = 0;
  while (at < shortest - 1 && segs.every((x) => x[at] === segs[0]?.[at])) at++;
  const raw = segs.map((x) => x[at] as string);
  const ws = raw.map((r) => words(r));
  const shared = new Set(
    (ws[0] ?? []).map((w) => w.toLowerCase()).filter((w) => ws.every((x) => x.some((y) => y.toLowerCase() === w))),
  );
  return ws.map((x, i) => x.filter((w) => !shared.has(w.toLowerCase())).join(' ') || (raw[i] as string));
}

/**
 * Programs that play the same notes from different microphones (a piano's player, close and room
 * perspectives, each its own instrument in its library) as one instrument: each program a microphone,
 * every microphone's zone for a note sounding together, each at its own level in the instrument's
 * window. The first starts at full level and the others off, so it first sounds as the first did.
 * Each microphone's zones keep their own keys and velocity layers (one may have more than another).
 */
export function micsFromPrograms(instruments: readonly PackInstrument[], names: readonly string[]): PackInstrument {
  if (instruments.length < 2) throw new Error('Give two programs or more to make microphones of');
  if (names.length !== instruments.length)
    throw new Error(`Give a name for each of the ${instruments.length} microphones`);
  const own = instruments.find((i) => i.mics?.length);
  if (own) throw new Error(`${own.title} has microphones of its own: import it alone`);
  const mics: SampleMic[] = [];
  names.forEach((n, i) => {
    const base = slug(n) || `mic-${i + 1}`;
    let id = base;
    for (let k = 2; mics.some((m) => m.id === id); k++) id = `${base}-${k}`;
    mics.push({ id, name: n, ...(i ? { level: MIC_OFF } : {}) });
  });
  const first = instruments[0] as PackInstrument;
  // its name: the words every program's has ("Steinway P1 16", "Steinway P2 16": "Steinway 16")
  const ws = instruments.map((i) => words(i.title));
  const common = (ws[0] ?? []).filter((w) => ws.every((x) => x.some((y) => y.toLowerCase() === w.toLowerCase())));
  const title = common.join(' ') || first.title;
  const undamped = instruments.map((i) => i.undamped).filter((u): u is number => u !== undefined);
  return {
    name: slug(title),
    title,
    category: first.category,
    pitched: instruments.some((i) => i.pitched !== false),
    release: Math.max(...instruments.map((i) => i.release)),
    attack: Math.max(...instruments.map((i) => i.attack)),
    oneShot: instruments.every((i) => i.oneShot),
    velocityRange: first.velocityRange,
    // a key any microphone heard a damper on is damped
    ...(undamped.length ? { undamped: Math.max(...undamped) } : {}),
    mics,
    zones: instruments.flatMap((inst, i) => inst.zones.map((z) => ({ ...z, mic: (mics[i] as SampleMic).id }))),
  };
}

/** How an import keeps notes shorter than their files: see trimInstrument. */
export interface TrimOptions {
  /** dB of full scale, as the note plays (its file's level with its zone's gain), it's kept down to. */
  floor?: number;
  /** Seconds a note is kept at most. */
  cap?: number;
  /** Seconds it fades out over before its new end. */
  fade?: number;
}

/** The pinned pianos' rule: a note kept until it falls to -58 dB, 20 s at most, faded over its last 1.5 s. */
export const TRIM_DEFAULTS: Required<TrimOptions> = { floor: -58, cap: 20, fade: 1.5 };

/** Megabytes a stretch of a file takes decoded at 48 kHz, as a device holds it (32-bit floats). */
const decodedMb = (frames: number, rate: number, channels: number) => (frames / rate) * 48000 * channels * 4 * 1e-6;

/**
 * Keep an instrument's notes shorter than their files, so a big library fits in a device's memory (a
 * studio holds every sample it plays). Only the map changes: each zone's end, and a fade the studio
 * makes as it loads the sample. The files are never rewritten, so importing again without trimming
 * brings every note back whole.
 *
 * A struck note is kept until, as it plays (its file's level with its zone's gain, at full velocity),
 * it has fallen to `floor` dB, and half a second more, `cap` seconds at most, fading over its last
 * `fade` seconds. A release or pedal sample (short already) loses only what's below -80 dB. A note that
 * wouldn't get shorter keeps its end and gets no fade. Returns the instrument's decoded size before and
 * after, in megabytes at 48 kHz.
 */
export function trimInstrument(inst: PackInstrument, opts: TrimOptions = {}): { before: number; after: number } {
  const o = { ...TRIM_DEFAULTS, ...opts };
  const byFile = new Map<string, Zone[]>();
  for (const z of inst.zones) byFile.set(z.file, [...(byFile.get(z.file) ?? []), z]);
  let before = 0;
  let after = 0;
  for (const [file, zones] of byFile) {
    const { rate, channels } = decodeInput(new Uint8Array(readFileSync(file)));
    const length = channels[0]?.length ?? 0;
    const block = Math.max(1, Math.round(0.05 * rate));
    /** A stretch's level in dB (its loudest channel's mean square). */
    const level = (from: number, to: number) => {
      let best = 0;
      for (const ch of channels) {
        let sum = 0;
        for (let i = from; i < to; i++) sum += (ch[i] as number) ** 2;
        best = Math.max(best, sum / Math.max(1, to - from));
      }
      return 10 * Math.log10(best + 1e-20);
    };
    // each distinct stretch of the file once (its zones on several keys share one decode and one cut)
    const cuts = new Map<string, { end: number; fadeOut?: number }>();
    for (const z of zones) {
      const start = Math.max(0, Math.min(z.start, length));
      const end = Math.min(length, z.end > start ? z.end : length);
      const struck = !z.trigger;
      const key = `${start}|${end}|${struck ? 's' : 't'}`;
      let cut = cuts.get(key);
      if (!cut) {
        // what the file must fall below for the note, as it plays, to be under the floor
        const loudest = Math.max(...zones.filter((x) => !x.trigger === struck).map((x) => x.gain));
        const below = (struck ? o.floor : -80) - loudest;
        let last = -1;
        for (let b = Math.ceil((end - start) / block) - 1; b >= 0; b--) {
          if (level(start + b * block, Math.min(end, start + (b + 1) * block)) > below) {
            last = b;
            break;
          }
        }
        const margin = Math.round((struck ? 0.5 : 0.05) * rate);
        let keep = Math.max(Math.round((struck ? 1 : 0.1) * rate), (last + 1) * block + margin);
        if (struck) keep = Math.min(keep, Math.round(o.cap * rate));
        const newEnd = Math.min(end, start + keep);
        cut =
          newEnd < end - Math.round(0.05 * rate)
            ? {
                end: newEnd,
                fadeOut: Math.min(Math.round((struck ? o.fade : 0.05) * rate), Math.round((newEnd - start) * 0.4)),
              }
            : { end };
        cuts.set(key, cut);
        before += decodedMb(end - start, rate, channels.length);
        after += decodedMb(cut.end - start, rate, channels.length);
      }
      z.end = cut.end;
      if (cut.fadeOut) z.fadeOut = cut.fadeOut;
    }
  }
  return { before: Math.round(before), after: Math.round(after) };
}

// ---- paths every computer keeps ----

/** Characters Windows doesn't take in a file's name (`\` its separator), made `_` (control characters too). */
const NOT_IN_NAMES = new Set([...':*?"<>|\\']);
/** The names Windows keeps for devices, whatever ending follows (`AUX`, `nul.wav`, `COM1.x.wav`). */
const DEVICES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
/** A sample's path at most, as a pack's map and a song file carry it. */
export const PATH_MAX = 1024;
/** One part of a path at most, in bytes of UTF-8 (what ext4 keeps; APFS and NTFS keep at least as much). */
export const PART_MAX = 255;

/** A sample's path that names a file inside its pack: relative, and no part of it empty, `.` or `..`. */
export const insidePack = (path: string): boolean =>
  path !== '' && path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

/** A path as Windows and macOS compare names (case and Unicode's two ways of writing an accent aside). */
export const sameFileKey = (path: string): string => path.normalize('NFC').toLowerCase();

const hashOf = (text: string, length: number) => createHash('sha256').update(text).digest('hex').slice(0, length);

/** A part with what Windows refuses made `_`, no dot or space at its end, a device's name followed by `_`. */
function fixedPart(part: string): string {
  let s =
    [...part]
      .map((c) => (c.charCodeAt(0) < 32 || NOT_IN_NAMES.has(c) ? '_' : c))
      .join('')
      .replace(/[. ]+$/, '') || '_';
  const stem = s.split('.')[0] ?? '';
  if (DEVICES.test(stem)) s = `${stem}_${s.slice(stem.length)}`;
  return s;
}

/** Whether a part is kept as it is everywhere: nothing fixedPart changes, and no longer than PART_MAX. */
const keptPart = (part: string) => fixedPart(part) === part && Buffer.byteLength(part) <= PART_MAX;

/** A part with `~` and a tag before its ending (a file's: `.wav`), shortened to PART_MAX bytes. */
function tagged(part: string, tag: string, file: boolean): string {
  const ext = file ? extname(part).slice(0, 16) : '';
  const room = PART_MAX - Buffer.byteLength(`~${tag}${ext}`);
  const stem = [...part.slice(0, part.length - ext.length)];
  while (Buffer.byteLength(stem.join('')) > room) stem.splice(Math.max(0, stem.length - 16));
  return `${stem.join('')}~${tag}${ext}`;
}

/**
 * A path as every computer keeps it, worked out from it alone: each part that isn't kept everywhere
 * (keptPart) made one that is, followed by `~` and a hash of the path up to it (`FX/Riser?.wav`:
 * `FX/Riser_~1c2d3e4f.wav`), so no other file ever moves it; one too long for a map made short by its
 * hash. A path that isn't inside a pack as it is (refused where it's checked).
 */
function derivedPath(path: string): string {
  if (!insidePack(path)) return path;
  const parts = path.split('/');
  const out = parts
    .map((part, i) =>
      keptPart(part)
        ? part
        : tagged(fixedPart(part), hashOf(parts.slice(0, i + 1).join('/'), 8), i === parts.length - 1),
    )
    .join('/');
  return out.length <= PATH_MAX ? out : `long/${hashOf(path, 24)}${extname(out).slice(0, 16)}`;
}

/** The path with its file's name tagged with a hash of the path itself, `length` long. */
function taggedFile(path: string, length: number): string {
  const at = path.lastIndexOf('/');
  const out = `${path.slice(0, at + 1)}${tagged(path.slice(at + 1), hashOf(path, length), true)}`;
  return out.length <= PATH_MAX ? out : `long/${hashOf(path, 24)}${extname(out).slice(0, 16)}`;
}

/** Whether a sample's path is one file, and the same one, on every computer (as `portablePaths` makes them). */
export const isPortablePath = (path: string): boolean => insidePack(path) && derivedPath(path) === path;

/**
 * The paths of a pack's samples as every computer keeps them: each path to its own, never two to one
 * file. One kept everywhere as it is keeps its name; one that isn't takes a name worked out from itself
 * alone (derivedPath), so files a pack gains never move it. Of paths that are one file on Windows or
 * macOS (`A.wav` and `a.wav`), the first in order keeps its name and each other has its file's name
 * tagged with a hash of its own path (`a~5e6f7a8b.wav`): only they are touched, and a twin added later
 * moves the one it's a twin of only if it comes first.
 */
export function portablePaths(paths: Iterable<string>): Map<string, string> {
  const all = [...new Set(paths)].sort();
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const take = (from: string, to: string) => {
    out.set(from, to);
    taken.add(sameFileKey(to));
  };
  for (const p of all) if ((!insidePack(p) || isPortablePath(p)) && !taken.has(sameFileKey(p))) take(p, p);
  for (const p of all) {
    if (out.has(p)) continue;
    let to = derivedPath(p);
    // (a twin of one that kept its name; and, should two hashes ever meet, a longer one)
    for (let n = 8; (to === p || taken.has(sameFileKey(to))) && n <= 64; n += 8) to = taggedFile(derivedPath(p), n);
    take(p, to);
  }
  return out;
}

/** JSON with every object's keys in order: the same map however its file happened to be written. */
export const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );

// ---- a pack's folder, taken ----

/** The file in a pack's folder that says it's being put in place (by the process it names). */
export const CLAIM = '.holo-claim';

/**
 * A pack's folder made, and marked as being put in place, so that no other import (another process's
 * too) takes it: false when there's one of that name already. The mark goes once its map is written
 * (releaseClaim); one left by a stop is cleared at start (clearClaims).
 */
export function claimPackFolder(dir: string): boolean {
  try {
    mkdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  const mark: ClaimMark = {
    pid: process.pid,
    start: startOf(process.pid) ?? '',
    ...whereNow(),
    host: hostname(),
    at: Date.now(),
  };
  writeFileSync(join(dir, CLAIM), JSON.stringify(mark));
  return true;
}

/** A pack's folder put in place: its mark removed, the last step, after its map is written. */
export function releaseClaim(dir: string): void {
  rmSync(join(dir, CLAIM), { force: true, maxRetries: 3 });
}

/** What a claim's mark says of the process that made it: which, when it started, where it ran, and when. */
interface ClaimMark {
  pid: number;
  /** When it started, as the system says (`ticks:` since boot on Linux, else `ms:` since 1970). */
  start: string;
  /** The machine's boot it ran in (Linux's boot id), and the processes it could see (its pid namespace, or system). */
  boot: string;
  ns: string;
  /** Its computer's name (a container's own, started again: the same name, another pid namespace). */
  host?: string;
  at: number;
}

/** Whether this process runs in a container (Docker's, Podman's: what config.ts asks too). */
const inContainer = () => existsSync('/.dockerenv') || existsSync('/run/.containerenv');

/** A claim older than this is let go whatever its mark says. */
const CLAIM_DAY = 24 * 60 * 60 * 1000;

/** This process's boot and the processes it can see. */
function whereNow(): { boot: string; ns: string } {
  if (process.platform !== 'linux') return { boot: '', ns: `${process.platform}:${hostname()}` };
  const read = (f: () => string) => {
    try {
      return f().trim();
    } catch {
      return '?';
    }
  };
  return {
    boot: read(() => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')),
    ns: read(() => readlinkSync('/proc/self/ns/pid')),
  };
}

/** When a running process started, as the system says it (null: it can't be told). */
function startOf(pid: number): string | null {
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return ticks ? `ticks:${ticks}` : null;
    }
    if (pid === process.pid) return `ms:${Math.round(Date.now() - process.uptime() * 1000)}`;
    const out =
      process.platform === 'win32'
        ? spawnSync(
            'powershell',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`,
            ],
            { encoding: 'utf8', timeout: 5000, windowsHide: true },
          ).stdout
        : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }).stdout;
    const ms = Date.parse((out ?? '').trim());
    return Number.isFinite(ms) ? `ms:${ms}` : null;
  } catch {
    return null;
  }
}

/** Whether two starts are one: the same ticks, or within two seconds (where they're told in milliseconds). */
function sameStart(a: string, b: string): boolean {
  if (a.startsWith('ms:') && b.startsWith('ms:')) return Math.abs(Number(a.slice(3)) - Number(b.slice(3))) <= 2000;
  return a === b;
}

/**
 * Whether a claim's mark is of a process still putting the pack in place: one that can't be read (or says
 * too little), one older than a day, one of a boot since gone or of this very process (it has none in
 * hand where this is asked: at start, and in the packs' turn) isn't; one of a process this one can see
 * is only if that process runs and started when the mark says (a process id is used again); one of a
 * process it can't see (another pid namespace: a command run on the host of a container; another system)
 * is, until a day has gone, but for one this container made in a run before this one.
 */
function claimIsLive(text: string, now: number, container: boolean): boolean {
  let mark: Partial<ClaimMark>;
  try {
    mark = JSON.parse(text) as Partial<ClaimMark>;
  } catch {
    return false;
  }
  if (typeof mark !== 'object' || mark === null) return false;
  const { pid, start, boot, ns, host, at } = mark;
  if (typeof pid !== 'number' || typeof start !== 'string' || !start || typeof at !== 'number') return false;
  if (now - at > CLAIM_DAY || now < at - CLAIM_DAY) return false;
  const here = whereNow();
  if (boot !== here.boot) return false;
  if (ns !== here.ns) {
    // this server's container started again (its name the same, its pid namespace new): a claim made
    // before this process started is its last run's
    if (container && host === hostname() && at < Date.now() - process.uptime() * 1000) return false;
    return true;
  }
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  // (one whose start can't be told: kept, until a day has gone)
  const started = startOf(pid);
  return started === null || sameStart(started, start);
}

/**
 * The packs' folders a stop left marked as being put in place (claimPackFolder), by a process that's gone
 * (claimIsLive): removed where no map was written (nothing plays it, and it would hold its id for good).
 * Where its map was written, only the mark goes.
 */
export function clearClaims(packsDir: string, now = Date.now(), container = inContainer()): void {
  if (!existsSync(packsDir)) return;
  for (const name of readdirSync(packsDir)) {
    const dir = join(packsDir, name);
    const mark = join(dir, CLAIM);
    if (name.startsWith('.') || !existsSync(mark)) continue;
    if (existsSync(join(dir, 'holo-pack.json'))) releaseClaim(dir);
    else if (!claimIsLive(readFileSync(mark, 'utf8'), now, container))
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// ---- which pack it is ----

/** A file replaced whole, at once (a reader never sees half of it), tried again while Windows holds it. */
function replaceWhole(path: string, text: string): void {
  const part = `${path}.${randomBytes(6).toString('hex')}.part`;
  writeFileSync(part, text);
  for (let wait = 50; ; wait *= 2) {
    try {
      renameSync(part, path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY') && wait <= 800) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
        continue;
      }
      rmSync(part, { force: true });
      throw err;
    }
  }
}

/** Files hashed already, by path, with what their stat said then: a second look reads only what changed. */
export type HashedHere = Map<string, { stat: string; sha: string }>;

const statOf = (path: string) => {
  const st = statSync(path, { bigint: true });
  return `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}`;
};

/** A file's sha256, read again only if it changed since `hashed` last had it. */
export async function fileSha256(path: string, hashed?: HashedHere): Promise<string> {
  const stat = statOf(path);
  const had = hashed?.get(path);
  if (had?.stat === stat) return had.sha;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  const sha = hash.digest('hex');
  hashed?.set(path, { stat, sha });
  return sha;
}

/** The same, read through at once (where nothing can wait: ownUidSync). */
function fileSha256Sync(path: string): string {
  const hash = createHash('sha256');
  const buf = Buffer.alloc(1 << 20);
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

/** A pack of your own's map as it's kept, and each file it names (its path in the pack, and where it is). */
function packAsKept(packsDir: string, id: string) {
  const path = join(packsDir, id, 'holo-pack.json');
  const map = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const root = resolve(packsDir, id, typeof map.root === 'string' ? map.root : 'samples');
  let files: [string, string][] = [];
  try {
    files = packPaths(map as never).map((rel) => [rel, join(root, rel)]);
  } catch {
    // (a map whose instruments can't be read: what it says is enough)
  }
  return { path, map, files };
}

/** A uid worked out from a pack's id, its map and its files' sha256 (null: a file that isn't there). */
const uidFrom = (id: string, map: unknown, shas: [string, string | null][]) =>
  hashOf(canonicalJson(['holo-pack-uid', id, map, shas]), 32);

/** The uid to take after `uid`, where another pack here has it already: the same each time. */
export const uidAgain = (uid: string): string => hashOf(`holo-pack-uid-again\n${uid}`, 32);
/** How many times over a uid is taken again at most (each one of the same pack's, wherever it went). */
export const UID_AGAIN = 16;
/**
 * A uid no other pack here has (`taken`): this one, else the first after it no other has (uidAgain), else
 * (all of those had: packs made to say one uid) one of its own at random. Never one two packs share.
 */
export function freeUid(uid: string, taken: (uid: string) => boolean): string {
  let mine = uid;
  for (let n = 0; n < UID_AGAIN && taken(mine); n++) mine = uidAgain(mine);
  while (taken(mine)) mine = randomBytes(16).toString('hex');
  return mine;
}

/** A uid and the ones taken after it: any of them is the same pack's. */
export function uidAndAfter(uid: string): string[] {
  const out = [uid];
  while (out.length <= UID_AGAIN) out.push(uidAgain(out[out.length - 1] as string));
  return out;
}

/**
 * Which pack of your own `packsDir/<id>` is, wherever a song file takes it: its map's `uid` (`kept`), or,
 * for one imported before there were uids, the one it would be given, worked out from what it holds (its
 * id, its map, its files' sha256: a copy of the folder gets the same, a pack that sounds otherwise
 * another). Its files are hashed as they're read (`hashed` keeps what's hashed); nothing is written.
 */
export async function ownUid(
  packsDir: string,
  id: string,
  hashed?: HashedHere,
): Promise<{ uid: string; kept: boolean }> {
  const { map, files } = packAsKept(packsDir, id);
  if (typeof map.uid === 'string') return { uid: map.uid, kept: true };
  const shas: [string, string | null][] = [];
  for (const [rel, path] of files) {
    try {
      shas.push([rel, await fileSha256(path, hashed)]);
    } catch {
      shas.push([rel, null]);
    }
  }
  return { uid: uidFrom(id, map, shas), kept: false };
}

/** The same, its files read through at once (for a caller that can't wait: nothing is written). */
export function ownUidSync(packsDir: string, id: string): string {
  const { map, files } = packAsKept(packsDir, id);
  if (typeof map.uid === 'string') return map.uid;
  const shas = files.map(([rel, path]): [string, string | null] => {
    try {
      return [rel, fileSha256Sync(path)];
    } catch {
      return [rel, null];
    }
  });
  return uidFrom(id, map, shas);
}

/**
 * A uid kept in the map of `packsDir/<id>` (`uid` the only thing added, the map replaced whole), unless it
 * has one already: the uid it has now. One another pack here has (`taken`) is passed over for the ones
 * after it (uidAgain). Where the map can't be written (a folder HO[LO] may only read), the uid is given
 * back all the same, kept nowhere: what's carried says it, and the next song file works it out again. The
 * caller holds the packs' turn (packsTurn): nothing else writes the map meanwhile.
 */
export function keepOwnUid(
  packsDir: string,
  id: string,
  uid: string,
  taken: (uid: string) => boolean = () => false,
): string {
  const { path, map } = packAsKept(packsDir, id);
  if (typeof map.uid === 'string') return map.uid;
  const mine = freeUid(uid, taken);
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map)) {
    next[k] = v;
    if (k === 'id') next.uid = mine;
  }
  next.uid ??= mine;
  try {
    replaceWhole(path, `${JSON.stringify(next, null, 1)}\n`);
  } catch {
    // (kept nowhere: given all the same)
  }
  return mine;
}

/**
 * Which pack of your own `packsDir/<id>` is: its uid (ownUid), given one and kept if it has none
 * (keepOwnUid), so a data folder moved, copied or restored is still the same pack. In the packs' turn.
 */
export async function ensureOwnUid(
  packsDir: string,
  id: string,
  o: { hashed?: HashedHere; taken?: (uid: string) => boolean } = {},
): Promise<string> {
  const got = await ownUid(packsDir, id, o.hashed);
  return got.kept ? got.uid : keepOwnUid(packsDir, id, got.uid, o.taken);
}

/**
 * Instruments put into a new pack of your own: unique names, every sample hard-linked (else copied)
 * into its samples folder at its path below `source` (as every computer keeps it: portablePaths), and
 * its holo-pack.json written. Its folder is taken first (claimPackFolder), so another import (another
 * process's too) never takes the same.
 */
function writeOwnPack(
  instruments: PackInstrument[],
  source: string,
  packsDir: string,
  opts: { id?: string; name: string; license?: string; placed?: (source: string, rel: string) => void },
  from: string,
): Pack {
  const name = opts.name;
  const base = privateId(opts.id ?? name);
  mkdirSync(packsDir, { recursive: true });
  let id = base;
  for (let n = 2; !claimPackFolder(join(packsDir, id)); n++) id = `${base}-${n}`;
  try {
    // each sample's path relative to the folder (one a program found outside it in a folder of its own,
    // never above the pack), then as every computer keeps it
    const rels = new Map<string, string>();
    let outside = 0;
    for (const inst of instruments)
      for (const z of inst.zones) {
        if (rels.has(z.file)) continue;
        const rel = relative(source, z.file).split(sep).join('/');
        const out = rel.startsWith('../') || rel === '..' || /^([a-z]:)?\//i.test(rel);
        rels.set(z.file, out ? `outside/${++outside}-${basename(z.file)}` : rel);
      }
    const portable = portablePaths(rels.values());
    // unique names, and the files put into the pack with paths relative to its samples folder
    const names = new Set<string>();
    const target = join(packsDir, id, 'samples');
    for (const inst of instruments) {
      let n = inst.name;
      while (names.has(n)) n = `${n}-2`;
      names.add(n);
      inst.name = n;
      for (const z of inst.zones) {
        const rel = portable.get(rels.get(z.file) as string) as string;
        const dest = join(target, rel);
        if (!existsSync(dest)) {
          placeSample(z.file, dest);
          opts.placed?.(z.file, rel);
        }
        z.file = rel;
      }
    }
    const pack: Pack = {
      id,
      // which pack it is wherever a song file takes it, whatever its id there
      uid: randomBytes(16).toString('hex'),
      name,
      license: opts.license ?? 'Imported (check its own license)',
      credit: `Imported from ${from}.`,
      source: { kind: 'imported', from },
      root: 'samples',
      instruments,
    };
    writeFileSync(
      join(packsDir, id, 'holo-pack.json'),
      `${JSON.stringify({ format: 'holo-pack', version: 1, ...pack }, null, 1)}\n`,
    );
    releaseClaim(join(packsDir, id));
    return pack;
  } catch (err) {
    rmSync(join(packsDir, id), { recursive: true, force: true, maxRetries: 3 });
    throw err;
  }
}

// ---- BFD ----

export const BFD_LICENSE = 'Your own license (BFD)';

export interface BfdImport {
  /** Where the inventory of the folder was written. */
  inventory: string;
  /** The pack made, when the folder holds plain WAV or FLAC samples in a folder for each piece. */
  pack: Pack | null;
  /** Why no pack was made. */
  reason?: string;
}

const bytesText = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${bytes} B`;

/**
 * What's in a folder, for mapping a library whose own format HO[LO] doesn't read yet: its files by
 * extension, its folders to four levels, its sample files' names, the first 16 bytes of its other
 * files, and what a few audio files' headers say.
 */
export function inventory(root: string, files: readonly string[] = walk(root)): string {
  const lines: string[] = [];
  const all = files.map((f) => ({
    path: f,
    rel: relative(root, f).split(sep).join('/'),
    bytes: statSync(f).size,
    ext: extname(f).toLowerCase() || '(none)',
  }));
  const total = all.reduce((s, f) => s + f.bytes, 0);
  lines.push(`HO[LO] Desk: what's in ${basename(root)}, for mapping its files (${new Date().toISOString()})`);
  lines.push(`${all.length} files, ${bytesText(total)}`);

  lines.push('', 'By extension:');
  const exts = new Map<string, { n: number; bytes: number }>();
  for (const f of all) {
    const e = exts.get(f.ext) ?? { n: 0, bytes: 0 };
    e.n++;
    e.bytes += f.bytes;
    exts.set(f.ext, e);
  }
  for (const [ext, e] of [...exts].sort((a, b) => b[1].n - a[1].n))
    lines.push(`  ${ext.padEnd(12)} ${String(e.n).padStart(7)} files  ${bytesText(e.bytes).padStart(10)}`);

  lines.push('', 'Folders, to four levels (files and size with everything below):');
  const dirs = new Map<string, { n: number; bytes: number }>();
  for (const f of all) {
    const parts = f.rel.split('/').slice(0, -1);
    for (let i = 0; i <= Math.min(parts.length, 4); i++) {
      const d = parts.slice(0, i).join('/');
      const e = dirs.get(d) ?? { n: 0, bytes: 0 };
      e.n++;
      e.bytes += f.bytes;
      dirs.set(d, e);
    }
  }
  const dirList = [...dirs].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [d, e] of dirList.slice(0, 400)) {
    const depth = d ? d.split('/').length : 0;
    const label = `${'  '.repeat(depth)}${d ? `${d.split('/').pop()}/` : './'}`;
    lines.push(`  ${label.padEnd(56)} ${String(e.n).padStart(7)} files  ${bytesText(e.bytes).padStart(10)}`);
  }
  if (dirList.length > 400) lines.push(`  … and ${dirList.length - 400} more folders`);

  // the sample files' names: the audio files', else those of the kind of file that takes the most room
  const audioExts = new Set(['.wav', '.flac', '.aif', '.aiff', '.ogg', '.mp3']);
  let named = all.filter((f) => audioExts.has(f.ext));
  if (!named.length) {
    const biggest = [...exts].sort((a, b) => b[1].bytes - a[1].bytes)[0]?.[0];
    named = all.filter((f) => f.ext === biggest);
  }
  lines.push('', 'Sample file names (up to 12 a folder, 150 folders):');
  const byFolder = new Map<string, string[]>();
  for (const f of named) {
    const d = dirname(f.rel);
    byFolder.set(d, [...(byFolder.get(d) ?? []), basename(f.rel)]);
  }
  for (const [d, list] of [...byFolder].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 150)) {
    lines.push(`  ${d}/ (${list.length})`);
    for (const n of list.sort().slice(0, 12)) lines.push(`    ${n}`);
    if (list.length > 12) lines.push(`    … and ${list.length - 12} more`);
  }
  if (!byFolder.size) lines.push('  (none)');

  lines.push('', 'Other files, their first 16 bytes (up to 6 of each kind):');
  const seen = new Map<string, number>();
  for (const f of all) {
    if (audioExts.has(f.ext) || (seen.get(f.ext) ?? 0) >= 6) continue;
    seen.set(f.ext, (seen.get(f.ext) ?? 0) + 1);
    const head = readHead(f.path, 16);
    const hex = [...head].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const text = [...head].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`  ${f.rel}  (${bytesText(f.bytes)})`, `    ${hex.padEnd(47)}  ${text}`);
  }
  if (!seen.size) lines.push('  (none)');

  lines.push('', 'Audio headers (a WAV, AIFF or FLAC file from each of up to 10 folders):');
  const sampled = new Set<string>();
  for (const f of all) {
    if (!['.wav', '.aif', '.aiff', '.flac'].includes(f.ext) || sampled.has(dirname(f.rel)) || sampled.size >= 10)
      continue;
    sampled.add(dirname(f.rel));
    let what: string;
    try {
      what = describeAudio(f.path);
    } catch (err) {
      what = `unreadable (${err instanceof Error ? err.message : String(err)})`;
    }
    lines.push(`  ${f.rel}: ${what}`);
  }
  if (!sampled.size) lines.push('  (none)');
  return `${lines.join('\n')}\n`;
}

/**
 * BFD (a drum library of your own) from its own folder: an inventory of what's there goes into the data
 * folder (bfd-inventory.txt) whatever happens. If its samples are plain WAV or FLAC files in a folder
 * for each piece, they're imported as a multi-microphone kit of your own (mine-bfd-…). Its own sample
 * format isn't mapped yet: the inventory is what the mapping will be written from.
 */
export function importBfd(
  folder: string,
  dataDir: string,
  opts: { name?: string; log?: (line: string) => void } = {},
): BfdImport {
  const source = resolve(folder);
  if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error(`${folder} isn't a folder`);
  const all = walk(source);
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, 'bfd-inventory.txt');
  writeFileSync(path, inventory(source, all));
  const plain = all.filter((f) => DECODABLE.has(extname(f).toLowerCase()));
  if (!kitRoots(source, plain).length)
    return {
      inventory: path,
      pack: null,
      reason:
        `BFD's own sample format isn't mapped yet: ${basename(source)} has no plain WAV or FLAC samples ` +
        `in a folder for each drum. Share ${path} (what's in the folder, no audio) and the mapping can be ` +
        'written from the real files.',
    };
  const name = opts.name ?? basename(source);
  const s = slug(name);
  const pack = importFolder(source, join(dataDir, 'packs'), {
    name,
    id: s.startsWith('bfd') ? s : `bfd-${s}`,
    license: BFD_LICENSE,
    ...(opts.log ? { log: opts.log } : {}),
  });
  return { inventory: path, pack };
}

/** Whether a request's body is an upload to stream to a file (its content type's parser passes the stream on). */
export function isUpload(body: unknown): body is NodeJS.ReadableStream {
  const b = body as { pipe?: unknown; on?: unknown } | null | undefined;
  return !!b && typeof b.pipe === 'function' && typeof b.on === 'function';
}

/**
 * Save an upload stream to a file. Settled only once the file is closed: on a failure (the upload cut
 * short, the disk full) the part written is removed first, so the caller may remove the folder it's in.
 */
export function saveStream(stream: NodeJS.ReadableStream, path: string): Promise<void> {
  if (!isUpload(stream)) return Promise.reject(new TypeError('Not an upload'));
  mkdirSync(dirname(path), { recursive: true });
  return new Promise((ok, fail) => {
    const out = createWriteStream(path);
    let failed: Error | null = null;
    let ended = false;
    const stop = (err: Error) => {
      if (failed) return;
      failed = err;
      out.destroy();
    };
    out.on('error', stop);
    out.on('close', () => {
      if (!failed) return ok();
      rmSync(path, { force: true });
      fail(failed);
    });
    stream.on('error', stop);
    stream.on('end', () => {
      ended = true;
    });
    stream.on('close', () => {
      if (!ended) stop(new Error('The upload was cut short'));
    });
    stream.pipe(out);
  });
}
