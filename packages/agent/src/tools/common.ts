/**
 * What every tool shares: its shape, its errors, and the small checks that turn the model's words
 * (a track's name, "9.3", "1/8") into the song's own references, or a plain reason they can't be.
 */
import {
  applyOps,
  type Bus,
  barToTick,
  type Channel,
  DIVISIONS,
  firstBar,
  type Instrument,
  type MiddleC,
  type Op,
  type PackLookup,
  type Project,
  packLookup,
  parsePosition,
  parseProject,
  type Track,
  tickToBarBeat,
} from '@holo/session';
import { ApiError, type Attachment, type Image, type JobApi, type PlayedNote } from '../api.ts';
import type { ArgDef, Args } from '../args.ts';
import { outOfDateBy, outOfDateLine } from '../edits/freeze.ts';
import { tempoUpToDate } from '../edits/tempo.ts';
import type { CheckMemory } from './check.ts';

export type ToolKind = 'see' | 'change' | 'play' | 'ask';

/** A listen under way, a part (one tool call) at a time. */
export interface Listening {
  /** When it began, on this process's clock; how long it may last in all, and the quiet that ends it (ms). */
  started: number;
  maxMs: number;
  quietMs: number;
  /** Its notes so far, their times in ms from its start. */
  notes: PlayedNote[];
  /** How many parts came back, and when the last did. */
  parts: number;
  lastPart: number;
  /** Added to the times HO[LO] gives: past zero once it had to begin listening again (it waited too long). */
  offset: number;
}

/** What the tools keep from one call to the next: the MCP server lives as long as the harness's run. */
export interface ToolMemory {
  listening: Listening | null;
  /** The notes of the last listen that ended. */
  lastListen: PlayedNote[] | null;
  /** The versions of the song named this turn (the version tool), for the reply's view to play or keep. */
  versions: string[];
  /** The song as it was before this request's first change. */
  first?: Project;
  /** This request's mix checks, with the Mixing playbook on (playbook.ts); none without it. */
  mix?: CheckMemory;
}

export const newMemory = (): ToolMemory => ({ listening: null, lastListen: null, versions: [] });

export interface ToolContext {
  api: JobApi;
  /** How the studio names middle C (MIDI 60): the agent reads and writes note names the same way. */
  middleC: MiddleC;
  /** Made once per run (mcp.ts), so a listen in parts is heard as one. */
  memory: ToolMemory;
  /**
   * The size (bytes) of the largest picture the harness shows its model, when it has such a limit: a
   * bigger one never reaches the model, so a tool makes its pictures fit or says it can't.
   */
  pictureBytes?: number;
  /**
   * Lines the call's reply ends with, from what it did on the way (a change that took a frozen track
   * out of date says so: `change`). Given each call afresh (mcp.ts); left out, none are kept.
   */
  notes?: string[];
  /**
   * How freezing a track again is said, where a change took frozen tracks out of date (`names`: theirs;
   * `many`: more than one): the agent's call by default, a command from a terminal.
   */
  freezeHow?: (names: string, many: boolean) => string;
}

export interface ToolResult {
  text: string;
  images?: Image[];
  /** A few words for the bar while the agent works, when the tool changed something. */
  progress?: string;
}

export interface Tool {
  name: string;
  kind: ToolKind;
  /** The description the model reads: what it does, units, an example. */
  summary: string | ((ctx: { middleC: MiddleC }) => string);
  args: ArgDef[];
  /**
   * How many characters its text may come to, for a tool whose answer is wanted whole: Claude Code puts one
   * over 50,000 in a file instead, unless the list says more, and the sealed agent has no tool to open it.
   */
  resultChars?: number;
  run(ctx: ToolContext, args: Args): Promise<ToolResult>;
}

/** A mistake in what the model asked for, said plainly so it can fix it and try again. */
export class ToolError extends Error {}

export function describeTool(tool: Tool, middleC: MiddleC): string {
  return typeof tool.summary === 'function' ? tool.summary({ middleC }) : tool.summary;
}

