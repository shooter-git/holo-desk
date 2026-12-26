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

/**
 * Whether a press on a track's strip chooses the track. On the selected one's, a control (its volume, its mute)
 * never does, nor a press beside them while regions of its own are selected.
 */
export function choosesTrack(id: string, control: boolean): boolean {
  const { project, selectedTrack, selectedRegions } = store.get();
  if (id !== selectedTrack) return true;
  const own = project?.tracks.find((t) => t.id === id)?.regions;
  return !control && !own?.some((r) => selectedRegions.includes(r.id));
}

export const regionsMeant = (s: Pick<AppState, 'selectedRegions'> = store.get()): readonly string[] =>
  s.selectedRegions === passed ? [] : s.selectedRegions;
