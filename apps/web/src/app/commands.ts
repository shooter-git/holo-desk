/**
 * The bar's commands (Ctrl /): what the studio's keys do and a little more (go to a marker or a bar,
 * select a track, the dialogs), found by name. The table is built from the studio's state and the
 * actions it runs, both passed in, so it holds no browser and can be tried on its own: the bar
 * (ui/Bar.tsx) passes the real ones.
 */
import { MONITOR_MODES, type MonitorMode } from '@holo/engine';
import {
  firstBar,
  freezeRefusal,
  frozenState,
  meterAt,
  type Note,
  PPQ,
  type Project,
  parsePosition,
  scaleAt,
  ticksPerBeat,
  tickToBarBeat,
} from '@holo/session';
import { type Field, rank, words } from '../ui/search.ts';
import type { AppState } from './store.ts';

/** Each Listen mode, as "Listen as …" says it. */
const MONITOR_WORDS: Record<MonitorMode, string> = {
  off: 'the mix as it is',
  mono: 'one speaker (mono)',
  side: 'the side only',
  phone: "a phone's speaker",
  laptop: "a laptop's speakers",
  earbuds: 'earbuds',
  car: 'a car',
};

/** The Freeze command's title for a track: Freeze, Unfreeze (it plays its render), or Freeze again (edited since). */
function freezeTitle(s: BarState, id: string, name: string): string {
  const state = s.project ? frozenState(s.project, id) : 'live';
  if (state === 'fresh') return `Unfreeze ${name}`;
  if (state === 'stale' || state === 'missing') return `Freeze ${name} again`;
  return `Freeze ${name}`;
}

/** What the bar reads of the studio: its state, where the playhead is, and whether it's laid out for a phone. */
export type BarState = Pick<
  AppState,
  | 'project'
  | 'selectedTrack'
  | 'selectedRegions'
  | 'selectedNotes'
  | 'editor'
  | 'editorFull'
  | 'noteView'
  | 'inspector'
  | 'library'
  | 'automationView'
  | 'playing'
  | 'recording'
  | 'typing'
  | 'undo'
  | 'redo'
  | 'bouncing'
  | 'rollKey'
  | 'rollSnap'
  | 'rollOthers'
  | 'captureReady'
  | 'show'
  | 'monitor'
  | 'referenceOn'
  | 'streamingLevel'
  | 'cycleFrom'
> & {
  playhead: number;
  phone: boolean;
  /** Whether the selected track is a kit (its notes can be shown as steps). */
  kit?: boolean;
  /** Tracks selected along with the selected one (none, where it's left out). */
  moreTracks?: string[];
  /** Tracks being frozen on the host now, by id (a studio's bar passes it; nothing is, where it's left out). */
  freezing?: AppState['freezing'];
  /** What was copied last and is there to paste, and whether any regions are (nothing, where they're left out). */
  copied?: 'notes' | 'regions' | null;
  regionsHeld?: boolean;
  /** The regions Copy and Cut mean (region-choice.ts): those selected, where it's left out. */
  regionsMeant?: readonly string[];
  /** What this device's bounces are written as (a WAV, where it's left out). */
  bounceAs?: AppState['bounceAs'];
};

/** What the commands do: the studio's own actions (actions.ts, and the store's toggles as keys.ts sets them). */
export interface Actions {
  set(patch: Partial<AppState>): void;
  togglePlay(): void;
  toggleRecord(): void;
  captureRecent(): void;
  /** A section started at the playhead's bar (a marker there), with the Arrangement lane shown. */
  addSection(): void;
  toggleCycle(): void;
  toggleMetronome(): void;
  /** Listen as a mode (after the master, on this device), or "off". */
  monitor(mode: MonitorMode): void;
  /** Listen's A/B: the reference in place of the mix, or back. */
  toggleReference(): void;
  /** Listen at streaming level, or as it is. */
  toggleStreamingLevel(): void;
  stop(): void;
  locate(tick: number): void;
  moveBars(bars: number): void;
  toggleFullscreen(): void;
  toggleTyping(): void;
  undo(): void;
  redo(): void;
  deleteSelection(): void;
  selectAll(): void;
  quantizeSelection(): void;
  splitAtPlayhead(): void;
  repeatRegions(): void;
  /** The selected notes or regions copied or cut (none selected: the selected tracks' regions copied). */
  copy(): void;
  cut(): void;
  /** What was copied last pasted on the selected track, or regions at the places they came from. */
  paste(): void;
  pasteSame(): void;
  transposeSelection(semitones: number): void;
  moveIntoKey(): void;
  selectTrack(id: string): void;
  setChannel(track: string, patch: { mute?: boolean; solo?: boolean }, label: string): void;
  /** Switch a track on or off (Make Inactive): one undo step. */
  setActive(track: string, active: boolean): void;
  /** Freeze a track (rendered on the host, then frozen to its render as one undo step), or unfreeze it. */
  freeze(track: string, on: boolean): void;
  newTrack(): void;
  /** The selected tracks duplicated, each under its own (`parts` false: their sound alone). */
  duplicateTracks(parts: boolean): void;
  /** The selected track in a new stack of its own, or taken out of the stack it's in. */
  stackTrack(): void;
  unstackTrack(): void;
  save(): void;
  bounce(): void;
  /** Open Export stems (the dialog shows what the host would make before it's asked). */
  stems(): void;
  /** Open Transpose song… (what it moves, leaves and warns of is shown before it's applied). */
  transposeSong(): void;
  /** Open Match the song to this recording…, for the one selected. */
  matchRecording(): void;
}

