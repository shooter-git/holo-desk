/** The studio's frame: the desktop layout, the tablet's, and the phone's (portrait and landscape). */
import { Library as LibraryIcon, Music2, Piano, Rows3, Settings, SlidersVertical } from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { ensureAudio, resolveConflict } from '../app/actions.ts';
import { clampEditorHeight, fitEditorHeight, isPhone, type Layout, useLayout } from '../app/layout.ts';
import { otherStudioToDrive } from '../app/live.ts';
import { type MobileTab, openBar, openSettings, store, useApp, useShow } from '../app/store.ts';
import { useVersion } from '../app/version.ts';
import { audioFiles } from '../audio/files.ts';
import { midi } from '../audio/midi.ts';
import { BarButton, ControlBar, Lcd, SaveDot, TransportButtons } from './ControlBar.tsx';
import { Wordmark } from './controls.tsx';
import { keepAwake, wake } from './frame.ts';
import { Mixer, PluginWindow, StageWindow, SynthWindow } from './Mixer.tsx';
import { MenuHost } from './menu.tsx';
import { Inspector, LibraryPanel } from './Panels.tsx';
import { PianoRoll, PianoRollBar } from './PianoRoll.tsx';
import { useScrollCue } from './scroll-cue.ts';
import { spareTrackRoom, TracksArea } from './Tracks.tsx';
import { UndoRedo } from './UndoRedo.tsx';
import { DOUBLE_TAP_MS } from './view.ts';

/** The selected track's editor: the Piano Roll, or the Audio Editor for an audio track. */
function useAudioSelected(): boolean {
  return useApp((s) => s.project?.tracks.find((t) => t.id === s.selectedTrack)?.kind === 'audio');
}

// heavy optional views and overlays load the first time they're shown
const Dialogs = lazy(() => import('./Dialogs.tsx').then((m) => ({ default: m.Dialogs })));
const Bar = lazy(() => import('./Bar.tsx').then((m) => ({ default: m.Bar })));
const PlayPad = lazy(() => import('./PlayPad.tsx').then((m) => ({ default: m.PlayPad })));
const AudioEditor = lazy(() => import('./AudioEditor.tsx').then((m) => ({ default: m.AudioEditor })));
const AudioEditorBar = lazy(() => import('./AudioEditor.tsx').then((m) => ({ default: m.AudioEditorBar })));
const Score = lazy(() => import('../score/Score.tsx').then((m) => ({ default: m.Score })));
const ScoreBar = lazy(() => import('../score/Score.tsx').then((m) => ({ default: m.ScoreBar })));
const ScanWindow = lazy(() => import('../score/scan/ScanWindow.tsx'));
const PrintWindow = lazy(() => import('../score/Print.tsx'));

const BAR_SWIPE_PX = 36;
const BAR_SWIPE_MS = 600;

/** On a phone held upright, a short swipe down from the top bar opens the bar (even before Bar loads). */
function useBarSwipeDown(): void {
  useEffect(() => {
    let from: { x: number; y: number; at: number } | null = null;
    let to: { x: number; y: number } | null = null;
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      const onBar = (e.target as Element | null)?.closest?.('.phone-portrait > .control-bar');
      from = e.touches.length === 1 && t && onBar ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
      to = from;
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (from && t) to = { x: t.clientX, y: t.clientY };
    };
    const end = (e: TouchEvent) => {
      if (from && to) {
        const down = to.y - from.y;
        if (down >= BAR_SWIPE_PX && down > 1.5 * Math.abs(to.x - from.x) && e.timeStamp - from.at < BAR_SWIPE_MS)
          openBar();
      }
      from = null;
      to = null;
    };
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: true });
    document.addEventListener('touchend', end, { passive: true });
    document.addEventListener('touchcancel', end, { passive: true });
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', end);
    };
  }, []);
}

/** Modal dialogs (Songs, Settings, Key commands, About, Remote): loaded on first open. */
function DialogHost() {
  const open = useApp((s) => s.dialog !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <Dialogs />
    </Suspense>
  );
}

