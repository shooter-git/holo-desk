/**
 * Recording automation: a hand on a track's control as the song plays writes the move into its lane.
 *
 * A lane's mode says how (Touch, Latch, Write; Read and Off don't record), and a setting with no lane
 * yet takes the track's (its A button). A pass starts at a control's first move while the song plays
 * (Write: at Play, for every lane), and HO[LO] Engine is told the hand has the control (`touch`), so
 * the hand is heard over the lane. Each move is noted against the song position heard then (the
 * output's latency taken off, so the move lands where it was heard). When the hand lets go (Touch) or
 * the song stops (Latch, Write, and a switch such as Mute), the points are thinned and written over
 * their stretch of the lane (packages/agent/src/edits/automation.ts), the settings themselves go back
 * to where they were, and the whole pass is one undo step.
 *
 * The moves come through the gestures (actions.ts), so the Mixer, the track headers, the plugin
 * windows, HO[LO] Remote and mapped MIDI controls all record the same way. A Performance track's
 * dynamics have no control of their own: the mod wheel is theirs (recordDynamics).
 */
import { GLIDE_SECONDS, writePass } from '@holo/agent/edits';
import {
  type AutomationMode,
  type AutomationTarget,
  applyOps,
  automationAt,
  automationModeName,
  automationTargets,
  type Channel,
  DYNAMICS,
  findLane,
  hasDynamics,
  hostedPlugins,
  laneChannel,
  laneRecords,
  type Op,
  type Project,
  pluginDef,
  secondsToTick,
  type Track,
  tickToSeconds,
  trackLane,
  trackLanes,
} from '@holo/session';
import { useSyncExternalStore } from 'react';
import { engine } from '../audio/engine.ts';
import { store, toast } from './store.ts';

type Recording = 'touch' | 'latch' | 'write';
/** A track's mode, as its A button shows it. */
export type TrackMode = 'read' | Recording;
export const TRACK_MODES: readonly TrackMode[] = ['read', 'touch', 'latch', 'write'];

/** A rest longer than this between two moves is held in the lane, not drawn as a slope across it (ms). */
const REST_MS = 250;
/** At most a point this often (ms). */
const EVERY_MS = 10;

interface Take {
  track: string;
  param: string;
  mode: Recording;
  /** The setting's value before the pass: where it goes back to when the pass is written. */
  before: number;
  /** [tick, value] as heard, a run of them each time through (a cycle comes round: another). */
  runs: [number, number][][];
  /** The value the hand has it at now. */
  value: number;
  /** A hand has it now (a gesture under way); let go, a Touch take is written, a Latch one holds. */
  held: boolean;
  /** A switch (Mute): pressed, it holds to Stop whatever the mode. */
  latched: boolean;
  /** performance.now() of the last point. */
  at: number;
  /** An installed plugin's parameter: its name, for the lane (the song names the ones it has lanes for). */
  name?: string;
}

const takes = new Map<string, Take>();
/** Tracks with no lanes yet, in Touch, Latch or Write: by song and track. */
const pending = new Map<string, Recording>();
/** Songs whose Write was agreed to on this device (asked once per song). */
const WRITE_ASKED = 'holo:write-asked';

// ---- what the screen follows ----

let version = 0;
const listeners = new Set<() => void>();
function told(): void {
  version++;
  for (const l of listeners) l();
}
function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const keyOf = (track: string, param: string) => `${track}|${param}`;

/** Whether a control is being recorded now (its red ring). */
export function isRecording(track: string, param: string): boolean {
  return takes.has(keyOf(track, param));
}

export function useRecording(track: string | undefined, param: string): boolean {
  return useSyncExternalStore(subscribe, () => (track ? isRecording(track, param) : false));
}

/** Changes as the modes and the passes do (for a track's A button). */
export function useAutoVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

// ---- modes ----

const pendingKey = (p: Project, track: string) => `${p.id}|${track}`;

/**
 * A track's mode, as its A button shows it: the strongest its lanes are in (Write, then Latch, then
 * Touch), Read where they all read (or are off), and where it has no lanes the one chosen for it.
 */
export function trackMode(p: Project, track: Track): TrackMode {
  const lanes = trackLanes(track).filter((l) => l.mode !== 'off');
  if (!lanes.length) return pending.get(pendingKey(p, track.id)) ?? 'read';
  for (const m of ['write', 'latch', 'touch'] as const) if (lanes.some((l) => l.mode === m)) return m;
  return 'read';
}

