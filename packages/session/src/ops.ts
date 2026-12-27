/**
 * Changes to a session, as plain JSON. The studio's own edits, the AI's and the command line's are
 * all operations, applied by this one function, so they behave the same wherever they're applied:
 * in the open studio (with an undo step) or on the server when no studio has the song open.
 */

import { arrange } from './arrange.ts';
import { splitRegionAt } from './audio-region.ts';
import { shownBuses, tidyBusOrder, withBusOrder } from './bus-order.ts';
import { freezeKey as frozenKeyOf, renderFiles } from './freeze.ts';
import type { HostedPlugin } from './hosted.ts';
import { keysForText, textForKeys } from './keysig.ts';
import { MIDI_MAP_MAX, readMidiMapping } from './midi-map.ts';
import { DYNAMICS, hasDynamics, withDynamics } from './performance-player.ts';
import { busLoop } from './routing.ts';
import { settle, stackBlocks, stackVolume } from './stacks.ts';
import type {
  AudioFile,
  AutomationMode,
  Bus,
  CCPoint,
  Channel,
  Finish,
  FormMark,
  KeyPoint,
  Loop,
  Mark,
  MidiMapping,
  Note,
  Plugin,
  Project,
  Region,
  ScoreSettings,
  Seat,
  Stack,
  Stage,
  Track,
  TrackFrozen,
  Warmth,
} from './types.ts';

/**
 * The song's settings to change; `null` takes `finish`, `loop`, `keys`, `form` or `score` away.
 * Changing `key` changes the first of `keys` to match, and changing `keys` changes `key`.
 */
export type ProjectPatch = Partial<
  Pick<Project, 'title' | 'key' | 'notes' | 'cycle' | 'tempo' | 'meter' | 'markers' | 'chords' | 'sampleRate'>
> & {
  finish?: Finish | null;
  loop?: Loop | null;
  keys?: KeyPoint[] | null;
  form?: FormMark[] | null;
  score?: ScoreSettings | null;
  /** Console Warmth's settings; `null` takes them away (never switched on). */
  warmth?: Warmth | null;
  /** This song's MIDI controls, all of them; `null` or none takes them away. */
  midiMap?: MidiMapping[] | null;
};
/** A track's settings to change. Which stack it's in isn't one: `moveTrack` puts it in a stack or takes it out. */
export type TrackPatch = Partial<Omit<Track, 'id' | 'kind' | 'regions' | 'channel' | 'stack' | 'frozen'>>;
export type RegionPatch = Partial<Omit<Region, 'id' | 'notes' | 'cc'>>;
/** A channel's settings to change; `stage: null` takes it off its stage. */
export type ChannelPatch = Partial<Omit<Channel, 'inserts' | 'stage'>> & { stage?: Stage | null };
/** A bus's own settings: its name and color. Its fader, pan, sends and output are its channel's (`updateChannel`). */
export type BusPatch = Partial<Pick<Bus, 'name' | 'color'>>;
/** A stack's settings; `null` takes the color or the bus away, and a `volume` of 0 its level. */
export type StackPatch = { name?: string; color?: string | null; bus?: string | null; volume?: number };
/** A plugin's settings to change: `params` and `settings` are merged into its own. */
export type PluginPatch = {
  bypass?: boolean;
  params?: Record<string, number>;
  settings?: Record<string, string>;
  /** An installed plugin's identity, state and host (hosted.ts): the whole of it, in place of what it had. */
  hosted?: HostedPlugin;
};

