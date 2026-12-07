/**
 * Tracks' icons: each of TRACK_ICONS drawn, the one a track shows by itself (from what it holds: its
 * pack instrument's category, its synth's family, a recording's microphone), and the one it shows,
 * the icon chosen for it where it has one. The Library's instruments and palettes show the same.
 */
import {
  isTrackIcon,
  type PackLookup,
  type SoundFamily,
  type Track,
  type TrackFamily,
  type TrackIcon,
  trackFamily,
} from '@holo/session';
import {
  AudioLines,
  AudioWaveform,
  Bell,
  Bird,
  CassetteTape,
  ClefBass,
  ClefTreble,
  createLucideIcon,
  Disc3,
  Drum,
  Ear,
  Flame,
  Ghost,
  Globe,
  Guitar,
  GuitarElectric,
  HandMetal,
  Headphones,
  Heart,
  KeyboardMusic,
  type LucideIcon,
  Megaphone,
  Metronome,
  Mic,
  MicVocal,
  Moon,
  Music,
  Piano,
  Radio,
  Rocket,
  Sparkles,
  Speaker,
  Star,
  Waves,
  Wind,
  Zap,
} from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { library, libraryLookup, type PackSummary } from '../audio/samples.ts';

/** A violin upright, its scroll at the top (the icon set has none): the strings. */
const Violin = createLucideIcon('violin', [
  [
    'path',
    {
      d: 'M12 9C9.3 9 7.6 10 7.6 11.9C7.6 13.3 9.2 13.9 9.2 15C9.2 16.2 7 16.9 7 19.1C7 21.6 9.3 23 12 23C14.7 23 17 21.6 17 19.1C17 16.9 14.8 16.2 14.8 15C14.8 13.9 16.4 13.3 16.4 11.9C16.4 10 14.7 9 12 9Z',
      key: 'body',
    },
  ],
  ['path', { d: 'M12 5v13', key: 'strings' }],
  ['path', { d: 'M10.5 18h3', key: 'bridge' }],
  ['path', { d: 'M12 5a2 2 0 1 1 2-2', key: 'scroll' }],
]);

/** A trumpet, its bell to the right (the icon set has none): the brass. */
const Trumpet = createLucideIcon('trumpet', [
  ['path', { d: 'M2 11h13', key: 'pipe' }],
  ['path', { d: 'M2 9v4', key: 'mouthpiece' }],
  ['path', { d: 'M15 10c3 0 5-2 7-4.5v11C20 14 18 12 15 12z', key: 'bell' }],
  ['path', { d: 'M6 11v4a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2v-3', key: 'loop' }],
  ['path', { d: 'M7 6v5', key: 'valve1' }],
  ['path', { d: 'M11 6v5', key: 'valve2' }],
]);

/** Each icon: what it's called (its tip, and what a screen reader says) and its drawing. */
export const ICONS: Record<TrackIcon, { label: string; Icon: LucideIcon }> = {
  drums: { label: 'Drums', Icon: Drum },
  piano: { label: 'Piano', Icon: Piano },
  keys: { label: 'Keyboard', Icon: KeyboardMusic },
  guitar: { label: 'Guitar', Icon: Guitar },
  'electric-guitar': { label: 'Electric guitar', Icon: GuitarElectric },
  bass: { label: 'Bass', Icon: ClefBass },
  strings: { label: 'Strings', Icon: Violin },
  brass: { label: 'Brass', Icon: Trumpet },
  woodwinds: { label: 'Woodwinds', Icon: Wind },
  voice: { label: 'Voice', Icon: MicVocal },
  bells: { label: 'Bells', Icon: Bell },
  synth: { label: 'Synth', Icon: AudioWaveform },
  pad: { label: 'Pad', Icon: Waves },
  sparkles: { label: 'Sparkles', Icon: Sparkles },
  audio: { label: 'Audio', Icon: AudioLines },
  mic: { label: 'Microphone', Icon: Mic },
  note: { label: 'Notes', Icon: Music },
  clef: { label: 'Treble clef', Icon: ClefTreble },
  metronome: { label: 'Metronome', Icon: Metronome },
  world: { label: 'World', Icon: Globe },
  radio: { label: 'Radio', Icon: Radio },
  zap: { label: 'Lightning', Icon: Zap },
  speaker: { label: 'Speaker', Icon: Speaker },
  headphones: { label: 'Headphones', Icon: Headphones },
  disc: { label: 'Record', Icon: Disc3 },
  cassette: { label: 'Tape', Icon: CassetteTape },
  megaphone: { label: 'Megaphone', Icon: Megaphone },
  ear: { label: 'Ear', Icon: Ear },
  rock: { label: 'Rock on', Icon: HandMetal },
  heart: { label: 'Heart', Icon: Heart },
  star: { label: 'Star', Icon: Star },
  flame: { label: 'Flame', Icon: Flame },
  moon: { label: 'Moon', Icon: Moon },
  ghost: { label: 'Ghost', Icon: Ghost },
  bird: { label: 'Bird', Icon: Bird },
  rocket: { label: 'Rocket', Icon: Rocket },
};

