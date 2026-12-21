/**
 * General MIDI's 128 programs: what a MIDI or MusicXML file says each part is, read for a sound that
 * fits it (agent edits/fit-instruments.ts chooses), and written back out so a song HO[LO] exports
 * opens sensibly elsewhere. Each program has a family (the Library's, SOUND_FAMILIES) and a built-in
 * synth that stands in for it when no installed pack's sound does.
 */
import { type TrackFamily, trackFamily } from './looks.ts';
import type { SoundFamily } from './palettes.ts';
import type { Track } from './types.ts';

/** What a file says about one of its parts, for choosing its sound. */
export interface PartHint {
  /** The part's name (a track's, MusicXML's part-name). */
  name: string;
  /** Its instrument's name (MIDI's 0x04, MusicXML's instrument-name). */
  instrumentName?: string;
  /** MusicXML's instrument-sound ("strings.violin"). */
  sound?: string;
  /** Its General MIDI program, 0–127, where the file says one. */
  program?: number;
  /** Its bank (CC0, CC32) where the file says one. */
  bank?: [number, number];
  /** Drums: MIDI channel 10, or a part MusicXML writes as unpitched. */
  drums: boolean;
}

/** Each program's built-in stand-in: a synth preset every HO[LO] has. */
export const GM_STAND_INS: readonly string[] = [
  // 0–7 piano
  'Soft Keys',
  'Soft Keys',
  'Soft Keys',
  'Soft Keys',
  'Electric Piano',
  'Tine Piano',
  'Clav Keys',
  'Clav Keys',
  // 8–15 chromatic percussion
  'Music Box',
  'Crystal Bells',
  'Music Box',
  'FM Bells',
  'Wood Pluck',
  'Wood Pluck',
  'FM Bells',
  'Harp Pluck',
  // 16–23 organ, accordion, harmonica
  'Tonewheel Jazz',
  'Tonewheel Rock',
  'Tonewheel Rock',
  'Tonewheel Ballad',
  'Harmonium',
  'Harmonium',
  'Harmonium',
  'Harmonium',
  // 24–31 guitar
  'Pluck',
  'Pluck',
  'Pluck',
  'Pluck',
  'Wood Pluck',
  'Fat Mono',
  'Fat Mono',
  'Glass Pluck',
  // 32–39 bass
  'Solid Bass',
  'Solid Bass',
  'Solid Bass',
  'Rubber Bass',
  'Rubber Bass',
  'Rubber Bass',
  'Analog Bass',
  'FM Bass',
  // 40–47 strings, harp, timpani
  'Strings Ensemble',
  'Strings Ensemble',
  'Strings Ensemble',
  'Strings Ensemble',
  'Strings Ensemble',
  'Harp Pluck',
  'Harp Pluck',
  'Taiko',
  // 48–55 ensembles, choirs, orchestra hit
  'Strings Ensemble',
  'Strings Ensemble',
  'Silk Pad',
  'Silk Pad',
  'Choir Ahh',
  'Choir Ahh',
  'Morph Choir',
  'FM Brass',
  // 56–63 brass
  'FM Brass',
  'FM Brass',
  'FM Brass',
  'FM Brass',
  'FM Brass',
  'FM Brass',
  'FM Brass',
  'FM Brass',
  // 64–71 reeds
  'Hollow Lead',
  'Hollow Lead',
  'Hollow Lead',
  'Hollow Lead',
  'Hollow Lead',
  'Hollow Lead',
  'Hollow Lead',
  'Hollow Lead',
  // 72–79 pipes
  'Air Whistle',
  'Air Whistle',
  'Air Whistle',
  'Bansuri',
  'Shakuhachi',
  'Shakuhachi',
  'Air Whistle',
  'Dizi',
  // 80–87 synth lead
  'Bright Lead',
  'Bright Lead',
  'Hollow Lead',
  'Wire Lead',
  'Wire Lead',
  'Morph Lead',
  'Stack Lead',
  'Stack Lead',
  // 88–95 synth pad
  'Warm Pad',
  'Warm Pad',
  'Fat Poly',
  'Silk Pad',
  'Silk Pad',
  'Halo Pad',
  'Halo Pad',
  'Morph Pad',
  // 96–103 synth effects
  'Ethereal Pad',
  'Ethereal Pad',
  'Shimmer Bell',
  'Drift Pad',
  'Glass Keys',
  'Drone Field',
  'Shimmer Bell',
  'Drone Metal',
  // 104–111 ethnic
  'Sitar',
  'Pluck',
  'Shamisen',
  'Koto',
  'Kalimba',
  'Celtic Pipes',
  'Strings Ensemble',
  'Sheng',
  // 112–119 percussive
  'Glass Bells',
  'Pulse Bells',
  'Kalimba',
  'Wood Pluck',
  'Taiko',
  'Frame Drum',
  'Frame Drum',
  'Drone Breath',
  // 120–127 sound effects
  'Drone Breath',
  'Drone Breath',
  'Tide Field',
  'Air Whistle',
  'Glass Steps',
  'Drone Metal',
  'Tide Field',
  'Anvil',
];

