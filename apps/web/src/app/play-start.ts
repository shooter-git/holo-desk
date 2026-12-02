/**
 * Where Play (or Record) starts, by the cycle and where this device has Play start while it's on: a
 * pure rule, so the transport, the Remote, the agent and the terminal all start in the same place.
 */
import type { Project } from '@holo/session';
import type { CycleFrom } from './store.ts';

/**
 * From `at` (the playhead, or a place asked for). With the cycle off, there. With it on, "playhead":
 * there when it's inside the cycle, else the cycle's start (Record keeps the playhead: a take can
 * start before the cycle). "top": the cycle's start every time, Record too, unless `asked` (a place
 * someone named, as the agent's or the terminal's play from a bar does) is inside the cycle.
 */
export function playStart(
  cycle: Project['cycle'],
  at: number,
  record: boolean,
  from: CycleFrom,
  asked = false,
): number {
  // (a cycle that ends where it starts plays straight through, as the engine has it)
  if (!cycle.on || cycle.end <= cycle.start) return at;
  const inside = at >= cycle.start && at < cycle.end;
  if (from === 'top') return asked && inside ? at : cycle.start;
  if (record) return at;
  return inside ? at : cycle.start;
}

/** Where Stop, pressed while stopped, takes the playhead: the beginning, or the cycle's start when Play starts there. */
export function stopAgain(cycle: Project['cycle'], from: CycleFrom): number {
  return from === 'top' && cycle.on && cycle.end > cycle.start ? cycle.start : 0;
}
