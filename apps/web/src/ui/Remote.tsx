/**
 * HO[LO] Remote: the phone by your instruments, driving the studio open on another device. The
 * display, the transport, the tracks and their faders, a keyboard and pads that play into the studio,
 * and the song's markers. It plays no sound itself.
 */
import {
  barToTick,
  formatBarBeat,
  type MeterPoint,
  secondsToTick,
  type TempoPoint,
  tickToSeconds,
} from '@holo/session';
import {
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDashed,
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
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  activeStudio,
  chooseStudio,
  command,
  levels,
  optimistic,
  remote,
  remoteRows,
  STALE_MS,
  type StudioState,
  type StudioTrack,
  sendMidi,
  useRemote,
  whereSoundPlays,
} from '../app/remote.ts';
import { foldsOf, keepFolds } from '../app/track-rows.ts';
import { dbToFader, Fader, faderToDb, formatDb, Wordmark } from './controls.tsx';
import { keepAwake, useFrame, wake } from './frame.ts';
import { PlayPad } from './PlayPad.tsx';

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
  const studio = useRemote((s) => activeStudio(s));
  const studios = useRemote((s) => s.studios);
  // out of touch: the host is unreachable, or the studio has gone quiet while it should be talking
  const lost = connection !== 'online' || stale !== null;
  // (a remote is a controller: what it plays is heard where the studios run, its keys and pads on each)
  const where = whereSoundPlays(studios, studio, lost);
  useWakeLock();
  // the screen's pace while the studio plays, and for a moment after anything it says
  useEffect(() => keepAwake(() => activeStudio()?.state.playing === true), []);
  useEffect(() => remote.subscribe(wake), []);
  useEffect(() => {
    document.title = 'HO[LO] Remote';
    // a keyboard on the remote: Space plays and stops, R records, Shift R captures
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea') || e.ctrlKey || e.metaKey) return;
      const playing = activeStudio()?.state.playing;
      if (e.code === 'Space') command(playing ? 'stop' : 'play');
      else if (e.key === 'R' && e.shiftKey) command('capture');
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
      {studio ? (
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
            {!lost && !studio.state.audio && (
              <div className="remote-banner">
                <Headphones size={15} />
                <span>
                  The studio on <b>{studio.name}</b> hasn’t started its audio. Press <b>Start the studio</b> there once,
                  then play from here.
                </span>
              </div>
            )}
            <RemoteLcd />
            <RemoteTransport />
            {where && <p className="remote-where">{where}</p>}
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
  const studio = useRemote((s) => activeStudio(s));
  const list = names ? names.split('\n') : [];
  const s = studio?.state;
  return (
    <header className="remote-bar">
      <span className="remote-brand">
        <Wordmark />
        <span className="remote-tag">Remote</span>
      </span>
      <span className={`status-dot ${connection === 'online' ? (studio ? 'ok' : 'wait') : 'off'}`} />
      {list.length > 1 ? (
        <select
          className="select remote-picker"
          value={studio?.name ?? ''}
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
          {studio ? `${studio.state.title ?? 'Untitled'} · ${studio.name}` : ''}
        </span>
      )}
      <span className="grow" />
      {s && (
        <>
          <button
            type="button"
            className="btn ghost icon"
            title="Undo"
            disabled={!s.canUndo}
            onClick={() => command('undo')}
          >
            <Undo2 />
          </button>
          <button
            type="button"
            className="btn ghost icon"
            title="Redo"
            disabled={!s.canRedo}
            onClick={() => command('redo')}
          >
            <Redo2 />
          </button>
          <button
            type="button"
            className={`btn ghost icon${s.saveState === 'dirty' ? ' unsaved' : ''}`}
            title={s.saveState === 'dirty' ? 'Save now' : 'Saved'}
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
  const studio = useRemote((s) => activeStudio(s));
  const pos = useRef<HTMLSpanElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  useFrame(() => {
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
  if (!studio) return null;
  const s = studio.state;
  return (
    <section className={`remote-lcd lcd${s.recording ? ' recording' : ''}`} aria-label="Song position">
      <div className="pos">
        <span className="value" ref={pos} />
        <span className="caption">{s.recording ? 'recording' : s.playing ? 'playing' : 'bar beat div'}</span>
      </div>
      <div>
        <span className="value small" ref={time} />
        <span className="caption">time</span>
      </div>
      <div>
        <span className="value small">{Math.round(s.bpm * 10) / 10}</span>
        <span className="caption">tempo</span>
      </div>
      <div className="wide-only">
        <span className="value small">{s.sig}</span>
        <span className="caption">{s.key ?? 'sig'}</span>
      </div>
    </section>
  );
}

function RemoteTransport() {
  const s = useRemote((r) => activeStudio(r)?.state);
  if (!s) return null;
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
        className={`btn play${s.playing ? ' on' : ''}`}
        title="Play"
        onClick={() => command(s.playing ? 'stop' : 'play')}
      >
        <Play />
      </button>
      <button
        type="button"
        className={`btn rec${s.recording ? ' on' : ''}`}
        title="Record"
        onClick={() => command('record')}
      >
        <Circle fill="currentColor" />
      </button>
      <button
        type="button"
        className="btn capture"
        title="Capture: keep what was just played in the studio"
        aria-label="Capture"
        onClick={() => command('capture')}
      >
        <CircleDashed />
      </button>
      <button
        type="button"
        className={`btn cycle${s.cycle.on ? ' on' : ''}${s.cycle.from === 'top' ? ' top' : ''}`}
        title={s.cycle.from === 'top' ? 'Cycle: Play starts at its top' : 'Cycle'}
        onClick={() => {
          optimistic((x) => ({ ...x, cycle: { ...x.cycle, on: !x.cycle.on } }));
          command('cycle');
        }}
      >
        <Repeat />
      </button>
      <button
        type="button"
        className={`btn${s.metronome ? ' on' : ''}`}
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
function LevelBar({ id, vertical = false }: { id: string; vertical?: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  // the dark cover over the bar's scale: it is drawn back as far as the level reaches
  const cover = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const drawn = useRef(-1);
  const lastFrame = useRef(0);
  useFrame((now) => {
    const [l = 0, r = 0] = levels.get(id) ?? [];
    // decay here as well, between the studio's updates: by time, not by frame, so a screen that
    // draws twice as often doesn't drop the bar twice as fast
    const dt = lastFrame.current ? now - lastFrame.current : 16.7;
    lastFrame.current = now;
    const v = Math.max(l, r, shown.current * 0.9 ** (dt / 16.7));
    shown.current = v;
    const db = v > 1e-5 ? 20 * Math.log10(v) : -90;
    const f = Math.max(0, Math.min(1, (db + 60) / 66));
    // (a level still showing keeps the screen's pace)
    if (f > 0) wake();
    // written only when it has moved a five-hundredth of the bar, and as a scale: nothing is laid out
    const at = Math.round(f * 500) / 500;
    if (at === drawn.current) return;
    drawn.current = at;
    if (cover.current) cover.current.style.transform = `scale${vertical ? 'Y' : 'X'}(${1 - at})`;
    bar.current?.classList.toggle('hot', db > -1);
  });
  return (
    <div ref={bar} className={`level${vertical ? ' vertical' : ''}`}>
      <div ref={cover} />
    </div>
  );
}

function toggle(track: StudioTrack, what: 'mute' | 'solo' | 'armed') {
  optimistic((s) => ({ ...s, tracks: s.tracks.map((t) => (t.id === track.id ? { ...t, [what]: !t[what] } : t)) }));
  command(what === 'armed' ? 'arm' : what, { track: track.id });
}

const MODE_NAMES = { read: 'Read', touch: 'Touch', latch: 'Latch', write: 'Write' } as const;

/**
 * A track's automation mode as a letter (A while it reads, T, L or W while it records): a tap switches
 * it between Read and Touch, so a fader ridden as the song plays is written into its automation. The
 * studio's own A button has Latch and Write too.
 */
function AutoChip({ track }: { track: StudioTrack }) {
  const mode = track.mode ?? 'read';
  const next = mode === 'read' ? 'touch' : 'read';
  return (
    <button
      type="button"
      className={`chip auto${mode === 'read' ? '' : ' on'}`}
      aria-label={`${track.name} automation: ${MODE_NAMES[mode]}. Tap for ${MODE_NAMES[next]}`}
      title={
        mode === 'read'
          ? 'Automation: Read. Tap for Touch: a fader moved as the song plays is written into its automation'
          : `Automation: ${MODE_NAMES[mode]}: a fader moved as the song plays is written. Tap for Read`
      }
      disabled={!!track.inactive}
      onClick={(e) => {
        e.stopPropagation();
        optimistic((s) => ({
          ...s,
          tracks: s.tracks.map((t) => (t.id === track.id ? { ...t, mode: next === 'read' ? undefined : next } : t)),
        }));
        command('automation', { track: track.id, mode: next });
      }}
    >
      {mode === 'read' ? 'A' : mode.charAt(0).toUpperCase()}
    </button>
  );
}

/** A track's mute, solo and arm (an inactive track's do nothing until the studio turns it on again); `auto`: its automation mode first. */
function TrackChips({ track, auto = false }: { track: StudioTrack; auto?: boolean }) {
  const off = !!track.inactive;
  return (
    <div className="chips" onClick={(e) => e.stopPropagation()}>
      {auto && <AutoChip track={track} />}
      <button
        type="button"
        className={`chip mute${track.mute ? ' on' : ''}`}
        aria-label={`Mute ${track.name}`}
        aria-pressed={track.mute}
        disabled={off}
        onClick={() => toggle(track, 'mute')}
      >
        M
      </button>
      <button
        type="button"
        className={`chip solo${track.solo ? ' on' : ''}`}
        aria-label={`Solo ${track.name}`}
        aria-pressed={track.solo}
        disabled={off}
        onClick={() => toggle(track, 'solo')}
      >
        S
      </button>
      <button
        type="button"
        className={`chip rec${track.armed ? ' on' : ''}`}
        aria-label={`Record-arm ${track.name}`}
        aria-pressed={track.armed}
        // (a frozen track plays its render in the studio: it's unfrozen there to record on it)
        disabled={off || (track.frozen === 'fresh' && !track.armed)}
        title={track.frozen === 'fresh' ? 'Frozen in the studio: unfreeze it there to record on it' : undefined}
        onClick={() => toggle(track, 'armed')}
      >
        R
      </button>
    </div>
  );
}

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
  const begin = () => {
    window.clearTimeout(timer.current);
    held.current = null;
    sentAt.current = 0;
  };
  const move = (v: number) => {
    held.current = v;
    setLocal(v);
    const now = performance.now();
    if (now - sentAt.current > 35) {
      sentAt.current = now;
      latest.current.send(v);
    }
  };
  /** The finger lifts: the value it lifted at (else the last one held) is sent whether or not throttled out. */
  const finish = (v: number | null = held.current) => {
    if (v !== null) {
      setLocal(v);
      latest.current.send(v);
    }
    latest.current.end();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setLocal(null), 600);
  };
  return { local, begin, move, finish };
}

/**
 * A fader a thumb can work: drag anywhere along it (not jump to where you touch), one undo step in the
 * studio per touch. From a keyboard the arrows nudge it (Shift: ten times as far, Alt: a tenth), Home
 * and End take it to the ends.
 */
function SlideFader({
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
  const hold = useHeldValue(onChange, onEnd);
  const shown = hold.local ?? value;
  const u = toUnit(shown);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const width = el.getBoundingClientRect().width;
    const startX = e.clientX;
    const start = toUnit(value);
    hold.begin();
    onBegin();
    const at = (ev: PointerEvent) => fromUnit(clamp(start + (ev.clientX - startX) / width));
    const move = (ev: PointerEvent) => hold.move(at(ev));
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      hold.finish(at(ev));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = 0.02 * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
    let next: number;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = u + step;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = u - step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 1;
    else return;
    e.preventDefault();
    // one undo step per press, as one touch is
    hold.begin();
    onBegin();
    hold.finish(fromUnit(clamp(next)));
  };
  const from = center ? Math.min(0.5, u) : 0;
  const to = center ? Math.max(0.5, u) : u;
  return (
    <div
      className="slide-fader"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(u * 100)}
      aria-valuetext={format(shown)}
      onPointerDown={down}
      onKeyDown={key}
      style={{ ['--c' as string]: color }}
    >
      <div className="fill" style={{ left: `${from * 100}%`, width: `${(to - from) * 100}%` }} />
      <div className="thumb" style={{ left: `${u * 100}%` }} />
      <span className={`readout${u > 0.55 ? ' left' : ''}`}>{format(shown)}</span>
    </div>
  );
}

/** Pan in the studio's own words (as its pan knob writes it: 64 steps a side, 0 is C). */
const panText = (p: number) => {
  const n = Math.round(p * 64);
  return n === 0 ? 'C' : `${n < 0 ? 'L' : 'R'}${Math.abs(n)}`;
};

function TrackControls({ track }: { track: StudioTrack }) {
  const channel = (phase: string, patch: Record<string, number>) =>
    command('channel', { target: track.id, phase, ...patch });
  return (
    <div className="remote-track-controls">
      <div className="ctl">
        <span className="label">Volume</span>
        <SlideFader
          value={track.volume}
          toUnit={dbToFader}
          fromUnit={(u) => {
            const db = faderToDb(u);
            return db > -0.25 && db < 0.25 ? 0 : Math.round(db * 10) / 10;
          }}
          format={(v) => `${formatDb(v)} dB`}
          color={track.color}
          label={`${track.name} volume`}
          onBegin={() => channel('begin', {})}
          onChange={(volume) => channel('move', { volume })}
          onEnd={() => channel('end', {})}
        />
      </div>
      <div className="ctl">
        <span className="label">Pan</span>
        <SlideFader
          value={track.pan}
          toUnit={(p) => (p + 1) / 2}
          fromUnit={(u) => {
            const p = u * 2 - 1;
            return Math.abs(p) < 0.03 ? 0 : Math.round(p * 64) / 64;
          }}
          format={panText}
          color={track.color}
          label={`${track.name} pan`}
          center
          onBegin={() => channel('begin', {})}
          onChange={(pan) => channel('move', { pan })}
          onEnd={() => channel('end', {})}
        />
      </div>
    </div>
  );
}

/**
 * Which of the studio's stacks are closed on this remote, for the song it has open: this device's
 * own, kept as the studio keeps its own (so a phone that's both has one answer).
 */
function useFolds(song: string | null): [readonly string[], (stack: string) => void] {
  const [folded, setFolded] = useState<{ song: string | null; ids: readonly string[] }>(() => ({
    song,
    ids: song ? foldsOf(song) : [],
  }));
  const ids = folded.song === song ? folded.ids : song ? foldsOf(song) : [];
  const toggle = (stack: string) => {
    const next = ids.includes(stack) ? ids.filter((id) => id !== stack) : [...ids, stack];
    setFolded({ song, ids: next });
    if (song) keepFolds(song, next);
  };
  return [ids, toggle];
}

function TracksTab() {
  const s = useRemote((r) => activeStudio(r)?.state);
  const [folded, toggle] = useFolds(s?.project ?? null);
  if (!s) return null;
  if (!s.tracks.length) return <div className="remote-empty">This song has no tracks yet.</div>;
  return (
    <div className="remote-tracks">
      <p className="remote-hint">
        Tap a track to play it from here and from your keyboard (when nothing is armed, live MIDI goes to the selected
        track). <b>R</b> arms tracks to record.
      </p>
      {remoteRows(s.tracks, s.stacks, folded).map((row) => {
        if (row.kind === 'stack')
          return (
            <button
              key={`stack:${row.stack.id}`}
              type="button"
              className={`remote-stack${row.open ? ' open' : ''}`}
              style={{ ['--c' as string]: row.stack.color }}
              aria-expanded={row.open}
              aria-label={`${row.stack.name}, a stack of ${row.count === 1 ? '1 track' : `${row.count} tracks`}: ${row.open ? 'close' : 'open'} it`}
              onClick={() => toggle(row.stack.id)}
            >
              {row.open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
              <span className="name">{row.stack.name}</span>
              <span className="sub">
                {row.count === 1 ? '1 track' : `${row.count} tracks`}
                {row.stack.bus ? ' · through its bus' : ''}
              </span>
            </button>
          );
        const t = row.track;
        const selected = t.id === s.selection.track;
        return (
          <div
            key={t.id}
            className={`remote-track${selected ? ' selected' : ''}${row.stack ? ' in-stack' : ''}`}
            style={{ ['--c' as string]: t.color, ...(row.stack ? { ['--stack' as string]: row.stack.color } : {}) }}
          >
            <div
              className="row"
              onClick={() => {
                optimistic((x) => ({ ...x, selection: { ...x.selection, track: t.id } }));
                command('select', { track: t.id });
              }}
            >
              <span className="swatch" />
              <div className="names">
                <span className="name">{t.name}</span>
                <span className="sub">{t.sub}</span>
                <LevelBar id={t.id} />
              </div>
              <TrackChips track={t} auto />
            </div>
            {selected && <TrackControls track={t} />}
          </div>
        );
      })}
    </div>
  );
}

function MixerTab() {
  const s = useRemote((r) => activeStudio(r)?.state);
  const [folded, toggle] = useFolds(s?.project ?? null);
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(240);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(Math.max(120, el.getBoundingClientRect().height - 150)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!s) return null;
  return (
    <div className="remote-mixer" ref={box}>
      {remoteRows(s.tracks, s.stacks, folded).map((row) =>
        row.kind === 'stack' ? (
          <button
            key={`stack:${row.stack.id}`}
            type="button"
            className={`mini-stack${row.open ? ' open' : ''}`}
            style={{ ['--c' as string]: row.stack.color }}
            aria-expanded={row.open}
            aria-label={`${row.stack.name}, a stack of ${row.count === 1 ? '1 track' : `${row.count} tracks`}: ${row.open ? 'close' : 'open'} it`}
            onClick={() => toggle(row.stack.id)}
          >
            {row.open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            <span className="name">{row.stack.name}</span>
            <span className="count">{row.count}</span>
          </button>
        ) : (
          <MiniStrip
            key={row.track.id}
            track={row.track}
            height={height}
            selected={row.track.id === s.selection.track}
          />
        ),
      )}
      {s.master && (
        <div className="mini-strip master">
          <span className="name">Stereo Out</span>
          <span className="db mono">{formatDb(s.master.volume)}</span>
          <div className="fader-row">
            <Fader
              db={s.master.volume}
              length={height}
              onBegin={() => command('channel', { target: 'master', phase: 'begin' })}
              onChange={(volume) => command('channel', { target: 'master', phase: 'move', volume })}
              onEnd={() => command('channel', { target: 'master', phase: 'end' })}
            />
            <LevelBar id="master" vertical />
          </div>
        </div>
      )}
    </div>
  );
}

function MiniStrip({ track, height, selected }: { track: StudioTrack; height: number; selected: boolean }) {
  const hold = useHeldValue(
    (volume) => command('channel', { target: track.id, phase: 'move', volume }),
    () => command('channel', { target: track.id, phase: 'end' }),
  );
  const db = hold.local ?? track.volume;
  return (
    <div className={`mini-strip${selected ? ' selected' : ''}`} style={{ ['--c' as string]: track.color }}>
      <span className="name" onClick={() => command('select', { track: track.id })}>
        {track.name}
      </span>
      <div className="db-row">
        <span className="db mono">{formatDb(db)}</span>
        <AutoChip track={track} />
      </div>
      <div className="fader-row">
        <Fader
          db={db}
          length={height}
          onBegin={() => {
            hold.begin();
            command('channel', { target: track.id, phase: 'begin' });
          }}
          onChange={hold.move}
          onEnd={() => hold.finish()}
        />
        <LevelBar id={track.id} vertical />
      </div>
      <TrackChips track={track} />
    </div>
  );
}

function PlayTab() {
  const s = useRemote((r) => activeStudio(r)?.state);
  const selected = s?.tracks.find((t) => t.id === s.selection.track);
  // (as the studio routes it: never into a track playing its frozen render)
  const armed = s?.tracks.filter((t) => t.armed && t.frozen !== 'fresh' && !t.inactive) ?? [];
  const frozen = !armed.length && selected?.frozen === 'fresh';
  return (
    <div className="remote-play">
      <div className="remote-hint">
        {frozen ? (
          <>
            <b>{selected.name}</b> is frozen on {activeStudio()?.name ?? 'the studio'}: it plays its render. Unfreeze it
            there to play it
          </>
        ) : (
          <>
            Playing into{' '}
            <b>{armed.length ? armed.map((t) => t.name).join(', ') : (selected?.name ?? 'the selected track')}</b>
            {armed.length ? ' (armed)' : ''} on {activeStudio()?.name ?? 'the studio'}
          </>
        )}
      </div>
      <PlayPad
        onMidi={sendMidi}
        color={(armed[0] ?? selected)?.color}
        middleC={s?.middleC}
        instrument={(armed[0] ?? selected)?.instrument}
      />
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
