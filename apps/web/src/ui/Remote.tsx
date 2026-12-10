/**
 * HO[LO] Remote: the phone by your instruments, driving the studio open on another device (as Logic
 * Remote drives Logic). The display, the transport, the tracks and their faders, a keyboard and pads
 * that play into the studio, and the song's markers. It plays no sound itself.
 */
import {
  barToTick,
  formatBarBeat,
  type Instrument,
  type MeterPoint,
  secondsToTick,
  type TempoPoint,
  tickToSeconds,
} from '@holo/session';
import {
  Circle,
  FastForward,
  Flag,
  Headphones,
  Metronome,
  Music2,
  Play,
  Redo2,
  Repeat,
  Rewind,
  Rows3,
  Save,
  ScanLine,
  SkipBack,
  SlidersVertical,
  Square,
  Undo2,
  WifiOff,
} from 'lucide-react';
import {
  lazy,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  activeStudio,
  chooseStudio,
  command,
  levels,
  optimistic,
  type RemoteState,
  remote,
  STALE_MS,
  type StudioState,
  type StudioTrack,
  sendMidi,
  useRemote,
} from '../app/remote.ts';
import { dbToFader, Fader, faderToDb, formatDb, observeVisible, Wordmark } from './controls.tsx';
import { keepAwake, useFrame, wake } from './frame.ts';
import { PlayPad } from './PlayPad.tsx';

/** Maximum update cadence (ms) for RemoteLcd and LevelBar (~30 Hz). */
const LCD_EVERY = 33;
const METER_EVERY = 32;

function instrumentSame(a: Instrument | undefined, b: Instrument | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'synth' && b.type === 'synth') return a.preset === b.preset;
  if ((a.type === 'sampler' && b.type === 'sampler') || (a.type === 'performance' && b.type === 'performance')) {
    return a.pack === b.pack && a.name === b.name;
  }
  return true;
}

function trackSame(a: StudioTrack, b: StudioTrack): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.color === b.color &&
    a.kind === b.kind &&
    a.sub === b.sub &&
    a.armed === b.armed &&
    a.mute === b.mute &&
    a.solo === b.solo &&
    a.volume === b.volume &&
    a.pan === b.pan &&
    instrumentSame(a.instrument, b.instrument)
  );
}

/**
 * Reconcile incoming JSON track arrays from studio heartbeats so unchanged tracks keep their
 * object identity and unchanged lists keep the exact same array reference (preventing playhead
 * heartbeats from cascading re-renders into TracksTab / MixerTab).
 */
function stabilizeTracks(prev: StudioTrack[] | null, next: StudioTrack[] | null): StudioTrack[] | null {
  if (prev === next) return prev;
  if (!prev || !next) return next;
  if (prev.length !== next.length) return next;
  let changed = false;
  let out: StudioTrack[] | null = null;
  for (let i = 0; i < next.length; i++) {
    const p = prev[i] as StudioTrack;
    const n = next[i] as StudioTrack;
    if (trackSame(p, n)) {
      if (out) out[i] = p;
    } else {
      if (!changed) {
        changed = true;
        out = prev.slice(0, i);
      }
      (out as StudioTrack[])[i] = n;
    }
  }
  return changed ? out : prev;
}

function useRemoteTracks(): StudioTrack[] | null {
  const ref = useRef<StudioTrack[] | null>(null);
  return useRemote((r) => {
    const next = activeStudio(r)?.state.tracks ?? null;
    const stable = stabilizeTracks(ref.current, next);
    ref.current = stable;
    return stable;
  });
}

function useRemoteEqual<T>(pick: (s: RemoteState) => T, equal: (a: T, b: T) => boolean): T {
  const ref = useRef<{ has: boolean; val: T }>({ has: false, val: undefined as T });
  return useRemote((s) => {
    const next = pick(s);
    if (ref.current.has && equal(ref.current.val, next)) return ref.current.val;
    ref.current = { has: true, val: next };
    return next;
  });
}

type Tab = 'tracks' | 'mixer' | 'play' | 'markers' | 'scan';

const TABS: [Tab, string, typeof Rows3][] = [
  ['tracks', 'Tracks', Rows3],
  ['mixer', 'Mixer', SlidersVertical],
  ['play', 'Play', Music2],
  ['markers', 'Markers', Flag],
  ['scan', 'Scan', ScanLine],
];

// scanning sheet music with the phone's camera: loaded when the tab is opened
const NewScan = lazy(() => import('../score/scan/NewScan.tsx').then((m) => ({ default: m.NewScan })));

