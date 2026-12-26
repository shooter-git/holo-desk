/**
 * The regions Copy and Cut mean: those selected, unless a track was chosen after them (its header, its
 * strip, ↑ ↓). Then it's the track's part that's meant, as when none are selected: a paste leaves what it
 * pasted selected, and the next track copied isn't that one again. They stay selected all the same (Delete,
 * Split and Repeat act on them as ever), and are meant again once pressed.
 */
import { type AppState, store } from './store.ts';

let passed: readonly string[] | null = null;

/** A track was chosen: what's selected now was chosen before it. */
export function trackChosen(): void {
  passed = store.get().selectedRegions;
}

export const regionsMeant = (s: Pick<AppState, 'selectedRegions'> = store.get()): readonly string[] =>
  s.selectedRegions === passed ? [] : s.selectedRegions;
