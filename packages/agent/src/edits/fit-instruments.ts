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
  pluginDef,
  programInWords,
  type SoundEffect,
  type SoundFamily,
  soundInstrument,
  soundPacks,
  soundSampler,
  type Track,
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

/**
 * What each General MIDI program wants, best first: read in an installed sound's names. A sound has to be
 * the instrument, not only its family (an erhu is a string instrument, and no violin section): with none
 * of these installed, the program's built-in synth stands in. Programs left out (synth leads and pads,
 * effects) are the built-in synths' own.
 */
const WANTS: readonly [programs: readonly number[], wants: readonly RegExp[]][] = [
  [
    [0, 1],
    [/\bgrand\b/, /\bpiano\b/],
  ],
  [[2], [/\belectric grand\b/, /\bgrand\b/, /\bpiano\b/]],
  [[3], [/\bhonky/, /\bupright piano\b/]],
  [[4, 5], [/\b(rhodes|wurlitzer|pianet|electric piano)\b/]],
  [[6], [/\bharpsichord\b/]],
  [[7], [/\bclavi?(net)?\b/]],
  [[8], [/\bcelesta\b/]],
  [[9], [/\bglock(enspiel)?\b/]],
  [[10], [/\bmusic box\b/]],
  [[11], [/\b(vibraphone|vibes)\b/]],
  [[12], [/\bmarimba\b/]],
  [[13], [/\bxylophone\b/]],
  [[14], [/\btubular bells?\b/]],
  [[15], [/\bdulcimer\b/]],
  [[16, 17, 18], [/\b(hammond|tonewheel|drawbar)\b/]],
  [[19], [/\b(pipe|church|cathedral) organ\b/, /\borgan\b/]],
  [[20], [/\b(harmonium|reed organ)\b/]],
  [[21, 23], [/\baccordion\b/]],
  [[22], [/\bharmonica\b/]],
  [[24], [/\b(nylon|classical) (string )?guitar\b/, /\bacoustic guitar\b/]],
  [[25], [/\b(acoustic|steel string|folk) guitar\b/, /\b(nylon|classical) guitar\b/]],
  [[26], [/\bjazz guitar\b|\bguitar jazz\b/, /\bguitar clean\b|\bclean guitar\b/]],
  [
    [27, 28, 31],
    [/\bguitar clean\b|\bclean (electric )?guitar\b/, /\belectric guitar\b/],
  ],
  [[29, 30], [/\bguitar (distorted|overdriven)\b|\b(distorted|overdriven) (electric )?guitar\b/]],
  [[32], [/\b(double|upright|acoustic) bass\b/, /\bcontrabass\b/]],
  [[33], [/\bbass fingered\b|\bfingered bass\b/, /\belectric bass\b/]],
  [[34], [/\bbass picked\b|\bpicked bass\b/, /\belectric bass\b/]],
  [[35], [/\bfretless\b/, /\belectric bass\b/]],
  [
    [36, 37],
    [/\bslap(ped)? bass\b|\bbass slap(ped)?\b/, /\belectric bass\b/],
  ],
  // (a section before a soloist: "Violin I" is an orchestra's more often than not)
  [[40], [/\bviolins\b/, /\bviolin\b/]],
  [[41], [/\bviolas\b/, /\bviola\b/]],
  [[42], [/\bcellos\b/, /\bcello\b/]],
  [[43], [/\b(double |contra)?basses\b/, /\b(double bass|contrabass)\b/]],
  [[44], [/\b(violins|strings)\b.*\btrem/, /\btrem\w* strings\b/, /\bviolins\b/]],
  [[45], [/\b(violins|strings)\b.*\bpizz/, /\bpizz\w* strings\b/, /\bviolin\b.*\bpizz/]],
  [[46], [/\bharp\b/]],
  [[47], [/\btimpani\b/]],
  [[52, 53], [/\bchoir\b/]],
  [[56], [/\btrumpets?\b/]],
  [[57], [/\btrombones?\b/]],
  [[58], [/\btuba\b/]],
  [[59], [/\btrumpets?\b.*\bmute/, /\btrumpets?\b/]],
  [[60], [/\bfrench horns?\b/, /\bhorns?\b/]],
  [[61], [/\bbrass (section|ensemble)\b/, /\bfrench horns\b/, /\btrombones\b/]],
  [[64], [/\bsoprano sax/, /\bsax/]],
  [[65], [/\balto sax/, /\bsax/]],
  [[66], [/\btenor sax/, /\bsax/]],
  [[67], [/\bbaritone sax/, /\bsax/]],
  [[68], [/\boboe\b/]],
  [[69], [/\b(english horn|cor anglais)\b/, /\boboe\b/]],
  [[70], [/\bbassoon\b/]],
  [[71], [/\bclarinet\b/]],
  [[72], [/\bpiccolo\b/, /\bflute\b/]],
  [[73], [/\bflute\b/]],
  [[74], [/\brecorder\b/, /\bflute\b/]],
  [[75], [/\bpan ?(flute|pipes)\b/]],
  [[79], [/\bocarina\b/]],
  [[104], [/\bsitar\b/]],
  [[105], [/\bbanjo\b/]],
  [[106], [/\bshamisen\b/]],
  [[107], [/\bkoto\b/]],
  [[108], [/\bkalimba\b/]],
  [[109], [/\bbagpipes?\b/]],
  [[110], [/\b(fiddle|violin)\b/]],
  [[114], [/\bsteel (pan|drum)s?\b/]],
  [[116], [/\btaiko\b/]],
];
const WANT = new Map(WANTS.flatMap(([programs, wants]) => programs.map((p) => [p, wants] as const)));

