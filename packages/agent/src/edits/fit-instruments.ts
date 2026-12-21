/**
 * Fitting instruments for a song brought in from a MIDI or MusicXML file: the strings on strings, the
 * bass on a bass, the flute on a flute, from what's installed, so it plays at once. The file says what
 * each part is (words in its names, a General MIDI program, channel 10 for drums); the Library's
 * installed sounds are tried first, then a built-in synth that stands in (GM_STAND_INS). The studio,
 * the agent's `import`, `holo import-midi` and `holo import` all choose here, so one file with the same
 * packs gets the same instruments whichever brought it in.
 */
import {
  checkSound,
  GM_STAND_INS,
  gmFamily,
  gmKitKind,
  type Instrument,
  newPlugin,
  newTrackColor,
  type PackSound,
  type PartHint,
  type Project,
  packLookup,
  programInWords,
  SOUND_FAMILY_OF,
  type SoundEffect,
  type SoundFamily,
  soundInstrument,
  soundPacks,
  soundSampler,
  type Track,
  trackFamily,
} from '@holo/session';
import type { AvailablePack, PackSummary } from '../api.ts';

/** What's installed (the host's /api/packs) and, for a word on what would sound better, what could be. */
export interface Library {
  packs: readonly PackSummary[];
  available?: readonly AvailablePack[];
}

export type FitMode = 'fit' | 'stand-in';

/** An instrument chosen for a part. */
export interface Fit {
  instrument: Instrument;
  /** The sound's effects (a palette's), MIDI effects among them. */
  inserts: SoundEffect[];
  family: SoundFamily;
  /** What it is, as the summary names it: "Violins (VSCO 2)", "Solid Bass". */
  said: string;
  /** A built-in synth standing in: an installed pack had nothing for it. */
  standIn: boolean;
}

const STAND_IN: Instrument = { type: 'synth', preset: 'Soft Keys' };
const KIT: Instrument = { type: 'synth', preset: 'Drum Synth' };

/** A part's words, as one string ("Violin I strings.violin"). */
const wordsOf = (part: PartHint) =>
  [part.instrumentName, part.name, part.sound].filter(Boolean).join(' ').replace(/[._-]/g, ' ');

/** The word that names the instrument in a part's words ("cello" in "Cello 2"), to find a sound of that name. */
function keyword(part: PartHint): string | null {
  const m =
    /\b(violin|viola|cello|contrabass|double bass|harp|flute|piccolo|oboe|clarinet|bassoon|horn|trumpet|trombone|tuba|sax|piano|organ|guitar|choir|marimba|vibraphone|xylophone|glockenspiel|celesta|harpsichord|timpani|sitar|koto|banjo|accordion)s?\b/i.exec(
      wordsOf(part),
    );
  return m ? (m[1] as string).toLowerCase() : null;
}

interface Candidate {
  /** For order: a palette's sound (leveled, with its effects) before a pack's plain instrument. */
  rank: number;
  family: SoundFamily;
  instrument: Instrument;
  inserts: SoundEffect[];
  said: string;
  /** Its words, for a part's keyword. */
  words: string;
  kit: boolean;
}

/** Everything installed that a part could play on, in a fixed order (the same answer on every route). */
function candidates(lib: Library): Candidate[] {
  const installed = new Map(lib.packs.map((p) => [p.id, p]));
  const lookup = packLookup(lib.packs);
  const out: Candidate[] = [];
  for (const pack of [...lib.packs].sort((a, b) => a.id.localeCompare(b.id))) {
    // a palette's sounds whose packs are all here
    for (const info of pack.sounds ?? []) {
      const sound = info as unknown as PackSound;
      if (sound.coming || !sound.instrument) continue;
      if (checkSound(sound).missing.length || checkSound(sound).problems.length) continue;
      if (!soundPacks(sound).every((id) => installed.has(id))) continue;
      const sampler = soundSampler(sound);
      if (sampler && !installed.get(sampler.pack)?.instruments.some((i) => i.name === sampler.name)) continue;
      out.push({
        rank: 0,
        family: sound.family as SoundFamily,
        instrument: soundInstrument(sound),
        inserts: sound.inserts ?? [],
        said: `${sound.name} (${pack.name})`,
        words: `${sound.name} ${sampler?.name ?? ''}`.toLowerCase(),
        kit: !!sampler && !!installed.get(sampler.pack)?.instruments.find((i) => i.name === sampler.name)?.kit,
      });
    }
    // and its instruments, by what they are
    for (const i of pack.instruments) {
      const instrument: Instrument = { type: 'sampler', pack: pack.id, name: i.name };
      const family = trackFamily({ kind: 'instrument', instrument, name: i.title }, lookup);
      out.push({
        rank: 1,
        family: i.kit ? 'Drums and percussion' : family ? SOUND_FAMILY_OF[family] : 'Keys',
        instrument,
        inserts: [],
        said: `${i.title || i.name} (${pack.name})`,
        words: `${i.title} ${i.name}`.toLowerCase(),
        kit: !!i.kit,
      });
    }
  }
  return out;
}