/** How a setting of a track records: its lane's mode, or with no lane the track's. */
export function paramMode(p: Project, track: Track, param: string): AutomationMode {
  const lane = trackLane(track, param);
  return lane ? lane.mode : trackMode(p, track);
}

const asked = (song: string): boolean => {
  try {
    return (JSON.parse(localStorage.getItem(WRITE_ASKED) ?? '[]') as string[]).includes(song);
  } catch {
    return false;
  }
};
const agree = (song: string): void => {
  try {
    const was = JSON.parse(localStorage.getItem(WRITE_ASKED) ?? '[]') as string[];
    localStorage.setItem(WRITE_ASKED, JSON.stringify([...was.filter((x) => x !== song), song].slice(-200)));
  } catch {
    // (a private window may refuse storage: it asks again next time)
  }
};

/**
 * A track to a mode (its A button, its menu, HO[LO] Remote): every lane it has that isn't off, one
 * undo step; with no lanes, the mode its first recording's lanes take. Write is asked once per song.
 */
export function setTrackMode(
  trackId: string,
  mode: TrackMode,
  apply: (ops: Op[], label: string) => unknown,
  confirmed = false,
): void {
  const p = store.get().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  if (!p || !track) return;
  if (mode === 'write' && !confirmed && !asked(p.id)) {
    toast(
      `Write records every control of ${track.name} from Play to Stop, over what its lanes had there.`,
      'info',
      9000,
      {
        label: 'Write',
        run: () => {
          agree(p.id);
          setTrackMode(trackId, mode, apply, true);
        },
      },
    );
    return;
  }
  if (mode === 'write') agree(p.id);
  const key = pendingKey(p, trackId);
  if (mode === 'read') pending.delete(key);
  else pending.set(key, mode);
  const lanes = trackLanes(track).filter((l) => l.mode !== 'off' && l.mode !== mode);
  if (lanes.length)
    apply(
      lanes.map((l) => ({ op: 'setAutomation', target: trackId, param: l.param, points: l.points, mode })),
      `Automation: ${automationModeName(mode)}`,
    );
  told();
}

/** The next mode a track's A button goes to: Read, Touch, Latch, Write, and round. */
export const nextMode = (m: TrackMode): TrackMode =>
  TRACK_MODES[(TRACK_MODES.indexOf(m) + 1) % TRACK_MODES.length] as TrackMode;

/**
 * Where a press of a track's A button goes in a song: the next mode, except Write before it's agreed
 * to in that song, which the press goes round past to Read (a question can't hold the button on Latch).
 */
export const pressedMode = (song: string, m: TrackMode): TrackMode => {
  const next = nextMode(m);
  return next === 'write' && !asked(song) ? 'read' : next;
};

/**
 * A press of a track's A button: on to the next mode. Past a Write not agreed to yet, the track goes
 * to Read and the question is asked beside it, its Write button there for whoever wanted Write.
 */
export function pressTrackMode(trackId: string, mode: TrackMode, apply: (ops: Op[], label: string) => unknown): void {
  const p = store.get().project;
  if (!p) return;
  const to = pressedMode(p.id, mode);
  setTrackMode(trackId, to, apply);
  if (to !== nextMode(mode)) setTrackMode(trackId, nextMode(mode), apply);
}

export const MODE_LETTER: Record<TrackMode, string> = { read: 'R', touch: 'T', latch: 'L', write: 'W' };

export const MODE_WORDS: Record<TrackMode, string> = {
  read: 'Read: its automation plays, and moving a control doesn’t record',
  touch: 'Touch: a control moved as the song plays records until it’s let go, then the lane takes over again',
  latch: 'Latch: a control moved as the song plays records, and holds where it was left until Stop',
  write: 'Write: every control records from Play to Stop, moved or not, over its lanes',
};

// ---- a setting's value ----

/** A setting's value on a channel now (as set: the hand's while it has it). */
function settingOf(channel: Channel, param: string): number | null {
  if (param === 'volume') return channel.volume;
  if (param === 'pan') return channel.pan;
  if (param === 'mute') return channel.mute ? 1 : 0;
  if (param.startsWith('send:')) return channel.sends.find((s) => s.bus === param.slice(5))?.level ?? null;
  const fx = /^fx:([^:]+):([^:]+)$/.exec(param);
  if (!fx) return null;
  const plugin = channel.inserts.find((p) => p.id === fx[1]);
  if (!plugin) return null;
  const def = pluginDef(plugin.type)?.params.find((d) => d.id === fx[2]);
  return plugin.params[fx[2] as string] ?? def?.default ?? null;
}

