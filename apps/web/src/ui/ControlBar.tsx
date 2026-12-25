/** The control bar: views, the transport, the display (position, time, tempo, signature, key) and status. */
import {
  BPM_MAX,
  BPM_MIN,
  meterOps,
  rampAt,
  rampsOf,
  tempoOps,
  tempoPointAt,
  withMeterAt,
  withTempoAt,
} from '@holo/agent/edits';
import {
  bpmAt,
  formatBarBeat,
  KEYS,
  meterAt,
  type Project,
  performed,
  type TempoPoint,
  TYPING_PORT,
  tickToBarBeat,
  tickToSeconds,
} from '@holo/session';
import {
  Circle,
  CircleDashed,
  FastForward,
  Gauge,
  Keyboard,
  Library,
  ListMusic,
  Maximize2,
  Minimize2,
  PanelLeft,
  Piano,
  Play,
  Rewind,
  Rows3,
  Settings,
  SkipBack,
  SlidersVertical,
  Smartphone,
  Square,
  Usb,
} from 'lucide-react';
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  apply,
  beginGesture,
  cancelGesture,
  captureRecent,
  endGesture,
  gestureChange,
  locate,
  moveBars,
  stop,
  toggleFullscreen,
  togglePlay,
  toggleRecord,
} from '../app/actions.ts';
import { barSign, useAgent } from '../app/agent.ts';
import { editorFills, isPhone, useLayout } from '../app/layout.ts';
import { closeBar, openBar, openSettings, store, useApp, useShow } from '../app/store.ts';
import { companion } from '../audio/companion.ts';
import { engine } from '../audio/engine.ts';
import { useSoundsComing } from '../audio/loading.ts';
import { midi } from '../audio/midi.ts';
import { CycleButton } from './Cycle.tsx';
import { startDrag, TAP, Wordmark } from './controls.tsx';
import { useFrame, useMedia, wake } from './frame.ts';
import { LONG_PRESS_MS } from './gesture.ts';
import { type Hold, useHold } from './hold.ts';
import { keyShort } from './key-short.ts';
import { openLearnMenu } from './learn-menu.ts';
import { MetronomeButton } from './Metronome.tsx';
import { openMenuAt } from './menu.tsx';
import { type Playback, PlaybackWatch } from './playback-watch.ts';
import { jog } from './ruler.ts';
import { Slash } from './slash.tsx';
import { tapTempo } from './tap-tempo.ts';
import { UndoRedo } from './UndoRedo.tsx';
import { ViewMenu } from './ViewMenu.tsx';

/** Where the bar is too narrow for the full display: the position shortens and the time goes (the CSS hides the rest). */
const NARROW_BAR = '(max-width: 950px), (max-width: 1100px) and (pointer: coarse)';
/** The least time between two readings of the position display, and of the DSP load (ms). */
const LCD_EVERY = 1000 / 30 - 2;
const DSP_EVERY = 100;

/** "9 1 1 7" as "  9 1 1   7": every digit keeps its place while the song plays. */
function padPosition(text: string): string {
  const [bar = '', beat = '', div = '', tick] = text.trim().split(/\s+/);
  const head = `${bar.padStart(3)} ${beat} ${div}`;
  return tick === undefined ? head : `${head} ${tick.padStart(3)}`;
}

/** A tempo as the display writes it: "120", "115.50". */
const tempoText = (bpm: number): string => (bpm % 1 ? bpm.toFixed(2) : String(bpm));

/**
 * What the display says of a point of the tempo map: a written tempo as it is ("115.50"), a step of a
 * rit. or accel. (or a fermata) to the nearest whole tempo, as its decimals would only flicker by.
 */
const pointText = (point: Pick<TempoPoint, 'bpm' | 'gen'>): string =>
  tempoText(point.gen ? Math.round(point.bpm) : point.bpm);

/** The tempo the display shows at a tick: the point in force there (120 in a song without one). */
function tempoShown(tempo: readonly TempoPoint[], tick: number): string {
  let found = tempo[0];
  for (const point of tempo) {
    if (point.tick > tick) break;
    found = point;
  }
  return found ? pointText(found) : '120';
}

/** The longest of some texts (the display's digits are all one width). */
const longest = (texts: readonly string[]): string => texts.reduce((a, b) => (b.length > a.length ? b : a), '');

/**
 * Text in a box as wide as the widest it can say: `all` lies under it, unseen, so the box (and the
 * display, and the transport beside it) keeps its width as the text changes while a song plays.
 */
function Steady({ className, text, all }: { className: string; text: string; all: readonly string[] }) {
  return (
    <span className={`${className} steady`}>
      <span>{text}</span>
      {[...new Set(all)].map((t) => (
        <span key={t} className="sizer" aria-hidden>
          {t}
        </span>
      ))}
    </span>
  );
}

function formatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** What the display shows of the tempo and time signature at a tick: when it changes, it's read again. */
function tempoReading(p: Project, tick: number): string {
  const ramp = rampAt(p, tick);
  return `${bpmAt(p.tempo, tick)} ${ramp ? ramp.slower : ''} ${tempoPointAt(p, tick).point.tick} ${meterAt(p.meter, tick).tick}`;
}

const SIGNATURES: [number, number, number[]?][] = [
  [4, 4],
  [4, 4, [3, 3, 2]],
  [3, 4],
  [2, 4],
  [5, 4],
  [6, 8],
  [7, 8, [2, 2, 3]],
  [9, 8],
  [12, 8],
];

/** How many of the song's sounds are still to come, as the display's caption says it (short in a compact one). */
export const toLoadText = (coming: number, compact = false): string =>
  compact ? `${coming} to load` : `${coming} ${coming === 1 ? 'sound' : 'sounds'} to load`;

/**
 * The display. Compact (a narrow bar, a phone) shortens the position and leaves out the time and the
 * key, unless `keyCell` asks for the key (a phone on its side has the room). There a tap on the
 * position shows the time in its place, and another the position again. `steady` keeps the tempo and
 * the time signature as wide as the widest they say in the song, so the display (and what's beside
 * it) doesn't shift as the song plays; a phone held upright leaves it out, as there the display fills
 * what's left of its row (nothing beside it moves) and a wider tempo would push the signature off.
 */
