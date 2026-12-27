/**
 * Frozen tracks: a track's instrument, MIDI effects and insert plugins (with their automation)
 * rendered once to one of the song's files, which the track then plays instead, for as long as that
 * render is still what the track would play. Its fader, pan, mute, solo, sends, stage seat and mixer
 * automation stay live. It costs next to nothing to play, and it's a recording: a phone plays it from
 * its storage too.
 *
 * What a render plays is named by a key (freezeKey): the track's instrument, articulations, MIDI
 * effects, regions, insert plugins and their automation, the song's tempo, meter, keys, form,
 * performance settings and rate, and the same of any track a plugin of it listens to. A track whose
 * key is no longer the one rendered (it was edited) plays live again, until it's frozen afresh. The
 * engine and the instruments' packs aren't in it: a frozen track keeps the sound it was frozen with,
 * as a recording does.
 *
 * The key is taken from the track as a song read from its file would have it (normalizedTrack), its
 * values in a fixed order, leaving out what doesn't sound (names, colours, ids, the score's spelling),
 * so the studio's copy of the song and the host's agree; and it's kept with the parts that sound, so
 * moving a fader works nothing out again.
 */
import type { PlaysHosted } from './form.ts';
import { type HostedPlugin, hostedPlugins, hostedSound } from './hosted.ts';
import { soundingInstrument } from './performance-player.ts';
import { sidechainOf } from './plugins.ts';
import { hexOf, sha256 } from './sha256.ts';
import type { AudioFile, Plugin, Project, Track, TrackFrozen } from './types.ts';
import { normalizedTrack, projectEnd } from './validate.ts';

/** The key's own version: a change to what's in it makes every frozen track play live again. */
export const FREEZE_V = 1;

/**
 * MIDI effects that play on their own while the song runs (Session Drummer): a track with one plays
 * to the song's end, whatever its regions, and its render is that long (the song's end is in its key).
 */
export const PLAYS_ALONE: ReadonlySet<string> = new Set(['drummer']);

/** Whether a track plays on its own as the song runs (PLAYS_ALONE). */
export function playsAlone(t: Track): boolean {
  return t.midiFx.some((p) => !p.bypass && PLAYS_ALONE.has(p.type));
}

