/**
 * MIDI effects: they sit before an instrument and change the notes on their way in. They are
 * what makes live harmonizing possible: the AI (or you) sets a key, a scale and the voices, and
 * every note you play is harmonized in the audio thread, with no delay.
 */
import { CHORD_SHAPES, GROOVES, type Groove, paramValue, REPEAT_BEATS, SCALES } from '@holo/session';
import { EV_OFF, EV_ON } from './protocol.ts';
import { positionRandom } from './random.ts';

/** A block's MIDI events in preallocated arrays, ordered by frame offset. */
export class EventList {
  count = 0;
  readonly offset: Int32Array;
  readonly kind: Uint8Array;
  readonly a: Float32Array;
  readonly b: Float32Array;
  readonly art: Uint8Array;
  readonly capacity: number;
  constructor(capacity = 2048) {
    this.capacity = capacity;
    this.offset = new Int32Array(capacity);
    this.kind = new Uint8Array(capacity);
    this.a = new Float32Array(capacity);
    this.b = new Float32Array(capacity);
    this.art = new Uint8Array(capacity);
  }
  clear(): void {
    this.count = 0;
  }
  push(offset: number, kind: number, a: number, b: number, art = 0): void {
    if (this.count >= this.capacity) return;
    // keep order by offset (events arrive almost sorted: insertion from the end)
    let i = this.count++;
    while (i > 0 && (this.offset[i - 1] as number) > offset) {
      this.offset[i] = this.offset[i - 1] as number;
      this.kind[i] = this.kind[i - 1] as number;
      this.a[i] = this.a[i - 1] as number;
      this.b[i] = this.b[i - 1] as number;
      this.art[i] = this.art[i - 1] as number;
      i--;
    }
    this.offset[i] = offset;
    this.kind[i] = kind;
    this.a[i] = a;
    this.b[i] = b;
    this.art[i] = art;
  }
}

/**
 * How far from a whole frame a step may be and still be on it, in frames (MidiHost's landed and turning):
 * half of one, and a hair for what working in beats rounds off, as exact halves are common at 44.1 kHz.
 */
const NEAREST = 0.50001;

export interface MidiHost {
  sr: number;
  beatSeconds(): number;
  /** The song's position in quarter notes at the block's start, and whether it is playing. */
  beatAt(): number;
  playing(): boolean;
  /**
   * The block begins where the song has just been put (Play, a locate, a cycle's start): a place in the
   * music at the nearest whole frame, so the step on it may be a little before.
   */
  landed?(): boolean;
  /**
   * The block ends right where the song's cycle does, and goes around next: what falls there but for the
   * rounding to whole frames is past the cycle's end, not in this block.
   */
  turning?(): boolean;
  /**
   * Whether the tempo changes within the block's first `n` frames, and then the beat `n` frames in, and the
   * frame (from the block's start, unrounded) of a beat. (Asked for only then: a number handed back is garbage.)
   */
  bends?(n: number): boolean;
  beatIn?(n: number): number;
  frameOf?(beat: number): number;
  /** Whether a render of the song ends within the block, or before it, and where (frames from its start): nothing begins from there. */
  ends?(n: number): boolean;
  stops?(): number;
  /** The bar the block starts in, counted from 0 by the song's meters, and how far into it (4.5: half way through the fifth). */
  barAt?(): number;
  /** Quarter notes in the bar playing `n` frames into the block (4 in 4/4, 3 in 3/4 and in 6/8). */
  barBeats?(n?: number): number;
}

/** A block of the song to an effect that plays along with it: its beats, and their frames. */
class SongBlock {
  /** The beats it starts and ends on, and beats a frame (where it starts). */
  beat0 = Number.NaN;
  beat1 = Number.NaN;
  perFrame = Number.NaN;
  /** Up to where notes begin in it: its end, but for a cycle's or a render's in it. */
  until = Number.NaN;
  private n = 0;
  /** Set where the tempo changes in it. */
  private host: MidiHost | null = null;
  /** `beat0`: where it starts, by the clock it goes by. */
  read(host: MidiHost, n: number, beat0: number): void {
    this.n = n;
    this.beat0 = beat0;
    this.perFrame = 1 / (host.beatSeconds() * host.sr);
    this.host = host.bends?.(n) ? host : null;
    this.beat1 = this.beat(n);
    // (what falls on the end but for the rounding to whole frames is past it: half a frame, whatever the
    // tempo is there)
    if (host.turning?.()) this.until = this.beat(n - NEAREST);
    else if (host.ends?.(n)) {
      const stops = host.stops?.() ?? n;
      // (ended before this block, in its tail: nothing begins in it at all)
      this.until = stops <= 0 ? Number.NEGATIVE_INFINITY : this.beat(stops - NEAREST);
    } else this.until = this.beat1;
  }
  /** The beat so many frames in. */
  private beat(frames: number): number {
    return this.host?.beatIn?.(frames) ?? this.beat0 + frames * this.perFrame;
  }
  /** The block's frame for a beat. */
  frame(beat: number): number {
    const at = this.host?.frameOf?.(beat) ?? (beat - this.beat0) / this.perFrame;
    return Math.max(0, Math.min(this.n - 1, Math.round(at)));
  }
}

export interface MidiEffect {
  /**
   * It plays along with the song, by its place: a block in which the song goes around its cycle comes to it
   * in two, up to the cycle's end and from its start.
   */
  readonly follows?: boolean;
  /** It makes notes of its own while the song plays, with nothing coming in: its track doesn't rest then. */
  readonly alone?: boolean;
  /** It may (an installed one, which can't say): while the song plays it's asked, and its track wakes for what comes. */
  readonly maybeAlone?: boolean;
  /** Notes go through it on their own keys, and it makes none: a note's end is the same with or without it. */
  readonly keeps?: boolean;
  setParams(p: Record<string, number>): void;
  /**
   * Read `input`, write `output` (both for one block of n frames). `song` is false where this engine
   * doesn't play the strip's song (the audio thread's twin of a strip a worker plays): only what comes
   * in live goes through, and nothing that plays along with the song is made.
   */
  process(input: EventList, output: EventList, n: number, song?: boolean): void;
  reset(): void;
  /**
   * What came before it has changed as notes went through: the ends of the keys it has down now may never
   * come. It plays on over them until the keys down on the track then are up (without it: reset).
   */
  strand?(): void;
  /** They are: of the keys it had down then, those still down are let go. */
  letGo?(): void;
  /** Still making notes with nothing coming in (an arpeggio over held or latched keys). */
  busy?(): boolean;
}