export function Lcd({
  compact = false,
  keyCell = !compact,
  steady = true,
}: {
  compact?: boolean;
  keyCell?: boolean;
  steady?: boolean;
}) {
  const project = useApp((s) => s.project);
  const showTime = useShow('barTime');
  const showSig = useShow('barSig');
  const showKey = useShow('barKey');
  const asTime = useApp((s) => s.positionTime) && compact;
  // the song's sounds still on their way (after Start), and whether Play waits for them
  const coming = useSoundsComing();
  const waiting = useApp((s) => s.playWaiting);
  const audioReady = useApp((s) => s.audioReady);
  const pos = useRef<HTMLSpanElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const [editingTempo, setEditingTempo] = useState(false);
  // Escape leaves the tempo as it was: the field's blur, as it goes, must not commit what was typed
  const canceled = useRef(false);
  // the click that opens the tempo field is the first tap; clicks after it, in time, set the tempo as they go
  const taps = useRef(tapTempo());
  const tapping = useRef(false);
  const tempoInput = useRef<HTMLInputElement>(null);
  // the widest tempo a drag of it has shown: the field keeps that width until the drag ends
  const dragWidest = useRef('');
  useEffect(
    () => () => {
      if (tapping.current) endGesture();
    },
    [],
  );
  // What the display last showed. It is read thirty times a second at most (a tick's digits are a
  // blur any faster), and nothing is worked out or written for a position, a song and a display
  // that are as they were: stopped, the display costs a comparison a frame.
  const shown = useRef({ at: 0, tick: Number.NaN, played: Number.NaN, project: null as Project | null, asTime: false });
  // (a render may have put a new cell on the screen: the next frame fills it)
  useEffect(() => {
    shown.current.tick = Number.NaN;
  });
  // where the tempo and the time signature are read (the playhead): read again once either changes there
  const [here, setHere] = useState(() => Math.max(0, engine.positionTick()));
  const hereRef = useRef(here);
  hereRef.current = here;
  useFrame((now) => {
    const p = store.get().project;
    if (!p) return;
    const was = shown.current;
    if (now - was.at < LCD_EVERY) return;
    const tick = engine.positionTick();
    const playedAt = engine.playedPosition();
    const timeShown = compact && store.get().positionTime;
    if (tick === was.tick && playedAt === was.played && p === was.project && timeShown === was.asTime) return;
    shown.current = { at: now, tick, played: playedAt, project: p, asTime: timeShown };
    const at = Math.max(0, tick);
    if (tempoReading(p, at) !== tempoReading(p, hereRef.current)) setHere(at);
    // (the time it's been playing: where the song repeats, the second time through is later)
    const played = () => formatTime(tickToSeconds(performed(p).tempo, Math.max(0, playedAt)));
    if (pos.current) {
      const text = timeShown
        ? played()
        : padPosition(tick < 0 ? `-${formatBarBeat(p.meter, 0)}` : formatBarBeat(p.meter, tick, !compact));
      if (pos.current.textContent !== text) pos.current.textContent = text;
    }
    if (time.current) {
      const text = played();
      if (time.current.textContent !== text) time.current.textContent = text;
    }
  });
  if (!project) return <div className="lcd" />;
  // the gradual change the playhead is inside (if any), and the change in force there, which dragging,
  // typing and tapping edit (the song's first, in a song with one tempo)
  const ramp = rampAt(project, here);
  const inForce = tempoPointAt(project, here).point;
  const m = meterAt(project.meter, here);
  const setBpm = (v: number, at = inForce.tick) => {
    const now = store.get().project ?? project;
    return tempoOps(now, withTempoAt(now, at, { bpm: Math.max(BPM_MIN, Math.min(BPM_MAX, v)) }));
  };
  // the widest the tempo and the time signature say anywhere in the song (the tempo map holds every
  // step of its rit. and accel.), so neither changes the display's width as the song plays
  const ramps = steady ? rampsOf(project) : [];
  const tempoWidest = steady ? [longest([...project.tempo.map(pointText), dragWidest.current])] : [];
  const tempoCaptions = [
    ...(ramps.length ? ['tempo'] : []),
    ...(ramps.some((r) => r.to < r.bpm) ? ['rit.'] : []),
    ...(ramps.some((r) => r.to > r.bpm) ? ['accel.'] : []),
  ];
  const sigs = steady ? project.meter.map((p) => `${p.num}/${p.den}`) : [];
  const sigCaptions = steady ? project.meter.map((p) => (p.groups ? p.groups.join('+') : 'sig')) : [];
  return (
    <section className={`lcd${compact ? ' compact' : ''}`} aria-label="Song position and tempo">
      <div
        className="lcd-pos"
        title={
          compact
            ? `${asTime ? 'Time' : 'Position (bar, beat, division)'}: tap to show the ${asTime ? 'position' : 'time'}, drag sideways to move a bar at a time. Double-tap: go to the beginning`
            : 'Position (bar, beat, division, tick): drag sideways to move a bar at a time. Double-click: go to the beginning'
        }
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          // a jog: each bar's worth of travel moves the playhead a bar (where the back and forward
          // buttons don't fit, a phone held upright, this is how to get around)
          let travel = 0;
          let tx = 0;
          let ty = 0;
          startDrag(e, {
            onMove: (dx, dy) => {
              tx += dx;
              ty += dy;
              const { bars, rest } = jog(travel + dx - dy);
              travel = rest;
              if (bars) moveBars(bars);
            },
            // a tap, where the time has no cell of its own, shows it here instead (or the position again)
            onEnd: (wasCanceled) => {
              if (compact && !wasCanceled && Math.hypot(tx, ty) < TAP)
                store.set((s) => ({ positionTime: !s.positionTime }));
            },
          });
        }}
        onDoubleClick={() => locate(0)}
      >
        <span className="value pos" ref={pos} />
        <span className={`caption${waiting || (audioReady && coming) ? ' loading' : ''}`} aria-live="polite">
          {/* how many of the song's sounds are still to come (a waiting Play or Record button says
              it's waiting for them; with them all in, it's waiting for note edits to render) */}
          {waiting && !coming
            ? compact
              ? 'rendering'
              : 'rendering notes'
            : waiting || (audioReady && coming)
              ? toLoadText(coming, compact)
              : compact
                ? asTime
                  ? 'time'
                  : 'position'
                : 'bar beat div tick'}
        </span>
      </div>
      {!compact && showTime && (
        <div className="lcd-time" title="Time">
          <span className="value small time" ref={time} />
          <span className="caption">time</span>
        </div>
      )}
      <div
        className="editable"
        title="Tempo: drag up or down, click to type, or keep clicking in time to tap it"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if (editingTempo) {
            // (the field keeps the focus, and what it shows stays selected to type over)
            e.preventDefault();
            const tapped = taps.current.tap(e.timeStamp);
            if (tapped === null) return;
            if (!tapping.current) {
              tapping.current = true;
              beginGesture('Tempo');
            }
            gestureChange(setBpm(tapped));
            const input = tempoInput.current;
            if (input) {
              input.value = String(Math.max(BPM_MIN, Math.min(BPM_MAX, tapped)));
              input.select();
            }
            return;
          }
          taps.current.reset();
          taps.current.tap(e.timeStamp);
          let v = inForce.bpm;
          const at = inForce.tick;
          let tx = 0;
          let ty = 0;
          let moved = false;
          beginGesture('Tempo');
          startDrag(e, {
            onMove: (dx, dy, ev) => {
              tx += dx;
              ty += dy;
              if (!moved && Math.hypot(tx, ty) < TAP) return;
              moved = true;
              v += (dx - dy) * (ev.shiftKey ? 0.05 : 0.5);
              // (the half steps between whole tempos are wider: the field holds that width as it goes)
              dragWidest.current = longest([dragWidest.current, tempoText(Math.max(BPM_MIN, Math.min(BPM_MAX, v)))]);
              gestureChange(setBpm(v, at));
            },
            onEnd: (wasCanceled) => {
              dragWidest.current = '';
              endGesture();
              // a click (a tap) without a drag opens the field
              if (!moved && !wasCanceled) {
                canceled.current = false;
                tapping.current = false;
                setEditingTempo(true);
              }
            },
          });
        }}
      >
        {editingTempo ? (
          <input
            ref={tempoInput}
            // biome-ignore lint/a11y/noAutofocus: the field appears because it was clicked
            autoFocus
            defaultValue={String(inForce.bpm)}
            onFocus={(e) => e.currentTarget.select()}
            inputMode="decimal"
            aria-label="Tempo"
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                canceled.current = true;
                if (tapping.current) {
                  tapping.current = false;
                  cancelGesture();
                }
                setEditingTempo(false);
              }
            }}
            onBlur={(e) => {
              if (!canceled.current) {
                const v = Number(e.currentTarget.value);
                const typed = v > 0 && v !== inForce.bpm;
                if (tapping.current) {
                  // what was typed over the tapped tempo is the same change: one undo step
                  if (typed) gestureChange(setBpm(v));
                  endGesture();
                } else if (typed) apply(setBpm(v), 'Tempo');
              }
              tapping.current = false;
              setEditingTempo(false);
            }}
          />
        ) : (
          <Steady className="value tempo" text={tempoShown(project.tempo, here)} all={tempoWidest} />
        )}
        {/* (inside a gradual change, which way it's going) */}
        <Steady className="caption" text={ramp ? (ramp.slower ? 'rit.' : 'accel.') : 'tempo'} all={tempoCaptions} />
      </div>
      {showSig && (
        <button
          type="button"
          className="btn bare cell"
          title={
            m.tick > 0 ? `Time signature (from bar ${tickToBarBeat(project.meter, m.tick).bar})` : 'Time signature'
          }
          aria-haspopup="menu"
          onClick={(e) =>
            openMenuAt(e.currentTarget, [
              { heading: 'Time signature' },
              ...SIGNATURES.map(([num, den, groups]) => ({
                label: `${num}/${den}${groups ? ` (${groups.join('+')})` : ''}`,
                checked: m.num === num && m.den === den && String(m.groups ?? '') === String(groups ?? ''),
                // the time signature in force at the playhead's bar (its pickup kept)
                onSelect: () => {
                  const now = store.get().project ?? project;
                  apply(
                    meterOps(withMeterAt(now, m.tick, { num, den, ...(groups ? { groups } : {}) })),
                    'Time Signature',
                  );
                },
              })),
            ])
          }
        >
          <Steady className="value small sig" text={`${m.num}/${m.den}`} all={sigs} />
          <Steady className="caption" text={m.groups ? m.groups.join('+') : 'sig'} all={sigCaptions} />
        </button>
      )}
      {keyCell && showKey && (
        <button
          type="button"
          className="btn bare cell lcd-key"
          // (compact, the key is written short: its whole name is here)
          title={compact && project.key ? `Key: ${project.key}` : 'Key'}
          aria-haspopup="menu"
          onClick={(e) =>
            openMenuAt(e.currentTarget, [
              // the notes, the chords and the MIDI effects' keys with it: the whole song (the names below
              // only say which key it's in)
              { label: 'Change key…', hint: 'Transpose song', onSelect: () => store.set({ dialog: 'transpose' }) },
              'sep',
              {
                label: 'No key',
                checked: !project.key,
                onSelect: () => apply([{ op: 'setProject', patch: { key: null } }], 'Key'),
              },
              { heading: 'Major' },
              ...KEYS.map((k) => ({
                label: `${k} major`,
                checked: project.key === `${k} major`,
                // (the list is longer than most windows: it opens on the song's key)
                focus: project.key === `${k} major`,
                onSelect: () => apply([{ op: 'setProject', patch: { key: `${k} major` } }], 'Key'),
              })),
              { heading: 'Minor' },
              ...KEYS.map((k) => ({
                label: `${k} minor`,
                checked: project.key === `${k} minor`,
                focus: project.key === `${k} minor`,
                onSelect: () => apply([{ op: 'setProject', patch: { key: `${k} minor` } }], 'Key'),
              })),
            ])
          }
        >
          <span className="value small key">{project.key ? (compact ? keyShort(project.key) : project.key) : '—'}</span>
          <span className="caption">key</span>
        </button>
      )}
    </section>
  );
}

