/** The studio's frame: the desktop layout, the tablet's, and the phone's (portrait and landscape). */

import { isUnpitched } from '@holo/session';
import {
  Library as LibraryIcon,
  Music2,
  PanelTopClose,
  PanelTopOpen,
  Piano,
  Rows3,
  Settings,
  SlidersVertical,
  X,
} from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { bounceClock, ensureAudio, putBounceAway, resolveConflict, saveBounce } from '../app/actions.ts';
import {
  clampEditorHeight,
  editorFills,
  fitEditorHeight,
  isPhone,
  type Layout,
  layoutNow,
  useLayout,
} from '../app/layout.ts';
import { otherStudioToDrive } from '../app/live.ts';
import { useKitMap } from '../app/note-view.ts';
import { pageCovers, paneCovered } from '../app/page-layout.ts';
import { closeBar, type MobileTab, openSettings, store, useApp, useShow } from '../app/store.ts';
import { useVersion } from '../app/version.ts';
import { midi } from '../audio/midi.ts';
import { AudioEditor, AudioEditorBar } from './AudioEditor.tsx';
import { Bar } from './Bar.tsx';
import { WarmthWindow } from './ConsoleWarmth.tsx';
import { BarButton, ControlBar, Lcd, PlaybackSign, SaveDot, TransportButtons } from './ControlBar.tsx';
import { Wordmark } from './controls.tsx';
import { Dialogs } from './Dialogs.tsx';
import { FramePause, keepAwake, wake } from './frame.ts';
import { MissingPacks } from './MissingPacks.tsx';
import { Mixer, PluginWindow, StageWindow, SynthWindow } from './Mixer.tsx';
import { MenuHost } from './menu.tsx';
import { Inspector, LibraryPanel, MasterRail, useMasterRail } from './Panels.tsx';
import { PianoRoll, PianoRollBar } from './PianoRoll.tsx';
import { PlayPad } from './PlayPad.tsx';
import { useScrollCue } from './scroll-cue.ts';
import { spareTrackRoom, TracksArea } from './Tracks.tsx';
import { Tray } from './Tray.tsx';
import { UndoRedo } from './UndoRedo.tsx';
import { DOUBLE_TAP_MS } from './view.ts';

/** The selected track's editor: the Piano Roll, or the Audio Editor for an audio track. */
function useAudioSelected(): boolean {
  return useApp((s) => s.project?.tracks.find((t) => t.id === s.selectedTrack)?.kind === 'audio');
}

// the Score (and its engraver) loads the first time it's shown
const Score = lazy(() => import('../score/Score.tsx').then((m) => ({ default: m.Score })));
const ScoreBar = lazy(() => import('../score/Score.tsx').then((m) => ({ default: m.ScoreBar })));
const ScanWindow = lazy(() => import('../score/scan/ScanWindow.tsx'));
const PrintWindow = lazy(() => import('../score/Print.tsx'));

/** Printing the score: its pages, over the studio, while it's open. */
function Printing() {
  const open = useApp((s) => s.printView !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <PrintWindow />
    </Suspense>
  );
}

/** Scanning sheet music: a window over the studio while it's open. */
function Scanning() {
  const open = useApp((s) => s.scanView !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <ScanWindow />
    </Suspense>
  );
}

// the Audio Editor's Notes view (and its note-finding) loads the first time it's shown
const StepGrid = lazy(() => import('./StepGrid.tsx').then((m) => ({ default: m.StepGrid })));
const StepGridBar = lazy(() => import('./StepGrid.tsx').then((m) => ({ default: m.StepGridBar })));
const AudioNotes = lazy(() => import('./AudioNotes.tsx').then((m) => ({ default: m.AudioNotes })));
const AudioNotesBar = lazy(() => import('./AudioNotes.tsx').then((m) => ({ default: m.AudioNotesBar })));

/** The Audio Editor: the recording's waveform, or its notes. */
function AudioView() {
  const notes = useApp((s) => s.audioMode === 'notes');
  if (!notes) return <AudioEditor />;
  return (
    <Suspense fallback={<div className="audio-ed" />}>
      <AudioNotes />
    </Suspense>
  );
}

/** The Audio Editor's bar, for the view it shows. */
function AudioBar() {
  const notes = useApp((s) => s.audioMode === 'notes');
  if (!notes) return <AudioEditorBar />;
  return (
    <Suspense fallback={null}>
      <AudioNotesBar />
    </Suspense>
  );
}