export interface Command {
  /** Unique in a table: a marker's and a track's carry their own id. */
  id: string;
  title: string;
  /** Where it belongs ("Transport", "Edit"…): searched too, but a match counts for less than in the title. */
  group: string;
  /** The keys that do the same, as the Key commands list writes them. */
  keys?: string;
  /** Shown where the keys would be, on a row that has none: the bar a marker is at. */
  note?: string;
  /** A light before its title, in this colour ('' is the lamp's own): a panel the agent made. */
  lamp?: string;
  /** More words it's found by ("export" for Bounce), counted as the group is. */
  also?: string;
  /** Whether it can do anything now (what it acts on is there); always, when not given. */
  available?: (s: BarState) => boolean;
  /** The bar stays open after it runs: what it starts shows there. */
  keepOpen?: boolean;
  run: () => void;
}

/** What the bar offers besides the studio's commands (the agent's, while it's on for this device). */
export interface Extra {
  /** Offered first before anything is typed (what fits the window open: a scan's tasks). */
  suggest?: Command[];
  /** Commands found by name like the others. */
  commands?: Command[];
  /** A row that sends what was typed as a request: last, or first when no command fits the words well. */
  ask?: (text: string) => Command;
}

/** How well a command must match what's typed to come before the request row: its title's words, typed. */
const WELL = 0.9;

/** The most rows the bar lists: a short list to read at a glance, not a menu to scroll. */
export const MAX_ROWS = 8;

/** A group's match counts for less than the title's, as a pack's name does in the Library. */
const GROUP_WEIGHT = 0.4;
/** The group of the panels the agent has made, and the most of them listed: the studio's commands keep their room. */
export const PANELS = 'Panels';
const PANELS_MOST = 3;

const song = (s: BarState) => s.project !== null;
const someNotes = (s: BarState) => s.selectedNotes.length > 0;
const someRegions = (s: BarState) => s.selectedRegions.length > 0;
const meant = (s: BarState) => (s.regionsMeant ?? s.selectedRegions).length;
const selected = (s: BarState) => s.project?.tracks.find((t) => t.id === s.selectedTrack) ?? null;
/** The tracks selected: the selected one, and any selected with it. */
const chosen = (s: BarState) =>
  s.project?.tracks.filter((t) => t.id === s.selectedTrack || s.moreTracks?.includes(t.id)) ?? [];

/** The regions the edits act on: the selected ones, or else every region of the selected track. */
function regionsInPlay(s: BarState) {
  const p = s.project;
  if (!p) return [];
  const all = p.tracks.flatMap((t) => t.regions);
  if (s.selectedRegions.length) return all.filter((r) => s.selectedRegions.includes(r.id));
  return selected(s)?.regions ?? [];
}

/** Whether Split would cut something: the playhead inside one of those regions. */
function splits(s: BarState): boolean {
  return regionsInPlay(s).some((r) => s.playhead > r.start && s.playhead < r.start + r.length);
}

/** Whether the song has a key (its text names one, or it has key points). */
function keyed(s: BarState): boolean {
  return !!s.project && (scaleAt(s.project, 0) !== null || (s.project.keys?.length ?? 0) > 0);
}