/**
 * `capture`: Capture has a button of its own beside Record (where there's room for a fifth: not a
 * phone held upright, where holding Record does it).
 */
export function TransportButtons({ minimal = false, capture = false }: { minimal?: boolean; capture?: boolean }) {
  const playing = useApp((s) => s.playing);
  const recording = useApp((s) => s.recording);
  const waiting = useApp((s) => s.playWaiting);
  // Stop pressed again goes to the cycle's start where Play starts there, else to the beginning
  const backToCycle = useApp((s) => s.cycleFrom === 'top' && (s.project?.cycle.on ?? false));
  const stopTitle = `Stop (Space). Again: back to ${backToCycle ? 'the cycle’s start' : 'the beginning'}, all notes off`;
  const kept = useApp((s) => s.captureReady);
  // a finger held on Record keeps what was just played (Capture), wherever there's no button for it
  const held = useRef<{ timer: number; fired: boolean } | null>(null);
  const letGo = () => {
    if (held.current) clearTimeout(held.current.timer);
  };
  // a right-click (or a finger held) on Play or Stop: MIDI learn's menu for it
  const hold = useHold();
  return (
    <div className="transport">
      {!minimal && (
        <>
          <button
            type="button"
            className="btn tp-nav tp-start"
            title="Go to the beginning (Return)"
            aria-label="Go to the beginning (Return)"
            onClick={() => locate(0)}
          >
            <SkipBack />
          </button>
          <button
            type="button"
            className="btn tp-nav"
            title="Back a bar (,)"
            aria-label="Back a bar (,)"
            onClick={() => moveBars(-1)}
          >
            <Rewind />
          </button>
          <button
            type="button"
            className="btn tp-nav"
            title="Forward a bar (.)"
            aria-label="Forward a bar (.)"
            onClick={() => moveBars(1)}
          >
            <FastForward />
          </button>
        </>
      )}
      <button
        type="button"
        className="btn"
        title={stopTitle}
        aria-label={stopTitle}
        onClick={() => {
          if (hold.opened) return;
          stop();
        }}
        {...learnPress(hold, 'stop')}
      >
        <Square fill="currentColor" />
      </button>
      <button
        type="button"
        className={`btn play${playing ? ' on' : ''}${waiting === 'play' ? ' waiting' : ''}`}
        title={
          waiting === 'play'
            ? 'Plays when the sounds and the note edits are in: press again to call it off'
            : 'Play (Space)'
        }
        aria-label="Play (Space)"
        aria-pressed={playing}
        onClick={() => {
          if (hold.opened) return;
          void togglePlay();
        }}
        {...learnPress(hold, 'play')}
      >
        <Play fill="currentColor" />
      </button>
      <button
        type="button"
        className={`btn rec${recording ? ' on' : ''}${waiting === 'record' ? ' waiting' : ''}`}
        title={
          waiting === 'record'
            ? 'Records when the sounds and the note edits are in: press again to call it off'
            : 'Record (R)'
        }
        aria-label="Record (R)"
        aria-pressed={recording}
        onClick={() => {
          // a finger held on it captured: lifting it isn't a press of Record as well
          if (held.current?.fired) {
            held.current = null;
            return;
          }
          void toggleRecord();
        }}
        // (a right-click's menu: MIDI learn; a finger held captures)
        onContextMenu={(e) => {
          e.preventDefault();
          if (e.button === 2 && !held.current)
            openLearnMenu(e.clientX, e.clientY, { target: 'studio', param: 'record' });
        }}
        onPointerDown={(e) => {
          if (e.pointerType !== 'touch' || recording || waiting) return;
          letGo();
          const press = {
            fired: false,
            timer: window.setTimeout(() => {
              press.fired = true;
              captureRecent();
            }, LONG_PRESS_MS),
          };
          held.current = press;
        }}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onPointerLeave={letGo}
      >
        <Circle fill="currentColor" />
      </button>
      {capture && (
        <button
          type="button"
          className={`btn capture${kept ? ' ready' : ''}`}
          title={
            kept
              ? 'Capture: keep what you just played (Shift R)'
              : 'Capture (Shift R): keeps what you play without recording. Nothing has been played yet'
          }
          aria-label="Capture (Shift R)"
          onClick={captureRecent}
        >
          <CircleDashed />
        </button>
      )}
      <CycleButton />
    </div>
  );
}