/** The ops that set settings of a track to values. */
function setOps(p: Project, trackId: string, values: Map<string, number>): Op[] {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track || !values.size) return [];
  const c = track.channel;
  const patch: Partial<Channel> = {};
  const plugins = new Map<string, Record<string, number>>();
  let sends: Channel['sends'] | null = null;
  for (const [param, v] of values) {
    if (param === 'volume') patch.volume = v;
    else if (param === 'pan') patch.pan = v;
    else if (param === 'mute') patch.mute = v >= 0.5;
    else if (param.startsWith('send:')) {
      sends = (sends ?? c.sends).map((s) => (s.bus === param.slice(5) ? { ...s, level: v } : s));
    } else {
      const fx = /^fx:([^:]+):([^:]+)$/.exec(param);
      if (fx) plugins.set(fx[1] as string, { ...(plugins.get(fx[1] as string) ?? {}), [fx[2] as string]: v });
    }
  }
  if (sends) patch.sends = sends;
  const ops: Op[] = [];
  if (Object.keys(patch).length) ops.push({ op: 'updateChannel', target: trackId, patch });
  for (const [plugin, params] of plugins)
    if (c.inserts.some((x) => x.id === plugin && x.type !== 'hosted'))
      ops.push({ op: 'updatePlugin', target: trackId, plugin, patch: { params } });
  return ops;
}

/** The op that names an installed plugin's parameter for its lane (null: it's named already, or isn't one). */
function nameHosted(p: Project, trackId: string, param: string, name: string): Op | null {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track) return null;
  const inst = /^inst:(\d+)$/.exec(param);
  if (inst && track.instrument.type === 'plugin') {
    if (track.instrument.params?.[inst[1] as string]) return null;
    return {
      op: 'updateTrack',
      track: trackId,
      patch: { instrument: { ...track.instrument, params: { ...track.instrument.params, [inst[1] as string]: name } } },
    };
  }
  const fx = /^fx:([^:]+):(\d+)$/.exec(param);
  const plugin = fx ? track.channel.inserts.find((x) => x.id === fx[1] && x.type === 'hosted') : undefined;
  if (!fx || !plugin?.hosted || plugin.hosted.params?.[fx[2] as string]) return null;
  return {
    op: 'updatePlugin',
    target: trackId,
    plugin: plugin.id,
    patch: { hosted: { ...plugin.hosted, params: { ...plugin.hosted.params, [fx[2] as string]: name } } },
  };
}

/** Ticks a few milliseconds before a tick (where a rest ends, just before the move that ends it). */
const before = (p: Project, tick: number, ms: number) =>
  Math.max(0, secondsToTick(p.tempo, tickToSeconds(p.tempo, tick) - ms / 1000));

// ---- passes ----

/** The song position heard now (ticks of the song as written), or null while it isn't playing. */
function heardNow(): number | null {
  if (!store.get().playing) return null;
  const t = engine.heardTick(performance.now());
  return t === null ? null : Math.max(0, t);
}

/** A point of a take at a tick: a rest before it held, a jump back (a cycle) a run of its own. */
function note(take: Take, tick: number, value: number, now: number, p: Project): void {
  const run = take.runs[take.runs.length - 1];
  const last = run?.[run.length - 1];
  if (!run || !last || tick < last[0] - 1) {
    take.runs.push([[tick, value]]);
  } else {
    // (a rest: the value it had held up to just before this move)
    if (now - take.at > REST_MS && value !== last[1]) {
      const held = before(p, tick, 1000 / 60);
      if (held > last[0]) run.push([held, last[1]]);
    }
    if (now - take.at < EVERY_MS && run.length > 1) run[run.length - 1] = [tick, value];
    else run.push([tick, value]);
  }
  take.at = now;
  take.value = value;
}

/**
 * The engine told a hand has a control, or has let it go. The dynamics are the part's, not the strip's:
 * they're heard where the hand has them from its first value on (`handDynamics`).
 */
function hand(track: string, param: string, on: boolean): void {
  if (param !== DYNAMICS) engine.touch(track, param, on);
  else if (!on) engine.dynamics(track, null);
}

/**
 * A take begins: the engine plays the hand over the lane from here, starting where the lane had it
 * (`from`: the setting's value then, as heard).
 */
