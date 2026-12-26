/**
 * Key commands (Ctrl stands in for ⌘ off a Mac), and Keyboard Piano: the
 * computer keyboard as a piano when there's no MIDI keyboard to hand.
 */
import { TYPING_PORT } from '@holo/session';
import { midi } from '../audio/midi.ts';
import {
  addTrack,
  bounceSong,
  captureRecent,
  deleteSelection,
  ensureAudio,
  locate,
  moveBars,
  quantizeSelection,
  redo,
  repeatRegions,
  saveNow,
  selectAll,
  selectTrackBeside,
  splitAtPlayhead,
  stop,
  toggleCycle,
  toggleFullscreen,
  toggleMetronome,
  togglePlay,
  toggleRecord,
  transposeSelection,
  undo,
  updateChannel,
} from './actions.ts';
import { duplicateSelected } from './duplicate.ts';
import { spaceIsTransport } from './fields.ts';
import { pressedIn, worksInEditor } from './last-copied.ts';
import { isPhone, layoutNow } from './layout.ts';
import { nudgeSelection, offersFor, setArticulation } from './note-shaping.ts';
import { shownNoteView } from './note-view.ts';
import { agentOnNow, pageCovers, pageDocks, usesPage } from './page-layout.ts';
import { copySelectedRegions, pasteHeldRegions, pastesRegions } from './region-clipboard.ts';
import { copyRollNotes, pasteRollNotes } from './roll-clipboard.ts';
import { stackSelected } from './stack-actions.ts';
import { closeBar, openBar, store } from './store.ts';

export interface KeyCommand {
  keys: string;
  what: string;
  group: string;
}

export const KEY_COMMANDS: KeyCommand[] = [
  { keys: 'Space', what: 'Play or stop', group: 'Transport' },
  { keys: 'R', what: 'Record', group: 'Transport' },
  { keys: 'Shift R', what: 'Capture: keep what was just played', group: 'Transport' },
  { keys: 'C', what: 'Cycle on or off', group: 'Transport' },
  { keys: 'K', what: 'Metronome', group: 'Transport' },
  { keys: 'Return', what: 'Go to the beginning', group: 'Transport' },
  { keys: ', / .', what: 'Back or forward a bar', group: 'Transport' },
  { keys: 'X', what: 'Mixer', group: 'Windows' },
  { keys: 'A', what: 'Automation lanes', group: 'Windows' },
  { keys: 'P', what: 'Piano Roll', group: 'Windows' },
  { keys: 'N', what: 'Score', group: 'Windows' },
  { keys: 'F', what: 'The open editor or Mixer fills the window, or the tracks come back', group: 'Windows' },
  { keys: 'Shift N', what: 'Write in the Score (Esc stops)', group: 'Score' },
  { keys: 'A … G', what: 'A note, in the key, near the last (Shift: add to the chord)', group: 'Score' },
  {
    keys: '1 … 7',
    what: 'Note value: 5 a quarter, 4 an eighth, 6 a half… (not writing: the selected notes’)',
    group: 'Score',
  },
  { keys: '. / ; / 0', what: 'Dotted / triplet / a rest', group: 'Score' },
  { keys: 'T / S / J', what: 'Tie on / slur the selection / respell', group: 'Score' },
  { keys: '← / →', what: 'Move the caret', group: 'Score' },
  { keys: 'Alt 1 / Alt 2', what: 'Voice 1 / 2', group: 'Score' },
  { keys: 'Alt ↑ / Alt ↓', what: 'The selected notes a step up or down, in the key', group: 'Score' },
  {
    keys: 'Ctrl C / Ctrl X / Ctrl V',
    what: 'Copy / cut / paste notes (at the selection, the caret or the playhead)',
    group: 'Score',
  },
  { keys: 'Ctrl Shift F', what: 'Full screen', group: 'Windows' },
  { keys: 'I', what: 'Inspector', group: 'Windows' },
  { keys: 'Y', what: 'Library', group: 'Windows' },
  { keys: 'Ctrl /', what: 'Commands', group: 'Windows' },
  { keys: 'Ctrl K', what: 'Keyboard Piano', group: 'Windows' },
  { keys: '?', what: 'Key commands', group: 'Windows' },
  { keys: 'Ctrl Z / Ctrl Shift Z', what: 'Undo / Redo', group: 'Edit' },
  { keys: 'Delete', what: 'Delete the selection', group: 'Edit' },
  { keys: 'Ctrl A', what: 'Select all', group: 'Edit' },
  {
    keys: 'Ctrl C / Ctrl X',
    what: 'Copy / cut the selected notes or regions (nothing selected: all of the track’s regions are copied)',
    group: 'Edit',
  },
  {
    keys: 'Ctrl V',
    what: 'Paste on the selected track, at the playhead (all of a track’s regions: at the same places)',
    group: 'Edit',
  },
  { keys: 'Ctrl Shift V', what: 'Paste regions at the places they came from', group: 'Edit' },
  { keys: 'Q', what: 'Quantize', group: 'Edit' },
  { keys: 'Ctrl T', what: 'Split at the playhead', group: 'Edit' },
  { keys: 'Ctrl R', what: 'Repeat the region', group: 'Edit' },
  { keys: '↑ / ↓', what: 'Transpose notes (Shift: an octave) or select a track', group: 'Edit' },
  { keys: 'M / S', what: 'Mute or solo the track', group: 'Tracks' },
  { keys: 'Alt Ctrl N', what: 'New track', group: 'Tracks' },
  { keys: 'Ctrl D', what: 'Duplicate the selected tracks, their parts too', group: 'Tracks' },
  { keys: 'Ctrl Shift D', what: 'A new stack with the selected track', group: 'Tracks' },
  { keys: 'Ctrl S', what: 'Save now', group: 'Project' },
  {
    keys: 'Ctrl B',
    what: 'Bounce to a WAV or FLAC file, as Settings › Audio says (the cycle, when it’s on)',
    group: 'Project',
  },
  { keys: 'A S D F… / W E T…', what: 'Keyboard Piano: white and black keys', group: 'Keyboard Piano' },
  { keys: 'Z / X', what: 'Keyboard Piano: octave down / up', group: 'Keyboard Piano' },
  { keys: 'C / V', what: 'Keyboard Piano: softer / harder', group: 'Keyboard Piano' },
];