const DEFAULT_TEMPO: TempoPoint[] = [{ tick: 0, bpm: 120 }];
const DEFAULT_METER: MeterPoint[] = [{ tick: 0, num: 4, den: 4 }];

/**
 * Where the studio's playhead is now: its last report, carried on at the song's tempo while it plays.
 * A playing studio reports a few times a second, so when nothing has come for longer than that the
 * display stops where it is rather than running on from a studio it has lost touch with.
 */
function liveTick(s: StudioState, at: number): number {
  if (!s.playing) return s.tick;
  const tempo = s.tempo?.length ? s.tempo : [{ tick: 0, bpm: s.bpm }];
  const elapsed = Math.min(STALE_MS, Date.now() - at);
  let t = secondsToTick(tempo, tickToSeconds(tempo, Math.max(0, s.tick)) + elapsed / 1000);
  const c = s.cycle;
  if (c.on && c.end > c.start && s.tick < c.end && t >= c.end) t = c.start + ((t - c.end) % (c.end - c.start));
  return t;
}

/** Keep the screen on while the remote is in front (the browser lets go when it's hidden). */
function useWakeLock(): void {
  useEffect(() => {
    let lock: { release(): Promise<void> } | null = null;
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
    };
    const take = () => {
      if (document.visibilityState !== 'visible' || !nav.wakeLock) return;
      nav.wakeLock
        .request('screen')
        .then((l) => {
          lock = l;
        })
        .catch(() => undefined);
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      document.removeEventListener('visibilitychange', take);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}

export function Remote() {
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return (localStorage.getItem('holo:remote-tab') as Tab) || 'tracks';
    } catch {
      return 'tracks';
    }
  });
  const connection = useRemote((s) => s.connection);
  const stale = useRemote((s) => s.stale);
  const studioName = useRemote((s) => activeStudio(s)?.name ?? null);
  const studioAudio = useRemote((s) => activeStudio(s)?.state.audio ?? true);
  // out of touch: the host is unreachable, or the studio has gone quiet while it should be talking
  const lost = connection !== 'online' || stale !== null;
  useWakeLock();
  // the screen's pace while the studio plays, and for a moment after anything it says
  useEffect(() => keepAwake(() => activeStudio()?.state.playing === true), []);
  useEffect(() => remote.subscribe(wake), []);
  useEffect(() => {
    document.title = 'HO[LO] Remote';
    // a keyboard on the remote: Space plays and stops, R records
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea') || e.ctrlKey || e.metaKey) return;
      const playing = activeStudio()?.state.playing;
      if (e.code === 'Space') command(playing ? 'stop' : 'play');
      else if (e.key === 'r') command('record');
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const pick = (t: Tab) => {
    setTab(t);
    try {
      localStorage.setItem('holo:remote-tab', t);
    } catch {
      // remembered for this visit only
    }
  };
  return (
    <div className="remote">
      <RemoteBar />
      {studioName ? (
        <>
          <section className={`remote-deck${lost ? ' stale' : ''}`}>
            {lost && (
              <div className="remote-banner stale" role="status">
                <WifiOff size={15} />
                <span>
                  {connection === 'online'
                    ? `The studio hasn’t reported for ${stale} s`
                    : `Can’t reach HO[LO] on ${location.host}. Trying again…`}
                </span>
              </div>
            )}
            {!lost && !studioAudio && (
              <div className="remote-banner">
                <Headphones size={15} />
                <span>
                  The studio on <b>{studioName}</b> hasn’t started its audio. Press <b>Start the studio</b> there once,
                  then play from here.
                </span>
              </div>
            )}
            <RemoteLcd />
            <RemoteTransport />
          </section>
          <main className="remote-main">
            {tab === 'tracks' && <TracksTab />}
            {tab === 'mixer' && <MixerTab />}
            {tab === 'play' && <PlayTab />}
            {tab === 'markers' && <MarkersTab />}
            {tab === 'scan' && <ScanTab onDone={() => pick('tracks')} />}
          </main>
        </>
      ) : (
        <div className="remote-waiting">
          <Wordmark desk />
          <p>
            {connection === 'online'
              ? 'Waiting for the studio. Open HO[LO] Desk on the computer you play through; it appears here.'
              : connection === 'offline'
                ? `Can’t reach HO[LO] on ${location.host}. Trying again…`
                : 'Connecting…'}
          </p>
        </div>
      )}
      <nav className="tabbar remote-tabs" aria-label="Remote views">
        {TABS.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            className={tab === id ? 'active' : ''}
            aria-current={tab === id}
            onClick={() => pick(id)}
          >
            <Icon />
            {label}
          </button>
        ))}
      </nav>
      <Notice />
    </div>
  );
}