function begin(track: Track, param: string, mode: Recording, beforeValue: number, latched = false): Take {
  const take: Take = {
    track: track.id,
    param,
    mode,
    before: beforeValue,
    runs: [],
    value: beforeValue,
    held: !latched,
    latched,
    at: 0,
  };
  takes.set(keyOf(track.id, param), take);
  hand(track.id, param, true);
  return take;
}

/** The settings a set of ops changed, track by track (only tracks: buses and Stereo Out don't record yet). */
function moved(prev: Project, next: Project, ops: readonly Op[]): { track: Track; param: string; value: number }[] {
  const ids = new Set<string>();
  for (const op of ops) if ((op.op === 'updateChannel' || op.op === 'updatePlugin') && op.target) ids.add(op.target);
  const out: { track: Track; param: string; value: number }[] = [];
  for (const id of ids) {
    const a = prev.tracks.find((t) => t.id === id);
    const b = next.tracks.find((t) => t.id === id);
    if (!a || !b || a.channel === b.channel) continue;
    for (const target of automationTargets(next, b.channel)) {
      if (target.param === 'distance') continue;
      const was = settingOf(a.channel, target.param);
      const now = settingOf(b.channel, target.param);
      if (now !== null && was !== now) out.push({ track: b, param: target.param, value: now });
    }
  }
  return out;
}

/**
 * A gesture's change, as the song plays: each setting it moved on a track that records is noted (a
 * take begun where it hadn't one). True when every setting it moved records, so the gesture is the
 * pass's and makes no step of its own.
 */
export function recordMoves(prev: Project, next: Project, ops: readonly Op[], switchPress = false): boolean {
  const tick = heardNow();
  if (tick === null) return false;
  const changes = moved(prev, next, ops);
  if (!changes.length) return false;
  const now = performance.now();
  let all = true;
  for (const { track, param, value } of changes) {
    const mode = paramMode(next, track, param);
    if (!laneRecords(mode)) {
      all = false;
      continue;
    }
    const key = keyOf(track.id, param);
    let take = takes.get(key);
    if (!take) {
      // (from the lane as it was heard: where the hand took the control; with none, the setting as it was)
      const prevTrack = prev.tracks.find((t) => t.id === track.id);
      const was = (prevTrack ? settingOf(prevTrack.channel, param) : null) ?? value;
      const lane = findLane(track.channel, param);
      const stepped = automationTargets(next, track.channel).find((t) => t.param === param)?.stepped ?? false;
      const heard = lane?.points.length && lane.mode !== 'off' ? (automationAt(lane, tick, stepped) ?? was) : was;
      take = begin(track, param, mode as Recording, was, switchPress || param === 'mute');
      note(take, tick, heard, now - REST_MS * 2, next);
      told();
    } else if (!take.held && !take.latched && !switchPress) {
      take.held = true;
      told();
    }
    note(take, tick, value, now, next);
  }
  return all;
}

/** How long a control that can't say it's been let go rests before its hand is taken to have (ms). */
const RESTED_MS = 600;
const restTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * A move of a control that can't say when it's let go of (an installed plugin's own knob, a mod
 * wheel), as the song plays, on a track's lane that records: noted as a hand's moves are (`heard`: the
 * setting with no lane there), and taken to be let go once it rests a moment. A Touch take is written
 * then (`done`), Latch and Write ones hold to Stop. False where the lane doesn't record.
 */
function recordRested(
  p: Project,
  track: Track,
  param: string,
  value: number,
  from: { tick: number; now: number; heard: number; name?: () => string },
  done: (written: Written) => void,
): boolean {
  const mode = paramMode(p, track, param);
  if (!laneRecords(mode)) return false;
  const { tick, now } = from;
  const k = keyOf(track.id, param);
  let take = takes.get(k);
  if (!take) {
    const lane = trackLane(track, param);
    const heard =
      lane?.points.length && lane.mode !== 'off' ? (automationAt(lane, tick, false) ?? from.heard) : from.heard;
    take = begin(track, param, mode as Recording, heard);
    if (from.name) take.name = from.name();
    note(take, tick, heard, now - REST_MS * 2, p);
    told();
  } else take.held = true;
  note(take, tick, value, now, p);
  // (its hand let go once it rests a moment: a Touch take is written then)
  const old = restTimers.get(k);
  if (old) clearTimeout(old);
  restTimers.set(
    k,
    setTimeout(() => {
      restTimers.delete(k);
      const t = takes.get(k);
      const song = store.get().project;
      if (!t || !song) return;
      t.held = false;
      if (t.mode !== 'touch') return;
      const stamp = heardNow();
      if (stamp !== null) note(t, stamp, t.value, performance.now(), song);
      const written = write(song, [t], GLIDE_SECONDS);
      told();
      if (written) done(written);
    }, RESTED_MS),
  );
  return true;
}