const KIT_WORDS: Record<ReturnType<typeof gmKitKind>, RegExp> = {
  standard: /standard|studio|acoustic|pop|rock|kit/,
  room: /room/,
  power: /power|big|arena/,
  electronic: /808|909|electr|machine|trap|tr ?\d/,
  jazz: /jazz/,
  brush: /brush/,
  orchestral: /orchestr|concert|symphon|timpani/,
};
const MACHINE: Partial<Record<ReturnType<typeof gmKitKind>, string>> = {
  electronic: 'Analog Machine',
  power: 'Punch Machine',
};

/** A drum part's kit: an installed kit of the kind its program asks for, else the nearest drum machine. */
function kitFor(part: PartHint, all: Candidate[]): Fit {
  const kind = gmKitKind(part.program);
  const kits = all.filter((c) => c.kit);
  const others = Object.entries(KIT_WORDS).filter(([k]) => k !== kind && k !== 'standard');
  const found =
    kits.find(
      (c) => KIT_WORDS[kind].test(c.words) && (kind !== 'standard' || !others.some(([, re]) => re.test(c.words))),
    ) ?? null;
  if (found)
    return {
      instrument: found.instrument,
      inserts: found.inserts,
      family: 'Drums and percussion',
      said: found.said,
      standIn: false,
    };
  const machine = MACHINE[kind] ?? 'Drum Synth';
  return {
    instrument: { type: 'synth', preset: machine },
    inserts: [],
    family: 'Drums and percussion',
    said: machine,
    standIn: true,
  };
}

/** A string sound's tremolo or pizzicato, where its pack has it (programs 44 and 45). */
function articulated(c: Candidate, program: number, lib: Library): Candidate {
  const ending = program === 45 ? '_pizz' : program === 44 ? '_trem' : null;
  const i = c.instrument;
  if (!ending || (i.type !== 'sampler' && i.type !== 'performance')) return c;
  const pack = lib.packs.find((p) => p.id === i.pack);
  const other = pack?.instruments.find((x) => x.name === `${i.name}${ending}`);
  return other
    ? { ...c, instrument: { ...i, name: other.name }, said: `${other.title || other.name} (${pack?.name ?? i.pack})` }
    : c;
}

/**
 * The instruments for a file's parts, from what's installed (`lib`), in the parts' order. "stand-in"
 * keeps the old way: every part on Soft Keys, drums on Drum Synth.
 */
export function instrumentsFor(parts: readonly PartHint[], lib: Library, mode: FitMode = 'fit'): Fit[] {
  const all = mode === 'fit' ? candidates(lib) : [];
  return parts.map((part): Fit => {
    if (mode === 'stand-in')
      return part.drums
        ? { instrument: KIT, inserts: [], family: 'Drums and percussion', said: 'Drum Synth', standIn: true }
        : { instrument: STAND_IN, inserts: [], family: 'Keys', said: 'Soft Keys', standIn: true };
    if (part.drums) return kitFor(part, all);
    const named = programInWords(part.instrumentName, part.name, part.sound);
    const program = named ?? part.program;
    // nothing said at all: Soft Keys, as before
    if (program === undefined || (named === null && program === 0))
      return { instrument: STAND_IN, inserts: [], family: 'Keys', said: 'Soft Keys', standIn: true };
    const family = gmFamily(program);
    const word = keyword(part);
    const fits = all.filter((c) => !c.kit && c.family === family);
    const byWord = word ? fits.filter((c) => c.words.includes(word)) : [];
    const pick = [...(byWord.length ? byWord : fits)].sort((a, b) => a.rank - b.rank)[0];
    if (pick) {
      const c = articulated(pick, program, lib);
      return { instrument: c.instrument, inserts: c.inserts, family, said: c.said, standIn: false };
    }
    const preset = GM_STAND_INS[program] ?? 'Soft Keys';
    return { instrument: { type: 'synth', preset }, inserts: [], family, said: preset, standIn: true };
  });
}