function scaleOf(p: Record<string, number>, type: string) {
  const key = Math.round(paramValue(type, p, 'key'));
  const steps = (SCALES[Math.round(paramValue(type, p, 'scale'))] ?? SCALES[0])?.steps ?? [0, 2, 4, 5, 7, 9, 11];
  return { key, steps };
}

/** Move a pitch `n` scale steps, keeping any chromatic offset from the scale it started with. */
export function scaleStep(pitch: number, n: number, key: number, steps: readonly number[]): number {
  const rel = pitch - key;
  const octave = Math.floor(rel / 12);
  const pc = rel - octave * 12;
  let degree = 0;
  for (let i = 0; i < steps.length; i++) if ((steps[i] as number) <= pc) degree = i;
  const chroma = pc - (steps[degree] as number);
  const total = degree + n;
  const len = steps.length;
  const o = Math.floor(total / len);
  const d = total - o * len;
  return key + (octave + o) * 12 + (steps[d] as number) + chroma;
}

function nearestInScale(pitch: number, key: number, steps: readonly number[]): number {
  let best = pitch;
  let dist = 99;
  for (let o = -1; o <= 1; o++) {
    for (const s of steps) {
      const base = Math.floor((pitch - key) / 12) * 12 + key + o * 12 + s;
      const d = Math.abs(base - pitch);
      if (d < dist || (d === dist && base < best)) {
        dist = d;
        best = base;
      }
    }
  }
  return best;
}

/** Passes everything that isn't a note through unchanged. */
function passOther(input: EventList, output: EventList, i: number): boolean {
  const k = input.kind[i] as number;
  if (k === EV_ON || k === EV_OFF) return false;
  output.push(input.offset[i] as number, k, input.a[i] as number, input.b[i] as number, input.art[i] as number);
  return true;
}

class Harmonizer implements MidiEffect {
  private key = 0;
  private steps: readonly number[] = [0, 2, 4, 5, 7, 9, 11];
  private voices = [2, 0, 0];
  private velScale = 0.8;
  private original = true;
  private held = new Map<number, number[]>();
  setParams(p: Record<string, number>): void {
    const { key, steps } = scaleOf(p, 'harmonizer');
    this.key = key;
    this.steps = steps;
    this.voices = ['voice1', 'voice2', 'voice3'].map((v) => Math.round(paramValue('harmonizer', p, v)));
    this.velScale = paramValue('harmonizer', p, 'velocity') / 100;
    this.original = paramValue('harmonizer', p, 'original') >= 0.5;
  }
  process(input: EventList, output: EventList): void {
    const { key, steps, voices, velScale, original } = this;
    for (let i = 0; i < input.count; i++) {
      if (passOther(input, output, i)) continue;
      const off = input.offset[i] as number;
      const pitch = input.a[i] as number;
      const art = input.art[i] as number;
      if (input.kind[i] === EV_ON) {
        const outs: number[] = [];
        if (original) outs.push(pitch);
        for (const v of voices) if (v !== 0) outs.push(scaleStep(Math.round(pitch), v, key, steps));
        const prev = this.held.get(pitch);
        if (prev) for (const o of prev) output.push(off, EV_OFF, o, 0, art);
        this.held.set(pitch, outs);
        for (const o of outs) {
          const vel =
            o === pitch && original
              ? (input.b[i] as number)
              : Math.max(1, Math.min(127, (input.b[i] as number) * velScale));
          output.push(off, EV_ON, o, vel, art);
        }
      } else {
        const outs = this.held.get(pitch);
        this.held.delete(pitch);
        for (const o of outs ?? [pitch]) output.push(off, EV_OFF, o, 0, art);
      }
    }
  }
  reset(): void {
    this.held.clear();
  }
}

class ScaleQuantizer implements MidiEffect {
  private key = 0;
  private steps: readonly number[] = [0, 2, 4, 5, 7, 9, 11];
  private transpose = 0;
  private snap = true;
  private held = new Map<number, number>();
  setParams(p: Record<string, number>): void {
    const { key, steps } = scaleOf(p, 'scale');
    this.key = key;
    this.steps = steps;
    this.transpose = Math.round(paramValue('scale', p, 'transpose'));
    this.snap = paramValue('scale', p, 'quantize') >= 0.5;
  }
  process(input: EventList, output: EventList): void {
    const { key, steps, transpose, snap } = this;
    for (let i = 0; i < input.count; i++) {
      if (passOther(input, output, i)) continue;
      const pitch = input.a[i] as number;
      if (input.kind[i] === EV_ON) {
        let out = pitch + transpose;
        if (snap) out = nearestInScale(Math.round(out), key, steps);
        this.held.set(pitch, out);
        output.push(input.offset[i] as number, EV_ON, out, input.b[i] as number, input.art[i] as number);
      } else {
        const out = this.held.get(pitch) ?? pitch + transpose;
        this.held.delete(pitch);
        output.push(input.offset[i] as number, EV_OFF, out, 0, input.art[i] as number);
      }
    }
  }
  reset(): void {
    this.held.clear();
  }
}

