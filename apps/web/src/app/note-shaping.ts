/**
 * The Piano Roll's articulations and note shapes, as the studio runs them: what the selected track is
 * offered (from its pack), notes put on an articulation, the Legato and Shape tools on the selected
 * notes (or the selected regions', or the track's), and the articulation new notes are drawn and
 * recorded with. The edits themselves are the agent's and `holo`'s too (@holo/agent/edits).
 */
import {
  articulationEdit,
  legatoGapOf,
  MIDI_NOTE_EDITS,
  type NoteShape,
  shapeArgs,
  shapeOps,
  trackOffers,
} from '@holo/agent/edits';
import {
  type Articulation,
  type ArticulationOffer,
  articulationId,
  articulationOps,
  DIVISIONS,
  MAIN_ARTICULATION,
  meterAt,
  type Note,
  noteArticulation,
  type Op,
  PPQ,
  type Project,
  type Region,
  type Track,
  ticksPerBar,
} from '@holo/session';
import { engine } from '../audio/engine.ts';
import { library } from '../audio/samples.ts';
import { apply } from './actions.ts';
import { store, toast } from './store.ts';

let offerCache: { track: Track['instrument']; packs: unknown; offers: ArticulationOffer[] } | null = null;

/** What a track is offered (none for one whose instrument has no siblings in its pack). */
export function offersFor(track: Track | null | undefined): ArticulationOffer[] {
  if (!track) return [];
  const packs = library.packs;
  if (offerCache && offerCache.track === track.instrument && offerCache.packs === packs) return offerCache.offers;
  const offers = trackOffers(track, packs);
  offerCache = { track: track.instrument, packs, offers };
  return offers;
}

/** The selected track, in the song. */
function selectedTrack(): { project: Project; track: Track } | null {
  const s = store.get();
  const project = s.project;
  const track = project?.tracks.find((t) => t.id === s.selectedTrack);
  return project && track ? { project, track } : null;
}

/** The notes an edit acts on: the selected notes, else the selected regions', else the track's. */
function pickOf(track: Track): ((n: Note, r: Region) => boolean) | null {
  const s = store.get();
  if (s.selectedNotes.length) {
    const set = new Set(s.selectedNotes);
    return (n) => set.has(n);
  }
  const mine = track.regions.filter((r) => s.selectedRegions.includes(r.id));
  if (mine.length) {
    const ids = new Set(mine.map((r) => r.id));
    return (_n, r) => ids.has(r.id);
  }
  return track.regions.some((r) => r.notes.length) ? () => true : null;
}

/**
 * Put notes of the selected track on an articulation by its kind ("pizz", "arco"): `notes`, or the
 * selection. One undo step, named for it; the notes stay selected.
 */
export function setArticulation(kind: string, notes?: readonly Note[]): void {
  const at = selectedTrack();
  if (!at) return;
  const offer = offersFor(at.track).find((o) => o.kind === kind);
  if (!offer) return;
  let pick = pickOf(at.track);
  if (notes) {
    const set = new Set(notes);
    pick = (n) => set.has(n);
  }
  if (!pick) return;
  const { ops, changed } = articulationEdit(at.track, offer, pick);
  if (!ops.length) return;
  if (apply(ops, `Articulation: ${offer.name}`) && store.get().selectedNotes.length)
    store.set({ selectedNotes: store.get().selectedNotes.map((n) => changed.get(n) ?? n) });
}

/** Notes of the selected track each put on an articulation, by kind (a drag along the lane): one undo step. */
export function setArticulations(kinds: ReadonlyMap<Note, string>): void {
  const at = selectedTrack();
  if (!at || !kinds.size) return;
  const offers = offersFor(at.track);
  let list: readonly Articulation[] = at.track.articulations;
  const ids = new Map<string, string | undefined>();
  for (const kind of new Set(kinds.values())) {
    const offer = offers.find((o) => o.kind === kind);
    if (!offer) continue;
    const got = articulationId(list, offer);
    list = got.list;
    ids.set(kind, got.id);
  }
  const changes = new Map<string, Note[]>();
  const changed = new Map<Note, Note>();
  for (const r of at.track.regions) {
    let touched = false;
    const notes = r.notes.map((n) => {
      const kind = kinds.get(n);
      if (kind === undefined || !ids.has(kind)) return n;
      const id = ids.get(kind);
      if (n.art === id) return n;
      const { art: _, ...rest } = n;
      const next: Note = id ? { ...rest, art: id } : rest;
      changed.set(n, next);
      touched = true;
      return next;
    });
    if (touched) changes.set(r.id, notes);
  }
  if (!changes.size) return;
  const names = [...ids.keys()].map((k) => offers.find((o) => o.kind === k)?.name ?? k);
  if (apply(articulationOps(at.track, list, changes), `Articulation: ${names.join(', ')}`))
    store.set({ selectedNotes: store.get().selectedNotes.map((n) => changed.get(n) ?? n) });
}

/** A Legato or Shape tool on the selection (its notes, regions or the whole track): one undo step. */
export function runShape(shape: NoteShape, given?: Record<string, number>): void {
  const at = selectedTrack();
  if (!at) return;
  const pick = pickOf(at.track);
  if (!pick) {
    toast('There are no notes here to shape');
    return;
  }
  const s = store.get();
  const { ops, changed } = shapeOps(at.track, pick, shape, shapeArgs(shape, given), {
    tempo: at.project.tempo,
    meter: at.project.meter,
    grid: DIVISIONS[s.grid] ?? PPQ / 4,
    legatoGap: legatoGapOf(at.track),
  });
  if (!ops.length) return;
  if (apply(ops, shape.name) && s.selectedNotes.length) {
    const next = s.selectedNotes.map((n) => changed.get(n)).filter((n): n is Note => !!n);
    store.set({ selectedNotes: next });
  }
}