const FULLER: readonly SoundFamily[] = [
  'Strings',
  'Brass',
  'Woodwinds',
  'Voices',
  'Keys',
  'Plucked',
  'Bass',
  'Mallets and bells',
  'Organs',
  'Drums and percussion',
];

function size(bytes: number | null | undefined): string {
  if (!bytes) return '';
  return bytes >= 1e9 ? ` (${(bytes / 1e9).toFixed(1)} GB)` : ` (${Math.max(1, Math.round(bytes / 1e6))} MB)`;
}

/** A word on the pack that would sound better, when built-in synths stood in for what one has. */
export function fullerWith(fits: readonly Fit[], lib: Library): string | null {
  const wanting = [...new Set(fits.filter((f) => f.standIn && FULLER.includes(f.family)).map((f) => f.family))];
  if (!wanting.length || !lib.available?.length) return null;
  const lookup = packLookup(lib.available);
  let best: { pack: AvailablePack; covers: SoundFamily[] } | null = null;
  for (const pack of lib.available) {
    if (pack.installed) continue;
    const has = new Set<SoundFamily>([
      ...(pack.sounds ?? []).map((s) => s.family as SoundFamily),
      ...pack.instruments.flatMap((i) => {
        const f = trackFamily(
          { kind: 'instrument', instrument: { type: 'sampler', pack: pack.id, name: i.name }, name: i.title },
          lookup,
        );
        return f ? [SOUND_FAMILY_OF[f]] : [];
      }),
    ]);
    const covers = wanting.filter((f) => has.has(f));
    if (covers.length && (!best || covers.length > best.covers.length)) best = { pack, covers };
  }
  if (!best) return null;
  const list = best.covers.map((f) => f.toLowerCase());
  const words = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] as string);
  return `${words.replace(/^./, (c) => c.toUpperCase())} would sound fuller with the ${best.pack.name} pack${size(best.pack.bytes)}: Install in the Library.`;
}

/**
 * A song read from a file given its instruments: each track (in its parts' order) on its fit, with its
 * sound's effects and its family's color, as a track made by hand would be. The summary names each choice.
 */
export function fitProject(
  project: Project,
  parts: readonly PartHint[],
  lib: Library,
  mode: FitMode = 'fit',
): { project: Project; lines: string[]; fuller: string | null } {
  const fits = instrumentsFor(parts, lib, mode);
  const lookup = packLookup(lib.packs);
  const tracks: Track[] = [];
  project.tracks.forEach((track, i) => {
    const fit = fits[i];
    if (!fit || track.kind !== 'instrument') {
      tracks.push(track);
      return;
    }
    const next: Track = { ...track, instrument: structuredClone(fit.instrument), midiFx: [...track.midiFx] };
    next.channel = { ...track.channel, inserts: [...track.channel.inserts] };
    for (const fx of fit.inserts) {
      const p = newPlugin(fx.type, fx.params ?? {});
      if (fx.settings && Object.keys(fx.settings).length) p.settings = { ...fx.settings };
      if (p.type && /^(arpeggiator|harmonizer|scale|chord|repeat|velocity|drummer)/.test(p.type)) next.midiFx.push(p);
      else next.channel.inserts.push(p);
    }
    next.color = newTrackColor(tracks, next, lookup);
    tracks.push(next);
  });
  const lines = fits
    .slice(0, project.tracks.length)
    .map((f, i) => `${project.tracks[i]?.name ?? `Part ${i + 1}`} → ${f.said}`);
  return { project: { ...project, tracks }, lines, fuller: mode === 'fit' ? fullerWith(fits, lib) : null };
}