function RemoteBar() {
  const connection = useRemote((s) => s.connection);
  const names = useRemote((s) => Object.keys(s.studios).sort().join('\n'));
  const studioName = useRemote((s) => activeStudio(s)?.name ?? null);
  const title = useRemote((s) => activeStudio(s)?.state.title ?? null);
  const canUndo = useRemote((s) => activeStudio(s)?.state.canUndo ?? false);
  const canRedo = useRemote((s) => activeStudio(s)?.state.canRedo ?? false);
  const saveState = useRemote((s) => activeStudio(s)?.state.saveState ?? null);
  const list = names ? names.split('\n') : [];
  return (
    <header className="remote-bar">
      <span className="remote-brand">
        <Wordmark />
        <span className="remote-tag">Remote</span>
      </span>
      <span className={`status-dot ${connection === 'online' ? (studioName ? 'ok' : 'wait') : 'off'}`} />
      {list.length > 1 ? (
        <select
          className="select remote-picker"
          value={studioName ?? ''}
          aria-label="The studio to control"
          onChange={(e) => chooseStudio(e.target.value)}
        >
          {list.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      ) : (
        <span className="remote-studio" title="The studio this remote drives">
          {studioName ? `${title ?? 'Untitled'} · ${studioName}` : ''}
        </span>
      )}
      <span className="grow" />
      {studioName && (
        <>
          <button
            type="button"
            className="btn ghost icon"
            title="Undo"
            disabled={!canUndo}
            onClick={() => command('undo')}
          >
            <Undo2 />
          </button>
          <button
            type="button"
            className="btn ghost icon"
            title="Redo"
            disabled={!canRedo}
            onClick={() => command('redo')}
          >
            <Redo2 />
          </button>
          <button
            type="button"
            className={`btn ghost icon${saveState === 'dirty' ? ' unsaved' : ''}`}
            title={saveState === 'dirty' ? 'Save now' : 'Saved'}
            onClick={() => command('save')}
          >
            <Save />
          </button>
        </>
      )}
    </header>
  );
}

function RemoteLcd() {
  const hasStudio = useRemote((s) => activeStudio(s) !== null);
  const playing = useRemote((s) => activeStudio(s)?.state.playing ?? false);
  const recording = useRemote((s) => activeStudio(s)?.state.recording ?? false);
  const bpm = useRemote((s) => activeStudio(s)?.state.bpm ?? 120);
  const sig = useRemote((s) => activeStudio(s)?.state.sig ?? '4/4');
  const keySig = useRemote((s) => activeStudio(s)?.state.key ?? null);
  const pos = useRef<HTMLSpanElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const lastFrame = useRef(0);
  useFrame((now) => {
    if (now - lastFrame.current < LCD_EVERY) return;
    lastFrame.current = now;
    const a = activeStudio();
    if (!a) return;
    const s = a.state;
    const tick = liveTick(s, a.at);
    const meter = s.meter?.length ? s.meter : DEFAULT_METER;
    const tempo = s.tempo?.length ? s.tempo : DEFAULT_TEMPO;
    const p = tick < 0 ? '1 1 1' : formatBarBeat(meter, tick);
    if (pos.current && pos.current.textContent !== p) pos.current.textContent = p;
    const sec = tickToSeconds(tempo, Math.max(0, tick));
    const t = `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`;
    if (time.current && time.current.textContent !== t) time.current.textContent = t;
  });
  if (!hasStudio) return null;
  return (
    <section className={`remote-lcd lcd${recording ? ' recording' : ''}`} aria-label="Song position">
      <div className="pos">
        <span className="value" ref={pos} />
        <span className="caption">{recording ? 'recording' : playing ? 'playing' : 'bar beat div'}</span>
      </div>
      <div>
        <span className="value small" ref={time} />
        <span className="caption">time</span>
      </div>
      <div>
        <span className="value small">{Math.round(bpm * 10) / 10}</span>
        <span className="caption">tempo</span>
      </div>
      <div className="wide-only">
        <span className="value small">{sig}</span>
        <span className="caption">{keySig ?? 'sig'}</span>
      </div>
    </section>
  );
}

function RemoteTransport() {
  const hasStudio = useRemote((r) => activeStudio(r) !== null);
  const playing = useRemote((r) => activeStudio(r)?.state.playing ?? false);
  const recording = useRemote((r) => activeStudio(r)?.state.recording ?? false);
  const cycleOn = useRemote((r) => activeStudio(r)?.state.cycle.on ?? false);
  const metronome = useRemote((r) => activeStudio(r)?.state.metronome ?? false);
  if (!hasStudio) return null;
  return (
    <div className="remote-transport transport">
      <button type="button" className="btn" title="Go to the beginning" onClick={() => command('toStart')}>
        <SkipBack />
      </button>
      <button type="button" className="btn" title="Back a bar" onClick={() => command('back')}>
        <Rewind />
      </button>
      <button type="button" className="btn" title="Forward a bar" onClick={() => command('forward')}>
        <FastForward />
      </button>
      <button
        type="button"
        className="btn"
        title="Stop (twice: to the beginning, all notes off)"
        onClick={() => command('stop')}
      >
        <Square />
      </button>
      <button
        type="button"
        className={`btn play${playing ? ' on' : ''}`}
        title="Play"
        onClick={() => command(playing ? 'stop' : 'play')}
      >
        <Play />
      </button>
      <button
        type="button"
        className={`btn rec${recording ? ' on' : ''}`}
        title="Record"
        onClick={() => command('record')}
      >
        <Circle fill="currentColor" />
      </button>
      <button
        type="button"
        className={`btn cycle${cycleOn ? ' on' : ''}`}
        title="Cycle"
        onClick={() => {
          optimistic((x) => ({ ...x, cycle: { ...x.cycle, on: !x.cycle.on } }));
          command('cycle');
        }}
      >
        <Repeat />
      </button>
      <button
        type="button"
        className={`btn${metronome ? ' on' : ''}`}
        title="Metronome"
        onClick={() => {
          optimistic((x) => ({ ...x, metronome: !x.metronome }));
          command('metronome');
        }}
      >
        <Metronome />
      </button>
    </div>
  );
}

/** A level bar for a track (or "master") from the studio's meters. */
const LevelBar = memo(function LevelBar({ id, vertical = false }: { id: string; vertical?: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  // the dark cover over the bar's scale: it is drawn back as far as the level reaches
  const cover = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const drawn = useRef(-1);
  const lastFrame = useRef(0);
  const seen = useRef(true);
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    return observeVisible(el, (visible) => {
      seen.current = visible;
    });
  }, []);
  useFrame((now) => {
    if (!seen.current || now - lastFrame.current < METER_EVERY) return;
    const [l = 0, r = 0] = levels.get(id) ?? [];
    // decay here as well, between the studio's updates: by time, not by frame, so a screen that
    // draws twice as often doesn't drop the bar twice as fast
    const dt = lastFrame.current ? now - lastFrame.current : METER_EVERY;
    lastFrame.current = now;
    const v = Math.max(l, r, shown.current * 0.9 ** (dt / 16.7));
    shown.current = v;
    const db = v > 1e-5 ? 20 * Math.log10(v) : -90;
    const f = Math.max(0, Math.min(1, (db + 60) / 66));
    // (a level still showing keeps the screen's pace)
    const lit = f > 0;
    // written only when it has moved a five-hundredth of the bar, and as a scale: nothing is laid out
    const at = Math.round(f * 500) / 500;
    if (at === drawn.current) return lit;
    drawn.current = at;
    if (cover.current) cover.current.style.transform = `scale${vertical ? 'Y' : 'X'}(${1 - at})`;
    bar.current?.classList.toggle('hot', db > -1);
    return lit;
  });
  return (
    <div ref={bar} className={`level${vertical ? ' vertical' : ''}`}>
      <div ref={cover} />
    </div>
  );
});