/**
 * The mod wheel moved (`value` 0 to 1) on a track it plays, as the song plays: where the track is on
 * the Performance player and its Dynamics lane records, it's the hand on them. Each note is heard at
 * the wheel's level at once; which recording it plays (soft or hard) follows when the lane is written.
 */
export function recordDynamics(trackId: string, value: number, done: (written: Written) => void): void {
  const p = store.get().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  const tick = heardNow();
  if (!p || !track || tick === null || !hasDynamics(track)) return;
  const heard = automationTargets(p, track.channel).find((t) => t.param === DYNAMICS)?.value ?? value;
  const v = Math.round(value * 1000) / 1000;
  if (recordRested(p, track, DYNAMICS, v, { tick, now: performance.now(), heard }, done)) engine.dynamics(trackId, v);
}

/**
 * Moves made in an installed plugin's own window ([index, value]…, HO[LO] Engine says them), as the
 * song plays: noted as a hand's moves on a control are, on the lane `inst:<index>` (a track's plugin
 * instrument) or `fx:<id>:<index>` (an installed insert), on tracks that record. A parameter that
 * rests a moment is let go of: a Touch take is written then (`done`, with its song after and its step's
 * name), Latch and Write ones hold to Stop. `nameOf` names a parameter, for its lane.
 */
export function recordHosted(
  key: string,
  edits: readonly number[],
  nameOf: (index: number) => string | null,
  done: (written: Written) => void,
): void {
  const p = store.get().project;
  const tick = heardNow();
  if (!p || tick === null) return;
  const at = hostedPlugins(p).find((h) => h.key === key);
  const track = at ? p.tracks.find((t) => t.id === at.owner) : undefined;
  if (!at || !track || at.slot === 'midiFx') return;
  const now = performance.now();
  for (let i = 0; i + 1 < edits.length; i += 2) {
    const index = edits[i] as number;
    const value = edits[i + 1] as number;
    const param = at.slot === 'instrument' ? `inst:${index}` : `fx:${key}:${index}`;
    const name = () => nameOf(index) ?? `Parameter ${index + 1}`;
    recordRested(p, track, param, value, { tick, now, heard: value, name }, done);
  }
}

/**
 * A gesture ends: the takes its hand held are let go. Touch ones are written now, with what else the
 * gesture changed, as one step (its song after, and its name); Latch and Write ones hold to Stop.
 */
export function letGo(now: Project | null): Written | null {
  const held = [...takes.values()].filter((t) => t.held);
  if (!held.length || !now) return null;
  const tick = heardNow();
  const stamp = performance.now();
  const done: Take[] = [];
  for (const t of held) {
    t.held = false;
    if (t.mode === 'touch' && !t.latched) {
      if (tick !== null) note(t, tick, t.value, stamp, now);
      done.push(t);
    }
  }
  const written = done.length ? write(now, done, GLIDE_SECONDS) : null;
  told();
  return written;
}

/** A pass written: the song after it, the song before it (its settings where they were), and its step's name. */
export interface Written {
  project: Project;
  before: Project;
  label: string;
}

