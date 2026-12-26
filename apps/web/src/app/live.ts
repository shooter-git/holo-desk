/**
 * The studio's side of the live channel. It reports what the studio is doing (so the command line and
 * the agent know the playhead, the selection and the song), applies their changes as undo steps,
 * follows transport commands, plays the notes they send and passes on notes from other devices. It
 * also remembers the last minute of what was played here, for the agent to ask about after the fact.
 */
import { MONITOR_MODES, type MonitorMode } from '@holo/engine';
import type { HostedOp } from '@holo/engine/companion';
import {
  bpmAt,
  formatBarBeat,
  frozenState,
  hostedPlugins,
  meterAt,
  newId,
  type Op,
  type Project,
  tickToSeconds,
} from '@holo/session';
import { engine } from '../audio/engine.ts';
import { hosted } from '../audio/hosted.ts';
import { midi } from '../audio/midi.ts';
import { library, type PackSummary } from '../audio/samples.ts';
import { wake } from '../ui/frame.ts';
import { inputLabel, instrumentLabel } from '../ui/Tracks.tsx';
import {
  apply,
  applyJob,
  bounceSong,
  captureRecent,
  compareJob,
  ensureAudio,
  forgetPlayed,
  keepNow,
  locate,
  moveBars,
  openProject,
  pieceRemovedText,
  planCaptured,
  play,
  redo,
  referenceCandidates,
  referenceReady,
  relabelJob,
  savedCreationsCopy,
  savedElsewhere,
  saveNow,
  saveSoon,
  selectTrack,
  sendToCreation,
  setCycle,
  setCycleFrom,
  setJobRunning,
  setMonitor,
  setReference,
  songBinned,
  stop,
  toggleCycle,
  toggleMetronome,
  toggleRecord,
  toggleReference,
  toggleStreamingLevel,
  undo,
  updateChannel,
  updateTrack,
} from './actions.ts';
import {
  agent,
  agentMessage,
  catchUp,
  helloFields,
  type JobEffect,
  onTokenChange,
  peersSeen,
  viewName,
} from './agent.ts';
import { answerAgentRequest } from './agent-studio.ts';
import { goTo } from './agent-view.ts';
import type { PieceRemoved } from './api.ts';
import { encodeWav } from './attach.ts';
import { isRecording, laneValueNow, trackMode } from './auto-record.ts';
import { captured, heardBy, playsLive } from './capture.ts';
import { deviceLabel } from './device-name.ts';
import { followFreeze, hintFrozen } from './freeze-actions.ts';
import { linksChanged, titles } from './links.ts';
import { offerMatches } from './match-recording.ts';
import { PlayedMemory } from './played.ts';
import { atDevice } from './presence.ts';
import { remoteAutomation, remoteChannel } from './remote-channel.ts';
import { CYCLE_FROM, type CycleFrom, openBar, openSettings, store, toast } from './store.ts';
import { recordForTerminal } from './voice.ts';

// the modules that answer more of the agent's requests (each registers its own in agent-studio.ts),
// each area's in its block

// ---- measure ----
import './agent-meters.ts';

// ---- import ----
import './agent-import.ts';

// ---- the reply's view ----
import './agent-commands.ts';
import { selectedNoteRefs } from './commands.ts';

/** Scans this studio has heard of (so a phone's new one is offered once). */
const seenScans = new Set<string>();

let socket: WebSocket | null = null;
let retry = 1000;
let stateTimer = 0;
let lastSent = '';
/** When the last report went out (Date.now()). */
let sentAt = 0;
let listening = 0;
const played: { tick: number | null; status: number; d1: number; d2: number; port: string }[] = [];

function send(msg: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

/** What kind of device this is, from the browser's own description. */
function deviceKind(): 'phone' | 'tablet' | 'computer' {
  const ua = navigator.userAgent;
  return /iPhone|Android.+Mobile/.test(ua) ? 'phone' : /iPad|Android/.test(ua) ? 'tablet' : 'computer';
}

/** This device's name for the others: the one set in Settings › General, or its browser and device (device-name.ts). */
export function device(): string {
  const named = store.get().deviceName.trim();
  if (named) return named;
  return deviceLabel(navigator.userAgent, navigator.maxTouchPoints ?? 0);
}

/**
 * The song's shape as reported: its markers and tracks, worked out again only when the song (or
 * the pack list the labels come from) has changed, since the report goes out a few times a second.
 */
let shape: {
  project: Project | null;
  packs: PackSummary[];
  markers: unknown[];
  tracks: unknown[];
  stacks: unknown[];
} | null = null;
function songShape(p: Project | null): { markers: unknown[]; tracks: unknown[]; stacks: unknown[] } {
  if (shape && shape.project === p && shape.packs === library.packs) return shape;
  shape = {
    project: p,
    packs: library.packs,
    markers: (p?.markers ?? []).map((m) => ({ tick: m.tick, name: m.name, at: formatBarBeat(p?.meter ?? [], m.tick) })),
    tracks: (p?.tracks ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
      kind: t.kind,
      sub: t.kind === 'audio' ? inputLabel(t) : instrumentLabel(t.instrument),
      instrument: t.instrument,
      armed: t.armed,
      mute: t.channel.mute,
      solo: t.channel.solo,
      volume: t.channel.volume,
      pan: t.channel.pan,
      ...(t.inactive ? { inactive: true } : {}),
      ...(t.frozen && p ? { frozen: frozenState(p, t.id) === 'fresh' ? 'fresh' : 'stale' } : {}),
      ...(t.stack ? { stack: t.stack } : {}),
    })),
    // its track stacks, for a remote's lists: each with the colour its header has in the studio
    stacks: (p?.stacks ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      color: s.color ?? p?.tracks.find((t) => t.stack === s.id)?.color ?? '#7c8a99',
      ...(s.bus ? { bus: true } : {}),
    })),
  };
  return shape;
}

