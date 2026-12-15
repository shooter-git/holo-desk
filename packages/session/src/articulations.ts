/**
 * Articulations a track is offered by its pack: its instrument's siblings, named `<name>_<suffix>` in
 * the same pack (violins → violins_pizz, violins_spic, violins_trem). The table below names them; a
 * pack that adds another way of playing (harmonics, col legno, sul ponticello) only needs a row here.
 *
 * A track's list (`Track.articulations`) holds only those its notes are on: every instrument in it is
 * loaded by the studio and fetched by a game's build. So an articulation joins the list the first time
 * a note is put on it (in the same undo step) and leaves it when no note is on it any more. A note on
 * none plays on the track's own instrument, the main one (Arco, for strings).
 */
import type { Op } from './ops.ts';
import type { Articulation, Instrument, Note, Track } from './types.ts';

export interface ArticulationKind {
  /** Its id in notation and commands ("pizz"), and on a note when the track's list has it free. */
  kind: string;
  /** The ending of the pack instrument that plays it ("_pizz"); none for the main instrument. */
  suffix: string;
  name: string;
  /** The letter a note on it shows (none for the main instrument: a plain part looks as it did). */
  letter: string;
  /** The colour it's shown in (its band in the Articulation lane, its letter). */
  color: string;
  /** A short sound (pizzicato, spiccato, staccato): drawn with a pattern, and what short marks may play. */
  short?: boolean;
  /** It plays a tremolo itself: a tremolo written on a note on it is the one held note, not repeats. */
  tremolo?: boolean;
}

/** The ways of playing HO[LO] knows, in the order they're offered (and numbered 1–7). */
export const ARTICULATIONS: readonly ArticulationKind[] = [
  { kind: 'arco', suffix: '', name: 'Arco', letter: '', color: '#8a94a6' },
  { kind: 'pizz', suffix: '_pizz', name: 'Pizzicato', letter: 'P', color: '#f2a33a', short: true },
  { kind: 'spic', suffix: '_spic', name: 'Spiccato', letter: 'S', color: '#3fbfa8', short: true },
  { kind: 'trem', suffix: '_trem', name: 'Tremolo', letter: 'T', color: '#a985f0', tremolo: true },
  { kind: 'stac', suffix: '_stac', name: 'Staccato', letter: 'St', color: '#ef6f8e', short: true },
  { kind: 'marc', suffix: '_marc', name: 'Marcato', letter: 'M', color: '#e2c044' },
  { kind: 'fp', suffix: '_fp', name: 'Fortepiano', letter: 'fp', color: '#5b9cf0' },
];

/** The main instrument's entry: a note on no articulation. */
export const MAIN_ARTICULATION = ARTICULATIONS[0] as ArticulationKind;

/** A pack instrument's way of playing, by its name's ending (none: it isn't one of a set). */
export function articulationKind(name: string): ArticulationKind | undefined {
  return ARTICULATIONS.find((a) => a.suffix && name.endsWith(a.suffix) && name.length > a.suffix.length);
}

/** The table's entry for a kind ("pizz"), or a name ("Pizzicato", "pizz.", "pizzicato"). */
export function findArticulationKind(text: string): ArticulationKind | undefined {
  const w = text.trim().toLowerCase().replace(/\.$/, '');
  if (!w) return undefined;
  return ARTICULATIONS.find(
    (a) =>
      a.kind === w ||
      a.name.toLowerCase() === w ||
      // (the start of a name: "pizzicato", "spicc", "marc"; but "forte" is a dynamic, not Fortepiano)
      (w.length >= 3 && a.name.toLowerCase().startsWith(w) && !(a.kind === 'fp' && 'forte'.startsWith(w))),
  );
}

/** An articulation a track can be put on: its way of playing, and the instrument that plays it. */
export interface ArticulationOffer extends ArticulationKind {
  instrument: Instrument;
}

/**
 * What a track's instrument is offered: the main instrument and each sibling its pack has (`names`,
 * the pack's instruments that can play it: for a Performance instrument, those with Performance
 * data), in the table's order. Nothing when it has no siblings, or isn't a pack's instrument, or is a
 * sibling itself.
 */
