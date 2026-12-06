/**
 * Freezing tracks for the agent (@holo/session freeze.ts), as the studio freezes them: the server's own
 * `POST /api/projects/:id/freeze`, on the song as the job has it (the studio's last changes saved first),
 * each track rendered in the host's queue and then frozen to its render, one undo step each ("HO[LO]:
 * Freeze <track>"). Unfreezing is an op (`setFrozen` with null), the agent's own change.
 *
 * - POST …/freeze `{ tracks: [ids] }` or `{ stack }`: started, and waited for up to about 40 s. The answer
 *   is each track's freeze as it stands (frozen, waiting, rendering, or failed with why) and the tracks
 *   that can't be frozen, with why.
 * - GET …/freeze?jobs=a,b: those freezes waited for again, up to about 40 s, for one that wasn't done.
 *
 * A freeze not done by then goes on on the host and lands on its own.
 */
import { bad, body, ID } from '../check.ts';
import type { JobRouteKit, JobRoutes } from './index.ts';

/** How long a call waits for its freezes to land (ms): a harness cuts a tool's call at 60 s. */
const WAIT_MS = 40_000;
const EVERY_MS = 500;

/** A track's freeze as it stands. */
export interface FreezeOutcome {
  track: string;
  job: string;
  state: 'frozen' | 'waiting' | 'rendering' | 'failed';
  /** How far it has got (rendering). */
  line?: string;
  /** Why it failed. */
  error?: string;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** A freeze as the host has it now. */
async function outcome(kit: JobRouteKit, project: string, j: { track: string; id: string }): Promise<FreezeOutcome> {
  const res = await kit.own('GET', `/api/bounce-jobs/${encodeURIComponent(j.id)}`);
  const base = { track: j.track, job: j.id };
  const s = res.json() as {
    project?: string;
    state?: string;
    line?: string;
    error?: string | null;
    freeze?: { landed?: boolean };
  };
  // (another song's job is none of this one's)
  if (res.statusCode === 404 || s.project !== project)
    return { ...base, state: 'failed', error: 'The host has no such freeze (it may have been started again)' };
  if (s.state === 'failed') return { ...base, state: 'failed', error: s.error ?? 'The render failed' };
  // rendered: frozen once the track is frozen to it (through the studio, a moment after)
  if (s.state === 'done')
    return s.freeze?.landed
      ? { ...base, state: 'frozen' }
      : { ...base, state: 'rendering', line: 'freezing it to its render' };
  if (s.state === 'waiting') return { ...base, state: 'waiting' };
  return { ...base, state: 'rendering', ...(s.line ? { line: s.line } : {}) };
}

/** The freezes followed until each has landed or failed, or the wait is over. */
async function follow(
  kit: JobRouteKit,
  project: string,
  list: { track: string; id: string }[],
): Promise<FreezeOutcome[]> {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const out = await Promise.all(list.map((j) => outcome(kit, project, j)));
    if (out.every((o) => o.state === 'frozen' || o.state === 'failed') || Date.now() >= until) return out;
    await wait(EVERY_MS);
  }
}

const freeze: JobRoutes = (kit) => {
  const { app, J, forJob, jobs, own } = kit;
  app.post(
    `${J}/freeze`,
    forJob(async (req, reply, job) => {
      const b = body(req);
      const stack = b.stack;
      const tracks = b.tracks;
      if (stack !== undefined && (typeof stack !== 'string' || !ID.test(stack))) throw bad('stack is a stack’s id');
      if (
        tracks !== undefined &&
        (!Array.isArray(tracks) ||
          !tracks.length ||
          tracks.length > 64 ||
          !tracks.every((t) => typeof t === 'string' && ID.test(t)))
      )
        throw bad('tracks are 1 to 64 tracks’ ids');
      if ((stack === undefined) === (tracks === undefined)) throw bad('Say tracks or a stack');
      // (the song as the job has it: the studio's last changes saved first)
      await jobs.song(job);
      const res = await own('POST', `/api/projects/${encodeURIComponent(job.view.project)}/freeze`, {
        ...(stack !== undefined ? { stack } : { tracks }),
      });
      const started = res.json() as {
        jobs?: { track: string; id: string }[];
        refused?: { track: string; error: string }[];
        error?: string;
      };
      if (res.statusCode !== 202)
        return reply
          .code(res.statusCode)
          .send({ error: started.error ?? 'Nothing to freeze', refused: started.refused ?? [] });
      return { freezes: await follow(kit, job.view.project, started.jobs ?? []), refused: started.refused ?? [] };
    }),
  );
  app.get(
    `${J}/freeze`,
    forJob(async (req, _reply, job) => {
      const given = (req.query as { jobs?: unknown }).jobs;
      const ids = typeof given === 'string' ? given.split(',').filter(Boolean) : [];
      if (!ids.length || ids.length > 64 || !ids.every((id) => /^bnc_[a-z0-9]{1,32}$/.test(id)))
        throw bad('jobs are 1 to 64 freezes’ ids, by commas');
      // (a freeze is followed by its id: which track it is comes from the host's job)
      const tracks = await Promise.all(
        ids.map(async (id) => {
          const r = await own('GET', `/api/bounce-jobs/${encodeURIComponent(id)}`);
          const track = r.statusCode === 200 ? ((r.json() as { freeze?: { track?: string } }).freeze?.track ?? '') : '';
          return { track, id };
        }),
      );
      return { freezes: await follow(kit, job.view.project, tracks), refused: [] };
    }),
  );
};

export default freeze;