export type Op =
  | { op: 'setProject'; patch: ProjectPatch }
  | { op: 'addTrack'; track: Track; index?: number }
  | { op: 'removeTrack'; track: string }
  /**
   * A track to a new place in the list (`index`: where it is once it's there). Left to itself it stays
   * in the stack it's in, or out of every stack: a place that would break that is moved to the nearest
   * that doesn't. `stack` puts it in that stack (among its tracks), `null` takes it out of its stack.
   * Its output is never changed.
   */
  | { op: 'moveTrack'; track: string; index: number; stack?: string | null }
  /**
   * Track stacks (stacks.ts). `addStack` gathers `tracks` (out of any stack they were in) at the first
   * one's place, as a new stack; `removeStack` leaves its tracks where they are, in no stack;
   * `moveStack` moves the block whole (`index`: where its first track is, counted without it). A
   * stack's `bus` is the bus its header controls: no track is routed by it.
   */
  | { op: 'addStack'; stack: Stack; tracks: string[] }
  | { op: 'updateStack'; stack: string; patch: StackPatch }
  | { op: 'removeStack'; stack: string }
  | { op: 'moveStack'; stack: string; index: number }
  | { op: 'updateTrack'; track: string; patch: TrackPatch }
  /** `target` is a track id, a bus id or "master". */
  | { op: 'updateChannel'; target: string; patch: ChannelPatch }
  | { op: 'addPlugin'; target: string; slot: 'inserts' | 'midiFx'; plugin: Plugin; index?: number }
  | { op: 'updatePlugin'; target: string; plugin: string; patch: PluginPatch }
  | { op: 'removePlugin'; target: string; plugin: string }
  | { op: 'movePlugin'; target: string; plugin: string; index: number }
  | { op: 'addBus'; bus: Bus }
  | { op: 'removeBus'; bus: string }
  | { op: 'updateBus'; bus: string; patch: BusPatch }
  /**
   * A bus to a new place in the mixer (bus-order.ts): `index`, where it is once it's there among the
   * buses as shown (0 first), or `before` or `after` another bus (its id), one of the three. Only
   * where it's shown changes, never the order the buses are listed or mixed in: nothing that's heard.
   */
  | { op: 'moveBus'; bus: string; index?: number; before?: string; after?: string }
  /** The buses shown in this order (their ids): those it leaves out after them, in the order they were shown. */
  | { op: 'orderBuses'; buses: string[] }
  | { op: 'addRegion'; track: string; region: Region }
  | { op: 'updateRegion'; track: string; region: string; patch: RegionPatch }
  | { op: 'removeRegion'; track: string; region: string }
  | { op: 'moveRegion'; from: string; to: string; region: string; start?: number }
  /**
   * A region cut in two at `at` (a tick of the song, inside it): the left half keeps its id, the right
   * half takes `id` (the caller's, new to the song), as the studio's Split does.
   */
  | { op: 'splitRegion'; track: string; region: string; at: number; id: string }
  /**
   * Bars across the whole song (arrange.ts): `insert` empty bars [from, to); `delete` [from, to);
   * `copy` [from, to) to `at`, what was there moving on; `move` [from, to) to `at`. Ticks, each on a
   * bar line. Worked out on the song where it's applied, so it never acts on an old copy.
   */
  | { op: 'arrange'; edit: 'insert' | 'delete' | 'copy' | 'move'; from: number; to: number; at?: number }
  | { op: 'setNotes'; track: string; region: string; notes: Note[] }
  | { op: 'addNotes'; track: string; region: string; notes: Note[] }
  /**
   * Replace only the notes that start in [from, to) (ticks from the region's start) with `notes`,
   * leaving the rest of the region as it is: how bars are written while someone edits elsewhere.
   */
  | { op: 'setNotesIn'; track: string; region: string; from: number; to: number; notes: Note[] }
  /** The same for the region's score marks. */
  | { op: 'setMarksIn'; track: string; region: string; from: number; to: number; marks: Mark[] }
  | { op: 'setCC'; track: string; region: string; lane: string; points: CCPoint[] }
  /**
   * `target` a track id, a bus id or "master"; no points removes the lane. A track's "dynamics" (0 to 1,
   * eased between its points whatever `curve` says) are kept with its Performance instrument.
   */
  | {
      op: 'setAutomation';
      target: string;
      param: string;
      points: [number, number][];
      mode?: AutomationMode;
      curve?: 'linear' | 'smooth';
    }
  | { op: 'addFile'; file: AudioFile }
  /**
   * A track frozen to a render (freeze.ts), the file listed with the song if it isn't yet; refused
   * when the track has changed since the render was made (its key isn't `frozen.key`). `null`:
   * unfrozen (the file stays with the song).
   */
  | {
      op: 'setFrozen';
      track: string;
      frozen: TrackFrozen | null;
      /** The render's file, and its plugin's other outputs' (`frozen.outputs`), added to the song's files. */
      file?: AudioFile;
      files?: AudioFile[];
    };

export class OpError extends Error {}

/** A patch type's fields as a set: the list is checked against the type both ways (one left out doesn't compile). */
function fields<T>() {
  return <const K extends readonly (keyof T & string)[]>(
    keys: K & ([Exclude<keyof T, K[number]>] extends [never] ? unknown : { missing: Exclude<keyof T, K[number]> }),
  ): ReadonlySet<string> => new Set<string>(keys);
}

type PatchOp = Extract<Op, { patch: unknown }>;

/**
 * The fields each operation's patch takes. One naming any other is refused, never spread into the
 * song: a raw operation from the agent or the command line that guessed (a bus's sends given to
 * `updateBus`) would otherwise be "applied" as nothing at all, or replace what it names (`tracks`
 * given to `setProject`, `regions` to `updateTrack`).
 */