class VelocityProcessor implements MidiEffect {
  readonly keeps = true;
  private scale = 1;
  private offset = 0;
  private random = 0;
  private lo = 1;
  private hi = 127;
  private seed = 12345;
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('velocity', p, id);
    this.scale = v('scale') / 100;
    this.offset = v('offset');
    this.random = v('random');
    this.lo = v('min');
    this.hi = Math.max(this.lo, v('max'));
  }
  process(input: EventList, output: EventList): void {
    const { scale, offset, random, lo, hi } = this;
    for (let i = 0; i < input.count; i++) {
      let b = input.b[i] as number;
      if (input.kind[i] === EV_ON) {
        this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
        const jitter = random ? ((this.seed / 0x7fffffff) * 2 - 1) * random : 0;
        b = Math.round(Math.min(hi, Math.max(lo, b * scale + offset + jitter)));
      }
      output.push(input.offset[i] as number, input.kind[i] as number, input.a[i] as number, b, input.art[i] as number);
    }
  }
  reset(): void {}
}

const ARP_BEATS = [1, 0.5, 1 / 3, 0.25, 1 / 6, 0.125];
/** Where the random mode's choices start from: again on each start of the song, and on reset. */
const ARP_SEED = 99;

class Arpeggiator implements MidiEffect {
  private latch = false;
  private mode = 0;
  private octaves = 1;
  private rate = 0.25;
  private gate = 0.8;
  private swing = 0;
  /** Keys held, in the order they were played. */
  private held: { key: number; vel: number }[] = [];
  /** Those whose end may never come (strand). */
  private readonly stray = new Set<number>();
  private latched: { key: number; vel: number }[] = [];
  /** The notes the arpeggio runs over, worked out again when the keys or the settings change. */
  private notes: { key: number; vel: number }[] = [];
  private stale = true;
  /** How often each key has been struck and not let go (the song and a hand can be on one), and all of them together. */
  private readonly presses = new Map<number, number>();
  private physical = 0;
  private step = 0;
  private dir = 1;
  private sounding: number[] = [];
  /** The beat it ends on (NaN: none due; a count-in's beats are below 0). */
  private offAt = Number.NaN;
  /** The beat of the step to come (NaN: to be worked out). */
  private nextBeat = Number.NaN;
  /** The clock while the song is stopped (the song's beats while it plays). */
  private freeBeat = 0;
  /** The beat the last block ended on, by the clock it kept (NaN: none yet), and whether that was the song's. */
  private lastBeat = Number.NaN;
  private wasPlaying = false;
  private seed = ARP_SEED;
  readonly follows = true;
  private readonly block = new SongBlock();
  private readonly host: MidiHost;
  constructor(host: MidiHost) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('arpeggiator', p, id);
    this.latch = v('latch') >= 0.5;
    this.mode = Math.round(v('mode'));
    this.octaves = Math.round(v('octaves'));
    const rate = ARP_BEATS[Math.round(v('rate'))] ?? 0.25;
    // (the step to come is on the old rate's grid, and every one after it would be as far off the new one's)
    if (rate !== this.rate) this.nextBeat = Number.NaN;
    this.rate = rate;
    this.gate = v('gate') / 100;
    this.swing = v('swing') / 100;
    this.stale = true;
  }
  private pattern(): { key: number; vel: number }[] {
    if (!this.stale) return this.notes;
    this.stale = false;
    const base = this.latch ? this.latched : this.held;
    const out: { key: number; vel: number }[] = [];
    this.notes = out;
    if (!base.length) return out;
    const { mode, octaves } = this;
    const sorted = mode === 3 ? base.slice() : base.slice().sort((a, b) => a.key - b.key);
    for (let o = 0; o < octaves; o++) for (const n of sorted) out.push({ key: n.key + o * 12, vel: n.vel });
    return out;
  }
  /** How late a step is by the swing: every other one is. */
  private late(beat: number): number {
    return (Math.round(beat / this.rate) & 1) === 1 ? this.swing * this.rate * 0.5 : 0;
  }
  process(input: EventList, output: EventList, n: number): void {
    const { latch, mode, rate, gate, block } = this;
    for (let i = 0; i < input.count; i++) {
      const kind = input.kind[i] as number;
      if (kind !== EV_ON && kind !== EV_OFF) {
        passOther(input, output, i);
        continue;
      }
      const key = input.a[i] as number;
      this.stale = true;
      const stray = this.stray.delete(key);
      if (kind === EV_ON) {
        // (its end from before may be lost: struck again, it's down once)
        if (stray) this.forget(key);
        if (latch && this.physical === 0) this.latched = [];
        this.presses.set(key, (this.presses.get(key) ?? 0) + 1);
        this.physical++;
        this.held.push({ key, vel: input.b[i] as number });
        if (latch && !this.latched.some((x) => x.key === key)) this.latched.push({ key, vel: input.b[i] as number });
        if (this.held.length === 1 && !latch) {
          this.step = 0;
          this.dir = 1;
        }
      } else {
        const presses = this.presses.get(key) ?? 0;
        if (presses) {
          this.physical--;
          this.presses.set(key, presses - 1);
        }
        this.drop(key);
      }
    }
    const playing = this.host.playing();
    block.read(this.host, n, playing ? this.host.beatAt() : this.freeBeat);
    const { beat0, beat1, until, perFrame } = block;
    if (!playing) this.freeBeat = beat1;
    let nearest = 0;
    // the song started, stopped or jumped (a locate, a cycle going around): the clock changed under
    // what's sounding (its end was due by the old one), so it ends here, and the steps start again
    // from where this clock is. A stop also lets a latched pattern go: Stop is silence.
    if (
      playing !== this.wasPlaying ||
      Number.isNaN(this.lastBeat) ||
      beat0 < this.lastBeat - 1e-6 ||
      beat0 > this.lastBeat + n * perFrame + 1e-6
    ) {
      for (const k of this.sounding) output.push(0, EV_OFF, k, 0);
      this.sounding = [];
      this.offAt = Number.NaN;
      this.nextBeat = Number.NaN;
      if (playing && this.host.landed?.()) nearest = perFrame * NEAREST;
      // (the song starting: the random mode makes the same choices from there each time, as notes made
      // from it offline do; around a cycle it goes on)
      if (playing && !this.wasPlaying) this.seed = ARP_SEED;
      if (this.wasPlaying && !playing) {
        if (this.latched.length) {
          this.latched = [];
          this.stale = true;
        }
        // (a key the song had down twice is sent one end where it's cut off)
        for (const [key, down] of this.presses) if (down && !this.held.some((x) => x.key === key)) this.forget(key);
      }
    }
    this.wasPlaying = playing;
    this.lastBeat = beat1;
    const notes = this.pattern();
    let due = Number.POSITIVE_INFINITY;
    if (notes.length) {
      if (!(this.nextBeat >= beat0 - rate)) {
        const from = beat0 - nearest;
        this.nextBeat = Math.ceil(from / rate) * rate;
        // (a step the swing has late is still to come when its even place has gone by)
        const before = this.nextBeat - rate;
        if (this.swing > 0 && before + this.late(before) >= from) this.nextBeat = before;
      }
      due = this.nextBeat + this.late(this.nextBeat);
    }
    // note-offs due in this block (a step before one ends the note itself)
    if (this.offAt < beat1 && !(due < this.offAt && due < until)) {
      const off = block.frame(this.offAt);
      for (const k of this.sounding) output.push(off, EV_OFF, k, 0);
      this.sounding = [];
      this.offAt = Number.NaN;
    }
    if (!notes.length) {
      this.nextBeat = Number.NaN;
      return;
    }
    for (let at = due; at < until; at = this.nextBeat + this.late(this.nextBeat)) {
      const off = block.frame(at);
      for (const k of this.sounding) output.push(off, EV_OFF, k, 0);
      this.sounding = [];
      const chosen: { key: number; vel: number }[] = [];
      if (mode === 5) chosen.push(...notes);
      else if (mode === 4) {
        this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
        chosen.push(notes[this.seed % notes.length] as { key: number; vel: number });
      } else {
        const len = notes.length;
        let idx: number;
        if (mode === 1) idx = len - 1 - (this.step % len);
        else if (mode === 2 && len > 1) {
          const cycle = 2 * len - 2;
          const s = this.step % cycle;
          idx = s < len ? s : cycle - s;
        } else idx = this.step % len;
        chosen.push(notes[idx] as { key: number; vel: number });
      }
      this.step++;
      for (const c of chosen) {
        output.push(off, EV_ON, c.key, c.vel);
        this.sounding.push(c.key);
      }
      this.offAt = at + rate * gate;
      this.nextBeat += rate;
    }
    if (this.dir === 0) this.dir = 1;
  }
  /** A key let go, out of the held (in place: nothing new to collect). */
  private drop(key: number): void {
    const { held } = this;
    let kept = 0;
    for (const x of held) if (x.key !== key) held[kept++] = x;
    held.length = kept;
  }
  /** A key whose end isn't coming, however often it was struck. */
  private forget(key: number): void {
    this.physical -= this.presses.get(key) ?? 0;
    this.presses.delete(key);
    this.drop(key);
  }
  strand(): void {
    for (const [key, presses] of this.presses) if (presses) this.stray.add(key);
  }
  letGo(): void {
    if (!this.stray.size) return;
    for (const key of this.stray) this.forget(key);
    this.stray.clear();
    this.stale = true;
  }
  reset(): void {
    this.held = [];
    this.presses.clear();
    this.stray.clear();
    this.latched = [];
    this.sounding = [];
    this.physical = 0;
    this.offAt = Number.NaN;
    this.nextBeat = Number.NaN;
    this.lastBeat = Number.NaN;
    this.stale = true;
    this.seed = ARP_SEED;
    this.step = 0;
    this.dir = 1;
  }
  busy(): boolean {
    return (this.latch ? this.latched : this.held).length > 0 || this.sounding.length > 0;
  }
}