export function SaveDot() {
  const state = useApp((s) => s.saveState);
  const cls = state === 'saved' ? 'ok' : state === 'saving' || state === 'dirty' ? 'busy' : 'bad';
  const text = {
    saved: 'Saved',
    dirty: 'Unsaved changes',
    saving: 'Saving…',
    offline: 'Offline: will save when the server answers',
    conflict: 'Changed elsewhere',
    error: 'Couldn’t save',
  }[state];
  return <span className={`status-dot ${cls}`} title={text} role="img" aria-label={text} />;
}

function MidiLight() {
  const dot = useRef<HTMLSpanElement>(null);
  // the newest activity the light has shown, and until when it stays lit for it
  const seen = useRef(0);
  const lit = useRef(0);
  useFrame((now) => {
    let last = 0;
    for (const t of midi.lastActivity.values()) last = Math.max(last, t);
    if (last > seen.current) {
      seen.current = last;
      // (the frame loop may have been at rest when it came: the flash is still its 90 ms on the screen)
      lit.current = Math.max(last, now - 10) + 90;
      wake();
    }
    const on = now < lit.current;
    const cls = `status-dot ${on ? 'flash' : store.get().midiStatus === 'on' ? 'ok' : ''}`;
    if (dot.current && dot.current.className !== cls) dot.current.className = cls;
  });
  return <span ref={dot} className="status-dot" />;
}

