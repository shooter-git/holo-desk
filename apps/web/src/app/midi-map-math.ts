/**
 * MIDI learn's arithmetic: what a controller's message means for the setting it's mapped to. Plain
 * functions (no studio, no song), so they can be tried on their own.
 *
 * A setting is moved along its travel, 0 to 1: a fader's on the fader law (about 0 dB at 84%), a
 * pan's from left to right, a plugin parameter's along its knob (`fromUnit`: a log scale, steps and
 * choices as the knob has them). A mapping's min and max are a stretch of that travel, and invert
 * turns it round.
 */
import { fromUnit, type MidiMapping, type ParamDef, toUnit } from '@holo/session';
import { dbToFader, faderToDb } from '../ui/fader-law.ts';

/** A channel message as MIDI learn reads it (null: not one a control sends). */
export interface MidiMessage {
  message: 'cc' | 'note' | 'pb';
  /** 1–16. */
  channel: number;
  /** The control's number, the note's key (0 for the pitch bend). */
  number: number;
  /** The control's value 0–127, the note's velocity (0: let go), the bend's 0–16383. */
  value: number;
}

export function readMessage(status: number, d1: number, d2: number): MidiMessage | null {
  const kind = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  if (kind === 0xb0) return { message: 'cc', channel, number: d1, value: d2 };
  if (kind === 0x90) return { message: 'note', channel, number: d1, value: d2 };
  if (kind === 0x80) return { message: 'note', channel, number: d1, value: 0 };
  if (kind === 0xe0) return { message: 'pb', channel, number: 0, value: (d2 << 7) | d1 };
  return null;
}

/** Whether a mapping listens to a message from a port (a 14-bit pair's second control too). */
export function listens(m: MidiMapping, port: string, msg: MidiMessage): boolean {
  if (m.port !== '*' && m.port !== port) return false;
  if (m.channel && m.channel !== msg.channel) return false;
  if (m.message !== msg.message) return false;
  if (m.message === 'pb') return true;
  return msg.number === m.number || (!!m.fine && msg.message === 'cc' && msg.number === m.number + 32);
}

/** How a setting is moved along its travel. */
export type Travel =
  | { kind: 'fader'; floor?: number }
  | { kind: 'pan' }
  | { kind: 'switch' }
  | { kind: 'param'; def: ParamDef }
  | { kind: 'action' };

/** A setting's value at a place on its travel (0 to 1). */
export function valueAt(travel: Travel, u: number): number {
  const x = Math.max(0, Math.min(1, u));
  switch (travel.kind) {
    case 'fader': {
      const db = faderToDb(x);
      const v = db > -0.25 && db < 0.25 ? 0 : Math.round(db * 10) / 10;
      return travel.floor !== undefined && v < travel.floor ? travel.floor : v;
    }
    case 'pan': {
      // (64 steps a side, as the pan knob has; a knob's middle, 63 or 64 of 0–127, is the middle)
      if (Math.abs(x - 0.5) <= 0.5 / 127 + 1e-9) return 0;
      return Math.round((x * 2 - 1) * 64) / 64;
    }
    case 'switch':
    case 'action':
      return x >= 0.5 ? 1 : 0;
    case 'param':
      return fromUnit(travel.def, x);
  }
}

/** Where a setting's value is on its travel (0 to 1). */
export function unitOf(travel: Travel, v: number): number {
  switch (travel.kind) {
    case 'fader':
      return dbToFader(v);
    case 'pan':
      return (Math.max(-1, Math.min(1, v)) + 1) / 2;
    case 'switch':
    case 'action':
      return v >= 0.5 ? 1 : 0;
    case 'param':
      return Math.max(0, Math.min(1, toUnit(travel.def, v)));
  }
}

/** A raw value (0–127, or 0–16383 for 14 bits) to a place on the mapping's stretch of the travel. */
export function placeOf(m: Pick<MidiMapping, 'min' | 'max' | 'invert'>, raw: number, top: number): number {
  let u = Math.max(0, Math.min(1, raw / top));
  if (m.invert) u = 1 - u;
  const lo = m.min ?? 0;
  const hi = m.max ?? 1;
  return lo + u * (hi - lo);
}

/** An endless encoder's message as steps: + up, − down (two's complement: 1 up, 127 down; binary offset: 65 up, 63 down). */
export function stepsOf(relative: 'twos' | 'offset', raw: number): number {
  if (relative === 'twos') return raw < 64 ? raw : raw - 128;
  return raw - 64;
}

/** How far an encoder's step moves a setting along its travel: a step of its own where it has steps, else 1/127. */
export function stepUnit(travel: Travel): number {
  if (travel.kind === 'param' && travel.def.step && travel.def.scale !== 'log')
    return travel.def.step / (travel.def.max - travel.def.min || 1);
  if (travel.kind === 'pan') return 1 / 128;
  return 1 / 127;
}

/**
 * Soft takeover: a knob moves the setting only once it has come to where the setting is, or passed
 * it since its last message (from either side). `last`: where the knob was last (null: not yet).
 */
export function picksUp(setting: number, last: number | null, now: number): boolean {
  if (Math.abs(now - setting) <= 1 / 127 + 1e-9) return true;
  if (last === null) return false;
  return (last - setting) * (now - setting) <= 0;
}