/** What a groove's step says: how hard (0: nothing), by its character and the Complexity. */
function stepLevel(ch: number, complexity: number): number {
  switch (ch) {
    case 88: // X
      return 1;
    case 120: // x
      return 0.82;
    case 79: // O
      return 0.85;
    case 111: // o
      return 0.62;
    case 103: // g
      return 0.32;
    default:
      // a digit: from that tenth of Complexity up
      if (ch >= 49 && ch <= 57) return complexity * 10 >= ch - 48 - 1e-9 ? 0.5 : 0;
      return 0;
  }
}

const KICK = 36;
const SNARE = 38;
const SIDE_STICK = 37;
const CLOSED_HAT = 42;
const PEDAL_HAT = 44;
const OPEN_HAT = 46;
const CRASH = 49;
const RIDE = 51;
const RIDE_BELL = 53;
const TOMS = [50, 48, 45, 43];
/** Percussion's keys, by its option: none, tambourine, shaker, cowbell, clap. */
const PERC_KEYS = [0, 54, 70, 56, 39];
/** Parts, for the humanizing draws. */
const P_KICK = 1;
const P_SNARE = 2;
const P_CYMBAL = 3;
const P_FOOT = 4;
const P_PERC = 5;
const P_FILL = 6;
const P_CRASH = 7;
/** Notes the drummer can have sounding at once (each ends a step after it starts). */
const DRUM_HELD = 64;
/**
 * How near a block's edge (beats) a step is on it, and so in the block after: a bar's start, worked out in
 * each block from how far into the bar it begins, comes out a hair different in each (in a bar of three, say).
 */
const ON_EDGE = 1e-7;

/**
 * Session Drummer: plays a style's groove while the song plays, a step at a time, in time with the
 * song (by its bars and meters). Complexity brings in the groove's busier notes (and from 60% the
 * kick varies its second and fourth bars); Loudness is how hard it plays; Fills is how often the
 * last bar of a four-bar phrase ends in a fill, and how long the fill is, with a crash into the next.
 * Kick & Snare picks the groove's variation, Cymbals what the cymbal hand plays, Percussion a part
 * for a second player.
 *
 * Every choice it makes by chance (which bars get fills, their shape, each hit's touch) is drawn
 * from where it falls in the song, so it plays the same each time from wherever it starts, and on
 * whichever thread. It plays only while the song does, and only where this engine plays the song;
 * its notes end when the song stops or jumps.
 */
