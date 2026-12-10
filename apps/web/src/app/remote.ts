/**
 * HO[LO] Remote's side of the live channel: a phone (or a tablet) by the instruments that shows the
 * studio open on another device and drives it. It never starts audio of its own: the studio reports
 * what it's doing when it changes (a few times a second while it plays) and its levels a dozen times a
 * second, and the remote's buttons, faders and pads go back to it as commands and MIDI.
 */
import type { Instrument, MeterPoint, MiddleC, TempoPoint } from '@holo/session';
import { useSyncExternalStore } from 'react';
import { wake } from '../ui/frame.ts';

export interface StudioTrack {
  id: string;
  name: string;
  color: string;
  kind: 'instrument' | 'audio';
  sub: string;
  /** What it plays (the remote's pads follow it; a studio before this didn't say). */
  instrument?: Instrument;
  armed: boolean;
  mute: boolean;
  solo: boolean;
  volume: number;
  pan: number;
}

export interface StudioState {
  project: string | null;
  title: string | null;
  playing: boolean;
  recording: boolean;
  tick: number;
  position: string;
  bpm: number;
  selection: { track: string | null };
  cycle: { on: boolean; start: number; end: number };
  middleC: MiddleC;
  device: string;
  audio: boolean;
  seconds: number;
  sig: string;
  key: string | null;
  metronome: boolean;
  countIn: number;
  canUndo: boolean;
  canRedo: boolean;
  saveState: string;
  markers: { tick: number; name: string; at: string }[];
  tracks: StudioTrack[];
  master: { volume: number } | null;
  tempo?: TempoPoint[];
  meter?: MeterPoint[];
  /** Its tab is hidden, so its browser slows its reports (a studio before this didn't say). */
  hidden: boolean;
}

export interface StudioEntry {
  name: string;
  state: StudioState;
  /** When it last reported (this device's clock). */
  at: number;
  /**
   * The host's clock when that report was made. The host repeats a studio's last report to a remote
   * that says hello (on connecting, and when checking the socket is alive): the same value again is
   * that repeat, not news from the studio.
   */
  updated?: number;
}

export interface RemoteState {
  connection: 'connecting' | 'online' | 'offline';
  /** Every open studio by its device's name, with when it last reported. */
  studios: Record<string, StudioEntry>;
  /** The studio this remote drives (null: the most recently active). */
  chosen: string | null;
  /**
   * Whole seconds since the driven studio was last heard from, once that silence means something
   * (it was playing, or its audio was running, so it should be heard from steadily); null while it
   * is in touch, or quiet because it has nothing to report.
   */
  stale: number | null;
  notice: { text: string; at: number } | null;
}

/** After this long without a word from a studio that should be talking, what's shown is stale. */
export const STALE_MS = 2000;

/**
 * The same for a studio whose tab is hidden. Its browser slows its timers, after a few minutes to once
 * a minute, so its reports and levels may come that seldom: only a longer silence means it's gone. (It
 * answers a command at once, timers or not, so one it doesn't answer within STALE_MS still shows.)
 */
export const HIDDEN_STALE_MS = 75_000;

