/**
 * A request that starts a new song (job-routes/new-song.ts): the song made under its title, the request's
 * attachments copied to it (a melody's take following its copy), the requester's most recently active
 * studio asked to open it, and the rest of the request started there from the same device, whether or not
 * the studio could; only the request's own attachments carried, and a title and a request asked for.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { Attachments } from '../src/agent/attachments.ts';
import type { JobRouteKit } from '../src/agent/job-routes/index.ts';
import newSong from '../src/agent/job-routes/new-song.ts';
import { type AgentJob, Refusal } from '../src/agent/jobs.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A WAV of a few samples (the attachments check what they're given). */
const wav = (n: number) => {
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(i, 44 + i * 2);
  return b;
};

function world(o: { studios?: { updated: number; answer: boolean }[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'holo-new-song-'));
  made.push(dir);
  const attachments = new Attachments(dir);
  const take = attachments.add('dev_1', 'prj_old', 'Voice request.wav', 'audio/wav', wav(40)).id;
  const melody = attachments.add('dev_1', 'prj_old', 'Melody 1.wav', 'audio/wav', wav(10)).id;
  attachments.setMeta(melody, { notes: [[0, 0.5, 60, 100]], melody: { take, index: 1, start: 1, end: 2 } });
  const job = {
    view: { id: 'agj_000000000001', project: 'prj_old', device: 'dev_1' },
    attachments: [take, melody],
  } as unknown as AgentJob;
  const asked: { studio: number; msg: unknown }[] = [];
  const started: unknown[] = [];
  const studios = (o.studios ?? [{ updated: 5, answer: true }]).map((s, i) => ({ i, state: { updated: s.updated } }));
  const app = Fastify();
  // (forJob as routes.ts makes it, short of the token: the job, and a Refusal answered as {error})
  const forJob: JobRouteKit['forJob'] = (handler) => async (req, reply) => {
    try {
      return await handler(req, reply, job);
    } catch (err) {
      if (err instanceof Refusal) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  };
  const kit = {
    app,
    J: '/api/agent/jobs/:job',
    forJob,
    own: async (method: string, url: string, payload: { title: string }) => {
      expect([method, url]).toEqual(['POST', '/api/projects']);
      return { statusCode: 201, json: () => ({ id: 'prj_new', title: payload.title }) };
    },
    attachments,
    live: {
      studiosOf: (device: string) => (device === 'dev_1' ? studios : []),
      request: async (studio: { i: number }, msg: unknown) => {
        asked.push({ studio: studio.i, msg });
        return { ok: (o.studios ?? [{ updated: 5, answer: true }])[studio.i]?.answer ?? false };
      },
    },
    jobs: {
      request: async (...args: unknown[]) => {
        started.push(args);
        return 'agj_000000000002';
      },
    },
  } as unknown as JobRouteKit;
  newSong(kit);
  const post = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/agent/jobs/agj_000000000001/new-song', payload });
  return { app, attachments, take, melody, asked, started, post };
}

describe('a request that starts a new song', () => {
  it('makes it, copies the attachments, opens it in the studio, and starts the rest there', async () => {
    const w = world({
      studios: [
        { updated: 3, answer: true },
        { updated: 9, answer: true },
      ],
    });
    const r = await w.post({ title: 'Rain', request: 'Piano and drums, the tempo of [melody 1]' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ project: 'prj_new', title: 'Rain', job: 'agj_000000000002', opened: true });
    // the most recently active of the device's studios
    expect(w.asked).toEqual([{ studio: 1, msg: { type: 'open', project: 'prj_new' } }]);
    const [device, req, unattended] = w.started[0] as [string, { attachments: string[] }, boolean];
    expect([device, unattended]).toEqual(['dev_1', true]);
    expect(req).toMatchObject({ project: 'prj_new', text: 'Piano and drums, the tempo of [melody 1]', preset: null });
    // copies of their own, on the new song, the melody's take its copy's
    const [take, melody] = req.attachments.map((id) => w.attachments.get(id));
    expect(take).toMatchObject({ device: 'dev_1', project: 'prj_new', name: 'Voice request.wav' });
    expect(melody).toMatchObject({ device: 'dev_1', project: 'prj_new', name: 'Melody 1.wav' });
    expect(melody?.meta).toEqual({
      notes: [[0, 0.5, 60, 100]],
      melody: { take: take?.id, index: 1, start: 1, end: 2 },
    });
    expect(readFileSync(w.attachments.file(melody?.id ?? '') ?? '')).toEqual(
      readFileSync(w.attachments.file(w.melody) ?? ''),
    );
    // the old song's are as they were
    expect(w.attachments.get(w.melody)?.project).toBe('prj_old');
    await w.app.close();
  });

  it('starts it all the same when the studio can’t open it, and carries only what it names', async () => {
    const w = world({ studios: [{ updated: 1, answer: false }] });
    const r = await w.post({ title: 'Rain', request: 'Make it slow', attachments: [w.melody] });
    expect(r.json()).toMatchObject({ opened: false, job: 'agj_000000000002' });
    const [, req] = w.started[0] as [string, { attachments: string[] }];
    expect(req.attachments.map((id) => w.attachments.get(id)?.name)).toEqual(['Melody 1.wav']);
    // (its take wasn't carried: the melody keeps the old take's id)
    expect(w.attachments.get(req.attachments[0] ?? '')?.meta).toMatchObject({ melody: { take: w.take } });
    await w.app.close();
  });

  it('asks for a title and a request, and takes only the request’s own attachments', async () => {
    const w = world();
    expect((await w.post({ request: 'x' })).json().error).toMatch(/title/);
    expect((await w.post({ title: 'Rain' })).json().error).toMatch(/request/);
    const other = w.attachments.add('dev_1', 'prj_old', 'other.wav', 'audio/wav', wav(4)).id;
    const r = await w.post({ title: 'Rain', request: 'x', attachments: [other] });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe(`${other} isn’t one of this request’s attachments`);
    expect(w.started).toEqual([]);
    await w.app.close();
  });
});