function toggle(track: StudioTrack, what: 'mute' | 'solo' | 'armed') {
  optimistic((s) => ({ ...s, tracks: s.tracks.map((t) => (t.id === track.id ? { ...t, [what]: !t[what] } : t)) }));
  command(what === 'armed' ? 'arm' : what, { track: track.id });
}

const TrackChips = memo(function TrackChips({ track }: { track: StudioTrack }) {
  return (
    <div className="chips" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`chip mute${track.mute ? ' on' : ''}`}
        aria-label={`Mute ${track.name}`}
        aria-pressed={track.mute}
        onClick={() => toggle(track, 'mute')}
      >
        M
      </button>
      <button
        type="button"
        className={`chip solo${track.solo ? ' on' : ''}`}
        aria-label={`Solo ${track.name}`}
        aria-pressed={track.solo}
        onClick={() => toggle(track, 'solo')}
      >
        S
      </button>
      <button
        type="button"
        className={`chip rec${track.armed ? ' on' : ''}`}
        aria-label={`Record-arm ${track.name}`}
        aria-pressed={track.armed}
        onClick={() => toggle(track, 'armed')}
      >
        R
      </button>
    </div>
  );
});

/**
 * A fader's value while a finger is on it: shown at once, sent to the studio at most every 35 ms and
 * once more as the finger lifts, then kept a moment longer until the studio's report catches up (so
 * the fader doesn't snap back to the old value for a frame). A new touch cancels that moment, and so
 * does leaving the screen.
 */
