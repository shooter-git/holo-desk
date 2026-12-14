/**
 * MIDI learn: a knob, fader or button on a controller moves a control of the studio. "Learn MIDI
 * control" in a control's menu takes the next control change, note or pitch bend from any input as
 * its own; "Forget MIDI control" lets it go.
 *
 * Two kinds of mapping. This song's own move one of its settings, by track (or bus) and plugin id,
 * and are kept with the song (`midiMap`). The studio's work in every song and are kept on this device:
 * the selected track's volume, pan and first two sends, the open plugin's first eight settings,
 * Stereo Out's volume, Play, Stop, Record, Cycle and the next and previous track. Where a message is
 * mapped in the song, the studio's mappings of it wait.
 *
 * Every message reaches `handle` before it's played (MidiHub.receive, and HO[LO] Engine's own MIDI as
 * it arrives here). A mapped one moves its setting and is used up, unless the mapping says "Also play
 * it". A setting moved this way is a gesture: it begins with the first message and ends half a second
 * after the last, one undo step; on a track that records automation, as the song plays, it records.
 */
import {
  automationTargets,
  type Channel,
  type MidiMapping,
  midiMessageWords,
  midiTargetWords,
  type Op,
  type Project,
  pluginDef,
  readMidiMapping,
} from '@holo/session';
import { useSyncExternalStore } from 'react';
import { midi } from '../audio/midi.ts';
import {
  apply,
  beginGesture,
  endGesture,
  gestureActive,
  gestureChange,
  selectTrackBeside,
  stop,
  toggleCycle,
  togglePlay,
  toggleRecord,
} from './actions.ts';
import {
  listens,
  type MidiMessage,
  picksUp,
  placeOf,
  readMessage,
  stepsOf,
  stepUnit,
  type Travel,
  unitOf,
  valueAt,
} from './midi-map-math.ts';
import { store, toast } from './store.ts';

/** A control MIDI learn can map: a song's setting (`target` its owner's id) or the studio's (`target` "studio"). */
export interface LearnTarget {
  target: string;
  param: string;
}

/** The studio's own controls, by role: they work in every song. */
export const STUDIO_CONTROLS: readonly { param: string; name: string }[] = [
  { param: 'selected:volume', name: 'Selected track: volume' },
  { param: 'selected:pan', name: 'Selected track: pan' },
  { param: 'selected:send1', name: 'Selected track: send 1' },
  { param: 'selected:send2', name: 'Selected track: send 2' },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ param: `plugin:${n}`, name: `Open plugin: setting ${n}` })),
  { param: 'master:volume', name: 'Stereo Out: volume' },
  { param: 'play', name: 'Play' },
  { param: 'stop', name: 'Stop' },
  { param: 'record', name: 'Record' },
  { param: 'cycle', name: 'Cycle' },
  { param: 'next', name: 'Next track' },
  { param: 'previous', name: 'Previous track' },
];

const KEPT = 'holo:midi-controls';
/** A gesture made by a controller ends this long after its last message (ms). */
const QUIET_MS = 500;

// ---- the studio's mappings, on this device ----

function loadStudio(): MidiMapping[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEPT) ?? '[]');
    return Array.isArray(raw)
      ? raw.map(readMidiMapping).filter((m): m is MidiMapping => m !== null && m.target === 'studio')
      : [];
  } catch {
    return [];
  }
}
let studio: MidiMapping[] = typeof localStorage === 'undefined' ? [] : loadStudio();

function keepStudio(next: MidiMapping[]): void {
  studio = next;
  try {
    localStorage.setItem(KEPT, JSON.stringify(next));
  } catch {
    // (a private window may refuse storage: they last until the page is closed)
  }
  told();
}

/** The studio's mappings on this device. */
export function studioMappings(): readonly MidiMapping[] {
  return studio;
}

/** The song's mappings. */
export function songMappings(p: Project | null): readonly MidiMapping[] {
  return p?.midiMap ?? [];
}

// ---- what the screen follows ----

let version = 0;
const listeners = new Set<() => void>();
function told(): void {
  version++;
  for (const l of listeners) l();
  takenNow();
}
function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Changes as the mappings and the learning do. */
export function useMidiLearn(): number {
  return useSyncExternalStore(subscribe, () => version);
}