/** A string section's part by where it plays: high on violins, low on cellos, across both on neither. */
const sectionWants = (range: PartHint['range']): readonly RegExp[] => [
  /\b(string ensemble|string section|full strings)\b/,
  ...(range && range[0] >= 55 ? [/\bviolins\b/] : range && range[1] <= 72 ? [/\bcellos\b/] : []),
];

/** Another way of playing an instrument, or a treatment of it: taken only by a program that asks for it. */
const VARIANT =
  /\b(pizz\w*|stac\w*|trem\w*|spic\w*|marc\w*|fp|muted?|short|rolls?|damped|bowed|dead|gliss\w*|pedal|stabs?|ostinato|echo|arpeggio|broken|worn|cassette|pulse|riser|patch|imported)\b/;
/** Asked for by these: tremolo and pizzicato strings, a muted trumpet. */
const ASKS_VARIANT = new Set([44, 45, 59]);
/** An organ's stops are named for what they imitate ("Transistor Organ Violin"): only organ parts take them. */
const ORGAN_PROGRAMS = new Set([16, 17, 18, 19, 20]);

/** Words so general ("Bass", "Guitar") that the file's own program says more, within the same family. */
const GENERAL = new Set([0, 16, 25, 33, 48, 52, 53, 60, 61, 65, 81, 89]);

