/**
 * A Score edit as it sounds: its ops, then what its marks make of the tracks' articulations and bows
 * (bakeArticulations: "pizz.", tremolos, short marks, slurs), with what each track is offered by its
 * pack, in one undo step.
 */
import { bakeArticulations } from '@holo/score';
import type { Note, Op } from '@holo/session';
import { apply } from '../app/actions.ts';
import { offersFor } from '../app/note-shaping.ts';
import { store } from '../app/store.ts';

/**
 * Apply a Score edit and what it makes sound: the notes given (to select after) as they are once it's
 * done (a note the marks put on an articulation is a new one, found where it is); null if refused.
 */
export function applyScore(ops: Op[], label: string, notes: readonly Note[] = []): Note[] | null {
  const p = store.get().project;
  if (!p) return null;
  const next = apply([...ops, ...bakeArticulations(p, ops, offersFor)], label);
  if (!next) return null;
  const here = new Set<Note>();
  for (const t of next.tracks) for (const r of t.regions) for (const n of r.notes) here.add(n);
  const again = (n: Note): Note => {
    if (here.has(n)) return n;
    for (const t of next.tracks)
      for (const r of t.regions) for (const m of r.notes) if (m.t === n.t && m.p === n.p && m.d === n.d) return m;
    return n;
  };
  return notes.map(again);
}
