/**
 * HO[LO] Remote's faders and pans, and its tracks' automation modes, carried out in the studio. A
 * fader arrives as a gesture (begin, moves, end), one undo step a touch as here; on a track in Touch
 * or Latch, ridden as the song plays, it records automation as the Mixer's do (auto-record.ts).
 */
import type { ChannelPatch } from '@holo/session';
import { apply, beginGesture, endGesture, gestureChange } from './actions.ts';
import { setTrackMode } from './auto-record.ts';
import { store } from './store.ts';

/** A remote's `channel` command: `target` (a track's id or "master"), `phase`, and `volume` or `pan`. */
export function remoteChannel(msg: Record<string, unknown>): void {
  const target = String(msg.target ?? '');
  const patch: ChannelPatch = {};
  if (typeof msg.volume === 'number') patch.volume = Math.max(-144, Math.min(6, msg.volume));
  if (typeof msg.pan === 'number') patch.pan = Math.max(-1, Math.min(1, msg.pan));
  if (msg.phase === 'begin') beginGesture(typeof msg.pan === 'number' ? 'Pan' : 'Volume');
  if (Object.keys(patch).length) gestureChange([{ op: 'updateChannel', target, patch }]);
  if (msg.phase === 'end') endGesture();
}

/** A remote's `automation` command: a track to Read or Touch (from its strip). */
export function remoteAutomation(track: string, mode: unknown): void {
  const p = store.get().project;
  if (!p?.tracks.some((t) => t.id === track && !t.inactive)) return;
  setTrackMode(track, mode === 'touch' ? 'touch' : 'read', apply);
}
