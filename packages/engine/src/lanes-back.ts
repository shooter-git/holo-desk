/**
 * A track's controllers as the song goes around a cycle or a loop. What stands there is what the pass ended
 * on: the swell it came to, or the next section's level, written right on the cycle's end. So each lane the
 * pass moves goes back to what it has at the cycle's start as written: the song's last value before it, or the
 * lane's rest where there's none. One the pass doesn't move, or that comes back by itself, is left alone.
 */
import { laneRest, laneStands } from '@holo/session';
import { EV_BEND, EV_CC, EV_PRESSURE, EVENT_SIZE } from './protocol.ts';

/** Lanes by number: the controllers, then these. */
const BEND = 128;
const PRESSURE = 129;
const LANES = 130;
const nameOf = (lane: number): string => (lane === BEND ? 'pb' : lane === PRESSURE ? 'at' : String(lane));
const STANDS = Uint8Array.from({ length: LANES }, (_, lane) => (lane >= 128 || laneStands(lane) ? 1 : 0));
const rests = (plugin: boolean) =>
  Float64Array.from({ length: LANES }, (_, lane) => laneRest(nameOf(lane), plugin) ?? Number.NaN);
const OWN = rests(false);
const PLUGIN = rests(true);

/** Each lane's last value before the cycle, and in it (NaN: none), and whether it has one right at its start. */
const before = new Float64Array(LANES);
const ends = new Float64Array(LANES);
const opens = new Uint8Array(LANES);

export interface Turn {
  start: number;
  end: number;
  /** An exported loop's: what's held and the pedal go around with it. */
  wrap: boolean;
}

/** What one track sends as it goes around, worked out as its events or the cycle come, not as it plays. */
export class LanesBack {
  private seq: Float64Array | null = null;
  private start = 0;
  private end = 0;
  private wrap = false;
  private plugin = false;
  /** Events to send: kind, a, b of each. */
  private readonly list: number[] = [];

  /**
   * For these events and this cycle (`plugin`: an installed plugin plays them). `near`: an event this close
   * before the cycle's start is at it.
   */
  at(seq: Float64Array, c: Turn, plugin: boolean, near: number): readonly number[] {
    const { list } = this;
    if (
      this.seq === seq &&
      this.start === c.start &&
      this.end === c.end &&
      this.wrap === c.wrap &&
      this.plugin === plugin
    )
      return list;
    this.seq = seq;
    this.start = c.start;
    this.end = c.end;
    this.wrap = c.wrap;
    this.plugin = plugin;
    list.length = 0;
    before.fill(Number.NaN);
    ends.fill(Number.NaN);
    opens.fill(0);
    let any = false;
    for (let i = 0; i < seq.length; i += EVENT_SIZE) {
      const frame = seq[i] as number;
      if (frame >= c.end) break;
      const kind = seq[i + 1] as number;
      if (kind !== EV_CC && kind !== EV_BEND && kind !== EV_PRESSURE) continue;
      const a = seq[i + 2] as number;
      const lane = kind === EV_CC ? a : kind === EV_BEND ? BEND : PRESSURE;
      if (!STANDS[lane]) continue;
      any = true;
      const v = kind === EV_CC ? (seq[i + 3] as number) : a;
      if (frame < c.start - near) before[lane] = v;
      else {
        if (frame < c.start + 1) opens[lane] = 1;
        ends[lane] = v;
      }
    }
    if (!any) return list;
    // (a cycle lets the pedal and the bend go as it turns)
    if (!c.wrap) {
      ends[64] = 0;
      ends[BEND] = 0;
    }
    const rest = plugin ? PLUGIN : OWN;
    for (let lane = 0; lane < LANES; lane++) {
      const has = ends[lane] as number;
      if (Number.isNaN(has) || opens[lane]) continue;
      const was = before[lane] as number;
      const v = Number.isNaN(was) ? (rest[lane] as number) : was;
      if (Number.isNaN(v) || v === has) continue;
      if (lane === BEND) list.push(EV_BEND, v, 0);
      else if (lane === PRESSURE) list.push(EV_PRESSURE, v, 0);
      else list.push(EV_CC, lane, v);
    }
    return list;
  }
}
