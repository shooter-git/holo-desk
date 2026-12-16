/**
 * Installed plugins, as the agent and `holo` reach them: through an open studio whose HO[LO] Engine
 * hosts them (it says which computer it is and what's installed there, live.ts). What's installed,
 * on which computer; and one thing asked of one plugin of a song (its parameters, a parameter set, its
 * window opened, looked at or clicked in), carried out by that studio's Engine.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Live } from './live.ts';

/** What may be asked of a plugin from outside the studio (the Engine's own ops, nothing else). */
const OPS = new Set([
  'params',
  'set',
  'text',
  'open',
  'close',
  'front',
  'pin',
  'look',
  'input',
  'restart',
  'state',
  'status',
]);

export function installedPluginRoutes(app: FastifyInstance, o: { live: Live }): void {
  /** A ticket to play a plugin host's plugins live (a studio asks for one and hands it to its Engine). */
  app.post<{ Params: { host: string } }>('/api/plugin-hosts/:host/ticket', async (req, reply) => {
    const ticket = randomBytes(24).toString('base64url');
    const r = o.live.netTicket(req.params.host, ticket);
    if (!r) return reply.code(409).send({ error: 'That plugin host isn’t here, or doesn’t play its plugins live' });
    return { ticket, urls: r.urls };
  });

  /** Every computer with installed plugins an open studio reaches, and what's installed on each. */
  app.get<{ Querystring: { search?: string; kind?: string } }>('/api/plugins/installed', async (req) => {
    const words = (req.query.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const kind = req.query.kind;
    return {
      hosts: o.live.pluginHosts().map((h) => ({
        ...h,
        plugins: h.plugins.filter(
          (p) =>
            (!kind || p.kind === kind) &&
            words.every((w) => `${p.name} ${p.vendor} ${p.category ?? ''} ${p.format}`.toLowerCase().includes(w)),
        ),
      })),
    };
  });

  /**
   * One thing asked of one plugin of the open song (`key`: a track's instrument, t:<track id>, or an
   * insert's id), on the computer it plays on (`host`): answered by that studio's HO[LO] Engine.
   */
  app.post<{ Body: { host?: unknown; key?: unknown; op?: unknown; args?: unknown } }>(
    '/api/plugins/command',
    async (req, reply) => {
      const b = req.body ?? {};
      const host = typeof b.host === 'string' ? b.host : '';
      const key = typeof b.key === 'string' && b.key.length <= 80 ? b.key : '';
      const op = typeof b.op === 'string' ? b.op : '';
      if (!key || !OPS.has(op)) return reply.code(400).send({ error: 'A plugin (key) and something to do (op)' });
      const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {};
      const studio = host ? o.live.pluginStudio(host) : o.live.editor();
      if (!studio)
        return reply.code(409).send({
          error: 'No open studio reaches that computer’s plugins: open HO[LO] there, with HO[LO] Engine running',
        });
      // (a window looked at, a plugin restarted: these can take a while)
      const answer = await o.live.request(studio, { type: 'plugin-command', key, op, args }, 60_000, true);
      if (!answer.ok) return reply.code(409).send({ error: answer.error ?? 'The plugin couldn’t do that' });
      const { ok: _ok, ...rest } = answer;
      return rest;
    },
  );
}