/**
 * The tracks as reported, with what moves as the song plays: a volume or a pan that has a lane, where
 * the lane has it now (rounded as a remote shows it: a tenth of a dB, a step of the pan), the hand's
 * while it's being recorded; and a track's automation mode where it isn't Read. The same list while
 * nothing of it moves.
 */
function liveTracks(p: Project | null, tracks: unknown[], playing: boolean): unknown[] {
  if (!p) return tracks;
  let changed = false;
  const out = tracks.map((reported, i) => {
    const t = p.tracks[i];
    if (!t) return reported;
    const mode = trackMode(p, t);
    const heard = (param: 'volume' | 'pan') =>
      playing && !isRecording(t.id, param) ? laneValueNow(t.channel, param, false) : null;
    const volume = heard('volume');
    const pan = heard('pan');
    if (mode === 'read' && volume === null && pan === null) return reported;
    changed = true;
    return {
      ...(reported as object),
      ...(mode === 'read' ? {} : { mode }),
      ...(volume === null ? {} : { volume: Math.round(volume * 10) / 10 }),
      ...(pan === null ? {} : { pan: Math.round(pan * 64) / 64 }),
    };
  });
  return changed ? out : tracks;
}

/** The time signature at a tick, as the control bar shows it ("7/8"). */
function sigAt(p: Project, tick: number): string {
  const m = meterAt(p.meter, tick);
  return `${m.num}/${m.den}`;
}

/** Sends the studio's state if it changed since the last report: whether it sent one. */
function report(): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  const s = store.get();
  const p = s.project;
  const tick = engine.positionTick();
  const lat = engine.latency();
  const { markers, tracks, stacks } = songShape(p);
  const state = {
    project: p?.id ?? null,
    title: p?.title ?? null,
    revision: s.serverRevision,
    playing: s.playing,
    recording: s.recording,
    tick: Math.round(tick),
    position: p ? formatBarBeat(p.meter, Math.max(0, tick), true) : '',
    // (the tempo and time signature where the playhead is)
    bpm: p ? bpmAt(p.tempo, Math.max(0, tick)) : 120,
    selection: {
      track: s.selectedTrack,
      regions: s.selectedRegions,
      notes: s.selectedNotes.length,
      // the notes selected in the Audio Editor's Notes view, while it shows them: the agent's and
      // `holo notes`' "selected" (indices into the region's notes as it keeps them)
      ...(s.audioMode === 'notes' && s.selectedAudioNotes?.notes.length ? { audioNotes: s.selectedAudioNotes } : {}),
      // the notes selected in the Piano Roll or the score: the agent's and `holo shape`'s "selected"
      ...(p && s.selectedNotes.length ? { noteRefs: selectedNoteRefs(p, s.selectedNotes) } : {}),
    },
    // (and where Play starts while it's on, on this device: from the playhead, or its top)
    cycle: { ...(p?.cycle ?? { on: false, start: 0, end: 0 }), from: s.cycleFrom },
    middleC: s.middleC,
    midiPorts: s.midiPorts.map((x) => x.name),
    latencyMs: engine.ctx ? Math.round((lat.base + lat.output) * 10) / 10 : null,
    device: device(),
    // for remotes: what a phone by the instruments shows and controls
    audio: engine.started,
    seconds: p ? Math.round(tickToSeconds(p.tempo, Math.max(0, tick)) * 10) / 10 : 0,
    sig: p ? sigAt(p, Math.max(0, tick)) : '4/4',
    key: p?.key ?? null,
    metronome: s.metronome,
    countIn: s.countIn,
    canUndo: s.undo.length > 0,
    canRedo: s.redo.length > 0,
    saveState: s.saveState,
    markers,
    // (as the song plays, the faders and pans where their lanes have them; and each track's
    // automation mode where it records)
    tracks: liveTracks(p, tracks, s.playing),
    stacks,
    master: p ? { volume: (s.playing ? laneValueNow(p.master, 'volume', false) : null) ?? p.master.volume } : null,
    tempo: p?.tempo ?? [],
    meter: p?.meter ?? [],
    // what the agent's request is about: the view, and the scan open in it
    view: viewName(s, document.documentElement.dataset.layout?.startsWith('phone') ?? false),
    scan: s.scanView?.id ?? null,
    // the tab is hidden: its browser slows its timers, so these reports may come only once a minute
    // (remotes allow for it: see isStale in remote.ts)
    hidden: document.visibilityState === 'hidden',
  };
  // (the one text is both the comparison and what's sent)
  const json = JSON.stringify({ type: 'state', state });
  if (json === lastSent) return false;
  socket.send(json);
  lastSent = json;
  sentAt = Date.now();
  return true;
}

/** A hidden studio says something at least this often while a remote is giving it commands. */
const ANSWER_MS = 1000;