/** The audio thread's load (HO[LO] Engine's render thread's, when it plays), and the workers' when the song renders ahead, in words. */
export function dspSummary(d: ReturnType<typeof engine.dsp>): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const audio =
    `${engine.remote ? 'HO[LO] Engine’s render thread' : 'the audio thread'} ${pct(d.load)} of each ${engine.remote ? 'period' : 'block'}'s time` +
    (d.fine ? ` (peak ${pct(d.peak)}), ${d.overloads} overload${d.overloads === 1 ? '' : 's'}` : '');
  if (!d.ahead) return audio;
  const n = d.ahead.loads.length;
  return (
    `${audio}; the song plays ahead on ${n} more thread${n === 1 ? '' : 's'} (${d.ahead.loads.map(pct).join(', ')})` +
    (d.ahead.stalls
      ? `, which kept it waiting ${d.ahead.stalls} time${d.ahead.stalls === 1 ? '' : 's'} while playing`
      : '')
  );
}

/** Below this short-term loudness (LUFS) the mix counts as silent: the absolute gate of loudness metering. */
const HEARD_LUFS = -70;
const watch = new PlaybackWatch();
let watched: { at: number; state: Playback } = { at: Number.NEGATIVE_INFINITY, state: 'fine' };

/** HO[LO] Engine's sound card running short, so far (0 when the browser plays). */
const shortfalls = () => (engine.remote ? (companion.snapshot().stats?.underruns ?? 0) : 0);

/**
 * Whether playback keeps up (playback-watch.ts), read ten times a second at most: the meter and the
 * sign share one reading.
 */
function playback(now: number): Playback {
  if (now - watched.at < DSP_EVERY) return watched.state;
  const d = engine.dsp();
  // rendering ahead: the song keeps up while the busiest worker does (and the audio thread)
  const busiest = Math.max(0, ...(d.ahead?.loads ?? []));
  const short = engine.mixLoudness().short;
  const state = watch.read(now, {
    load: Math.max(d.load, busiest),
    // a block that overran, a block the song waited for (its threads weren't ready), the sound card
    // running short, a block the song waited for while this device's storage was read (its recordings
    // played from there)
    breaks: [d.overloads, d.ahead?.stalls ?? 0, shortfalls(), d.stream?.stalls ?? 0],
    heard: engine.playing || (short !== null && short > HEARD_LUFS),
  });
  watched = { at: now, state };
  return state;
}

/** What the meter's colour, and the sign, say. */
function playbackWords(state: Playback): string {
  if (state === 'broke') return 'The sound broke up just now: crackles, gaps or a slower song';
  if (state === 'near') return 'Near this device’s limit: the sound may crackle or the song slow down';
  return '';
}

const PLAYBACK_COLOR: Record<Playback, string> = {
  fine: 'var(--ok, #7ee08a)',
  near: 'var(--warn, #ffb74d)',
  broke: 'var(--danger, #ff6b6b)',
};

function DspMeter() {
  const bar = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLButtonElement>(null);
  // what the meter last showed: only a change is written, so a steady load costs the page no layout
  const last = useRef<{ width: number; state: Playback | null; pct: number }>({ width: -1, state: null, pct: -1 });
  const hover = useRef(false);
  const describe = () => {
    if (!box.current) return;
    const words = playbackWords(watched.state);
    const n = shortfalls();
    const short = n ? `; the sound card ran short ${n} time${n === 1 ? '' : 's'}` : '';
    box.current.title = `DSP load: ${dspSummary(engine.dsp())}${short}. ${words ? `${words}. ` : ''}Settings › Audio`;
  };
  const readAt = useRef(0);
  useFrame((now) => {
    // (ten readings a second: a load read every frame is a number nobody can follow)
    if (now - readAt.current < DSP_EVERY) return;
    readAt.current = now;
    const state = playback(now);
    const d = engine.dsp();
    const load = Math.max(d.load, ...(d.ahead?.loads ?? []));
    const width = Math.min(100, Math.round(Math.max(load, d.peak) * 100));
    const pct = Math.round(load * 100);
    const l = last.current;
    // (the bar is as wide as its track, scaled: a new load is a transform, with nothing laid out)
    if (bar.current && width !== l.width) bar.current.style.transform = `scaleX(${width / 100})`;
    // its colour is playback's: near the limit for a while, or broken up just now (not a moment's peak)
    if (bar.current && state !== l.state) bar.current.style.background = PLAYBACK_COLOR[state];
    if (text.current && pct !== l.pct) text.current.textContent = `${pct}%`;
    // the words behind the number are only put together while someone is reading them
    if (hover.current && (pct !== l.pct || state !== l.state)) describe();
    last.current = { width, state, pct };
  });
  return (
    <button
      ref={box}
      type="button"
      className="btn dsp-meter"
      title="DSP load. Settings › Audio"
      onClick={() => openSettings('audio')}
      onMouseEnter={() => {
        hover.current = true;
        describe();
      }}
      onMouseLeave={() => {
        hover.current = false;
      }}
      onFocus={describe}
    >
      <span className="dsp-label">DSP</span>
      <span className="dsp-track">
        <span ref={bar} className="dsp-bar" />
      </span>
      <span ref={text} className="dsp-value mono">
        0%
      </span>
    </button>
  );
}