class SessionDrummer implements MidiEffect {
  private groove: Groove = GROOVES[0] as Groove;
  private complexity = 0.4;
  private loudness = 0.6;
  private fills = 0.4;
  private swing = 0;
  private variation = 0;
  private cymbal = 0;
  private perc = 0;
  /** The song's beat up to which steps have been played (NaN: not playing). */
  private done = Number.NaN;
  private readonly offKey = new Int32Array(DRUM_HELD);
  private readonly offAt = new Float64Array(DRUM_HELD);
  private held = 0;
  /** The bar that ended where the song's cycle did, and (in the block that comes around) the one it came from (-1: none). */
  private ended = -1;
  private came = -1;
  readonly follows = true;
  readonly alone = true;
  /** The block being made. */
  private readonly block = new SongBlock();
  private out: EventList | null = null;
  private readonly host: MidiHost;
  constructor(host: MidiHost) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('drummer', p, id);
    this.groove = GROOVES[Math.round(v('genre'))] ?? (GROOVES[0] as Groove);
    this.complexity = v('complexity') / 100;
    this.loudness = v('loudness') / 100;
    this.fills = v('fills') / 100;
    this.swing = v('swing') / 100;
    this.variation = Math.round(v('kick')) - 1;
    this.cymbal = Math.round(v('cymbal'));
    this.perc = Math.round(v('perc'));
  }
  process(input: EventList, output: EventList, n: number, song = true): void {
    // whatever comes in goes through: you can play over the drummer
    for (let i = 0; i < input.count; i++)
      output.push(
        input.offset[i] as number,
        input.kind[i] as number,
        input.a[i] as number,
        input.b[i] as number,
        input.art[i] as number,
      );
    if (!song || !this.host.playing()) {
      this.endAll(output, 0);
      this.done = Number.NaN;
      this.ended = -1;
      return;
    }
    const { host, block } = this;
    block.read(host, n, host.beatAt());
    const { beat0, beat1, until, perFrame } = block;
    this.came = -1;
    // the song jumped (a locate, a cycle going around): what's sounding ends, and it plays on from here
    if (Number.isNaN(this.done) || beat0 < this.done - 1e-6 || beat0 > this.done + n * perFrame + 1e-6) {
      this.endAll(output, 0);
      const landed = host.landed?.() === true;
      this.done = landed ? beat0 - perFrame * NEAREST : beat0;
      if (landed) this.came = this.ended;
    }
    this.ended = -1;
    this.out = output;
    const from = Math.max(0, this.done);
    const turning = host.turning?.() === true;
    this.done = turning ? until : beat1;
    if (beat1 <= 0) {
      this.endOver(output);
      return;
    }
    // the bars this block reaches into (a count-in plays nothing)
    let barBeats = host.barBeats?.() ?? 4;
    const at = host.barAt?.() ?? beat0 / 4;
    let bar = Math.floor(at);
    let barStart = beat0 - (at - bar) * barBeats;
    if (from < barStart && bar > 0) {
      bar--;
      barStart -= barBeats;
    }
    const g = this.groove;
    const grid = g.grid;
    while (barStart < until) {
      const steps = Math.max(1, Math.round(barBeats * grid));
      for (let s = 0; s < steps; s++) {
        // straight grooves swing their off sixteenths
        const shift = grid === 4 && s % 2 === 1 ? (this.swing * 0.5) / grid : 0;
        const sb = barStart + s / grid + shift;
        if (sb < from - ON_EDGE || sb >= until - ON_EDGE || sb < -ON_EDGE) continue;
        this.step(bar, s, steps, sb);
      }
      bar++;
      barStart += barBeats;
      // (the next bar's own length: the meter may change with it)
      if (barStart < until) barBeats = host.barBeats?.(block.frame(barStart) + 1) ?? 4;
    }
    // (the cycle ends with a bar)
    if (turning && Math.abs(barStart - beat1) < perFrame) this.ended = bar - 1;
    this.endOver(output);
    this.out = null;
  }

  /** The notes whose step is over by the block's end (one struck again in it has ended there: hit). */
  private endOver(output: EventList): void {
    const { block } = this;
    for (let k = 0; k < this.held; ) {
      if ((this.offAt[k] as number) < block.beat1) {
        output.push(block.frame(this.offAt[k] as number), EV_OFF, this.offKey[k] as number, 0);
        this.held--;
        this.offAt[k] = this.offAt[this.held] as number;
        this.offKey[k] = this.offKey[this.held] as number;
      } else k++;
    }
  }

  /** Whether a bar (the last of a four-bar phrase) ends in a fill, and its length in steps (0: none). */
  private fillSteps(bar: number, steps: number): number {
    if (bar < 0 || bar % 4 !== 3 || this.fills <= 0) return 0;
    const chance = Math.min(1, this.fills * (bar % 8 === 7 ? 1.6 : 1.1));
    if (positionRandom(bar, 0, P_FILL) >= chance) return 0;
    // a beat at the least, the whole bar at the most: longer the more Fills asks for
    const grid = this.groove.grid;
    const beats = 1 + Math.floor(this.fills * 2.5 + positionRandom(bar, 1, P_FILL) * 1.5);
    return Math.min(steps, beats * grid);
  }

  private step(bar: number, s: number, steps: number, sb: number): void {
    const g = this.groove;
    const grid = g.grid;
    const c = this.complexity;
    const p = s % (4 * grid);
    const fill = this.fillSteps(bar, steps);
    const inFill = fill > 0 && s >= steps - fill;
    // (around a cycle, the bar before its start is the one on its end)
    const around = this.came >= 0 && sb < this.block.beat0 + this.block.perFrame;
    const crash =
      s === 0 &&
      this.fills > 0 &&
      (this.fillSteps(bar - 1, steps) > 0 || (around && this.fillSteps(this.came, steps) > 0));
    // the hi-hat foot keeps time under everything
    const footLevel = g.foot ? stepLevel(g.foot.charCodeAt(p), c) : 0;
    const ride = this.cymbal === 0 ? g.ride === true : this.cymbal >= 3;
    if (footLevel > 0) this.hit(PEDAL_HAT, footLevel, bar, s, P_FOOT, sb);
    else if (ride && !g.foot && grid === 4 && (p === grid || p === 3 * grid))
      this.hit(PEDAL_HAT, 0.5, bar, s, P_FOOT, sb);
    if (crash) {
      this.hit(CRASH, 1, bar, s, P_CRASH, sb);
      this.hit(KICK, 1, bar, s, P_KICK, sb);
    }
    if (inFill) {
      this.fillHit(bar, s - (steps - fill), fill, s, sb);
      return;
    }
    // Kick & Snare: the chosen variation, and from 60% Complexity the next one in the second and fourth bars
    const vary = this.variation + (c >= 0.6 && bar % 2 === 1 ? 1 : 0);
    const kick = g.kick[vary % g.kick.length] as string;
    const snare = g.snare[vary % g.snare.length] as string;
    if (!crash) {
      const k = stepLevel(kick.charCodeAt(p), c);
      if (k > 0) this.hit(KICK, k, bar, s, P_KICK, sb);
    }
    const sn = stepLevel(snare.charCodeAt(p), c);
    if (sn > 0) {
      const key = g.cross !== undefined && c * 100 < g.cross ? SIDE_STICK : (g.snareKey ?? SNARE);
      this.hit(key, sn, bar, s, P_SNARE, sb);
    }
    const ch = g.cymbal.charCodeAt(p);
    const cy = stepLevel(ch, c);
    if (cy > 0 && !crash) {
      const open = ch === 79;
      let key: number;
      if (this.cymbal === 0) key = ride ? RIDE : open ? OPEN_HAT : CLOSED_HAT;
      else if (this.cymbal === 1) key = open ? OPEN_HAT : CLOSED_HAT;
      else if (this.cymbal === 2) key = OPEN_HAT;
      else key = this.cymbal === 3 ? RIDE : RIDE_BELL;
      this.hit(key, this.cymbal === 2 ? cy * 0.8 : cy, bar, s, P_CYMBAL, sb);
    }
    const pk = PERC_KEYS[this.perc] ?? 0;
    if (pk) {
      const pl = stepLevel(g.perc.charCodeAt(p), c);
      if (pl > 0) this.hit(pk, pl * 0.8, bar, s, P_PERC, sb);
    }
  }

  /** A fill's step `j` of `len`: around the toms, on the snare, or soft brush triplets; shaped by the bar. */
  private fillHit(bar: number, j: number, len: number, s: number, sb: number): void {
    const g = this.groove;
    const grid = g.grid;
    // fewer notes for a gentle fill: eighths
    if (grid === 4 && this.fills < 0.5 && j % 2 === 1) return;
    const pos = j / len;
    const shape = Math.floor(positionRandom(bar, 2, P_FILL) * 3);
    if (g.fill === 'brush') {
      this.hit(SNARE, 0.3 + 0.35 * pos, bar, s, P_FILL, sb);
      return;
    }
    let key = SNARE;
    if (g.fill === 'toms') {
      const tom = TOMS[Math.min(3, Math.floor(pos * 4))] as number;
      if (shape === 0) key = pos < 0.25 ? SNARE : tom;
      else if (shape === 1) key = pos < 0.5 ? SNARE : (TOMS[Math.min(3, 1 + Math.floor((pos - 0.5) * 6))] as number);
      else key = j % 2 === 0 ? SNARE : tom;
    } else if (shape === 2 && pos >= 0.75) key = TOMS[3] as number;
    const accent = j % grid === 0 ? 0.12 : 0;
    this.hit(key, Math.min(1, (key === SNARE ? 0.55 : 0.72) + 0.3 * pos + accent), bar, s, P_FILL, sb);
    // the kick under each beat of a fill around the toms
    if (g.fill === 'toms' && j % grid === 0) this.hit(KICK, 0.7, bar, s, P_KICK, sb);
  }

  /** A note now: how hard by the style, Loudness and a touch of its own; ended a step later. */
  private hit(key: number, level: number, bar: number, s: number, part: number, sb: number): void {
    const out = this.out;
    if (!out) return;
    const at = this.block.frame(sb);
    const touch = 1 + (positionRandom(bar, s * 16 + part, key) - 0.5) * 0.12;
    const loud = 0.5 + 0.65 * this.loudness;
    const vel = Math.max(1, Math.min(127, Math.round(level * this.groove.level * loud * touch * 127)));
    // the same piece still held: it ends here, before it's struck again
    for (let k = 0; k < this.held; k++) {
      if (this.offKey[k] === key) {
        out.push(at, EV_OFF, key, 0);
        this.held--;
        this.offAt[k] = this.offAt[this.held] as number;
        this.offKey[k] = this.offKey[this.held] as number;
        break;
      }
    }
    out.push(at, EV_ON, key, vel);
    if (this.held < DRUM_HELD) {
      this.offKey[this.held] = key;
      this.offAt[this.held] = sb + 0.9 / this.groove.grid;
      this.held++;
    } else out.push(at, EV_OFF, key, 0);
  }

  private endAll(output: EventList, offset: number): void {
    for (let k = 0; k < this.held; k++) output.push(offset, EV_OFF, this.offKey[k] as number, 0);
    this.held = 0;
  }
  reset(): void {
    this.held = 0;
    this.done = Number.NaN;
    this.ended = -1;
  }
  busy(): boolean {
    return this.held > 0;
  }
}

