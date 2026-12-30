/**
 * Dialogs: songs (open, new, import, from a creation), settings (in tabs, or a phone's list of pages:
 * this device, audio, bounces, storage, MIDI, the metronome, View, plugins, other devices, the agent),
 * key commands.
 */

import type { EngineUpdate } from '@holo/engine/companion';
import { netMidiLocal } from '@holo/host/words';
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Eye,
  Gauge,
  HardDrive,
  KeyboardMusic,
  MessageSquareText,
  Metronome,
  MonitorSmartphone,
  Plug,
  Plus,
  Send,
  UserRound,
  X,
} from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  enableMidi,
  ensureAudio,
  renderInCreation,
  sendToCreation,
  setLatencyMode,
  setRateChoice,
  setShareDevice,
  setStreamFrom,
} from '../app/actions.ts';
import { isOn, useAgent } from '../app/agent.ts';
import { api, type Creation, type ProjectRow } from '../app/api.ts';
import { clearHere, type KeptHere, keptHere, lastTend, storeState } from '../app/device-audio.ts';
import { diskSize } from '../app/disk-size.ts';
import { useHostDevices } from '../app/host-devices.ts';
import { KEY_COMMANDS } from '../app/keys.ts';
import { isPhone, useLayout } from '../app/layout.ts';
import { onLinksChange } from '../app/links.ts';
import { device, renameDevice } from '../app/live.ts';
import { songCreation } from '../app/songs.ts';
import { openSettings, type SettingsTab, store, toast, useApp } from '../app/store.ts';
import { useInstall, useVersion } from '../app/version.ts';
import { type BounceAs, type BounceOn, bounceFormat } from '../audio/bounce-on.ts';
import { companion, STUDIO_ENGINE } from '../audio/companion.ts';
import { engine, type LatencyMode } from '../audio/engine.ts';
import type { RateChoice } from '../audio/engine-rate.ts';
import { midi } from '../audio/midi.ts';
import { isStreamChoice, type StreamChoice } from '../audio/stream-policy.ts';
import { AgentSettings } from './AgentSettings.tsx';
import { BinSongDialog } from './BinSong.tsx';
import { CommentsDialog } from './Comments.tsx';
import { Wordmark } from './controls.tsx';
import { engineUpdateWords } from './engine-update.ts';
import { useFocusInside } from './focus-inside.ts';
import { useFrame } from './frame.ts';
import { HeavySongDialog } from './HeavySong.tsx';
import { PluginsSettings, useHosted } from './HostedPlugin.tsx';
import { LevelsSheet } from './Levels.tsx';
import { LinkedMusic } from './LinkedMusic.tsx';
import { LookPicker } from './LookPicker.tsx';
import { MatchRecordingDialog } from './MatchRecording.tsx';
import { MetronomeSettings } from './Metronome.tsx';
import { MidiControls } from './MidiControls.tsx';
import { OtherDevices } from './OtherDevices.tsx';
import { QrCode } from './QrCode.tsx';
import { SendConflictDialog } from './SendConflict.tsx';
import {
  ExportSheet,
  NewSongSheet,
  RenameSheet,
  SongCommentsSheet,
  SongDetailsSheet,
  SongGroups,
  useSongBounces,
} from './Songs.tsx';
import { StemsDialog } from './Stems.tsx';
import { Explained, Fold, Folded, PageLabel, Section, useFolded } from './settings-parts.tsx';
import { pageName, SETTINGS_GROUPS, SETTINGS_TABS, tabForKey, tabOf } from './settings-tabs.ts';
import { TransposeSongDialog } from './TransposeSong.tsx';
import { ViewOptions } from './ViewMenu.tsx';
import { hiddenParts } from './view-options.ts';