/**
 * Where there's no meter (a phone, upright or on its side, a window too narrow for it, a tablet), a
 * sign that shows only while playback isn't fine: a gauge in amber near this device's limit, in red
 * for a few seconds after the sound broke up. A tap opens Audio settings, which give the readings and
 * what to do.
 */
export function PlaybackSign() {
  const [state, setState] = useState<Playback>('fine');
  useFrame((now) => {
    const next = playback(now);
    if (next !== state) setState(next);
  });
  if (state === 'fine') return null;
  const label = `${playbackWords(state)}. Settings › Audio`;
  return (
    <button
      type="button"
      className={`btn ghost icon playback-sign ${state}`}
      title={label}
      aria-label={label}
      onClick={() => openSettings('audio')}
    >
      <Gauge />
    </button>
  );
}

/**
 * The bar's button: every command, track and marker, found by name. The agent's only sign outside the
 * bar is on it: a ring while a request of this device's works on the open song, a dot while a reply
 * waits (on this song or another: the bar says which).
 */
export function BarButton() {
  const project = useApp((s) => s.project?.id ?? null);
  const sign = useAgent((a) => barSign(a, project));
  const busy = sign === 'busy' || sign === 'busy done';
  const done = sign === 'done' || sign === 'busy done';
  return (
    <button
      type="button"
      className={`btn icon ghost cb-bar${sign ? ` ${sign}` : ''}`}
      title="Commands (Ctrl /)"
      aria-label={
        busy && done
          ? 'Commands (Ctrl /): working on your request, and a reply is waiting'
          : busy
            ? 'Commands (Ctrl /): working on your request'
            : done
              ? 'Commands (Ctrl /): a reply is waiting'
              : 'Commands (Ctrl /)'
      }
      aria-haspopup="dialog"
      // (the page leaves it in reach, beside or above it: a second press puts it away)
      onClick={() => (store.get().bar ? closeBar() : openBar())}
    >
      {busy ? <span className="ring" aria-hidden="true" /> : <Slash />}
      {done && <span className="cb-dot" aria-hidden="true" />}
    </button>
  );
}