/** A note waiting its turn in a strummed chord. */
interface Strummed {
  /** Frames until it sounds. */
  left: number;
  source: number;
  key: number;
  vel: number;
  art: number;
}

/** What shapes a Chord Trigger's chord (its settings, read). */
export interface ChordShape {
  shape: readonly number[];
  inKey: boolean;
  /** Notes of a chord found in the key: 3, 4 or 5. */
  size: number;
  key: number;
  steps: readonly number[];
  inversion: number;
  voicing: number;
  bass: boolean;
}

/** A Chord Trigger's settings as the chord they make. */
export function chordShape(p: Record<string, number>): ChordShape {
  const v = (id: string) => paramValue('chord', p, id);
  const { key, steps } = scaleOf(p, 'chord');
  return {
    shape: (CHORD_SHAPES[Math.round(v('chord'))] ?? CHORD_SHAPES[0])?.steps ?? [0, 4, 7],
    inKey: v('mode') >= 0.5,
    size: 3 + Math.round(v('size')),
    key,
    steps,
    inversion: Math.round(v('inversion')),
    voicing: Math.round(v('voicing')),
    bass: v('bass') >= 0.5,
  };
}

/** The chord a key plays, low to high, each pitch once and in range (into `notes`, which is emptied first). */
export function chordNotes(pitch: number, c: ChordShape, notes: number[] = []): number[] {
  notes.length = 0;
  if (c.inKey) for (let k = 0; k < c.size; k++) notes.push(scaleStep(pitch, k * 2, c.key, c.steps));
  else for (const s of c.shape) notes.push(pitch + s);
  for (let k = 0; k < c.inversion && k < notes.length - 1; k++) notes[k] = (notes[k] as number) + 12;
  notes.sort((a, b) => a - b);
  if (c.voicing === 1 && notes.length >= 3) notes[notes.length - 2] = (notes[notes.length - 2] as number) - 12;
  else if (c.voicing === 2) for (let k = 1; k < notes.length; k += 2) notes[k] = (notes[k] as number) + 12;
  if (c.bass) notes.push(pitch - 12);
  notes.sort((a, b) => a - b);
  let kept = 0;
  for (const n of notes) if (n >= 0 && n <= 127 && (kept === 0 || notes[kept - 1] !== n)) notes[kept++] = n;
  notes.length = kept;
  return notes;
}

