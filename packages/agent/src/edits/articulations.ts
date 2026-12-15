/**
 * Notes put on an articulation (pizzicato, spiccato, tremolo…) the same way from the studio's Piano
 * Roll, the agent's tools and `holo`. What a track is offered comes from its pack (its instrument's
 * siblings: offeredArticulations); its list of articulations keeps to those its notes are on, an
 * articulation added the first time a note is put on it and dropped when none is (articulationOps).
 */
import {
  ARTICULATIONS,
  type Articulation,
  type ArticulationOffer,
  applyOps,
  articulationId,
  articulationOps,
  findArticulationKind,
  type Note,
  noteArticulation,
  type Op,
  offeredArticulations,
  type Project,
  type Region,
  type Track,
  tidyArticulations,
} from '@holo/session';

/** A pack's instruments as the host lists them, and which of them can play a Performance part. */
export interface PackInstruments {
  id: string;
  instruments: readonly { name: string; performance?: string | boolean }[];
}

/**
 * What a track is offered, from the packs here: its pack's siblings of its instrument (for a
 * Performance instrument, those that have Performance data too). Nothing for a track whose pack
 * isn't here, or whose instrument has no siblings.
 */
export function trackOffers(track: Track, packs: readonly PackInstruments[]): ArticulationOffer[] {
  const i = track.instrument;
  if (track.kind !== 'instrument' || (i.type !== 'sampler' && i.type !== 'performance')) return [];
  const pack = packs.find((p) => p.id === i.pack);
  if (!pack) return [];
  const names = pack.instruments.filter((x) => i.type !== 'performance' || x.performance).map((x) => x.name);
  return offeredArticulations(i, names);
}

/** The offer a word names ("pizz", "Pizzicato", "pizz.", "arco"): undefined when the track isn't offered it. */
export function offerNamed(offers: readonly ArticulationOffer[], text: string): ArticulationOffer | undefined {
  const kind = findArticulationKind(text);
  return kind ? offers.find((o) => o.kind === kind.kind) : undefined;
}

/** Why a word can't be used on a track, in a sentence (what it is offered instead). */
export function notOffered(track: Track, offers: readonly ArticulationOffer[], text: string): string {
  const kind = findArticulationKind(text);
  const what = kind ? kind.name : `"${text}"`;
  if (!kind && !ARTICULATIONS.some((a) => a.kind === text))
    return `${what} isn't an articulation: ${ARTICULATIONS.map((a) => a.kind).join(', ')}`;
  return offers.length
    ? `${track.name} isn't offered ${what}: its pack has ${offers.map((o) => o.name).join(', ')}`
    : `${track.name} has no articulations: its instrument has no siblings in its pack (pizzicato, spiccato, tremolo, staccato, marcato or fortepiano samples)`;
}

/**
 * Put some of a track's notes (`pick`) on an offered articulation (the main one takes them off any).
 * The ops, the track's list kept to what its notes are on (one undo step), and each note changed, as
 * it was and as it is now.
 */
export function articulationEdit(
  track: Track,
  offer: ArticulationOffer,
  pick: (n: Note, r: Region) => boolean,
): { ops: Op[]; changed: Map<Note, Note> } {
  const { id, list } = articulationId(track.articulations, offer);
  const changes = new Map<string, Note[]>();
  const changed = new Map<Note, Note>();
  for (const r of track.regions) {
    if (r.audio) continue;
    let touched = false;
    const notes = r.notes.map((n) => {
      if (!pick(n, r) || n.art === id) return n;
      const { art: _, ...rest } = n;
      const next: Note = id ? { ...rest, art: id } : rest;
      changed.set(n, next);
      touched = true;
      return next;
    });
    if (touched) changes.set(r.id, notes);
  }
  if (!changes.size) return { ops: [], changed };
  return { ops: articulationOps(track, list, changes), changed };
}

/**
 * Notes as the notation reads them (each `art` an articulation's kind, "pizz") on a track's own
 * articulations: their ids, and the list with any they're the first notes on. A kind the track
 * isn't offered is the error's text.
 */
export function notesOnArticulations(
  track: Track,
  offers: readonly ArticulationOffer[],
  notes: readonly Note[],
): { notes: Note[]; list: readonly Articulation[] } | string {
  let list: readonly Articulation[] = track.articulations;
  const ids = new Map<string, string | undefined>();
  const out: Note[] = [];
  for (const n of notes) {
    if (!n.art) {
      out.push(n);
      continue;
    }
    if (!ids.has(n.art)) {
      const offer = offerNamed(offers, n.art);
      if (!offer) return notOffered(track, offers, n.art);
      const got = articulationId(list, offer);
      list = got.list;
      ids.set(n.art, got.id);
    }
    const id = ids.get(n.art);
    const { art: _, ...rest } = n;
    out.push(id ? { ...rest, art: id } : rest);
  }
  return { notes: out, list };
}

/**
 * The change to a track's list that writing `ops` makes (`list`: the list with what the new notes
 * are on): an updateTrack to go first, or none. Worked out from the song as the ops leave it, so an
 * articulation no note is on any more goes.
 */
export function articulationListOp(project: Project, track: Track, list: readonly Articulation[], ops: Op[]): Op[] {
  const after = applyOps(project, ops).tracks.find((t) => t.id === track.id);
  const next = tidyArticulations(list, after?.regions.flatMap((r) => r.notes) ?? []);
  const same = next.length === track.articulations.length && next.every((a, i) => a === track.articulations[i]);
  return same ? [] : [{ op: 'updateTrack', track: track.id, patch: { articulations: [...next] } }];
}

/** How many of a track's notes are on each of its articulations (the main one's under "arco"). */
export function articulationCounts(track: Track): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of track.regions)
    for (const n of r.notes) {
      const k = noteArticulation(track, n.art).kind;
      out.set(k, (out.get(k) ?? 0) + 1);
    }
  return out;
}
