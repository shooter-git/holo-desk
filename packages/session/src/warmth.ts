/**
 * Console Warmth, as the song has it: whether it's heard, where each strip takes it, and its settings
 * in words. The sound itself is the engine's (warmth.ts); the graph puts it on each strip (compile.ts).
 */
import type { Channel, Project, Warmth, WarmthPlace } from './types.ts';

/** What switching it on for the first time sets: two steps of tape, the usual place to start. */
export const WARMTH_START: Warmth = { drive: -2, tone: 0 };

/** Its settings when it's heard (switched on, with some drive); null when it adds nothing. */
export function warmthHeard(project: Pick<Project, 'warmth'>): Warmth | null {
  const w = project.warmth;
  return w && !w.off && Math.round(w.drive) !== 0 ? w : null;
}

/** Where a strip takes it: what it says, or a track's after its plugins and a bus's not at all; never Stereo Out. */
export function warmthPlace(channel: Pick<Channel, 'warmth'>, kind: 'track' | 'bus' | 'master'): WarmthPlace {
  if (kind === 'master') return 'off';
  return channel.warmth ?? (kind === 'track' ? 'after' : 'off');
}

/** Drive in words: "tape 2", "valves 3", "none". */
export function warmthDriveText(drive: number): string {
  const d = Math.round(drive);
  return d === 0 ? 'none' : d < 0 ? `tape ${-d}` : `valves ${d}`;
}

/** Tone in words: "darker 1", "brighter 2", "middle". */
export function warmthToneText(tone: number): string {
  const t = Math.round(tone);
  return t === 0 ? 'middle' : t < 0 ? `darker ${-t}` : `brighter ${t}`;
}

/** The whole setting in words: "off", or e.g. "tape 2, tone brighter 1". */
export function warmthText(w: Warmth | undefined): string {
  if (!w || w.off) return 'off';
  return `${warmthDriveText(w.drive)}, tone ${warmthToneText(w.tone)}`;
}