/**
 * Chord Trigger: one key plays a chord. Fixed, the same chord shape on every key (a major triad, a
 * minor seventh…); In key, the chord the scale has on that note (thirds stacked within the key: a
 * triad, a seventh or a ninth). Inversion carries its lowest notes up an octave; Open drops the note
 * second from the top an octave (a drop-2 voicing) and Wide lifts every other note one; Bass adds the
 * root an octave below. Strum rolls the chord, a note every so many milliseconds, up, down or turn
 * about. The key struck keeps its own velocity; the notes added take a share of it.
 */
class ChordTrigger implements MidiEffect, ChordShape {
  shape: readonly number[] = [0, 4, 7];
  inKey = false;
  size = 3;
  key = 0;
  steps: readonly number[] = [0, 2, 4, 5, 7, 9, 11];
  inversion = 0;
  voicing = 0;
  bass = false;
  private strum = 0;
  private direction = 0;
  private velScale = 0.85;
  private down = false;
  /** What each key struck is sounding, and what is still to come of a strum. */
  private readonly held = new Map<number, number[]>();
  private waiting: Strummed[] = [];
  private readonly notes: number[] = [];
  private readonly host: MidiHost;
  constructor(host: MidiHost) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('chord', p, id);
    Object.assign(this, chordShape(p));
    this.strum = (v('strum') / 1000) * this.host.sr;
    this.direction = Math.round(v('direction'));
    this.velScale = v('velocity') / 100;
  }
  /** The chord on a key, low to high, into `notes`. */
  private build(pitch: number): number[] {
    return chordNotes(pitch, this, this.notes);
  }
  process(input: EventList, output: EventList, n: number): void {
    // what a strum still owes, due in this block
    if (this.waiting.length) {
      let kept = 0;
      for (const w of this.waiting) {
        if (w.left < n) {
          // (its key let go or struck again in this block, before it: the rest of the chord never sounds)
          if (this.letGoBefore(input, w.source, w.left)) continue;
          output.push(Math.max(0, Math.round(w.left)), EV_ON, w.key, w.vel, w.art);
          this.held.get(w.source)?.push(w.key);
        } else {
          w.left -= n;
          this.waiting[kept++] = w;
        }
      }
      this.waiting.length = kept;
    }
    for (let i = 0; i < input.count; i++) {
      if (passOther(input, output, i)) continue;
      const off = input.offset[i] as number;
      const pitch = input.a[i] as number;
      const art = input.art[i] as number;
      if (input.kind[i] === EV_ON) {
        const prev = this.held.get(pitch);
        if (prev) for (const o of prev) output.push(off, EV_OFF, o, 0, art);
        this.cancel(pitch);
        const chord = this.build(Math.round(pitch));
        const vel = input.b[i] as number;
        const sounding: number[] = [];
        this.held.set(pitch, sounding);
        const down = this.direction === 1 || (this.direction === 2 && this.down);
        if (this.direction === 2) this.down = !this.down;
        for (let k = 0; k < chord.length; k++) {
          const key = chord[down ? chord.length - 1 - k : k] as number;
          const v = key === Math.round(pitch) ? vel : Math.max(1, Math.min(127, vel * this.velScale));
          const at = off + k * this.strum;
          // (with the key itself: at once, also in a block that plays none of the song, EngineCore's gatherAhead)
          if (at < n || at === off) {
            output.push(Math.round(at), EV_ON, key, v, art);
            sounding.push(key);
          } else this.waiting.push({ left: at - n, source: pitch, key, vel: v, art });
        }
      } else {
        const outs = this.held.get(pitch);
        this.held.delete(pitch);
        this.cancel(pitch);
        for (const o of outs ?? [pitch]) output.push(off, EV_OFF, o, 0, art);
      }
    }
  }
  private letGoBefore(input: EventList, source: number, at: number): boolean {
    for (let i = 0; i < input.count && (input.offset[i] as number) < at; i++)
      if (input.a[i] === source && (input.kind[i] === EV_OFF || input.kind[i] === EV_ON)) return true;
    return false;
  }
  /** A key let go (or struck again) before its strum was done: the rest of it never sounds. */
  private cancel(source: number): void {
    if (!this.waiting.length) return;
    let kept = 0;
    for (const w of this.waiting) if (w.source !== source) this.waiting[kept++] = w;
    this.waiting.length = kept;
  }
  reset(): void {
    this.held.clear();
    this.waiting = [];
    this.down = false;
  }
  busy(): boolean {
    return this.waiting.length > 0;
  }
}

