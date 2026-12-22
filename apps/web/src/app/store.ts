/**
 * The studio's state: the open song, its undo history, what's selected and how the screen is laid
 * out. One small store; components read slices of it with useApp(selector).
 */

import type { ClickSound, MonitorMode } from '@holo/engine';
import type { DIVISIONS, MiddleC, Note, PitchSnap, Project } from '@holo/session';
import { useSyncExternalStore } from 'react';
import type { BounceAs, BounceOn } from '../audio/bounce-on.ts';
import type { LatencyMode } from '../audio/engine.ts';
import type { RateChoice } from '../audio/engine-rate.ts';
import type { MidiStatus, PortInfo } from '../audio/midi.ts';
import type { StreamChoice } from '../audio/stream-policy.ts';
import type { NoteTool } from '../ui/note-tools.ts';
import type { HeavyAsk } from './heavy-songs.ts';

export interface Step {
  project: Project;
  label: string;
  /** The agent's job whose changes this step holds (they merge into one step while it runs). */
  job?: string;
  /** The first go of the request that job carries on, when it was tried again: later goes join by it. */
  first?: string;
  /** When the change was made (ms since the epoch), undone or not: the history menu says how long ago. */
  at: number;
}

/**
 * A creation's song on its way to the bin, asked about first: the song, and its piece in the creation
 * (the creation's title, whether its music is private, and the linked computer it's on).
 */
export interface BinAsk {
  id: string;
  title: string;
  piece: string;
  creation: string;
  private: boolean;
  on: string | null;
}

export type SaveState = 'saved' | 'dirty' | 'saving' | 'offline' | 'conflict' | 'error';
export type Tool = 'pointer' | 'pencil' | 'eraser';
export type EditorPane = 'piano' | 'mixer' | null;
/** What the editor shows for a track's notes: the Piano Roll or the Score. */
/** How an instrument track's notes are shown. `steps` (the Step Grid) is for a kit: any other track shows its Piano Roll. */
export type NoteView = 'roll' | 'score' | 'steps';
/** What the Audio Editor shows of a recording: its waveform or its notes. */
export type AudioMode = 'wave' | 'notes';
/** Where Play starts while the cycle is on: from the playhead (inside the cycle), or always from its start. */
export type CycleFrom = 'playhead' | 'top';
export const CYCLE_FROM: readonly CycleFrom[] = ['playhead', 'top'];

export type MobileTab = 'tracks' | 'editor' | 'mixer' | 'play' | 'library';
export type Dialog =
  | null
  | 'projects'
  | 'settings'
  | 'creations'
  | 'shortcuts'
  | 'about'
  | 'remote'
  | 'stems'
  | 'transpose'
  | 'match';
/** Settings' tabs. */
/**
 * Settings' pages. A phone lists them all and opens one at a time; a wider screen has a tab for each
 * but Bounces and Storage, which are parts of its Audio tab (settings-tabs.ts).
 */
export type SettingsTab =
  | 'general'
  | 'audio'
  | 'bounce'
  | 'storage'
  | 'midi'
  | 'metronome'
  | 'view'
  | 'plugins'
  | 'devices'
  | 'agent';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  /** A button beside the words: what it says and does (the toast goes when it's pressed). */
  action?: { label: string; run: () => void };
}

export interface AppState {
  /** The recording (a region's id) the match dialog is about, while it's open. */
  matchRegion: string | null;
  project: Project | null;
  /** The revision the server has: saves are based on it (undo never rewinds it). */
  serverRevision: number;
  undo: Step[];
  redo: Step[];
  saveState: SaveState;
  /** The agent's jobs this studio has had changes from: true while one runs. */
  agentJobs: Record<string, boolean>;
  /** Undo and Redo are reported to the host (the agent is on and this device is allowed). */
  agentReport: boolean;

  selectedTrack: string | null;
  /** The stacks closed on this device in the open song: their tracks are folded away under their headers (track-rows.ts). */
  foldedStacks: readonly string[];
  selectedRegions: string[];
  selectedNotes: Note[];
  /**
   * The notes selected in the Audio Editor's Notes view: a region's, by their indices in its notes as
   * it keeps them (or will keep them with its first edit); null when none are.
   */
  selectedAudioNotes: { region: string; notes: number[] } | null;