let state: RemoteState = {
  connection: 'connecting',
  studios: {},
  chosen: (() => {
    try {
      return localStorage.getItem('holo:remote-studio');
    } catch {
      return null;
    }
  })(),
  stale: null,
  notice: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<RemoteState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export const remote = {
  get: () => state,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useRemote<T>(pick: (s: RemoteState) => T): T {
  return useSyncExternalStore(remote.subscribe, () => pick(state));
}

/**
 * When each studio was last heard from at all, by name: a state report or its levels, which keep
 * coming while its audio runs. Kept out of React: the levels arrive a dozen times a second.
 */
const heard = new Map<string, number>();

/** When each studio was sent a command it hasn't answered yet (the first of them), by name. */
const asked = new Map<string, number>();

/** A studio has been heard from: anything it was asked has been answered. */
function heardFrom(name: string, now: number): void {
  heard.set(name, now);
  asked.delete(name);
}

/** High-frequency playback position per studio, kept out of React so playback ticks never re-render tabs. */
export interface RemotePlayhead {
  tick: number;
  position: string;
  seconds: number;
  at: number;
}
const playheads = new Map<string, RemotePlayhead>();

/** Latest playhead for the given studio (or the active studio when omitted), read by frame callbacks. */
export function remotePlayhead(name?: string): RemotePlayhead | null {
  const id = name ?? activeStudio()?.name;
  return id ? (playheads.get(id) ?? null) : null;
}

function updatePlayhead(name: string, s: StudioState, at: number): void {
  const prev = playheads.get(name);
  if (prev) {
    prev.tick = s.tick;
    prev.position = s.position;
    prev.seconds = s.seconds;
    prev.at = at;
  } else {
    playheads.set(name, { tick: s.tick, position: s.position, seconds: s.seconds, at });
  }
}

/** A studio is gone. */
function forget(name: string): void {
  heard.delete(name);
  asked.delete(name);
  playheads.delete(name);
}

/** How long ago the studio was heard from (its last report, when it has sent no levels since). */
export function silence(entry: StudioEntry, now = Date.now()): number {
  return now - Math.max(entry.at, heard.get(entry.name) ?? 0);
}

/**
 * Whether a studio is out of touch, from what it last said, how long it has been quiet (ms), and how
 * long it has had a command it hasn't answered (ms; null: none). A studio reports only what changes,
 * so an idle one is rightly silent, but one that was playing reports its position steadily and one
 * with its audio running sends levels steadily. Hidden, it may be quiet for up to a minute (see
 * HIDDEN_STALE_MS), but it answers every command at once.
 */
export function outOfTouch(s: StudioState, quiet: number, unanswered: number | null): boolean {
  const talking = s.playing || (s.audio && s.project !== null);
  if (!s.hidden) return talking && quiet > STALE_MS;
  return (unanswered !== null && unanswered > STALE_MS) || (talking && quiet > HIDDEN_STALE_MS);
}

/** Whether the studio has gone quiet for longer than it could while in touch (see outOfTouch). */
export function isStale(entry: StudioEntry, now = Date.now()): boolean {
  const sent = asked.get(entry.name);
  return outOfTouch(entry.state, silence(entry, now), sent === undefined ? null : now - sent);
}

/** The studio being driven: the chosen one if it's open, else the one heard from last. */
export function activeStudio(s: RemoteState = state): StudioEntry | null {
  const chosen = s.chosen ? s.studios[s.chosen] : undefined;
  if (chosen) return chosen;
  let best: StudioEntry | null = null;
  for (const e of Object.values(s.studios)) if (!best || silence(e) < silence(best)) best = e;
  return best;
}

export function chooseStudio(name: string | null): void {
  try {
    if (name) localStorage.setItem('holo:remote-studio', name);
    else localStorage.removeItem('holo:remote-studio');
  } catch {
    // remembered for this visit only
  }
  set({ chosen: name });
}

/** Levels by track id (and "master"): read every frame, so kept out of React. */
export const levels = new Map<string, [number, number]>();

let socket: WebSocket | null = null;
let retry = 1000;
let retryTimer = 0;
let myName = 'Remote';
let started = false;

function send(msg: unknown): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(msg));
  return true;
}

/** A button, fader or setting, for the studio to carry out. */
export function command(action: string, args: Record<string, unknown> = {}): void {
  const studio = activeStudio();
  if (!send({ type: 'command', action, studio: studio?.name ?? null, ...args })) {
    notify('Not connected to HO[LO]. Trying again…');
    return;
  }
  if (studio && !asked.has(studio.name)) asked.set(studio.name, Date.now());
  // a studio that should be talking but isn't: make sure the socket itself is still alive
  if (studio && isStale(studio)) probe();
}

/**
 * Show a change at once, before the studio confirms it (its next report, a fraction of a second
 * later, replaces this either way).
 */
export function optimistic(change: (s: StudioState) => StudioState): void {
  const active = activeStudio();
  if (!active) return;
  set({ studios: { ...state.studios, [active.name]: { ...active, state: change(active.state) } } });
}

/** Notes from the keyboard and pads: the studio hears them as a MIDI device named after this remote. */
export function sendMidi(data: number[]): void {
  send({ type: 'midi', data, sent: Date.now() });
}

export function notify(text: string): void {
  set({ notice: { text, at: Date.now() } });
}

/** A studio's report with every field there (a studio on an older version leaves some out). */
function complete(raw: unknown): StudioState {
  const s = (raw ?? {}) as Partial<StudioState>;
  return {
    project: s.project ?? null,
    title: s.title ?? null,
    playing: s.playing === true,
    recording: s.recording === true,
    tick: typeof s.tick === 'number' ? s.tick : 0,
    position: s.position ?? '',
    bpm: typeof s.bpm === 'number' ? s.bpm : 120,
    selection: { track: s.selection?.track ?? null },
    cycle: s.cycle ?? { on: false, start: 0, end: 0 },
    middleC: s.middleC ?? 'C3',
    device: s.device ?? '',
    audio: s.audio !== false,
    seconds: s.seconds ?? 0,
    sig: s.sig ?? '4/4',
    key: s.key ?? null,
    metronome: s.metronome === true,
    countIn: s.countIn ?? 0,
    canUndo: s.canUndo === true,
    canRedo: s.canRedo === true,
    saveState: s.saveState ?? 'saved',
    markers: Array.isArray(s.markers) ? s.markers : [],
    tracks: Array.isArray(s.tracks) ? s.tracks : [],
    master: s.master ?? null,
    tempo: Array.isArray(s.tempo) ? s.tempo : [],
    meter: Array.isArray(s.meter) ? s.meter : [],
    hidden: s.hidden === true,
  };
}

