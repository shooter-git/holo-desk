/**
 * The Sampler instrument: one of the song's own recordings played from the keys. It has no tool of
 * its own (the list has a ceiling): a track gets one as its instrument ("sample:RECORDING", through
 * track_add and track_set), and kit_set shows and sets its settings and cuts its recording into
 * slices (at its hits, evenly, or where told). What those two tools do for it is here.
 */
import {
  evenSlices,
  formatParam,
  type Instrument,
  type Op,
  type Project,
  SAMPLE_PARAMS,
  SAMPLE_SLICES_MAX,
  sampleSlices,
  sampleValue,
  type Track,
  tickToSeconds,
} from '@holo/session';
import { change, knobValues, plural, type ToolContext, ToolError, type ToolResult } from './common.ts';

export type Sample = Extract<Instrument, { type: 'sample' }>;

/** What the tools' summaries say of it, in one place. */
export const SAMPLER_INSTRUMENT =
  '"sample:RECORDING" makes it a Sampler: one of the song\'s own recordings (by name or id; song_show lists them), or an audio region by name (just the stretch it plays), played from the keys (kit_set has its settings and its slices)';
export const SAMPLER_SETTINGS = `On a Sampler track (one of the song's recordings played from the keys) "knobs" are its settings: mode (Classic: across the keys while a key is held, at its own pitch on "root"; One-shot: to its end whatever the key does; Slices: a piece on each key from "firstKey" up, each at its own pitch, for steps and notes_write), root, tune, fine, start and end (% of the recording), loop with loopStart and loopEnd (%), reverse, attack, release, gain, velocity, filter (Off, Low-pass, High-pass) with cutoff and resonance, drive, voices, slicePlay. "slice" cuts its recording and puts it in Slices: {"how": "hits"} at each hit ("sensitivity" 0-100, default 50: more finds softer hits), {"how": "even", "count": 8}, {"how": "at", "at": [0.5, 1.02]} (seconds into the recording) or {"how": "clear"}; at most ${SAMPLE_SLICES_MAX} pieces.`;

/** One of the song's recordings by its id or its whole name (with or without its ending); `loosely`: by the start of its name. */
function fileRef(project: Project, ref: string, loosely: boolean) {
  const files = project.files ?? [];
  const want = ref.trim().toLowerCase();
  const bare = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase();
  if (loosely) return files.find((f) => bare(f.name).startsWith(want));
  return (
    files.find((f) => f.id === ref.trim()) ?? files.find((f) => f.name.toLowerCase() === want || bare(f.name) === want)
  );
}

/**
 * A Sampler as the model names it, after "sample:": a recording of the song's (the whole of it), or
 * an audio region (the stretch of its recording it plays).
 */
export function sampleInstrumentRef(project: Project, ref: string): Sample {
  // a recording by its name, then an audio region by its, then a recording whose name starts so
  const file = fileRef(project, ref, false);
  if (file) return { type: 'sample', file: file.id };
  const want = ref.trim().toLowerCase();
  for (const track of project.tracks) {
    for (const region of track.regions) {
      const clip = region.audio;
      if (!clip || (region.id !== ref.trim() && region.name.toLowerCase() !== want)) continue;
      const found = project.files?.find((f) => f.id === clip.file);
      if (!found || found.seconds <= 0) throw new ToolError(`${region.name}'s recording isn't in the song`);
      const length =
        (tickToSeconds(project.tempo, region.start + region.length) - tickToSeconds(project.tempo, region.start)) /
        clip.stretch;
      const start = Math.max(0, Math.min(100, (clip.offset / found.seconds) * 100));
      const end = Math.max(start, Math.min(100, ((clip.offset + length) / found.seconds) * 100));
      const whole = start < 0.05 && end > 99.95;
      return {
        type: 'sample',
        file: found.id,
        ...(whole ? {} : { params: { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 } }),
      };
    }
  }
  const near = fileRef(project, ref, true);
  if (near) return { type: 'sample', file: near.id };
  const files = project.files ?? [];
  throw new ToolError(
    files.length
      ? `No recording or audio region "${ref}" in the song. Recordings: ${files.map((f) => `${f.name} (${f.id})`).join(', ')}`
      : 'The song has no recordings: import one first (the import tool brings an attached recording in)',
  );
}

const fileName = (project: Project, id: string) => project.files?.find((f) => f.id === id)?.name ?? id;