/** Keyboard Piano's layout: A is C; W, E, T, Y, U, O, P the black keys. */
const TYPING: Record<string, number> = {
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyF: 5,
  KeyT: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12,
  KeyO: 13,
  KeyL: 14,
  KeyP: 15,
  Semicolon: 16,
  Quote: 17,
};

const held = new Map<string, number>();

/** Keyboard Piano on or off (Ctrl K, its button, the bar). */
export function toggleTyping(): void {
  const on = !store.get().typing;
  store.set({ typing: on });
  if (on) midi.addVirtualPort(TYPING_PORT, 'typing');
}

function typingKey(e: KeyboardEvent, down: boolean): boolean {
  const s = store.get();
  if (!s.typing || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (down && e.code === 'KeyZ') {
    store.set({ typingOctave: Math.max(-1, s.typingOctave - 1) });
    return true;
  }
  if (down && e.code === 'KeyX') {
    store.set({ typingOctave: Math.min(8, s.typingOctave + 1) });
    return true;
  }
  if (down && e.code === 'KeyC') {
    store.set({ typingVelocity: Math.max(1, s.typingVelocity - 16) });
    return true;
  }
  if (down && e.code === 'KeyV') {
    store.set({ typingVelocity: Math.min(127, s.typingVelocity + 16) });
    return true;
  }
  const offset = TYPING[e.code];
  if (offset === undefined) return false;
  if (down) {
    if (held.has(e.code)) return true; // key repeat
    void ensureAudio();
    const note = Math.max(0, Math.min(127, (s.typingOctave + 1) * 12 + offset));
    held.set(e.code, note);
    midi.receive(TYPING_PORT, [0x90, note, s.typingVelocity], performance.now());
  } else {
    const note = held.get(e.code);
    if (note === undefined) return false;
    held.delete(e.code);
    midi.receive(TYPING_PORT, [0x80, note, 0], performance.now());
  }
  return true;
}

function editing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.tagName) return false;
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