// ---- reading arguments (already checked against the tool's ArgDefs) ----

export const str = (a: Args, k: string): string | undefined =>
  typeof a[k] === 'string' ? (a[k] as string) : undefined;
export const num = (a: Args, k: string): number | undefined =>
  typeof a[k] === 'number' ? (a[k] as number) : undefined;
export const bool = (a: Args, k: string): boolean | undefined =>
  typeof a[k] === 'boolean' ? (a[k] as boolean) : undefined;
export const obj = (a: Args, k: string): Record<string, unknown> | undefined =>
  typeof a[k] === 'object' && a[k] !== null && !Array.isArray(a[k]) ? (a[k] as Record<string, unknown>) : undefined;

export function need(a: Args, k: string): string {
  const v = str(a, k)?.trim();
  if (!v) throw new ToolError(`Say "${k}"`);
  return v;
}

export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// ---- what the user attached ----

/** An attachment's id, as HO[LO] makes them. */
const ATTACHMENT_ID = /^att_[0-9a-f]{12}$/;

/** An attachment of this conversation's, or a plain reason it can't be read. */
/** Recordings the host decodes itself (WAV, FLAC, AIFF): the rest (MP3, Ogg, M4A) only a browser does. */
export const HOST_DECODES: ReadonlySet<string> = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/aiff',
  'audio/x-aiff',
]);

