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
