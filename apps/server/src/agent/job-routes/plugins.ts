/**
 * Installed plugins for the agent's tools, as the server's own routes have them (installed-plugins.ts):
 *
 * - GET …/plugins/installed?search=&kind=: the computers with installed plugins that open studios
 *   reach (their HO[LO] Engines), and what's installed on each.
 * - POST …/plugins/command `{ key, op, args }`: one thing asked of one of the job's song's installed
 *   plugins (`key`: t:<track id> for a track's instrument, or an insert's id), done by HO[LO] Engine on
 *   the computer it plays on, through the studio there: its parameters, one set, its window opened,
 *   looked at or clicked in, its state.
 */
import { hostedPlugins } from '@holo/session';
import { bad, body } from '../check.ts';
import { Refusal } from '../jobs.ts';
import type { JobRouteKit } from './index.ts';

export default function plugins(kit: JobRouteKit): void {
  const { app, J, forJob, relayJson, store } = kit;
  app.get(
    `${J}/plugins/installed`,
    forJob(async (req, reply) => {
      const q = req.query as Record<string, unknown>;
      const params = new URLSearchParams();
      if (typeof q.search === 'string' && q.search.length <= 80) params.set('search', q.search);
      if (typeof q.kind === 'string' && /^[a-z]{1,20}$/.test(q.kind)) params.set('kind', q.kind);
      const qs = params.toString();
      return relayJson(reply, 'GET', `/api/plugins/installed${qs ? `?${qs}` : ''}`);
    }),
  );
  app.post(
    `${J}/plugins/command`,
    forJob(async (req, reply, job) => {
      const b = body(req);
      const key = typeof b.key === 'string' && b.key.length <= 80 ? b.key : '';
      const op = typeof b.op === 'string' && b.op.length <= 20 ? b.op : '';
      if (!key || !op) throw bad('a plugin (key) and what to do (op)');
      const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {};
      // (the job's song's plugin, on the computer it plays on: its studio answers)
      const song = store.get(job.view.project);
      const found = song ? hostedPlugins(song).find((h) => h.key === key) : undefined;
      if (song && !found) throw new Refusal(404, 'No such installed plugin in the song');
      return relayJson(reply, 'POST', '/api/plugins/command', {
        ...(found ? { host: found.hosted.host } : {}),
        key,
        op,
        args,
      });
    }, true),
  );
}