function useHeldValue(send: (v: number) => void, end: () => void) {
  const [local, setLocal] = useState<number | null>(null);
  const latest = useRef({ send, end });
  latest.current = { send, end };
  const sentAt = useRef(0);
  const held = useRef<number | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const actions = useMemo(
    () => ({
      begin() {
        window.clearTimeout(timer.current);
        held.current = null;
        sentAt.current = 0;
      },
      move(v: number) {
        held.current = v;
        setLocal(v);
        const now = performance.now();
        if (now - sentAt.current > 35) {
          sentAt.current = now;
          latest.current.send(v);
        }
      },
      /** The finger lifts: the value it lifted at (else the last one held) is sent whether or not throttled out. */
      finish(v: number | null = held.current) {
        if (v !== null) {
          setLocal(v);
          latest.current.send(v);
        }
        latest.current.end();
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setLocal(null), 600);
      },
    }),
    [],
  );
  return { local, ...actions };
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/**
 * A fader a thumb can work: drag anywhere along it (not jump to where you touch), one undo step in the
 * studio per touch. Animates .fill and .thumb via GPU-composited transforms on direct refs during drag
 * so pointermove causes zero layout recalculations and zero React re-renders. From a keyboard the arrows
 * nudge it (Shift: ten times as far, Alt: a tenth), Home and End take it to the ends.
 */
const SlideFader = memo(function SlideFader({
  value,
  toUnit,
  fromUnit,
  format,
  onChange,
  onBegin,
  onEnd,
  color,
  center = false,
  label,
}: {
  value: number;
  toUnit: (v: number) => number;
  fromUnit: (u: number) => number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  onBegin: () => void;
  onEnd: () => void;
  color: string;
  center?: boolean;
  label: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const heldRef = useRef<number | null>(null);
  const sentAtRef = useRef(0);
  const holdTimerRef = useRef(0);
  const latest = useRef({ value, toUnit, fromUnit, format, onChange, onBegin, onEnd, center });
  latest.current = { value, toUnit, fromUnit, format, onChange, onBegin, onEnd, center };

  const shown = heldRef.current ?? value;
  const u = toUnit(shown);
  const text = format(shown);
  const lastTextRef = useRef(text);
  lastTextRef.current = text;

  const paint = useCallback((v: number) => {
    const cur = latest.current;
    const nextU = cur.toUnit(v);
    const nextFrom = cur.center ? Math.min(0.5, nextU) : 0;
    const nextTo = cur.center ? Math.max(0.5, nextU) : nextU;
    if (fillRef.current) {
      fillRef.current.style.transform = `translateX(${nextFrom * 100}%) scaleX(${nextTo - nextFrom})`;
    }
    if (thumbRef.current) {
      thumbRef.current.style.transform = `translateX(${nextU * 100}%)`;
    }
    const nextText = cur.format(v);
    if (readoutRef.current) {
      if (lastTextRef.current !== nextText) {
        lastTextRef.current = nextText;
        readoutRef.current.textContent = nextText;
      }
      readoutRef.current.classList.toggle('left', nextU > 0.55);
    }
    if (rootRef.current) {
      rootRef.current.setAttribute('aria-valuenow', String(Math.round(nextU * 100)));
      rootRef.current.setAttribute('aria-valuetext', nextText);
    }
  }, []);

  useEffect(() => () => window.clearTimeout(holdTimerRef.current), []);

  const scheduleRelease = useCallback(() => {
    window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = window.setTimeout(() => {
      heldRef.current = null;
      paint(latest.current.value);
    }, 600);
  }, [paint]);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const width = el.getBoundingClientRect().width;
    const startX = e.clientX;
    const cur = latest.current;
    const start = cur.toUnit(heldRef.current ?? cur.value);
    window.clearTimeout(holdTimerRef.current);
    sentAtRef.current = 0;
    cur.onBegin();
    const at = (ev: PointerEvent) => latest.current.fromUnit(clamp01(start + (ev.clientX - startX) / width));
    const move = (ev: PointerEvent) => {
      const v = at(ev);
      heldRef.current = v;
      paint(v);
      const now = performance.now();
      if (now - sentAtRef.current > 35) {
        sentAtRef.current = now;
        latest.current.onChange(v);
      }
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      const v = at(ev);
      heldRef.current = v;
      paint(v);
      latest.current.onChange(v);
      latest.current.onEnd();
      scheduleRelease();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = 0.02 * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
    const cur = latest.current;
    const curU = cur.toUnit(heldRef.current ?? cur.value);
    let next: number;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = curU + step;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = curU - step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 1;
    else return;
    e.preventDefault();
    // one undo step per press, as one touch is
    window.clearTimeout(holdTimerRef.current);
    const v = cur.fromUnit(clamp01(next));
    heldRef.current = v;
    paint(v);
    cur.onBegin();
    cur.onChange(v);
    cur.onEnd();
    scheduleRelease();
  };

  const from = center ? Math.min(0.5, u) : 0;
  const to = center ? Math.max(0.5, u) : u;
  return (
    <div
      ref={rootRef}
      className="slide-fader"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(u * 100)}
      aria-valuetext={text}
      onPointerDown={down}
      onKeyDown={key}
      style={{ ['--c' as string]: color }}
    >
      <div ref={fillRef} className="fill" style={{ transform: `translateX(${from * 100}%) scaleX(${to - from})` }} />
      <div ref={thumbRef} className="thumb" style={{ transform: `translateX(${u * 100}%)` }} />
      <span ref={readoutRef} className={`readout${u > 0.55 ? ' left' : ''}`}>
        {text}
      </span>
    </div>
  );
});