/** Whether Quantize has notes to move: the selected ones, or those in the regions it acts on. */
function quantizes(s: BarState): boolean {
  return someNotes(s) || regionsInPlay(s).some((r) => r.notes.length > 0);
}

/**
 * The panes, opened and closed as their keys do (X, P, N, and F for the editor on its own), and the
 * tracks on their own; a phone shows one at a time, so they go to its tab.
 */
function panes(s: BarState, act: Actions): Command[] {
  const notes = (view: 'roll' | 'score' | 'steps') => () => {
    if (s.phone) act.set({ noteView: view, mobileTab: 'editor' });
    else {
      const open = s.editor === 'piano' && s.noteView === view;
      act.set({ editor: open ? null : 'piano', noteView: view, mobileTab: 'editor' });
    }
  };
  return [
    {
      // the tracks on their own, as the control bar's Tracks button has them: whatever editor is open closes
      id: 'tracks',
      title: 'Tracks',
      group: 'Windows',
      also: 'arrangement timeline regions on their own alone',
      run: () => act.set(s.phone ? { mobileTab: 'tracks' } : { editor: null, mobileTab: 'tracks' }),
    },
    {
      id: 'mixer',
      title: 'Mixer',
      group: 'Windows',
      keys: 'X',
      also: 'mix levels faders',
      run: () =>
        act.set(
          s.phone ? { mobileTab: 'mixer' } : { editor: s.editor === 'mixer' ? null : 'mixer', mobileTab: 'mixer' },
        ),
    },
    { id: 'piano-roll', title: 'Piano Roll', group: 'Windows', keys: 'P', also: 'notes editor', run: notes('roll') },
    { id: 'score', title: 'Score', group: 'Windows', keys: 'N', also: 'notation sheet music', run: notes('score') },
    {
      id: 'step-grid',
      title: 'Step Grid',
      group: 'Windows',
      also: 'drums pattern sequencer beat steps',
      available: (x) => x.kit === true,
      run: notes('steps'),
    },
    {
      // the open editor on its own, the tracks out of sight, or back under them (a phone's are on their own already)
      id: 'editor-full',
      title: s.editorFull
        ? 'Show the tracks again'
        : `Fill the window with the ${s.editor === 'mixer' ? 'Mixer' : 'editor'}`,
      group: 'Windows',
      keys: 'F',
      also: 'maximize maximise alone only on its own hide tracks bigger expand',
      available: (x) => !x.phone && x.editor !== null,
      run: () => act.set({ editorFull: !s.editorFull }),
    },
    {
      id: 'score-write',
      title: 'Write in the Score',
      group: 'Score',
      keys: 'Shift N',
      also: 'notation enter notes',
      available: song,
      run: () => act.set({ editor: 'piano', noteView: 'score', scoreWrite: true, mobileTab: 'editor' }),
    },
    {
      id: 'automation',
      title: 'Automation lanes',
      group: 'Windows',
      keys: 'A',
      run: () => act.set({ automationView: !s.automationView }),
    },
    {
      id: 'inspector',
      title: 'Inspector',
      group: 'Windows',
      keys: 'I',
      // a phone has no room for it beside the tracks
      available: (x) => !x.phone,
      run: () => act.set({ inspector: !s.inspector }),
    },
    {
      id: 'library',
      title: 'Library',
      group: 'Windows',
      keys: 'Y',
      also: 'sounds instruments packs',
      run: () => act.set(s.phone ? { mobileTab: 'library' } : { library: !s.library }),
    },
  ];
}

/**
 * Every command the bar knows, for the studio as it is now: the titles say what each will do ("Mute
 * Piano", "Undo Quantize"), and `available` says whether it can.
 */
