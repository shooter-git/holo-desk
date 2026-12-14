/**
 * Recordings that stay where they sound when the song's tempo changes. A change of tempo before an
 * audio region moves where it plays (its ticks stay, the seconds they fall at don't); here, each audio
 * region that plays its recording at its own speed (`stretch` 1) keeps its start and its length in
 * seconds instead, its ticks worked out again for the new tempo. MIDI keeps its bars and beats.
 *
 * The Tempo lane and the agent's tempo changes use it, in the same change as the tempo, and so can
 * anything else that moves the bars under a recording (matching the song to one).
 */
import { type Op, type Project, secondsToTick, type TempoPoint, tickToSeconds } from '@holo/session';

/**
 * The changes that keep each audio region (stretch 1) at the seconds it plays at with the tempo
 * `before`, once the song plays with the tempo `after`. None for a region that stays put anyway.
 */
export function keepRecordingsOps(
  project: Pick<Project, 'tracks'>,
  before: readonly TempoPoint[],
  after: readonly TempoPoint[],
): Op[] {
  const ops: Op[] = [];
  for (const t of project.tracks) {
    for (const r of t.regions) {
      if (r.audio?.stretch !== 1) continue;
      const from = tickToSeconds(before, r.start);
      const to = tickToSeconds(before, r.start + r.length);
      const start = Math.max(0, Math.round(secondsToTick(after, from)));
      const length = Math.max(1, Math.round(secondsToTick(after, to)) - start);
      if (start === r.start && length === r.length) continue;
      ops.push({ op: 'updateRegion', track: t.id, region: r.id, patch: { start, length } });
    }
  }
  return ops;
}