/** A program's family, as the Library groups sounds. */
export function gmFamily(program: number): SoundFamily {
  const p = Math.max(0, Math.min(127, Math.round(program)));
  if (p < 8) return 'Keys';
  if (p < 16) return 'Mallets and bells';
  if (p < 24) return 'Organs';
  if (p < 32) return 'Plucked';
  if (p < 40) return 'Bass';
  if (p === 46) return 'Plucked';
  if (p === 47) return 'Drums and percussion';
  if (p < 52) return 'Strings';
  if (p < 55) return 'Voices';
  if (p < 64) return 'Brass';
  if (p < 80) return 'Woodwinds';
  if (p < 88) return 'Synths';
  if (p < 96) return 'Pads';
  if (p < 104) return 'Textures';
  if (p < 112) return 'Plucked';
  if (p < 120) return 'Drums and percussion';
  return 'Textures';
}

/**
 * The words that name an instrument, and its program: the more particular first ("english horn"
 * before "horn", "electric piano" before "piano"). Read in a part's names and MusicXML's sound ids.
 */
export const GM_WORDS: readonly [RegExp, number][] = [
  [/\b(electric (grand|piano)|e\.? ?piano|rhodes|wurli\w*)\b/i, 4],
  [/\bharpsichord|cembalo\b/i, 6],
  [/\bclav(inet)?\b/i, 7],
  [/\bcelesta\b/i, 8],
  [/\bglock(enspiel)?\b/i, 9],
  [/\bmusic ?box\b/i, 10],
  [/\b(vibraphone|vibes)\b/i, 11],
  [/\bmarimba\b/i, 12],
  [/\bxylophone\b/i, 13],
  [/\b(tubular bells?|chimes)\b/i, 14],
  [/\bdulcimer\b/i, 15],
  [/\bchurch organ|pipe organ\b/i, 19],
  [/\b(organ|hammond)\b/i, 16],
  [/\baccordion\b/i, 21],
  [/\bharmonica\b/i, 22],
  [/\bnylon|classical guitar\b/i, 24],
  [/\b(distortion|distorted|overdrive)\b/i, 30],
  [/\belectric guitar|e\.? ?guitar|jazz guitar\b/i, 27],
  [/\b(acoustic )?guitar\b/i, 25],
  [/\bfretless\b/i, 35],
  [/\bslap\b/i, 36],
  [/\bsynth ?bass\b/i, 38],
  [/\b(contrabass|double bass|upright bass|string bass)\b/i, 43],
  [/\bpizz(icato)?\b/i, 45],
  [/\btrem(olo)? strings\b/i, 44],
  [/\bviolins?|vln\b/i, 40],
  [/\bviolas?|vla\b/i, 41],
  [/\b(cellos?|violoncellos?|vc)\b/i, 42],
  [/\bharp\b/i, 46],
  [/\btimpani\b/i, 47],
  [/\bstrings?\b/i, 48],
  [/\b(choir|chorus|choral|aahs?)\b/i, 52],
  [/\b(soprano|alto|tenor|baritone|bass) (voice|vox)|\b(vocals?|voice|oohs?)\b/i, 53],
  [/\borchestra hit\b/i, 55],
  [/\btrumpets?|cornet|flugelhorn\b/i, 56],
  [/\btrombones?\b/i, 57],
  [/\btubas?|euphonium\b/i, 58],
  [/\benglish horn|cor anglais\b/i, 69],
  [/\b(french )?horns?\b/i, 60],
  [/\bbrass\b/i, 61],
  [/\bsoprano sax\b/i, 64],
  [/\btenor sax\b/i, 66],
  [/\bbari(tone)? sax\b/i, 67],
  [/\b(alto )?sax(ophone)?\b/i, 65],
  [/\boboe\b/i, 68],
  [/\bbassoons?\b/i, 70],
  [/\bclarinets?\b/i, 71],
  [/\bpiccolo\b/i, 72],
  [/\bpan ?flute|pan ?pipes\b/i, 75],
  [/\bflutes?\b/i, 73],
  [/\brecorder\b/i, 74],
  [/\bshakuhachi\b/i, 77],
  [/\bwhistle\b/i, 78],
  [/\bocarina\b/i, 79],
  [/\bpads?\b/i, 89],
  [/\b(synth )?lead\b/i, 81],
  [/\bsitar\b/i, 104],
  [/\bbanjo\b/i, 105],
  [/\bshamisen\b/i, 106],
  [/\bkoto\b/i, 107],
  [/\bkalimba|mbira\b/i, 108],
  [/\bbag ?pipes?\b/i, 109],
  [/\bfiddle\b/i, 110],
  [/\bsteel ?drums?|steel ?pan\b/i, 114],
  [/\btaiko\b/i, 116],
  [/\b(grand )?piano\b/i, 0],
  [/\bbass\b/i, 33],
];