/** A key being repeated. */
interface Repeated {
  key: number;
  vel: number;
  art: number;
  /** The beat it was struck on, and which repeat comes next (1: the first after the key itself). */
  from: number;
  next: number;
  /** What it is sounding now (-1: nothing) and the beat that ends. */
  sounding: number;
  until: number;
  held: boolean;
  /** Its key's end may never come (strand). */
  stray?: boolean;
}

/**
 * Note Repeat: a held key struck again and again in time with the song's tempo (a roll, a
 * sixteenth-note hat from one finger). Each repeat can be softer or harder than the last (Ramp) and
 * a step higher or lower (Pitch). With Repeats at 0 it goes on while the key is held; with a number,
 * that many follow each note whether it's held or not: an echo made of notes.
 */
class NoteRepeat implements MidiEffect {
  private rate = 0.25;
  private gate = 0.5;
  private count = 0;
  private ramp = 1;
  private pitch = 0;
  private swing = 0;
  private voices: Repeated[] = [];
  /** Its own clock, in beats: the song's tempo, but not its place (a locate doesn't break a roll). */
  private beat = 0;
  private readonly host: MidiHost;
  constructor(host: MidiHost) {
    this.host = host;
  }
  setParams(p: Record<string, number>): void {
    const v = (id: string) => paramValue('repeat', p, id);
    this.rate = REPEAT_BEATS[Math.round(v('rate'))] ?? 0.25;
    this.gate = Math.max(0.05, v('gate') / 100);
    this.count = Math.round(v('count'));
    this.ramp = 1 + v('ramp') / 100;
    this.pitch = Math.round(v('pitch'));
    this.swing = v('swing') / 100;
  }
  /** The beat a note's `k`th repeat falls on (every other one late by the swing). */
  private when(from: number, k: number): number {
    return from + k * this.rate + (k % 2 === 1 ? this.swing * this.rate * 0.5 : 0);
  }
  process(input: EventList, output: EventList, n: number): void {
    const perFrame = 1 / (this.host.beatSeconds() * this.host.sr);
    const beat0 = this.beat;
    const beat1 = beat0 + n * perFrame;
    this.beat = beat1;
    const { rate, gate, count } = this;
    // (a held key's repeats stop where a render of the song ends; an echo rings on after it, as a delay's
    // does. A roll counts from the whole frame its key came on, up to one before its place in the song)
    const last = this.host.ends?.(n)
      ? beat0 + ((this.host.stops?.() ?? n) - 1 - NEAREST) * perFrame
      : Number.POSITIVE_INFINITY;
    const frame = (beat: number) => Math.max(0, Math.min(n - 1, Math.round((beat - beat0) / perFrame)));
    for (let i = 0; i < input.count; i++) {
      if (passOther(input, output, i)) continue;
      const off = input.offset[i] as number;
      const key = input.a[i] as number;
      const art = input.art[i] as number;
      const at = beat0 + off * perFrame;
      if (input.kind[i] === EV_ON) {
        // struck again: what it was doing ends here
        this.end(key, off, output, true);
        output.push(off, EV_ON, key, input.b[i] as number, art);
        this.voices.push({
          key,
          vel: input.b[i] as number,
          art,
          from: at,
          next: 1,
          sounding: key,
          until: at + rate * gate,
          held: true,
        });
      } else if (count === 0) this.end(key, off, output, false);
      else for (const v of this.voices) if (v.key === key) v.held = false;
    }
    let kept = 0;
    for (const v of this.voices) {
      let alive = true;
      for (;;) {
        const on = this.when(v.from, v.next);
        const more = count === 0 ? v.held && on < last : v.next <= count;
        if (v.sounding >= 0 && v.until < beat1 && (!more || v.until <= on)) {
          output.push(frame(v.until), EV_OFF, v.sounding, 0, v.art);
          v.sounding = -1;
          continue;
        }
        if (!more) {
          alive = v.sounding >= 0;
          break;
        }
        if (on >= beat1) break;
        const key = v.key + v.next * this.pitch;
        const vel = v.vel * this.ramp ** v.next;
        if (key < 0 || key > 127 || vel < 1) {
          // out of notes, or faded to nothing: no more of it
          v.held = false;
          v.next = count + 1e9;
          continue;
        }
        const f = frame(on);
        if (v.sounding >= 0) output.push(f, EV_OFF, v.sounding, 0, v.art);
        output.push(f, EV_ON, key, Math.min(127, vel), v.art);
        v.sounding = key;
        v.until = on + rate * gate;
        v.next++;
      }
      if (alive) this.voices[kept++] = v;
    }
    this.voices.length = kept;
  }
  /** A key's repeats stopped at a frame, what it sounds let go (`all`: an echo still running too). */
  private end(key: number, off: number, output: EventList, all: boolean): void {
    let kept = 0;
    for (const v of this.voices) {
      if (v.key !== key || (!all && !v.held)) {
        this.voices[kept++] = v;
        continue;
      }
      if (v.sounding >= 0) output.push(off, EV_OFF, v.sounding, 0, v.art);
    }
    this.voices.length = kept;
  }
  strand(): void {
    for (const v of this.voices) v.stray = v.held;
  }
  letGo(): boolean {
    // (what one is sounding ends when it would have)
    for (const v of this.voices) if (v.stray) v.held = false;
    return false;
  }
  reset(): void {
    this.voices = [];
  }
  busy(): boolean {
    return this.voices.length > 0;
  }
}

export function createMidiEffect(type: string, host: MidiHost): MidiEffect | null {
  switch (type) {
    case 'harmonizer':
      return new Harmonizer();
    case 'scale':
      return new ScaleQuantizer();
    case 'velocity':
      return new VelocityProcessor();
    case 'arpeggiator':
      return new Arpeggiator(host);
    case 'drummer':
      return new SessionDrummer(host);
    case 'chord':
      return new ChordTrigger(host);
    case 'repeat':
      return new NoteRepeat(host);
    default:
      return null;
  }
}