export function commandTable(s: BarState, act: Actions): Command[] {
  const p = s.project;
  const track = selected(s);
  const lastUndo = s.undo[s.undo.length - 1]?.label;
  const lastRedo = s.redo[s.redo.length - 1]?.label;
  const regions = s.selectedRegions.length;
  const table: Command[] = [
    // transport
    {
      id: 'play',
      title: s.playing ? 'Stop' : 'Play',
      group: 'Transport',
      keys: 'Space',
      also: 'play stop start pause',
      available: song,
      run: act.togglePlay,
    },
    {
      id: 'record',
      title: s.recording ? 'Stop recording' : 'Record',
      group: 'Transport',
      keys: 'R',
      available: song,
      run: act.toggleRecord,
    },
    {
      id: 'capture',
      title: 'Capture what was just played',
      group: 'Transport',
      keys: 'Shift R',
      also: 'keep retrospective record flashback',
      available: (x) => x.project !== null && !x.recording,
      run: act.captureRecent,
    },
    {
      id: 'section-add',
      title: 'Add a section at the playhead',
      group: 'Edit',
      also: 'marker arrangement verse chorus part',
      available: song,
      run: act.addSection,
    },
    {
      id: 'lane-arrangement',
      title: s.show.arrangement ? 'Hide the Arrangement lane' : 'Show the Arrangement lane',
      group: 'Windows',
      also: 'sections markers arranger global tracks',
      available: song,
      run: () => act.set({ show: { ...s.show, arrangement: !s.show.arrangement } }),
    },
    {
      id: 'lane-chords',
      title: s.show.chordLane ? 'Hide the Chords lane' : 'Show the Chords lane',
      group: 'Windows',
      also: 'chord symbols harmony global tracks',
      available: song,
      run: () => act.set({ show: { ...s.show, chordLane: !s.show.chordLane } }),
    },
    {
      id: 'lane-tempo',
      title: s.show.tempoLane ? 'Hide the Tempo lane' : 'Show the Tempo lane',
      group: 'Windows',
      also: 'tempo changes rit accel ritardando accelerando time signature meter bpm global tracks',
      available: song,
      run: () => act.set({ show: { ...s.show, tempoLane: !s.show.tempoLane } }),
    },
    {
      id: 'cycle',
      title: 'Cycle on or off',
      group: 'Transport',
      keys: 'C',
      also: 'loop',
      available: song,
      run: act.toggleCycle,
    },
    {
      // where Play starts while the cycle is on, on this device (the Cycle button's right-click has it too)
      id: 'cycle-from',
      title:
        s.cycleFrom === 'top'
          ? 'Cycle: Play starts where the playhead is'
          : 'Cycle: Play starts at the top of the cycle',
      group: 'Transport',
      also: 'loop locator return start beginning teal yellow',
      available: song,
      run: () => act.set({ cycleFrom: s.cycleFrom === 'top' ? 'playhead' : 'top' }),
    },
    { id: 'metronome', title: 'Metronome', group: 'Transport', keys: 'K', also: 'click', run: act.toggleMetronome },
    // Listen: the mix as one speaker, its side, or a rough stand-in for where it will be heard
    ...MONITOR_MODES.map(
      (mode): Command => ({
        id: `listen-${mode}`,
        title: mode === 'off' ? 'Listen off: hear it as it is' : `Listen as ${MONITOR_WORDS[mode]}`,
        group: 'Listen',
        also: 'monitor check translation hear as speaker',
        available: (st) => st.monitor !== mode,
        run: () => act.monitor(mode),
      }),
    ),
    {
      id: 'listen-reference',
      title: 'Listen: switch to the reference and back (A/B)',
      group: 'Listen',
      also: 'reference compare ab released song',
      // (an audio track playing a recording, on: the one chosen, or one to take)
      available: (st) =>
        st.referenceOn ||
        !!st.project?.tracks.some((t) => t.kind === 'audio' && !t.inactive && t.regions.some((g) => g.audio)),
      run: act.toggleReference,
    },
    {
      id: 'listen-streaming',
      title: 'Listen at streaming level (as Spotify plays it)',
      group: 'Listen',
      also: 'loudness normalization spotify lufs -14',
      run: act.toggleStreamingLevel,
    },
    {
      id: 'go-to-start',
      title: 'Go to the beginning',
      group: 'Transport',
      keys: 'Return',
      also: 'start rewind',
      available: song,
      run: () => {
        if (s.playing) act.stop();
        act.locate(0);
      },
    },
    {
      id: 'bar-back',
      title: 'Back a bar',
      group: 'Transport',
      keys: ',',
      available: song,
      run: () => act.moveBars(-1),
    },
    {
      id: 'bar-forward',
      title: 'Forward a bar',
      group: 'Transport',
      keys: '.',
      available: song,
      run: () => act.moveBars(1),
    },

    // windows
    ...panes(s, act),
    {
      id: 'fullscreen',
      title: 'Full screen',
      group: 'Windows',
      keys: 'Ctrl Shift F',
      also: 'fullscreen',
      run: act.toggleFullscreen,
    },
    {
      id: 'typing',
      title: 'Keyboard Piano',
      group: 'Windows',
      keys: 'Ctrl K',
      also: 'computer keyboard piano',
      // it plays from a computer's keyboard, which a phone hasn't
      available: (x) => !x.phone,
      run: act.toggleTyping,
    },
    {
      id: 'shortcuts',
      title: 'Key commands',
      group: 'Windows',
      keys: '?',
      also: 'shortcuts keyboard',
      available: (x) => !x.phone,
      run: () => act.set({ dialog: 'shortcuts' }),
    },

    // edit
    {
      id: 'undo',
      title: lastUndo ? `Undo ${lastUndo}` : 'Undo',
      group: 'Edit',
      keys: 'Ctrl Z',
      available: (x) => x.undo.length > 0,
      run: act.undo,
    },
    {
      id: 'redo',
      title: lastRedo ? `Redo ${lastRedo}` : 'Redo',
      group: 'Edit',
      keys: 'Ctrl Shift Z',
      available: (x) => x.redo.length > 0,
      run: act.redo,
    },
    {
      id: 'quantize',
      title: someNotes(s) || regions ? 'Quantize the selection' : 'Quantize the track',
      group: 'Edit',
      keys: 'Q',
      also: 'grid timing',
      available: quantizes,
      run: act.quantizeSelection,
    },
    {
      id: 'copy',
      title: someNotes(s)
        ? 'Copy the notes'
        : meant(s)
          ? `Copy the region${meant(s) > 1 ? 's' : ''}`
          : 'Copy the track’s regions',
      group: 'Edit',
      keys: 'Ctrl C',
      also: 'clipboard part another track',
      available: (x) => someNotes(x) || regionsInPlay(meant(x) ? x : { ...x, selectedRegions: [] }).length > 0,
      run: act.copy,
    },
    {
      id: 'cut',
      title: someNotes(s) ? 'Cut the notes' : `Cut the region${meant(s) > 1 ? 's' : ''}`,
      group: 'Edit',
      keys: 'Ctrl X',
      also: 'clipboard move',
      available: (x) => someNotes(x) || meant(x) > 0,
      run: act.cut,
    },
    {
      id: 'paste',
      title: 'Paste on the selected track',
      group: 'Edit',
      keys: 'Ctrl V',
      also: 'clipboard copied regions notes',
      available: (x) => song(x) && !!x.copied,
      run: act.paste,
    },
    {
      id: 'paste-same',
      title: 'Paste the regions at the same places',
      group: 'Edit',
      keys: 'Ctrl Shift V',
      also: 'clipboard copied',
      available: (x) => song(x) && !!x.regionsHeld,
      run: act.pasteSame,
    },
    {
      id: 'repeat',
      title: regions > 1 ? 'Repeat the regions' : 'Repeat the region',
      group: 'Edit',
      keys: 'Ctrl R',
      also: 'copy duplicate loop',
      available: someRegions,
      run: act.repeatRegions,
    },
    {
      id: 'split',
      title: 'Split at the playhead',
      group: 'Edit',
      keys: 'Ctrl T',
      also: 'cut',
      available: splits,
      run: act.splitAtPlayhead,
    },
    {
      id: 'transpose-up',
      title: 'Transpose up a semitone',
      group: 'Edit',
      keys: '↑',
      also: 'pitch higher',
      available: someNotes,
      run: () => act.transposeSelection(1),
    },
    {
      id: 'transpose-down',
      title: 'Transpose down a semitone',
      group: 'Edit',
      keys: '↓',
      also: 'pitch lower',
      available: someNotes,
      run: () => act.transposeSelection(-1),
    },
    {
      id: 'transpose-octave-up',
      title: 'Transpose up an octave',
      group: 'Edit',
      keys: 'Shift ↑',
      also: 'pitch higher',
      available: someNotes,
      run: () => act.transposeSelection(12),
    },
    {
      id: 'transpose-octave-down',
      title: 'Transpose down an octave',
      group: 'Edit',
      keys: 'Shift ↓',
      also: 'pitch lower',
      available: someNotes,
      run: () => act.transposeSelection(-12),
    },
    {
      id: 'transpose-song',
      title: 'Transpose song…',
      group: 'Edit',
      also: 'change key semitones up down whole song capo singer range',
      available: (x) => x.project !== null,
      run: act.transposeSong,
    },
    {
      id: 'match-recording',
      title: 'Match the song to this recording…',
      group: 'Edit',
      also: 'tempo bpm key detect beat bars grid audio region',
      available: (x) =>
        x.selectedRegions.length === 1 &&
        !!x.project?.tracks.some((t) => t.regions.some((r) => r.id === x.selectedRegions[0] && r.audio)),
      run: act.matchRecording,
    },
    {
      id: 'into-key',
      title: 'Move the notes into the key',
      group: 'Edit',
      also: 'scale snap pitch correct',
      available: (x) => keyed(x) && quantizes(x),
      run: act.moveIntoKey,
    },
    {
      id: 'key-shown',
      title: s.rollKey ? 'Hide the key in the Piano Roll' : 'Show the key in the Piano Roll',
      group: 'Edit',
      also: 'scale highlight shade',
      available: keyed,
      run: () => act.set({ rollKey: !s.rollKey }),
    },
    {
      id: 'key-snap',
      title: s.rollSnap ? 'Stop snapping notes to the key' : 'Snap notes to the key',
      group: 'Edit',
      also: 'scale',
      available: keyed,
      run: () => act.set({ rollSnap: !s.rollSnap }),
    },
    {
      id: 'other-notes',
      title: s.show.otherNotes
        ? 'Hide other tracks’ notes in the Piano Roll'
        : 'Show other tracks’ notes in the Piano Roll',
      group: 'Windows',
      also: 'ghost faint faded behind parts view',
      available: song,
      run: () => act.set({ show: { ...s.show, otherNotes: !s.show.otherNotes } }),
    },
    {
      id: 'other-notes-which',
      title:
        s.show.otherNotes && s.rollOthers === 'all'
          ? 'Show only the selected tracks’ notes in the Piano Roll'
          : 'Show all tracks’ notes in the Piano Roll',
      group: 'Windows',
      also: 'ghost faint faded behind parts other view',
      available: song,
      run: () =>
        act.set({
          show: { ...s.show, otherNotes: true },
          rollOthers: s.show.otherNotes && s.rollOthers === 'all' ? 'selected' : 'all',
        }),
    },
    {
      id: 'delete',
      title: 'Delete the selection',
      group: 'Edit',
      keys: 'Delete',
      also: 'remove erase',
      available: (x) => someNotes(x) || someRegions(x),
      run: act.deleteSelection,
    },
    { id: 'select-all', title: 'Select all', group: 'Edit', keys: 'Ctrl A', available: song, run: act.selectAll },

    // tracks
    {
      id: 'mute',
      title: track ? `${track.channel.mute ? 'Unmute' : 'Mute'} ${track.name}` : 'Mute the track',
      group: 'Tracks',
      keys: 'M',
      // (an inactive track's buttons do nothing until it's on again)
      available: (x) => selected(x) !== null && !track?.inactive,
      run: () => track && act.setChannel(track.id, { mute: !track.channel.mute }, 'Mute'),
    },
    {
      id: 'solo',
      title: track ? `${track.channel.solo ? 'Unsolo' : 'Solo'} ${track.name}` : 'Solo the track',
      group: 'Tracks',
      keys: 'S',
      available: (x) => selected(x) !== null && !track?.inactive,
      run: () => track && act.setChannel(track.id, { solo: !track.channel.solo }, 'Solo'),
    },
    {
      id: 'active',
      title: track ? `Make ${track.name} ${track.inactive ? 'active' : 'inactive'}` : 'Make the track inactive',
      group: 'Tracks',
      also: 'power on off switch deactivate disable enable activate free cpu memory',
      available: (x) => selected(x) !== null,
      run: () => track && act.setActive(track.id, !!track.inactive),
    },
    {
      id: 'freeze',
      title: track ? freezeTitle(s, track.id, track.name) : 'Freeze the track',
      group: 'Tracks',
      also: 'freeze unfreeze refreeze render bake cpu light',
      // (not while it's being frozen, nor where it can't be: armed, inactive, nothing to play…)
      available: (x) => {
        const t = selected(x);
        if (!t || !x.project || x.freezing?.[t.id]) return false;
        return !!t.frozen || freezeRefusal(x.project, t.id) === null;
      },
      run: () => track && s.project && act.freeze(track.id, frozenState(s.project, track.id) !== 'fresh'),
    },
    {
      id: 'new-track',
      title: 'New track',
      group: 'Tracks',
      keys: 'Alt Ctrl N',
      also: 'add',
      available: song,
      run: act.newTrack,
    },
    {
      id: 'duplicate-track',
      title: chosen(s).length > 1 ? 'Duplicate the selected tracks' : 'Duplicate the track',
      group: 'Tracks',
      keys: 'Ctrl D',
      also: 'copy double track clone',
      available: (x) => selected(x) !== null,
      run: () => act.duplicateTracks(true),
    },
    {
      id: 'duplicate-track-empty',
      title:
        chosen(s).length > 1
          ? 'Duplicate the selected tracks without their parts'
          : 'Duplicate the track without its parts',
      group: 'Tracks',
      also: 'copy sound empty clone',
      available: (x) => selected(x) !== null,
      run: () => act.duplicateTracks(false),
    },
    {
      id: 'stack-track',
      title: chosen(s).length > 1 ? 'New stack with the selected tracks' : 'New stack with the selected track',
      group: 'Tracks',
      keys: 'Ctrl Shift D',
      also: 'folder group tracks together summing bus',
      available: (x) => selected(x) !== null && (chosen(x).length > 1 || !selected(x)?.stack),
      run: act.stackTrack,
    },
    {
      id: 'unstack-track',
      title: chosen(s).length > 1 ? 'Take the selected tracks out of their stacks' : 'Take the track out of its stack',
      group: 'Tracks',
      also: 'folder group',
      available: (x) => chosen(x).some((t) => t.stack),
      run: act.unstackTrack,
    },

    // the song
    { id: 'save', title: 'Save now', group: 'Project', keys: 'Ctrl S', available: song, run: act.save },
    {
      id: 'bounce',
      title: `Bounce ${p?.cycle.on ? 'the cycle ' : ''}to a ${s.bounceAs === 'flac' ? 'FLAC' : 'WAV'} file`,
      group: 'Project',
      keys: 'Ctrl B',
      also: 'export render mixdown audio',
      available: (x) => x.project !== null && !x.bouncing,
      run: act.bounce,
    },
    {
      id: 'stems',
      title: `Export stems (a ${s.bounceAs === 'flac' ? 'FLAC' : 'WAV'} for each track)`,
      group: 'Project',
      also: 'bounce render tracks zip multitrack',
      available: (x) => x.project !== null && !x.bouncing,
      run: act.stems,
    },
    {
      id: 'songs',
      title: 'Songs',
      group: 'Project',
      also: 'open new import project',
      run: () => act.set({ dialog: 'projects' }),
    },
    {
      id: 'settings',
      title: 'Settings',
      group: 'Project',
      also: 'audio midi devices preferences',
      run: () => act.set({ dialog: 'settings' }),
    },
  ];

  // a row for each marker, in the song's order, and one for each track
  const markers = [...(p?.markers ?? [])].sort((a, b) => a.tick - b.tick);
  for (const m of markers) {
    table.push({
      id: `marker:${m.id}`,
      title: `Go to marker: ${m.name}`,
      group: 'Markers',
      note: `bar ${tickToBarBeat(p?.meter ?? [], m.tick).bar}`,
      run: () => act.locate(m.tick),
    });
  }
  for (const t of p?.tracks ?? []) {
    table.push({
      id: `track:${t.id}`,
      title: `Select track: ${t.name}`,
      group: 'Tracks',
      run: () => act.selectTrack(t.id),
    });
  }
  return table;
}