/** The command/agent bar: loaded on first open while keeping the phone swipe-down trigger active. */
function BarHost() {
  const open = useApp((s) => s.bar);
  useBarSwipeDown();
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}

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

/** Whether the notes editor shows the Score (an audio track always has its Audio Editor). */
function useScoreShown(audio: boolean): boolean {
  return useApp((s) => s.noteView === 'score') && !audio;
}

/** Piano Roll or Score, for an instrument track's notes. */
function NoteViewSwitch() {
  const view = useApp((s) => s.noteView);
  return (
    <div className="seg">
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
 * An editor's bar. Where it's wider than its pane (a phone held upright) it scrolls sideways, and
 * the edge that has more fades: the bar has no scrollbar to say so.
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

function EditorPane() {
  const editor = useApp((s) => s.editor);
  const height = clampEditorHeight(useApp((s) => s.editorHeight));
  const audio = useAudioSelected();
  const score = useScoreShown(audio);
  const lastPress = useRef(0);
  if (!editor) return null;
  const editorName = audio ? 'Audio Editor' : score ? 'Score' : 'Piano Roll';
  return (
    <section className="editor-pane" style={{ height }} aria-label={editor === 'piano' ? editorName : 'Mixer'}>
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
          let raf = 0;
          let pending: number | null = null;
          const commit = () => {
            raf = 0;
            if (pending === null) return;
            const next = pending;
            pending = null;
            store.set({ editorHeight: next });
          };
          const move = (ev: PointerEvent) => {
            if (ev.pointerId !== id) return;
            // a drag isn't the first click of a double-click
            if (Math.abs(ev.clientY - y0) > 3) lastPress.current = 0;
            h = clampEditorHeight(h - (ev.clientY - y));
            y = ev.clientY;
            pending = Math.round(h);
            if (!raf) raf = requestAnimationFrame(commit);
          };
          // a touch the browser takes over (a scroll, a system gesture) ends the drag like a lifted finger
          const up = () => {
            if (raf) {
              cancelAnimationFrame(raf);
              raf = 0;
            }
            commit();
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
      <PaneBar>
        {editor === 'piano' ? (
          audio ? (
            <Suspense fallback={<span className="title">Audio Editor</span>}>
              <AudioEditorBar />
            </Suspense>
          ) : score ? (
            <Suspense fallback={<span className="title">Score</span>}>
              <ScoreBar />
            </Suspense>
          ) : (
            <PianoRollBar />
          )
        ) : (
          <>
            <span className="title">Mixer</span>
            <span className="grow" />
            {/* as the editors have them: where the control bar is too narrow for its own, these are the only ones */}
            <UndoRedo group="seg" />
          </>
        )}
        {/* how the notes are shown; the Piano Roll and the Mixer themselves are opened at the top right */}
        {editor === 'piano' && !audio && <NoteViewSwitch />}
      </PaneBar>
      {editor === 'piano' ? (
        audio ? (
          <Suspense fallback={null}>
            <AudioEditor />
          </Suspense>
        ) : score ? (
          <Suspense fallback={<div className="score" />}>
            <Score />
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
  if (save !== 'conflict') return <div />;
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
                store.set((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) }));
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function BounceStatus() {
  const text = useApp((s) => s.bouncing);
  if (!text) return null;
  return (
    <div className="toasts bounce" aria-live="polite">
      <div className="toast">
        <span className="status-dot busy" />
        {text}
      </div>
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
  const score = useScoreShown(audio);
  return (
    <nav className="tabbar" aria-label="Views">
      {TABS.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          className={tab === id ? 'active' : ''}
          onClick={() => store.set({ mobileTab: id })}
          aria-current={tab === id}
        >
          <Icon />
          {id === 'editor' && audio ? 'Editor' : id === 'editor' && score ? 'Score' : label}
        </button>
      ))}
    </nav>
  );
}

function PhoneView() {
  const tab = useApp((s) => s.mobileTab);
  const audio = useAudioSelected();
  const score = useScoreShown(audio);
  if (tab === 'editor') {
    return (
      <div className="phone-view editor">
        <PaneBar>
          {audio ? (
            <Suspense fallback={null}>
              <AudioEditorBar />
            </Suspense>
          ) : score ? (
            <Suspense fallback={null}>
              <ScoreBar />
            </Suspense>
          ) : (
            <PianoRollBar />
          )}
          {!audio && <NoteViewSwitch />}
        </PaneBar>
        {audio ? (
          <Suspense fallback={null}>
            <AudioEditor />
          </Suspense>
        ) : score ? (
          <Suspense fallback={<div className="score" />}>
            <Score />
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
        <Suspense fallback={null}>
          <PlayPad />
        </Suspense>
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
            <TransportButtons minimal={!nav} />
            <Lcd compact keyCell />
            <SongTitle />
            {/* the bar; View is in Settings, as on a phone held upright */}
            <BarButton />
          </div>
          <Banners />
          <PhoneView />
        </div>
      </div>
    );
  }
  return (
    <div className="app phone phone-portrait" inert={inert}>
      <ControlBar />
      <Banners />
      <PhoneView />
      <div className="phone-dock">
        <div className="phone-transport">
          <TransportButtons minimal />
          <Lcd compact />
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

  useEffect(() => {
    document.documentElement.dataset.layout = layout;
  }, [layout]);

  // The screen is drawn at its own pace while a song plays, records, or monitors live audio input,
  // and wakes on state changes (store.set), live MIDI events, and arriving waveform peaks; left
  // alone and stopped, the frame loop sleeps completely (frame.ts).
  useEffect(() => {
    const playing = keepAwake(() => {
      const s = store.get();
      if (s.playing || s.recording) return true;
      const tracks = s.project?.tracks;
      if (tracks) {
        for (let i = 0; i < tracks.length; i++) {
          const t = tracks[i];
          if (t && t.kind === 'audio' && (t.armed || t.audioInput?.monitor)) return true;
        }
      }
      return false;
    });
    const onMidi = midi.onEvent(wake);
    const onPeaks = audioFiles.subscribe(wake);
    return () => {
      playing();
      onMidi();
      onPeaks();
    };
  }, []);

  // on a tablet the Inspector is an overlay: it doesn't start open over the tracks, however it was left
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, at launch
  useEffect(() => {
    if (overlays && store.get().inspector) store.set({ inspector: false });
  }, []);

  // a tap outside an overlay closes it (the tap still lands: selecting a track closes the Library over it)
  useEffect(() => {
    const el = workspace.current;
    if (!overlays || !el) return;
    const down = (e: PointerEvent) => {
      const s = store.get();
      if (!s.inspector && !s.library) return;
      if ((e.target as Element | null)?.closest?.('.overlay-panel')) return;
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
        <div className="app" inert={inert}>
          <ControlBar />
          <div className="app-body">
            <Banners />
            <div className="workspace" ref={workspace}>
              {inspector && !overlays ? <Inspector /> : <div />}
              <div className="center">
                <TracksArea />
                <EditorPane />
              </div>
              {library && !overlays ? <LibraryPanel /> : <div />}
              {overlays && inspector && <Inspector overlay />}
              {overlays && library && <LibraryPanel overlay />}
            </div>
          </div>
          {typing && (
            <div className="banner floating" role="status">
              <span>
                Musical Typing is on: A S D F G H J K play the white keys, W E T Y U the black ones, Z / X change
                octave. <kbd>Ctrl K</kbd> turns it off.
              </span>
            </div>
          )}
        </div>
      )}
      <PluginWindow />
      <SynthWindow />
      <StageWindow />
      <DialogHost />
      <Scanning />
      <Printing />
      {/* outside the studio's frame, so a dialog making the studio inert leaves the bar working over it */}
      <BarHost />
      <MenuHost />
      <Toasts />
      <BounceStatus />
      <StartAudio />
    </>
  );
}
