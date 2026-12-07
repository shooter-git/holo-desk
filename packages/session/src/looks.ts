/**
 * How a track looks: its icon and its colour.
 *
 * What a track holds (its family: drums, a bass, keys, strings…) is worked out from its instrument (a
 * pack instrument's category, a built-in synth's family and name) or, for a recording, from its name.
 * A new track takes its family's colour, in a shade the song hasn't used yet; a stack takes the colour
 * most of its tracks' families share, and its tracks shades of it. A track without a family takes the
 * next of TRACK_COLORS, as every new track did before.
 */
import { TRACK_COLORS } from './defaults.ts';
import { DRUM_PRESETS, SYNTH_FAMILIES } from './instruments.ts';
import type { Op } from './ops.ts';
import type { Project, Track } from './types.ts';

/**
 * The icons a track can be given (`Track.icon`), in the order the studio's picker shows them: the
 * instruments first, then sounds, then pictures for anything else. A track without one shows the
 * icon its instrument suggests; one this list doesn't have (a later HO[LO]'s) is shown that way too.
 */
export const TRACK_ICONS = [
  'drums',
  'piano',
  'keys',
  'guitar',
  'electric-guitar',
  'bass',
  'strings',
  'brass',
  'woodwinds',
  'voice',
  'bells',
  'synth',
  'pad',
  'sparkles',
  'audio',
  'mic',
  'note',
  'clef',
  'metronome',
  'world',
  'radio',
  'zap',
  'speaker',
  'headphones',
  'disc',
  'cassette',
  'megaphone',
  'ear',
  'rock',
  'heart',
  'star',
  'flame',
  'moon',
  'ghost',
  'bird',
  'rocket',
] as const;

export type TrackIcon = (typeof TRACK_ICONS)[number];

/** Whether `icon` is one of the icons a track can be given. */
export const isTrackIcon = (icon: unknown): icon is TrackIcon =>
  typeof icon === 'string' && (TRACK_ICONS as readonly string[]).includes(icon);

/** What a track holds, as its colour (and the icon it shows by itself) goes by. */
export type TrackFamily =
  | 'drums'
  | 'bass'
  | 'piano'
  | 'keys'
  | 'guitar'
  | 'strings'
  | 'brass'
  | 'woodwinds'
  | 'voice'
  | 'bells'
  | 'synth'
  | 'pad';

/** Each family's colour: warm for the rhythm section, greens and blues for the orchestra, purple for synths. */
export const FAMILY_COLORS: Record<TrackFamily, string> = {
  drums: '#e5534b',
  bass: '#a1887f',
  piano: '#f2c14e',
  keys: '#f2c14e',
  guitar: '#9ccc65',
  strings: '#4fb286',
  brass: '#f59a45',
  woodwinds: '#4dd0e1',
  voice: '#e85d9a',
  bells: '#6fb5f2',
  synth: '#b07bd9',
  pad: '#6c8cf5',
};

/** What a pack says of one of its instruments: its category ("Drums", "Strings"…), its title, whether it's a kit. */
export interface PackHint {
  category?: string;
  title?: string;
  kit?: boolean;
}

/** A pack instrument's hint, where the packs are known (the studio's library, the host's list). */
export type PackLookup = (pack: string, name: string) => PackHint | undefined;

/** A lookup over a list of packs, as the host lists them. */
export function packLookup(
  packs: readonly {
    id: string;
    instruments: readonly { name: string; title?: string; category?: string; kit?: boolean }[];
  }[],
): PackLookup {
  return (pack, name) => packs.find((p) => p.id === pack)?.instruments.find((i) => i.name === name);
}

/** The packs' categories, lower case, as families. */
const CATEGORIES: Record<string, TrackFamily> = {
  drums: 'drums',
  percussion: 'drums',
  piano: 'piano',
  keys: 'keys',
  guitar: 'guitar',
  plucked: 'guitar',
  bass: 'bass',
  strings: 'strings',
  brass: 'brass',
  woodwinds: 'woodwinds',
  voice: 'voice',
  voices: 'voice',
  vocals: 'voice',
  bells: 'bells',
  mallets: 'bells',
  synth: 'synth',
  synths: 'synth',
  pad: 'pad',
  pads: 'pad',
};