/** Pan in the studio's own words (as its pan knob writes it: 64 steps a side, 0 is C). */
const panText = (p: number) => {
  const n = Math.round(p * 64);
  return n === 0 ? 'C' : `${n < 0 ? 'L' : 'R'}${Math.abs(n)}`;
};

const faderFromUnit = (u: number) => {
  const db = faderToDb(u);
  return db > -0.25 && db < 0.25 ? 0 : Math.round(db * 10) / 10;
};
const formatVolume = (v: number) => `${formatDb(v)} dB`;
const panToUnit = (p: number) => (p + 1) / 2;
const panFromUnit = (u: number) => {
  const p = u * 2 - 1;
  return Math.abs(p) < 0.03 ? 0 : Math.round(p * 64) / 64;
};

const TrackControls = memo(function TrackControls({ track }: { track: StudioTrack }) {
  const onBegin = useCallback(() => command('channel', { target: track.id, phase: 'begin' }), [track.id]);
  const onVolume = useCallback(
    (volume: number) => command('channel', { target: track.id, phase: 'move', volume }),
    [track.id],
  );
  const onPan = useCallback((pan: number) => command('channel', { target: track.id, phase: 'move', pan }), [track.id]);
  const onEnd = useCallback(() => command('channel', { target: track.id, phase: 'end' }), [track.id]);
  return (
    <div className="remote-track-controls">
      <div className="ctl">
        <span className="label">Volume</span>
        <SlideFader
          value={track.volume}
          toUnit={dbToFader}
          fromUnit={faderFromUnit}
          format={formatVolume}
          color={track.color}
          label={`${track.name} volume`}
          onBegin={onBegin}
          onChange={onVolume}
          onEnd={onEnd}
        />
      </div>
      <div className="ctl">
        <span className="label">Pan</span>
        <SlideFader
          value={track.pan}
          toUnit={panToUnit}
          fromUnit={panFromUnit}
          format={panText}
          color={track.color}
          label={`${track.name} pan`}
          center
          onBegin={onBegin}
          onChange={onPan}
          onEnd={onEnd}
        />
      </div>
    </div>
  );
});

const TrackRow = memo(function TrackRow({ track, selected }: { track: StudioTrack; selected: boolean }) {
  return (
    <div className={`remote-track${selected ? ' selected' : ''}`} style={{ ['--c' as string]: track.color }}>
      <div
        className="row"
        onClick={() => {
          optimistic((x) => ({ ...x, selection: { ...x.selection, track: track.id } }));
          command('select', { track: track.id });
        }}
      >
        <span className="swatch" />
        <div className="names">
          <span className="name">{track.name}</span>
          <span className="sub">{track.sub}</span>
          <LevelBar id={track.id} />
        </div>
        <TrackChips track={track} />
      </div>
      {selected && <TrackControls track={track} />}
    </div>
  );
});

