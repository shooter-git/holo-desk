/**
 * A track's controllers as the song goes around a cycle or a loop (or a plugin read ahead is put elsewhere in
 * the song). What stands there is what was played last: the swell a pass ended on, or the next section's level,
 * written right on the cycle's end. So each lane is put back to what it has where the song goes on as written:
 * its last value before that place, or its rest where there's none. One that stands right already is left alone,
 * and so is one written anew before the next note, or right away: what rings on would only be heard to jump.
 */
import { laneRest, laneStands } from '@holo/session';
import { EV_BEND, EV_CC, EV_ON, EV_PRESSURE, EVENT_SIZE } from './protocol.ts';

/** Lanes by number: the controllers, then these. */
const BEND = 128;
const PRESSURE = 129;
const LANES = 130;
const SUSTAIN = 64;
const SOSTENUTO = 66;
const nameOf = (lane: number): string => (lane === BEND ? 'pb' : lane === PRESSURE ? 'at' : String(lane));
const STANDS = Uint8Array.from({ length: LANES }, (_, lane) => (lane >= 128 || laneStands(lane) ? 1 : 0));
const rests = (plugin: boolean) =>
  Float64Array.from({ length: LANES }, (_, lane) => laneRest(nameOf(lane), plugin) ?? Number.NaN);
const OWN = rests(false);
const PLUGIN = rests(true);

/** A value this soon after the place counts as there (frames: some 20 ms, as a MIDI file sets its volume a few ticks in). */
const SOON = 960;

/** Going from one place in a track's events to another. */
export interface Jump {
  /** The song has been played up to here, and goes on from here (frames: an event right there is after it). */
  from: number;
  to: number;
  /** Where the song goes elsewhere again (the cycle's end). */
  until: number;
  /** An exported loop: what's held goes around with it, and the pedals. */
  wrap: boolean;
}

/**
 * What one track sends for a jump. It's read out of its events a little at a time, ahead of the jump (`read`:
 * a song's controllers are many), and kept until either changes, so nothing is worked out as the song jumps.
 */
export class LanesBack {
  /** Events to send, once all is read (`done`): kind, a, b of each. */
  readonly list: number[] = [];
  done = true;
  private seq: Float64Array | null = null;
  private plugin = false;
  private readonly jump: Jump = { from: 0, to: 0, until: 0, wrap: false };
  /** How far its events are read. */
  private i = 0;
  private note = Number.POSITIVE_INFINITY;
  /** By lane: its last value before each place (NaN: none), and where its first from `to` on is. */
  private readonly was = new Float64Array(LANES);
  private readonly has = new Float64Array(LANES);
  private readonly first = new Float64Array(LANES);

  /** For these events and this jump (`plugin`: an installed plugin plays them). */
  set(seq: Float64Array, from: number, to: number, until: number, wrap: boolean, plugin: boolean): this {
    const j = this.jump;
    if (
      this.seq === seq &&
      j.from === from &&
      j.to === to &&
      j.until === until &&
      j.wrap === wrap &&
      this.plugin === plugin
    )
      return this;
    this.seq = seq;
    this.plugin = plugin;
    j.from = from;
    j.to = to;
    j.until = until;
    j.wrap = wrap;
    this.i = 0;
    this.note = Number.POSITIVE_INFINITY;
    this.was.fill(Number.NaN);
    this.has.fill(Number.NaN);
    this.first.fill(Number.POSITIVE_INFINITY);
    this.list.length = 0;
    this.done = false;
    return this;
  }

  /** Reads on, by so many events at most: how many are left of them. */
  read(room = Number.POSITIVE_INFINITY): number {
    if (this.done) return room;
    const seq = this.seq as Float64Array;
    const { from, to, until } = this.jump;
    let { i } = this;
    for (; ; i += EVENT_SIZE, room--) {
      const frame = i < seq.length ? (seq[i] as number) : Number.POSITIVE_INFINITY;
      // (past both places, up to the first note there)
      if (frame >= from && frame >= to && (frame >= until || this.note < frame || i >= seq.length)) break;
      if (room <= 0) {
        this.i = i;
        return 0;
      }
      const kind = seq[i + 1] as number;
      if (kind === EV_ON) {
        if (frame >= to && frame < until && frame < this.note) this.note = frame;
        continue;
      }
      if (kind !== EV_CC && kind !== EV_BEND && kind !== EV_PRESSURE) continue;
      const a = seq[i + 2] as number;
      const lane = kind === EV_CC ? a : kind === EV_BEND ? BEND : PRESSURE;
      if (!STANDS[lane]) continue;
      const v = kind === EV_CC ? (seq[i + 3] as number) : a;
      if (frame < from) this.has[lane] = v;
      if (frame < to) this.was[lane] = v;
      else if (frame < until && frame < (this.first[lane] as number)) this.first[lane] = frame;
    }
    this.i = i;
    this.finish();
    return room;
  }

  private finish(): void {
    const { was, has, first, list, note } = this;
    const { to, wrap } = this.jump;
    this.done = true;
    // (a cycle lets the pedal and the bend go as it turns)
    if (!wrap) {
      has[SUSTAIN] = 0;
      has[BEND] = 0;
    }
    const rest = this.plugin ? PLUGIN : OWN;
    for (let lane = 0; lane < LANES; lane++) {
      if (wrap && (lane === SUSTAIN || lane === SOSTENUTO)) continue;
      const at = first[lane] as number;
      if (at < to + SOON || (note !== Number.POSITIVE_INFINITY && at <= note)) continue;
      const v = Number.isNaN(was[lane]) ? (rest[lane] as number) : (was[lane] as number);
      const now = Number.isNaN(has[lane]) ? (rest[lane] as number) : (has[lane] as number);
      if (Number.isNaN(v) || v === now) continue;
      if (lane === BEND) list.push(EV_BEND, v, 0);
      else if (lane === PRESSURE) list.push(EV_PRESSURE, v, 0);
      else list.push(EV_CC, lane, v);
    }
  }
}
