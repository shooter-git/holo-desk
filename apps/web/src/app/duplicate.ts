/**
 * Duplicate in the studio: a track or the selected tracks (its menu, the Mixer strip's, Ctrl D), and
 * a stack (its menu), with or without their parts. The copy is made by the same edit the agent's
 * track_add copy_of and `holo track duplicate` make (edits/copy.ts); it's one undo step, and the
 * copies are selected after it.
 */
import { duplicateStack, duplicateTracks } from '@holo/agent/edits';
import { apply, refreshRouting } from './actions.ts';
import { store, toast } from './store.ts';
import { selectedTracks } from './track-selection.ts';

function after(made: { id: string }[], notes: string[]): void {
  const [first, ...rest] = made;
  if (first) store.set({ selectedTrack: first.id, moreTracks: rest.map((m) => m.id), selectedNotes: [] });
  refreshRouting();
  if (notes.length) toast(`${notes.join('; ')}.`.replace(/^./, (c) => c.toUpperCase()));
}

/** Tracks duplicated, each copy under its original; `parts` false: their sound alone, no regions. */
export function duplicate(ids: readonly string[], parts = true): void {
  const p = store.get().project;
  if (!p || !ids.length) return;
  let copy: ReturnType<typeof duplicateTracks>;
  try {
    copy = duplicateTracks(p, ids, { parts });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return;
  }
  const what = ids.length === 1 ? 'Track' : 'Tracks';
  if (apply(copy.ops, `Duplicate ${what}${parts ? '' : ' Without Parts'}`)) after(copy.made, copy.notes);
}

/** Ctrl D (⌘ D): the selected tracks duplicated, with their parts. */
export function duplicateSelected(): boolean {
  const ids = selectedTracks();
  if (!ids.length) return false;
  duplicate(ids, true);
  return true;
}

/** A stack duplicated as a new stack under it, with its bus. */
export function duplicateStackOf(stackId: string, parts = true): void {
  const p = store.get().project;
  if (!p) return;
  let copy: ReturnType<typeof duplicateStack>;
  try {
    copy = duplicateStack(p, stackId, { parts });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return;
  }
  if (apply(copy.ops, `Duplicate Stack${parts ? '' : ' Without Parts'}`)) after(copy.made, copy.notes);
}