/** Words in a name that say what it is, first match first ("bass drum" is drums, "bassoon" no bass). */
const WORDS: [TrackFamily, RegExp][] = [
  [
    'drums',
    /\b(drums?|kit|kicks?|snares?|hi-?hats?|hats|toms?|cymbals?|overheads?|perc(ussion)?|claps?|shakers?|tambourines?|cajon|congas?|bongos?|taiko)\b/i,
  ],
  [
    'bells',
    /\b(bells?|glock(enspiel)?|chimes?|celesta|vibes|vibraphone|marimba|xylophone|kalimba|music ?box|mallets?)\b/i,
  ],
  ['voice', /\b(vox|vocals?|voices?|singers?|singing|choirs?|bvs?)\b/i],
  [
    'woodwinds',
    /\b(flutes?|clarinets?|oboes?|bassoons?|sax(ophone)?s?|piccolos?|recorders?|whistles?|pipes|shakuhachi|bansuri|dizi|sheng|woodwinds?)\b/i,
  ],
  ['brass', /\b(brass|trumpets?|trombones?|horns?|tubas?|flugelhorns?|cornets?)\b/i],
  ['strings', /\b(strings?|violins?|violas?|cellos?|celli|fiddles?|orchestra)\b/i],
  ['bass', /\b(bass(es)?|808)\b/i],
  ['piano', /\b(pianos?|grand|upright)\b/i],
  ['keys', /\b(keys|organs?|rhodes|wurli(tzer)?|clav(inet)?|harpsichord|accordions?|harmonium|mellotron)\b/i],
  [
    'guitar',
    /\b(guitars?|gtrs?|banjos?|ukuleles?|mandolins?|harps?|koto|sitar|guzheng|gayageum|shamisen|pipa|tanpura|zither)\b/i,
  ],
  ['pad', /\b(pads?|textures?|drones?|ambien(t|ce)|atmos(phere)?s?|swells?)\b/i],
  ['synth', /\b(synths?|leads?|plucks?|arps?|arpeggios?)\b/i],
];

/** The family a name's words say (a track's, a pack instrument's title): null when they say none. */
export function wordsFamily(name: string): TrackFamily | null {
  for (const [family, words] of WORDS) if (words.test(name)) return family;
  return null;
}

/** A built-in synth's family: its kind (drum machines, voices, bells, textures), else its name, else its family's. */
function synthFamily(preset: string): TrackFamily {
  if (DRUM_PRESETS.includes(preset)) return 'drums';
  const family = SYNTH_FAMILIES.find((f) => f.presets.includes(preset))?.name;
  if (family === 'Drums and percussion') return 'drums';
  if (family === 'Voices') return 'voice';
  if (family === 'Bells and glass') return 'bells';
  if (family === 'Textures') return 'pad';
  const named = wordsFamily(preset);
  if (named) return named;
  if (family === 'Keys' || family === 'Organs and reeds') return 'keys';
  return 'synth';
}

/** A pack instrument's family: a kit's drums, its category's, else its title's words. */
function packFamily(hint: PackHint | undefined, name: string): TrackFamily | null {
  if (hint?.kit) return 'drums';
  const category = hint?.category ? CATEGORIES[hint.category.toLowerCase()] : undefined;
  // (a pack's percussion holds its mallets and bells too)
  if (category === 'drums') return wordsFamily(hint?.title ?? '') === 'bells' ? 'bells' : 'drums';
  if (category) return category;
  return wordsFamily(hint?.title ?? '') ?? wordsFamily(name.replace(/[-_]/g, ' '));
}

/**
 * What a track holds: its instrument's family (a pack instrument's category, found with `lookup`; a
 * built-in synth's), or a recording's, by its name's words. Null when nothing says.
 */
export function trackFamily(
  track: Pick<Track, 'kind' | 'instrument' | 'name'>,
  lookup?: PackLookup,
): TrackFamily | null {
  const i = track.instrument;
  if (track.kind === 'audio') return wordsFamily(track.name);
  switch (i.type) {
    case 'synth':
      return synthFamily(i.preset);
    case 'sampler':
    case 'performance':
      return packFamily(lookup?.(i.pack, i.name), i.name) ?? wordsFamily(track.name);
    case 'glass':
      return 'bells';
    default:
      // (one of the song's recordings played from the keys, or no instrument yet: what its name says)
      return wordsFamily(track.name);
  }
}

// ---- colours ----