/** A dialog over the studio: the one the store names (`dialog`), or one a view opens itself with `onClose`. */
export function Dialog({
  title,
  children,
  footer,
  actions,
  overlay,
  wide,
  tabs,
  page,
  back,
  className,
  onClose = () => store.set({ dialog: null }),
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Buttons in the header, before its X. */
  actions?: ReactNode;
  /** Something over the dialog's own (a sheet of Songs'): what's under it can't be pressed meanwhile. */
  overlay?: ReactNode;
  wide?: boolean;
  /** A strip of tabs under the title (it stays put while the page under it scrolls). */
  tabs?: ReactNode;
  /** The tab shown: each starts at its top. */
  page?: string;
  /** A way back before the title (a phone's Settings page, back to its list): what it's called, what it does. */
  back?: { label: string; onBack: () => void; ref?: Ref<HTMLButtonElement> };
  className?: string;
  /** What closing it does (its X, Escape, a press outside it): by default, the store's dialog closes. */
  onClose?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useFocusInside(box);
  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        className={`dialog${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={(e) => {
          // Escape closes from inside too (a field in the dialog has the keyboard, so the studio's keys don't see it)
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          onClose();
        }}
      >
        <header inert={!!overlay} className={back ? 'with-back' : undefined}>
          {back && (
            <button
              ref={back.ref}
              type="button"
              className="btn ghost dialog-back"
              aria-label={`Back to ${back.label}`}
              onClick={back.onBack}
            >
              <ChevronLeft />
              <span className="dialog-back-word">{back.label}</span>
            </button>
          )}
          <h2>{title}</h2>
          <span className="grow" />
          {actions}
          <button type="button" className="btn ghost icon" aria-label="Close" onClick={onClose}>
            <X />
          </button>
        </header>
        {tabs}
        <div className="content" key={page} inert={!!overlay}>
          {children}
        </div>
        {footer && <footer inert={!!overlay}>{footer}</footer>}
        {overlay}
      </div>
    </div>
  );
}

/** A song's stamp in full, date and time, in the reader's own locale (e.g. "Nov 9, 2026, 2:32 PM"). */
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function ProjectsDialog() {
  const current = useApp((s) => s.project);
  const [rows, setRows] = useState<ProjectRow[] | null>(null);
  const [creations, setCreations] = useState<Creation[]>([]);
  // the sheet over the songs: the open song's Export, New (a new song, an import), a song's Comments, the
  // levels of songs that belong together, or on a touch screen a song's Rename or its artist and album
  const [sheet, setSheet] = useState<
    | 'export'
    | 'new'
    | { comments: { id: string; title: string } }
    | { levels: { title: string; songs: { id: string; title: string }[] } }
    | { rename: ProjectRow }
    | { details: ProjectRow }
    | null
  >(null);
  const [bounces, setBounces] = useSongBounces(current?.id ?? null);
  const load = () => {
    void api
      .projects()
      .then(setRows)
      .catch(() => setRows([]));
    void api
      .creations()
      .then(setCreations)
      .catch(() => setCreations([]));
  };
  // (a linked computer coming or going, or a Send going in, changes what's listed)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` reads nothing of a render's
  useEffect(() => {
    load();
    return onLinksChange(load);
  }, []);
  const close = () => setSheet(null);
  // the open song's creation, by the id it knows it by (another of its name may be on a linked computer)
  const mine = songCreation(creations, current?.origin?.creation, rows?.find((r) => r.id === current?.id)?.creationId);
  return (
    <Dialog
      title="Songs"
      wide
      className="songs"
      actions={
        <button
          type="button"
          className="btn"
          title="A new song, or one brought in from a file (a song, MIDI or a score)"
          onClick={() => setSheet('new')}
        >
          <Plus /> New
        </button>
      }
      overlay={
        sheet === 'export' && current ? (
          <ExportSheet title={current.title} bounces={bounces} setBounces={setBounces} when={when} onClose={close} />
        ) : typeof sheet === 'object' && sheet && 'levels' in sheet ? (
          <LevelsSheet
            title={sheet.levels.title}
            songs={sheet.levels.songs}
            current={current?.id ?? null}
            onClose={close}
          />
        ) : typeof sheet === 'object' && sheet && 'rename' in sheet ? (
          <RenameSheet song={sheet.rename} reload={load} onClose={close} />
        ) : typeof sheet === 'object' && sheet && 'details' in sheet ? (
          <SongDetailsSheet song={sheet.details} reload={load} onClose={close} />
        ) : typeof sheet === 'object' && sheet ? (
          <SongCommentsSheet song={sheet.comments} onClose={close} />
        ) : sheet === 'new' ? (
          <NewSongSheet rows={rows ?? []} creations={creations} onClose={close} />
        ) : null
      }
    >
      {current?.origin && (
        <div className="banner song-origin">
          <Send size={16} />
          {mine?.engine ? (
            <span className="grow">
              This song is <b>{mine.title}</b>’s ({current.origin.piece}). Send writes it into the project
              {mine.on ? `, on ${mine.on},` : ''} whose own build makes it.
            </span>
          ) : (
            <span className="grow">
              This song came from <b>{current.origin.creation}</b> ({current.origin.piece}). Send it back when you’re
              happy with it: the creation plays the tracks you edited.
            </span>
          )}
          {mine?.canRender && (
            <button
              type="button"
              className="btn"
              title="The creation renders this song itself, with your edits, on the host; its own sound comes back as an audio track to compare"
              onClick={() => void renderInCreation()}
            >
              <AudioLines size={14} /> Hear it as {mine.title}
            </button>
          )}
          <button type="button" className="btn primary" onClick={() => void sendToCreation()}>
            Send to {mine?.title ?? current.origin.creation}
          </button>
        </div>
      )}
      <SongGroups
        rows={rows}
        creations={creations}
        current={current?.id ?? null}
        bounces={bounces}
        when={when}
        reload={load}
        onExport={() => setSheet('export')}
        onComments={(song) => setSheet({ comments: song })}
        onLevels={(title, songs) => setSheet({ levels: { title, songs } })}
        onRename={(song) => setSheet({ rename: song })}
        onDetails={(song) => setSheet({ details: song })}
      />
    </Dialog>
  );
}

/** The readouts are words: refreshed about four times a second, and written only when they change. */
const READOUT_MS = 250;
const setText = (el: HTMLElement | null, text: string) => {
  if (el && el.textContent !== text) el.textContent = text;
};

/** The audio thread's load in full: average, peak, overloads, and what to do about it. */
function DspReadout() {
  const line = useRef<HTMLSpanElement>(null);
  const ahead = useRef<HTMLSpanElement>(null);
  const stored = useRef<HTMLSpanElement>(null);
  const [streaming, setStreaming] = useState(false);
  const last = useRef(0);
  useFrame((now) => {
    // words, not a meter: a few times a second is plenty, and the text is only touched when it changes
    if (now - last.current < READOUT_MS) return;
    last.current = now;
    const d = engine.dsp();
    const block = (128 / engine.sampleRate) * 1000;
    setText(
      line.current,
      d.fine
        ? `${Math.round(d.load * 100)}% average, ${Math.round(d.peak * 100)}% peak, ${d.overloads} overload${d.overloads === 1 ? '' : 's'} (${engine.remote ? 'periods' : 'blocks'} of ${block.toFixed(1)} ms)`
        : `${Math.round(d.load * 100)}% average (this browser's audio thread can't time a single block, so no peak)`,
    );
    setText(
      ahead.current,
      d.ahead
        ? `${d.ahead.loads.map((x) => `${Math.round(x * 100)}%`).join(', ')}; ${engine.remote ? 'HO[LO] Engine’s render thread' : 'the audio thread'} waited for them ${d.ahead.stalls} time${d.ahead.stalls === 1 ? '' : 's'} while playing`
        : engine.remote
          ? 'off (HO[LO] Engine was started with --threads 0, or its computer has too few cores)'
          : 'off (this page has no shared memory, or this device too few cores)',
    );
    // recordings from this device's storage: how many, and what waiting for it has cost
    const s = d.stream;
    setStreaming(s !== null);
    if (s)
      setText(
        stored.current,
        `${s.clips} recording${s.clips === 1 ? '' : 's'}; the workers waited for it ${s.waits} time${s.waits === 1 ? '' : 's'}, the song ${s.stalls} time${s.stalls === 1 ? '' : 's'}${s.failed ? `; ${s.failed} part${s.failed === 1 ? '' : 's'} couldn’t be read` : ''}`,
      );
  });
  return (
    <Section
      label="Load"
      aside={
        <button type="button" className="btn ghost" onClick={() => engine.resetLoad()}>
          Reset
        </button>
      }
      hint="DSP is how much of each block's time the engine takes on this device's audio thread. The song itself plays a little ahead of the playhead on the other cores (Ahead: each thread's share), so only the master and what you play live are left to the audio thread. Above about 80% on either the sound can crackle: mute or remove heavy tracks, or choose Balanced or Safe. Bounces aren't affected."
    >
      <div className="set-readings">
        <span className="label">DSP</span>
        <span ref={line} className="mono" />
        <span className="label">Ahead</span>
        <span ref={ahead} className="mono" />
        {streaming && (
          <>
            <span className="label">Storage</span>
            <span ref={stored} className="mono" />
          </>
        )}
      </div>
    </Section>
  );
}

/** Where to get HO[LO] Engine: one file for each computer, nothing to install. */
const ENGINE_DOWNLOADS = 'https://github.com/shooter-git/holo-desk/releases/latest';

/**
 * Where to get the HO[LO] Engine that carries this studio's engine: CI's build for it (a pre-release on
 * GitHub, published whenever main's engine changes), or a build of the host's own checkout.
 */
interface EngineDownloads {
  from: 'github' | 'this checkout' | null;
  page: string | null;
  downloads: { target: string; file: string; size: number; url: string }[];
}
let downloadsAsked: Promise<EngineDownloads> | null = null;
function useEngineDownloads(): EngineDownloads | null {
  const [d, setD] = useState<EngineDownloads | null>(null);
  useEffect(() => {
    const none: EngineDownloads = { from: null, page: null, downloads: [] };
    downloadsAsked ??= STUDIO_ENGINE
      ? fetch(`/api/engine?engine=${STUDIO_ENGINE}`)
          .then((r) => (r.ok ? (r.json() as Promise<EngineDownloads>) : none))
          .catch(() => none)
      : Promise.resolve(none);
    void downloadsAsked.then(setD);
  }, []);
  return d;
}

const TARGET_NAMES: Record<string, string> = {
  'win32-x64': 'Windows',
  'win32-arm64': 'Windows on Arm',
  'linux-x64': 'Linux',
  'darwin-arm64': 'a Mac (Apple silicon)',
  'darwin-x64': 'a Mac (Intel)',
};

/** This device as an Engine names its computer, by what the browser says of it (a guess where it says little). */
function thisDevice(): string {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = (nav.userAgentData?.platform ?? navigator.platform ?? '').toLowerCase();
  if (p.includes('win')) return 'win32-x64';
  if (p.includes('mac')) return 'darwin-arm64';
  if (p.includes('linux') && !/android/i.test(navigator.userAgent)) return 'linux-x64';
  return '';
}

/** The download for a computer that carries this studio's engine, if there's one. */
function matchingDownload(d: EngineDownloads | null, target: string) {
  return d?.downloads.find((x) => x.target === target) ?? null;
}

function DownloadLink({ target, size, url }: { target: string; size: number; url: string }) {
  return (
    <a href={url} {...(url.startsWith('/') ? {} : { target: '_blank', rel: 'noreferrer' })}>
      Download it for {TARGET_NAMES[target] ?? target} ({Math.round(size / 1048576)} MB)
    </a>
  );
}

/** HO[LO] Engine on this device: what it plays through, and whether it has the device to itself. */
function EngineLink() {
  const c = useSyncExternalStore(companion.subscribe, companion.snapshot);
  const install = useInstall();
  const share = useApp((s) => s.shareDevice);
  const downloads = useEngineDownloads();
  const folded = useFolded();
  const d = c.device;
  if (!d) {
    const target = thisDevice();
    // a phone can't run one: its Settings leaves it out until one plays
    if (folded && !target) return null;
    const own = matchingDownload(downloads, target);
    const get = own ? (
      <>
        <DownloadLink {...own} /> (built from this studio’s engine), or{' '}
        <a href={ENGINE_DOWNLOADS} target="_blank" rel="noreferrer">
          for another computer
        </a>
      </>
    ) : (
      <a href={ENGINE_DOWNLOADS} target="_blank" rel="noreferrer">
        Get HO[LO] Engine
      </a>
    );
    return (
      <Section
        label="HO[LO] Engine"
        hint={
          <>
            A small app for the computer you play on: it plays the studio with native audio and reads every USB MIDI
            instrument itself, a few milliseconds from key to ear. Start it and the studio uses it; quit it and the
            browser plays again.
          </>
        }
      >
        <div className="hstack" style={{ flexWrap: 'wrap' }}>
          <span className="status-dot" />
          <span className="muted">Isn’t running on this device</span>
          {!c.looking && (
            <button type="button" className="btn ghost" onClick={() => void companion.find(!share, true)}>
              Look for it
            </button>
          )}
        </div>
        {/* where to get it stays in sight: it's what this section is for until one runs */}
        <span className="muted">{get}</span>
        {c.note && (
          <span className="muted" style={{ fontSize: 11 }}>
            {c.note}
          </span>
        )}
      </Section>
    );
  }
  const ms = (frames: number) => ((frames / d.rate) * 1000).toFixed(1);
  const fix = c.matches === false ? matchingDownload(downloads, c.target) : null;
  return (
    <Section label="HO[LO] Engine">
      {c.matches === false && (
        <span className="engine-stale" role="status">
          This HO[LO] Engine was built with another engine than this studio, so it may play the newest instruments
          wrong, or not at all. Quit it and start the matching one:{' '}
          {fix ? (
            <DownloadLink {...fix} />
          ) : (
            <>
              there’s no build of this studio’s engine for {TARGET_NAMES[c.target] ?? c.target} yet (CI publishes one a
              few minutes after the engine changes on main;
              {install === 'installer' ? (
                ' or'
              ) : (
                <>
                  {' '}
                  or build it with <kbd>pnpm engine:build --release</kbd>, or
                </>
              )}{' '}
              see{' '}
              <a href={downloads?.page ?? ENGINE_DOWNLOADS} target="_blank" rel="noreferrer">
                the releases
              </a>
              ).
            </>
          )}
        </span>
      )}
      <div className="hstack" style={{ flexWrap: 'wrap' }}>
        <span className={`status-dot ${c.matches === false ? 'warn' : 'ok'}`} />
        <span className="muted">
          Plays this studio through {d.name}: {d.backend} {d.mode === 'exclusive' ? 'exclusive mode' : 'shared'},{' '}
          {d.rate} Hz, {ms(d.period)} ms period{d.depth > 1 ? ` (${d.depth}× its shortest)` : ''}
        </span>
      </div>
      {c.stats?.why && (
        <span className="muted" style={{ fontSize: 11 }}>
          Buffering: {c.stats.why}. It deepens by itself when the device runs short or this computer comes close, never
          again below what ran short, and remembers what this device needed. Lowest, Balanced and Safe (above) are a
          floor under that.
        </span>
      )}
      {d.backend === 'WASAPI' && (
        <label
          className="hstack"
          title="Exclusive mode is the lowest latency, but while HO[LO] Engine plays no other app can make a sound. Shared, they can (a few milliseconds more)."
        >
          <input type="checkbox" checked={share} onChange={(e) => setShareDevice(e.target.checked)} />
          Share the sound device with other apps
        </label>
      )}
      {c.note && (
        <span className="muted" style={{ fontSize: 11 }}>
          {c.note}
        </span>
      )}
      <EngineUpdateLine update={c.update} />
    </Section>
  );
}

/** What HO[LO] Engine keeping itself up to date has waiting, if anything (engine-update.ts). */
function EngineUpdateLine({ update }: { update: EngineUpdate | null }) {
  const words = engineUpdateWords(update);
  if (!words) return null;
  return (
    <span className={words.warn ? 'engine-stale' : 'muted'} style={{ fontSize: 11 }} role="status">
      {words.text}{' '}
      {words.restart && (
        <button type="button" className="btn ghost" onClick={() => companion.restartEngine()}>
          Restart HO[LO] Engine
        </button>
      )}
    </span>
  );
}

/** The milliseconds plugins on the master hold the sound back (the limiter's look-ahead), when not bypassed. */
function usePluginMs(): number {
  const lowLatency = useApp((s) => s.lowLatency);
  const project = useApp((s) => s.project);
  return lowLatency
    ? 0
    : (project?.master.inserts
        .filter((p) => p.type === 'limiter' && !p.bypass)
        .reduce((a, p) => a + (p.params.lookahead ?? 3), 0) ?? 0);
}

/**
 * Where this device's time from key to ear goes, now: the total (null before the studio starts) and
 * the rows that say so. A row starting with two spaces is a detail of the one above.
 */
function latencyNow(pluginMs: number): { total: number | null; rows: string[] } {
  const l = engine.latency();
  if (!engine.ctx) return { total: null, rows: ['Start the studio to see the numbers.'] };
  const native = l.companion;
  if (native) {
    const stats = companion.snapshot().stats;
    const block = (128 / native.rate) * 1000;
    const ahead = ((stats?.cushion ?? 0) / native.rate) * 1000;
    const notes = stats?.notes;
    const total = notes ? notes.median + pluginMs : block / 2 + ahead + l.output + pluginMs;
    return {
      total,
      rows: [
        `Key to ear ≈ ${total.toFixed(1)} ms${notes ? ' (measured, + about 1 ms of USB and the sound chip)' : ''}`,
        `  device ${l.output.toFixed(1)} ms buffer (${native.backend} ${native.mode}) at ${native.rate} Hz`,
        `  engine: rendered ${ahead.toFixed(1)} ms ahead of the device${stats?.underruns ? `, which ran short ${stats.underruns} time${stats.underruns === 1 ? '' : 's'}` : ''}${pluginMs ? ` + plugins ${pluginMs.toFixed(1)} ms` : ''}`,
        notes
          ? `  USB MIDI to the speakers ${notes.median.toFixed(1)} ms (worst ${notes.worst.toFixed(1)} ms, last ${notes.count} notes)`
          : '  USB MIDI to the speakers: play a few notes to measure it',
        '  live MIDI read natively by HO[LO] Engine',
      ],
    };
  }
  const out = l.base + l.output;
  const block = (128 / l.sampleRate) * 1000;
  const m = midi.handling();
  const handling = m?.median ?? 0;
  const total = handling + block / 2 + out + pluginMs;
  // (a phone's browser stops a page's sound when something else takes it, and starts it again only from a tap)
  const state = engine.ctx.state as string;
  return {
    total,
    rows: [
      ...(state !== 'running' ? [`The browser's audio is ${state}: press Play to start it again`] : []),
      `Key to ear ≈ ${total.toFixed(1)} ms`,
      `  output ${out.toFixed(1)} ms (browser ${l.base.toFixed(1)} + device ${l.output.toFixed(1)}) at ${l.sampleRate} Hz`,
      `  engine ${(block / 2).toFixed(1)} ms on average (one ${block.toFixed(1)} ms block at most)${pluginMs ? ` + plugins ${pluginMs.toFixed(1)} ms` : ''}`,
      m
        ? `  USB MIDI to the engine ${m.median.toFixed(1)} ms (worst ${m.worst.toFixed(1)} ms, last ${m.count} notes)`
        : '  USB MIDI to the engine: play a few notes to measure it',
      `  live MIDI ${l.sharedMemory ? 'through shared memory' : 'through messages: open HO[LO] over HTTPS for shared memory'}`,
    ],
  };
}

/** A phone's folded Performance says the two numbers that matter: key to ear, and the audio thread's load. */
function PerformanceSummary() {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(0);
  const pluginMs = usePluginMs();
  useFrame((now) => {
    if (now - last.current < READOUT_MS) return;
    last.current = now;
    const { total } = latencyNow(pluginMs);
    setText(
      ref.current,
      total === null
        ? 'Key to ear, load, and a measurement'
        : `Key to ear ≈ ${total.toFixed(1)} ms · DSP ${Math.round(engine.dsp().load * 100)}%`,
    );
  });
  return <span ref={ref} />;
}

/** Where this device's time from key to ear goes, live. */
function LatencyReadout() {
  const ref = useRef<HTMLUListElement>(null);
  const shown = useRef('');
  const last = useRef(0);
  const pluginMs = usePluginMs();
  const show = (rows: string[]) => {
    const el = ref.current;
    const text = rows.join('\n');
    if (!el || shown.current === text) return;
    shown.current = text;
    el.replaceChildren(
      ...rows.map((row) => {
        const li = document.createElement('li');
        if (row.startsWith('  ')) li.className = 'sub';
        li.textContent = row.trimStart();
        return li;
      }),
    );
  };
  useFrame((now) => {
    if (now - last.current < READOUT_MS) return;
    last.current = now;
    show(latencyNow(pluginMs).rows);
  });
  return <ul ref={ref} className="mono latency-readout" />;
}

function platformTip(): string {
  const ua = navigator.userAgent;
  // (an iPhone's says "like Mac OS X": asked first)
  if (/iPhone|iPad|iPod|Android/.test(ua))
    return 'Phones have the longest audio paths: use this one to play into the studio on a computer (Play → To the studio).';
  if (/Windows/.test(ua)) {
    return 'On Windows the sound device adds most of the delay. Wired headphones or a USB audio interface cut it (Bluetooth adds 100–250 ms). Firefox’s audio path on Windows is often shorter than Chrome’s: open HO[LO] in both and compare these numbers. In Windows sound settings, turn off audio enhancements and set the device to 48 kHz.';
  }
  if (/Mac OS X/.test(ua))
    return 'macOS has a short audio path. Wired headphones or an audio interface keep it that way; Bluetooth adds 100–250 ms.';
  if (/Linux/.test(ua))
    return 'On Linux, PipeWire with a small quantum (128 frames) is far quicker than PulseAudio; see docs/latency-and-devices.md.';
  return 'Wired headphones or an audio interface give the shortest path; Bluetooth adds 100–250 ms.';
}

/** The sound device this studio plays through. */
function OutputPicker() {
  const native = useSyncExternalStore(companion.subscribe, companion.snapshot).device;
  const chosen = useApp((s) => s.outputDevice);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const load = () =>
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((all) => setDevices(all.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default')))
        .catch(() => setDevices([]));
    load();
    navigator.mediaDevices?.addEventListener('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', load);
  }, []);
  if (native)
    return (
      <span className="muted" style={{ fontSize: 11 }}>
        HO[LO] Engine plays through the system’s default output: choose it in the system’s sound settings.
      </span>
    );
  if (!engine.canChooseOutput) return null;
  return (
    <label className="set-field">
      <span className="muted">Output</span>
      <select
        className="select"
        value={chosen}
        aria-label="Sound output"
        onChange={(e) => {
          const id = e.target.value;
          // a new device has its own delay: measure the round trip again
          store.set({ outputDevice: id, roundTrip: null });
          void engine
            .setOutput(id)
            .catch((err: unknown) =>
              toast(`Couldn’t use that output: ${err instanceof Error ? err.message : String(err)}`, 'error'),
            );
        }}
      >
        <option value="">The system’s default</option>
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `Output ${i + 1}`}
          </option>
        ))}
      </select>
      {devices.some((d) => !d.label) && (
        <span className="muted" style={{ fontSize: 11 }}>
          The browser shows the devices’ names once the microphone has been allowed (Measure, below).
        </span>
      )}
    </label>
  );
}

