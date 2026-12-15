/**
 * A song's stems: the mix, split into a file for each track. A stem is an ordinary render of the
 * song with every other track switched off (inactive, so its instruments aren't even loaded) and
 * without the song's finish, so each stem carries its own share of the buses it's sent to (its
 * reverb comes with it), and the stems, added together, are the mix before the finish.
 *
 * A track another one's plugin listens to (a side chain: the kick a bass ducks to) plays on in that
 * stem, unheard, so the plugin does what it does in the mix.
 *
 * That sum is exact unless something reacts to how loud the mix is as a whole: `stemWarnings` says
 * what in a song does. The studio's dialog, the host's job, `holo render-audio --stems` and a project's
 * own build (its layers: `build.stems`) all read the stems here.
 */
import { type Channel, type Plugin, type Project, pluginDef, sidechainOf, type Track } from '@holo/session';

/** What a stem is of: each track alone, or each stack's tracks together (and each loose track alone). */
export type StemsBy = 'tracks' | 'stacks';
export const isStemsBy = (v: unknown): v is StemsBy => v === 'tracks' || v === 'stacks';

export interface Stem {
  /** What it's a stem of: the track's name, or the stack's. */
  name: string;
  /** Its file in the archive: numbered in the song's order, so they sort as the tracks do. */
  file: string;
  /** The ids of the tracks heard in it. */
  tracks: string[];
  /** The song as this stem renders it. */
  song: Project;
}

/** MIDI effects that play without a note being written (a part can be all theirs). */
const PLAYS_ALONE = new Set(['drummer']);

/** Whether a track has anything to be heard: a region that isn't muted, or an effect that plays by itself. */
function sounds(t: Track): boolean {
  return (
    t.regions.some((r) => !r.muted && (r.audio !== undefined || r.notes.length > 0)) ||
    t.midiFx.some((p) => !p.bypass && PLAYS_ALONE.has(p.type))
  );
}

/** The tracks the mix is made of: on, not muted (the soloed ones alone while any is soloed), with something to play. */
export function stemTracks(project: Project): Track[] {
  const on = project.tracks.filter((t) => !t.inactive);
  const solo = on.some((t) => t.channel.solo);
  return on.filter((t) => (solo ? t.channel.solo : !t.channel.mute) && sounds(t));
}

