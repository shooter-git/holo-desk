/**
 * Copies inside a song: a track duplicated (with or without its parts), or a stack with its bus. The
 * studio's Duplicate (its menus and Ctrl D), the agent's `track_add` (`copy_of`) and `holo track
 * duplicate` all make them here, so a copy is the same whichever made it.
 *
 * A copy is a new thing that sounds the same: new ids for the track, its regions, its plugins (MIDI
 * effects and inserts) and its articulations, its automation and its notes pointing at its own; the
 * same instrument, output, sends, side-chain sources, comments and files (a song's files are never
 * changed in place, so sharing them is safe). What points at the original (another track's side
 * chain from it, the score's groups) stays with the original. A frozen copy keeps the render, its key
 * worked out again for its new plugin ids, so it plays frozen as the original does.
 */
import {
  type AutomationLane,
  applyOps,
  type Bus,
  type Channel,
  freezeKey,
  newId,
  type Op,
  type Plugin,
  type Project,
  type Region,
  type Stack,
  type Track,
} from '@holo/session';

/** The next free name for a copy: "Violins" → "Violins 2", "Violins 2" → "Violins 3". */
export function copyName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  const m = /^(.*?)\s+(\d+)$/.exec(name.trim());
  const base = m ? (m[1] as string) : name.trim();
  for (let n = m ? Number(m[2]) + 1 : 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** A plugin copied with a new id, remembered so automation can follow it. */
function plugins(list: readonly Plugin[], ids: Map<string, string>): Plugin[] {
  return list.map((p) => {
    const id = newId('fx');
    ids.set(p.id, id);
    return { ...structuredClone(p), id };
  });
}

/** A channel copied: its plugins new, its `fx:` lanes on them, sends, output and the rest as they were. */
function channelCopy(channel: Channel, ids: Map<string, string>): Channel {
  const inserts = plugins(channel.inserts, ids);
  const out: Channel = { ...structuredClone(channel), inserts };
  if (channel.automation)
    out.automation = channel.automation.map((a): AutomationLane => {
      if (!a.param.startsWith('fx:')) return structuredClone(a);
      const [, id = '', ...rest] = a.param.split(':');
      return { ...structuredClone(a), param: `fx:${ids.get(id) ?? id}:${rest.join(':')}` };
    });
  return out;
}

export interface DuplicateOptions {
  /** With its regions (true, the default), or its sound alone with empty lanes. */
  parts?: boolean;
}

/** A track copied as a new one: what `duplicateTracks` adds. `output`: a bus id to send it to instead. */
function trackCopy(
  track: Track,
  name: string,
  options: DuplicateOptions,
  stack?: string | null,
  output?: string,
): Track {
  const fx = new Map<string, string>();
  const arts = new Map(track.articulations.map((a) => [a.id, newId('art')]));
  const regions: Region[] =
    options.parts === false
      ? []
      : track.regions.map((r) => ({
          ...structuredClone(r),
          id: newId('rgn'),
          notes: r.notes.map((n) => {
            const note = structuredClone(n);
            if (note.art) note.art = arts.get(note.art) ?? note.art;
            return note;
          }),
        }));
  const copy: Track = {
    ...structuredClone(track),
    id: newId('trk'),
    name,
    armed: false,
    articulations: track.articulations.map((a) => ({ ...structuredClone(a), id: arts.get(a.id) ?? newId('art') })),
    midiFx: plugins(track.midiFx, fx),
    channel: channelCopy(track.channel, fx),
    regions,
  };
  if (output) copy.channel.output = output;
  if (stack === null) delete copy.stack;
  else if (stack) copy.stack = stack;
  // (a render of its parts: without them, it plays live)
  if (options.parts === false) delete copy.frozen;
  return copy;
}

export interface Duplicated {
  ops: Op[];
  /** Each copy: the track it came from, its id and name. */
  made: { from: string; id: string; name: string }[];
  /** What was said about it: a frozen copy kept frozen, a stack's bus copied. */
  notes: string[];
}

/** A frozen copy's render re-keyed for its own plugin ids, so it plays frozen, as the original does. */
function rekeyFrozen(project: Project, ops: Op[], copies: Track[]): void {
  const frozen = copies.filter((t) => t.frozen);
  if (!frozen.length) return;
  const after = applyOps(project, ops);
  for (const t of frozen) {
    const key = freezeKey(after, t.id);
    if (key && t.frozen) t.frozen = { ...t.frozen, key };
  }
}

/**
 * Tracks duplicated, each copy right under its original (in the same stack), in the song's order: one
 * change. Throws an Error for a track the song doesn't have.
 */
export function duplicateTracks(project: Project, ids: readonly string[], options: DuplicateOptions = {}): Duplicated {
  if (!ids.length) throw new Error('Say which track to duplicate');
  const wanted = new Set(ids);
  for (const id of wanted) if (!project.tracks.some((t) => t.id === id)) throw new Error(`No track "${id}"`);
  const names = project.tracks.map((t) => t.name);
  const ops: Op[] = [];
  const made: Duplicated['made'] = [];
  const copies: Track[] = [];
  // (from the last up, so each copy's place is counted before the copies above it go in)
  const order = project.tracks.map((t, i) => [t, i] as const).filter(([t]) => wanted.has(t.id));
  for (const [track, index] of order.slice().reverse()) {
    const name = copyName(track.name, names);
    names.push(name);
    const copy = trackCopy(track, name, options);
    copies.push(copy);
    ops.push({ op: 'addTrack', track: copy, index: index + 1 });
    made.unshift({ from: track.id, id: copy.id, name });
  }
  rekeyFrozen(project, ops, copies);
  const notes: string[] = [];
  const kept = copies.filter((t) => t.frozen).map((t) => t.name);
  if (kept.length)
    notes.push(`${kept.join(', ')} ${kept.length === 1 ? 'plays' : 'play'} frozen, as the original does`);
  return { ops, made, notes };
}

/**
 * A stack duplicated as a new stack under it: its tracks (with or without their parts) and, when it
 * has one, its bus, the copies' outputs on the new bus. One change.
 */
export function duplicateStack(project: Project, stackId: string, options: DuplicateOptions = {}): Duplicated {
  const stack = project.stacks?.find((s) => s.id === stackId);
  if (!stack) throw new Error(`No stack "${stackId}"`);
  const members = project.tracks.filter((t) => t.stack === stackId);
  if (!members.length) throw new Error(`The stack "${stack.name}" has no tracks`);
  const ops: Op[] = [];
  const notes: string[] = [];
  const next: Stack = {
    ...structuredClone(stack),
    id: newId('stk'),
    name: copyName(stack.name, project.stacks?.map((s) => s.name) ?? []),
  };
  let busId: string | undefined;
  const oldBus = stack.bus ? project.buses.find((b) => b.id === stack.bus) : undefined;
  if (oldBus) {
    const bus: Bus = {
      ...structuredClone(oldBus),
      id: newId('bus'),
      name: copyName(
        oldBus.name,
        project.buses.map((b) => b.name),
      ),
      channel: channelCopy(oldBus.channel, new Map()),
    };
    busId = bus.id;
    next.bus = bus.id;
    ops.push({ op: 'addBus', bus });
    notes.push(`its bus copied as ${bus.name}`);
  } else delete next.bus;
  // (after the stack's last track: the new stack's tracks go in as loose tracks, then are stacked)
  const last = Math.max(...members.map((t) => project.tracks.indexOf(t)));
  const names = project.tracks.map((t) => t.name);
  const copies = members.map((t) => {
    const name = copyName(t.name, names);
    names.push(name);
    return trackCopy(t, name, options, null, oldBus && t.channel.output === oldBus.id ? busId : undefined);
  });
  copies.forEach((c, i) => {
    ops.push({ op: 'addTrack', track: c, index: last + 1 + i });
  });
  ops.push({ op: 'addStack', stack: next, tracks: copies.map((c) => c.id) });
  rekeyFrozen(project, ops, copies);
  return {
    ops,
    made: copies.map((c, i) => ({ from: (members[i] as Track).id, id: c.id, name: c.name })),
    notes,
  };
}

// ---- effects and chains copied and pasted ----

type Slot = 'inserts' | 'midiFx';

/** A track's, a bus's or Stereo Out's ("master") channel and name, or null. */
function channelAt(project: Project, target: string): { name: string; channel: Channel; midi: Plugin[] | null } | null {
  if (target === 'master') return { name: 'Stereo Out', channel: project.master, midi: null };
  const track = project.tracks.find((t) => t.id === target);
  if (track) return { name: track.name, channel: track.channel, midi: track.midiFx };
  const bus = project.buses.find((b) => b.id === target);
  return bus ? { name: bus.name, channel: bus.channel, midi: null } : null;
}

/** What's on the clipboard: plugins as they were where they were copied, with their automation. */
export interface CopiedPlugins {
  /** The song they came from. */
  song: string;
  /** Where they came from, by name ("Vocal"), and its id. */
  from: string;
  target: string;
  slot: Slot;
  /** A whole chain (pasted in its place), or plugins one by one. */
  chain: boolean;
  plugins: Plugin[];
  /** Their `fx:` lanes where they were (pasted only on request, in the same song). */
  automation: AutomationLane[];
}

/**
 * Plugins copied from a channel: some by id, or its whole chain of a slot (`ids` null). Throws an
 * Error for a target or plugin the song doesn't have.
 */
export function copyPlugins(
  project: Project,
  target: string,
  ids: readonly string[] | null,
  slot?: Slot,
): CopiedPlugins {
  const at = channelAt(project, target);
  if (!at) throw new Error(`No track or bus "${target}"`);
  const inMidi = (id: string) => at.midi?.some((p) => p.id === id) ?? false;
  const which: Slot = slot ?? (ids?.length && inMidi(ids[0] as string) ? 'midiFx' : 'inserts');
  const list = which === 'midiFx' ? (at.midi ?? []) : at.channel.inserts;
  const plugins = ids === null ? list : ids.map((id) => list.find((p) => p.id === id));
  if (plugins.some((p) => !p)) throw new Error(`${at.name} has no such plugin there`);
  if (!plugins.length) throw new Error(`${at.name} has no ${which === 'midiFx' ? 'MIDI effects' : 'plugins'} to copy`);
  const chosen = new Set((plugins as Plugin[]).map((p) => p.id));
  return {
    song: project.id,
    from: at.name,
    target,
    slot: which,
    chain: ids === null,
    plugins: structuredClone(plugins as Plugin[]),
    automation: structuredClone(
      (at.channel.automation ?? []).filter((a) => chosen.has(a.param.split(':')[1] ?? '') && a.param.startsWith('fx:')),
    ),
  };
}

export interface PasteOptions {
  /** "add" puts them in (at `index`, else after the rest); "over" replaces the plugin `over`; "replace" the whole chain. */
  mode?: 'add' | 'over' | 'replace';
  over?: string;
  index?: number;
  /** Their automation too (in the song they were copied in only). */
  automation?: boolean;
}

export interface Pasted {
  ops: Op[];
  /** The plugins as pasted (their new ids). */
  plugins: Plugin[];
  /** What was said of it: a side chain cleared, a curve's recording to bring along. */
  notes: string[];
  /** Plugins whose recording (a Wow & Flutter curve) is in the other song's files: the studio copies it over. */
  files: { plugin: string; file: string }[];
}

/**
 * Copied plugins pasted onto a channel, each with a new id, as one change: their params, bypass and
 * settings as they were. A side chain from a track or bus this song doesn't have is cleared (said);
 * an impulse response or kit from a pack is kept (the Library offers a pack that isn't installed); a
 * Wow & Flutter curve's recording from another song is listed in `files`, to be copied with it.
 */
export function pasteOps(project: Project, copied: CopiedPlugins, target: string, options: PasteOptions = {}): Pasted {
  const at = channelAt(project, target);
  if (!at) throw new Error(`No track or bus "${target}"`);
  const slot = copied.slot;
  if (slot === 'midiFx' && !at.midi) throw new Error(`MIDI effects go on a track: ${at.name} is a bus`);
  const list = slot === 'midiFx' ? (at.midi ?? []) : at.channel.inserts;
  const mode = options.mode ?? 'add';
  const sameSong = copied.song === project.id;
  const notes: string[] = [];
  const files: Pasted['files'] = [];
  const ids = new Map<string, string>();
  const plugins = copied.plugins.map((p): Plugin => {
    const id = newId('fx');
    ids.set(p.id, id);
    const copy: Plugin = { ...structuredClone(p), id };
    const side = copy.settings?.sidechain;
    const known = side && (project.tracks.some((t) => t.id === side) || project.buses.some((b) => b.id === side));
    if (side && (!known || side === target) && copy.settings) {
      const { sidechain: _gone, ...rest } = copy.settings;
      copy.settings = rest;
      notes.push(
        side === target
          ? `its side chain was ${at.name} itself: it listens to its own sound now`
          : 'its side chain was a track this song doesn’t have: it listens to its own sound now',
      );
    }
    const curve = copy.type === 'wow' ? copy.settings?.curve : undefined;
    if (curve && !project.files?.some((f) => f.id === curve)) files.push({ plugin: id, file: curve });
    return copy;
  });
  const ops: Op[] = [];
  let index = options.index;
  if (mode === 'over') {
    const over = list.findIndex((p) => p.id === options.over);
    if (over < 0) throw new Error(`${at.name} has no such plugin to paste over`);
    ops.push({ op: 'removePlugin', target, plugin: options.over as string });
    index = over;
  } else if (mode === 'replace') {
    for (const p of list) ops.push({ op: 'removePlugin', target, plugin: p.id });
    index = 0;
  }
  plugins.forEach((plugin, i) => {
    ops.push({ op: 'addPlugin', target, slot, plugin, ...(index !== undefined ? { index: index + i } : {}) });
  });
  if (options.automation) {
    if (!sameSong) notes.push('its automation stays in the song it was copied from');
    else
      for (const lane of copied.automation) {
        const [, id = '', ...rest] = lane.param.split(':');
        const to = ids.get(id);
        if (to)
          ops.push({
            op: 'setAutomation',
            target,
            param: `fx:${to}:${rest.join(':')}`,
            points: lane.points,
            mode: lane.mode,
            ...(lane.curve ? { curve: lane.curve } : {}),
          });
      }
  }
  return { ops, plugins, notes: [...new Set(notes)], files };
}

/**
 * A plugin moved to another place: in its own chain, or onto another track or bus (its id kept, its
 * automation going with it, a side chain from where it lands cleared). `index`: its place there
 * (else after the rest). One change. Throws an Error for a move that can't be made.
 */
export function movePluginOps(project: Project, from: string, plugin: string, to: string, index?: number): Pasted {
  const copied = copyPlugins(project, from, [plugin]);
  const p = copied.plugins[0] as Plugin;
  const there = channelAt(project, to);
  if (!there) throw new Error(`No track or bus "${to}"`);
  if (copied.slot === 'midiFx' && !there.midi) throw new Error(`MIDI effects go on a track: ${there.name} is a bus`);
  if (from === to) {
    const list = copied.slot === 'midiFx' ? (there.midi ?? []) : there.channel.inserts;
    const at = Math.max(0, Math.min(list.length - 1, index ?? list.length - 1));
    return { ops: [{ op: 'movePlugin', target: to, plugin, index: at }], plugins: [p], notes: [], files: [] };
  }
  const notes: string[] = [];
  const moved: Plugin = structuredClone(p);
  if (moved.settings?.sidechain === to) {
    const { sidechain: _gone, ...rest } = moved.settings;
    moved.settings = rest;
    notes.push(`its side chain was ${there.name} itself: it listens to its own sound now`);
  }
  const ops: Op[] = [
    { op: 'removePlugin', target: from, plugin },
    { op: 'addPlugin', target: to, slot: copied.slot, plugin: moved, ...(index !== undefined ? { index } : {}) },
  ];
  for (const lane of copied.automation) {
    ops.push({ op: 'setAutomation', target: from, param: lane.param, points: [] });
    ops.push({
      op: 'setAutomation',
      target: to,
      param: lane.param,
      points: lane.points,
      mode: lane.mode,
      ...(lane.curve ? { curve: lane.curve } : {}),
    });
  }
  return { ops, plugins: [moved], notes, files: [] };
}