function TracksTab() {
  const tracks = useRemoteTracks();
  const selectedTrack = useRemote((r) => activeStudio(r)?.state.selection.track ?? null);
  if (!tracks) return null;
  if (!tracks.length) return <div className="remote-empty">This song has no tracks yet.</div>;
  return (
    <div className="remote-tracks">
      <p className="remote-hint">
        Tap a track to play it from here and from your keyboard (when nothing is armed, live MIDI goes to the selected
        track). <b>R</b> arms tracks to record.
      </p>
      {tracks.map((t) => (
        <TrackRow key={t.id} track={t} selected={t.id === selectedTrack} />
      ))}
    </div>
  );
}

const MasterStrip = memo(function MasterStrip({ volume, height }: { volume: number; height: number }) {
  const hold = useHeldValue(
    (v) => command('channel', { target: 'master', phase: 'move', volume: v }),
    () => command('channel', { target: 'master', phase: 'end' }),
  );
  const onBegin = useCallback(() => {
    hold.begin();
    command('channel', { target: 'master', phase: 'begin' });
  }, [hold.begin]);
  const onEnd = useCallback(() => hold.finish(), [hold.finish]);
  const db = hold.local ?? volume;
  return (
    <div className="mini-strip master">
      <span className="name">Stereo Out</span>
      <span className="db mono">{formatDb(db)}</span>
      <div className="fader-row">
        <Fader db={db} height={height} onBegin={onBegin} onChange={hold.move} onEnd={onEnd} />
        <LevelBar id="master" vertical />
      </div>
    </div>
  );
});

function MixerTab() {
  const tracks = useRemoteTracks();
  const selectedTrack = useRemote((r) => activeStudio(r)?.state.selection.track ?? null);
  const masterVolume = useRemote((r) => activeStudio(r)?.state.master?.volume ?? null);
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(240);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(Math.max(120, el.getBoundingClientRect().height - 150)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!tracks) return null;
  return (
    <div className="remote-mixer" ref={box}>
      {tracks.map((t) => (
        <MiniStrip key={t.id} track={t} height={height} selected={t.id === selectedTrack} />
      ))}
      {masterVolume !== null && <MasterStrip volume={masterVolume} height={height} />}
    </div>
  );
}

const MiniStrip = memo(function MiniStrip({
  track,
  height,
  selected,
}: {
  track: StudioTrack;
  height: number;
  selected: boolean;
}) {
  const hold = useHeldValue(
    (volume) => command('channel', { target: track.id, phase: 'move', volume }),
    () => command('channel', { target: track.id, phase: 'end' }),
  );
  const onBegin = useCallback(() => {
    hold.begin();
    command('channel', { target: track.id, phase: 'begin' });
  }, [hold.begin, track.id]);
  const onEnd = useCallback(() => hold.finish(), [hold.finish]);
  const db = hold.local ?? track.volume;
  return (
    <div className={`mini-strip${selected ? ' selected' : ''}`} style={{ ['--c' as string]: track.color }}>
      <span className="name" onClick={() => command('select', { track: track.id })}>
        {track.name}
      </span>
      <span className="db mono">{formatDb(db)}</span>
      <div className="fader-row">
        <Fader db={db} height={height} onBegin={onBegin} onChange={hold.move} onEnd={onEnd} />
        <LevelBar id={track.id} vertical />
      </div>
      <TrackChips track={track} />
    </div>
  );
});

interface PlayTarget {
  label: string;
  isArmed: boolean;
  color: string | undefined;
  instrument: Instrument | undefined;
}

function playTargetSame(a: PlayTarget, b: PlayTarget): boolean {
  return (
    a.label === b.label && a.isArmed === b.isArmed && a.color === b.color && instrumentSame(a.instrument, b.instrument)
  );
}