  editor: EditorPane;
  noteView: NoteView;
  audioMode: AudioMode;
  /** The Notes view's tool, and where a pitch dragged in it lands. */
  noteTool: NoteTool;
  pitchSnap: PitchSnap;
  /** The Notes view's Link: an edit of a region's notes is made in every region playing its recording too. */
  linkRegions: boolean;
  /** Hear a note in the Notes view as it's pressed, and again as a drag changes it. */
  hearNotes: boolean;
  /** The Score shows every track (a full score), not just the selected one. */
  scoreAll: boolean;
  /** The Score's size, as a percentage. */
  scoreZoom: number;
  /** Writing in the Score: keys and clicks enter notes. */
  scoreWrite: boolean;
  /** The Scan window: a new scan being made (id null), or one being reviewed. */
  scanView: { id: string | null } | null;
  /** The Print window: the full score ("score"), every part ("parts"), or one track's part. */
  printView: { what: string } | null;
  /** Goes up when the host says a scan changed (the review reads it again). */
  scanTick: number;
  editorHeight: number;
  /**
   * The editor (the Mixer, the Piano Roll, the Score…) fills the studio's middle on its own, the tracks
   * out of sight, wherever the editor is open beside them (not on a phone, which shows one view at a
   * time anyway). Kept while the editor is closed: the next one opened fills it again, so X, P and N go
   * from one view on its own to another, as the tracks are on their own with the editor closed.
   */
  editorFull: boolean;
  inspector: boolean;
  library: boolean;
  dialog: Dialog;
  /** The tab Settings opens on: the last one shown (for this session only), or the one a caller names. */
  settingsTab: SettingsTab;
  /** On a phone, Settings shows its list of pages rather than the page `settingsTab` names. */
  settingsList: boolean;
  plugin: { target: string; id: string } | null;
  /** Console Warmth's window is open. */
  warmth: boolean;
  /** The channel whose Stage window is open. */
  stage: string | null;
  /** The track whose synth's knobs are open (Fat, Ethereal). */
  synth: string | null;
  /** Whose look is being chosen: a track's icon and colour, or a stack's colour (LookPicker). */
  look: { track: string } | { stack: string } | null;
  /** Whose comments are open (CommentsDialog): a track's. The song's open in a sheet over Songs. */
  comments: { track: string } | null;
  /**
   * Tracks selected along with the selected one (Ctrl- or Shift-click, or a track menu's "Select more"
   * and taps): their menu acts on them all. Another track selected any other way clears them.
   */
  moreTracks: string[];
  /** "Select more" is on: a tap on a track adds it to the selection or takes it out (a finger has no Ctrl key). */
  picking: boolean;
  mobileTab: MobileTab;
  /** The compact display (a phone, a narrow bar), which has room for one: the time instead of the position. */
  positionTime: boolean;
  /** Play (or Record) pressed while the song's sounds were still on their way: it starts once they're in. */
  playWaiting: 'play' | 'record' | null;
  /** Something was played that Capture can keep. */
  captureReady: boolean;

  tool: Tool;
  grid: keyof typeof DIVISIONS;
  /** Quantize: how far each note goes toward the grid, %, and how late every other step falls, % of half a step. */
  quantStrength: number;
  quantSwing: number;
  /** The Step Grid's step, how many bars it shows at once (0: as many as fit), and whether every piece of the kit has a row. */
  stepGrid: string;
  stepBars: number;
  stepAll: boolean;
  /** The Piano Roll shows the song's key (its rows shaded, notes outside it marked), and moves notes by its steps. */
  rollKey: boolean;
  rollSnap: boolean;
  /** Whose notes the Piano Roll shows faintly behind this track's, while View shows them (show.otherNotes): other-notes.ts. */
  rollOthers: 'selected' | 'all';
  /** Pixels per quarter note in the tracks area and the piano roll. */
  zoom: number;
  pianoZoom: number;
  trackHeight: number;
  /** A phone's track headers pulled out over the lanes, from the rail they fold to. */
  trackDrawer: boolean;
  /** The Songs dialog's groups, folded (true) or open, as this device last left them: by group key. */
  songFolds: Record<string, boolean>;
  /** The track whose buttons a finger pulled out of the phone's rail, beside its lane. */
  trackPeek: string | null;
  keyHeight: number;
  follow: boolean;
  /** Automation lanes over the tracks (the A key), and the setting each track shows. */
  automationView: boolean;
  autoParam: Record<string, string>;
  /** The CC lane shown under the piano roll ("velocity", "art" the articulations, a CC number, "pb", "at"). */
  lane: string;
  /** The articulation each track's new notes are drawn and recorded with, by track id (its kind: "pizz"). */
  drawArt: Record<string, string>;