/** A name as a file's: what a file system and a ZIP both take, never empty. */
const fileName = (name: string): string =>
  name
    .replace(/[^\w .()'-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'Track';

/** The tracks of the mix in the groups their stems are made of: each alone, or a stack's together. */
function stemGroups(project: Project, by: StemsBy): { name: string; tracks: Track[] }[] {
  const heard = stemTracks(project);
  if (by === 'tracks') return heard.map((t) => ({ name: t.name, tracks: [t] }));
  const stacks = new Map((project.stacks ?? []).map((s) => [s.id, s]));
  const out: { name: string; tracks: Track[] }[] = [];
  const made = new Map<string, { name: string; tracks: Track[] }>();
  for (const t of heard) {
    const stack = t.stack ? stacks.get(t.stack) : undefined;
    if (!stack) {
      out.push({ name: t.name, tracks: [t] });
      continue;
    }
    // (a stack's stem sits where the first of its tracks that's heard does)
    let group = made.get(stack.id);
    if (!group) {
      group = { name: stack.name, tracks: [] };
      made.set(stack.id, group);
      out.push(group);
    }
    group.tracks.push(t);
  }
  return out;
}

/** The kind of file a stem is: a 24-bit WAV (or float, from the terminal), or a 24-bit FLAC. */
export type StemFormat = 'wav' | 'flac';

/**
 * The song's stems, in the song's order: one for each track the mix is made of, or (`by` stacks)
 * one for each stack, its tracks together, and one for each track in no stack. Their files end
 * `.wav`, or `.flac` for FLAC.
 */
export function stemSongs(project: Project, by: StemsBy = 'tracks', format: StemFormat = 'wav'): Stem[] {
  const groups = stemGroups(project, by);
  const width = Math.max(2, String(groups.length).length);
  const taken = new Set<string>();
  return groups.map((group, i) => {
    let file = `${String(i + 1).padStart(width, '0')} ${fileName(group.name)}.${format}`;
    // (two of one name: the number tells them apart already, but never two files of one name)
    for (let n = 2; taken.has(file.toLowerCase()); n++)
      file = `${String(i + 1).padStart(width, '0')} ${fileName(group.name)} ${n}.${format}`;
    taken.add(file.toLowerCase());
    const mine = new Set(group.tracks.map((t) => t.id));
    const heard = listenedTo(project, group.tracks);
    const { finish: _finish, ...rest } = project;
    const song: Project = {
      ...rest,
      // every other track is switched off: not played, and nothing of it loaded; but one that a
      // plugin in this stem listens to plays on, unheard
      tracks: project.tracks.map((t) =>
        mine.has(t.id)
          ? { ...t, channel: { ...t.channel, mute: false, solo: false } }
          : heard.has(t.id) && !t.inactive
            ? unheard(t)
            : { ...t, inactive: true, channel: { ...t.channel, solo: false } },
      ),
    };
    return { name: group.name, file, tracks: group.tracks.map((t) => t.id), song };
  });
}

/** The buses a track's sound gets to: where it goes and what it's sent to, and on from each of those. */
function reached(project: Project, track: Track): Set<string> {
  const seen = new Set<string>();
  const from = (c: Channel) => {
    for (const id of [c.output, ...c.sends.map((s) => s.bus)]) {
      if (id === 'master' || seen.has(id)) continue;
      seen.add(id);
      const bus = project.buses.find((b) => b.id === id);
      if (bus) from(bus.channel);
    }
  };
  from(track.channel);
  return seen;
}

/** The plugins that work on a stem's sound: its tracks', those of the buses it gets to, and the master's. */
function stemPlugins(project: Project, tracks: readonly Track[]): Plugin[] {
  const buses = new Set<string>();
  for (const t of tracks) for (const id of reached(project, t)) buses.add(id);
  return [
    ...tracks.flatMap((t) => t.channel.inserts),
    ...project.buses.filter((b) => buses.has(b.id)).flatMap((b) => b.channel.inserts),
    ...project.master.inserts,
  ].filter((p) => !p.bypass);
}

/** The tracks (by id) that a stem's plugins listen to: their side chains' sources. */
function listenedTo(project: Project, tracks: readonly Track[]): Set<string> {
  const out = new Set<string>();
  for (const p of stemPlugins(project, tracks)) {
    const id = sidechainOf(p);
    if (id && project.tracks.some((t) => t.id === id)) out.add(id);
  }
  return out;
}

/**
 * A track played for a side chain alone: everything before its fader as in the mix (what the side
 * chain hears), and nothing after it. It is muted (a mute is at once: a fader brought down takes a
 * moment to get there, and a note at the very start would be heard on the way), with no sends from
 * before the fader either.
 */
function unheard(t: Track): Track {
  const { stage: _stage, ...channel } = t.channel;
  return { ...t, channel: { ...channel, mute: true, solo: false, sends: [] } };
}

/** A plugin that turns the level up or down by how loud what reaches it is. */
const reacts = (p: Plugin): boolean => !p.bypass && pluginDef(p.type)?.category === 'Dynamics';

/**
 * Why a song's stems won't add up to its bounce exactly, in words for whoever exports them: its
 * finish, and anything on the master, or on a bus more than one stem reaches, that reacts to level.
 * Empty when they add up to the mix.
 */
export function stemWarnings(project: Project, by: StemsBy = 'tracks'): string[] {
  const out: string[] = [];
  const groups = stemGroups(project, by);
  if (project.finish)
    out.push(
      'The song’s finish (its mastering) isn’t on the stems: they’re the mix before it, so together they’re quieter than the bounce.',
    );
  const plural = (names: string[]) =>
    names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  const master = project.master.inserts.filter(reacts).map((p) => pluginDef(p.type)?.name ?? p.type);
  if (master.length)
    out.push(
      `${plural(master)} on Stereo Out ${master.length > 1 ? 'work' : 'works'} on the whole mix (a new song has a Limiter there). Each stem goes through ${master.length > 1 ? 'them' : 'it'} alone: wherever ${master.length > 1 ? 'they turn' : 'it turns'} the mix down, the stems won’t add up to it exactly.`,
    );
  for (const bus of project.buses) {
    const fx = bus.channel.inserts.filter(reacts).map((p) => pluginDef(p.type)?.name ?? p.type);
    if (!fx.length) continue;
    // (the stems that get there: a stack's tracks, exported together, go through it together as in the mix)
    const reaching = groups.filter((g) => g.tracks.some((t) => reached(project, t).has(bus.id)));
    if (reaching.length < 2) continue;
    out.push(
      `${plural(fx)} on ${bus.name} ${fx.length > 1 ? 'react' : 'reacts'} to ${plural(reaching.map((g) => g.name))} together. In the stems each goes through alone, so they won’t add up to the mix exactly.`,
    );
  }
  // a side chain from a bus: what reaches that bus isn't in every stem (a side chain from a track
  // is: the track plays on in the stem, unheard)
  const said = new Set<string>();
  for (const group of groups) {
    for (const p of stemPlugins(project, group.tracks)) {
      const bus = project.buses.find((b) => b.id === sidechainOf(p));
      if (!bus || said.has(p.id)) continue;
      said.add(p.id);
      out.push(
        `${pluginDef(p.type)?.name ?? p.type} listens to the ${bus.name} bus (its side chain). In the stems of tracks that don’t reach that bus it hears nothing, so they won’t add up to the mix exactly: a side chain from a track does.`,
      );
    }
  }
  return out;
}
