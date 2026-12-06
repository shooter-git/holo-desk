/**
 * Freezing tracks from the agent's tools (track_set's "freeze", the stack tool's "freeze" and
 * "unfreeze"): a freeze is asked of the host (JobApi.freeze), which renders each track and freezes it to
 * its render, one undo step each; an unfreeze is the agent's own change (`setFrozen` with null), one step.
 * And the line a change ends with when it takes a frozen track out of date (common.ts `change`), so the
 * agent knows to freeze it again once it's done with it.
 */
import { frozenState, type Op, type Project, type Track } from '@holo/session';
import { ApiError } from '../api.ts';
import { change, type ToolContext, ToolError } from './common.ts';

const list = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/**
 * Tracks frozen (or frozen again, out of date): asked of the host, waited for up to about 40 s, and said
 * as they stand. One whose render is current is said so and left; one the host won't freeze, said why.
 * `stack`: a stack's tracks, asked for together.
 */
export async function freezeTracks(
  ctx: ToolContext,
  project: Project,
  tracks: readonly Track[],
  stack?: { id: string; name: string },
): Promise<string> {
  const current = tracks.filter((t) => frozenState(project, t.id) === 'fresh');
  const asked = tracks.filter((t) => !current.includes(t));
  const lines: string[] = [];
  if (current.length)
    lines.push(
      `${list(current.map((t) => t.name))} ${current.length > 1 ? 'are' : 'is'} frozen already, ${current.length > 1 ? 'their renders' : 'its render'} current.`,
    );
  if (!asked.length) return lines.join('\n');
  const nameOf = (id: string) => project.tracks.find((t) => t.id === id)?.name ?? id;
  const answer = await ctx.api
    .freeze(stack && asked.length === tracks.length ? { stack: stack.id } : { tracks: asked.map((t) => t.id) })
    .catch((err: unknown) => {
      // (none could be: why is the model's to read, as any refusal)
      if (err instanceof ApiError && (err.status === 400 || err.status === 409)) throw new ToolError(err.message);
      throw err;
    });
  const by = (state: string) => answer.freezes.filter((f) => f.state === state);
  const frozen = by('frozen');
  if (frozen.length)
    lines.push(
      frozen.length > 1
        ? `${list(frozen.map((f) => nameOf(f.track)))} are frozen: each plays its render, rendered on the host (one undo step each), light to play. Faders, pans, sends and mutes stay live; an edit to what one plays (its notes, instrument or plugins) plays it live again until it's frozen again.`
        : `${nameOf(frozen[0]?.track ?? '')} is frozen: it plays its render, rendered on the host (one undo step), light to play. Its fader, pan, sends and mute stay live; an edit to what it plays (its notes, instrument or plugins) plays it live again until it's frozen again.`,
    );
  const going = [...by('waiting'), ...by('rendering')];
  if (going.length)
    lines.push(
      `Still being frozen on the host: ${going.map((f) => `${nameOf(f.track)} (${f.state === 'waiting' ? 'waiting its turn' : f.line || 'rendering'})`).join(', ')}. ${going.length > 1 ? 'Each lands' : 'It lands'} on its own as one undo step; asking to freeze ${going.length > 1 ? 'them' : 'it'} again waits for the same render.`,
    );
  for (const f of by('failed')) lines.push(`${nameOf(f.track)} wasn't frozen: ${f.error ?? 'the render failed'}.`);
  if (answer.refused.length)
    lines.push(`Not frozen: ${answer.refused.map((r) => `${nameOf(r.track)} (${r.error})`).join('; ')}.`);
  return lines.join('\n');
}

/** Tracks unfrozen: one step, each played live again (its render stays listed: Undo freezes it again). */
export async function unfreezeTracks(ctx: ToolContext, project: Project, tracks: readonly Track[]): Promise<string> {
  const frozen = tracks.filter((t) => t.frozen);
  if (!frozen.length)
    throw new ToolError(`${list(tracks.map((t) => t.name))} ${tracks.length > 1 ? "aren't" : "isn't"} frozen`);
  const ops: Op[] = frozen.map((t) => ({ op: 'setFrozen', track: t.id, frozen: null }));
  const label = `Unfroze ${list(frozen.map((t) => t.name))}`;
  await change(ctx, project, ops, label);
  return `${label}: ${frozen.length > 1 ? 'they play' : 'it plays'} live again.`;
}