function hsl(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  const [r, g, b] = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hex(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Whether `color` is one a track or a stack can have: #rrggbb. */
export const isTrackColor = (color: unknown): color is string =>
  typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);

/** A colour as typed ("#5CB8FF", or "5cb8ff": a shell takes an unquoted #… for a comment), as #rrggbb; null if it isn't one. */
export function asTrackColor(text: string | undefined): string | null {
  const t = text?.trim() ?? '';
  const color = t.startsWith('#') ? t : `#${t}`;
  return isTrackColor(color) ? color.toLowerCase() : null;
}

/** `color` lighter (a positive step) or darker, in points of lightness, kept from black and white. */
export function shade(color: string, step: number): string {
  if (!isTrackColor(color)) return color;
  const [h, s, l] = hsl(color);
  return step === 0 ? color.toLowerCase() : hex(h, s, Math.max(25, Math.min(85, l + step)));
}

/** The shades of a family's colour new tracks take, in turn: the colour itself, then lighter and darker. */
const STEPS = [0, 10, -10, 18, -18, 5, -5, 14, -14];

/** A shade of `color` no track of `taken` has yet (the next in turn when they all are). */
function freeShade(color: string, taken: readonly Pick<Track, 'color'>[]): string {
  const used = new Set(taken.map((t) => t.color.toLowerCase()));
  const shades = STEPS.map((step) => shade(color, step));
  return shades.find((c) => !used.has(c)) ?? (shades[taken.length % shades.length] as string);
}

/**
 * A new track's colour: its family's (trackFamily), in a shade the song's tracks haven't taken; with
 * no family, the next of TRACK_COLORS.
 */
export function newTrackColor(
  tracks: readonly Pick<Track, 'color'>[],
  track: Pick<Track, 'kind' | 'instrument' | 'name'>,
  lookup?: PackLookup,
): string {
  const family = trackFamily(track, lookup);
  if (!family) return TRACK_COLORS[tracks.length % TRACK_COLORS.length] ?? '#3fa7d6';
  return freeShade(FAMILY_COLORS[family], tracks);
}

/**
 * The colour a stack's tracks suggest: the family colour most of them share (the first's to get
 * there on a tie), or, when none says, the first track's own.
 */
export function stackAutoColor(tracks: readonly Track[], lookup?: PackLookup): string | undefined {
  const counts = new Map<string, number>();
  let best: string | undefined;
  for (const t of tracks) {
    const family = trackFamily(t, lookup);
    if (!family) continue;
    // (counted by colour: piano and keys are one)
    const color = FAMILY_COLORS[family];
    const n = (counts.get(color) ?? 0) + 1;
    counts.set(color, n);
    if (!best || n > (counts.get(best) ?? 0)) best = color;
  }
  return best ?? tracks[0]?.color;
}

/** `n` shades of a stack's colour for its tracks, top to bottom: lighter to darker, around the colour itself. */
export function stackShades(color: string, n: number): string[] {
  if (n <= 1) return n === 1 ? [shade(color, 0)] : [];
  const span = Math.min(30, 8 * (n - 1));
  return Array.from({ length: n }, (_, i) => shade(color, Math.round(span / 2 - (span * i) / (n - 1))));
}

/**
 * Ops that colour a stack and its tracks: the stack `color` (null: the one its tracks suggest), and
 * each of its tracks a shade of it, top to bottom. Nothing when the stack has no tracks.
 */
export function colorStackOps(
  project: Pick<Project, 'tracks'>,
  stack: string,
  color: string | null,
  lookup?: PackLookup,
): Op[] {
  const members = project.tracks.filter((t) => t.stack === stack);
  const chosen = color ?? stackAutoColor(members, lookup);
  if (!chosen) return [];
  const shades = stackShades(chosen, members.length);
  const ops: Op[] = [{ op: 'updateStack', stack, patch: { color: shade(chosen, 0) } }];
  members.forEach((t, i) => {
    const c = shades[i];
    if (c && c !== t.color.toLowerCase()) ops.push({ op: 'updateTrack', track: t.id, patch: { color: c } });
  });
  return ops;
}

/**
 * A track joining a stack takes a shade of the stack's colour its other tracks haven't (no op when
 * the stack has no colour of its own: it shows its first track's).
 */
export function joinColorOps(project: Pick<Project, 'tracks' | 'stacks'>, stack: string, track: string): Op[] {
  const color = project.stacks?.find((s) => s.id === stack)?.color;
  if (!isTrackColor(color)) return [];
  const others = project.tracks.filter((t) => t.stack === stack && t.id !== track);
  const t = project.tracks.find((x) => x.id === track);
  if (!t) return [];
  const c = freeShade(color, others);
  return c === t.color.toLowerCase() ? [] : [{ op: 'updateTrack', track, patch: { color: c } }];
}
