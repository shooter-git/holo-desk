/**
 * How a score's technique marks sound, written into the notes as their articulations (as bake.ts
 * writes dynamics into velocities): "pizz." puts the notes after it on the staff onto the track's
 * Pizzicato, until "arco"; "trem." onto Tremolo, "spicc." onto Spiccato, "stacc." onto Staccato,
 * "marc." onto Marcato, "fp" (a word, not the dynamic) onto Fortepiano. A
 * tremolo written on a note plays its Tremolo (one held note: realize.ts), and the short marks
 * (staccato, staccatissimo) play what the part's "short marks play" says (TrackScore.short), where
 * the track is offered them. Slurs give a Performance part its bows: the notes under one are legato,
 * and the note after its end starts a bow of its own (`x.legato`).
 *
 * The score package doesn't know the packs: what a track is offered comes from the caller
 * (`offersOf`, the studio's from its pack list, the agent's from the host's). A track offered nothing,
 * and not a Performance one, is left as it is.
 *
 * Only what an edit reaches is baked again: the notes it put or changed, and the notes whose marks in
 * force it changed (a word added or taken away, a slur, the part's short-marks choice). A note put on
 * an articulation by hand keeps it until a mark says otherwise.
 */
import {
  type Articulation,
  type ArticulationOffer,
  applyOps,
  articulationId,
  articulationOps,
  findArticulationKind,
  MAIN_ARTICULATION,
  type Mark,
  type Note,
  noteArticulation,
  type Op,
  type Project,
  type Track,
} from '@holo/session';
import { staffMarks } from './bake.ts';

/** What a track is offered (offeredArticulations, from its pack): the caller knows the packs. */
export type OffersOf = (track: Track) => readonly ArticulationOffer[];

/** The words the score writes for each way of playing, at the start of a run of notes on it. */
export const TECHNIQUE_WORDS: Readonly<Record<string, string>> = {
  arco: 'arco',
  pizz: 'pizz.',
  spic: 'spicc.',
  trem: 'trem.',
  stac: 'stacc.',
  marc: 'marc.',
  fp: 'fp',
};

/** The way of playing a technique mark's words name ("pizz.", "pizzicato", "arco"…, its first word): its kind, or none. */
export function techniqueKind(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const word = text.trim().split(/\s+/)[0] ?? '';
  return findArticulationKind(word)?.kind;
}

const tremolo = (a: readonly string[]) => a.some((x) => x.startsWith('trem'));
const short = (a: readonly string[]) => a.includes('stacc') || a.includes('staccis');

/** The technique word in force at a tick (a staff's marks, in order): its kind, or none. */
function wordAt(marks: readonly Mark[], tick: number): string | undefined {
  let kind: string | undefined;
  for (const m of marks) {
    if (m.t > tick) break;
    if (m.k === 'text') kind = techniqueKind(m.v) ?? kind;
  }
  return kind;
}

/**
 * What the slurs say of each onset on a staff (song ticks): under a slur after its first note, legato
 * (true); the first onset after a slur's end, a bow of its own (false).
 */
function bows(marks: readonly Mark[], onsets: readonly number[]): Map<number, boolean> {
  const out = new Map<number, boolean>();
  const slurs = marks.filter((m) => m.k === 'slur' && m.e !== undefined && m.e > m.t);
  for (const s of slurs) {
    const after = onsets.find((t) => t > (s.e as number));
    if (after !== undefined && !out.has(after)) out.set(after, false);
  }
  for (const s of slurs) for (const t of onsets) if (t > s.t && t <= (s.e as number)) out.set(t, true);
  return out;
}

/** The staff a note is on, as the score places it (its hint, else the part's split). */
function staffOf(track: Track, n: Note): number {
  const staves = track.score?.staves ?? 1;
  if (n.n?.st && n.n.st <= staves) return n.n.st;
  return staves > 1 ? (n.p >= (track.score?.split ?? 60) ? 1 : 2) : 1;
}

/**
 * The notes' articulations and bows from the marks, after an edit's `ops` on `before`: the ops to put
 * after them (in the same undo step), none when nothing changes.
 */
export function bakeArticulations(before: Project, ops: readonly Op[], offersOf: OffersOf): Op[] {
  if (!ops.length) return [];
  const touched = new Set<string>();
  for (const o of ops) if ('track' in o && typeof o.track === 'string') touched.add(o.track);
  if (!touched.size) return [];
  let after: Project;
  try {
    after = applyOps(before, [...ops]);
  } catch {
    return [];
  }
  const out: Op[] = [];
  for (const id of touched) {
    const track = after.tracks.find((t) => t.id === id);
    if (track?.kind !== 'instrument') continue;
    const offers = offersOf(track);
    const performance = track.instrument.type === 'performance';
    if (offers.length < 2 && !performance) continue;
    const was = before.tracks.find((t) => t.id === id);
    out.push(...trackOps(track, was, offers, performance));
  }
  return out;
}