const PATCH_FIELDS: { readonly [K in PatchOp['op']]: ReadonlySet<string> } = {
  setProject: fields<ProjectPatch>()([
    'title',
    'key',
    'notes',
    'cycle',
    'tempo',
    'meter',
    'markers',
    'chords',
    'sampleRate',
    'finish',
    'loop',
    'keys',
    'form',
    'score',
    'warmth',
    'midiMap',
  ]),
  updateTrack: fields<TrackPatch>()([
    'name',
    'color',
    'icon',
    'instrument',
    'articulations',
    'input',
    'armed',
    'inactive',
    'midiFx',
    'origin',
    'audioInput',
    'comment',
    'score',
  ]),
  updateChannel: fields<ChannelPatch>()([
    'volume',
    'pan',
    'mute',
    'solo',
    'sends',
    'output',
    'automation',
    'stage',
    'warmth',
  ]),
  updatePlugin: fields<PluginPatch>()(['bypass', 'params', 'settings', 'hosted']),
  updateBus: fields<BusPatch>()(['name', 'color']),
  updateRegion: fields<RegionPatch>()(['name', 'start', 'length', 'muted', 'color', 'audio', 'marks']),
  updateStack: fields<StackPatch>()(['name', 'color', 'bus', 'volume']),
};

/** What a track's patch may say and isn't heard: which stack it's in (`moveTrack`'s) and whether it's frozen (`setFrozen`'s). */
const UNHEARD_TRACK = new Set(['stack', 'frozen']);

/** A channel's fields, as given to the operation for the track or bus it belongs to. */
const CHANNEL_FIELDS = new Set([
  'volume',
  'pan',
  'mute',
  'solo',
  'sends',
  'output',
  'automation',
  'stage',
  'inserts',
  'warmth',
]);

function checkPatch(op: PatchOp): void {
  const patch: unknown = op.patch;
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch))
    throw new OpError(`${op.op} needs a "patch": an object of what to change`);
  const takes = PATCH_FIELDS[op.op];
  const others = Object.keys(patch).filter((k) => !takes.has(k) && !(op.op === 'updateTrack' && UNHEARD_TRACK.has(k)));
  if (!others.length) return;
  const named = others.map((k) => `"${k}"`).join(', ');
  const owner = op.op === 'updateBus' ? ['bus', op.bus] : op.op === 'updateTrack' ? ['track', op.track] : null;
  const hint =
    owner && others.some((k) => CHANNEL_FIELDS.has(k))
      ? `: a ${owner[0]}'s fader, pan, mute, sends, output and automation are its channel's (updateChannel, "target": "${owner[1]}"), its plugins addPlugin's`
      : '';
  throw new OpError(`${op.op} changes ${[...takes].join(', ')}; not ${named}${hint}`);
}

/** A bus's routing changed into a loop it wasn't in: refused, the loop named. */
function refuseLoop(before: Project, after: Project, bus: string): void {
  const loop = busLoop(after.buses, bus);
  if (!loop || busLoop(before.buses, bus)) return;
  const name = (id: string) => after.buses.find((b) => b.id === id)?.name ?? id;
  throw new OpError(
    `That would make a loop (${loop.map(name).join(' → ')}): a bus can't play into one that plays back into it`,
  );
}

const byStart = (a: Note, b: Note) => a.t - b.t || a.p - b.p;

function mapTrack(project: Project, id: string, fn: (t: Track) => Track): Project {
  const index = project.tracks.findIndex((t) => t.id === id);
  if (index < 0) throw new OpError(`No track "${id}"`);
  const tracks = project.tracks.slice();
  tracks[index] = fn(tracks[index] as Track);
  return { ...project, tracks };
}

/** A track whose music changed: if it came from a creation, the creation must take these notes. */
function edited(track: Track): Track {
  return track.origin && !track.origin.edited ? { ...track, origin: { ...track.origin, edited: true } } : track;
}

function mapRegion(track: Track, id: string, fn: (r: Region) => Region): Track {
  const index = track.regions.findIndex((r) => r.id === id);
  if (index < 0) throw new OpError(`No region "${id}" on track "${track.name}"`);
  const regions = track.regions.slice();
  regions[index] = fn(regions[index] as Region);
  return edited({ ...track, regions });
}

function mapChannel(project: Project, target: string, fn: (c: Channel) => Channel): Project {
  if (target === 'master') return { ...project, master: fn(project.master) };
  const bus = project.buses.findIndex((b) => b.id === target);
  if (bus >= 0) {
    const buses = project.buses.slice();
    const b = buses[bus] as Bus;
    buses[bus] = { ...b, channel: fn(b.channel) };
    return { ...project, buses };
  }
  return mapTrack(project, target, (t) => ({ ...t, channel: fn(t.channel) }));
}

