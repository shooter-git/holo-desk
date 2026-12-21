/**
 * Your own presets: an effect's settings, an instrument's sound, a chain, and a whole track as a sound
 * of your own. They're kept on the host (its `presets` table), so they're in every song and on every
 * device that opens this HO[LO]. The studio, the agent and `holo` read and make them here, so a preset
 * saved in one is the same in the others.
 *
 * A preset keeps only what doesn't name something in a song: a side chain's track and a Wow & Flutter
 * curve's recording are left out. Packs' impulse responses and kits are kept (the Library offers a
 * pack that isn't installed).
 */
import {
  type Instrument,
  newTrackColor,
  type Op,
  type PackSound,
  type Plugin,
  type Project,
  pluginDef,
  type SoundEffect,
  type SoundFamily,
  type SoundSpace,
  soundTrack,
  type Track,
  type TrackFamily,
  trackFamily,
} from '@holo/session';

export const PRESET_KINDS = ['effect', 'sound', 'chain', 'track'] as const;
export type PresetKind = (typeof PRESET_KINDS)[number];

/** A plugin's settings in a preset: its numbers, and its words but for those that name a song's things. */
export interface EffectData {
  params: Record<string, number>;
  settings?: Record<string, string>;
}

/** An instrument as a sound of your own: the instrument with its settings (a synth's knobs, a sampler's microphones). */
export interface SoundData {
  instrument: Instrument;
}

/** A chain: its plugins, in order, each a type with its settings. */
export interface ChainData {
  plugins: (EffectData & { type: string; bypass?: boolean })[];
}

/** A track as a sound: its instrument, MIDI effects and effects, its room, level and pan. */
export interface TrackData {
  family: string;
  instrument: Instrument;
  midiFx: SoundEffect[];
  inserts: SoundEffect[];
  space: SoundSpace | null;
  volume: number;
  pan: number;
}

export interface Preset {
  id: string;
  kind: PresetKind;
  /** An effect's plugin type; an instrument's type ("synth", "sampler"…); a chain's slot ("inserts", "midiFx"); a track's family. */
  type: string;
  name: string;
  data: EffectData | SoundData | ChainData | TrackData;
  /** When it was saved (ISO 8601). */
  made: string;
}

/** What a preset is before the host keeps it (it gives the id and the time). */
export type NewPreset = Pick<Preset, 'kind' | 'type' | 'name' | 'data'>;

function effectData(p: Pick<Plugin, 'type' | 'params' | 'settings'>): EffectData {
  const settings = Object.fromEntries(
    // (a side chain names a track; a Wow & Flutter curve, a recording: a Character Compressor's curve is its own words)
    Object.entries(p.settings ?? {}).filter(([k]) => k !== 'sidechain' && !(k === 'curve' && p.type === 'wow')),
  );
  return { params: { ...p.params }, ...(Object.keys(settings).length ? { settings } : {}) };
}

/** A plugin's settings as an effect preset of yours. */
export function effectPreset(plugin: Plugin, name: string): NewPreset {
  if (plugin.type === 'hosted') throw new Error('An installed plugin keeps its own sounds: fx sound save keeps one');
  return { kind: 'effect', type: plugin.type, name: name.trim(), data: effectData(plugin) };
}

/** A track's instrument as a sound of yours. */
export function soundPreset(instrument: Instrument, name: string): NewPreset {
  if (instrument.type === 'sample')
    throw new Error(
      "A Sampler plays this song's own recording: save the track as a sound in another song won't have it",
    );
  if (instrument.type === 'none') throw new Error('The track has no instrument to save');
  return { kind: 'sound', type: instrument.type, name: name.trim(), data: { instrument: structuredClone(instrument) } };
}

/** A chain of effects (or MIDI effects) as a preset of yours. */
export function chainPreset(plugins: readonly Plugin[], slot: 'inserts' | 'midiFx', name: string): NewPreset {
  const own = plugins.filter((p) => p.type !== 'hosted');
  if (!own.length) throw new Error('There are no effects in the chain to save');
  return {
    kind: 'chain',
    type: slot,
    name: name.trim(),
    data: { plugins: own.map((p) => ({ type: p.type, ...effectData(p), ...(p.bypass ? { bypass: true } : {}) })) },
  };
}

/** The bus a track sends to most, as its room: by name, the type of its first effect, and the send. */
function roomOf(project: Project, track: Track): SoundSpace | null {
  const sends = [...track.channel.sends].sort((a, b) => b.level - a.level);
  for (const s of sends) {
    const bus = project.buses.find((b) => b.id === s.bus);
    const first = bus?.channel.inserts[0];
    if (!bus || !first || !['space', 'shimmer', 'reverb'].includes(first.type)) continue;
    const data = effectData(first);
    return {
      name: bus.name,
      type: first.type as SoundSpace['type'],
      ...(Object.keys(data.params).length ? { params: data.params } : {}),
      ...(data.settings ? { settings: data.settings } : {}),
      send: s.level,
    };
  }
  return null;
}