function trackOps(
  track: Track,
  was: Track | undefined,
  offers: readonly ArticulationOffer[],
  performance: boolean,
): Op[] {
  const known = new Set(was?.regions.flatMap((r) => r.notes) ?? []);
  const shortNow = track.score?.short;
  const shortWas = was?.score?.short;
  const marksNow = new Map<number, Mark[]>();
  const marksWas = new Map<number, Mark[]>();
  const marksOf = (t: Track | undefined, staff: number, cache: Map<number, Mark[]>) => {
    let m = cache.get(staff);
    if (!m) {
      m = t ? staffMarks(t, staff) : [];
      cache.set(staff, m);
    }
    return m;
  };
  // each staff's onsets, now and before (where the slurs' bows fall)
  const onsets = (t: Track | undefined) => {
    const by = new Map<number, number[]>();
    for (const r of t?.regions ?? [])
      for (const n of r.notes) {
        const s = staffOf(t as Track, n);
        by.set(s, [...(by.get(s) ?? []), r.start + n.t]);
      }
    for (const [s, list] of by)
      by.set(
        s,
        [...new Set(list)].sort((a, b) => a - b),
      );
    return by;
  };
  const onsetsNow = onsets(track);
  const onsetsWas = onsets(was);
  const bowsNow = new Map<number, Map<number, boolean>>();
  const bowsWas = new Map<number, Map<number, boolean>>();
  const bowsOf = (staff: number, now: boolean) => {
    const cache = now ? bowsNow : bowsWas;
    let b = cache.get(staff);
    if (!b) {
      b = bows(
        now ? marksOf(track, staff, marksNow) : marksOf(was, staff, marksWas),
        (now ? onsetsNow : onsetsWas).get(staff) ?? [],
      );
      cache.set(staff, b);
    }
    return b;
  };
  const offered = (kind: string | undefined) => !!kind && offers.some((o) => o.kind === kind);
  let list: readonly Articulation[] = track.articulations;
  const ids = new Map<string, string | undefined>();
  const idFor = (kind: string): string | undefined | null => {
    if (!ids.has(kind)) {
      const offer = offers.find((o) => o.kind === kind);
      if (!offer) return null;
      const got = articulationId(list, offer);
      list = got.list;
      ids.set(kind, got.id);
    }
    return ids.get(kind);
  };
  const changes = new Map<string, Note[]>();
  for (const r of track.regions) {
    if (r.audio) continue;
    let touched = false;
    const notes = r.notes.map((n) => {
      const tick = r.start + n.t;
      const staff = staffOf(track, n);
      const fresh = !known.has(n);
      const a = n.n?.a ?? [];
      let next = n;
      // the articulation the marks give it, where they reach it
      if (offers.length > 1) {
        const wordNow = wordAt(marksOf(track, staff, marksNow), tick);
        const wordWas = wordAt(marksOf(was, staff, marksWas), tick);
        const shortMoved = short(a) && shortNow !== shortWas;
        if (fresh || wordNow !== wordWas || shortMoved) {
          let kind: string | undefined;
          if (tremolo(a) && offered('trem')) kind = 'trem';
          else if (short(a) && offered(shortNow)) kind = shortNow;
          else if (wordNow && (wordNow === MAIN_ARTICULATION.kind || offered(wordNow))) kind = wordNow;
          else if (wordWas || (shortMoved && noteArticulation(track, n.art).kind === shortWas))
            kind = MAIN_ARTICULATION.kind;
          if (kind && noteArticulation({ articulations: list as Articulation[] }, n.art).kind !== kind) {
            const id = kind === MAIN_ARTICULATION.kind ? undefined : idFor(kind);
            if (id !== null) {
              const { art: _, ...rest } = next;
              next = id ? { ...rest, art: id } : rest;
            }
          }
        }
      }
      // a Performance part's bows from the slurs, where they reach it
      if (performance) {
        const now = bowsOf(staff, true).get(tick);
        const then = bowsOf(staff, false).get(tick);
        if ((fresh || now !== then) && next.x?.legato !== now) {
          const { legato: _, ...x } = next.x ?? {};
          next = now === undefined ? withX(next, x) : { ...next, x: { ...x, legato: now } };
        }
      }
      if (next !== n) touched = true;
      return next;
    });
    if (touched) changes.set(r.id, notes);
  }
  if (!changes.size) return [];
  return articulationOps(track, list, changes);
}

/** A note with these extras (none: no `x` at all). */
function withX(n: Note, x: Record<string, unknown>): Note {
  const { x: _, ...rest } = n;
  return Object.keys(x).length ? { ...rest, x } : rest;
}
