/**
 * The `regions` tool's actions on notes rather than regions: a track's articulations (what its pack
 * offers it, what its notes are on), notes put on one, and the Legato and Shape tools of the Piano
 * Roll (MIDI_NOTE_EDITS). They act on the studio's selection ("region": "selected": its selected
 * notes, else its selected regions), on regions by id or name, or on a track's notes, each narrowed
 * to "start"…"end" where given. The studio's controls run the same edits (@holo/agent/edits).
 */
import {
  type ArticulationOffer,
  canPerform,
  DIVISIONS,
  MAIN_ARTICULATION,
  type Note,
  noteArticulation,
  type Project,
  type Region,
  type Track,
  tidyArticulations,
} from '@holo/session';
import type { Args } from '../args.ts';
import {
  articulationCounts,
  articulationEdit,
  legatoGapOf,
  MIDI_NOTE_EDITS,
  noteShape,
  notOffered,
  offerNamed,
  shapeArgs,
  shapeOps,
  trackOffers,
} from '../edits/index.ts';
import {
  barsText,
  bool,
  change,
  num,
  plural,
  position,
  str,
  type ToolContext,
  ToolError,
  type ToolResult,
  trackRef,
} from './common.ts';

export const NOTE_ACTIONS = ['articulations', 'articulation', 'shape'] as const;
export type NoteAction = (typeof NOTE_ACTIONS)[number];

export const SHAPES = MIDI_NOTE_EDITS.map((s) => s.id);

/** What these actions add to the regions tool's description. */
export const NOTE_ACTIONS_HELP = `Notes (MIDI), the region's or "selected" (the studio's selected notes, else its selected regions) or a "track"'s, from "start" to "end" where given: articulations shows what the track's pack offers it (pizzicato, spiccato, tremolo, staccato, marcato, fortepiano: its instrument's siblings) and which its notes are on ("refresh": true drops articulations no note is on any more); articulation puts the notes on one ("articulation": "pizz", "spic", "trem", "stac", "marc", "fp", or "arco" for the instrument's own); shape runs a Piano Roll tool on them ("shape", with "amount" and "seed" where it takes them): ${MIDI_NOTE_EDITS.map((s) => `${s.id}${s.args.length ? ` (amount: ${s.args[0]?.describe})` : ''}`).join(', ')} (slur: one bow, each note to the next, heard only on a track on the Performance player: track_set "performance"; separate: a bow each; the others as the Piano Roll's Shape menu names them). The notation writes articulations too: notes_write's [pizz] … [arco].`;

interface Picked {
  track: Track;
  pick: (n: Note, r: Region) => boolean;
  what: string;
}

/** The notes the arguments name: the studio's selection, regions by id or name, or a track's, each from "start" to "end". */
async function pickNotes(ctx: ToolContext, project: Project, args: Args): Promise<Picked> {
  const ref = str(args, 'region')?.trim();
  const trackText = str(args, 'track');
  const startText = str(args, 'start');
  const endText = str(args, 'end');
  const from = startText ? position(project, startText, 'start') : Number.NEGATIVE_INFINITY;
  const to = endText ? position(project, endText, 'end') : Number.POSITIVE_INFINITY;
  if (to <= from) throw new ToolError('"end" must come after "start"');
  const span = (r: Region, n: Note) => r.start + n.t >= from && r.start + n.t < to;
  const spanText =
    Number.isFinite(from) || Number.isFinite(to) ? ` from ${startText ?? 'the start'} to ${endText ?? 'the end'}` : '';
  if (ref && /^selected$/i.test(ref)) {
    const sel = (await ctx.api.state()).selection;
    const refs = sel?.noteRefs ?? [];
    const track = trackText ? trackRef(project, trackText) : project.tracks.find((t) => t.id === sel?.track);
    if (refs.length && track) {
      const chosen = new Map(refs.map((x) => [x.region, new Set(x.notes)]));
      const byRegion = new Map(track.regions.map((r) => [r.id, r]));
      const notes = new Set<Note>();
      for (const [id, idx] of chosen) {
        const r = byRegion.get(id);
        if (r) for (const i of idx) if (r.notes[i]) notes.add(r.notes[i] as Note);
      }
      if (notes.size)
        return {
          track,
          pick: (n, r) => notes.has(n) && span(r, n),
          what: `${plural(notes.size, 'selected note')} on ${track.name}`,
        };
    }
    const ids = sel?.regions ?? [];
    const owner = track ?? project.tracks.find((t) => t.regions.some((r) => ids.includes(r.id)));
    const mine = owner?.regions.filter((r) => ids.includes(r.id) && !r.audio) ?? [];
    if (!owner || !mine.length)
      throw new ToolError('Nothing is selected in the studio: say the "region" (its id or name), or the "track"');
    const set = new Set(mine.map((r) => r.id));
    return {
      track: owner,
      pick: (n, r) => set.has(r.id) && span(r, n),
      what: `${plural(mine.length, 'selected region')}${spanText}`,
    };
  }
  if (ref) {
    const all = project.tracks.flatMap((t) => t.regions.map((region) => ({ track: t, region })));
    const scope = trackText ? trackRef(project, trackText) : null;
    const found =
      all.find((f) => f.region.id === ref) ??
      all.find((f) => (!scope || f.track.id === scope.id) && f.region.name.toLowerCase() === ref.toLowerCase());
    if (!found)
      throw new ToolError(
        `No region "${ref}"${scope ? ` on ${scope.name}` : ''}: regions {"action": "show"} lists them`,
      );
    if (found.region.audio) throw new ToolError(`"${found.region.name}" is a recording: these are for notes`);
    return {
      track: found.track,
      pick: (n, r) => r.id === found.region.id && span(r, n),
      what: `"${found.region.name || 'the region'}"${spanText}`,
    };
  }
  const track = trackRef(project, trackText);
  return {
    track,
    pick: (n, r) => !r.audio && span(r, n),
    what:
      Number.isFinite(from) || Number.isFinite(to)
        ? `${track.name}, ${barsText(project, Math.max(0, from), Number.isFinite(to) ? to : Math.max(1, from + 1))}`
        : `${track.name}'s notes`,
  };
}