/** The input audio tracks record from, on this device. */
function InputPicker() {
  const native = useSyncExternalStore(companion.subscribe, companion.snapshot).device;
  const chosen = useApp((s) => s.inputDevice);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const load = () =>
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((all) => setDevices(all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default')))
        .catch(() => setDevices([]));
    load();
    navigator.mediaDevices?.addEventListener('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', load);
  }, []);
  if (native)
    return (
      <span className="muted" style={{ fontSize: 11 }}>
        HO[LO] Engine records audio tracks from the system’s default input.
      </span>
    );
  if (!navigator.mediaDevices) return null;
  return (
    <label className="set-field">
      <span className="muted">Input</span>
      <select
        className="select"
        value={chosen}
        aria-label="Audio input"
        onChange={(e) => {
          const id = e.target.value;
          store.set({ inputDevice: id, roundTrip: null });
          void engine.setInput(id);
        }}
      >
        <option value="">The system’s default</option>
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `Input ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  );
}

/** How a monitored input is heard while the song plays back, on this device. */
function MonitoringSetting() {
  const auto = useApp((s) => s.autoMonitor);
  return (
    <label className="hstack">
      <input
        type="checkbox"
        checked={auto}
        onChange={(e) => {
          store.set({ autoMonitor: e.target.checked });
          engine.setAutoMonitor(e.target.checked);
        }}
      />
      Automatic input monitoring
    </label>
  );
}

/** Bytes in words: "4.3 GB", "780 MB" (as Settings › Audio says what this device keeps). */
const kept = (bytes: number) => diskSize(Math.max(0, bytes));

/**
 * What this device keeps for HO[LO], and Clear: songs' audio (the open song's, the song before's,
 * another tab's…), the instruments' files. It looks after itself (app/device-audio.ts); Clear is there
 * to free the space at once, and is the only way to on a phone's Home Screen app.
 */
function KeptOnDevice() {
  const open = useApp((s) => s.project?.id ?? null);
  const [here, setHere] = useState<KeptHere | null>(null);
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(0);
  const [details, setDetails] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `count` is why it's counted again (after Clear)
  useEffect(() => {
    let live = true;
    void keptHere().then((k) => {
      if (live) setHere(k);
    });
    void api
      .projects()
      .then((rows) => {
        if (live) setTitles(new Map(rows.map((r) => [r.id, r.title])));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [count]);
  const clear = async () => {
    setBusy(true);
    try {
      const freed = await clearHere();
      toast(freed > 0 ? `Cleared ${kept(freed)} from this device` : 'Nothing to clear: the open song plays the rest');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error', 8000);
    } finally {
      setBusy(false);
      setAsking(false);
      setCount((n) => n + 1);
    }
  };
  // the songs keeping the most, the open one first among equals; the rest counted in one row
  const songs = [...(here?.songs.filter((x) => x.bytes > 0) ?? [])].sort(
    (a, b) => b.bytes - a.bytes || Number(b.id === open) - Number(a.id === open),
  );
  const shown = songs.length > 4 ? songs.slice(0, 3) : songs;
  const rest = songs.slice(shown.length);
  return (
    <Section
      label="Kept on this device"
      className="kept"
      hint="Recordings and instruments are kept here so songs open quickly. Only the songs in use keep them (the open one, those open in other tabs, the one before), one copy of each file, and the rest goes on its own."
    >
      <div className="kept-table" aria-busy={!here}>
        {!here ? (
          <div className="kept-row muted">Counting…</div>
        ) : (
          <>
            <div className="kept-row">
              <span className="grow">Song audio</span>
              <span className="kept-size">{kept(here.songBytes)}</span>
            </div>
            {shown.map((x) => (
              <div key={x.id} className="kept-row sub">
                <span className="grow kept-song">
                  {titles.get(x.id) ?? (x.id === open ? 'This song' : 'Another song')}
                  {x.id === open && <span className="kept-open">open</span>}
                </span>
                <span className="kept-size">{kept(x.bytes)}</span>
              </div>
            ))}
            {rest.length > 0 && (
              <div className="kept-row sub">
                <span className="grow muted">
                  {rest.length} more song{rest.length === 1 ? '' : 's'}
                </span>
                <span className="kept-size">{kept(rest.reduce((a, x) => a + x.bytes, 0))}</span>
              </div>
            )}
            {here.unsorted.count > 0 && (
              <div className="kept-row">
                <span className="grow">Older recordings</span>
                <span className="kept-size">{kept(here.unsorted.bytes)}</span>
              </div>
            )}
            {here.allBytes !== null && (
              <div className="kept-row total">
                <span className="grow">In all, instruments too</span>
                <span className="kept-size">{kept(here.allBytes)}</span>
              </div>
            )}
          </>
        )}
      </div>
      {!asking ? (
        <div className="hstack kept-actions">
          <button type="button" className="btn ghost" aria-expanded={details} onClick={() => setDetails((d) => !d)}>
            {details ? 'Hide details' : 'Details'}
          </button>
          <span className="grow" />
          <button type="button" className="btn" disabled={!here} onClick={() => setAsking(true)}>
            Clear…
          </button>
        </div>
      ) : (
        <div className="pack-remove" role="alertdialog" aria-label="Clear what this device keeps?">
          <div>
            Clear everything this device keeps that the open song isn’t playing now? Other songs’ recordings and
            instruments download again from the host the next time they’re needed.
          </div>
          <div className="hstack">
            <button type="button" className="btn danger" disabled={busy} onClick={() => void clear()}>
              {busy ? 'Clearing…' : 'Clear'}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setAsking(false)}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {details && here && <KeptDetails here={here} />}
    </Section>
  );
}

/** What's kept, counted, and what went wrong reaching it lately: for a device whose numbers look wrong. */
function KeptDetails({ here }: { here: KeptHere }) {
  const store = storeState();
  const last = lastTend;
  const ago = (at: number) => {
    const s = Math.round((Date.now() - at) / 1000);
    return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
  };
  const lines = [
    `Recordings in the storage: ${here.counts.copies} file${here.counts.copies === 1 ? '' : 's'}${here.counts.writing ? ` (${here.counts.writing} being written)` : ''}${here.unsorted.count ? `, ${here.unsorted.count} whose song can’t be told (${kept(here.unsorted.bytes)})` : ''}`,
    `Downloads in the cache: ${here.counts.downloads} (${kept(here.counts.downloadBytes)})`,
    `Playing from the storage: ${store.usable ? 'yes' : 'no'}${store.full ? '; it was full as the studio started' : ''}${store.noRoom ? '; no new copies until room is made' : ''}`,
    ...(store.restarted || store.lost
      ? [
          `The storage’s connection: started again ${store.restarted} time${store.restarted === 1 ? '' : 's'}${store.lost ? ', and it still doesn’t answer' : ''}`,
        ]
      : []),
    last
      ? `Last tidied ${ago(last.at)}${last.urgent ? ' (urgent)' : ''}${last.open ? '' : ', the open song not yet'}: ${last.copies} recording${last.copies === 1 ? '' : 's'} and ${last.downloads} download${last.downloads === 1 ? '' : 's'} let go of (${kept(last.freed)})${last.couldnt ? `, ${last.couldnt} couldn’t be` : ''}`
      : 'Not tidied yet',
    ...store.troubles.map((t) => `Trouble ${t}`),
  ];
  return <pre className="kept-details mono muted">{lines.join('\n')}</pre>;
}

function RoundTrip() {
  const saved = useApp((s) => s.roundTrip);
  const [state, setState] = useState<string | null>(null);
  const said =
    state ??
    (saved ? `Measured here: ${saved.toFixed(1)} ms round trip. Audio recordings are moved back by it.` : null);
  return (
    <Explained
      about="measuring with the microphone"
      hint="Plays a few clicks and listens for them: the real time from the engine to the air and back, on this device. Audio recordings are moved back by it, so they land where you played them."
    >
      <button
        type="button"
        className="btn"
        style={{ alignSelf: 'flex-start' }}
        disabled={state === 'Listening…'}
        onClick={async () => {
          setState('Listening…');
          try {
            await ensureAudio();
            const r = await engine.measureRoundTrip(5);
            if (r.roundTrip === null) {
              setState(
                'The microphone didn’t hear the clicks. Use the speakers (or hold the headphones to the microphone) and try again.',
              );
              return;
            }
            const input = r.input;
            // recordings on audio tracks are moved back by this, so they land where they were played
            store.set({ roundTrip: r.roundTrip });
            setState(
              `Round trip ${r.roundTrip.toFixed(1)} ms (${r.heard} clicks)` +
                (input !== null
                  ? `: output ≈ ${(r.roundTrip - input).toFixed(1)} ms, microphone ≈ ${input.toFixed(1)} ms`
                  : ''),
            );
          } catch (err) {
            setState(`Couldn’t measure: ${err instanceof Error ? err.message : String(err)}`);
          }
        }}
      >
        Measure with the microphone
      </button>
      {said && (
        <span className="muted" role="status" style={{ fontSize: 11 }}>
          {said}
        </span>
      )}
    </Explained>
  );
}

/** Settings › General: this device's name and connection, and how notes are named. */
function GeneralSettings() {
  const middleC = useApp((s) => s.middleC);
  const connection = useApp((s) => s.connection);
  const peers = useApp((s) => s.peers);
  const deviceName = useApp((s) => s.deviceName);
  const others = peers.filter((p) => p.name !== device());
  return (
    <>
      <Section
        label="This device"
        hint="The name other devices and the agent see for this one, and what its notes are called when it plays into another studio."
      >
        {/* where there's no room beside the name (a phone), the connection goes under it, in one piece */}
        <div className="hstack" style={{ flexWrap: 'wrap' }}>
          <input
            className="input device-name"
            placeholder={device()}
            defaultValue={deviceName}
            aria-label="This device's name"
            onBlur={(e) => renameDevice(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key !== 'Escape') e.stopPropagation();
            }}
          />
          <span className="hstack">
            <span
              className={`status-dot ${connection === 'online' ? 'ok' : connection === 'offline' ? 'bad' : 'busy'}`}
            />
            <span className="muted">
              {connection === 'online' ? 'Connected to' : connection === 'offline' ? 'Can’t reach' : 'Connecting to'}{' '}
              HO[LO] on {location.host}
            </span>
          </span>
        </div>
        {others.length > 0 && (
          <span className="muted">
            Also here:{' '}
            {others
              .map((p) => `${p.name} (${p.role === 'editor' ? 'studio' : p.role === 'agent' ? 'agent' : 'device'})`)
              .join(', ')}
          </span>
        )}
      </Section>
      <Section label="Note names">
        <div className="seg" style={{ alignSelf: 'flex-start' }}>
          {(['C3', 'C4'] as const).map((c) => (
            <button
              key={c}
              type="button"
              className={`btn${middleC === c ? ' on' : ''}`}
              onClick={() => {
                store.set({ middleC: c });
                void api.saveSettings({ middleC: c }).catch(() => toast('Couldn’t save the setting', 'error'));
              }}
            >
              Middle C is {c}
              {c === 'C4' ? ' (scientific)' : ''}
            </button>
          ))}
        </div>
      </Section>
    </>
  );
}

const LATENCY_CHOICES: readonly [LatencyMode, string][] = [
  ['lowest', 'Lowest'],
  ['balanced', 'Balanced'],
  ['safe', 'Safe'],
];

const RATE_CHOICES: readonly [RateChoice, string][] = [
  ['auto', 'Automatic'],
  [44100, '44.1 kHz'],
  [48000, '48 kHz'],
];

const BOUNCE_CHOICES: readonly [BounceOn, string][] = [
  ['auto', 'Automatic'],
  ['device', 'This device'],
  ['host', 'The host'],
];

const BOUNCE_AS: readonly [BounceAs, string][] = [
  ['wav', 'WAV'],
  ['flac', 'FLAC'],
];

const STREAM_FROM: readonly [StreamChoice, string][] = [
  ['auto', 'Automatic'],
  ['memory', 'Memory'],
  ['storage', 'Storage'],
];

/** Settings › Audio: latency, the sample rate, the sound devices, HO[LO] Engine, and how it all performs. */
function AudioSettings() {
  const mode = useApp((s) => s.latencyMode);
  const rate = useApp((s) => s.rateChoice);
  const lowLatency = useApp((s) => s.lowLatency);
  return (
    <>
      <Section
        label="Latency"
        hint={
          <>
            Lowest is best for playing live; if you hear crackles, try Balanced or Safe. Low Latency Mode: plugins that
            hold the sound back (the master limiter’s look-ahead) don’t while it’s on. Bounces always use them in full.{' '}
            {platformTip()}
          </>
        }
      >
        <div className="hstack" style={{ flexWrap: 'wrap' }}>
          <div className="seg">
            {LATENCY_CHOICES.map(([m, label]) => (
              <button
                key={m}
                type="button"
                className={`btn${mode === m ? ' on' : ''}`}
                onClick={() => void setLatencyMode(m)}
              >
                {label}
              </button>
            ))}
          </div>
          <label
            className="hstack"
            title="Plugins that hold the sound back (the master limiter's look-ahead) don't while this is on. Bounces always use them in full."
          >
            <input
              type="checkbox"
              checked={lowLatency}
              onChange={(e) => {
                store.set({ lowLatency: e.target.checked });
                engine.setLowLatency(e.target.checked);
              }}
            />
            Low Latency Mode
          </label>
        </div>
      </Section>
      <Section
        label="Sample rate"
        hint="Automatic is 44.1 kHz on a phone or tablet, where most instruments then load straight from their files, quicker and in less memory, and the sound device's own rate elsewhere. Changing it starts the audio again."
      >
        <div className="seg" style={{ alignSelf: 'flex-start' }}>
          {RATE_CHOICES.map(([c, label]) => (
            <button
              key={c}
              type="button"
              className={`btn${rate === c ? ' on' : ''}`}
              onClick={() => void setRateChoice(c)}
            >
              {label}
            </button>
          ))}
        </div>
      </Section>
      <Section
        label="Input and output"
        hint="The input is for audio tracks: plug the microphone or instrument into this device (an audio interface is best). With automatic input monitoring, on an armed track with input monitoring on, you hear the input while the song is stopped or recording, and the take when you play it back. Off, you hear the input whenever monitoring is on, to play along without recording. Wear wired headphones: through Bluetooth, you hear yourself too late to sing or play along."
      >
        <OutputPicker />
        <InputPicker />
        <MonitoringSetting />
      </Section>
      <EngineLink />
      <Fold icon={<Gauge />} title="Performance" summary={<PerformanceSummary />} className="performance">
        <LatencyReadout />
        <DspReadout />
        <RoundTrip />
      </Fold>
    </>
  );
}

/** Settings › Bounces (a part of Audio where there are tabs): where a bounce is made, and in what format. */
function BounceSettings() {
  const bounceOn = useApp((s) => s.bounceOn);
  const bounceAs = bounceFormat(useApp((s) => s.bounceAs));
  const on = BOUNCE_CHOICES.some(([b]) => b === bounceOn) ? bounceOn : 'auto';
  return (
    <>
      <Section
        label="Bounce on"
        hint="A bounce made on the host is the same file, and this device loads nothing to make it. Automatic is the host on a phone or tablet, where a big song's sounds are more than the browser holds, and this device elsewhere. When the host can't take one, this device makes it."
      >
        <div className="seg" style={{ alignSelf: 'flex-start' }}>
          {BOUNCE_CHOICES.map(([c, label]) => (
            <button
              key={c}
              type="button"
              className={`btn${on === c ? ' on' : ''}`}
              onClick={() => store.set({ bounceOn: c })}
            >
              {label}
            </button>
          ))}
        </div>
      </Section>
      <Section
        label="Bounce as"
        hint="Both are 24-bit and sound exactly the same: a FLAC holds the WAV's very samples in about half the room, a mostly quiet stem in far less. Some programs read only WAV. Bounces from this device are made this way, and Export stems starts with it."
      >
        {/* biome-ignore lint/a11y/useSemanticElements: a pair of buttons, as the studio's other choices are */}
        <div className="seg" role="group" aria-label="Bounce as" style={{ alignSelf: 'flex-start' }}>
          {BOUNCE_AS.map(([c, label]) => (
            <button
              key={c}
              type="button"
              className={`btn${bounceAs === c ? ' on' : ''}`}
              aria-pressed={bounceAs === c}
              onClick={() => store.set({ bounceAs: c })}
            >
              {label}
            </button>
          ))}
        </div>
      </Section>
    </>
  );
}

/** Settings › Storage (a part of Audio where there are tabs): where recordings play from, and what's kept here. */
function StorageSettings() {
  const streamFrom = useApp((s) => s.streamFrom);
  const from = isStreamChoice(streamFrom) ? streamFrom : 'auto';
  return (
    <>
      <Section
        label="Play recordings from"
        hint="From this device's storage, a recording is read a little at a time as it plays instead of held whole, so a song with many long takes needs far less memory. It sounds exactly the same; the first time a song is opened here its recordings are written to the storage. It needs a browser that can, and HO[LO] Engine plays from memory. Automatic is this device's storage on a phone or tablet, where memory is short, and memory elsewhere. Changing it starts the audio again."
      >
        <div className="seg" style={{ alignSelf: 'flex-start' }}>
          {STREAM_FROM.map(([c, label]) => (
            <button
              key={c}
              type="button"
              className={`btn${from === c ? ' on' : ''}`}
              onClick={() => void setStreamFrom(c)}
            >
              {label}
            </button>
          ))}
        </div>
      </Section>
      <KeptOnDevice />
    </>
  );
}

/** Settings › MIDI: the devices this one plays from (each lit as it plays), and network MIDI. */
function MidiSettings() {
  const status = useApp((s) => s.midiStatus);
  const ports = useApp((s) => s.midiPorts);
  const lights = useRef(new Map<string, HTMLSpanElement>());
  useFrame((now) => {
    for (const [name, el] of lights.current) {
      const t = midi.lastActivity.get(name) ?? 0;
      const cls = `status-dot ${now - t < 90 ? 'flash' : 'ok'}`;
      if (el.className !== cls) el.className = cls;
    }
  });
  useEffect(() => midi.onPorts(() => store.set({ midiPorts: midi.ports })), []);
  const portsList =
    status === 'on' ? (
      <div className="list boxed">
        {ports.length === 0 && (
          <div className="list-item muted">No MIDI devices yet. Plug one in: it appears here straight away.</div>
        )}
        {ports.map((p) => (
          <div key={p.id} className="list-item" style={{ cursor: 'default' }}>
            <span
              className="status-dot ok"
              ref={(el) => {
                if (el) lights.current.set(p.name, el);
                else lights.current.delete(p.name);
              }}
            />
            <span className="strong">{p.name}</span>
            <span className="meta">
              {p.source === 'device'
                ? p.manufacturer || 'USB'
                : p.source === 'typing'
                  ? 'computer keyboard'
                  : p.source === 'ai'
                    ? 'the agent'
                    : 'network'}
            </span>
          </div>
        ))}
      </div>
    ) : null;
  return (
    <>
      <Section
        label="MIDI devices"
        hint={
          <>
            {status === 'unsupported' &&
              'Use Chrome, Edge or Firefox on a computer or an Android phone. A keyboard on an iPhone or iPad reaches the studio over network MIDI (below, in the studio’s settings on a computer). '}
            Live MIDI plays the armed tracks whose input matches; with none armed, the selected track. Set a track’s
            input and channel in the Inspector.
          </>
        }
      >
        {status === 'unsupported' && (
          <div className="muted">This browser has no MIDI (Safari, and every browser on an iPhone or iPad).</div>
        )}
        {status === 'denied' && (
          <div className="engine-stale">
            MIDI access was refused. Allow it in the browser’s site settings, then try again.
          </div>
        )}
        {status === 'off' && (
          <button
            type="button"
            className="btn primary"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => void ensureAudio().then(enableMidi)}
          >
            Turn on MIDI
          </button>
        )}
        {portsList}
      </Section>
      <MidiControls />
      <NetworkMidiPanel />
    </>
  );
}

/** The tabs under Settings' title: arrows, Home and End move between them, and the one chosen stays in sight. */
function SettingsTabs({ tab, id }: { tab: SettingsTab; id: string }) {
  const strip = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<SettingsTab, HTMLButtonElement>());
  useEffect(() => {
    // where the strip scrolls sideways (a narrow window), the chosen tab is scrolled to, as it opens and after
    const s = strip.current;
    const b = buttons.current.get(tab);
    if (!s || !b) return;
    const edge = 16;
    if (b.offsetLeft - edge < s.scrollLeft) s.scrollLeft = b.offsetLeft - edge;
    else if (b.offsetLeft + b.offsetWidth + edge > s.scrollLeft + s.clientWidth)
      s.scrollLeft = b.offsetLeft + b.offsetWidth + edge - s.clientWidth;
  }, [tab]);
  return (
    <div ref={strip} className="settings-tabs">
      <div
        className="seg"
        role="tablist"
        aria-label="Settings"
        onKeyDown={(e) => {
          const next = tabForKey(tab, e.key);
          if (!next) return;
          e.preventDefault();
          store.set({ settingsTab: next });
          buttons.current.get(next)?.focus();
        }}
      >
        {SETTINGS_TABS.map(([t, label]) => (
          <button
            key={t}
            ref={(el) => {
              if (el) buttons.current.set(t, el);
              else buttons.current.delete(t);
            }}
            type="button"
            role="tab"
            id={`${id}-${t}`}
            aria-selected={tab === t}
            aria-controls={tab === t ? `${id}-page` : undefined}
            tabIndex={tab === t ? 0 : -1}
            className={`btn${tab === t ? ' on' : ''}`}
            onClick={() => store.set({ settingsTab: t })}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A page of Settings. Where there are tabs, Audio's has Bounces and Storage under it. */
function SettingsPage({ page }: { page: SettingsTab }) {
  switch (page) {
    case 'general':
      return <GeneralSettings />;
    case 'audio':
      return <AudioSettings />;
    case 'bounce':
      return <BounceSettings />;
    case 'storage':
      return <StorageSettings />;
    case 'midi':
      return <MidiSettings />;
    case 'metronome':
      return (
        <section className="vstack">
          <PageLabel>Metronome</PageLabel>
          <MetronomeSettings inSettings />
        </section>
      );
    case 'view':
      return <ViewOptions />;
    case 'plugins':
      return <PluginsSettings />;
    case 'devices':
      return (
        <>
          <OtherDevices />
          <LinkedMusic />
        </>
      );
    case 'agent':
      return <AgentSettings />;
  }
}

/** Settings, in tabs; it opens on the last one shown, or on the one it was opened for (openSettings). */
function SettingsDialog() {
  const page = useApp((s) => s.settingsTab);
  const phone = isPhone(useLayout());
  const id = useId();
  if (phone) return <PhoneSettings />;
  const tab = tabOf(page);
  return (
    <Dialog title="Settings" className="settings" page={tab} tabs={<SettingsTabs tab={tab} id={id} />}>
      <div role="tabpanel" id={`${id}-page`} aria-labelledby={`${id}-${tab}`} className="vstack settings-page">
        <SettingsPage page={tab} />
        {tab === 'audio' && (
          <>
            <BounceSettings />
            <StorageSettings />
          </>
        )}
      </div>
    </Dialog>
  );
}

const PAGE_ICONS: Record<SettingsTab, ReactNode> = {
  general: <UserRound />,
  view: <Eye />,
  metronome: <Metronome />,
  audio: <AudioLines />,
  bounce: <Disc3 />,
  storage: <HardDrive />,
  midi: <KeyboardMusic />,
  plugins: <Plug />,
  devices: <MonitorSmartphone />,
  agent: <MessageSquareText />,
};

/** What each page of a phone's Settings is set to, in a few words under its name (`warn`: something's wrong there). */
function usePageSummaries(): Record<SettingsTab, { text: string; warn?: boolean }> {
  const deviceName = useApp((s) => s.deviceName);
  const middleC = useApp((s) => s.middleC);
  const hidden = useApp((s) => hiddenParts(s.show));
  const metronome = useApp((s) => s.metronome);
  const countIn = useApp((s) => s.countIn);
  const mode = useApp((s) => s.latencyMode);
  const rate = useApp((s) => s.rateChoice);
  const bounceOn = useApp((s) => s.bounceOn);
  const bounceAs = bounceFormat(useApp((s) => s.bounceAs));
  const streamFrom = useApp((s) => s.streamFrom);
  const midiStatus = useApp((s) => s.midiStatus);
  const midiDevices = useApp((s) => s.midiPorts.filter((p) => p.source === 'device' || p.source === 'remote').length);
  const native = useSyncExternalStore(companion.subscribe, companion.snapshot);
  const hosted = useHosted();
  const agentOn = useAgent((a) => (a.info ? isOn(a) : null));
  const words = <T,>(choices: readonly (readonly [T, string])[], value: unknown, fallback: string) =>
    choices.find(([c]) => c === value)?.[1] ?? fallback;
  const from = isStreamChoice(streamFrom) ? streamFrom : 'auto';
  return {
    general: { text: `${deviceName || device()} · Middle C is ${middleC}` },
    view: { text: hidden ? `${hidden} part${hidden === 1 ? '' : 's'} hidden` : 'Everything shown' },
    metronome: {
      text: `${metronome ? 'On' : 'Off'} · ${countIn ? `${countIn}-bar count-in` : 'no count-in'}`,
    },
    audio: {
      text: `${words(LATENCY_CHOICES, mode, 'Lowest')} latency · ${rate === 'auto' ? 'automatic rate' : words(RATE_CHOICES, rate, '')}${native.device ? ' · HO[LO] Engine' : ''}`,
    },
    bounce: {
      text: `${words(BOUNCE_CHOICES, bounceOn, 'Automatic')} · ${bounceAs === 'flac' ? 'FLAC' : 'WAV'}`,
    },
    storage: {
      text:
        from === 'auto'
          ? 'Recordings: automatic'
          : from === 'memory'
            ? 'Recordings from memory'
            : 'Recordings from storage',
    },
    midi:
      midiStatus === 'unsupported'
        ? { text: 'Not in this browser' }
        : midiStatus === 'denied'
          ? { text: 'Access refused', warn: true }
          : midiStatus === 'on'
            ? { text: midiDevices ? `${midiDevices} device${midiDevices === 1 ? '' : 's'}` : 'No devices yet' }
            : { text: 'Off' },
    plugins: {
      text: hosted.host
        ? `${hosted.catalog.length} on ${hosted.host.name}`
        : native.version
          ? 'This HO[LO] Engine is too old'
          : 'Through HO[LO] Engine',
    },
    devices: { text: 'Tailscale, linked music' },
    agent: { text: agentOn === null ? '' : agentOn ? 'On' : 'Off' },
  };
}

/** A phone's Settings: a list of the pages in groups, each saying what it's set to; one opens over it, with a way back. */
function PhoneSettings() {
  const page = useApp((s) => s.settingsTab);
  const list = useApp((s) => s.settingsList);
  const summaries = usePageSummaries();
  const back = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<SettingsTab, HTMLButtonElement>());
  // which way the last move went: the page slides in from the side it comes from, and the keyboard follows
  const [went, setWent] = useState<'in' | 'out' | null>(null);
  useEffect(() => {
    if (went === 'in') back.current?.focus({ preventScroll: true });
    else if (went === 'out') rows.current.get(page)?.focus({ preventScroll: true });
  }, [went, page]);
  const open = (p: SettingsTab) => {
    setWent('in');
    store.set({ settingsTab: p, settingsList: false });
  };
  const leave = () => {
    setWent('out');
    store.set({ settingsList: true });
  };
  return (
    <Dialog
      title={list ? 'Settings' : pageName(page)}
      className="settings phone-settings"
      page={list ? 'list' : page}
      back={list ? undefined : { label: 'Settings', onBack: leave, ref: back }}
    >
      <Folded.Provider value>
        <div className={`vstack settings-page${went ? ` went-${went}` : ''}`}>
          {list ? (
            <nav className="settings-list" aria-label="Settings">
              {SETTINGS_GROUPS.map(([group, pages]) => (
                <div key={group || 'first'} className="settings-group">
                  {group && <div className="settings-group-name">{group}</div>}
                  <div className="settings-rows">
                    {pages.map(([p, name]) => {
                      const s = summaries[p];
                      return (
                        <button
                          key={p}
                          ref={(el) => {
                            if (el) rows.current.set(p, el);
                            else rows.current.delete(p);
                          }}
                          type="button"
                          className="settings-row"
                          onClick={() => open(p)}
                        >
                          {PAGE_ICONS[p]}
                          <span className="settings-row-words">
                            <span className="settings-row-name">{name}</span>
                            {s.text && <span className={`settings-row-summary${s.warn ? ' warn' : ''}`}>{s.text}</span>}
                          </span>
                          <ChevronRight className="settings-row-chevron" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>
          ) : (
            <SettingsPage page={page} />
          )}
        </div>
      </Folded.Provider>
    </Dialog>
  );
}

function ShortcutsDialog() {
  const groups = [...new Set(KEY_COMMANDS.map((k) => k.group))];
  return (
    <Dialog title="Key commands">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        {groups.map((g) => (
          <div key={g}>
            <div className="label" style={{ marginBottom: 6 }}>
              {g}
            </div>
            {KEY_COMMANDS.filter((k) => k.group === g).map((k) => (
              <div
                key={k.keys}
                className="hstack"
                style={{ justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--line)' }}
              >
                <span>{k.what}</span>
                <kbd>{k.keys}</kbd>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

interface NetworkMidiStatus {
  on: boolean;
  port: number;
  reach: string | null;
  error: string | null;
  sessions: { name: string; since: number; seen: number; messages: number }[];
}

/** HO[LO] as a network MIDI session: how an iPhone's USB keyboard (or a Mac) plays into the studio. */
function NetworkMidiPanel() {
  const [status, setStatus] = useState<NetworkMidiStatus | null>(null);
  const install = useInstall();
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/network-midi')
        .then((r) => r.json() as Promise<NetworkMidiStatus>)
        .then((s) => alive && setStatus(s))
        .catch(() => undefined);
    load();
    const t = window.setInterval(load, 3000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);
  if (!status) return null;
  const local = status.reach === '127.0.0.1';
  return (
    <Section
      label="Network MIDI (iPhone, iPad, Mac)"
      hint={
        status.on
          ? 'On the iPhone, plug the keyboard in and connect a network session to that address in a MIDI app (midimittr, for one); on a Mac, Audio MIDI Setup → Network.'
          : 'An iPhone or iPad can’t give a browser its USB MIDI, but it can send it over the network: set HOLO_NETWORK_MIDI=on on the host (Docker has it on).'
      }
    >
      {!status.on ? (
        <span className="muted">{status.error ? `It couldn’t start on the host: ${status.error}` : 'Off.'}</span>
      ) : (
        <>
          <span className="muted">
            HO[LO] is a network MIDI session on port {status.port}.{' '}
            {local
              ? netMidiLocal(install)
              : `Reachable at ${!status.reach || status.reach === '0.0.0.0' ? 'this machine’s network addresses' : status.reach}, port ${status.port}.`}
          </span>
          <div className="list boxed">
            {status.sessions.length === 0 && <div className="list-item muted">No device connected.</div>}
            {status.sessions.map((s) => (
              <div key={`${s.name}-${s.since}`} className="list-item" style={{ cursor: 'default' }}>
                <span className="status-dot ok" />
                <span className="grow">{s.name}</span>
                <span className="muted">{s.messages} messages</span>
              </div>
            ))}
          </div>
        </>
      )}
    </Section>
  );
}

/**
 * Pairing a phone: HO[LO] Remote at this studio's own address, or, opened on the host itself (which a
 * phone can't reach), at its tailnet address when HO[LO] is on the tailnet (Settings › Other devices).
 */
function RemoteDialog() {
  const peers = useApp((s) => s.peers);
  const remotes = peers.filter((p) => p.role === 'remote').map((p) => p.name);
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  const { devices } = useHostDevices(2500, local);
  const tailnet = local && devices?.tailnet?.state === 'on' ? devices.tailnet.url : null;
  const url = `${tailnet ?? location.origin}/remote`;
  const install = useInstall();
  return (
    <Dialog title="Control from your phone">
      <div className="hstack" style={{ alignItems: 'flex-start', gap: 18, flexWrap: 'wrap' }}>
        <QrCode text={url} />
        <div className="vstack" style={{ gap: 10, flex: '1 1 240px', minWidth: 0 }}>
          <p style={{ margin: 0 }}>
            Scan this with the phone by your instruments, or open <b className="mono wrap-any">{url}</b> on it. It
            drives this studio: play, stop, record, cycle, the tracks and their faders, markers, and a keyboard and pads
            that play into the selected track.
          </p>
          {local && tailnet && (
            <p className="muted" style={{ margin: 0 }}>
              That’s HO[LO]’s tailnet address: the phone needs the Tailscale app, signed in to your Tailscale.
            </p>
          )}
          {local && !tailnet && (
            <p className="muted" style={{ margin: 0, color: 'var(--cycle)' }}>
              This studio is open as {location.hostname}, which a phone can’t reach.{' '}
              {install === 'installer' ? (
                <>Put HO[LO] on your tailnet first (Settings › Other devices), and the code here is for it.</>
              ) : (
                <>
                  Open HO[LO] at its tailnet address (<kbd>pnpm tailnet</kbd> prints it) or its network address (
                  <kbd>pnpm lan on</kbd>), then scan from there.
                </>
              )}{' '}
              <button type="button" className="btn" onClick={() => openSettings('devices')}>
                Other devices
              </button>
            </p>
          )}
          <p className="muted" style={{ margin: 0 }}>
            Add it to the Home Screen: it opens like an app, as HO[LO] Remote, and keeps the screen awake while it’s in
            front. Press Start the studio here once; after that the remote can play, record and stop.
          </p>
          <div className="hstack" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(url)
                  .then(() => toast('Copied'))
                  .catch(() => undefined)
              }
            >
              Copy the address
            </button>
            <span className="muted">
              {remotes.length ? `Connected now: ${remotes.join(', ')}` : 'No remote connected yet'}
            </span>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** About HO[LO] Desk: what it is, its version and license, and where it lives. */
function AboutDialog() {
  const version = useVersion();
  return (
    <Dialog title="About">
      <div className="about">
        <img className="about-icon" src="/icons/icon-192.png" alt="" />
        <div className="about-name">
          <Wordmark desk />
        </div>
        <p className="about-what">A studio for writing, recording and mixing music, in the browser.</p>
        <p className="about-tag">Headphones On [Lights Out]</p>
        <p className="muted">{version ? `Version ${version}` : ''}</p>
        <p className="muted about-small">
          Free software under the MIT license. Sample libraries are their authors’ work, credited in CREDITS.md.
        </p>
        <div className="hstack" style={{ gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          <a className="btn" href="https://github.com/shooter-git/holo-desk" target="_blank" rel="noreferrer">
            Source and documentation
          </a>
          <button type="button" className="btn" onClick={() => store.set({ dialog: 'shortcuts' })}>
            Key commands
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  // (a song too big for this device is asked about before anything else: nothing of it loads meanwhile)
  const heavy = useApp((s) => s.heavy !== null);
  const look = useApp((s) => s.look !== null);
  const sendConflict = useApp((s) => s.sendConflict !== null);
  const binAsk = useApp((s) => s.binAsk !== null);
  // (and only while its track is there: one taken away meanwhile, by another device, leaves nothing open)
  const comments = useApp((s) => !!s.comments && !!s.project?.tracks.some((t) => t.id === s.comments?.track));
  if (heavy) return <HeavySongDialog />;
  // (a send into an experience whose copy changed meanwhile: which to keep)
  if (sendConflict) return <SendConflictDialog />;
  // (an experience's song to the bin: whether its piece leaves the experience too)
  if (binAsk) return <BinSongDialog />;
  // (a track's or a stack's look, chosen from its menu or the Inspector)
  if (look) return <LookPicker />;
  // (a track's comments, from its menu, its mark or the Inspector)
  if (comments) return <CommentsDialog />;
  if (dialog === 'about') return <AboutDialog />;
  if (dialog === 'remote') return <RemoteDialog />;
  if (dialog === 'projects') return <ProjectsDialog />;
  if (dialog === 'settings') return <SettingsDialog />;
  if (dialog === 'shortcuts') return <ShortcutsDialog />;
  if (dialog === 'stems') return <StemsDialog />;
  if (dialog === 'transpose') return <TransposeSongDialog />;
  if (dialog === 'match') return <MatchRecordingDialog />;
  return null;
}