/** The program a part's words name, or null. */
export function programInWords(...texts: (string | undefined)[]): number | null {
  const words = texts.filter(Boolean).join(' ').replace(/[._-]/g, ' ');
  if (!words.trim()) return null;
  for (const [re, program] of GM_WORDS) if (re.test(words)) return program;
  return null;
}

/** A track's family's program, when its words say nothing more particular. */
const FAMILY_PROGRAM: Record<TrackFamily, number> = {
  drums: 0,
  bass: 33,
  piano: 0,
  keys: 4,
  guitar: 25,
  strings: 48,
  brass: 61,
  woodwinds: 73,
  voice: 52,
  bells: 11,
  synth: 81,
  pad: 89,
};

/**
 * The General MIDI program a track is written with: what its name or its instrument's name says, else
 * its built-in synth's place in the stand-ins, else its family's. Drums are channel 10's, program 0.
 */
export function programFor(track: Pick<Track, 'name' | 'instrument' | 'kind'>): number {
  const i = track.instrument;
  const own = i.type === 'sampler' || i.type === 'performance' ? `${i.name} ${i.pack}` : '';
  const named = programInWords(track.name, own);
  if (named !== null) return named;
  if (i.type === 'synth') {
    const at = GM_STAND_INS.indexOf(i.preset);
    if (at >= 0) return at;
  }
  const family = trackFamily({ ...track, kind: track.kind ?? 'instrument' });
  return family ? FAMILY_PROGRAM[family] : 0;
}

/** The kind of kit a channel-10 part's program asks for (General MIDI 2 / GS drum sets). */
export function gmKitKind(
  program: number | undefined,
): 'standard' | 'room' | 'power' | 'electronic' | 'jazz' | 'brush' | 'orchestral' {
  const p = program ?? 0;
  if (p >= 48 && p < 56) return 'orchestral';
  if (p >= 40 && p < 48) return 'brush';
  if (p >= 32 && p < 40) return 'jazz';
  if (p >= 24 && p < 32) return 'electronic';
  if (p >= 16 && p < 24) return 'power';
  if (p >= 8 && p < 16) return 'room';
  return 'standard';
}

/** The Library's family (SOUND_FAMILIES) for what a track holds (its look's family). */
export const SOUND_FAMILY_OF: Readonly<Record<TrackFamily, SoundFamily>> = {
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