/**
 * A remote's command has been carried out. A hidden page's timers are slowed by its browser (to once
 * a minute after a few minutes), and a remote is used when the studio isn't in front of you, so its
 * reports can't wait for them. A socket's messages still arrive at once: a hidden studio answers each
 * command here, with what changed, or with its report again if it has said nothing for a second, so
 * the remote knows it was heard.
 */
function answerRemote(): void {
  if (document.visibilityState !== 'hidden') return;
  if (Date.now() - sentAt >= ANSWER_MS) lastSent = '';
  report();
}

async function onMessage(msg: Record<string, unknown>): Promise<void> {
  const id = msg.id;
  const ack = (ok: boolean, extra: Record<string, unknown> = {}) => send({ type: 'ack', id, ok, ...extra });
  switch (msg.type) {
    case 'ops': {
      const s = store.get();
      if (!s.project || s.project.id !== msg.project) {
        ack(false, { error: 'That song is not open in the studio' });
        return;
      }
      const author = String(msg.author ?? 'AI');
      const label = String(msg.label ?? 'Changes');
      // (the command line's: not the user's own step)
      const next = apply(msg.ops as Op[], `${author}: ${label}`, false);
      if (!next) {
        ack(false, { error: 'The changes did not apply' });
        return;
      }
      toast(`${author}: ${label}`);
      offerMatches(msg.ops as Op[]);
      // (a burst of changes is saved as one, and each is answered with that save's revision)
      const revision = await saveSoon();
      ack(true, revision === null ? {} : { revision });
      return;
    }
    case 'agent-ops': {
      // the in-app agent's changes: one undo step per request, answered once they're in the song and kept
      // on this device (a page that goes before then never answers, and the agent hears it went)
      // (another song is open: the host hasn't heard yet, and saves the changes itself once it's told)
      const elsewhere = () => store.get().project?.id !== msg.project;
      if (elsewhere()) {
        ack(false, { error: 'That song is not open in the studio', reason: 'not-open' });
        return;
      }
      const job = typeof msg.job === 'string' ? msg.job : '';
      const batch = typeof msg.batch === 'string' ? msg.batch : '';
      // (a batch is applied once by its id: without one, a second would pass for the first)
      if (!job || !batch) {
        ack(false, { error: 'The changes came without their job and batch' });
        return;
      }
      const ops = Array.isArray(msg.ops) ? (msg.ops as Op[]) : [];
      // (a go that carries an earlier one on: its changes join that go's undo step)
      const continues = typeof msg.continues === 'string' && msg.continues ? msg.continues : null;
      const r = await applyJob(ops, job, batch, String(msg.label ?? 'Changes'), continues);
      if (!r.ok) {
        // (another song opened while they waited their turn: they never went in here)
        ack(false, { error: r.error ?? 'The changes did not apply', ...(elsewhere() ? { reason: 'not-open' } : {}) });
        return;
      }
      // (a reload or a closed tab after this brings them back, and saves them: they're never lost unsaid)
      await keepNow();
      offerMatches(ops);
      // (another song opened meanwhile: the revision here is no longer this song's)
      ack(true, elsewhere() ? {} : { revision: store.get().serverRevision });
      return;
    }
    case 'agent-flush': {
      // the agent's turn is over: the host reads the song once it's saved (a save already going
      // on is waited for, and the song as it is now saved after it)
      if (typeof msg.project === 'string' && store.get().project?.id !== msg.project) {
        // (another song is open: that one is as the host has it, or kept here till it opens again)
        ack(false, { error: 'That song is not open in the studio', reason: 'not-open' });
        return;
      }
      const revision = await saveSoon(0);
      if (revision === null) ack(false, { error: 'The studio could not save the song' });
      else ack(true, { revision });
      return;
    }
    case 'monitor': {
      // Listen, asked from the terminal (holo monitor): this device's, after the master
      if (typeof msg.streaming === 'boolean') {
        if (msg.streaming !== store.get().streamingLevel) toggleStreamingLevel();
        ack(true, { streaming: msg.streaming });
        return;
      }
      if (typeof msg.reference === 'string') {
        const ref = msg.reference;
        if (ref === 'off') setReference(false);
        else if (ref === 'toggle' || ref === '') {
          if (!store.get().referenceOn && !referenceReady()) {
            ack(false, { error: 'No reference: put a released song on an audio track first (holo audio)' });
            return;
          }
          toggleReference();
        } else {
          const lower = ref.toLowerCase();
          const t = referenceCandidates(store.get().project).find(
            (x) => x.id === ref || x.name.toLowerCase() === lower,
          );
          if (!t) {
            ack(false, { error: `No audio track "${ref}" playing a recording to compare with` });
            return;
          }
          setReference(true, t.id);
        }
        ack(true, { reference: store.get().referenceOn ? store.get().reference : null });
        return;
      }
      const mode = String(msg.mode);
      if (!(MONITOR_MODES as readonly string[]).includes(mode)) {
        ack(false, { error: `Listen is one of ${MONITOR_MODES.join(', ')}` });
        return;
      }
      if (store.get().referenceOn) setReference(false);
      setMonitor(mode as MonitorMode);
      ack(true, { mode });
      return;
    }
    case 'transport': {
      if (!(await audioAllowed())) {
        ack(false, { error: `The studio on ${device()} hasn't started its audio yet: click Start the studio there` });
        return;
      }
      const s = store.get();
      const p = s.project;
      switch (msg.action) {
        case 'play':
          if (typeof msg.at === 'number') locate(msg.at);
          if (!s.playing) play(false, typeof msg.at === 'number' ? msg.at : undefined);
          break;
        case 'stop':
          if (s.playing) stop();
          break;
        case 'record':
          void toggleRecord();
          break;
        case 'locate':
          locate(Number(msg.at ?? 0));
          break;
        case 'cycle':
          if (p && typeof msg.start === 'number' && typeof msg.end === 'number') setCycle(msg.start, msg.end);
          break;
        case 'cycleFrom':
          // where Play starts while the cycle is on, on this device (the terminal's and the agent's)
          if (!(CYCLE_FROM as readonly unknown[]).includes(msg.from)) {
            ack(false, { error: `Where Play starts in the cycle is one of ${CYCLE_FROM.join(', ')}` });
            return;
          }
          setCycleFrom(msg.from as CycleFrom);
          break;
      }
      ack(true);
      return;
    }
    case 'open':
      await openProject(String(msg.project));
      ack(true);
      return;
    case 'voice-record': {
      // `holo voice --record`: the bar records a take for the terminal, which splits it there
      const token = String(msg.token ?? '');
      try {
        const take = await recordForTerminal(Number(msg.seconds) || 0, openBar);
        if (!take) {
          ack(false, { error: 'The take was thrown away in the studio' });
          return;
        }
        const res = await fetch(`/api/live/voice/${encodeURIComponent(token)}`, {
          method: 'PUT',
          headers: { 'content-type': 'audio/wav' },
          body: new Blob([encodeWav(take.samples, take.rate)], { type: 'audio/wav' }),
        });
        ack(res.ok, res.ok ? {} : { error: `The take couldn’t be sent (${res.status})` });
      } catch (err) {
        ack(false, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    case 'bounce': {
      // (holo bounce --format: else as this device bounces)
      const r = await bounceSong(false, msg.format === 'flac' || msg.format === 'wav' ? msg.format : undefined);
      ack(r !== null, r ?? { error: 'The bounce failed in the studio' });
      return;
    }
    case 'play-notes': {
      // the AI plays: [delay ms, status, d1, d2] each, on a track (or wherever live MIDI goes)
      const events = (msg.events as number[][]) ?? [];
      const port = String(msg.port ?? 'AI');
      const track = msg.track ? String(msg.track) : null;
      midi.addVirtualPort(port, 'ai');
      const p = store.get().project;
      const target =
        track && p
          ? (p.tracks.find((t) => t.id === track || t.name.toLowerCase() === track.toLowerCase())?.id ?? null)
          : null;
      const start = performance.now();
      for (const [delay = 0, status = 0x90, d1 = 60, d2 = 0] of events) {
        window.setTimeout(() => {
          if (target) {
            engine.live(status, d1, d2, target);
            // (as a note from a keyboard does: its meters move with it)
            wake();
          } else midi.receive(port, [status, d1, d2], start + delay);
        }, delay);
      }
      return;
    }
    case 'midi': {
      const port = String(msg.port ?? 'Network');
      midi.addVirtualPort(port, 'remote');
      const data = msg.data as number[];
      if (Array.isArray(data)) midi.receive(port, data, performance.now());
      return;
    }
    case 'listening':
      listening = Date.now() + Number(msg.ms ?? 0);
      toast('The AI is listening: play something', 'info', Number(msg.ms ?? 4000));
      return;
    case 'plugin-command': {
      const args = msg.args && typeof msg.args === 'object' ? (msg.args as Record<string, unknown>) : {};
      try {
        const result = await pluginCommand(String(msg.key ?? ''), String(msg.op ?? ''), args);
        ack(true, { result });
      } catch (err) {
        ack(false, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    case 'plugin-hosts':
      // the plugin hosts linked to this HO[LO] (HO[LO] Engine --serve on other computers), as they come and go
      hosted.setRemote(Array.isArray(msg.hosts) ? (msg.hosts as { id: string; name: string; windows: boolean }[]) : []);
      return;
    case 'plugin-event':
      // what a plugin host's plugin says: how it's doing, a new state to keep with the song
      if (msg.event && typeof msg.event === 'object') hosted.heardRemote(msg.event as Record<string, unknown>);
      return;
    case 'packs':
      // the host's packs changed (one installed, removed, or brought by a song file, from any device): the
      // library's list again, and what this page holds of a pack that's another install now let go
      library.refreshSoon();
      return;
    case 'freezing': {
      // tracks of the open song being frozen on the host, whoever asked: followed here, as this studio's own
      const jobs = Array.isArray(msg.jobs) ? (msg.jobs as { track?: unknown; id?: unknown }[]) : [];
      if (msg.project === store.get().project?.id)
        for (const j of jobs) if (typeof j.track === 'string' && typeof j.id === 'string') followFreeze(j.track, j.id);
      return;
    }
    case 'binned':
      // the song open here moved to the bin (here, or on another device): an empty one in its place
      await songBinned(String(msg.project), typeof msg.title === 'string' ? msg.title : undefined);
      return;
    case 'saved':
      // saved somewhere else: the agent's changes saved there while this studio was away come in as
      // its job's step; anyone else's open as the song now is (or this studio's own unsaved changes
      // are saved now, on top of the agent's, or asking which version to keep)
      // (its creation's copy of its piece, brought in: one undo step on the song as it is here)
      if (msg.copy === true) await savedCreationsCopy(String(msg.project), Number(msg.revision));
      else await savedElsewhere(String(msg.project), Number(msg.revision));
      return;
    case 'peers': {
      // a session the host hasn't yet seen go (a reload's) would show a device twice
      const seen = new Set<string>();
      const peers = ((msg.peers as { role: string; name: string }[]) ?? []).filter((x) => {
        const key = `${x.role}\n${x.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      store.set({ peers });
      metersWhileRemotes();
      offerRemote(peers);
      // the runner came or went (back after the host restarted, say): Settings › Agent says so
      peersSeen(peers);
      return;
    }
    case 'command':
      try {
        await command(msg);
      } finally {
        answerRemote();
      }
      return;
    case 'scan': {
      store.set({ scanTick: store.get().scanTick + 1 });
      // a scan this studio didn't make (a phone's): offer to review it, once
      const id = String(msg.id ?? '');
      const s = store.get();
      const making = s.scanView !== null && s.scanView.id === null;
      if (id && !seenScans.has(id) && msg.project === s.project?.id && !making && s.scanView?.id !== id) {
        toast('Pages scanned on another device arrived', 'info', 12000, {
          label: 'Review',
          run: () => store.set({ scanView: { id } }),
        });
      }
      seenScans.add(id);
      return;
    }
    case 'agent-capture': {
      // what was just played as the operations that would keep it: whoever asked applies them (the
      // agent in its request's undo step, the command line through the song's ops), so it's theirs to undo
      const made = planCaptured();
      if ('nothing' in made) ack(true, { nothing: made.nothing });
      else {
        forgetPlayed();
        ack(true, { ops: made.plan.ops, notes: made.plan.notes, tracks: made.plan.tracks, regions: made.plan.regions });
      }
      return;
    }
    case 'agent-played': {
      // what was just played here, for the agent: the last `seconds` (a minute at most)
      const seconds = Math.max(0, Math.min(60, Number(msg.seconds) || 0));
      ack(true, { notes: memory.played(seconds, performance.now()) });
      return;
    }
    case 'agent-compare': {
      // before and after: answered once it has started playing
      if (!(await audioAllowed())) {
        ack(false, { error: `The studio on ${device()} hasn't started its audio yet: click Start the studio there` });
        return;
      }
      const r = compareJob(String(msg.job ?? ''), Number(msg.from), Number(msg.to));
      ack(r.ok, r.ok ? {} : { error: r.error });
      return;
    }
    case 'agent-front':
      // a notice is due (agent/push.ts on the host): whether HO[LO] is in view here (a bounce's notice
      // isn't sent to a device that has it in front), and whether you're here (presence.ts: in view and
      // used lately; an agent's reply tells no device while you're at one). A page its browser froze
      // can't answer, so a notice isn't held back by one
      ack(true, { front: document.visibilityState === 'visible', here: atDevice() });
      return;
    case 'agent-status':
    case 'agent-signs':
    case 'agent-seen':
    case 'agent-reset':
    case 'agent-listen':
    case 'agent-settings':
    case 'agent-harness':
    case 'agent-devices':
    case 'agent-thread':
    case 'agent-removed': {
      const r = agentMessage(msg);
      if (r.effects) jobEffects([r.effects]);
      return;
    }
    case 'links':
      // a computer linked, unlinked, connected or gone (Settings › Other devices › Linked music)
      linksChanged();
      break;
    case 'link-asks': {
      // a computer asks to link an experience's music here: an allowed device approves it, in Settings
      const offered = Array.isArray(msg.creations) ? msg.creations.map(String) : [];
      toast(
        `${String(msg.name ?? 'A computer')} wants to share the music of ${titles(offered) || 'an experience'} here`,
        'info',
        20000,
        { label: 'Review', run: () => openSettings('devices') },
      );
      linksChanged();
      break;
    }
    case 'link-engine': {
      // a linked creation pinned to an engine newer than this studio's: its Sends from here would be refused
      const list = Array.isArray(msg.warnings) ? (msg.warnings as { title?: string; commit?: string | null }[]) : [];
      for (const w of list)
        toast(
          `${String(w.title ?? 'A linked experience')} on ${String(msg.name ?? 'a linked computer')} builds with a newer engine than this HO[LO]: Send can't write into it until it's pinned to this release there (holo update-engine --for-studio ${location.origin} --older), or HO[LO] is updated here`,
          'error',
          20000,
        );
      break;
    }
    case 'creation-sent': {
      // a send into a private creation that its runner wrote after the studio was answered (`creation`:
      // its title)
      if (msg.project !== store.get().project?.id) break;
      const into = typeof msg.creation === 'string' ? msg.creation : null;
      if (msg.ok)
        toast(
          `Sent into ${into ?? 'its experience'}${msg.on ? ` on ${String(msg.on)}` : ''} (${String(msg.path ?? '')})${msg.note ? `. ${String(msg.note)}` : ''}`,
          'info',
          8000,
        );
      else if (msg.changed) void sendToCreation();
      else toast(String(msg.error ?? `The send into ${into ?? 'its experience'} failed`), 'error', 10000);
      break;
    }
    case 'piece-removed': {
      // a piece taken out of its creation (`creation`: its title) by its runner or link after the studio
      // was answered (its song may be in the bin by now: every studio hears it)
      const piece = String(msg.piece ?? 'The piece');
      const from = String(msg.creation ?? 'its experience');
      if (msg.ok) toast(pieceRemovedText(msg as unknown as PieceRemoved, piece, from), 'info', 8000);
      else toast(String(msg.error ?? `${piece} couldn’t be taken out of ${from}`), 'error', 10000);
      break;
    }
    case 'render-status': {
      // a creation rendering this song on the host (its result arrives as operations, an undo step)
      const job = msg.job as RenderStatus;
      window.clearInterval(renderTimer);
      if (job.state === 'waiting' || job.state === 'running') {
        // the renderer can be quiet for minutes: the time counts here, between its lines
        const show = () => {
          const secs = Math.round((Date.now() - job.started) / 1000);
          const time = secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`;
          const line = job.lines[job.lines.length - 1]?.trim().slice(0, 80) ?? '';
          store.set({ bouncing: `${job.title} is rendering ${job.piece} (${time})${line ? `: ${line}` : ''}` });
        };
        show();
        renderTimer = window.setInterval(show, 1000);
      } else {
        store.set({ bouncing: null });
        if (job.state === 'failed')
          toast(`${job.title} couldn’t render ${job.piece}: ${job.error ?? ''}`, 'error', 12000);
      }
      return;
    }
    default:
      // another of the agent's requests: answered as its area registered it (agent-studio.ts)
      if (typeof msg.type === 'string' && msg.type.startsWith('agent-')) await answerAgentRequest(msg, ack);
      return;
  }
}

interface RenderStatus {
  title: string;
  piece: string;
  state: string;
  lines: string[];
  error: string | null;
  started: number;
}
let renderTimer = 0;

/**
 * Audio can start without a click here only if this page has been clicked or typed in before (the
 * browser's rule); otherwise a remote's Play waits for someone to press Start the studio.
 */
async function audioAllowed(): Promise<boolean> {
  if (engine.started) return true;
  const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  if (!active?.hasBeenActive) return false;
  await ensureAudio().catch(() => undefined);
  return engine.started;
}

/** A remote's button, fader or pad setting, carried out here as if pressed here. */
async function command(msg: Record<string, unknown>): Promise<void> {
  const s = store.get();
  const p = s.project;
  const from = String(msg.from ?? 'Remote');
  const track = typeof msg.track === 'string' ? msg.track : '';
  const needsAudio = ['play', 'record'].includes(String(msg.action));
  if (needsAudio && !(await audioAllowed())) {
    toast(`${from} pressed ${String(msg.action)}: click Start the studio first`, 'info', 6000);
    return;
  }
  switch (msg.action) {
    case 'play':
      if (!s.playing) play(false);
      return;
    case 'stop':
      stop();
      return;
    case 'record':
      await toggleRecord();
      return;
    case 'capture':
      captureRecent();
      return;
    case 'toStart':
      if (s.playing) stop();
      locate(0);
      return;
    case 'back':
      moveBars(-1);
      return;
    case 'forward':
      moveBars(1);
      return;
    case 'locate':
      locate(Number(msg.tick ?? 0));
      return;
    case 'cycle':
      toggleCycle();
      return;
    case 'cycleRange':
      setCycle(Number(msg.start), Number(msg.end));
      return;
    case 'cycleFrom':
      if ((CYCLE_FROM as readonly unknown[]).includes(msg.from)) setCycleFrom(msg.from as CycleFrom);
      return;
    case 'metronome':
      toggleMetronome();
      return;
    case 'countIn':
      store.set({ countIn: Math.max(0, Math.min(2, Number(msg.bars ?? 0))) });
      return;
    case 'undo':
      undo();
      return;
    case 'redo':
      redo();
      return;
    case 'save':
      void saveNow();
      return;
    case 'select':
      if (p?.tracks.some((t) => t.id === track)) selectTrack(track);
      return;
    case 'arm': {
      // (an inactive track's buttons do nothing until it's on again; a frozen one isn't armed: it plays its render)
      const t = p?.tracks.find((x) => x.id === track);
      if (t && p && !t.inactive && (t.armed || playsLive(p, t))) updateTrack(t.id, { armed: !t.armed }, 'Arm');
      return;
    }
    case 'mute':
    case 'solo': {
      const t = p?.tracks.find((x) => x.id === track);
      if (t && !t.inactive)
        updateChannel(t.id, { [msg.action]: !t.channel[msg.action] }, msg.action === 'mute' ? 'Mute' : 'Solo');
      return;
    }
    case 'automation':
      remoteAutomation(track, msg.mode);
      return;
    case 'channel':
      remoteChannel(msg);
      return;
    case 'marker': {
      if (!p) return;
      const tick = Math.max(0, Math.round(engine.positionTick()));
      const name =
        typeof msg.name === 'string' && msg.name.trim()
          ? msg.name.trim().slice(0, 40)
          : `Marker ${p.markers.length + 1}`;
      const markers = [...p.markers.filter((m) => m.tick !== tick), { id: newId('mrk'), tick, name }].sort(
        (a, b) => a.tick - b.tick,
      );
      apply([{ op: 'setProject', patch: { markers } }], `${from}: Marker`);
      return;
    }
  }
}

/** Levels for remotes, a dozen times a second, while any is connected. */
let metersTimer = 0;
function metersWhileRemotes(): void {
  const remotes = store.get().peers.some((x) => x.role === 'remote');
  if (remotes && !metersTimer) {
    metersTimer = window.setInterval(() => {
      const p = store.get().project;
      if (!p || !engine.started) return;
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      const reading: [number, number, number] = [0, 0, 0];
      const levels = [...p.tracks.map((t) => t.id), 'master'].map((id) => {
        const [l, r] = engine.shownMeterInto(id, reading);
        return [id, r3(l), r3(r)];
      });
      send({ type: 'meters', levels });
    }, 80);
  } else if (!remotes && metersTimer) {
    window.clearInterval(metersTimer);
    metersTimer = 0;
  }
}

/**
 * Another studio open while this one is on a phone or tablet: its name, else null. Each studio runs
 * its own transport, so Play here wouldn't move that one; HO[LO] Remote is the way to drive it.
 */
export function otherStudioToDrive(peers: { role: string; name: string }[]): string | null {
  if (deviceKind() === 'computer') return null;
  const me = device();
  return peers.find((p) => p.role === 'editor' && p.name !== me)?.name ?? null;
}

/**
 * Said once a visit, when another studio turns up after this one has started (before then the
 * Start the studio card says it).
 */
let remoteOffered = false;
function offerRemote(peers: { role: string; name: string }[]): void {
  if (remoteOffered || !store.get().audioReady) return;
  const other = otherStudioToDrive(peers);
  if (!other) return;
  remoteOffered = true;
  try {
    if (sessionStorage.getItem('holo:remote-offered')) return;
    sessionStorage.setItem('holo:remote-offered', '1');
  } catch {
    // (no storage: said once for this page)
  }
  toast(
    `HO[LO] is also open on ${other}. Play here runs this ${deviceKind()}'s own studio; to control that one, use HO[LO] Remote.`,
    'info',
    12_000,
    { label: 'Open Remote', run: () => location.assign('/remote') },
  );
}

/**
 * Tell the host the user undid or redid a step, or made one of their own while this device's request
 * runs (the agent hears of it before its next reply).
 */
export function reportHistory(action: 'undo' | 'redo' | 'step', label: string, job?: string): void {
  send({ type: 'history', action, label, job });
}

/** This device's jobs: their changes merge into one step while they run, and the step takes its name after. */
function jobEffects(effects: JobEffect[]): void {
  for (const fx of effects) {
    setJobRunning(fx.job, fx.running);
    if (fx.label) relabelJob(fx.job, fx.label);
    // they asked to see something: the studio goes there as the reply arrives (behind the bar, if it's open)
    if (fx.go) goTo(fx.go);
  }
}

/** Who this studio is: each hello carries the agent's token too, or the host takes it as no longer allowed. */
function hello(): void {
  send({ type: 'hello', role: 'editor', name: device(), ...helloFields() });
  sendPlugins(true);
}

/**
 * This computer's installed plugins, as its HO[LO] Engine has them: told to the host (and again
 * whenever they change), so the agent and holo reach them through this studio.
 */
let pluginsSaid = '';
function sendPlugins(again = false): void {
  const h = hosted.snapshot();
  const plugins = h.host
    ? {
        host: h.host,
        windows: h.windows,
        plugins: h.catalog.map((c) => ({
          format: c.format,
          uid: c.uid,
          name: c.name,
          vendor: c.vendor,
          version: c.version,
          kind: c.kind,
          ...(c.category ? { category: c.category } : {}),
        })),
      }
    : null;
  const text = JSON.stringify(plugins);
  if (text === pluginsSaid && !again) return;
  pluginsSaid = text;
  send({ type: 'plugins', plugins });
}
hosted.subscribe(() => sendPlugins());
hosted.sendLive = (msg) => send(msg);

/** One thing asked of one of the song's installed plugins (the agent's, holo's): done by HO[LO] Engine here. */
async function pluginCommand(key: string, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const p = store.get().project;
  const found = p ? hostedPlugins(p).find((h) => h.key === key) : undefined;
  if (!p || !found) throw new Error('No such installed plugin in the open song');
  if (!hosted.plays(found.hosted))
    throw new Error(`${found.hosted.plugin.name} plays on ${found.hosted.hostName || 'another computer'}, not here`);
  if (op === 'status') {
    const s = hosted.status(key);
    return {
      status: s?.status ?? 'loading',
      ...(s?.error ? { error: s.error } : {}),
      latency: s?.latency ?? 0,
      window: s?.window ?? false,
    };
  }
  if (op === 'open') {
    const owner =
      p.tracks.find((t) => t.id === found.owner)?.name ??
      p.buses.find((b) => b.id === found.owner)?.name ??
      'Stereo Out';
    return hosted.openWindow(key, `${owner} · ${found.hosted.plugin.name}`);
  }
  return hosted.ask(key, op as HostedOp, args);
}

// the token came or went (paired, approved, removed): the host hears at once
onTokenChange(hello);

/** Rename this device (the others see it at once). */
export function renameDevice(name: string): void {
  store.set({ deviceName: name.trim().slice(0, 40) });
  hello();
}

/** Send MIDI to the studios open on other devices (they hear it as a network device). */
export function sendMidi(data: number[]): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  send({ type: 'midi', data, sent: Date.now() });
  return true;
}

/** Other studios open right now (on other devices). */
export function otherStudios(): number {
  return Math.max(0, store.get().peers.filter((p) => p.role === 'editor').length - 1);
}

let retryTimer = 0;

/** Try the host again now (it answered something else, or the device came back online). */
export function reconnectSoon(): void {
  // only a studio connects (HO[LO] Remote has its own channel)
  if (socket || !enabled) return;
  window.clearTimeout(retryTimer);
  retry = 1000;
  connectLive();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', reconnectSoon);
  document.addEventListener('visibilitychange', () => {
    // (remotes hear at once that this studio's reports may slow down, or that they're back)
    report();
    if (document.visibilityState === 'visible') reconnectSoon();
  });
}

let enabled = false;

/**
 * The studio the server handed out when this page loaded. A host that updates itself (tools/update.mjs)
 * comes back with another: this page's code would then talk to a newer server, so it asks for a reload.
 */
let loadedBuild: string | null | undefined;
let updateSaid = false;
async function checkBuild(): Promise<void> {
  try {
    const { build } = (await (await fetch('/api/health', { cache: 'no-store' })).json()) as { build?: string | null };
    if (loadedBuild === undefined) loadedBuild = build ?? null;
    else if (build && loadedBuild && build !== loadedBuild && !updateSaid) {
      updateSaid = true;
      toast(
        'HO[LO] was updated on its host: reload this page (your song is saved) to use the new version.',
        'info',
        60_000,
      );
    }
  } catch {
    // the host is away: asked again when it's back
  }
}

/** Whether the socket has been open before (one opening again is a reconnect). */
let wasOnline = false;

export function connectLive(): void {
  enabled = true;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/live`);
  socket = ws;
  ws.onopen = () => {
    retry = 1000;
    lastSent = '';
    store.set({ connection: 'online' });
    void checkBuild();
    hello();
    report();
    // back after a while away (a phone in the background, the host restarted): the packs may have
    // changed meanwhile, and the server's word of it went to no one
    if (wasOnline) library.refreshSoon();
    wasOnline = true;
    // how the agent stands now (turned on or off, this device let go, the host restarted, while away)
    void catchUp().then(jobEffects);
  };
  ws.onmessage = (e) => {
    try {
      void onMessage(JSON.parse(String(e.data)) as Record<string, unknown>);
    } catch {
      // not for us
    }
  };
  ws.onclose = () => {
    socket = null;
    store.set({ connection: 'offline' });
    window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(connectLive, retry);
    retry = Math.min(4000, retry * 2);
  };
  if (!stateTimer) stateTimer = window.setInterval(report, 250);
}

// another song opened: the host hears at once, not at the next report (a request of the agent's at
// work on the one that was left saves its changes on the host from then on)
let reportedSong: string | null = null;
store.subscribe(() => {
  const now = store.get().project?.id ?? null;
  if (now === reportedSong) return;
  reportedSong = now;
  // (what was played over the song that was open isn't this one's to capture)
  forgetPlayed();
  report();
});

// the transport starting or stopping ends a phrase (Capture keeps the last one played in one go)
let wasPlaying = false;
store.subscribe(() => {
  const playing = store.get().playing;
  if (playing === wasPlaying) return;
  wasPlaying = playing;
  captured.mark(playing ? 'play' : 'stop', performance.now());
});

/** The last minute of what was played here, every port: the agent may ask for it after the fact. */
const memory = new PlayedMemory();

// what's played goes to the host while the command line listens, or the agent's job does (only then)
midi.onEvent((e) => {
  const s = store.get();
  const tick = s.playing ? Math.round(engine.heardTick(e.time, e.frame) ?? 0) : null;
  memory.add({ at: e.time, status: e.status, d1: e.d1, d2: e.d2, port: e.port, tick });
  // for Capture: the same message with the tracks that sounded it and where the song was as played
  // (while it records, the recorder has it)
  // (a note played into a frozen track isn't heard: said once)
  if ((e.status & 0xf0) === 0x90 && e.d2 > 0 && s.project) {
    const sel = s.project.tracks.find((t) => t.id === s.selectedTrack);
    const reaches =
      sel &&
      (sel.input.port === '*' || sel.input.port === e.port) &&
      (sel.input.channel === 0 || sel.input.channel === (e.status & 0x0f) + 1);
    if (reaches && sel.frozen && !heardBy(s.project, s.selectedTrack, e.port, (e.status & 0x0f) + 1).length)
      hintFrozen(sel.id);
  }
  if (!s.recording) {
    captured.add({
      at: e.time,
      ...(e.frame !== undefined && e.frame >= 0 ? { fine: (e.frame / engine.sampleRate) * 1000 } : {}),
      status: e.status,
      d1: e.d1,
      d2: e.d2,
      port: e.port,
      tracks: heardBy(s.project, s.selectedTrack, e.port, (e.status & 0x0f) + 1),
      tick: s.playing ? engine.heardPlayedTick(e.time, e.frame) : null,
    });
    if (captured.ready !== s.captureReady) store.set({ captureReady: captured.ready });
  }
  const agentListens = agent.get().listening !== null;
  if (Date.now() > listening && !agentListens) return;
  // notes from other devices: for the command line, the host counts those it relayed itself; the agent
  // hears only what this studio reports, so they come from here
  if (!agentListens && midi.ports.some((p) => p.name === e.port && p.source === 'remote')) return;
  played.push({ tick, status: e.status, d1: e.d1, d2: e.d2, port: e.port });
  queueMicrotask(() => {
    if (!played.length) return;
    send({ type: 'played', events: played.splice(0) });
  });
});