/** A Sampler as words: what it plays, every setting with its range, its slices. */
export function samplerText(project: Project, track: Track, inst: Sample): string {
  const file = project.files?.find((f) => f.id === inst.file);
  const slices = sampleSlices(inst);
  const first = Math.round(sampleValue(inst, 'firstKey'));
  return [
    `${track.name}: Sampler playing ${fileName(project, inst.file)} (${inst.file}${file ? `, ${Math.round(file.seconds * 100) / 100} s` : ', not in the song any more'})`,
    ...SAMPLE_PARAMS.map((d) => {
      const range = d.options
        ? d.options.map((o, i) => `${i}=${o}`).join(' ')
        : `${d.min}..${d.max}${d.unit ? ` ${d.unit}` : ''}`;
      return `  ${d.id} = ${formatParam(d, sampleValue(inst, d.id))}  (${d.name}: ${range})`;
    }),
    slices.length
      ? `  slices at ${slices.join(', ')} s: ${slices.length + 1} pieces, on keys ${first} to ${first + slices.length}`
      : '  no slice points (in Slices, the whole stretch is on the first key)',
  ].join('\n');
}

/** kit_set on a Sampler track: its settings shown, set, or its recording cut into slices. */
export async function samplerSet(
  ctx: ToolContext,
  project: Project,
  track: Track,
  inst: Sample,
  knobs: Record<string, unknown> | undefined,
  slice: Record<string, unknown> | undefined,
): Promise<ToolResult> {
  const values = knobs && Object.keys(knobs).length ? knobValues(knobs, SAMPLE_PARAMS, 'The Sampler') : {};
  const update = (next: Sample): Op[] => [{ op: 'updateTrack', track: track.id, patch: { instrument: next } }];
  if (!slice) {
    if (!Object.keys(values).length) return { text: samplerText(project, track, inst) };
    const label = `${track.name}'s Sampler: ${Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}`;
    await change(ctx, project, update({ ...inst, params: { ...inst.params, ...values } }), label);
    return { text: `${label}.`, progress: label };
  }
  const how = slice.how;
  const file = project.files?.find((f) => f.id === inst.file);
  if (!file) throw new ToolError(`${track.name}'s recording isn't in the song any more`);
  const from = (Math.min(sampleValue(inst, 'start'), sampleValue(inst, 'end')) / 100) * file.seconds;
  const to = (Math.max(sampleValue(inst, 'start'), sampleValue(inst, 'end')) / 100) * file.seconds;
  let slices: number[];
  if (how === 'clear') slices = [];
  else if (how === 'even') {
    const count = slice.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > SAMPLE_SLICES_MAX)
      throw new ToolError(`slice even: "count" is how many pieces, 2 to ${SAMPLE_SLICES_MAX}`);
    slices = evenSlices(from, to, count);
  } else if (how === 'at') {
    const at = slice.at;
    if (!Array.isArray(at) || !at.length || !at.every((x) => typeof x === 'number' && Number.isFinite(x)))
      throw new ToolError('slice at: "at" is the cuts in seconds, e.g. [0.5, 1.02, 1.5]');
    const outside = (at as number[]).filter((x) => x <= from || x >= to);
    if (outside.length)
      throw new ToolError(
        `It plays from ${Math.round(from * 1000) / 1000} s to ${Math.round(to * 1000) / 1000} s of its recording: ${outside.join(', ')} ${outside.length > 1 ? 'are' : 'is'} outside that`,
      );
    slices = at as number[];
  } else if (how === 'hits') {
    const sensitivity = slice.sensitivity;
    if (sensitivity !== undefined && (typeof sensitivity !== 'number' || sensitivity < 0 || sensitivity > 100))
      throw new ToolError('slice hits: "sensitivity" is 0 to 100');
    const found = await ctx.api.hits(inst.file, {
      ...(typeof sensitivity === 'number' ? { sensitivity } : {}),
      from,
      to,
    });
    slices = found.hits;
    if (!slices.length)
      return { text: `No hits found in ${file.name} at that sensitivity: try a higher one, or {"how": "even"}.` };
  } else
    throw new ToolError(
      '"slice" is {"how": "hits"}, {"how": "even", "count": N}, {"how": "at", "at": […]} or {"how": "clear"}',
    );
  const kept = sampleSlices({ slices });
  const { slices: _was, ...rest } = inst;
  const next: Sample = {
    ...rest,
    ...(kept.length ? { slices: kept } : {}),
    // (cut up, it plays its pieces)
    ...(how === 'clear'
      ? Object.keys(values).length
        ? { params: { ...inst.params, ...values } }
        : {}
      : { params: { ...inst.params, ...values, mode: 2 } }),
  };
  const pieces = kept.length + 1;
  const first = Math.round(sampleValue(next, 'firstKey'));
  const label =
    how === 'clear' ? `${track.name}'s Sampler: no slices` : `${track.name}'s Sampler: ${plural(pieces, 'slice')}`;
  await change(ctx, project, update(next), label);
  return {
    text:
      how === 'clear'
        ? `${label}.`
        : `${label}, on keys ${first} to ${first + pieces - 1}, cut at ${kept.join(', ')} s.`,
    progress: label,
  };
}