/** Wave or Notes, for an audio track's recording. */
function AudioModeSwitch() {
  const mode = useApp((s) => s.audioMode);
  return (
    <div className="seg">
      <button
        type="button"
        className={`btn${mode === 'wave' ? ' on' : ''}`}
        title="The recording's waveform: trim, stretch, fades and gain"
        onClick={() => store.set({ audioMode: 'wave' })}
      >
        Wave
      </button>
      <button
        type="button"
        className={`btn${mode === 'notes' ? ' on' : ''}`}
        title="The recording's notes: each one's pitch and length"
        onClick={() => store.set({ audioMode: 'notes' })}
      >
        Notes
      </button>
    </div>
  );
}

/** Whether the notes editor shows the Score (an audio track always has its Audio Editor). */
function useScoreShown(): boolean {
  const audio = useAudioSelected();
  return useApp((s) => s.noteView === 'score') && !audio;
}

/** The selected track, when it's a kit: its map is fetched, to know. */
function useKitSelected(): boolean {
  const track = useApp((s) => s.project?.tracks.find((t) => t.id === s.selectedTrack) ?? null);
  const map = useKitMap(track?.instrument);
  return !!track && isUnpitched(track, map);
}

/** Whether the notes editor shows the Step Grid: chosen, and the selected track is a kit. */
function useStepsShown(): boolean {
  const kit = useKitSelected();
  return useApp((s) => s.noteView === 'steps') && kit;
}

/** Piano Roll or Score, for an instrument track's notes; the Step Grid too, for a kit's. */
function NoteViewSwitch() {
  const chosen = useApp((s) => s.noteView);
  const kit = useKitSelected();
  const view = chosen === 'steps' && !kit ? 'roll' : chosen;
  return (
    <div className="seg">
      {kit && (
        <button
          type="button"
          className={`btn${view === 'steps' ? ' on' : ''}`}
          title="The Step Grid: the kit’s part as a drum machine shows it"
          onClick={() => store.set({ noteView: 'steps' })}
        >
          Steps
        </button>
      )}
      <button
        type="button"
        className={`btn${view === 'roll' ? ' on' : ''}`}
        onClick={() => store.set({ noteView: 'roll' })}
      >
        Piano Roll
      </button>
      <button
        type="button"
        className={`btn${view === 'score' ? ' on' : ''}`}
        onClick={() => store.set({ noteView: 'score' })}
      >
        Score
      </button>
    </div>
  );
}

/**
 * An editor's bar. Where it's wider than its pane it scrolls sideways, and the edge that has more
 * fades: the bar has no scrollbar to say so. (A phone held upright has bars made to fit it, with ⋯
 * for the rest: UprightBar.)
 */