function pluginSlot(project: Project, target: string, plugin: string): 'inserts' | 'midiFx' {
  const track = project.tracks.find((t) => t.id === target);
  return track?.midiFx.some((p) => p.id === plugin) ? 'midiFx' : 'inserts';
}

function mapPlugins(
  project: Project,
  target: string,
  slot: 'inserts' | 'midiFx',
  fn: (list: Plugin[]) => Plugin[],
): Project {
  if (slot === 'midiFx') return mapTrack(project, target, (t) => ({ ...t, midiFx: fn(t.midiFx) }));
  return mapChannel(project, target, (c) => ({ ...c, inserts: fn(c.inserts) }));
}

function move<T>(list: T[], from: number, to: number): T[] {
  const out = list.slice();
  const [item] = out.splice(from, 1);
  if (item !== undefined) out.splice(Math.max(0, Math.min(out.length, to)), 0, item);
  return out;
}

/** Whether the song has a stack of this id. */
const inStack = (project: Project, id: string | undefined): boolean =>
  !!id && (project.stacks?.some((s) => s.id === id) ?? false);

/** A track as it is in no stack. */
function unstacked(track: Track): Track {
  if (track.stack === undefined) return track;
  const { stack: _stack, ...rest } = track;
  return rest;
}

/** The song's stacks without those left with no track; no list at all when none is left. */
function tidyStacks(project: Project): Project {
  if (!project.stacks) return project;
  const used = new Set(project.tracks.map((t) => t.stack));
  const stacks = project.stacks.filter((s) => used.has(s.id));
  if (stacks.length && stacks.length === project.stacks.length) return project;
  const next: Project = { ...project, stacks };
  if (!stacks.length) delete next.stacks;
  return next;
}