// ---- controls ----

/** What a mapping moves now: a setting (its value, its travel), a stack's level, or something to do. */
type Control =
  | { kind: 'setting'; owner: string; param: string; travel: Travel; value: number; name: string }
  | { kind: 'stack'; stack: string; travel: Travel; value: number; name: string }
  | { kind: 'action'; travel: Travel; run: () => void; name: string };

function channelOf(p: Project, id: string): { channel: Channel; name: string } | null {
  if (id === 'master') return { channel: p.master, name: 'Stereo Out' };
  const t = p.tracks.find((x) => x.id === id);
  if (t) return { channel: t.channel, name: t.name };
  const b = p.buses.find((x) => x.id === id);
  return b ? { channel: b.channel, name: b.name } : null;
}

/** A setting's value on a channel (null: it has no such setting). */
export function settingOf(channel: Channel, param: string): number | null {
  if (param === 'volume') return channel.volume;
  if (param === 'pan') return channel.pan;
  if (param === 'mute') return channel.mute ? 1 : 0;
  if (param.startsWith('send:')) return channel.sends.find((s) => s.bus === param.slice(5))?.level ?? null;
  const fx = /^fx:([^:]+):([^:]+)$/.exec(param);
  if (!fx) return null;
  const plugin = channel.inserts.find((x) => x.id === fx[1]);
  const def = plugin ? pluginDef(plugin.type)?.params.find((d) => d.id === fx[2]) : undefined;
  return plugin && def ? (plugin.params[def.id] ?? def.default) : null;
}

function travelOf(channel: Channel, param: string): Travel | null {
  if (param === 'volume') return { kind: 'fader' };
  if (param.startsWith('send:')) return { kind: 'fader', floor: -60 };
  if (param === 'pan') return { kind: 'pan' };
  if (param === 'mute') return { kind: 'switch' };
  const fx = /^fx:([^:]+):([^:]+)$/.exec(param);
  const plugin = fx ? channel.inserts.find((x) => x.id === fx[1]) : undefined;
  const def = plugin ? pluginDef(plugin.type)?.params.find((d) => d.id === fx?.[2]) : undefined;
  return def ? { kind: 'param', def } : null;
}

/** A channel's setting as a control. */
function settingControl(p: Project, owner: string, param: string): Control | null {
  const c = channelOf(p, owner);
  if (!c) return null;
  const travel = travelOf(c.channel, param);
  const value = settingOf(c.channel, param);
  if (!travel || value === null) return null;
  const target = automationTargets(p, c.channel).find((t) => t.param === param);
  const name = `${c.name}: ${(target?.name ?? param).replace(/^./, (x) => x.toLowerCase())}`;
  return { kind: 'setting', owner, param, travel, value, name };
}

function controlOf(p: Project, m: Pick<MidiMapping, 'target' | 'param'>): Control | null {
  if (m.target.startsWith('stack:')) {
    const s = p.stacks?.find((x) => x.id === m.target.slice(6));
    return s
      ? { kind: 'stack', stack: s.id, travel: { kind: 'fader' }, value: s.volume ?? 0, name: `${s.name}: level` }
      : null;
  }
  if (m.target !== 'studio') return settingControl(p, m.target, m.param);
  const s = store.get();
  const selected = p.tracks.find((t) => t.id === s.selectedTrack);
  const act = (name: string, run: () => void): Control => ({ kind: 'action', travel: { kind: 'action' }, run, name });
  switch (m.param) {
    case 'selected:volume':
      return selected ? settingControl(p, selected.id, 'volume') : null;
    case 'selected:pan':
      return selected ? settingControl(p, selected.id, 'pan') : null;
    case 'selected:send1':
    case 'selected:send2': {
      const send = selected?.channel.sends[m.param === 'selected:send1' ? 0 : 1];
      return selected && send ? settingControl(p, selected.id, `send:${send.bus}`) : null;
    }
    case 'master:volume':
      return settingControl(p, 'master', 'volume');
    case 'play':
      return act('Play', () => {
        if (!store.get().playing) void togglePlay();
      });
    case 'stop':
      return act('Stop', () => stop());
    case 'record':
      return act('Record', () => void toggleRecord());
    case 'cycle':
      return act('Cycle', () => toggleCycle());
    case 'next':
      return act('Next track', () => selectTrackBeside(false));
    case 'previous':
      return act('Previous track', () => selectTrackBeside(true));
  }
  const n = /^plugin:(\d)$/.exec(m.param);
  const open = s.plugin;
  if (!n || !open) return null;
  const c = channelOf(p, open.target);
  const plugin = c?.channel.inserts.find((x) => x.id === open.id);
  const def = plugin ? pluginDef(plugin.type)?.params.filter((d) => !d.hidden)[Number(n[1]) - 1] : undefined;
  return def && plugin ? settingControl(p, open.target, `fx:${plugin.id}:${def.id}`) : null;
}