  audioReady: boolean;
  playing: boolean;
  recording: boolean;
  metronome: boolean;
  /**
   * Listen: the mix heard as one speaker, its side, or a stand-in for a phone, a laptop, earbuds or a
   * car, after the master and never in a bounce. On this device, for this visit only ("off" on load).
   */
  monitor: MonitorMode;
  /**
   * Listen's reference (A/B): an audio track of the song playing a released song to compare with,
   * heard alone in place of the mix (`referenceOn`), past the master's plugins and at the mix's
   * loudness. On this device, for this visit; the song never changes.
   */
  reference: string | null;
  referenceOn: boolean;
  /** Listen at streaming level: the mix (and the reference) played as Spotify plays them (−14 LUFS). */
  streamingLevel: boolean;
  /** What Listen does to the levels now, said for its controls' titles ('' when nothing). */
  listenNote: string;
  /** The metronome's volume on this device (0–1, the engine's level). */
  metronomeLevel: number;
  metronomeSound: ClickSound;
  countIn: number;
  /**
   * Where Play (and Record) start while the cycle is on, on this device: "top" (the default) always
   * the cycle's start, and Stop pressed again goes back there, the cycle drawn teal;
   * "playhead" from the playhead when it's inside the cycle, else the cycle's start, drawn yellow.
   */
  cycleFrom: CycleFrom;
  latencyMode: LatencyMode;
  /** The rate the studio plays at on this device (Settings › Audio): Automatic, or one of its own. */
  rateChoice: RateChoice;
  /** Where this device's bounces are made (Settings › Audio): Automatic is the host on a phone or a tablet. */
  bounceOn: BounceOn;
  /** What this device's bounces are written as (Settings › Audio): a WAV unless it chose FLAC. */
  bounceAs: BounceAs;
  /** Where this device plays recordings from (Settings › Audio): memory, or the device's storage (stream-policy.ts). */
  streamFrom: StreamChoice;
  /** Low Latency Mode: nothing that delays the sound while you play. */
  lowLatency: boolean;
  /** This device's chosen sound output ('' = the system's default). */
  outputDevice: string;
  /** This device's input for audio tracks ('' = the system's default). */
  inputDevice: string;
  /**
   * Automatic monitoring (Settings › Audio, this device): an armed track's monitored input is heard
   * while the song is stopped or recording, and its takes instead while it plays back. Off: the input
   * is heard whenever it's monitored.
   */
  autoMonitor: boolean;
  /** The round trip measured on this device (ms): recordings are moved back by it. */
  roundTrip: number | null;
  /** HO[LO] Engine shares the sound device with other apps (otherwise it has it to itself: WASAPI exclusive). */
  shareDevice: boolean;
  middleC: MiddleC;
  typing: boolean;
  typingOctave: number;
  typingVelocity: number;

  midiStatus: MidiStatus;
  midiPorts: PortInfo[];
  peers: { role: string; name: string }[];
  /** What this device calls itself to the others ("Studio laptop"); empty: worked out from the browser. */
  deviceName: string;
  /** The live channel to HO[LO]'s host. */
  connection: 'connecting' | 'online' | 'offline';
  toasts: Toast[];
  /**
   * Tracks being frozen on the host (freeze-actions.ts), by id: the host's job, and how far it has got
   * ('' starting, 'waiting its turn', or the render's own line).
   */
  freezing: Record<string, { job: string; line: string }>;
  /** The open song's tracks this device leaves out, too big to load here (heavy-songs.ts), by id. */
  leftOut: string[];
  /** A song too big for this device, asked about before it loads (heavy-songs.ts). */
  heavy: HeavyAsk | null;
  /** A song sent into a private creation whose piece changed there since it was opened: which to keep. */
  sendConflict: { project: string; creation: string; creationId: string | null; piece: string; title: string } | null;
  /** A creation's song whose Move to the bin was picked: asked whether its piece leaves the creation too. */
  binAsk: BinAsk | null;
  /** A bounce in progress: what it's doing now. */
  bouncing: string | null;
  /**
   * A bounce that's done and waits to be saved on this device (a phone or a tablet: a computer's
   * downloads by itself): its length when it's known, where it is on the host (null: it never got
   * there), and whether Save can be pressed yet (the file is fetched first where it's shared).
   */
  bounced: { name: string; seconds: number | null; url: string | null; ready: boolean; stems?: boolean } | null;
  /** Which parts of the studio show (View: the eye's menu, and Settings › View): everything, until you hide some. */
  show: Record<ShowKey, boolean>;
  /**
   * The bar is open (Ctrl /): the studio's commands, tracks and markers, found by name, and the agent's
   * conversation (on a phone or a tablet, the page: ui/TalkPage.tsx). Never remembered.
   */
  bar: boolean;
  /** The page is held to see through it (its header held, or drawn partway): the studio under it shows. Never remembered. */
  barPeek: boolean;
  /** The turn (its job) the page opens at, shown open, when it was opened for one; null: the newest. Never remembered. */
  barTurn: string | null;
  /** Words for the Library's search to show (the bar asked it to find a sound); null once it has them. */
  librarySearch: string | null;
}

