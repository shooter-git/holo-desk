/**
 * What the bar's commands (commands.ts) run, and what they read of the studio: the same actions the
 * keys and buttons use. The bar lists them by name; a reply's buttons run one by its id
 * (agent-view.ts), and the agent hears which the studio can run now (agent-commands.ts).
 */
import {
  addSectionAtPlayhead,
  addTrack,
  bounceSong,
  captureRecent,
  deleteSelection,
  locate,
  moveBars,
  moveIntoKey,
  playheadTick,
  quantizeSelection,
  redo,
  repeatRegions,
  saveNow,
  selectAll,
  selectTrack,
  setMonitor,
  setTrackActive,
  splitAtPlayhead,
  stop,
  toggleCycle,
  toggleFullscreen,
  toggleMetronome,
  togglePlay,
  toggleRecord,
  toggleReference,
  toggleStreamingLevel,
  transposeSelection,
  undo,
  updateChannel,
} from './actions.ts';
import { type Actions, type BarState, type Command, commandTable } from './commands.ts';
import { duplicate } from './duplicate.ts';
import { freezeTracks, unfreezeTracks } from './freeze-actions.ts';
import { toggleTyping } from './keys.ts';
import { copyScoreNotes, lastCopied, pasteLast } from './last-copied.ts';
import { isPhone, layoutNow } from './layout.ts';
import { openMatch, selectedRecording } from './match-recording.ts';
import { isKitNow, shownNoteView } from './note-view.ts';
import { regionsMeant } from './region-choice.ts';
import { copySelectedRegions, heldRegions, pasteHeldRegions } from './region-clipboard.ts';
import { copyRollNotes } from './roll-clipboard.ts';
import { leaveStacks, stackSelected } from './stack-actions.ts';
import { type AppState, store } from './store.ts';
import { selectedTracks, selectOne } from './track-selection.ts';

/** What the bar's commands do: the same actions the keys and buttons use. */
export const ACTIONS: Actions = {
  set: (patch) => store.set(patch),
  togglePlay: () => void togglePlay(),
  toggleRecord: () => void toggleRecord(),
  captureRecent,
  addSection: () => void addSectionAtPlayhead(),
  toggleCycle,
  toggleMetronome,
  monitor: setMonitor,
  toggleReference,
  toggleStreamingLevel,
  stop,
  locate,
  moveBars,
  toggleFullscreen,
  toggleTyping,
  undo,
  redo,
  deleteSelection,
  selectAll,
  quantizeSelection,
  splitAtPlayhead,
  repeatRegions,
  copy: () => void (copyScoreNotes(false) || copyRollNotes() || copySelectedRegions()),
  cut: () => void (copyScoreNotes(true) || copyRollNotes(true) || copySelectedRegions(true)),
  paste: () => void pasteLast(),
  pasteSame: () => void pasteHeldRegions({ at: 'same' }),
  transposeSelection,
  moveIntoKey,
  selectTrack,
  setChannel: (track, patch, label) => updateChannel(track, patch, label),
  setActive: (track, active) => setTrackActive(track, active),
  freeze: (track, on) => (on ? void freezeTracks({ tracks: [track] }) : unfreezeTracks([track])),
  newTrack: () => void addTrack({ type: 'synth', preset: 'Soft Keys' }),
  duplicateTracks: (parts) => duplicate(selectedTracks(), parts),
  stackTrack: stackSelected,
  unstackTrack: () => {
    leaveStacks(selectedTracks());
    selectOne();
  },
  save: () => void saveNow(),
  bounce: () => void bounceSong(true),
  stems: () => store.set({ dialog: 'stems' }),
  transposeSong: () => store.set({ dialog: 'transpose' }),
  matchRecording: () => {
    const id = selectedRecording();
    if (id) openMatch(id);
  },
};

/**
 * What the bar reads of the studio, from the studio's state: the notes' view as it's shown (the Step
 * Grid only for a kit), and whether the selected track is one.
 */
export function barStateOf(s: AppState, playhead: number, phone: boolean): BarState {
  return {
    ...s,
    noteView: shownNoteView(s),
    kit: isKitNow(s.project?.tracks.find((t) => t.id === s.selectedTrack)),
    playhead,
    phone,
    copied: lastCopied(),
    regionsHeld: !!heldRegions(),
    // (those still in the song: an undone paste's stay on the list)
    regionsMeant: regionsMeant(s).filter((id) => s.project?.tracks.some((t) => t.regions.some((r) => r.id === id))),
  };
}

/** What the bar reads of the studio, now. */
export function barState(): BarState {
  return barStateOf(store.get(), playheadTick(), isPhone(layoutNow()));
}

/**
 * The commands a reply's button may run: the bar's own, by their fixed ids (not a marker's or a track's,
 * which a go reaches), those the studio can run now.
 */
export function studioCommands(s: BarState = barState()): Command[] {
  return commandTable(s, ACTIONS).filter((c) => !c.id.includes(':') && (c.available?.(s) ?? true));
}