/**
 * A position typed in the field, as the display shows one: "17" (bar 17), "17.3" (its third beat),
 * "17.3.2" (and sixteenth), with "bar" or "go to" before it if you like. Null when it isn't one, or
 * names a beat or a sixteenth the bar hasn't got.
 */
export function typedPosition(meter: Project['meter'], text: string): { tick: number; title: string } | null {
  const m = /^\s*(?:go\s+to\s+)?(?:bar\s+)?(\d{1,4}(?:\s*\.\s*\d{1,3}){0,2})\s*$/i.exec(text);
  if (!m?.[1]) return null;
  const parts = m[1].split('.').map((x) => Number(x.trim()));
  const [bar = 1, beat = 1, div = 1] = parts;
  if (bar < firstBar(meter)) return null;
  const at = meterAt(meter, parsePosition(meter, String(bar)));
  if (beat < 1 || beat > at.num || div < 1 || div > ticksPerBeat(at) / (PPQ / 4)) return null;
  const title =
    parts.length === 1
      ? `Go to bar ${bar}`
      : parts.length === 2
        ? `Go to bar ${bar}, beat ${beat}`
        : `Go to ${parts.join('.')}`;
  return { tick: parsePosition(meter, parts.join('.')), title };
}

/**
 * What's selected, by the song's ticks: the selected notes, or else the selected regions, and the
 * tracks they're on. Null when neither is.
 */