/** The ops that set a control's value. */
function setOps(p: Project, control: Control, v: number): Op[] {
  if (control.kind === 'stack') return [{ op: 'updateStack', stack: control.stack, patch: { volume: v } }];
  if (control.kind !== 'setting') return [];
  const { owner, param } = control;
  const c = channelOf(p, owner)?.channel;
  if (!c) return [];
  if (param === 'volume') return [{ op: 'updateChannel', target: owner, patch: { volume: v } }];
  if (param === 'pan') return [{ op: 'updateChannel', target: owner, patch: { pan: v } }];
  if (param === 'mute') return [{ op: 'updateChannel', target: owner, patch: { mute: v >= 0.5 } }];
  if (param.startsWith('send:'))
    return [
      {
        op: 'updateChannel',
        target: owner,
        patch: { sends: c.sends.map((s) => (s.bus === param.slice(5) ? { ...s, level: v } : s)) },
      },
    ];
  const fx = /^fx:([^:]+):([^:]+)$/.exec(param);
  return fx
    ? [{ op: 'updatePlugin', target: owner, plugin: fx[1] as string, patch: { params: { [fx[2] as string]: v } } }]
    : [];
}

/** What a control is called, for a learn's toast and the Controls list. */
export function controlName(p: Project | null, m: Pick<MidiMapping, 'target' | 'param'>): string {
  if (m.target === 'studio') return STUDIO_CONTROLS.find((c) => c.param === m.param)?.name ?? m.param;
  return (p && midiTargetWords(p, m)) ?? 'Not in this song now';
}

// ---- playing a controller ----

interface Held {
  /** Where the knob was last on the setting's travel (pickup), whether it has the setting, and the value it set. */
  last: number | null;
  engaged: boolean;
  set: number | null;
  /** A 14-bit pair's coarse half, as it came. */
  msb: number;
  /** A momentary button down. */
  down: boolean;
}
const held = new Map<string, Held>();
const heldOf = (m: MidiMapping): Held => {
  const key = JSON.stringify([m.port, m.channel, m.message, m.number, m.target, m.param]);
  let h = held.get(key);
  if (!h) {
    h = { last: null, engaged: false, set: null, msb: 0, down: false };
    held.set(key, h);
  }
  return h;
};

/** A controller's gesture: begun by its first message, ended half a second after its last. */
let quiet = 0;
let ours = false;
function moveBy(label: string, ops: Op[]): void {
  if (!ops.length) return;
  if (!ours && !gestureActive()) {
    beginGesture(label);
    ours = true;
  }
  gestureChange(ops);
  window.clearTimeout(quiet);
  quiet = window.setTimeout(() => {
    if (ours) endGesture();
    ours = false;
  }, QUIET_MS);
}