export function offeredArticulations(inst: Instrument, names: Iterable<string>): ArticulationOffer[] {
  if (inst.type !== 'sampler' && inst.type !== 'performance') return [];
  if (articulationKind(inst.name)) return [];
  const have = new Set(names);
  const out: ArticulationOffer[] = [];
  for (const a of ARTICULATIONS) {
    if (!a.suffix) continue;
    const name = inst.name + a.suffix;
    if (!have.has(name)) continue;
    out.push({ ...a, instrument: { type: inst.type, pack: inst.pack, name } });
  }
  if (!out.length) return [];
  // (the main instrument as it is: its play settings, its knobs)
  return [{ ...MAIN_ARTICULATION, instrument: inst }, ...out];
}

const sameInstrument = (a: Instrument, b: Instrument) =>
  a.type === b.type &&
  (a.type === 'sampler' || a.type === 'performance') &&
  (b.type === 'sampler' || b.type === 'performance') &&
  a.pack === b.pack &&
  a.name === b.name;

/** The way of playing a note on a track is on: its articulation's, the main one's when none (or one the table doesn't know). */
export function noteArticulation(track: Pick<Track, 'articulations'>, art: string | undefined): ArticulationKind {
  if (!art) return MAIN_ARTICULATION;
  const a = track.articulations.find((x) => x.id === art);
  const i = a?.instrument;
  return (i && (i.type === 'sampler' || i.type === 'performance') && articulationKind(i.name)) || MAIN_ARTICULATION;
}

/**
 * The id notes take to play an offered articulation, and the track's list with it: the one the list
 * has for its instrument, or a new one (its kind, where that's free). The main instrument is none.
 */
export function articulationId(
  list: readonly Articulation[],
  offer: ArticulationOffer,
): { id: string | undefined; list: readonly Articulation[] } {
  if (!offer.suffix) return { id: undefined, list };
  const had = list.find((a) => sameInstrument(a.instrument, offer.instrument));
  if (had) return { id: had.id, list };
  let id = offer.kind;
  for (let k = 2; list.some((a) => a.id === id); k++) id = `${offer.kind}${k}`;
  return { id, list: [...list, { id, name: offer.name, instrument: offer.instrument }] };
}

/**
 * A track's list without the offered articulations (those the table knows) that no note is on any
 * more: the same list when nothing goes. `notes` are the track's notes as they'll be.
 */
export function tidyArticulations(list: readonly Articulation[], notes: Iterable<Note>): readonly Articulation[] {
  if (!list.length) return list;
  const used = new Set<string>();
  for (const n of notes) if (n.art) used.add(n.art);
  const kept = list.filter((a) => {
    const i = a.instrument;
    return used.has(a.id) || !(i.type === 'sampler' || i.type === 'performance') || !articulationKind(i.name);
  });
  return kept.length === list.length ? list : kept;
}

/**
 * The ops that put new notes in a track's regions (`changes`, by region id), with its list of
 * articulations kept to the ones its notes are on: `list` is the list with any it's put on added
 * (articulationId). The list's change comes first, in the same undo step.
 */
export function articulationOps(
  track: Track,
  list: readonly Articulation[],
  changes: ReadonlyMap<string, Note[]>,
): Op[] {
  const notes: Note[] = [];
  for (const r of track.regions) notes.push(...(changes.get(r.id) ?? r.notes));
  const next = tidyArticulations(list, notes);
  const ops: Op[] = [];
  const same = next.length === track.articulations.length && next.every((a, i) => a === track.articulations[i]);
  if (!same) ops.push({ op: 'updateTrack', track: track.id, patch: { articulations: [...next] } });
  for (const [region, n] of changes) ops.push({ op: 'setNotes', track: track.id, region, notes: n });
  return ops;
}

/** The track's articulations that play a tremolo themselves (their ids). */
export function tremoloArticulations(list: readonly Articulation[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const a of list) {
    const i = a.instrument;
    if ((i.type === 'sampler' || i.type === 'performance') && articulationKind(i.name)?.tremolo) out.add(a.id);
  }
  return out;
}