export function selectionSpan(
  p: Project,
  notes: readonly Note[],
  regions: readonly string[],
): { tracks: string[]; start: number; end: number } | null {
  const tracks = new Set<string>();
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  const take = (track: string, from: number, to: number) => {
    tracks.add(track);
    start = Math.min(start, from);
    end = Math.max(end, to);
  };
  if (notes.length) {
    const wanted = new Set(notes);
    for (const t of p.tracks)
      for (const r of t.regions)
        for (const n of r.notes) if (wanted.has(n)) take(t.name, r.start + n.t, r.start + n.t + n.d);
  } else if (regions.length) {
    for (const t of p.tracks)
      for (const r of t.regions) if (regions.includes(r.id)) take(t.name, r.start, r.start + r.length);
  }
  return tracks.size ? { tracks: [...tracks], start, end } : null;
}

/**
 * The selected notes as the agent and `holo` name them ("region": "selected"): each region's, by their
 * places in its notes (from 0). None when no note is selected; at most `max` notes.
 */
export function selectedNoteRefs(
  p: Project,
  notes: readonly Note[],
  max = 4000,
): { region: string; notes: number[] }[] | undefined {
  if (!notes.length) return undefined;
  const wanted = new Set(notes);
  const out: { region: string; notes: number[] }[] = [];
  let n = 0;
  for (const t of p.tracks)
    for (const r of t.regions) {
      const idx: number[] = [];
      r.notes.forEach((x, i) => {
        if (wanted.has(x) && n < max) {
          idx.push(i);
          n++;
        }
      });
      if (idx.length) out.push({ region: r.id, notes: idx });
    }
  return out.length ? out : undefined;
}