/** A value as text, its keys in order (and nothing undefined): the same value always reads the same. */
function stable(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

/** What of a track sounds, through its plugins: as reading the song would have it, nothing that's only seen. */
function sounding(t: Track): unknown {
  const n = normalizedTrack(t);
  const plugin = (p: Plugin) => (p.hosted ? { ...p, hosted: hostedSound(p.hosted) } : p);
  return {
    kind: n.kind,
    instrument:
      n.instrument.type === 'plugin'
        ? {
            type: 'plugin',
            channel: n.instrument.channel ?? 1,
            sound: hostedSound(n.instrument),
            // (its other outputs into buses of their own: each its own render, so which are is in it)
            ...(n.instrument.outputs?.length ? { outputs: n.instrument.outputs.map((o) => o.pair) } : {}),
          }
        : // (its dynamics' mode is only how the studio records over them, unless they're off)
          soundingInstrument(n.instrument),
    // (an articulation's id is what its notes name; its name is only shown)
    articulations: n.articulations.map((a) => ({ id: a.id, instrument: a.instrument })),
    midiFx: n.midiFx.map(plugin),
    inserts: n.channel.inserts.map(plugin),
    // (Touch, Latch and Write play as Read: only how the studio records over a lane, not its sound)
    fx: (n.channel.automation ?? [])
      .filter((lane) => lane.param.startsWith('fx:'))
      .map((lane) => (lane.mode === 'off' || lane.mode === 'read' ? lane : { ...lane, mode: 'read' })),
    regions: n.regions.map((r) => ({
      start: r.start,
      length: r.length,
      muted: r.muted,
      notes: r.notes.map(({ n: _spelling, ...note }) => note),
      cc: r.cc,
      audio: r.audio,
    })),
  };
}

/** The tracks and buses a track's plugins listen to (side chains), by id. */
function listensTo(t: Track): string[] {
  const out: string[] = [];
  for (const p of t.channel.inserts) {
    if (p.bypass) continue;
    const id = sidechainOf(p);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * The tracks a track's render needs besides itself: those its plugins listen to, and those theirs
 * listen to, on (by id; buses aren't followed: a track that listens to one isn't frozen).
 */
export function keySources(project: Project, id: string): string[] {
  const out: string[] = [];
  const visit = (t: Track) => {
    for (const s of listensTo(t)) {
      if (s === id || out.includes(s)) continue;
      const source = project.tracks.find((x) => x.id === s);
      if (!source) continue;
      out.push(s);
      visit(source);
    }
  };
  const t = project.tracks.find((x) => x.id === id);
  if (t) visit(t);
  return out;
}

type Kept = { deps: readonly unknown[]; key: string };
/** Each track's key, by its regions (a list of its own): worked out again only when what sounds has changed. */
const keys = new WeakMap<object, Kept>();

/**
 * The key of what a track's render plays (null: no such track). Two songs give one key exactly when
 * the track would render the same.
 */
export function freezeKey(project: Project, id: string): string | null {
  const t = project.tracks.find((x) => x.id === id);
  return t ? keyOf(project, t, [id]) : null;
}

function keyOf(project: Project, t: Track, path: readonly string[]): string {
  // what its plugins listen to: another track's key (it plays unheard in the render), or a bus's id
  // (a track that listens to a bus isn't frozen: freezeRefusal)
  const sources = listensTo(t).map((id) => {
    const source = project.tracks.find((x) => x.id === id);
    if (!source) return `bus:${id}`;
    return path.includes(id) ? `around:${id}` : keyOf(project, source, [...path, id]);
  });
  const end = playsAlone(t) ? projectEnd(project) : null;
  const deps = [
    t.kind,
    t.instrument,
    t.articulations,
    t.midiFx,
    t.channel.inserts,
    t.channel.automation,
    project.tempo,
    project.meter,
    project.keys,
    project.key,
    project.form,
    project.performance,
    project.sampleRate,
    end,
    ...sources,
  ];
  const kept = keys.get(t.regions);
  if (kept && kept.deps.length === deps.length && kept.deps.every((d, i) => d === deps[i])) return kept.key;
  const text = stable({
    v: FREEZE_V,
    track: sounding(t),
    song: {
      tempo: project.tempo,
      meter: project.meter,
      keys: project.keys,
      key: project.key,
      form: project.form,
      performance: project.performance,
      rate: project.sampleRate ?? 48000,
      end,
    },
    sources,
  });
  const key = hexOf(sha256(new TextEncoder().encode(text)), 16);
  keys.set(t.regions, { deps, key });
  return key;
}

/**
 * Where a track stands: live (not frozen), fresh (it plays its render), stale (frozen, but edited
 * since, or the song's rate isn't the render's: it plays live), or missing (its render isn't among
 * the song's files: live).
 */
export type FrozenState = 'live' | 'fresh' | 'stale' | 'missing';

export function frozenState(project: Project, id: string): FrozenState {
  const t = project.tracks.find((x) => x.id === id);
  if (!t?.frozen) return 'live';
  if (!renderFiles(t.frozen).every((id) => project.files?.some((f) => f.id === id))) return 'missing';
  if (t.frozen.rate !== (project.sampleRate ?? 48000)) return 'stale';
  return t.frozen.key === freezeKey(project, id) ? 'fresh' : 'stale';
}

/** A frozen track's render files: the track's, and each of its plugin's other outputs'. */
export function renderFiles(frozen: TrackFrozen | undefined): string[] {
  return frozen ? [frozen.file, ...(frozen.outputs ?? []).map((o) => o.file)] : [];
}

/** A frozen track's render, as the song lists it. */
export function frozenFile(project: Project, id: string): AudioFile | undefined {
  const file = project.tracks.find((x) => x.id === id)?.frozen?.file;
  return file ? project.files?.find((f) => f.id === file) : undefined;
}

const thawedTracks = new WeakMap<Track, Track>();

/** A track as it would be unfrozen (the same object each time for the same track). */
export function thawedTrack(t: Track): Track {
  if (!t.frozen) return t;
  let out = thawedTracks.get(t);
  if (!out) {
    const { frozen: _frozen, ...rest } = t;
    out = rest;
    thawedTracks.set(t, out);
  }
  return out;
}

const thawedSongs = new WeakMap<Project, Project>();

/**
 * The song with its tracks played live (`ids`: those alone): what a track's render is made from, what
 * a loop renders (a loop's tails ring around into its start, which a render's file can't), and what a
 * measurement of one of its plugins listens to.
 */
export function thawed(project: Project, ids?: readonly string[]): Project {
  const thaws = (t: Track) => t.frozen !== undefined && (!ids || ids.includes(t.id));
  if (!project.tracks.some(thaws)) return project;
  if (!ids) {
    const kept = thawedSongs.get(project);
    if (kept) return kept;
  }
  const out = { ...project, tracks: project.tracks.map((t) => (thaws(t) ? thawedTrack(t) : t)) };
  if (!ids) thawedSongs.set(project, out);
  return out;
}

/**
 * The installed plugins a track's render plays through: its own, and those of the tracks its plugins
 * listen to (they play, unheard, in the render).
 */
export function freezeHosted(project: Project, id: string): HostedPlugin[] {
  const owners = new Set([id, ...keySources(project, id)]);
  return hostedPlugins(project)
    .filter((h) => owners.has(h.owner))
    .map((h) => h.hosted);
}

/**
 * Why a track can't be frozen (null: it can): there's no such track; it's inactive, armed to record
 * or its input is monitored (frozen, it plays no input); a plugin of it listens to a bus (what a bus
 * hears is the mix's, which stays live); it has nothing to play; or an installed plugin it plays
 * through isn't one the renderer can load (`plays`: none, where nothing can, the host's own renders).
 */
export function freezeRefusal(project: Project, id: string, plays: PlaysHosted = () => false): string | null {
  const t = project.tracks.find((x) => x.id === id);
  if (!t) return `No track "${id}"`;
  if (t.inactive) return `${t.name} is inactive: make it active to freeze it`;
  if (t.armed) return `${t.name} is armed to record: disarm it to freeze it`;
  if (t.audioInput?.monitor) return `${t.name}'s input is monitored: turn monitoring off to freeze it`;
  const buses = listensTo(t).filter((s) => !project.tracks.some((x) => x.id === s));
  if (buses.length) {
    const name = project.buses.find((b) => b.id === buses[0])?.name ?? buses[0];
    return `A plugin on ${t.name} listens to the bus ${name}: a track that does can't be frozen yet`;
  }
  if (!playsAlone(t) && !t.regions.some((r) => !r.muted && (r.audio || r.notes.length)))
    return `${t.name} has nothing to play`;
  // (a plugin shared by tracks plays them all in one: a render of one would leave the others out)
  if (t.instrument.type === 'plugin-of') {
    const owner =
      project.tracks.find((x) => x.id === (t.instrument as { track: string }).track)?.name ?? 'another track';
    return `${t.name} plays ${owner}'s plugin: tracks sharing a plugin can't be frozen yet`;
  }
  const sharing = project.tracks.find(
    (x) => x.instrument.type === 'plugin-of' && x.instrument.track === id && !x.inactive,
  );
  if (sharing) return `${sharing.name} plays ${t.name}'s plugin too: tracks sharing a plugin can't be frozen yet`;
  const away = freezeHosted(project, id).find((h) => !plays(h));
  if (away)
    return `${away.plugin.name} plays on ${away.hostName || 'another computer'}: freeze it from the studio there, with HO[LO] Engine`;
  // (a render is made on one computer: plugins on two can't play in it together)
  const on = [...new Map(freezeHosted(project, id).map((h) => [h.host, h.hostName || 'another computer'])).values()];
  if (on.length > 1)
    return `${t.name} plays through plugins on ${on[0]} and ${on[1]}: a render is made on one computer`;
  return null;
}

/**
 * Why a track can't be rendered for a bounce (bounceNeeds; null: it can): as a freeze, but whether it's
 * armed or its input monitored doesn't matter (the track isn't frozen to the render).
 */
export function bounceRefusal(project: Project, id: string, plays: PlaysHosted = () => false): string | null {
  const t = project.tracks.find((x) => x.id === id);
  if (!t || (!t.armed && !t.audioInput?.monitor)) return freezeRefusal(project, id, plays);
  const calm: Track = {
    ...t,
    armed: false,
    ...(t.audioInput ? { audioInput: { ...t.audioInput, monitor: false } } : {}),
  };
  return freezeRefusal({ ...project, tracks: project.tracks.map((x) => (x === t ? calm : x)) }, id, plays);
}

/** Whether every installed plugin a track plays through plays here (`plays`): its instrument's (or the one it shares), MIDI effects' and inserts'. */
function playsHere(project: Project, t: Track, plays: PlaysHosted): boolean {
  const inst = t.instrument;
  if (inst.type === 'plugin' && !plays(inst)) return false;
  if (inst.type === 'plugin-of') {
    const owner = project.tracks.find((x) => x.id === inst.track)?.instrument;
    if (owner?.type !== 'plugin' || !plays(owner)) return false;
  }
  return [...t.midiFx, ...t.channel.inserts].every((p) => p.type !== 'hosted' || !p.hosted || plays(p.hosted));
}

/**
 * What a bounce of a song needs first where it's made by a renderer that doesn't load all its installed
 * plugins (the host's loads none; this computer's HO[LO] Engine loads its own, `plays`): each heard
 * track that plays through one it doesn't load, whose render is missing or out of date (`tracks`, by
 * id: rendered by its plugins' host, as a freeze is, but not frozen to), and the installed plugins it
 * doesn't load on buses and the master, which it leaves out (`left`: "<plugin> on <bus>"). A track
 * that's inactive, muted (and not by automation) or has nothing to play isn't heard.
 */
export function bounceNeeds(project: Project, plays: PlaysHosted = () => false): { tracks: string[]; left: string[] } {
  const heard = (t: Track) =>
    !t.inactive &&
    !(t.channel.mute && !t.channel.automation?.some((l) => l.param === 'mute')) &&
    (playsAlone(t) || t.regions.some((r) => !r.muted && (r.audio || r.notes.length)));
  const tracks = project.tracks
    .filter((t) => heard(t) && !playsHere(project, t, plays) && frozenState(project, t.id) !== 'fresh')
    .map((t) => t.id);
  const left: string[] = [];
  const strip = (inserts: readonly Plugin[], where: string) => {
    for (const p of inserts)
      if (p.type === 'hosted' && !p.bypass && p.hosted && !plays(p.hosted))
        left.push(`${p.hosted.plugin.name} on ${where}`);
  };
  for (const b of project.buses) strip(b.channel.inserts, b.name);
  strip(project.master.inserts, 'Stereo Out');
  return { tracks, left };
}

/**
 * A song with tracks playing renders made for one bounce (bounceNeeds), as if each were frozen to its
 * own: for the bounce's renderer only, the song itself left as it was.
 */
export function bounceWith(
  project: Project,
  renders: readonly {
    track: string;
    key: string;
    file: AudioFile;
    /** Its plugin's other outputs' renders, each by its pair. */
    outputs?: readonly { pair: number; file: AudioFile }[];
  }[],
): Project {
  if (!renders.length) return project;
  const by = new Map(renders.map((r) => [r.track, r]));
  const had = new Set((project.files ?? []).map((f) => f.id));
  const files = renders
    .flatMap((r) => [r.file, ...(r.outputs ?? []).map((o) => o.file)])
    .filter((f) => !had.has(f.id) && had.add(f.id));
  return {
    ...project,
    files: [...(project.files ?? []), ...files],
    tracks: project.tracks.map((t) => {
      const r = by.get(t.id);
      if (!r) return t;
      const frozen: TrackFrozen = { file: r.file.id, key: r.key, rate: r.file.rate };
      if (r.outputs?.length) frozen.outputs = r.outputs.map((o) => ({ pair: o.pair, file: o.file.id }));
      return { ...t, frozen };
    }),
  };
}
