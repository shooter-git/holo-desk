/**
 * Installed plugins' saved states, kept with their songs as their audio files are (`data/audio/<song>/
 * pst_<id>.hpst`, @holo/session hosted.ts says what's in one): each save a new file under a new id,
 * never changed after, so an undo is the state before. The sweep (host-renders.ts) deletes one a song
 * has gone 30 days without naming.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { newId, STATE_ID } from '@holo/session';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { noteRender } from './host-renders.ts';
import { isUpload, saveStream } from './pack-import.ts';

/** The most a plugin's state may be (some keep their samples' choices, a few whole files). */
export const STATE_MAX_BYTES = 512 * 1024 ** 2;

export interface PluginStateDeps {
  dataDir: string;
  audioDir: (project: string) => string;
  /** Whether a song is here (or arriving). */
  exists: (project: string) => boolean;
  sendFile: (reply: FastifyReply, path: string, type: string, cacheControl: string) => unknown;
}

export function statePath(dir: string, file: string): string | null {
  if (!STATE_ID.test(file) || !existsSync(dir)) return null;
  const found = readdirSync(dir).find((f) => f === `${file}.hpst`);
  return found ? join(dir, found) : null;
}

export function pluginStateRoutes(app: FastifyInstance, deps: PluginStateDeps): void {
  app.addContentTypeParser('application/x-holo-plugin-state', (_req, payload, done) => done(null, payload));

  /** A state into a song: a new file, its id and size and the sha256 of its bytes. */
  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/plugin-states',
    { bodyLimit: STATE_MAX_BYTES },
    async (req, reply) => {
      if (!deps.exists(req.params.id)) return reply.code(404).send({ error: 'No such project' });
      if (!isUpload(req.body))
        return reply.code(415).send({ error: 'A plugin’s state is sent as application/x-holo-plugin-state' });
      const dir = deps.audioDir(req.params.id);
      mkdirSync(dir, { recursive: true });
      const file = newId('pst');
      const part = join(dir, `.${file}.part`);
      try {
        await saveStream(req.body as NodeJS.ReadableStream, part);
        const bytes = statSync(part).size;
        const hash = createHash('sha256');
        await new Promise<void>((resolve, reject) =>
          createReadStream(part)
            .on('data', (d) => hash.update(d))
            .on('end', () => resolve())
            .on('error', reject),
        );
        renameSync(part, join(dir, `${file}.hpst`));
        // (one the song stops naming goes, as a render does)
        noteRender(deps.dataDir, req.params.id, file);
        return reply.code(201).send({ file, bytes, sha256: hash.digest('hex') });
      } catch (err) {
        rmSync(part, { force: true });
        return reply
          .code(400)
          .send({ error: `The state couldn’t be kept: ${err instanceof Error ? err.message : String(err)}` });
      }
    },
  );

  app.get<{ Params: { id: string; file: string } }>('/api/projects/:id/plugin-states/:file', async (req, reply) => {
    const path = statePath(deps.audioDir(req.params.id), req.params.file);
    if (!path) return reply.code(404).send({ error: 'No such state' });
    // (never changed under its id)
    return deps.sendFile(reply, path, 'application/x-holo-plugin-state', 'private, max-age=31536000, immutable');
  });
}