function PaneBar({ children }: { children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useScrollCue(bar, 'x');
  return (
    <div className="pane-bar" ref={bar}>
      {children}
    </div>
  );
}

/** The bar between the tracks and the editor: dragged, it sets the editor's height; double-clicked, it fits the tracks. */
function Splitter({ height }: { height: number }) {
  const lastPress = useRef(0);
  return (
    <div
      className="splitter"
      title="Drag to resize, double-click to fit the tracks"
      onPointerDown={(e) => {
        // a double-click (a finger's double tap too) fits the tracks: the room under the last one goes to the editor
        const now = performance.now();
        if (now - lastPress.current < DOUBLE_TAP_MS) {
          lastPress.current = 0;
          const fitted = fitEditorHeight(height, spareTrackRoom());
          if (fitted !== null) store.set({ editorHeight: fitted });
          return;
        }
        lastPress.current = now;
        const el = e.currentTarget;
        const id = e.pointerId;
        el.setPointerCapture(id);
        const y0 = e.clientY;
        let h = height;
        let y = e.clientY;
        const move = (ev: PointerEvent) => {
          if (ev.pointerId !== id) return;
          // a drag isn't the first click of a double-click
          if (Math.abs(ev.clientY - y0) > 3) lastPress.current = 0;
          h = clampEditorHeight(h - (ev.clientY - y));
          y = ev.clientY;
          store.set({ editorHeight: Math.round(h) });
        };
        // a touch the browser takes over (a scroll, a system gesture) ends the drag like a lifted finger
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          el.removeEventListener('lostpointercapture', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
        el.addEventListener('lostpointercapture', up);
      }}
    />
  );
}

/**
 * The editor on its own, filling the studio's middle with the tracks out of sight (F), or back under
 * them: at the end of the bar, the Mixer's and every editor's alike. It stays on its own as X, P and N
 * go from one to another; closed, it leaves the tracks on their own, and the next one opened fills the
 * middle again, until this is pressed.
 */
function FillButton({ full }: { full: boolean }) {
  return (
    <button
      type="button"
      className={`btn ghost icon pane-fill${full ? ' on' : ''}`}
      title={full ? 'Show the tracks again (F)' : 'Fill the window: the tracks out of sight (F)'}
      aria-label="Fill the window (F)"
      aria-pressed={full}
      onClick={() => store.set({ editorFull: !full })}
    >
      {full ? <PanelTopOpen /> : <PanelTopClose />}
    </button>
  );
}

function EditorPane({ full }: { full: boolean }) {
  const editor = useApp((s) => s.editor);
  const height = clampEditorHeight(useApp((s) => s.editorHeight));
  const audio = useAudioSelected();
  const score = useScoreShown();
  const steps = useStepsShown() && !audio;
  if (!editor) return null;
  const editorName = audio ? 'Audio Editor' : score ? 'Score' : steps ? 'Step Grid' : 'Piano Roll';
  return (
    <section
      className={`editor-pane${full ? ' full' : ''}`}
      // (on its own it has the middle's height, with no splitter to share it by)
      style={full ? undefined : { height }}
      aria-label={editor === 'piano' ? editorName : 'Mixer'}
    >
      {!full && <Splitter height={height} />}
      <PaneBar>
        {editor === 'piano' ? (
          audio ? (
            <AudioBar />
          ) : score ? (
            <Suspense fallback={<span className="title">Score</span>}>
              <ScoreBar />
            </Suspense>
          ) : steps ? (
            <Suspense fallback={<span className="title">Step Grid</span>}>
              <StepGridBar />
            </Suspense>
          ) : (
            <PianoRollBar />
          )
        ) : (
          <>
            <span className="title">Mixer</span>
            <span className="grow" />
            {/* as the editors have them: where the control bar has none (too narrow for its own, or View hides them), these are the only ones */}
            <UndoRedo group="seg pane-undo" />
          </>
        )}
        {/* how the notes (or the recording) are shown; the Piano Roll and the Mixer themselves are opened at the top right */}
        {editor === 'piano' && (audio ? <AudioModeSwitch /> : <NoteViewSwitch />)}
        <FillButton full={full} />
      </PaneBar>
      {editor === 'piano' ? (
        audio ? (
          <AudioView />
        ) : score ? (
          <Suspense fallback={<div className="score" />}>
            <Score />
          </Suspense>
        ) : steps ? (
          <Suspense fallback={<div className="steps" />}>
            <StepGrid />
          </Suspense>
        ) : (
          <PianoRoll />
        )
      ) : (
        <Mixer />
      )}
    </section>
  );
}

function Banners() {
  const save = useApp((s) => s.saveState);
  const connection = useApp((s) => s.connection);
  if (connection === 'offline') {
    return (
      <div className="banner bad" role="status">
        <span className="status-dot bad" />
        <span className="grow">
          Can’t reach HO[LO] on {location.hostname}. Keep working: your changes are kept here and saved when it’s back.
        </span>
      </div>
    );
  }
  // always an element, so the layout's rows stay where they are
  if (save !== 'conflict') return <MissingPacks />;
  return (
    <div className="banner" role="alert">
      <span className="grow">This song was changed somewhere else while you were editing it.</span>
      <button type="button" className="btn" onClick={() => void resolveConflict('theirs')}>
        Load the other version
      </button>
      <button type="button" className="btn primary" onClick={() => void resolveConflict('mine')}>
        Keep mine
      </button>
    </div>
  );
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const away = (id: number) => store.set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind}${t.action ? ' with-action' : ''}`}
          role={t.kind === 'error' ? 'alert' : undefined}
        >
          {t.text}
          {t.action && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                t.action?.run();
                away(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          {/* (one with a button takes the pointer over what's beneath: a press puts it away, the
              controls it covers back at once, without waiting for it to go) */}
          {t.action && (
            <button type="button" className="btn ghost icon toast-close" aria-label="Close" onClick={() => away(t.id)}>
              <X />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * A bounce: how far it has got while it's made, and, on a phone or a tablet, that it's done, with
 * Save (it stays until it's saved or put away: nothing downloads by itself there).
 */
function BounceStatus() {
  const text = useApp((s) => s.bouncing);
  const done = useApp((s) => s.bounced);
  if (!text && !done) return null;
  return (
    <div className="toasts bounce" aria-live="polite">
      {text ? (
        <div className="toast">
          <span className="status-dot busy" />
          {text}
        </div>
      ) : (
        done && (
          <div className="toast with-action bounced">
            <span className="status-dot ok" />
            <span className="bounced-text">
              {done.stems
                ? // (said first, so a narrow line that cuts the song's name short still says what it is)
                  `Exported the stems of “${done.name.replace(/ \(stems\)$/, '')}”`
                : `Bounced ${done.seconds === null ? '' : `${bounceClock(done.seconds)} of `}“${done.name}”`}
            </span>
            <button
              type="button"
              className="btn"
              disabled={!done.ready}
              aria-label={done.stems ? `Save ${done.name}` : `Save the bounce of ${done.name}`}
              onClick={() => void saveBounce()}
            >
              {done.ready ? 'Save' : 'Getting the file…'}
            </button>
            <button
              type="button"
              className="btn ghost icon"
              title="Put away"
              aria-label={`Put the ${done.stems ? 'stems' : 'bounce'} away: ${done.stems ? 'they stay' : 'it stays'} with the song`}
              onClick={putBounceAway}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        )
      )}
    </div>
  );
}

/** How long the audio may take to start before the start screen says it's still waiting. */
const START_SLOW_MS = 4000;

function StartAudio() {
  const ready = useApp((s) => s.audioReady);
  const other = useApp((s) => otherStudioToDrive(s.peers));
  const version = useVersion();
  // A browser with no sound output to use may never answer (it neither starts the audio nor
  // refuses): the screen says so instead of sitting there as if the button hadn't been pressed.
  const [waiting, setWaiting] = useState(false);
  const slow = useRef(0);
  useEffect(() => () => window.clearTimeout(slow.current), []);
  const start = () => {
    window.clearTimeout(slow.current);
    setWaiting(false);
    slow.current = window.setTimeout(() => setWaiting(true), START_SLOW_MS);
    void ensureAudio().finally(() => {
      window.clearTimeout(slow.current);
      setWaiting(false);
    });
  };
  if (ready) return null;
  return (
    <div className="start-audio">
      <div className="card">
        <img className="start-icon" src="/icons/icon-192.png" alt="" />
        <h1>
          <Wordmark desk />
        </h1>
        <p className="start-what">A studio for writing, recording and mixing music</p>
        <p className="start-tag">Headphones On [Lights Out]</p>
        <button type="button" className="btn primary large" onClick={start}>
          Start the studio
        </button>
        {waiting ? (
          <p className="start-note waiting" role="status">
            The audio hasn’t started yet. Check that this device has a sound output the browser can use.
          </p>
        ) : (
          <p className="start-note">Starts the audio and asks to use your MIDI devices.</p>
        )}
        {other && (
          <div className="start-remote">
            <p>
              HO[LO] is also open on <b>{other}</b>. A studio here plays on its own; to control that one from here, use
              HO[LO] Remote.
            </p>
            <a className="btn" href="/remote">
              Open Remote
            </a>
          </div>
        )}
        <p className="start-version">{version ? `Version ${version}` : ''}</p>
      </div>
    </div>
  );
}

const TABS: [MobileTab, string, typeof Rows3][] = [
  ['tracks', 'Tracks', Rows3],
  ['editor', 'Piano Roll', Piano],
  ['mixer', 'Mixer', SlidersVertical],
  ['play', 'Play', Music2],
  ['library', 'Library', LibraryIcon],
];

function TabBar() {
  const tab = useApp((s) => s.mobileTab);
  const audio = useAudioSelected();
  const score = useScoreShown();
  const steps = useStepsShown();
  return (
    <nav className="tabbar" aria-label="Views">
      {TABS.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          className={tab === id ? 'active' : ''}
          onClick={() => {
            store.set({ mobileTab: id });
            // (the page over the views, on a phone held upright, gives way to the one chosen)
            if (pageCovers(layoutNow())) closeBar();
          }}
          aria-current={tab === id}
        >
          <Icon />
          {id === 'editor' && audio
            ? 'Editor'
            : id === 'editor' && score
              ? 'Score'
              : id === 'editor' && steps
                ? 'Step Grid'
                : label}
        </button>
      ))}
    </nav>
  );
}

function PhoneView() {
  const tab = useApp((s) => s.mobileTab);
  const audio = useAudioSelected();
  const score = useScoreShown();
  const steps = useStepsShown() && !audio;
  const upright = useLayout() === 'phone-portrait';
  if (tab === 'editor') {
    return (
      <div className="phone-view editor">
        <PaneBar>
          {audio ? (
            <AudioBar />
          ) : score ? (
            <Suspense fallback={null}>
              <ScoreBar />
            </Suspense>
          ) : steps ? (
            <Suspense fallback={null}>
              <StepGridBar />
            </Suspense>
          ) : (
            <PianoRollBar />
          )}
          {/* (held upright, the bar's ⋯ has the other view: see UprightBar) */}
          {!upright && (audio ? <AudioModeSwitch /> : <NoteViewSwitch />)}
        </PaneBar>
        {audio ? (
          <AudioView />
        ) : score ? (
          <Suspense fallback={<div className="score" />}>
            <Score />
          </Suspense>
        ) : steps ? (
          <Suspense fallback={<div className="steps" />}>
            <StepGrid />
          </Suspense>
        ) : (
          <PianoRoll />
        )}
      </div>
    );
  }
  if (tab === 'mixer') {
    return (
      <div className="phone-view">
        <Mixer />
      </div>
    );
  }
  if (tab === 'play') {
    return (
      <div className="phone-view">
        <PlayPad />
      </div>
    );
  }
  if (tab === 'library') {
    return (
      <div className="phone-view scroll">
        <LibraryPanel full />
      </div>
    );
  }
  return (
    <div className="phone-view">
      <TracksArea />
    </div>
  );
}

/** The song's name, opening the Songs dialog, with the save dot beside it: the phone on its side has no control bar. */
function SongTitle() {
  const title = useApp((s) => s.project?.title ?? '');
  return (
    <>
      <button
        type="button"
        className="phone-title"
        title="Songs (open, new, import)"
        onClick={() => store.set({ dialog: 'projects' })}
      >
        {title}
      </button>
      <SaveDot />
    </>
  );
}

/** Undo, redo, settings and About, at the foot of the side rail: what the control bar holds elsewhere. */
function RailTools() {
  return (
    <div className="rail-tools">
      <UndoRedo button="btn ghost icon" />
      <button
        type="button"
        className="btn ghost icon wide"
        title="Settings"
        aria-label="Settings"
        onClick={() => openSettings()}
      >
        <Settings />
      </button>
      <button
        type="button"
        className="btn ghost icon mark"
        title="About HO[LO] Desk"
        onClick={() => store.set({ dialog: 'about' })}
      >
        <Wordmark />
      </button>
    </div>
  );
}

function PhoneLayout({ layout, inert }: { layout: Layout; inert: boolean }) {
  const nav = useShow('barNav');
  // the agent's page over the views (a phone held upright): they're out of sight, so they're neither
  // drawn nor shown until it closes, or is held to see through it (the transport's display, outside
  // them, keeps going)
  const covered = useApp((s) => paneCovered(layout, s.bar, s.barPeek));
  if (layout === 'phone-landscape') {
    return (
      <div className="app phone phone-landscape" inert={inert}>
        <aside className="side-rail">
          <TabBar />
          <RailTools />
        </aside>
        <div className="phone-main">
          {/* on its side, the phone has the room for the back and forward buttons and the key (held
              upright it hasn't: the position display's drag moves a bar at a time there) */}
          <div className="phone-transport top">
            <TransportButtons minimal={!nav} capture />
            <Lcd compact keyCell />
            <SongTitle />
            {/* only while playback isn't fine (there's no DSP meter on a phone) */}
            <PlaybackSign />
            {/* the bar; View is in Settings, as on a phone held upright */}
            <BarButton />
          </div>
          <Banners />
          <PhoneView />
          {/* a read reply's controls, at the foot of the column (a row of its own: it covers nothing) */}
          <Tray layout={layout} />
        </div>
      </div>
    );
  }
  return (
    <div className="app phone phone-portrait" inert={inert} data-covered={covered ? '' : undefined}>
      <ControlBar />
      <Banners />
      <FramePause paused={covered}>
        <PhoneView />
      </FramePause>
      <div className="phone-dock">
        {/* a read reply's controls, above the transport (a row of its own: it covers nothing) */}
        <Tray layout={layout} />
        <div className="phone-transport">
          <TransportButtons minimal />
          <Lcd compact steady={false} />
        </div>
        <TabBar />
      </div>
    </div>
  );
}

export function App() {
  const layout = useLayout();
  const inspector = useApp((s) => s.inspector);
  const library = useApp((s) => s.library);
  const typing = useApp((s) => s.typing);
  // a dialog up, or a window over the whole studio (Print, Scan): the studio behind it is inert (no
  // focus, no clicks, nothing for a screen reader)
  const inert = useApp((s) => s.dialog !== null || s.printView !== null || s.scanView !== null);
  const workspace = useRef<HTMLDivElement>(null);
  const overlays = layout === 'tablet';
  const masterRail = useMasterRail();
  // the control bar has undo and redo of its own: the styles put the editors' away while it's on screen
  const barUndo = useShow('barUndo');
  // the editor on its own (F): the tracks aren't drawn while it has their room (a phone's tabs leave
  // them out the same way, and they come back scrolled where they were)
  const full = useApp((s) => editorFills(layout, s.editor, s.editorFull));

  useEffect(() => {
    document.documentElement.dataset.layout = layout;
  }, [layout]);

  // The screen is drawn at its own pace while a song plays or records, and for a moment after
  // anything changes in the studio (an edit from here, from the agent or from a remote); left
  // alone and stopped, the frame loop rests (frame.ts).
  useEffect(() => {
    const playing = keepAwake(() => store.get().playing || store.get().recording);
    const changed = store.subscribe(wake);
    // (and from a note played live, so its meters move with it, not at the next look round)
    const played = midi.onEvent(wake);
    return () => {
      playing();
      changed();
      played();
    };
  }, []);

  // on a tablet the Inspector is an overlay: it doesn't start open over the tracks, however it was left
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, at launch
  useEffect(() => {
    if (overlays && store.get().inspector) store.set({ inspector: false });
  }, []);

  // on a tablet the agent's page is a sheet down the right edge, where the Library slides in: one goes
  // as the other comes (the Inspector too, so the studio between them keeps its room)
  useEffect(() => {
    if (!overlays) return;
    let was = store.get();
    return store.subscribe(() => {
      const s = store.get();
      const before = was;
      was = s;
      if (s.bar && !before.bar && (s.inspector || s.library)) store.set({ inspector: false, library: false });
      else if (s.bar && ((s.inspector && !before.inspector) || (s.library && !before.library))) closeBar();
    });
  }, [overlays]);

  // a tap outside an overlay closes it (the tap still lands: selecting a track closes the Library over it)
  useEffect(() => {
    const el = workspace.current;
    if (!overlays || !el) return;
    const down = (e: PointerEvent) => {
      const s = store.get();
      if (!s.inspector && !s.library) return;
      // (Stereo Out pinned beside them is there to be used whatever is open: a press on it closes nothing)
      if ((e.target as Element | null)?.closest?.('.overlay-panel, .master-rail')) return;
      store.set({ ...(s.inspector ? { inspector: false } : {}), ...(s.library ? { library: false } : {}) });
    };
    el.addEventListener('pointerdown', down, true);
    return () => el.removeEventListener('pointerdown', down, true);
  }, [overlays]);

  return (
    <>
      {isPhone(layout) ? (
        <PhoneLayout layout={layout} inert={inert} />
      ) : (
        <div className={`app${barUndo ? ' bar-undo' : ''}`} inert={inert}>
          <ControlBar />
          <div className="app-body">
            <Banners />
            <div className={`workspace${masterRail ? ' with-rail' : ''}`} ref={workspace}>
              {masterRail ? <MasterRail /> : <div />}
              {inspector && !overlays ? <Inspector /> : <div />}
              <div className={`center${full ? ' editor-full' : ''}`}>
                {!full && <TracksArea />}
                <EditorPane full={full} />
              </div>
              {library && !overlays ? <LibraryPanel /> : <div />}
              {overlays && inspector && <Inspector overlay />}
              {overlays && library && <LibraryPanel overlay />}
            </div>
          </div>
          {typing && (
            <div className="banner floating" role="status">
              <span>
                Keyboard Piano is on: A S D F G H J K play the white keys, W E T Y U the black ones, Z / X change
                octave. <kbd>Ctrl K</kbd> turns it off.
              </span>
            </div>
          )}
        </div>
      )}
      <PluginWindow />
      <WarmthWindow />
      <SynthWindow />
      <StageWindow />
      <Dialogs />
      <Scanning />
      <Printing />
      {/* outside the studio's frame, so a dialog making the studio inert leaves the bar working over it */}
      <Bar />
      <MenuHost />
      <Toasts />
      <BounceStatus />
      <StartAudio />
    </>
  );
}