/** The parts of the studio View shows or hides, all shown at first. */
export const SHOW_DEFAULTS = {
  barUndo: true,
  barNav: true,
  barTime: true,
  barSig: true,
  barKey: true,
  barCapture: true,
  barMetronome: true,
  barTyping: true,
  barMidi: true,
  barDsp: true,
  barRemote: true,
  barFullscreen: true,
  trackIcons: true,
  trackSub: true,
  trackButtons: true,
  trackMix: true,
  trackNumbers: false,
  regionNames: true,
  regionContents: true,
  gridLines: true,
  markers: true,
  arrangement: false,
  chordLane: false,
  tempoLane: false,
  inactiveTracks: true,
  masterRail: false,
  otherNotes: true,
  stripInstrument: true,
  stripMidiFx: true,
  stripAudioFx: true,
  stripSends: true,
  stripStage: true,
  stripOutput: true,
  stripPan: true,
  stripButtons: true,
  mixerBuses: true,
  mixerMaster: true,
};
export type ShowKey = keyof typeof SHOW_DEFAULTS;

const stored = (() => {
  try {
    return JSON.parse(localStorage.getItem('holo:view') ?? '{}') as Partial<AppState>;
  } catch {
    return {};
  }
})();

const initial: AppState = {
  project: null,
  serverRevision: 0,
  undo: [],
  redo: [],
  saveState: 'saved',
  agentJobs: {},
  agentReport: false,
  selectedTrack: null,
  foldedStacks: [],
  selectedRegions: [],
  selectedNotes: [],
  selectedAudioNotes: null,
  editor: 'piano',
  noteView: 'roll',
  audioMode: 'wave',
  noteTool: 'pointer',
  pitchSnap: 'semitone',
  linkRegions: false,
  hearNotes: true,
  scoreAll: false,
  scoreZoom: 45,
  scoreWrite: false,
  scanView: null,
  printView: null,
  scanTick: 0,
  // the editor takes a good share of the window to start with; a remembered height stands over this
  editorHeight:
    typeof window === 'undefined' ? 300 : Math.max(260, Math.min(520, Math.round(window.innerHeight * 0.42))),
  editorFull: false,
  inspector: true,
  library: false,
  dialog: null,
  matchRegion: null,
  settingsTab: 'general',
  settingsList: true,
  plugin: null,
  warmth: false,
  stage: null,
  synth: null,
  look: null,
  comments: null,
  moreTracks: [],
  picking: false,
  mobileTab: 'tracks',
  positionTime: false,
  playWaiting: null,
  captureReady: false,
  tool: 'pointer',
  grid: '1/16',
  quantStrength: 100,
  quantSwing: 0,
  stepGrid: '1/16',
  stepBars: 0,
  stepAll: false,
  rollKey: true,
  rollSnap: false,
  rollOthers: 'selected',
  zoom: 40,
  pianoZoom: 90,
  trackHeight: 56,
  trackDrawer: false,
  songFolds: {},
  trackPeek: null,
  keyHeight: 14,
  follow: true,
  lane: 'velocity',
  drawArt: {},
  automationView: false,
  autoParam: {},
  audioReady: false,
  playing: false,
  recording: false,
  metronome: false,
  monitor: 'off',
  reference: null,
  referenceOn: false,
  streamingLevel: false,
  listenNote: '',
  metronomeLevel: 0.6,
  metronomeSound: 'beep',
  countIn: 1,
  latencyMode: 'lowest',
  rateChoice: 'auto',
  bounceOn: 'auto',
  bounceAs: 'wav',
  streamFrom: 'auto',
  lowLatency: true,
  outputDevice: '',
  inputDevice: '',
  autoMonitor: true,
  roundTrip: null,
  shareDevice: false,
  middleC: 'C3',
  typing: false,
  typingOctave: 4,
  typingVelocity: 96,
  midiStatus: 'off',
  midiPorts: [],
  peers: [],
  deviceName: '',
  connection: 'connecting',
  toasts: [],
  bouncing: null,
  freezing: {},
  leftOut: [],
  heavy: null,
  sendConflict: null,
  binAsk: null,
  bounced: null,
  bar: false,
  barPeek: false,
  barTurn: null,
  librarySearch: null,
  ...stored,
  // parts added since this device last saved its view start shown
  show: { ...SHOW_DEFAULTS, ...(stored.show ?? {}) },
  // (the cycle's top until this device chooses the playhead)
  cycleFrom: stored.cycleFrom === 'playhead' ? 'playhead' : 'top',
};