/** A message for a mapping: its setting moved, its button pressed. */
function play(p: Project, m: MidiMapping, msg: MidiMessage): void {
  const control = controlOf(p, m);
  if (!control) return;
  const h = heldOf(m);
  const travel = control.travel;
  const press = msg.message === 'note' ? msg.value > 0 : msg.value >= 64;
  if (control.kind === 'action') {
    // (on the press, not its release)
    if (press && !h.down) control.run();
    h.down = press;
    return;
  }
  const button = m.button ?? (msg.message === 'note' || travel.kind === 'switch' ? 'toggle' : undefined);
  if (button) {
    const lo = travel.kind === 'param' ? travel.def.min : travel.kind === 'fader' ? -144 : 0;
    const hi = travel.kind === 'param' ? travel.def.max : travel.kind === 'fader' ? 0 : 1;
    let v: number | null = null;
    if (button === 'momentary' && press !== h.down) v = press ? hi : lo;
    else if (button === 'toggle' && press && !h.down) v = control.value === hi ? lo : hi;
    h.down = press;
    if (v === null || v === control.value) return;
    if (m.invert) v = v === hi ? lo : hi;
    // (a press is a step of its own: a switch pressed as the song plays records, auto-record.ts)
    apply(setOps(p, control, v), control.name);
    return;
  }
  let u: number;
  const at = unitOf(travel, control.value);
  if (m.relative) {
    if (msg.message !== 'cc') return;
    u = Math.max(0, Math.min(1, at + stepsOf(m.relative, msg.value) * stepUnit(travel)));
  } else {
    let raw = msg.value;
    let top = msg.message === 'pb' ? 16383 : 127;
    if (m.fine && msg.message === 'cc') {
      // (the coarse half, then the fine: each moves it, the fine one to the step)
      if (msg.number === m.number) h.msb = msg.value;
      raw = h.msb * 128 + (msg.number === m.number ? 0 : msg.value);
      top = 16383;
    }
    u = placeOf(m, raw, top);
    if (m.pickup) {
      // moved from somewhere else since: it has to be picked up again
      if (h.set !== null && control.value !== h.set) h.engaged = false;
      if (!h.engaged) h.engaged = picksUp(at, h.last, u);
      h.last = u;
      if (!h.engaged) return;
    }
  }
  const v = valueAt(travel, u);
  h.set = v;
  if (v === control.value) return;
  moveBy(control.name, setOps(p, control, v));
}

// ---- learning ----

let learning: {
  target: LearnTarget;
  studio: boolean;
  first: { port: string; msg: MidiMessage } | null;
  timer: number;
} | null = null;

/** The control being learned, if any. */
export const learningNow = (): LearnTarget | null => learning?.target ?? null;

/** The mapping a control has, in the song or on this device. */
export function mappingOf(p: Project | null, t: LearnTarget): MidiMapping | undefined {
  const list = t.target === 'studio' ? studio : songMappings(p);
  return list.find((m) => m.target === t.target && m.param === t.param);
}

/** Learn a control: the next control change, note or pitch bend from any input becomes its own. */
export function learn(t: LearnTarget): void {
  if (learning) window.clearTimeout(learning.timer);
  learning = { target: t, studio: t.target === 'studio', first: null, timer: 0 };
  const name = controlName(store.get().project, t);
  toast(`Move a knob, fader or button on your MIDI controller for ${name}`, 'info', 12_000, {
    label: 'Stop',
    run: () => {
      learning = null;
      told();
    },
  });
  told();
}

/** Forget a control's mapping. */
export function forget(t: LearnTarget): void {
  if (t.target === 'studio') {
    keepStudio(studio.filter((m) => !(m.target === t.target && m.param === t.param)));
    return;
  }
  const p = store.get().project;
  const kept = songMappings(p).filter((m) => !(m.target === t.target && m.param === t.param));
  if (kept.length !== songMappings(p).length)
    apply([{ op: 'setProject', patch: { midiMap: kept } }], 'Forget MIDI Control');
  told();
}

/** A mapping changed (Settings › MIDI › Controls): in the song (one step) or on this device. */
export function changeMapping(was: MidiMapping, next: MidiMapping | null): void {
  const same = (m: MidiMapping) => m === was;
  if (was.target === 'studio') {
    keepStudio(next ? studio.map((m) => (same(m) ? next : m)) : studio.filter((m) => !same(m)));
    return;
  }
  const list = songMappings(store.get().project);
  const kept = next ? list.map((m) => (same(m) ? next : m)) : list.filter((m) => !same(m));
  apply([{ op: 'setProject', patch: { midiMap: kept } }], next ? 'MIDI Control' : 'Forget MIDI Control');
  told();
}