/** Takes written into their lanes and their settings put back. */
function write(p: Project, done: readonly Take[], glide: number): Written | null {
  for (const t of done) {
    takes.delete(keyOf(t.track, t.param));
    hand(t.track, t.param, false);
  }
  let project = p;
  // the settings back where they were before the pass
  const back = new Map<string, Map<string, number>>();
  for (const t of done) {
    const m = back.get(t.track) ?? new Map<string, number>();
    m.set(t.param, t.before);
    back.set(t.track, m);
  }
  for (const [track, values] of back) {
    try {
      project = applyOps(project, setOps(project, track, values));
    } catch {
      // (a plugin taken away meanwhile: its setting has nothing to go back to)
    }
  }
  const ops: Op[] = [];
  const names: string[] = [];
  for (const t of done) {
    // (an installed plugin's parameter with no lane yet: named, so it has one)
    if (t.name) {
      const named = nameHosted(project, t.track, t.param, t.name);
      if (named) {
        ops.push(named);
        project = applyOps(project, [named]);
      }
    }
    const track = project.tracks.find((x) => x.id === t.track);
    if (!track) continue;
    const target = automationTargets(project, track.channel).find((x) => x.param === t.param);
    if (!target) continue;
    let channel = laneChannel(track);
    let points: [number, number][] | null = null;
    for (const run of t.runs) {
      if (!run.length) continue;
      // (a switch steps; a pass that's one point is a step held to its end)
      points = writePass(project, channel, target as AutomationTarget, run, target.stepped ? 0 : glide);
      const lanes = (channel.automation ?? []).filter((l) => l.param !== t.param);
      // (dynamics ease between their points, whatever recorded them)
      const curve = t.param === DYNAMICS ? { curve: 'smooth' as const } : {};
      channel = { ...channel, automation: [...lanes, { param: t.param, points, mode: t.mode, ...curve }] };
    }
    if (!points) continue;
    const lane = trackLane(track, t.param);
    ops.push({
      op: 'setAutomation',
      target: t.track,
      param: t.param,
      points,
      mode: lane && lane.mode !== 'off' ? lane.mode : t.mode,
    });
    // (an installed plugin's parameter keeps its plugin's name as it is)
    const said =
      /^inst:|^fx:[^:]+:\d+$/.test(t.param) && t.name
        ? target.name
        : `${target.name.charAt(0).toLowerCase()}${target.name.slice(1)}`;
    names.push(`${track.name} ${said}`);
  }
  const restored = project;
  if (!ops.length) return project === p ? null : { project, before: restored, label: 'Record automation' };
  try {
    project = applyOps(project, ops);
  } catch {
    return null;
  }
  const label = `Record automation: ${names.length <= 2 ? names.join(', ') : `${names.length} settings`}`;
  return { project, before: restored, label };
}

/**
 * The song starts: a track in Write records every lane it has from here (each control holding where
 * its lane has it now, until it's moved).
 */
export function passStarts(): Op[] {
  const p = store.get().project;
  if (!p) return [];
  const from = Math.max(0, engine.positionTick());
  const sets: Op[] = [];
  const stamp = performance.now();
  for (const track of p.tracks) {
    if (track.inactive) continue;
    const values = new Map<string, number>();
    for (const lane of trackLanes(track)) {
      if (lane.mode !== 'write' || !lane.points.length || takes.has(keyOf(track.id, lane.param))) continue;
      const target = automationTargets(p, track.channel).find((t) => t.param === lane.param);
      const was = lane.param === DYNAMICS ? (target?.value ?? null) : settingOf(track.channel, lane.param);
      if (!target || was === null || lane.param === 'distance') continue;
      const v = automationAt(lane, from, target.stepped) ?? was;
      const take = begin(track, lane.param, 'write', was, true);
      note(take, from, v, stamp - REST_MS * 2, p);
      if (lane.param === DYNAMICS) engine.dynamics(track.id, v);
      else values.set(lane.param, v);
    }
    sets.push(...setOps(p, track.id, values));
  }
  if (sets.length || takes.size) told();
  return sets;
}

/**
 * The song stops (`tick`: where it was heard last): every take still going is written, one step
 * for the pass. Null when there was none.
 */
export function passEnds(p: Project | null, tick: number | null): Written | null {
  if (!takes.size || !p) return null;
  const stamp = performance.now();
  const all = [...takes.values()];
  if (tick !== null) for (const t of all) note(t, tick, t.value, stamp, p);
  const out = write(p, all, GLIDE_SECONDS);
  told();
  return out;
}

/** Where the song was heard last while a pass is under way (for a stop that comes from elsewhere). */
export function heardTick(): number | null {
  return heardNow();
}

/** Whether a pass is under way (something is being recorded). */
export const recordingNow = (): boolean => takes.size > 0;

/** The song changed (another opened): nothing carries over. */
export function forgetPasses(): void {
  for (const t of takes.values()) hand(t.track, t.param, false);
  takes.clear();
  told();
}

/** A setting's value as heard while the song plays: its lane's at the position heard, or null where there's no lane playing it. */
export function laneValueNow(channel: Channel, param: string, stepped: boolean): number | null {
  const lane = findLane(channel, param);
  if (!lane || lane.mode === 'off' || !lane.points.length) return null;
  const t = engine.heardTick(performance.now()) ?? engine.positionTick();
  return automationAt(lane, Math.max(0, t), stepped);
}
