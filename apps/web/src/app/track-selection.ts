/**
 * Several tracks selected at once: the selected track (the one the keyboard plays and the editor
 * shows) and others with it. A mouse adds one with Ctrl (⌘ on a Mac) and a run of them with Shift; a
 * finger, which has neither, turns on "Select more" in a track's menu and taps them. What's done with
 * them is in the menu of any one of them: a stack made of them all, all of them into a stack, all out.
 */

import { refreshRouting, selectTrack, showNow } from './actions.ts';
import { trackChosen } from './region-choice.ts';
import { shownTracks } from './shown-tracks.ts';
import { type AppState, store, toast } from './store.ts';

/** The tracks selected, in the song's order: the selected one alone, or it and those with it. */
export function selectedTracks(s: AppState = store.get()): string[] {
  const p = s.project;
  if (!p || !s.selectedTrack) return [];
  const chosen = new Set([s.selectedTrack, ...s.moreTracks]);
  return p.tracks.filter((t) => chosen.has(t.id)).map((t) => t.id);
}

/** The tracks a track's menu acts on: the selection, when the track is one of several selected; else the track. */
export function tracksFor(track: string, s: AppState = store.get()): string[] {
  const all = selectedTracks(s);
  return all.length > 1 && all.includes(track) ? all : [track];
}

/**
 * A track into the selection, or out of it (Ctrl-click, or a tap while picking). One added becomes
 * the selected one. The last one stays selected: tapped again, it ends the picking instead.
 */
export function toggleTrack(id: string): void {
  const s = store.get();
  const all = selectedTracks(s);
  if (!all.length) {
    selectTrack(id);
    return;
  }
  trackChosen();
  if (all.includes(id)) {
    const rest = all.filter((x) => x !== id);
    if (!rest.length) {
      if (s.picking) store.set({ picking: false });
      return;
    }
    const lead = id === s.selectedTrack ? (rest.at(-1) as string) : (s.selectedTrack as string);
    store.set({ selectedTrack: lead, moreTracks: rest.filter((x) => x !== lead), selectedNotes: [] });
  } else store.set({ selectedTrack: id, moreTracks: all, selectedNotes: [] });
  refreshRouting();
}

/** Every track shown from the selected one to this one (Shift-click); this one is the selected one then. */
export function selectTrackRange(id: string): void {
  const s = store.get();
  const p = s.project;
  const shown = p ? shownTracks(p.tracks, showNow(s)) : [];
  const from = shown.findIndex((t) => t.id === s.selectedTrack);
  const to = shown.findIndex((t) => t.id === id);
  if (from < 0 || to < 0) {
    selectTrack(id);
    return;
  }
  trackChosen();
  const run = shown.slice(Math.min(from, to), Math.max(from, to) + 1).map((t) => t.id);
  store.set({ selectedTrack: id, moreTracks: run.filter((x) => x !== id), selectedNotes: [] });
  refreshRouting();
}

/** "Select more": taps add tracks to the selection, or take them out, until it's used or another track is chosen. */
export function startPicking(): void {
  store.set({ picking: true });
  toast('Tap more tracks to select them. Hold one of them for what to do with them all');
}

/** The selected track alone again: the others go, and "Select more" with them. */
export function selectOne(): void {
  const s = store.get();
  if (s.moreTracks.length || s.picking) store.set({ moreTracks: [], picking: false });
}