const FAMILY_ICON: Record<TrackFamily, TrackIcon> = {
  drums: 'drums',
  bass: 'bass',
  piano: 'piano',
  keys: 'keys',
  guitar: 'guitar',
  strings: 'strings',
  brass: 'brass',
  woodwinds: 'woodwinds',
  voice: 'voice',
  bells: 'bells',
  synth: 'synth',
  pad: 'pad',
};

/** The words an instrument goes by: a synth's preset, a pack instrument's title. */
function instrumentWords(track: Pick<Track, 'instrument'>, lookup: PackLookup): string {
  const i = track.instrument;
  if (i.type === 'synth') return i.preset;
  if (i.type === 'sampler' || i.type === 'performance') return lookup(i.pack, i.name)?.title ?? i.name;
  return i.type;
}

/**
 * The icon a track shows by itself: a recording's microphone; an instrument's family's (an electric
 * guitar's, glass's sparkles); a recording played from the keys, its sound; else a note.
 */
export function autoIcon(track: Pick<Track, 'kind' | 'instrument' | 'name'>, lookup = libraryLookup()): TrackIcon {
  if (track.kind === 'audio') return 'mic';
  const family = trackFamily(track, lookup);
  const words = instrumentWords(track, lookup);
  if (family === 'guitar' && /electric|distort|overdrive/i.test(words)) return 'electric-guitar';
  if (family === 'bells' && /glass|crystal|shimmer/i.test(words)) return 'sparkles';
  if (family) return FAMILY_ICON[family];
  return track.instrument.type === 'sample' ? 'audio' : 'note';
}

/** The icon a track shows: the one chosen for it, else (or one this HO[LO] doesn't have) its own. */
export function iconOf(
  track: Pick<Track, 'kind' | 'instrument' | 'name' | 'icon'>,
  lookup = libraryLookup(),
): TrackIcon {
  return isTrackIcon(track.icon) ? track.icon : autoIcon(track, lookup);
}

/** The installed packs, drawn again when they change (a pack instrument's icon comes from its category). */
export function useLibraryPacks(): PackSummary[] {
  return useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
}

/** A track's icon, drawn. */
export function TrackGlyph({ track }: { track: Track }) {
  const packs = useLibraryPacks();
  const { Icon } = ICONS[iconOf(track, libraryLookup(packs))];
  return <Icon aria-hidden="true" />;
}

/** A built-in synth's icon in the Library: the one a track playing it shows. */
export function synthIcon(preset: string): LucideIcon {
  return ICONS[autoIcon({ kind: 'instrument', instrument: { type: 'synth', preset }, name: preset })].Icon;
}

/** A pack instrument's icon in the Library: the one a track playing it shows. */
export function packIcon(pack: string, name: string, packs: readonly PackSummary[]): LucideIcon {
  return ICONS[
    autoIcon({ kind: 'instrument', instrument: { type: 'sampler', pack, name }, name }, libraryLookup(packs))
  ].Icon;
}

/** A palette family's icon (SOUND_FAMILIES): the instruments' it holds. */
const SOUND_FAMILY_ICON: Record<SoundFamily, TrackIcon> = {
  Keys: 'keys',
  Organs: 'keys',
  Strings: 'strings',
  Brass: 'brass',
  Woodwinds: 'woodwinds',
  Voices: 'voice',
  Plucked: 'guitar',
  'Mallets and bells': 'bells',
  'Drums and percussion': 'drums',
  Bass: 'bass',
  Synths: 'synth',
  Pads: 'pad',
  Textures: 'sparkles',
};

export function soundFamilyIcon(family: string): LucideIcon {
  return ICONS[SOUND_FAMILY_ICON[family as SoundFamily] ?? 'note'].Icon;
}