/** Settings that survive a reload on this device (never the song itself). */
const REMEMBER: (keyof AppState)[] = [
  'editor',
  'noteView',
  'audioMode',
  'noteTool',
  'pitchSnap',
  'linkRegions',
  'hearNotes',
  'scoreAll',
  'scoreZoom',
  'editorHeight',
  'editorFull',
  'inspector',
  'library',
  'grid',
  'quantStrength',
  'quantSwing',
  'stepGrid',
  'stepBars',
  'stepAll',
  'rollKey',
  'rollSnap',
  'rollOthers',
  'zoom',
  'pianoZoom',
  'trackHeight',
  'trackDrawer',
  'songFolds',
  'keyHeight',
  'follow',
  'metronome',
  'metronomeLevel',
  'metronomeSound',
  'countIn',
  'cycleFrom',
  'latencyMode',
  'rateChoice',
  'bounceOn',
  'bounceAs',
  'streamFrom',
  'lowLatency',
  'outputDevice',
  'inputDevice',
  'autoMonitor',
  'roundTrip',
  'shareDevice',
  'middleC',
  'typingOctave',
  'typingVelocity',
  'mobileTab',
  'positionTime',
  'automationView',
  'deviceName',
  'show',
];

let state = initial;
const listeners = new Set<() => void>();
let rememberTimer = 0;

export const store = {
  get: (): AppState => state,
  set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
    let p = typeof patch === 'function' ? patch(state) : patch;
    // another track selected, any way but into the selection, ends a selection of several
    if (
      p.selectedTrack !== undefined &&
      p.selectedTrack !== state.selectedTrack &&
      !('moreTracks' in p) &&
      (state.moreTracks.length || state.picking)
    )
      p = { ...p, moreTracks: [], picking: false };
    state = { ...state, ...p };
    for (const l of listeners) l();
    if (REMEMBER.some((k) => k in p)) {
      clearTimeout(rememberTimer);
      rememberTimer = window.setTimeout(() => {
        try {
          localStorage.setItem('holo:view', JSON.stringify(Object.fromEntries(REMEMBER.map((k) => [k, state[k]]))));
        } catch {
          // private windows may refuse storage: the view just isn't remembered
        }
      }, 300);
    }
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.get()));
}

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 3500, action?: Toast['action']): void {
  const id = ++toastId;
  store.set((s) => ({ toasts: [...s.toasts, { id, text, kind, ...(action ? { action } : {}) }] }));
  window.setTimeout(() => store.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

/**
 * Open the bar (Ctrl /, the slash button, or a swipe down on a phone's top bar); `turn`, the job of a
 * turn the page is to open at (shown open). Open already, it goes to that turn.
 */
export function openBar(turn?: string): void {
  if (!state.bar || (turn && turn !== state.barTurn)) store.set({ bar: true, barTurn: turn ?? null });
}

/** Close the bar (Escape, a press outside it, Done, or a swipe on it on a touch screen). */
export function closeBar(): void {
  if (state.bar) store.set({ bar: false, barPeek: false, barTurn: null });
}

/**
 * Open Settings on the page named (the DSP meter on Audio, say). Without one, a phone opens on its list
 * of pages, and a wider screen on the tab last shown.
 */
export function openSettings(tab?: SettingsTab): void {
  store.set(
    tab ? { dialog: 'settings', settingsTab: tab, settingsList: false } : { dialog: 'settings', settingsList: true },
  );
}

/** Whether a part of the studio shows (View). */
export function useShow(key: ShowKey): boolean {
  return useApp((s) => s.show[key]);
}