export const legatoShapes = (): NoteShape[] => MIDI_NOTE_EDITS.filter((s) => s.group === 'legato');
/** Why a legato shape won't be heard on a track, for its menu (nothing where it will be): only the Performance player slurs. */
export const unheardSlur = (shape: NoteShape, track: Track | null | undefined): string | undefined =>
  shape.id === 'slur' && track && !slurringKinds(track).size ? 'needs Performance' : undefined;
export const shapeTools = (): NoteShape[] => MIDI_NOTE_EDITS.filter((s) => s.group === 'shape');

/**
 * ← and → in the Piano Roll: the selected notes later or earlier by the grid's step; `fine`, a
 * quarter of it; `bar`, a bar. One undo step.
 */
export function nudgeSelection(dir: 1 | -1, how: { fine?: boolean; bar?: boolean } = {}): void {
  const s = store.get();
  const p = s.project;
  const shape = MIDI_NOTE_EDITS.find((x) => x.id === 'nudge');
  if (!p || !shape || !s.selectedNotes.length) return;
  const grid = DIVISIONS[s.grid] ?? PPQ / 4;
  const first = Math.min(...s.selectedNotes.map((n) => n.t));
  const step = how.bar ? ticksPerBar(meterAt(p.meter, Math.max(0, first))) : how.fine ? Math.max(1, grid / 4) : grid;
  runShape(shape, { ticks: dir * step });
}

/** The articulation new notes on a track are drawn and recorded with: its kind ("arco" when none is chosen or offered). */
export function drawKind(track: Track | null | undefined): string {
  if (!track) return MAIN_ARTICULATION.kind;
  const kind = store.get().drawArt[track.id];
  return kind && offersFor(track).some((o) => o.kind === kind) ? kind : MAIN_ARTICULATION.kind;
}

/**
 * New notes for a track on the articulation it draws with: the notes with its id, and the op that
 * adds it to the track's list (to go first, in the same step), when this is its first note.
 */
export function drawnOn(track: Track, notes: Note[]): { notes: Note[]; ops: Op[] } {
  const kind = drawKind(track);
  const offer = kind === MAIN_ARTICULATION.kind ? null : offersFor(track).find((o) => o.kind === kind);
  if (!offer) return { notes, ops: [] };
  const { id, list } = articulationId(track.articulations, offer);
  if (!id) return { notes, ops: [] };
  const ops: Op[] =
    list === track.articulations ? [] : [{ op: 'updateTrack', track: track.id, patch: { articulations: [...list] } }];
  return { notes: notes.map((n) => ({ ...n, art: id })), ops };
}

/** Where a track's live notes play: the index of the articulation it draws with in its list (0: its own instrument). */
export function liveArtIndex(track: Track): number {
  const kind = drawKind(track);
  if (kind === MAIN_ARTICULATION.kind) return 0;
  const offer = offersFor(track).find((o) => o.kind === kind);
  if (!offer) return 0;
  const i = track.articulations.findIndex(
    (a) =>
      (a.instrument.type === 'sampler' || a.instrument.type === 'performance') &&
      (offer.instrument.type === 'sampler' || offer.instrument.type === 'performance') &&
      a.instrument.pack === offer.instrument.pack &&
      a.instrument.name === offer.instrument.name,
  );
  return i + 1;
}

/**
 * Keep each track's live notes (a keyboard, the touch keys) on the articulation it draws with, as the
 * choice and the song change: a track's list has to have it for it to sound (until a note is on it,
 * live notes play on the instrument itself).
 */
export function followLiveArts(): () => void {
  let tracks: unknown = null;
  let chosen: unknown = null;
  let packs: unknown = null;
  let started = false;
  const check = () => {
    const s = store.get();
    const list = s.project?.tracks;
    if (list === tracks && s.drawArt === chosen && library.packs === packs && engine.started === started) return;
    tracks = list;
    chosen = s.drawArt;
    packs = library.packs;
    started = engine.started;
    for (const t of list ?? []) if (s.drawArt[t.id] || t.articulations.length) engine.setLiveArt(t.id, liveArtIndex(t));
  };
  const offStore = store.subscribe(check);
  const offPacks = library.subscribe(check);
  return () => {
    offStore();
    offPacks();
  };
}

/**
 * The ways of playing of a track's that a Performance part slurs (their instruments sustain, and its
 * legato is on): by kind. None for any other track.
 */
export function slurringKinds(track: Track | null | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  const i = track?.instrument;
  if (!track || i?.type !== 'performance' || i.play?.legato === false) return out;
  const pack = library.packs.find((p) => p.id === i.pack);
  const sustains = (name: string) => pack?.instruments.find((x) => x.name === name)?.performance === 'sus';
  if (sustains(i.name)) out.add(MAIN_ARTICULATION.kind);
  for (const a of track.articulations)
    if (a.instrument.type === 'performance' && sustains(a.instrument.name)) {
      const kind = noteArticulation(track, a.id).kind;
      out.add(kind);
    }
  return out;
}