/** Focus is in a menu or a dialog: its own buttons answer the keys, so the studio's shortcuts wait. */
function inPopup(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.('[role="dialog"], [role="menu"], .view-menu');
}

/** A button reached with the keyboard (it shows its focus ring): Enter is its, not the transport's (Space never is). */
function keyboardFocusedButton(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || (el.tagName !== 'BUTTON' && el.tagName !== 'A')) return false;
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

/** A view that takes keys first while it's active (the Score while writing): true when the key was its. */
export type KeyScope = (e: KeyboardEvent) => boolean;
let scope: KeyScope | null = null;

/** Give keys to a view first (null to take them back). */
export function setKeyScope(fn: KeyScope | null): void {
  scope = fn;
}

/**
 * A window is up over the whole studio (Print, Scan): the studio can't be seen, so its keys wait as
 * they do under a dialog, wherever the keyboard is (on nothing at all, after a click on the window's
 * background).
 */
function covered(): boolean {
  const s = store.get();
  return s.printView !== null || s.scanView !== null;
}

function selectedTrackId(): string | null {
  return store.get().selectedTrack;
}

/**
 * The bar from the keyboard: open (not over the start screen) or closed. The page (a phone's, a
 * tablet's, or a desktop's dock) is under a dialog and Print, so it doesn't open while one is up; a
 * desktop's bar opens over them. The page opens over Scan, whose header carries the Commands button.
 * A dock stays out while the studio is worked in, so from the studio the keys go to its field first:
 * pressed again there, it slides in.
 */
function toggleBar(): void {
  const s = store.get();
  const layout = layoutNow();
  const agentOn = agentOnNow();
  if (s.bar) {
    const field = pageDocks(layout, agentOn)
      ? document.querySelector<HTMLElement>('.talk-room:not([inert]) .talk-page .field textarea')
      : null;
    if (field && !field.closest('.talk-page')?.contains(document.activeElement)) field.focus({ preventScroll: true });
    else closeBar();
  } else if (s.audioReady && !(usesPage(layout, agentOn) && (s.dialog || s.printView))) openBar();
}

/**
 * Whether the bar keeps the studio's keys: the bar always (it's over everything); the page while it
 * covers the studio (a phone held upright), is over Scan, or has the keyboard, unless something is over
 * it (a dialog, Print, or one of the studio's windows opened after it): that takes the keys first,
 * Escape closing it before the page. A sheet or a dock beside the studio leaves them to it otherwise.
 */
function barHasKeys(target: EventTarget | null): boolean {
  const layout = layoutNow();
  if (!usesPage(layout, agentOnNow())) return true;
  const s = store.get();
  const under = (s.plugin || s.synth || s.stage) && document.querySelector('.talk-room[data-below]');
  if (s.dialog || s.printView || under) return false;
  return pageCovers(layout) || s.scanView !== null || !!(target as Element | null)?.closest?.('.talk-page');
}