export async function getAttachment(ctx: ToolContext, id: string): Promise<Attachment> {
  if (!ATTACHMENT_ID.test(id))
    throw new ToolError(`"${id}" isn't an attachment's id: they look like att_0123456789ab, as the request lists them`);
  try {
    return await ctx.api.attachment(id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      throw new ToolError(
        `Attachment ${id} is gone: HO[LO] keeps attachments for 7 days (or there was never one with that id). Ask the user to attach it again if you need it.`,
      );
    if (err instanceof ApiError && err.status === 403 && /attachment/i.test(err.message))
      throw new ToolError(
        `Attachment ${id} isn't this conversation's: you can read only what was attached to this song's requests in it.`,
      );
    throw err;
  }
}

// ---- the song's references ----

const names = (project: Project) => project.tracks.map((t) => `"${t.name}"`).join(', ') || 'none';

/**
 * A track by id, exact name, or the start of one name (case aside). A start that fits two tracks is
 * refused rather than guessed: writing into the wrong part is worse than asking again.
 */
export function trackRef(project: Project, ref: string | undefined): Track {
  const text = ref?.trim();
  if (!text) throw new ToolError(`Say which track. The tracks: ${names(project)}`);
  const lower = text.toLowerCase();
  const exact = project.tracks.find((t) => t.id === text) ?? project.tracks.find((t) => t.name.toLowerCase() === lower);
  if (exact) return exact;
  const starts = project.tracks.filter((t) => t.name.toLowerCase().startsWith(lower));
  if (starts.length === 1) return starts[0] as Track;
  if (starts.length > 1)
    throw new ToolError(`"${text}" could be ${starts.map((t) => `"${t.name}"`).join(' or ')}: say which`);
  throw new ToolError(`No track "${text}". The tracks: ${names(project)}`);
}

/** Where a mix setting lives: a track's channel, a bus's, or the master's. */
export interface ChannelRef {
  /** The id ops use: a track id, a bus id or "master". */
  id: string;
  name: string;
  channel: Channel;
  kind: 'track' | 'bus' | 'master';
  track?: Track;
  bus?: Bus;
}

export function channelRef(project: Project, ref: string | undefined): ChannelRef {
  const text = ref?.trim() ?? '';
  const lower = text.toLowerCase();
  if (lower === 'master' || lower === 'stereo out')
    return { id: 'master', name: 'the master', channel: project.master, kind: 'master' };
  const bus = project.buses.find((b) => b.id === text || b.name.toLowerCase() === lower);
  if (bus) return { id: bus.id, name: bus.name, channel: bus.channel, kind: 'bus', bus };
  try {
    const track = trackRef(project, text);
    return { id: track.id, name: track.name, channel: track.channel, kind: 'track', track };
  } catch (err) {
    const buses = project.buses.map((b) => `"${b.name}"`).join(', ');
    throw new ToolError(
      `${err instanceof Error ? err.message : String(err)}${buses ? `; the buses: ${buses}` : ''}; or "master"`,
    );
  }
}

/** A position: "14" (bar 14), "14.3" (its third beat), "14.3.2" (and sixteenth), or "t:3840" (a tick). */
export function position(project: Project, text: string | undefined, what = 'position'): number {
  const t = text?.trim();
  if (!t) throw new ToolError(`Say the ${what} as bar.beat.sixteenth, e.g. "9" or "9.3"`);
  let tick: number;
  try {
    tick = parsePosition(project.meter, t);
  } catch {
    throw new ToolError(`"${t}" isn't a ${what}: use bar.beat.sixteenth, e.g. "9", "9.3" or "9.3.2"`);
  }
  const lowest = firstBar(project.meter);
  if (!Number.isFinite(tick)) throw new ToolError(`"${t}" isn't a ${what}: use bar.beat.sixteenth, e.g. "9" or "9.3"`);
  if (tick < 0 || (!t.startsWith('t:') && Number(t.split(/[.\s]/)[0]) < lowest))
    throw new ToolError(`"${t}" is before the song starts (its first bar is ${lowest})`);
  return Math.round(tick);
}

/** A bar number as the tick it starts at. */
export function barTick(project: Project, bar: number): number {
  const lowest = firstBar(project.meter);
  if (!Number.isInteger(bar) || bar < lowest) throw new ToolError(`Bars count from ${lowest}`);
  return barToTick(project.meter, bar);
}

export const barOf = (project: Project, tick: number): number => tickToBarBeat(project.meter, tick).bar;

/** "bar 9" or "bars 9–12", for the span [from, to). */
export function barsText(project: Project, from: number, to: number): string {
  const a = barOf(project, from);
  const b = barOf(project, Math.max(from, to - 1));
  return a === b ? `bar ${a}` : `bars ${a}–${b}`;
}

/** A note unit ("1/8", "1/16", "1/4T"…) in ticks. */
export function unitTicks(unit: string | undefined): number {
  const t = DIVISIONS[unit ?? '1/8'];
  if (!t) throw new ToolError(`"unit" must be one of ${Object.keys(DIVISIONS).join(', ')}`);
  return t;
}

export const UNITS = Object.keys(DIVISIONS);

// ---- changing the song ----

/** The longest label an undo step takes: the server refuses a batch whose label is longer. */
export const LABEL_MAX = 80;

/**
 * A change's label as the studio takes it: one line of at most LABEL_MAX characters. Tools make theirs
 * from what they changed (a track's name and each send it set), which can run longer: it's cut at a
 * word, with "…", rather than have the change refused for it.
 */
export function stepLabel(label: string): string {
  const line =
    label
      .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Agent change';
  if (line.length <= LABEL_MAX) return line;
  const cut = wholeCharacters(line, LABEL_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > LABEL_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/u, '')}…`;
}

const graphemes =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/**
 * The start of `text`, at most `max` UTF-16 units (as the server counts), cut between characters as
 * people see them: never inside an emoji (or its surrogate pair), nor between a letter and its accent.
 */
function wholeCharacters(text: string, max: number): string {
  if (!graphemes) {
    // at least never half of a surrogate pair
    const unit = text.charCodeAt(max - 1);
    return text.slice(0, unit >= 0xd800 && unit <= 0xdbff ? max - 1 : max);
  }
  let end = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (end + segment.length > max) break;
    end += segment.length;
  }
  return text.slice(0, end);
}

/**
 * Send changes to the requester's studio as one batch (a fresh id, so a retry can't apply it twice).
 * They're tried on this copy of the song first, so a change the studio would refuse is refused here,
 * with the reason, before anything is sent. One that leaves the song's tempo out of date (a ramp or a
 * fermata without its steps) brings it up to date in the same batch.
 */
export async function change(
  ctx: ToolContext,
  project: Project,
  given: Op[],
  label: string,
): Promise<number | undefined> {
  if (!given.length) throw new ToolError('Nothing to change');
  let ops = given;
  let after: Project;
  try {
    // the studio checks the result the same way before it takes the change
    after = applyOps(project, ops);
    const tempo = tempoUpToDate(after);
    if (tempo) {
      ops = [...ops, tempo];
      after = applyOps(after, [tempo]);
    }
    parseProject(after);
  } catch (err) {
    throw new ToolError(`That change can't be made: ${err instanceof Error ? err.message : String(err)}`);
  }
  const r = await ctx.api.ops(ops, stepLabel(label), crypto.randomUUID());
  if (!r.ok) throw new ToolError('The studio refused the change');
  // (one song a request; a session from a terminal or an app may go on to another)
  if (ctx.memory.first?.id !== project.id) ctx.memory.first = project;
  if (ctx.memory.mix?.song === project.id) ctx.memory.mix.changed = true;
  // a frozen track edited plays live until it's frozen again: said, so it's frozen again once done
  const thawed = outOfDateBy(project, after);
  if (thawed.length)
    ctx.notes?.push(
      outOfDateLine(
        thawed,
        ctx.freezeHow ??
          ((names, many) =>
            many ? 'track_set with "freeze": true for each' : `track_set {"track": "${names}", "freeze": true}`),
      ),
    );
  return r.revision;
}