interface Candidate {
  /** For order: a palette's sound (leveled, with its effects) before a pack's plain instrument. */
  rank: number;
  instrument: Instrument;
  inserts: SoundEffect[];
  said: string;
  /** Its names, plainly ("electric guitar clean"). */
  words: string;
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Every installed sound a melodic part could play on, in a fixed order (the same answer on every route). */
function candidates(packs: readonly PackSummary[]): Candidate[] {
  const installed = new Map(packs.map((p) => [p.id, p]));
  const out: Candidate[] = [];
  for (const pack of [...packs].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    // a palette's sounds whose packs are all here
    for (const info of pack.sounds ?? []) {
      const sound = info as unknown as PackSound;
      if (sound.coming || !sound.instrument) continue;
      const { missing, problems } = checkSound(sound);
      if (missing.length || problems.length || !soundPacks(sound).every((id) => installed.has(id))) continue;
      const sampler = soundSampler(sound);
      const plays = sampler && installed.get(sampler.pack)?.instruments.find((i) => i.name === sampler.name);
      if (sampler && (!plays || plays.kit)) continue;
      out.push({
        rank: 0,
        instrument: soundInstrument(sound),
        inserts: sound.inserts ?? [],
        said: `${sound.name} (${pack.name})`,
        words: plain(sound.name),
      });
    }
    // and its instruments
    for (const i of pack.instruments) {
      if (i.kit) continue;
      out.push({
        rank: 1,
        instrument: { type: 'sampler', pack: pack.id, name: i.name },
        inserts: [],
        said: `${i.title || i.name} (${pack.name})`,
        words: plain(`${i.title || i.name}`),
      });
    }
  }
  return out;
}

/** The installed sound a program wants most: the best want met, then the plainest name, then a palette's. */
function best(program: number, range: PartHint['range'], all: readonly Candidate[]): Candidate | null {
  const wants = program === 48 || program === 49 ? sectionWants(range) : WANT.get(program);
  if (!wants) return null;
  const able = all.filter(
    (c) =>
      (ASKS_VARIANT.has(program) || !VARIANT.test(c.words)) &&
      (ORGAN_PROGRAMS.has(program) || !/\borgan\b/.test(c.words)) &&
      !/\btransistor\b/.test(c.words),
  );
  for (const want of wants) {
    const found = able
      .filter((c) => want.test(c.words))
      .sort((a, b) => a.words.split(' ').length - b.words.split(' ').length || a.rank - b.rank)[0];
    if (found) return found;
  }
  return null;
}

/** What each kind of kit is called, best first; a kind with none installed has the machine beside it. */
const KITS: Record<ReturnType<typeof gmKitKind>, { wants: readonly RegExp[]; machine: string }> = {
  standard: { wants: [/\bstudio kit\b/, /\b(rock|pop|soul|acoustic|standard) kit\b/], machine: 'Drum Synth' },
  room: {
    wants: [/\broom kit\b/, /\bstudio kit\b/, /\b(rock|pop|soul|acoustic|standard) kit\b/],
    machine: 'Drum Synth',
  },
  power: { wants: [/\b(power|metal) kit\b/, /\brock kit\b/], machine: 'Punch Machine' },
  electronic: { wants: [/\b(808|909|electronic|electro)\b.*\bkit\b/], machine: 'Analog Machine' },
  jazz: { wants: [/\bjazz kit\b/, /\bbop kit\b/], machine: 'Drum Synth' },
  brush: { wants: [/\bbrush(es)? kit\b/, /\bjazz kit\b/], machine: 'Drum Synth' },
  orchestral: { wants: [/\borchestral? kit\b/], machine: 'Drum Synth' },
};

/** A drum part's kit: an installed whole kit of the kind its program asks for, else the nearest machine. */
function kitFor(part: PartHint, packs: readonly PackSummary[]): Fit {
  const { wants, machine } = KITS[gmKitKind(part.program)];
  // (a whole kit: single drums and hand percussion are marked as kits too)
  const kits = [...packs]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .flatMap((p) =>
      p.instruments
        .filter((i) => i.kit && i.category.toLowerCase() === 'drums')
        .map((i) => ({ p, i, words: plain(i.title) })),
    );
  for (const want of wants) {
    const found = kits
      .filter((k) => want.test(k.words))
      .sort((a, b) => a.words.split(' ').length - b.words.split(' ').length)[0];
    if (found)
      return {
        instrument: { type: 'sampler', pack: found.p.id, name: found.i.name },
        inserts: [],
        family: 'Drums and percussion',
        said: found.i.title === found.p.name ? found.i.title : `${found.i.title} (${found.p.name})`,
        standIn: false,
      };
  }
  return {
    instrument: { type: 'synth', preset: machine },
    inserts: [],
    family: 'Drums and percussion',
    said: machine,
    standIn: true,
  };
}

/** The program a part is played as: its words', unless they're general and the file's program says more. */
function programOf(part: PartHint): number | null {
  const named = programInWords(part.instrumentName, part.name, part.sound);
  if (named === null) return part.program || null;
  if (part.program !== undefined && GENERAL.has(named) && gmFamily(part.program) === gmFamily(named))
    return part.program;
  return named;
}

/**
 * The instruments for a file's parts, from what's installed (`lib`), in the parts' order. "stand-in"
 * keeps the old way: every part on Soft Keys, drums on Drum Synth.
 */
export function instrumentsFor(parts: readonly PartHint[], lib: Library, mode: FitMode = 'fit'): Fit[] {
  const all = mode === 'fit' ? candidates(lib.packs) : [];
  return parts.map((part): Fit => {
    if (part.drums)
      return mode === 'fit'
        ? kitFor(part, lib.packs)
        : { instrument: KIT, inserts: [], family: 'Drums and percussion', said: 'Drum Synth', standIn: true };
    const program = mode === 'fit' ? programOf(part) : null;
    // nothing said at all (no word, and program 0, which is what a file that says nothing has): as before
    if (program === null)
      return { instrument: STAND_IN, inserts: [], family: 'Keys', said: 'Soft Keys', standIn: true };
    const family = gmFamily(program);
    const found = best(program, part.range, all);
    if (found)
      return { instrument: found.instrument, inserts: found.inserts, family, said: found.said, standIn: false };
    const preset = GM_STAND_INS[program] ?? 'Soft Keys';
    return { instrument: { type: 'synth', preset }, inserts: [], family, said: preset, standIn: true };
  });
}

function size(bytes: number | null | undefined): string {
  if (!bytes) return '';
  return bytes >= 1e9 ? ` (${(bytes / 1e9).toFixed(1)} GB)` : ` (${Math.max(1, Math.round(bytes / 1e6))} MB)`;
}

/**
 * A word on the pack that would sound better: the one not installed that has the real instrument for the
 * most parts a built-in synth stands in for. Null when none has any.
 */
export function fullerWith(parts: readonly PartHint[], fits: readonly Fit[], lib: Library): string | null {
  const wanting = parts.flatMap((part, i) =>
    fits[i]?.standIn && !part.drums ? [{ part, program: programOf(part) }] : [],
  );
  let top: { pack: AvailablePack; covers: SoundFamily[]; parts: number } | null = null;
  for (const pack of lib.available ?? []) {
    if (pack.installed || !pack.instruments.length) continue;
    const has = candidates([{ id: pack.id, name: pack.name, instruments: pack.instruments }]);
    const covered = wanting.flatMap(({ part, program }) =>
      program !== null && best(program, part.range, has) ? [gmFamily(program)] : [],
    );
    if (covered.length > (top?.parts ?? 0)) top = { pack, covers: [...new Set(covered)], parts: covered.length };
  }
  if (!top) return null;
  const list = top.covers.map((f) => f.toLowerCase());
  const words = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] as string);
  return `${words.replace(/^./, (c) => c.toUpperCase())} would sound fuller with ${top.pack.name}${size(top.pack.bytes)}: Install in the Library.`;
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
  // (where each part plays: a string section's part goes by it)
  const heard = parts.map((part, i): PartHint => {
    const pitches = (project.tracks[i]?.regions ?? []).flatMap((r) => r.notes.map((n) => n.p)).sort((a, b) => a - b);
    const low = pitches[0];
    const high = pitches.at(-1);
    return low === undefined || high === undefined ? part : { ...part, range: [low, high] };
  });
  const fits = instrumentsFor(heard, lib, mode);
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
      if (pluginDef(fx.type)?.kind === 'midi') next.midiFx.push(p);
      else next.channel.inserts.push(p);
    }
    next.color = newTrackColor(tracks, next, lookup);
    tracks.push(next);
  });
  const lines = fits
    .slice(0, project.tracks.length)
    .map((f, i) => `${project.tracks[i]?.name ?? `Part ${i + 1}`} → ${f.said}`);
  return { project: { ...project, tracks }, lines, fuller: mode === 'fit' ? fullerWith(heard, fits, lib) : null };
}