function onKeyDown(e: KeyboardEvent): void {
  // the bar: Ctrl / (⌘ / on a Mac) from anywhere, a field or a menu included, and from the bar's own
  // field to close it. By the key, not its code: on some layouts the key coded Slash types "-". Not
  // with Alt, which with Ctrl is AltGr, typing a "/" of its own on some layouts
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/') {
    e.preventDefault();
    if (!e.repeat) toggleBar();
    return;
  }
  // the bar keeps the keys while it's open: the studio's shortcuts (Space, Delete, the letters) wait
  if (store.get().bar && barHasKeys(e.target)) {
    if (e.key === 'Escape') closeBar();
    return;
  }
  // an Escape a menu took (it closed itself) goes no further: the dialog it was opened in stays open,
  // and what's selected stays selected
  if (e.key === 'Escape' && e.defaultPrevented) return;
  if (spaceIsTransport(e, !!store.get().dialog || covered())) {
    // the browser's own Space (pressing the focused button, ticking a box, opening a list) is held back,
    // and a held Space plays or stops once
    e.preventDefault();
    if (!e.repeat) void togglePlay();
    return;
  }
  if (editing(e.target)) return;
  const s = store.get();
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const over = covered();
  // a menu, a dialog or a window over the studio is up: only Escape, ? (the key commands, so it toggles
  // off) and undo/redo reach the studio behind it; Delete would delete, Enter would cancel the button
  // being pressed
  if (inPopup(e.target) || s.dialog || over) {
    if (key !== 'Escape' && key !== '?' && !(ctrl && (key === 'z' || key === 'y'))) return;
  } else if (key === 'Enter' && keyboardFocusedButton(e.target)) return;
  // regions copied after any notes were are what Ctrl V pastes, whichever editor is open (with Shift, at
  // the places they came from)
  if (ctrl && !e.altKey && key === 'v' && pastesRegions() && !inPopup(e.target) && !s.dialog && !over) {
    e.preventDefault();
    if (!e.repeat) pasteHeldRegions(e.shiftKey ? { at: 'same' } : {});
    return;
  }
  if (scope && !inPopup(e.target) && !s.dialog && !over && scope(e)) {
    e.preventDefault();
    return;
  }
  if (typingKey(e, true)) {
    e.preventDefault();
    return;
  }
  let handled = true;
  if (ctrl && e.altKey && key === 'n') addTrack({ type: 'synth', preset: 'Soft Keys' });
  else if (ctrl && e.shiftKey && key === 'f') toggleFullscreen();
  else if (ctrl && e.shiftKey && key === 'd') stackSelected();
  // (the selected tracks duplicated, each under its own: their parts too)
  else if (ctrl && !e.altKey && key === 'd') handled = duplicateSelected();
  else if (ctrl && key === 'z') e.shiftKey ? redo() : undo();
  else if (ctrl && key === 'y') redo();
  else if (ctrl && key === 's') void saveNow();
  else if (ctrl && key === 'b') void bounceSong(true);
  // the Piano Roll's notes: copied or cut, and pasted at the playhead on the selected track
  else if (ctrl && !e.altKey && key === 'v') handled = rollShown(s) && pasteRollNotes();
  else if (ctrl && !e.altKey && (key === 'c' || key === 'x'))
    // no notes selected there: the regions (words selected on the page are the browser's to copy; and
    // Ctrl X in an editor is never for the region it's in)
    handled =
      (rollShown(s) && copyRollNotes(key === 'x')) ||
      (!e.shiftKey &&
        !e.repeat &&
        !wordsSelected() &&
        !(key === 'x' && s.editor && (worksInEditor() || (s.editor === 'piano' && s.selectedNotes.length > 0))) &&
        copySelectedRegions(key === 'x'));
  else if (ctrl && key === 'a') selectAll();
  else if (ctrl && key === 't') splitAtPlayhead();
  else if (ctrl && key === 'r') repeatRegions();
  else if (ctrl && key === 'k') toggleTyping();
  else if (ctrl) handled = false;
  else if (e.code === 'Space') void togglePlay();
  else if (key === 'r' && e.shiftKey) captureRecent();
  else if (key === 'r') void toggleRecord();
  else if (key === 'c') toggleCycle();
  else if (key === 'k') toggleMetronome();
  else if (key === 'Enter' || key === 'Home') {
    if (s.playing) stop();
    locate(0);
  } else if (key === ',') moveBars(-1);
  else if (key === '.') moveBars(1);
  else if (key === 'a') store.set({ automationView: !s.automationView });
  else if (key === 'x') store.set({ editor: s.editor === 'mixer' ? null : 'mixer', mobileTab: 'mixer' });
  else if (key === 'p') {
    // (P closes the Piano Roll when it's what is showing: a kit's Step Grid gives way to it first)
    const open = s.editor === 'piano' && shownNoteView(s) === 'roll';
    store.set({ editor: open ? null : 'piano', noteView: 'roll', mobileTab: 'editor' });
  } else if (key === 'n' && e.shiftKey) {
    // write in the Score
    store.set({ editor: 'piano', noteView: 'score', scoreWrite: true, mobileTab: 'editor' });
  } else if (key === 'n') {
    const open = s.editor === 'piano' && s.noteView === 'score';
    store.set({ editor: open ? null : 'piano', noteView: 'score', mobileTab: 'editor' });
  } else if (key === 'f' && s.editor && !isPhone(layoutNow())) {
    // the editor open on its own, filling the middle, or back under the tracks (a phone's are on their own already)
    store.set({ editorFull: !s.editorFull });
  } else if (key === 'i') store.set({ inspector: !s.inspector });
  else if (key === 'y') store.set({ library: !s.library });
  else if (key === '?') store.set({ dialog: s.dialog === 'shortcuts' ? null : 'shortcuts' });
  else if (key === 'q') quantizeSelection();
  else if (key === 'Delete' || key === 'Backspace') deleteSelection();
  else if (key === 'Escape') {
    // (a window over the studio closes itself: what's selected behind it stays selected)
    // (and several tracks selected go back to the selected one alone)
    if (!over)
      store.set({
        selectedNotes: [],
        selectedRegions: [],
        dialog: null,
        plugin: null,
        stage: null,
        moreTracks: [],
        picking: false,
      });
  } else if (key === 'm' || key === 's') {
    const id = selectedTrackId();
    const t = s.project?.tracks.find((x) => x.id === id);
    // (an inactive track's mute and solo wait until it's on again)
    if (t && !t.inactive)
      updateChannel(
        t.id,
        key === 'm' ? { mute: !t.channel.mute } : { solo: !t.channel.solo },
        key === 'm' ? 'Mute' : 'Solo',
      );
  } else if (/^[1-7]$/.test(key) && !e.shiftKey && !e.altKey && s.selectedNotes.length && rollShown(s)) {
    // the selected notes onto the track's articulations, in the order its menus list them (the Step
    // Grid's own 1 to 4 are its, while it has the keys)
    const t = s.project?.tracks.find((x) => x.id === s.selectedTrack);
    const offer = offersFor(t)[Number(key) - 1];
    if (offer) setArticulation(offer.kind);
    else handled = false;
  } else if ((key === 'ArrowLeft' || key === 'ArrowRight') && s.selectedNotes.length && rollShown(s)) {
    // the selected notes by the grid's step (Alt: a quarter of it; Shift: a bar)
    nudgeSelection(key === 'ArrowRight' ? 1 : -1, { fine: e.altKey, bar: e.shiftKey });
  } else if (key === 'ArrowUp' || key === 'ArrowDown') {
    const up = key === 'ArrowUp';
    if (s.selectedNotes.length) transposeSelection((up ? 1 : -1) * (e.shiftKey ? 12 : 1));
    else selectTrackBeside(up);
  } else handled = false;
  if (handled) e.preventDefault();
}