/** A message learned: the control's mapping, in place of what it or the message had. */
function learned(port: string, msg: MidiMessage, fine: boolean): void {
  const l = learning;
  learning = null;
  if (!l) return;
  const p = store.get().project;
  const control = p ? controlOf(p, l.target) : null;
  const continuous = control && control.kind !== 'action' && control.travel.kind !== 'switch';
  const mapping: MidiMapping = {
    port,
    channel: msg.channel,
    message: msg.message,
    number: msg.message === 'pb' ? 0 : msg.number,
    ...(fine ? { fine: true } : {}),
    target: l.target.target,
    param: l.target.param,
    // faders and knobs pick up where they are, so nothing jumps; a note is a button
    ...(continuous && msg.message !== 'note' ? { pickup: true } : {}),
    ...(msg.message === 'note' && control?.kind !== 'action' ? { button: 'toggle' as const } : {}),
  };
  const clash = (m: MidiMapping) =>
    (m.target === mapping.target && m.param === mapping.param) ||
    (m.port === mapping.port &&
      m.channel === mapping.channel &&
      m.message === mapping.message &&
      m.number === mapping.number);
  if (l.studio) keepStudio([...studio.filter((m) => !clash(m)), mapping]);
  else if (p) {
    apply(
      [{ op: 'setProject', patch: { midiMap: [...songMappings(p).filter((m) => !clash(m)), mapping] } }],
      'Learn MIDI Control',
    );
  }
  toast(`${midiMessageWords({ ...mapping, port: port })} → ${controlName(p, l.target)}`);
  told();
}

// ---- every message ----

/** The ports whose messages are played by hand on a controller (not Keyboard Piano's, not the AI's). */
const fromController = (port: string) => {
  const source = midi.ports.find((x) => x.name === port)?.source;
  return source !== 'typing' && source !== 'ai';
};

/**
 * A message from a port, before it's played: true when it's used up (learned, or moving a mapped
 * control that doesn't also play it).
 */
export function handle(port: string, status: number, d1: number, d2: number): boolean {
  const msg = readMessage(status, d1, d2);
  if (!msg) return false;
  if (learning && fromController(port)) {
    const first = learning.first;
    // (a 14-bit pair: a control change under 32, then the one 32 above it)
    if (first && msg.message === 'cc' && msg.number === first.msg.number + 32 && port === first.port) {
      window.clearTimeout(learning.timer);
      learned(first.port, first.msg, true);
      return true;
    }
    if (!first && !(msg.message === 'note' && msg.value === 0)) {
      if (msg.message === 'cc' && msg.number < 32) {
        learning.first = { port, msg };
        learning.timer = window.setTimeout(() => learned(port, msg, false), 60);
      } else learned(port, msg, false);
      return true;
    }
    if (first) return true;
  }
  const p = store.get().project;
  if (!p) return false;
  const song = songMappings(p).filter((m) => listens(m, port, msg));
  // (where the song maps a message, the studio's mappings of it wait)
  const mine = song.length ? song : studio.filter((m) => listens(m, port, msg));
  if (!mine.length) return false;
  for (const m of mine) play(p, m, msg);
  return mine.every((m) => !m.through);
}

/** The messages the mapped controls use up, for HO[LO] Engine (which plays the devices it reads itself). */
function takenNow(): void {
  const p = store.get().project;
  const list = [...songMappings(p), ...studio].filter((m) => !m.through);
  midi.setTaken(
    list.flatMap((m) => {
      const kind = m.message === 'cc' ? 0xb0 : m.message === 'note' ? 0x90 : 0xe0;
      const one = { port: m.port, channel: m.channel, kind, number: m.number };
      return m.fine ? [one, { ...one, number: m.number + 32 }] : [one];
    }),
  );
}

midi.setMapper(handle);
let lastMap: unknown = null;
store.subscribe(() => {
  const map = store.get().project?.midiMap ?? null;
  if (map === lastMap) return;
  lastMap = map;
  takenNow();
  version++;
  for (const l of listeners) l();
});