function sameRecord(a: Record<string, number> | undefined, b: Record<string, number> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as string;
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function sameInstrument(a: Instrument | undefined, b: Instrument | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  switch (a.type) {
    case 'sampler':
      return b.type === 'sampler' && a.pack === b.pack && a.name === b.name && sameRecord(a.params, b.params);
    case 'synth':
      return b.type === 'synth' && a.preset === b.preset && sameRecord(a.params, b.params);
    case 'performance':
      return b.type === 'performance' && a.pack === b.pack && a.name === b.name;
    case 'glass':
      return b.type === 'glass' && a.line === b.line && sameRecord(a.options, b.options);
    case 'none':
      return true;
  }
}

/** True when every field except the high-frequency playhead (tick, position, seconds) is identical. */
function sameNonPlayhead(a: StudioState, b: StudioState): boolean {
  if (
    a.project !== b.project ||
    a.title !== b.title ||
    a.playing !== b.playing ||
    a.recording !== b.recording ||
    a.bpm !== b.bpm ||
    a.selection.track !== b.selection.track ||
    a.cycle.on !== b.cycle.on ||
    a.cycle.start !== b.cycle.start ||
    a.cycle.end !== b.cycle.end ||
    a.middleC !== b.middleC ||
    a.device !== b.device ||
    a.audio !== b.audio ||
    a.sig !== b.sig ||
    a.key !== b.key ||
    a.metronome !== b.metronome ||
    a.countIn !== b.countIn ||
    a.canUndo !== b.canUndo ||
    a.canRedo !== b.canRedo ||
    a.saveState !== b.saveState ||
    a.hidden !== b.hidden ||
    (a.master?.volume ?? null) !== (b.master?.volume ?? null)
  )
    return false;
  if (a.markers.length !== b.markers.length) return false;
  for (let i = 0; i < a.markers.length; i++) {
    const x = a.markers[i];
    const y = b.markers[i];
    if (!x || !y || x.tick !== y.tick || x.name !== y.name || x.at !== y.at) return false;
  }
  const at = a.tempo ?? [];
  const bt = b.tempo ?? [];
  if (at.length !== bt.length) return false;
  for (let i = 0; i < at.length; i++) {
    const x = at[i];
    const y = bt[i];
    if (!x || !y || x.tick !== y.tick || x.bpm !== y.bpm) return false;
  }
  const am = a.meter ?? [];
  const bm = b.meter ?? [];
  if (am.length !== bm.length) return false;
  for (let i = 0; i < am.length; i++) {
    const x = am[i];
    const y = bm[i];
    if (!x || !y || x.tick !== y.tick || x.num !== y.num || x.den !== y.den) return false;
  }
  if (a.tracks.length !== b.tracks.length) return false;
  for (let i = 0; i < a.tracks.length; i++) {
    const x = a.tracks[i];
    const y = b.tracks[i];
    if (
      !x ||
      !y ||
      x.id !== y.id ||
      x.name !== y.name ||
      x.color !== y.color ||
      x.kind !== y.kind ||
      x.sub !== y.sub ||
      x.armed !== y.armed ||
      x.mute !== y.mute ||
      x.solo !== y.solo ||
      x.volume !== y.volume ||
      x.pan !== y.pan ||
      !sameInstrument(x.instrument, y.instrument)
    )
      return false;
  }
  return true;
}

/** Process one incoming host message on the remote channel (exported for tests). */
export function handleRemoteMessage(msg: Record<string, unknown>): void {
  onMessage(msg);
}

function onMessage(msg: Record<string, unknown>): void {
  switch (msg.type) {
    case 'studio': {
      const name = String(msg.name);
      const updated = (msg.state as { updated?: unknown } | null)?.updated;
      const known = state.studios[name];
      if (known && typeof updated === 'number' && known.updated === updated) return;
      const now = Date.now();
      const prevActive = known && state.chosen === null ? activeStudio(state)?.name : null;
      heardFrom(name, now);
      const nextState = complete(msg.state);
      updatePlayhead(name, nextState, now);
      if (known && sameNonPlayhead(known.state, nextState) && (prevActive === null || prevActive === name)) {
        // Playhead-only update during playback: mutate in-place for RemoteLcd's useFrame without re-rendering React tabs.
        known.state.tick = nextState.tick;
        known.state.position = nextState.position;
        known.state.seconds = nextState.seconds;
        known.at = now;
        if (typeof updated === 'number') known.updated = updated;
        wake();
        return;
      }
      const entry: StudioEntry = { name, state: nextState, at: now };
      if (typeof updated === 'number') entry.updated = updated;
      set({ studios: { ...state.studios, [name]: entry } });
      return;
    }
    case 'studio-gone': {
      const name = String(msg.name);
      forget(name);
      const { [name]: _gone, ...rest } = state.studios;
      set({ studios: rest });
      return;
    }
    case 'peers': {
      // the host's own list of who is connected: a studio kept through a dropped connection that
      // closed meanwhile is not coming back
      if (!Array.isArray(msg.peers)) return;
      const open = new Set<string>();
      for (const p of msg.peers as { role?: string; name?: string }[])
        if (p.role === 'editor' && p.name) open.add(p.name);
      const studios: Record<string, StudioEntry> = {};
      let dropped = false;
      for (const [name, e] of Object.entries(state.studios)) {
        if (open.has(name)) studios[name] = e;
        else {
          forget(name);
          dropped = true;
        }
      }
      if (dropped) set({ studios });
      return;
    }
    case 'meters': {
      heardFrom(String(msg.name), Date.now());
      const active = activeStudio();
      if (!active || active.name !== msg.name || !Array.isArray(msg.levels)) return;
      let anySound = false;
      for (const [id, l, r] of msg.levels as [string, number, number][]) {
        const pair = levels.get(id);
        if (pair) {
          pair[0] = l;
          pair[1] = r;
        } else {
          levels.set(id, [l, r]);
        }
        if (l > 0 || r > 0) anySound = true;
      }
      if (anySound) wake();
      return;
    }
    case 'notice':
      notify(String(msg.text ?? ''));
      return;
  }
}

/**
 * Whether the socket is really alive: a connection that died while the phone slept, or on a network
 * that dropped quietly, still says it is open, and everything sent into it is lost. The host answers
 * a hello straight away (with who is connected, then every open studio, so the display catches up as
 * well); if nothing at all arrives for a moment, the socket is closed so the usual retry runs.
 */
let probeTimer = 0;
function probe(): void {
  if (probeTimer || socket?.readyState !== WebSocket.OPEN) return;
  const ws = socket;
  probeTimer = window.setTimeout(() => {
    probeTimer = 0;
    if (socket !== ws) return;
    retry = 1000;
    ws.close();
  }, 1500);
  send({ type: 'hello', role: 'remote', name: myName });
}

function heardFromHost(): void {
  if (!probeTimer) return;
  window.clearTimeout(probeTimer);
  probeTimer = 0;
}

/**
 * Twice a second: whether the driven studio has gone quiet while it should be talking. Published only
 * as the whole seconds change, so a studio in touch costs nothing; the first silence also checks the
 * socket, which is the usual reason.
 */
let watchTimer = 0;
function watch(): void {
  const active = activeStudio();
  const stale = active && isStale(active) ? Math.floor(silence(active) / 1000) : null;
  if (stale !== null && state.stale === null && state.connection === 'online') probe();
  if (stale !== state.stale) set({ stale });
}

export function connectRemote(name: string): void {
  myName = name;
  started = true;
  if (!watchTimer) watchTimer = window.setInterval(watch, 500);
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/live`);
  socket = ws;
  ws.onopen = () => {
    retry = 1000;
    set({ connection: 'online' });
    send({ type: 'hello', role: 'remote', name: myName });
  };
  ws.onmessage = (e) => {
    heardFromHost();
    try {
      onMessage(JSON.parse(String(e.data)) as Record<string, unknown>);
    } catch {
      // not for us
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    heardFromHost();
    // the studios stay as last seen (shown as out of touch) rather than the display going blank
    // for every reconnection; the host says who is still there once we are back
    set({ connection: 'offline' });
    window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(() => connectRemote(myName), retry);
    retry = Math.min(4000, retry * 2);
  };
}

if (typeof window !== 'undefined') {
  const again = () => {
    if (!started) return;
    // a socket that looks open may have died while the phone slept: ask the host, and reconnect
    // if it doesn't answer
    if (socket) {
      probe();
      return;
    }
    window.clearTimeout(retryTimer);
    retry = 1000;
    connectRemote(myName);
  };
  window.addEventListener('online', again);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') again();
  });
}