export function applyOp(project: Project, op: Op): Project {
  if ('patch' in op && op.op in PATCH_FIELDS) checkPatch(op);
  switch (op.op) {
    case 'setProject': {
      const { finish, loop, keys, form, score, warmth, midiMap, ...rest } = op.patch;
      const next: Project = { ...project, ...rest };
      if (midiMap === null || midiMap?.length === 0) delete next.midiMap;
      else if (midiMap)
        next.midiMap = midiMap.slice(0, MIDI_MAP_MAX).map((m) => {
          const read = readMidiMapping(m);
          if (!read)
            throw new OpError(
              'midiMap entries are {port, channel, message: "cc"|"note"|"pb", number, target, param} (see MidiMapping)',
            );
          return read;
        });
      if (warmth === null) delete next.warmth;
      else if (warmth) next.warmth = warmth;
      if (finish === null) delete next.finish;
      else if (finish) next.finish = finish;
      if (loop === null) delete next.loop;
      else if (loop) next.loop = loop;
      if (form === null || form?.length === 0) delete next.form;
      else if (form) next.form = form.slice().sort((a, b) => a.tick - b.tick);
      if (score === null) delete next.score;
      else if (score) next.score = score;
      // the key text and the key signatures say the same: whichever changed sets the other
      if (keys !== undefined) {
        const sorted = (keys ?? []).slice().sort((a, b) => a.tick - b.tick);
        if (sorted.length) next.keys = sorted;
        else delete next.keys;
        next.key = textForKeys(sorted, rest.key !== undefined ? rest.key : project.key);
      } else if (rest.key !== undefined && project.keys) {
        const synced = keysForText(rest.key, project.keys);
        if (synced.length) next.keys = synced;
        else delete next.keys;
      }
      return next;
    }
    case 'addTrack': {
      if (project.tracks.some((t) => t.id === op.track.id)) throw new OpError(`Track "${op.track.id}" exists`);
      // (a track that says it's in a stack the song doesn't have is in none)
      const track = inStack(project, op.track.stack) ? op.track : unstacked(op.track);
      const tracks = project.tracks.slice();
      // in a stack: among its tracks (after them, when no place is said); else never inside one
      const block = track.stack ? stackBlocks(tracks).get(track.stack) : undefined;
      tracks.splice(settle(tracks, op.index ?? block?.end ?? tracks.length, track.stack), 0, track);
      return { ...project, tracks };
    }
    case 'removeTrack': {
      const gone = project.tracks.find((t) => t.id === op.track);
      if (!gone) throw new OpError(`No track "${op.track}"`);
      // (a stack goes with its last track; a frozen track's render, with the track)
      return letGoRenders(
        tidyStacks({ ...project, tracks: project.tracks.filter((t) => t.id !== op.track) }),
        renderFiles(gone.frozen),
      );
    }
    case 'moveTrack': {
      const from = project.tracks.findIndex((t) => t.id === op.track);
      if (from < 0) throw new OpError(`No track "${op.track}"`);
      if (typeof op.stack === 'string' && !inStack(project, op.stack)) throw new OpError(`No stack "${op.stack}"`);
      let track = project.tracks[from] as Track;
      if (op.stack === null) track = unstacked(track);
      else if (op.stack !== undefined && track.stack !== op.stack) track = { ...track, stack: op.stack };
      const rest = project.tracks.filter((_, i) => i !== from);
      const tracks = rest.slice();
      tracks.splice(settle(rest, op.index, track.stack, from), 0, track);
      return tidyStacks({ ...project, tracks });
    }
    case 'updateTrack':
      return mapTrack(project, op.track, (t) => {
        // (which stack it's in is `moveTrack`'s to change, and whether it's frozen `setFrozen`'s: a patch
        // that says otherwise is not heard)
        const {
          stack: _stack,
          frozen: _frozen,
          ...patch
        } = op.patch as TrackPatch & { stack?: unknown; frozen?: unknown };
        const next: Track = { ...t, ...patch };
        // active again: the song reads as if it never was switched off
        if (!next.inactive) delete next.inactive;
        // (an empty icon is the automatic one again: "" rather than undefined, which JSON would drop)
        if (!next.icon) delete next.icon;
        // (and empty comments are none: the song reads as if there never were any)
        if (!next.comment?.trim()) delete next.comment;
        return next;
      });
    case 'addStack': {
      if (!op.stack?.id || inStack(project, op.stack.id)) throw new OpError(`Stack "${op.stack?.id}" exists`);
      const wanted = new Set(op.tracks);
      if (!wanted.size) throw new OpError('A stack needs a track');
      for (const id of wanted) if (!project.tracks.some((t) => t.id === id)) throw new OpError(`No track "${id}"`);
      if (op.stack.bus !== undefined && !project.buses.some((b) => b.id === op.stack.bus))
        throw new OpError(`No bus "${op.stack.bus}"`);
      const members = project.tracks.filter((t) => wanted.has(t.id)).map((t) => ({ ...t, stack: op.stack.id }));
      const rest = project.tracks.filter((t) => !wanted.has(t.id));
      // at its first track's place, counted among the tracks that stay
      const first = project.tracks.findIndex((t) => wanted.has(t.id));
      const before = project.tracks.slice(0, first).filter((t) => !wanted.has(t.id)).length;
      const tracks = rest.slice();
      tracks.splice(settle(rest, before), 0, ...members);
      const stack: Stack = { id: op.stack.id, name: op.stack.name || 'Stack' };
      if (op.stack.color) stack.color = op.stack.color;
      if (op.stack.bus) stack.bus = op.stack.bus;
      if (typeof op.stack.volume === 'number' && Number.isFinite(op.stack.volume) && op.stack.volume !== 0)
        stack.volume = stackVolume(op.stack.volume);
      return tidyStacks({ ...project, tracks, stacks: [...(project.stacks ?? []), stack] });
    }
    case 'updateStack': {
      if (!inStack(project, op.stack)) throw new OpError(`No stack "${op.stack}"`);
      const { name, color, bus, volume } = op.patch;
      if (typeof bus === 'string' && !project.buses.some((b) => b.id === bus)) throw new OpError(`No bus "${bus}"`);
      if (volume !== undefined && (typeof volume !== 'number' || !Number.isFinite(volume)))
        throw new OpError(`A stack's level is a number of dB (got ${JSON.stringify(volume)})`);
      return {
        ...project,
        stacks: (project.stacks ?? []).map((s) => {
          if (s.id !== op.stack) return s;
          const next: Stack = { ...s };
          if (typeof name === 'string' && name) next.name = name;
          if (color === null) delete next.color;
          else if (typeof color === 'string' && color) next.color = color;
          if (bus === null) delete next.bus;
          else if (typeof bus === 'string') next.bus = bus;
          if (volume === 0) delete next.volume;
          else if (volume !== undefined) next.volume = stackVolume(volume);
          return next;
        }),
      };
    }
    case 'removeStack': {
      if (!inStack(project, op.stack)) throw new OpError(`No stack "${op.stack}"`);
      return tidyStacks({
        ...project,
        tracks: project.tracks.map((t) => (t.stack === op.stack ? unstacked(t) : t)),
        stacks: (project.stacks ?? []).filter((s) => s.id !== op.stack),
      });
    }
    case 'moveStack': {
      if (!inStack(project, op.stack)) throw new OpError(`No stack "${op.stack}"`);
      const members = project.tracks.filter((t) => t.stack === op.stack);
      const rest = project.tracks.filter((t) => t.stack !== op.stack);
      const tracks = rest.slice();
      const was = project.tracks.findIndex((t) => t.stack === op.stack);
      tracks.splice(settle(rest, op.index, undefined, was), 0, ...members);
      return { ...project, tracks };
    }
    case 'updateChannel': {
      const next = mapChannel(project, op.target, (c) => {
        const { stage, ...rest } = op.patch;
        const next: Channel = { ...c, ...rest };
        if (stage === null) delete next.stage;
        else if (stage) next.stage = stage;
        return next;
      });
      const { output, sends, stage } = op.patch;
      if (output !== undefined || sends !== undefined || stage) refuseLoop(project, next, op.target);
      return next;
    }
    case 'addPlugin':
      return mapPlugins(project, op.target, op.slot, (list) => {
        const out = list.slice();
        out.splice(op.index ?? out.length, 0, op.plugin);
        return out;
      });
    case 'updatePlugin':
      return mapPlugins(project, op.target, pluginSlot(project, op.target, op.plugin), (list) => {
        if (!list.some((p) => p.id === op.plugin)) throw new OpError(`No plugin "${op.plugin}"`);
        return list.map((p) =>
          p.id === op.plugin
            ? {
                ...p,
                bypass: op.patch.bypass ?? p.bypass,
                params: op.patch.params ? { ...p.params, ...op.patch.params } : p.params,
                ...(op.patch.settings || p.settings ? { settings: { ...p.settings, ...op.patch.settings } } : {}),
                ...(op.patch.hosted && p.type === 'hosted' ? { hosted: op.patch.hosted } : {}),
              }
            : p,
        );
      });
    case 'removePlugin':
      return mapPlugins(project, op.target, pluginSlot(project, op.target, op.plugin), (list) =>
        list.filter((p) => p.id !== op.plugin),
      );
    case 'movePlugin':
      return mapPlugins(project, op.target, pluginSlot(project, op.target, op.plugin), (list) =>
        move(
          list,
          list.findIndex((p) => p.id === op.plugin),
          op.index,
        ),
      );
    case 'addBus': {
      if (project.buses.some((b) => b.id === op.bus.id)) throw new OpError(`Bus "${op.bus.id}" exists`);
      const next = { ...project, buses: [...project.buses, op.bus] };
      refuseLoop(project, next, op.bus.id);
      return next;
    }
    case 'removeBus': {
      const unseat = (seat: Seat): Seat => ({ ...seat, sends: seat.sends.filter((s) => s.bus !== op.bus) });
      const unsend = (c: Channel): Channel => ({
        ...c,
        sends: c.sends.filter((s) => s.bus !== op.bus),
        output: c.output === op.bus ? 'master' : c.output,
        ...(c.stage ? { stage: { ...c.stage, near: unseat(c.stage.near), far: unseat(c.stage.far) } } : {}),
      });
      const next: Project = {
        ...project,
        buses: project.buses.filter((b) => b.id !== op.bus).map((b) => ({ ...b, channel: unsend(b.channel) })),
        tracks: project.tracks.map((t) => ({ ...t, channel: unsend(t.channel) })),
      };
      // a stack whose bus it was is a folder again
      if (project.stacks?.some((s) => s.bus === op.bus))
        next.stacks = project.stacks.map((s) => {
          if (s.bus !== op.bus) return s;
          const { bus: _bus, ...rest } = s;
          return rest;
        });
      // (and the mixer's order of them forgets it)
      return tidyBusOrder(next);
    }
    case 'updateBus':
      if (!project.buses.some((b) => b.id === op.bus)) throw new OpError(`No bus "${op.bus}"`);
      return {
        ...project,
        buses: project.buses.map((b) => (b.id === op.bus ? { ...b, ...op.patch } : b)),
      };
    case 'moveBus': {
      const shown = shownBuses(project);
      if (!shown.some((b) => b.id === op.bus)) throw new OpError(`No bus "${op.bus}"`);
      const given = (['index', 'before', 'after'] as const).filter((k) => op[k] !== undefined);
      if (given.length !== 1)
        throw new OpError(
          'moveBus takes one of "index" (its place among the buses, 0 first), "before" or "after" (another bus\'s id)',
        );
      const rest = shown.filter((b) => b.id !== op.bus).map((b) => b.id);
      let to: number;
      if (op.index !== undefined) {
        if (typeof op.index !== 'number' || !Number.isFinite(op.index))
          throw new OpError(`A bus's "index" is its place among the buses, 0 first (got ${JSON.stringify(op.index)})`);
        to = Math.max(0, Math.min(rest.length, Math.round(op.index)));
      } else {
        const other = op.before ?? op.after;
        if (other === op.bus) throw new OpError("A bus can't go before or after itself");
        const at = rest.indexOf(other as string);
        if (at < 0) throw new OpError(`No bus "${other}"`);
        to = op.before !== undefined ? at : at + 1;
      }
      rest.splice(to, 0, op.bus);
      return withBusOrder(project, rest);
    }
    case 'orderBuses': {
      if (!Array.isArray(op.buses)) throw new OpError('orderBuses needs "buses": their ids, in the order to show them');
      const named = new Set<string>();
      for (const id of op.buses) {
        if (typeof id !== 'string' || !project.buses.some((b) => b.id === id))
          throw new OpError(`No bus ${JSON.stringify(id)}`);
        if (named.has(id)) throw new OpError(`orderBuses names the bus "${id}" twice`);
        named.add(id);
      }
      const rest = shownBuses(project)
        .map((b) => b.id)
        .filter((id) => !named.has(id));
      return withBusOrder(project, [...op.buses, ...rest]);
    }
    case 'addRegion':
      return mapTrack(project, op.track, (t) =>
        edited({ ...t, regions: [...t.regions, { ...op.region, notes: op.region.notes.slice().sort(byStart) }] }),
      );
    case 'updateRegion':
      return mapTrack(project, op.track, (t) => mapRegion(t, op.region, (r) => ({ ...r, ...op.patch })));
    case 'removeRegion':
      return mapTrack(project, op.track, (t) => {
        if (!t.regions.some((r) => r.id === op.region)) throw new OpError(`No region "${op.region}"`);
        return edited({ ...t, regions: t.regions.filter((r) => r.id !== op.region) });
      });
    case 'moveRegion': {
      const source = project.tracks.find((t) => t.id === op.from);
      const region = source?.regions.find((r) => r.id === op.region);
      if (!source || !region) throw new OpError(`No region "${op.region}" on track "${op.from}"`);
      const moved = { ...region, start: op.start ?? region.start };
      if (op.from === op.to) {
        return mapTrack(project, op.from, (t) => mapRegion(t, op.region, () => moved));
      }
      const without = mapTrack(project, op.from, (t) =>
        edited({ ...t, regions: t.regions.filter((r) => r.id !== op.region) }),
      );
      return mapTrack(without, op.to, (t) => edited({ ...t, regions: [...t.regions, moved] }));
    }
    case 'splitRegion': {
      if (typeof op.id !== 'string' || !op.id) throw new OpError('splitRegion needs the right half\'s "id"');
      if (project.tracks.some((t) => t.regions.some((r) => r.id === op.id)))
        throw new OpError(`A region "${op.id}" exists already`);
      return mapTrack(project, op.track, (t) => {
        const region = t.regions.find((r) => r.id === op.region);
        if (!region) throw new OpError(`No region "${op.region}" on track "${t.name}"`);
        const at = Math.round(op.at);
        if (!Number.isFinite(at) || at <= region.start || at >= region.start + region.length)
          throw new OpError(
            `A split goes inside the region (ticks ${region.start + 1}–${region.start + region.length - 1})`,
          );
        const [left, right] = splitRegionAt(project, region, at, op.id);
        const sorted = (r: Region): Region => ({ ...r, notes: r.notes.slice().sort(byStart) });
        return edited({ ...t, regions: [...t.regions.filter((r) => r.id !== region.id), sorted(left), sorted(right)] });
      });
    }
    case 'arrange':
      return arrange(project, {
        edit: op.edit,
        from: op.from,
        to: op.to,
        ...(op.at !== undefined ? { at: op.at } : {}),
      });
    case 'setNotes':
      return mapTrack(project, op.track, (t) =>
        mapRegion(t, op.region, (r) => ({ ...r, notes: op.notes.slice().sort(byStart) })),
      );
    case 'addNotes':
      return mapTrack(project, op.track, (t) =>
        mapRegion(t, op.region, (r) => ({ ...r, notes: [...r.notes, ...op.notes].sort(byStart) })),
      );
    case 'setNotesIn':
      return mapTrack(project, op.track, (t) =>
        mapRegion(t, op.region, (r) => ({
          ...r,
          notes: [...r.notes.filter((n) => n.t < op.from || n.t >= op.to), ...op.notes].sort(byStart),
        })),
      );
    case 'setMarksIn':
      return mapTrack(project, op.track, (t) =>
        mapRegion(t, op.region, (r) => {
          const marks = [...(r.marks ?? []).filter((m) => m.t < op.from || m.t >= op.to), ...op.marks].sort(
            (a, b) => a.t - b.t,
          );
          const next: Region = { ...r, marks };
          if (!marks.length) delete next.marks;
          return next;
        }),
      );
    case 'setCC':
      return mapTrack(project, op.track, (t) =>
        mapRegion(t, op.region, (r) => {
          const cc = { ...r.cc };
          if (op.points.length) cc[op.lane] = op.points.slice().sort((a, b) => a[0] - b[0]);
          else delete cc[op.lane];
          return { ...r, cc };
        }),
      );
    case 'addFile':
      if (project.files?.some((f) => f.id === op.file.id)) return project;
      return { ...project, files: [...(project.files ?? []), op.file] };
    case 'setFrozen': {
      const t = project.tracks.find((x) => x.id === op.track);
      if (!t) throw new OpError(`No track "${op.track}"`);
      if (!op.frozen) {
        if (!t.frozen) return project;
        return letGoRenders(
          mapTrack(project, op.track, (x) => {
            const { frozen: _frozen, ...rest } = x;
            return rest;
          }),
          renderFiles(t.frozen),
        );
      }
      const frozen = op.frozen;
      if (frozenKeyOf(project, op.track) !== frozen.key)
        throw new OpError(`${t.name} has changed since it was rendered: freeze it again`);
      // (the render's file and its outputs', each added once)
      let withFile = project;
      for (const f of [...(op.file ? [op.file] : []), ...(op.files ?? [])])
        if (!withFile.files?.some((x) => x.id === f.id))
          withFile = { ...withFile, files: [...(withFile.files ?? []), f] };
      for (const id of renderFiles(frozen))
        if (!withFile.files?.some((f) => f.id === id)) throw new OpError(`No file "${id}"`);
      const next = mapTrack(withFile, op.track, (x) => ({
        ...x,
        frozen: {
          file: frozen.file,
          key: frozen.key,
          rate: frozen.rate,
          ...(frozen.outputs?.length ? { outputs: frozen.outputs.map((o) => ({ pair: o.pair, file: o.file })) } : {}),
        },
      }));
      return letGoRenders(next, renderFiles(t.frozen));
    }
    case 'setAutomation':
      // (a Performance part's dynamics are its instrument's: performance-player.ts)
      if (op.param === DYNAMICS)
        return mapTrack(project, op.target, (t) => {
          if (t.instrument.type !== 'performance' || !hasDynamics(t))
            throw new OpError(`${t.name} has no dynamics to move: it isn't on the Performance player`);
          return { ...t, instrument: withDynamics(t.instrument, op.points, op.mode) };
        });
      return mapChannel(project, op.target, (c) => {
        const others = (c.automation ?? []).filter((a) => a.param !== op.param);
        const prev = c.automation?.find((a) => a.param === op.param);
        if (!op.points.length) return { ...c, automation: others };
        const curve = op.curve ?? prev?.curve;
        const lane = {
          param: op.param,
          points: op.points.slice().sort((a, b) => a[0] - b[0]),
          mode: op.mode ?? prev?.mode ?? ('read' as const),
          ...(curve === 'smooth' ? { curve } : {}),
        };
        return { ...c, automation: [...others, lane] };
      });
    default: {
      const unknown: never = op;
      throw new OpError(`Unknown operation ${JSON.stringify(unknown)}`);
    }
  }
}