/** Text is selected on the page (a reply's, a dialog's): Ctrl C copies it. */
const wordsSelected = (): boolean => {
  const at = window.getSelection?.();
  return !!at && !at.isCollapsed && at.toString().trim() !== '';
};

/** The Piano Roll is the note view in front. */
const rollShown = (s: ReturnType<typeof store.get>): boolean => s.editor === 'piano' && shownNoteView(s) === 'roll';

function onKeyUp(e: KeyboardEvent): void {
  // a button or a box acts as Space comes up: it was the transport's, so they don't
  if (spaceIsTransport(e, !!store.get().dialog || covered())) {
    e.preventDefault();
    return;
  }
  if (typingKey(e, false)) e.preventDefault();
}

/** Lost focus: release every typed note so none hangs. */
function onBlur(): void {
  for (const note of held.values()) midi.receive(TYPING_PORT, [0x80, note, 0], performance.now());
  held.clear();
}

/**
 * Where the studio is pressed: in an editor or not (what Ctrl X takes). Its tracks have no words to select,
 * so words selected in a reply would stay so, and be what Ctrl C copies: a press there lets go of them.
 */
function onPress(e: PointerEvent): void {
  const at = e.target as Element | null;
  if (!at?.closest) return;
  const tracks = at.closest('.tracks');
  // (the splitter over an editor is the tracks' as much)
  if (tracks || (at.closest('.editor-pane') && !at.closest('.splitter'))) pressedIn(!tracks);
  if (tracks && !editing(at) && wordsSelected()) window.getSelection()?.removeAllRanges();
}

export function installKeys(): () => void {
  window.addEventListener('pointerdown', onPress, true);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('pointerdown', onPress, true);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  };
}
