/**
 * Regions copied from their tracks and pasted onto others, the same way from the studio (Copy, Cut,
 * Paste, a region dragged to another track) and the agent's `regions` tool. A copy holds the regions
 * as they are, a lane to each track they came from; pasted, they keep their spacing, the order they
 * lie in (of takes over each other, the same one is heard) and all that's in them: notes, controllers,
 * score marks, a recording's gain, fades, stretch and edited notes. What belongs to the track (its
 * instrument, effects, level, automation) isn't copied.
 *
 * A note's articulation is an id in its own track's list, so on another track it's looked up again:
 * the same way of playing where that track has it or is offered it, the instrument itself where it isn't.
 */
import {
  type Articulation,
  type ArticulationOffer,
  type AudioFile,
  type Instrument,
  type Note,
  newId,
  noteArticulation,
  type Op,
  type Project,
  type Region,
  secondsToTick,
  type Track,
  tickToSeconds,
} from '@holo/session';

/** A track's regions on the clipboard, and what their notes' articulations are. */
export interface CopiedLane {
  track: string;
  name: string;
  kind: Track['kind'];
  instrument: Instrument;
  articulations: readonly Articulation[];
  /** In the track's own order; `seconds` is how long each plays where it was. */
  regions: { region: Region; seconds: number }[];
}

export interface CopiedRegions {
  /** The song they came from, and its tempo. */
  song: string;
  tempo: Project['tempo'];
  /** All of each track's regions, copied as such: on another track they go to the same places. */
  whole: boolean;
  /** Where the earliest starts, in ticks. */
  start: number;
  /** In the song's order of tracks. */
  lanes: CopiedLane[];
  /** The recordings they play. */
  files: AudioFile[];
}

/** What a track is offered (its pack's articulations), as the studio or the host knows its packs. */
export type OffersOf = (track: Track) => readonly ArticulationOffer[];

const count = (n: number, one: string) => (n === 1 ? `one ${one}` : `${n} ${one}s`);

/** Regions copied, by their ids: null when none of them are in the song. */
export function copyRegions(project: Project, ids: Iterable<string>, whole = false): CopiedRegions | null {
  const wanted = new Set(ids);
  const at = (tick: number) => tickToSeconds(project.tempo, tick);
  const lanes: CopiedLane[] = [];
  for (const t of project.tracks) {
    const regions = t.regions.filter((r) => wanted.has(r.id));
    if (!regions.length) continue;
    lanes.push({
      track: t.id,
      name: t.name,
      kind: t.kind,
      instrument: t.instrument,
      articulations: t.articulations,
      regions: regions.map((region) => ({ region, seconds: at(region.start + region.length) - at(region.start) })),
    });
  }
  if (!lanes.length) return null;
  const all = lanes.flatMap((l) => l.regions.map((r) => r.region));
  const files = new Set(all.map((r) => r.audio?.file));
  return {
    song: project.id,
    tempo: project.tempo,
    whole,
    start: Math.min(...all.map((r) => r.start)),
    lanes,
    files: (project.files ?? []).filter((f) => files.has(f.id)),
  };
}

/** What's copied, in words: "one region of Piano", "all 3 regions of Piano", "5 regions of 2 tracks". */
export function copiedWords(c: CopiedRegions): string {
  const n = c.lanes.reduce((sum, l) => sum + l.regions.length, 0);
  const of = c.lanes.length === 1 ? (c.lanes[0] as CopiedLane).name : `${c.lanes.length} tracks`;
  const all = n === 2 ? 'both regions' : `all ${n} regions`;
  return `${c.whole && n > 1 ? all : count(n, 'region')} of ${of}`;
}

/**
 * Where each copied track's regions go when the first goes on `onto`: the rest on the tracks after it
 * (`shown`: as the studio lists them), each on the next of its own kind.
 */