export function applyOps(project: Project, ops: readonly Op[]): Project {
  return ops.reduce(applyOp, project);
}

/** Find a track by id, by exact name, or by a name it starts with (case aside). */
export function findTrack(project: Project, ref: string): Track | undefined {
  const lower = ref.toLowerCase();
  return (
    project.tracks.find((t) => t.id === ref) ??
    project.tracks.find((t) => t.name.toLowerCase() === lower) ??
    project.tracks.find((t) => t.name.toLowerCase().startsWith(lower))
  );
}

/**
 * A frozen track's render let go (the track unfrozen, frozen again to another render, or gone): its
 * entry leaves the song's files, unless something else in the song still names it (a region, a
 * Sampler, another frozen track…). Undo brings it back with the rest of the song; the host deletes the
 * file itself only once it has gone unused a good while (host-renders.ts).
 */
/** A render's files the song no longer names, let go of (letGoRender, each). */
function letGoRenders(project: Project, files: readonly string[]): Project {
  return files.reduce((p, f) => letGoRender(p, f), project);
}

function letGoRender(project: Project, file: string | undefined): Project {
  if (!file || !project.files?.some((f) => f.id === file)) return project;
  const { files, ...rest } = project;
  if (JSON.stringify(rest).includes(JSON.stringify(file))) return project;
  return { ...project, files: (files ?? []).filter((f) => f.id !== file) };
}