const fields = (c: Command): Field[] => [
  { text: c.title, weight: 1 },
  { text: c.group, weight: GROUP_WEIGHT },
  ...(c.also ? [{ text: c.also, weight: GROUP_WEIGHT }] : []),
];

/**
 * What the bar lists for what's typed, best first, at most `max` rows.
 *  - Nothing typed: nothing but what fits the window open (`extra.suggest`: a scan's tasks, with the
 *    agent): an open bar is just a field.
 *  - A position ("17", "17.3"): going there (and asking, with `extra.ask`).
 *  - Words: the commands they name; then finding them among the Library's sounds; and with
 *    `extra.ask`, sending them as a request, last, or first when no command fits them well.
 */
export function barRows(query: string, s: BarState, act: Actions, extra: Extra = {}, max = MAX_ROWS): Command[] {
  const table = commandTable(s, act).filter((c) => c.available?.(s) ?? true);
  const q = words(query);
  if (!q.length) return (extra.suggest ?? []).filter((c) => c.available?.(s) ?? true).slice(0, max);
  const text = query.trim();
  const ask = extra.ask?.(text);
  if (s.project) {
    const at = typedPosition(s.project.meter, query);
    if (at) {
      const go: Command = { id: 'go-to-position', title: at.title, group: 'Transport', run: () => act.locate(at.tick) };
      return ask ? [go, ask] : [go];
    }
  }
  let panels = 0;
  const ranked = rank(q, [...table, ...(extra.commands ?? []).filter((c) => c.available?.(s) ?? true)], fields).filter(
    (r) => r.item.group !== PANELS || ++panels <= PANELS_MOST,
  );
  // a request in a sentence isn't a sound's name: the Library is offered for a word or two
  const library: Command[] =
    ask && q.length > 2
      ? []
      : [
          {
            id: 'find-sound',
            title: `Find “${text}” in the Library`,
            group: 'Sounds',
            run: () =>
              act.set(s.phone ? { mobileTab: 'library', librarySearch: text } : { library: true, librarySearch: text }),
          },
        ];
  const room = max - library.length - (ask ? 1 : 0);
  const found = ranked.slice(0, room).map((r) => r.item);
  if (!ask) return [...found, ...library];
  return (ranked[0]?.score ?? 0) >= WELL ? [...found, ...library, ask] : [ask, ...found, ...library];
}