/** A track's articulations, in words: offered, on its list, and how many notes are on each. */
function describeArticulations(track: Track, offers: readonly ArticulationOffer[]): string {
  if (!offers.length && !track.articulations.length)
    return `${track.name} has no articulations: its instrument has no siblings in its pack (pizzicato, spiccato, tremolo, staccato, marcato or fortepiano samples).`;
  const counts = articulationCounts(track);
  const lines = [`${track.name}'s articulations (notes_write's [kind] … [arco] puts notes on one):`];
  for (const o of offers) {
    const listed = track.articulations.find((a) => noteArticulation(track, a.id).kind === o.kind);
    const n = counts.get(o.kind) ?? 0;
    lines.push(
      `  ${o.kind}  ${o.name}${o.suffix ? ` (${o.instrument.type === 'sampler' || o.instrument.type === 'performance' ? `${o.instrument.pack}/${o.instrument.name}` : ''})` : ' (the instrument itself)'}: ${plural(n, 'note')}${listed ? `, art=${listed.id}` : ''}`,
    );
  }
  for (const a of track.articulations)
    if (!offers.some((o) => o.suffix && noteArticulation(track, a.id).kind === o.kind))
      lines.push(
        `  art=${a.id}  ${a.name} (not offered by the pack): ${plural(
          track.regions.reduce((k, r) => k + r.notes.filter((x) => x.art === a.id).length, 0),
          'note',
        )}`,
      );
  return lines.join('\n');
}

export async function noteAction(
  ctx: ToolContext,
  project: Project,
  action: NoteAction,
  args: Args,
): Promise<ToolResult> {
  if (action === 'articulations') {
    const track = trackRef(project, str(args, 'track'));
    const offers = trackOffers(track, await ctx.api.packs());
    if (bool(args, 'refresh')) {
      const next = tidyArticulations(
        track.articulations,
        track.regions.flatMap((r) => r.notes),
      );
      if (next !== track.articulations) {
        const gone = track.articulations.filter((a) => !next.includes(a));
        const label = `${track.name}: dropped ${gone.map((a) => a.name).join(', ')} (no note on it)`;
        await change(
          ctx,
          project,
          [{ op: 'updateTrack', track: track.id, patch: { articulations: [...next] } }],
          label,
        );
        const after = { ...track, articulations: [...next] };
        return { text: `${label}.\n${describeArticulations(after, offers)}`, progress: label };
      }
    }
    return { text: describeArticulations(track, offers) };
  }
  const { track, pick, what } = await pickNotes(ctx, project, args);
  if (track.kind === 'audio') throw new ToolError(`${track.name} is an audio track: these are for notes`);
  if (action === 'articulation') {
    const word = str(args, 'articulation')?.trim();
    if (!word) throw new ToolError('Say the "articulation": pizz, spic, trem, stac, marc, fp, or arco');
    const offers = trackOffers(track, await ctx.api.packs());
    const offer = offerNamed(offers, word);
    if (!offer) throw new ToolError(notOffered(track, offers, word));
    const { ops, changed } = articulationEdit(track, offer, pick);
    if (!ops.length)
      return {
        text: `Those notes are already ${offer.kind === MAIN_ARTICULATION.kind ? 'on the instrument itself' : `on ${offer.name}`}.`,
      };
    const label = `${offer.name}: ${plural(changed.size, 'note')} of ${what}`;
    await change(ctx, project, ops, label);
    return { text: `${label}.`, progress: label };
  }
  const id = str(args, 'shape')?.trim();
  const shape = id ? noteShape(id) : undefined;
  if (!shape) throw new ToolError(`Say the "shape": ${SHAPES.join(', ')}`);
  const amount = num(args, 'amount');
  const seed = num(args, 'seed');
  const given: Record<string, number> = {};
  if (amount !== undefined && shape.args[0]) given[shape.args[0].name] = amount;
  if (seed !== undefined) given.seed = seed;
  const unit = str(args, 'unit');
  const { ops, count } = shapeOps(track, pick, shape, shapeArgs(shape, given), {
    tempo: project.tempo,
    meter: project.meter,
    grid: (unit && DIVISIONS[unit]) || DIVISIONS['1/16'] || 240,
    legatoGap: legatoGapOf(track),
  });
  if (!ops.length) throw new ToolError(`No notes in ${what} to shape`);
  const label = `${shape.name}: ${plural(count, 'note')} of ${what}`;
  await change(ctx, project, ops, label);
  const unheard = shape.id === 'slur' ? await unheardSlur(ctx, track) : '';
  return { text: `${label}.${unheard}`, progress: label };
}

/** What to know of a slur that won't be heard: only the Performance player hands a note over to the next. */
async function unheardSlur(ctx: ToolContext, track: Track): Promise<string> {
  const i = track.instrument;
  if (i.type === 'performance') return '';
  return canPerform(i, await ctx.api.packs())
    ? ` The slur won't be heard as one yet: ${track.name} isn't on the Performance player, so each note still starts on its own (track_set "performance": true puts it on; the slur stays).`
    : ` The slur is only marked: ${track.name}'s instrument has no Performance player, so each note still starts on its own and lasts until the next.`;
}