function PlayTab() {
  const studioName = useRemote((r) => activeStudio(r)?.name ?? 'the studio');
  const middleC = useRemote((r) => activeStudio(r)?.state.middleC);
  const target = useRemoteEqual<PlayTarget>((r) => {
    const s = activeStudio(r)?.state;
    if (!s) return { label: 'the selected track', isArmed: false, color: undefined, instrument: undefined };
    const selected = s.tracks.find((t) => t.id === s.selection.track);
    const armed = s.tracks.filter((t) => t.armed);
    const primary = armed[0] ?? selected;
    return {
      label: armed.length ? armed.map((t) => t.name).join(', ') : (selected?.name ?? 'the selected track'),
      isArmed: armed.length > 0,
      color: primary?.color,
      instrument: primary?.instrument,
    };
  }, playTargetSame);
  return (
    <div className="remote-play">
      <div className="remote-hint">
        Playing into <b>{target.label}</b>
        {target.isArmed ? ' (armed)' : ''} on {studioName}
      </div>
      <PlayPad onMidi={sendMidi} color={target.color} middleC={middleC} instrument={target.instrument} />
    </div>
  );
}

/** Photograph sheet music here; it goes to the song open in the studio, to be read there. */
function ScanTab({ onDone }: { onDone: () => void }) {
  const s = useRemote((r) => activeStudio(r)?.state);
  const studio = useRemote((r) => activeStudio(r)?.name);
  const [sent, setSent] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!s?.project) return <div className="remote-hint">Open a song in the studio to scan music into it.</div>;
  return (
    <div className="remote-scan">
      {sent && (
        <div className="remote-hint">
          Sent “{sent}” to the studio on {studio}: review it and read it in there.
        </div>
      )}
      {problem && <div className="remote-hint bad">{problem}</div>}
      <div className="scan-window inline">
        <Suspense fallback={<div className="remote-hint">Loading…</div>}>
          <NewScan
            project={{ id: s.project, title: s.title ?? 'the song' }}
            track={null}
            notify={setProblem}
            onClose={onDone}
            onSaved={(scan) => {
              setSent(scan.title);
              setProblem(null);
            }}
          />
        </Suspense>
      </div>
    </div>
  );
}

function MarkersTab() {
  const s = useRemote((r) => activeStudio(r)?.state);
  const [bar, setBar] = useState('');
  if (!s) return null;
  const meter = s.meter?.length ? s.meter : DEFAULT_METER;
  const go = () => {
    const n = Number(bar);
    if (n >= 1) command('locate', { tick: barToTick(meter, Math.floor(n)) });
  };
  return (
    <div className="remote-markers">
      <div className="remote-row">
        <input
          className="input mono"
          inputMode="numeric"
          placeholder="Bar"
          aria-label="Bar to go to"
          value={bar}
          onChange={(e) => setBar(e.target.value.replace(/[^\d]/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && go()}
        />
        <button type="button" className="btn" onClick={go}>
          Go to bar
        </button>
        <span className="grow" />
        <button type="button" className="btn primary" onClick={() => command('marker')}>
          <Flag size={14} /> Marker here
        </button>
      </div>
      <div className="remote-row">
        <span className="label">Count-in</span>
        <div className="seg">
          {[0, 1, 2].map((n) => (
            <button
              key={n}
              type="button"
              className={`btn${s.countIn === n ? ' on' : ''}`}
              onClick={() => {
                optimistic((x) => ({ ...x, countIn: n }));
                command('countIn', { bars: n });
              }}
            >
              {n === 0 ? 'Off' : `${n} bar${n > 1 ? 's' : ''}`}
            </button>
          ))}
        </div>
        <span className="grow" />
        <span className="muted mono">
          {s.cycle.on
            ? `Cycle ${formatBarBeat(meter, s.cycle.start)} – ${formatBarBeat(meter, s.cycle.end)}`
            : 'Cycle off'}
        </span>
      </div>
      {s.markers.length ? (
        <ul className="remote-marker-list">
          {s.markers.map((m, i) => {
            const next = s.markers[i + 1]?.tick ?? m.tick + barToTick(meter, 5) - barToTick(meter, 1);
            return (
              <li key={`${m.tick}-${m.name}`}>
                <button type="button" className="go" onClick={() => command('locate', { tick: m.tick })}>
                  <span className="mono at">{m.at}</span>
                  <span className="name">{m.name}</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  title="Cycle this section"
                  onClick={() => command('cycleRange', { start: m.tick, end: next })}
                >
                  <Repeat size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="remote-empty">No markers yet. “Marker here” adds one where the playhead is.</div>
      )}
    </div>
  );
}

function Notice() {
  const notice = useRemote((s) => s.notice);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    setShown(notice.text);
    const t = setTimeout(() => setShown(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);
  return shown ? <div className="remote-notice">{shown}</div> : null;
}