export function ControlBar() {
  const layout = useLayout();
  const phone = isPhone(layout);
  const title = useApp((s) => s.project?.title ?? '');
  const editor = useApp((s) => s.editor);
  // the tracks are on screen, on their own or over the editor: everywhere but where the editor fills the window
  const tracksShown = useApp((s) => !editorFills(layout, s.editor, s.editorFull));
  const inspector = useApp((s) => s.inspector);
  const library = useApp((s) => s.library);
  const typing = useApp((s) => s.typing);
  const ports = useApp((s) => s.midiPorts.filter((p) => p.source === 'device').length);
  const remotes = useApp((s) => s.peers.filter((p) => p.role === 'remote').length);
  const show = useApp((s) => s.show);
  const narrow = useMedia(NARROW_BAR);
  const [full, setFull] = useState(() => document.fullscreenElement !== null);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  if (phone) {
    return (
      <div className="control-bar">
        <div className="left">
          <div className="brand">
            <button
              type="button"
              className="btn bare mark"
              title="About HO[LO] Desk"
              onClick={() => store.set({ dialog: 'about' })}
            >
              <Wordmark />
            </button>
            <button
              type="button"
              className="btn bare title"
              title="Songs (open, new, import)"
              onClick={() => store.set({ dialog: 'projects' })}
            >
              {title}
            </button>
            <SaveDot />
          </div>
        </div>
        <div className="right">
          {/* (no room for the DSP meter: playback shows here only while it isn't fine) */}
          <PlaybackSign />
          <UndoRedo button="btn ghost icon" />
          {/* the bar, as on a desktop; the metronome and View are in Settings, which has a tab for each */}
          <BarButton />
          <button
            type="button"
            className="btn ghost icon"
            title="Settings"
            aria-label="Settings"
            onClick={() => openSettings()}
          >
            <Settings />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="control-bar">
      <div className="left">
        <div className="brand">
          <button
            type="button"
            className="btn bare mark"
            title="About HO[LO] Desk"
            onClick={() => store.set({ dialog: 'about' })}
          >
            <Wordmark desk />
          </button>
          <button
            type="button"
            className="btn bare title"
            title="Songs (open, new, import)"
            onClick={() => store.set({ dialog: 'projects' })}
          >
            {title}
          </button>
          <SaveDot />
        </div>
        {/* where the bar is too narrow for the song's name, this is the way to the songs */}
        <button
          type="button"
          className="btn icon cb-songs"
          title="Songs (open, new, import)"
          aria-label="Songs (open, new, import)"
          onClick={() => store.set({ dialog: 'projects' })}
        >
          <ListMusic />
        </button>
        {/* the Inspector opens at the left, so its button stays on this side */}
        <button
          type="button"
          className={`btn icon${inspector ? ' on' : ''}`}
          title="Inspector (I)"
          aria-label="Inspector (I)"
          aria-pressed={inspector}
          onClick={() => store.set({ inspector: !inspector })}
        >
          <PanelLeft />
        </button>
        {show.barUndo && <UndoRedo group="seg cb-undo" />}
      </div>
      <div className="hstack cb-center">
        <TransportButtons minimal={!show.barNav} capture={show.barCapture} />
        <Lcd compact={narrow} />
        {show.barMetronome && <MetronomeButton className="btn icon cb-metro" title="Metronome (K)" />}
      </div>
      <div className="right">
        {/* the Library opens at the right, so its button sits here */}
        <div className="seg">
          <button
            type="button"
            className={`btn icon${library ? ' on' : ''}`}
            title="Library (Y)"
            aria-label="Library (Y)"
            aria-pressed={library}
            onClick={() => store.set({ library: !library })}
          >
            <Library />
          </button>
        </div>
        <div className="seg">
          {/* the tracks on their own: whatever editor is open closes. Where the editor fills the window,
              it's how the tracks come back; with the editor under them it's lit too, since they show.
              (Each of the three is lit while what it opens is on screen.) */}
          <button
            type="button"
            className={`btn icon${tracksShown ? ' on' : ''}`}
            title={
              editor === null ? 'Tracks' : `Tracks on their own: closes the ${editor === 'mixer' ? 'Mixer' : 'editor'}`
            }
            aria-label="Tracks"
            aria-pressed={tracksShown}
            onClick={() => store.set({ editor: null })}
          >
            <Rows3 />
          </button>
          <button
            type="button"
            className={`btn icon${editor === 'piano' ? ' on' : ''}`}
            title="Piano Roll (P)"
            aria-label="Piano Roll (P)"
            aria-pressed={editor === 'piano'}
            onClick={() => store.set({ editor: editor === 'piano' ? null : 'piano' })}
          >
            <Piano />
          </button>
          <button
            type="button"
            className={`btn icon${editor === 'mixer' ? ' on' : ''}`}
            title="Mixer (X)"
            aria-label="Mixer (X)"
            aria-pressed={editor === 'mixer'}
            onClick={() => store.set({ editor: editor === 'mixer' ? null : 'mixer' })}
          >
            <SlidersVertical />
          </button>
        </div>
        {show.barTyping && (
          <button
            type="button"
            className={`btn icon cb-optional${typing ? ' on' : ''}`}
            title="Keyboard Piano (Ctrl K)"
            aria-label="Keyboard Piano (Ctrl K)"
            aria-pressed={typing}
            onClick={() => {
              store.set({ typing: !typing });
              midi.addVirtualPort(TYPING_PORT, 'typing');
            }}
          >
            <Keyboard />
          </button>
        )}
        {show.barMidi && (
          <button
            type="button"
            className="btn cb-midi"
            title={`MIDI: ${ports} device${ports === 1 ? '' : 's'}`}
            aria-label={`MIDI: ${ports} device${ports === 1 ? '' : 's'}`}
            onClick={() => openSettings('midi')}
          >
            <Usb />
            <MidiLight />
          </button>
        )}
        {show.barDsp && <DspMeter />}
        {/* (where the bar is too narrow for the meter, the CSS shows this in its place) */}
        {show.barDsp && <PlaybackSign />}
        {show.barRemote && (
          <button
            type="button"
            className={`btn icon ghost cb-remote${remotes ? ' on' : ''}`}
            title={remotes ? `Remote: ${remotes} connected` : 'Control from your phone (HO[LO] Remote)'}
            aria-label={remotes ? `Remote: ${remotes} connected` : 'Control from your phone (HO[LO] Remote)'}
            onClick={() => store.set({ dialog: 'remote' })}
          >
            <Smartphone />
          </button>
        )}
        {show.barFullscreen && (
          <button
            type="button"
            className="btn icon ghost cb-optional"
            title="Full screen (Ctrl Shift F)"
            aria-label="Full screen (Ctrl Shift F)"
            aria-pressed={full}
            onClick={toggleFullscreen}
          >
            {full ? <Minimize2 /> : <Maximize2 />}
          </button>
        )}
        {/* the bar: every command, track and marker, found by name; always here, as it reaches what's hidden */}
        <BarButton />
        <ViewMenu />
        <button
          type="button"
          className="btn icon ghost cb-settings"
          title="Settings"
          aria-label="Settings"
          onClick={() => openSettings()}
        >
          <Settings />
        </button>
      </div>
    </div>
  );
}

/** A transport button's MIDI learn menu: a right-click, or a finger held (then its lift presses nothing). */
function learnPress(hold: Hold, param: 'play' | 'stop') {
  const menu = (x: number, y: number) => openLearnMenu(x, y, { target: 'studio', param });
  return {
    onPointerDown: (e: ReactPointerEvent) => hold.down(e, menu),
    onContextMenu: (e: ReactMouseEvent) => hold.context(e, menu),
  };
}