/** A number set by name ("mix": 30), checked against a list of knobs; options may be given by name. */
export function knobValues(
  given: Record<string, unknown>,
  defs: readonly { id: string; name: string; min: number; max: number; options?: string[]; unit?: string }[],
  owner: string,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, raw] of Object.entries(given)) {
    const def = defs.find((d) => d.id === k) ?? defs.find((d) => d.name.toLowerCase() === k.toLowerCase());
    if (!def) throw new ToolError(`${owner} has no "${k}": ${defs.map((d) => d.id).join(', ')}`);
    let v: number;
    if (typeof raw === 'number') v = raw;
    else if (typeof raw === 'string' && /^\s*-?[\d.]+\s*$/.test(raw)) v = Number(raw);
    else if (typeof raw === 'string' && def.options) {
      const i = def.options.findIndex((o) => o.toLowerCase() === raw.trim().toLowerCase());
      if (i < 0) throw new ToolError(`${def.id} is one of ${def.options.map((o, j) => `${j}=${o}`).join(', ')}`);
      v = i;
    } else if (typeof raw === 'boolean' && def.options?.length === 2) v = raw ? 1 : 0;
    else throw new ToolError(`${def.id} takes a number${def.options ? ' or an option name' : ''}`);
    if (!Number.isFinite(v) || v < def.min || v > def.max) {
      const range = def.options
        ? def.options.map((o, j) => `${j}=${o}`).join(', ')
        : `${def.min} to ${def.max}${def.unit ? ` ${def.unit}` : ''}`;
      throw new ToolError(`${def.id} goes ${def.options ? 'through' : 'from'} ${range} (got ${raw})`);
    }
    out[def.id] = v;
  }
  return out;
}

/** What the installed packs say of a pack instrument (its category), for its colour: fetched only for one. */
export async function packHints(api: JobApi, instrument: Instrument): Promise<PackLookup | undefined> {
  if (instrument.type !== 'sampler' && instrument.type !== 'performance') return undefined;
  return packLookup(await api.packs());
}

/** The packs' hints for these tracks' colours, fetched only when one of them plays a pack's instrument. */
export async function tracksHints(api: JobApi, tracks: readonly Track[]): Promise<PackLookup | undefined> {
  const one = tracks.find((t) => t.instrument.type === 'sampler' || t.instrument.type === 'performance');
  return one ? packHints(api, one.instrument) : undefined;
}