/** The Library's family (SOUND_FAMILIES) for what a track holds (its look's family). */
const SOUND_FAMILY_OF: Record<TrackFamily, SoundFamily> = {
  drums: 'Drums and percussion',
  bass: 'Bass',
  piano: 'Keys',
  keys: 'Keys',
  guitar: 'Plucked',
  strings: 'Strings',
  brass: 'Brass',
  woodwinds: 'Woodwinds',
  voice: 'Voices',
  bells: 'Mallets and bells',
  synth: 'Synths',
  pad: 'Pads',
};

/** A whole track as a sound of yours: instrument, MIDI effects, effects, room, level and pan. */
export function trackPreset(project: Project, track: Track, name: string): NewPreset {
  if (track.kind !== 'instrument') throw new Error(`${track.name} is an audio track: a sound is an instrument's`);
  const instrument = (soundPreset(track.instrument, name).data as SoundData).instrument;
  const fx = (p: Plugin): SoundEffect => ({ type: p.type, ...effectData(p) });
  const family = SOUND_FAMILY_OF[trackFamily(track) ?? 'synth'];
  return {
    kind: 'track',
    type: family,
    name: name.trim(),
    data: {
      family,
      instrument,
      midiFx: track.midiFx.filter((p) => p.type !== 'hosted').map(fx),
      inserts: track.channel.inserts.filter((p) => p.type !== 'hosted').map(fx),
      space: roomOf(project, track),
      volume: track.channel.volume,
      pan: track.channel.pan,
    },
  };
}

/** An effect preset of yours on a plugin: its params (but the mix levels and key it keeps) and settings. */
export function effectPatch(
  plugin: Plugin,
  preset: Preset,
): { params: Record<string, number>; settings?: Record<string, string> } {
  if (preset.kind !== 'effect' || preset.type !== plugin.type)
    throw new Error(
      `"${preset.name}" is a ${preset.type} preset, not a ${pluginDef(plugin.type)?.name ?? plugin.type}'s`,
    );
  const data = preset.data as EffectData;
  return { params: { ...data.params }, ...(data.settings ? { settings: { ...data.settings } } : {}) };
}

/** A chain preset's plugins, each new. */
export function chainPlugins(
  preset: Preset,
  newPlugin: (type: string, params: Record<string, number>) => Plugin,
): Plugin[] {
  if (preset.kind !== 'chain') throw new Error(`"${preset.name}" isn't a chain`);
  return (preset.data as ChainData).plugins.map((x) => {
    const p = newPlugin(x.type, x.params);
    if (x.settings) p.settings = { ...x.settings };
    if (x.bypass) p.bypass = true;
    return p;
  });
}

/**
 * A sound of yours as a new track (a track's sound, or an instrument's with nothing else): its room's
 * bus reused (by name and kind) or made, as a palette's sound is. `index`: its place.
 */
export function yourSoundTrack(
  project: Project,
  preset: Preset,
  opts: { name?: string; index?: number; color?: string } = {},
): { ops: Op[]; track: Track } {
  if (preset.kind !== 'track' && preset.kind !== 'sound') throw new Error(`"${preset.name}" isn't a sound`);
  const data = preset.data as TrackData | SoundData;
  const whole = preset.kind === 'track' ? (data as TrackData) : null;
  const instrument = structuredClone(data.instrument);
  // (built as a palette's sound, then given its whole instrument: a sampler's microphones, a performance's play)
  const stand: PackSound['instrument'] =
    instrument.type === 'sampler' || instrument.type === 'performance'
      ? { pack: instrument.pack, name: instrument.name }
      : { synth: instrument.type === 'synth' ? instrument.preset : 'Soft Keys' };
  const sound: PackSound = {
    name: opts.name ?? preset.name,
    family: whole?.family ?? 'Synths',
    instrument: stand,
    inserts: whole ? [...whole.midiFx, ...whole.inserts] : [],
    ...(whole ? { space: whole.space, volume: whole.volume, pan: whole.pan } : {}),
  };
  const color =
    opts.color ?? newTrackColor(project.tracks, { kind: 'instrument', instrument, name: sound.name }, undefined);
  const made = soundTrack(project, sound, { color, ...(opts.index !== undefined ? { index: opts.index } : {}) });
  made.track.instrument = instrument;
  return made;
}

/** A name not taken among `names`: "Warm Vocal", else "Warm Vocal 2", "Warm Vocal 3"… */
export function freeName(name: string, names: Iterable<string>): string {
  const used = new Set([...names].map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!used.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
}

/** Whether something read from a file or a request is a preset's shape. */
export function isNewPreset(x: unknown): x is NewPreset {
  const p = x as NewPreset;
  return (
    !!p &&
    typeof p === 'object' &&
    PRESET_KINDS.includes(p.kind) &&
    typeof p.type === 'string' &&
    !!p.type &&
    typeof p.name === 'string' &&
    !!p.name.trim() &&
    p.name.length <= 80 &&
    !!p.data &&
    typeof p.data === 'object'
  );
}

/** A preset of yours found by name (any case), of a kind (and a type, where it says). */
export function presetByName(
  presets: readonly Preset[],
  kind: PresetKind | readonly PresetKind[],
  name: string,
  type?: string,
): Preset | undefined {
  const kinds = typeof kind === 'string' ? [kind] : kind;
  const wanted = name.trim().toLowerCase();
  return presets.find(
    (p) => kinds.includes(p.kind) && (type === undefined || p.type === type) && p.name.toLowerCase() === wanted,
  );
}