export function pasteTargets(shown: readonly Track[], c: CopiedRegions, onto: string): string[] {
  let i = shown.findIndex((t) => t.id === onto);
  const first = shown[i];
  if (!first) throw new Error('Select the track to paste on');
  const targets = [onto];
  for (const lane of c.lanes.slice(1)) {
    i++;
    while (i < shown.length && shown[i]?.kind !== lane.kind) i++;
    const next = shown[i];
    if (!next)
      throw new Error(
        `These come from ${c.lanes.length} tracks, and there aren’t enough of their kind from ${first.name} down: add tracks, or copy one track at a time`,
      );
    targets.push(next.id);
  }
  return targets;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** An instrument's sibling that plays it another way (`violins` and `_pizz`: `violins_pizz`), where it's a pack's. */
const sibling = (i: Instrument, suffix: string): Instrument | null =>
  i.type === 'sampler' || i.type === 'performance' ? { type: i.type, pack: i.pack, name: i.name + suffix } : null;
/** The same pack's instrument, whatever its settings. */
const samePlayer = (a: Instrument, b: Instrument | null) => {
  const key = (i: Instrument) => (i.type === 'sampler' || i.type === 'performance' ? `${i.pack} ${i.name}` : null);
  return !!b && key(a) !== null && key(a) === key(b);
};

/** What a track's notes were played by: its instrument, and the articulations they name. */
interface Player {
  instrument: Instrument;
  articulations: readonly Articulation[];
}

/** Notes put on other tracks' own articulations, and those tracks' lists with any that's new to them. */
class OnTracks {
  private readonly offers: OffersOf;
  private readonly lists = new Map<string, { track: Track; list: readonly Articulation[] }>();
  /** Notes a track plays on its instrument itself, their way of playing not one it's offered. */
  private readonly plain = new Map<string, { track: Track; notes: number; kinds: Set<string> }>();

  constructor(offers: OffersOf) {
    this.offers = offers;
  }

  /**
   * A region's notes as `track` plays them: the same array when none of them change. `moved`: these are the
   * notes themselves, not a copy of them, so one the track has no such way of playing for keeps what it says
   * (it plays on the track's own sound all the same), and has it again on a track that does.
   */
  notes(from: Player, track: Track, notes: Note[], moved = false): Note[] {
    if (!notes.some((n) => n.art)) return notes;
    const ids = new Map<string, string | null | undefined>();
    let changed = false;
    const out = notes.map((n) => {
      if (!n.art) return n;
      if (!ids.has(n.art)) ids.set(n.art, this.idOn(from, track, n.art));
      const id = ids.get(n.art);
      if (id === n.art) return n;
      const { art, ...rest } = n;
      const was = from.articulations.find((a) => a.id === art);
      if (was && id === undefined) {
        const p = this.plain.get(track.id) ?? { track, notes: 0, kinds: new Set<string>() };
        p.notes++;
        p.kinds.add(was.name.toLowerCase());
        this.plain.set(track.id, p);
      }
      // (nor is one its own track didn't know lost: that's how such a region comes back from a track without it)
      if (!id && (!was || (moved && !this.listOf(track).some((a) => a.id === art)))) return n;
      changed = true;
      // (in its own place among the note's fields, so it reads as the same note)
      return id ? { ...n, art: id } : rest;
    });
    return changed ? out : notes;
  }

  private listOf(track: Track): readonly Articulation[] {
    return this.lists.get(track.id)?.list ?? track.articulations;
  }

  /**
   * An articulation's id on another track, put in its list if it isn't yet: none (undefined) when it isn't
   * offered it, null when its own instrument is that way of playing.
   */
  private idOn(from: Player, track: Track, art: string): string | null | undefined {
    const was = from.articulations.find((a) => a.id === art);
    if (!was) return undefined;
    const list = this.listOf(track);
    const alike = same(from.instrument, track.instrument);
    const kindOf = (a: Articulation) => noteArticulation({ articulations: [a] }, a.id);
    const kind = kindOf(was);
    const offer = kind.suffix ? this.offers(track).find((o) => o.kind === kind.kind) : undefined;
    // whether one in its list is its way of playing: a note there is on it, or it's of the instrument the
    // track has now (one left by an instrument it had before isn't)
    const plays = (a: Articulation) => {
      if (!kind.suffix || track.regions.some((r) => r.notes.some((n) => n.art === a.id))) return true;
      return samePlayer(a.instrument, offer?.instrument ?? sibling(track.instrument, kind.suffix));
    };
    // the very same sound is there already (its own track, or one with the same instrument)
    const has = (a: Articulation) => same(a.instrument, was.instrument) && (alike || plays(a));
    const there = list.find((a) => a.id === art && has(a)) ?? list.find(has);
    if (there) return there.id;
    // the track's own of the same kind (a pack's are known by their kind; any other by its id, or its name)
    const like = list.filter((a) => kindOf(a).kind === kind.kind && plays(a));
    const own =
      like.find((a) => a.id === art) ??
      like.find((a) => kind.suffix || a.name.trim().toLowerCase() === was.name.trim().toLowerCase());
    if (own) return own.id;
    if (kind.suffix && kindOf({ ...was, instrument: track.instrument }).kind === kind.kind) return null;
    // (a track with the same instrument plays all it can, also with its pack not read here)
    if (!offer && !alike) return undefined;
    const id = this.newIdOn(track, offer?.kind ?? art);
    const got = offer ? { id, name: offer.name, instrument: offer.instrument } : { ...was, id };
    this.lists.set(track.id, { track, list: [...list, got] });
    return id;
  }

  /** An id new to a track: also to its notes, some of which may name one it hasn't got (they'd be on this one). */
  private newIdOn(track: Track, wanted: string): string {
    const taken = new Set(this.listOf(track).map((a) => a.id));
    for (const r of track.regions) for (const n of r.notes) if (n.art) taken.add(n.art);
    let id = wanted;
    for (let k = 2; taken.has(id); k++) id = `${wanted}${k}`;
    return id;
  }

  /** The tracks' lists as changed: these go first, in the same step. */
  ops(): Op[] {
    return [...this.lists.values()].map(({ track, list }) => ({
      op: 'updateTrack',
      track: track.id,
      patch: { articulations: [...list] },
    }));
  }

  words(): string[] {
    return [...this.plain.values()].map(
      ({ track, notes, kinds }) =>
        `${track.name} has no ${[...kinds].join(' or ')}: ${count(notes, 'note')} ${notes === 1 ? 'plays' : 'play'} on its own sound`,
    );
  }
}

/** Why a copied track's regions can't go on a track, or null. */
function wrongKind(lane: Pick<CopiedLane, 'kind'>, to: Track): string | null {
  if (to.kind === lane.kind) return null;
  return lane.kind === 'audio'
    ? `These are recordings: they go on an audio track, and ${to.name} isn’t one`
    : `These are notes: they go on an instrument track, and ${to.name} is an audio track`;
}

/** A recording's length where it's pasted, `from` seconds in: as many seconds as it was, whatever the tempo is there. */
function lengthOf(project: Project, start: number, from: number, length: number, seconds: number): number {
  if (Math.abs(tickToSeconds(project.tempo, start + length) - from - seconds) < 1e-6) return length;
  return Math.max(1, Math.round(secondsToTick(project.tempo, from + seconds) - start));
}

/** What a region plays, for telling whether it's there already (whatever order a note's fields came in). */
const content = (r: Region) =>
  JSON.stringify([r.start, r.length, r.muted, r.notes, r.cc, r.marks ?? [], r.audio], (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

/**
 * A recording's region is the rest of the one before it, cut in two (wherever the cut was moved to since): it
 * starts by the time that ends, and plays what that would there. How many seconds after it, or null.
 */
function goesOn(tempo: Project['tempo'], before: Region, r: Region): number | null {
  const [a, b] = [before.audio, r.audio];
  if (!a || !b || a.file !== b.file || a.stretch !== b.stretch) return null;
  if (r.start < before.start || r.start > before.start + before.length + 1) return null;
  const after = tickToSeconds(tempo, r.start) - tickToSeconds(tempo, before.start);
  return Math.abs(a.offset + after / (a.stretch || 1) - b.offset) < 0.002 ? after : null;
}

/**
 * How a note was played, where a creation kept it (`x.perf`), is in seconds of the song it's from: at another
 * tempo the note is played from the score.
 */
function unplayed(notes: Note[]): Note[] {
  if (!notes.some((n) => n.x?.perf)) return notes;
  return notes.map((n) => {
    if (!n.x?.perf) return n;
    const { x, ...rest } = n;
    const { perf: _, ...others } = x;
    return Object.keys(others).length ? { ...n, x: others } : rest;
  });
}

/**
 * The copied regions pasted, each lane onto its track (`targets`, one to a lane): the earliest at
 * `at`, or all at the places they were copied from (null). One that's there already, the same in
 * every way, isn't put on top of itself, where its notes would sound twice (`doubled`: on its own track
 * it may be, asked for as such). Throws a sentence when they can't be pasted.
 */
export function pasteRegions(
  project: Project,
  c: CopiedRegions,
  to: { targets: readonly string[]; at: number | null; offers: OffersOf; doubled?: boolean },
): { ops: Op[]; made: string[]; notes: string[] } {
  const on = new OnTracks(to.offers);
  const by = to.at === null ? 0 : Math.max(0, Math.round(to.at)) - c.start;
  const ops: Op[] = [];
  const made: string[] = [];
  let there = 0;
  const elsewhere = c.song !== project.id && !same(c.tempo, project.tempo);
  c.lanes.forEach((lane, i) => {
    const track = project.tracks.find((t) => t.id === to.targets[i]);
    if (!track) throw new Error('Select the track to paste on');
    const wrong = wrongKind(lane, track);
    if (wrong) throw new Error(wrong);
    // where each goes: a recording cut in pieces that play straight on does so at any tempo
    // (`at`: to the second, so what's rounded to a tick doesn't add up from piece to piece)
    const places = new Map<Region, { start: number; length: number; at: number }>();
    for (const { region, seconds } of [...lane.regions].sort((a, b) => a.region.start - b.region.start)) {
      let start = region.start + by;
      if (!region.audio) {
        places.set(region, { start, length: region.length, at: 0 });
        continue;
      }
      let at = tickToSeconds(project.tempo, start);
      // (after the last of those it goes on from)
      let before = null;
      for (const [r, place] of places) {
        const after = goesOn(c.tempo, r, region);
        if (after !== null) before = place.at + after;
      }
      if (before !== null) {
        at = before;
        start = Math.round(secondsToTick(project.tempo, at));
      }
      places.set(region, { start, length: lengthOf(project, start, at, region.length, seconds), at });
    }
    for (const { region } of lane.regions) {
      const { start, length } = places.get(region) as { start: number; length: number };
      const id = newId('rgn');
      const copy: Region = structuredClone({
        ...region,
        id,
        start,
        length,
        notes: on.notes(lane, track, elsewhere ? unplayed(region.notes) : region.notes),
      });
      const own = to.doubled && c.song === project.id && track.id === lane.track;
      if (!own && track.regions.some((r) => r.start === start && r.length === length && content(r) === content(copy))) {
        there++;
        continue;
      }
      made.push(id);
      ops.push({ op: 'addRegion', track: track.id, region: copy });
    }
  });
  if (!ops.length) throw new Error(there === 1 ? 'That region is there already' : 'Those regions are there already');
  return { ops: [...on.ops(), ...ops], made, notes: on.words() };
}

/** A region on its way to a place on a track: its own, or another. */
export interface RegionMove {
  from: string;
  to: string;
  region: string;
  start: number;
}

/**
 * Regions moved (or with `copy`, copied) each to its own place, their notes on the articulations of
 * the track they come to.
 */
export function moveRegions(
  project: Project,
  moves: readonly RegionMove[],
  offers: OffersOf,
  copy = false,
): { ops: Op[]; made: string[]; notes: string[] } {
  const on = new OnTracks(offers);
  const ops: Op[] = [];
  const made: string[] = [];
  for (const m of moves) {
    const from = project.tracks.find((t) => t.id === m.from);
    const to = project.tracks.find((t) => t.id === m.to);
    const region = from?.regions.find((r) => r.id === m.region);
    if (!from || !to || !region) continue;
    const notes = from === to ? region.notes : on.notes(from, to, region.notes, !copy);
    if (copy) {
      const id = newId('rgn');
      made.push(id);
      ops.push({ op: 'addRegion', track: to.id, region: structuredClone({ ...region, id, start: m.start, notes }) });
      continue;
    }
    if (from === to && region.start === m.start) continue;
    ops.push({ op: 'moveRegion', from: from.id, to: to.id, region: region.id, start: m.start });
    if (notes !== region.notes) ops.push({ op: 'setNotes', track: to.id, region: region.id, notes });
  }
  return { ops: ops.length ? [...on.ops(), ...ops] : [], made, notes: on.words() };
}
