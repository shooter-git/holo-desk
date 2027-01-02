import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeWav } from '@holo/engine';
import { encodeFlac } from '@holo/music/flac-encode';
import { newRegion, newTrack, type Project, type Track } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { JobRouteKit } from '../src/agent/job-routes/index.ts';
import { type AgentJob, AWAY, Refusal } from '../src/agent/jobs.ts';
import measureRoutes from '../src/agent/measure/routes.ts';
import { MeasureRunner } from '../src/agent/measure/runner.ts';
import { Store } from '../src/db.ts';
import { GONE, NO_ANSWER } from '../src/live.ts';
import { agentWorld, auth } from './agent-fakes.ts';
import { BAR, FakeChild, SR, takeWorld, tone } from './measure-fakes.ts';

// every test here decodes and analyses real audio: seconds of work, far longer on a busy runner than the
// default 5 s
vi.setConfig({ testTimeout: 30_000 });

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const JOB = 'agj_00000000000a';

interface KitOptions {
  studio?: boolean;
  meters?: Record<string, unknown>;
  attachments?: (song: Project) => Record<string, { project: string; type: string; name: string }>;
  runner?: MeasureRunner;
}

/** The measuring routes on a server of their own, for a job on the take's song (its Keys a synth). */
function served(o: KitOptions = {}) {
  const { dataDir, song, vocals } = takeWorld();
  made.push(join(dataDir, '..'));
  const app = Fastify();
  const job = { view: { id: JOB, project: song.id, state: 'running' } } as unknown as AgentJob;
  const ends: ((j: AgentJob) => void)[] = [];
  const closing: (() => void)[] = [];
  /** The lines put under the bar. */
  const lines: string[] = [];
  /** What the studio was asked, and how long it was given (ms). */
  const asked: [Record<string, unknown>, number][] = [];
  const forJob: JobRouteKit['forJob'] = (handler) => async (req, reply) => {
    try {
      return await handler(req, reply, job);
    } catch (err) {
      if (err instanceof Refusal)
        return reply.code(err.status).send({ error: err.message, ...(err.reason ? { reason: err.reason } : {}) });
      throw err;
    }
  };
  const kit = {
    app,
    J: '/api/agent/jobs/:job',
    forJob,
    jobs: {
      song: async () => structuredClone(song),
      studio: () => (o.studio === false ? null : {}),
      // (a studio that doesn't come back while the call waits is away)
      studioBack: async () => {
        if (o.studio === false) throw new Refusal(409, AWAY, 'away');
        return {};
      },
      mayRead: () => true,
      onJobEnd: (fn: (j: AgentJob) => void) => ends.push(fn),
      progress: (_j: AgentJob, line: string) => lines.push(line),
    },
    live: {
      request: async (_studio: unknown, msg: Record<string, unknown>, ms: number) => {
        asked.push([msg, ms]);
        return o.meters ?? { ok: false, error: NO_ANSWER };
      },
    },
    attachments: {
      get: (id: string) => o.attachments?.(song)[id] ?? null,
      file: (id: string) => (o.attachments?.(song)[id] ? join(dataDir, 'agent', 'attachments', id, 'data') : null),
    },
    dataDir,
    onClose: (fn: () => void) => closing.push(fn),
  } as unknown as JobRouteKit;
  measureRoutes(kit, o.runner ? { runner: o.runner } : {});
  const post = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/agent/jobs/${JOB}/measure`, payload });
  const close = async () => {
    for (const fn of closing) fn();
    await app.close();
  };
  return { app, song, vocals, keys: song.tracks[0] as Track, dataDir, job, ends, lines, asked, post, close };
}

describe('the user’s other songs, through the job’s routes', () => {
  it('are listed, read and measured, and changed only by a request of their own, handed on once', async () => {
    const s = served();
    const dir = mkdtempSync(join(tmpdir(), 'holo-others-'));
    made.push(dir);
    const store = new Store(dir);
    const { vocals } = s;
    const app = Fastify();
    const other = { ...structuredClone(s.song), id: 'prj_other', title: 'Other' };
    store.save(structuredClone(s.song), null, 'test');
    store.save(other, null, 'test');
    let job = { view: { id: JOB, project: s.song.id, state: 'running', device: 'dev_1' } };
    const requested: unknown[] = [];
    const closing: (() => void)[] = [];
    const kit = {
      app,
      J: '/api/agent/jobs/:job',
      forJob:
        (handler: (req: unknown, reply: unknown, job: unknown) => unknown) =>
        async (req: unknown, reply: { code(n: number): { send(b: unknown): unknown } }) => {
          try {
            return await handler(req, reply, job);
          } catch (err) {
            if (err instanceof Refusal) return reply.code(err.status).send({ error: err.message });
            throw err;
          }
        },
      jobs: {
        onJobEnd: () => {},
        progress: () => {},
        about: () => [],
        mayRead: () => true,
        request: async (_device: string, r: unknown) => {
          requested.push(r);
          return 'agj_00000000000b';
        },
      },
      live: { editor: () => null, flush: async () => {} },
      attachments: { get: () => null, file: () => null },
      store,
      dataDir: s.dataDir,
      onClose: (fn: () => void) => closing.push(fn),
    } as unknown as JobRouteKit;
    measureRoutes(kit);
    const at = `/api/agent/jobs/${JOB}`;
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: at + url, payload });
    try {
      const { songs } = (await app.inject(`${at}/songs`)).json();
      expect(songs.map((r: { id: string; here?: boolean }) => [r.id, !!r.here]).sort()).toEqual(
        [
          [s.song.id, true],
          ['prj_other', false],
        ].sort(),
      );
      expect((await app.inject(`${at}/songs/prj_other/song`)).json()).toMatchObject({ title: 'Other' });
      expect((await app.inject(`${at}/songs/prj_other/describe`)).json().text).toContain('Other');
      expect((await app.inject(`${at}/songs/prj_nope/song`)).statusCode).toBe(404);
      const take = await post('/songs/prj_other/measure', { what: 'take', track: vocals.id });
      expect(take.json(), take.body).toMatchObject({ done: true, result: { kind: 'take', name: 'Vocals' } });
      expect((await post('/songs/prj_other/measure', { what: 'meters' })).statusCode).toBe(409);
      expect((await app.inject(`${at}/levels?songs=prj_other`)).json().rows).toMatchObject([
        { id: 'prj_other', title: 'Other', levels: null, state: null },
      ]);
      expect((await app.inject(`${at}/levels?songs=../x`)).statusCode).toBe(400);
      // a change there: its own request
      expect((await post('/songs/prj_other/request', { request: 'bass down' })).json()).toEqual({
        project: 'prj_other',
        title: 'Other',
        job: 'agj_00000000000b',
      });
      expect(requested).toMatchObject([{ project: 'prj_other', text: 'bass down' }]);
      expect((await post(`/songs/${s.song.id}/request`, { request: 'x' })).statusCode).toBe(400);
      expect((await post('/songs/prj_other/request', { request: ' ' })).statusCode).toBe(400);
      // the request handed on can't hand on again
      job = { view: { ...job.view, id: 'agj_00000000000b', project: 'prj_other' } };
      expect((await post(`/songs/${s.song.id}/request`, { request: 'back' })).statusCode).toBe(409);
      expect(requested).toHaveLength(1);
    } finally {
      for (const fn of closing) fn();
      await app.close();
      await s.close();
    }
  });
});

describe('measuring through the job’s routes', () => {
  it('measures a take, checking what it’s asked', async () => {
    const s = served();
    try {
      const res = await s.post({ what: 'take', track: s.vocals.id });
      expect(res.statusCode, res.body).toBe(200);
      const a = res.json();
      expect(a).toMatchObject({ done: true, result: { kind: 'take', name: 'Vocals', against: { kind: 'key' } } });
      expect(a.result.notes).toHaveLength(3);
      // asked again: from the cache
      expect((await s.post({ what: 'take', track: s.vocals.id })).json()).toMatchObject({ done: true, cached: true });
      const refused = async (payload: Record<string, unknown>, status: number, error: RegExp) => {
        const r = await s.post(payload);
        expect(r.statusCode, r.body).toBe(status);
        expect(r.json().error).toMatch(error);
      };
      await refused({ what: 'loudness' }, 400, /^what is take, mix/);
      await refused({ what: 'take', track: s.keys.id }, 400, /isn’t an audio track/);
      await refused({ what: 'take', track: 'trk_nope' }, 404, /No track trk_nope/);
      await refused({ what: 'take', track: s.vocals.id, from: BAR * 4, to: BAR * 2 }, 400, /to is after from/);
      await refused({ what: 'take', track: s.vocals.id, region: 'rgn_nope' }, 404, /No region rgn_nope/);
      await refused({ what: 'take', track: s.vocals.id, against: s.vocals.id }, 400, /against is "key", "none"/);
      await refused({ what: 'take', track: s.vocals.id, grid: 1 }, 400, /grid is a whole number/);
      await refused({ what: 'plugin', track: s.keys.id, plugin: 'fx_nope' }, 404, /No plugin fx_nope/);
      await refused({ what: 'tracks', against: s.keys.id }, 400, /against needs a track/);
    } finally {
      await s.close();
    }
  });

  it('measures a take through its effects as a render: the track alone over its regions’ bars', async () => {
    const children: FakeChild[] = [];
    const runner = new MeasureRunner({
      budgetMs: 20,
      spawn: () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
    });
    const s = served({ runner });
    try {
      const a = (await s.post({ what: 'take', track: s.vocals.id, through: 'effects', against: 'none' })).json();
      expect(a).toMatchObject({ done: false });
      const child = children[0] as FakeChild;
      expect(child.sent[0]).toMatchObject({
        type: 'run',
        input: { kind: 'take', track: s.vocals.id, through: 'effects', against: 'none', grid: 240 },
      });
      // a render, beside the files: a take as it is is still read at once
      expect(runner.status().render.running).toBe(a.task);
      // the recording as it is, asked plainly or by name
      const plain = await s.post({ what: 'take', track: s.vocals.id, through: 'recording', against: 'none' });
      expect(plain.statusCode).toBe(200);
      const refused = async (payload: Record<string, unknown>, status: number, error: RegExp) => {
        const r = await s.post(payload);
        expect(r.statusCode, r.body).toBe(status);
        expect(r.json().error).toMatch(error);
      };
      await refused(
        { what: 'take', track: s.vocals.id, through: 'plugins' },
        400,
        /through is "recording" or "effects"/,
      );
      await refused(
        { what: 'take', track: s.vocals.id, through: 'effects', to: BAR },
        422,
        /plays nothing of its take/,
      );
      await refused(
        { what: 'take', attachment: 'att_000000000001', through: 'effects' },
        400,
        /through is for a track’s take/,
      );
    } finally {
      await s.close();
    }
  });

  it('answers how far a long one has got, and its answer when asked again by id', async () => {
    const children: FakeChild[] = [];
    const runner = new MeasureRunner({
      budgetMs: 20,
      spawn: () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
    });
    const s = served({ runner });
    try {
      const a = (await s.post({ what: 'mix', from: 0, to: BAR * 2 })).json();
      expect(a).toMatchObject({ done: false, progress: 0 });
      expect(a.eta).toBeGreaterThan(0);
      const child = children[0] as FakeChild;
      expect(child.sent[0]).toMatchObject({ type: 'run', input: { kind: 'mix', from: 0, to: BAR * 2 } });
      child.say({ type: 'done', id: a.task, result: { kind: 'mix', ok: 1 } });
      const again = await s.app.inject({ method: 'GET', url: `/api/agent/jobs/${JOB}/measure/${a.task}` });
      expect(again.json()).toEqual({ done: true, task: a.task, result: { kind: 'mix', ok: 1 } });
      const unknown = await s.app.inject({ method: 'GET', url: `/api/agent/jobs/${JOB}/measure/msr_nope` });
      expect(unknown.statusCode).toBe(404);
      // a failure is said as such
      const b = (await s.post({ what: 'tracks', track: s.keys.id })).json();
      child.say({ type: 'failed', id: b.task, error: 'No instrument x/y' });
      const failed = await s.app.inject({ method: 'GET', url: `/api/agent/jobs/${JOB}/measure/${b.task}` });
      expect(failed.statusCode).toBe(422);
      expect(failed.json().error).toBe('The measurement failed: No instrument x/y');
    } finally {
      await s.close();
    }
  });

  it('says under the bar how far a long one has got while the call waits, asked again by id too', async () => {
    const children: FakeChild[] = [];
    const runner = new MeasureRunner({
      budgetMs: 300,
      spawn: () => {
        const c = new FakeChild();
        children.push(c);
        return c;
      },
    });
    const s = served({ runner });
    try {
      const waiting = s.post({ what: 'mix', from: 0, to: BAR * 2 });
      await vi.waitFor(() => expect(children[0]?.sent).toHaveLength(1));
      const child = children[0] as FakeChild;
      child.say({ type: 'progress', id: child.running, fraction: 0.4, stage: 'Rendering… 40%' });
      const a = (await waiting).json();
      expect(a).toMatchObject({ done: false, progress: 0.4, stage: 'Rendering… 40%' });
      expect(s.lines).toEqual([expect.stringMatching(/^Still measuring the mix: 40% done, about \d+ s left$/)]);
      const again = s.app.inject({ method: 'GET', url: `/api/agent/jobs/${JOB}/measure/${a.task}` });
      await new Promise((r) => setTimeout(r, 20));
      child.say({ type: 'progress', id: a.task, fraction: 0.7, stage: 'Rendering… 70%' });
      expect((await again).json()).toMatchObject({ done: false, progress: 0.7 });
      expect(s.lines[1]).toMatch(/^Still measuring the mix: 70% done/);
      // a call that has answered hears no more
      child.say({ type: 'progress', id: a.task, fraction: 0.9, stage: 'Rendering… 90%' });
      expect(s.lines).toHaveLength(2);
      child.say({ type: 'done', id: a.task, result: { kind: 'mix', ok: 1 } });
    } finally {
      await s.close();
    }
  });

  it('refuses a render that would take too long, and says what to do instead', async () => {
    const s = served();
    try {
      // 300 bars on 20 sampled tracks
      const song = s.song as Project;
      for (let i = 0; i < 20; i++) {
        const t = newTrack(`Strings ${i}`, { type: 'sampler', pack: 'p', name: 'n' });
        t.regions.push(newRegion(0, BAR * 300, 'Long'));
        song.tracks.push(t);
      }
      const res = await s.post({ what: 'mix' });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ reason: 'too-long' });
      expect(res.json().error).toMatch(/minutes to render here: measure fewer bars .* bounce/);
      expect((await s.post({ what: 'tracks' })).json().reason).toBe('too-long');
      // (the whole mix's check shares the work out, so it takes a longer song to be too much)
      for (const t of song.tracks) for (const r of t.regions) r.length = BAR * 6000;
      expect((await s.post({ what: 'check' })).json().reason).toBe('too-long');
    } finally {
      await s.close();
    }
  });

  it('compares the mix with a reference, and finishes it only for the whole song of a song with a finish', async () => {
    const s = served();
    try {
      const song = s.song as Project;
      const keys = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
      song.tracks.push(keys);
      const notAudio = await s.post({ what: 'mix', against: keys.id });
      expect(notAudio.statusCode).toBe(400);
      expect(notAudio.json().error).toMatch(/isn't an audio track playing a recording/);
      const noFinish = await s.post({ what: 'mix', source: 'finished' });
      expect(noFinish.statusCode).toBe(422);
      expect(noFinish.json()).toMatchObject({ reason: 'no-finish' });
      song.finish = { lufs: -14, ceiling: -1, glue: true, lowcut: 28, tilt: 0 };
      const some = await s.post({ what: 'mix', source: 'finished', from: 0, to: BAR });
      expect(some.statusCode).toBe(400);
      expect(some.json().error).toMatch(/whole song/);
      const against = (await s.post({ what: 'mix', against: 'trk_vocals', from: 0, to: BAR * 4 })).json();
      expect(against).toMatchObject({
        done: true,
        result: { kind: 'mix', reference: { name: 'Vocals', mono: false } },
      });
    } finally {
      await s.close();
    }
  }, 30_000);

  it('reads the newest bounce, and says when the song changed after it', async () => {
    const s = served();
    try {
      const none = await s.post({ what: 'mix', source: 'bounce' });
      expect(none.statusCode).toBe(404);
      expect(none.json().reason).toBe('no-bounce');
      const dir = join(s.dataDir, 'bounces', s.song.id);
      mkdirSync(dir, { recursive: true });
      const write = (name: string, dbfs: number, at: Date) => {
        // 1 kHz, where K-weighting is level
        const t = tone(69 + 12 * Math.log2(1000 / 440), 6, 10 ** (dbfs / 20));
        writeFileSync(join(dir, name), encodeWav([t, t], SR, 'pcm24'));
        utimesSync(join(dir, name), at, at);
      };
      write('2026-11-01 09.00.00 Old.wav', -30, new Date('2026-11-01T09:00:00Z'));
      write('2026-11-02 09.00.00 New.wav', -20, new Date('2026-11-02T09:00:00Z'));
      s.song.modified = '2026-11-03T09:00:00Z';
      const a = (await s.post({ what: 'file' })).json();
      expect(a).toMatchObject({
        done: true,
        result: { kind: 'mix', source: 'bounce', name: '2026-11-02 09.00.00 New.wav', stale: true },
      });
      expect(a.result.loudness.integrated).toBeCloseTo(-20, 0);
      expect(a.result.made).toBe('2026-11-02T09:00:00.000Z');
      // a newer one as FLAC: the mix measured from it all the same
      const t = tone(69 + 12 * Math.log2(1000 / 440), 6, 10 ** (-14 / 20));
      const flac = join(dir, '2026-11-03 09.00.00 Newer.flac');
      writeFileSync(flac, encodeFlac([t, t], SR));
      utimesSync(flac, new Date('2026-11-03T09:00:00Z'), new Date('2026-11-03T09:00:00Z'));
      const b = (await s.post({ what: 'mix', source: 'bounce' })).json();
      expect(b).toMatchObject({
        done: true,
        result: { kind: 'mix', source: 'bounce', name: '2026-11-03 09.00.00 Newer.flac' },
      });
      expect(b.result.loudness.integrated).toBeCloseTo(-14, 0);
    } finally {
      await s.close();
    }
  });

  it('reads only this request’s recordings, and only those the host decodes', async () => {
    const s = served({
      attachments: (song) => ({
        att_000000000001: { project: 'prj_other', type: 'audio/wav', name: 'a.wav' },
        att_000000000002: { project: song.id, type: 'audio/mpeg', name: 'b.mp3' },
        att_000000000003: { project: song.id, type: 'audio/wav', name: 'c.wav' },
      }),
    });
    try {
      const dir = join(s.dataDir, 'agent', 'attachments', 'att_000000000003');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'data'), encodeWav([tone(64.2, 1)], SR, 'pcm24'));
      expect((await s.post({ what: 'file', attachment: 'att_000000000001' })).statusCode).toBe(403);
      const mp3 = await s.post({ what: 'take', attachment: 'att_000000000002' });
      expect(mp3.statusCode).toBe(422);
      expect(mp3.json().error).toMatch(/what the studio heard in this one is in its meta/);
      expect((await s.post({ what: 'take', attachment: 'att_000000000009' })).statusCode).toBe(404);
      const take = (await s.post({ what: 'take', attachment: 'att_000000000003' })).json();
      expect(take).toMatchObject({ done: true, result: { kind: 'take', track: null, name: 'c.wav' } });
      expect(take.result.notes.map((n: { target: number; cents: number }) => [n.target, Math.round(n.cents)])).toEqual([
        [64, 20],
      ]);
      const file = (await s.post({ what: 'file', attachment: 'att_000000000003' })).json();
      expect(file).toMatchObject({ done: true, result: { kind: 'mix', source: 'file', name: 'c.wav', tick: null } });
    } finally {
      await s.close();
    }
  });

  it('asks the studio for its meters over the last seconds of play, and gives it time to watch them', async () => {
    const meters = {
      ok: true,
      playing: true,
      seconds: 12.3,
      covered: 8,
      channels: [
        { id: 'master', peak: [-3, -3.2], max: [-1, -1.1], gr: null, grMax: null, clipped: true },
        { id: 'trk_vocals', peak: [-9, -9], max: [-6, -6], gr: -2.5, grMax: -6.1, clipped: false },
        { id: 'not an id!', peak: [0, 0] },
      ],
    };
    const s = served({ meters });
    try {
      expect((await s.post({ what: 'meters' })).json()).toEqual({
        done: true,
        task: 'meters',
        result: {
          kind: 'meters',
          playing: true,
          seconds: 12.3,
          covered: 8,
          channels: [
            { id: 'master', peak: [-3, -3.2], max: [-1, -1.1], gr: null, grMax: null, clipped: true },
            { id: 'trk_vocals', peak: [-9, -9], max: [-6, -6], gr: -2.5, grMax: -6.1, clipped: false },
          ],
        },
      });
      // 8 s unless asked; the studio may wait that long for them, then has 4 s more to answer
      expect((await s.post({ what: 'meters', seconds: 20 })).statusCode).toBe(200);
      expect(s.asked).toEqual([
        [{ type: 'agent-meters', seconds: 8 }, 12_000],
        [{ type: 'agent-meters', seconds: 20 }, 24_000],
      ]);
      expect((await s.post({ what: 'meters', seconds: 31 })).statusCode).toBe(400);
      expect((await s.post({ what: 'meters', seconds: 0 })).statusCode).toBe(400);
    } finally {
      await s.close();
    }
    const away = served({ studio: false });
    const refused = await away.post({ what: 'meters' });
    expect([refused.statusCode, refused.json().reason]).toEqual([409, 'away']);
    await away.close();
    // a studio that goes as it's asked: away too, at once
    const gone = served({ meters: { ok: false, error: GONE } });
    const went = await gone.post({ what: 'meters' });
    expect([went.statusCode, went.json().reason]).toEqual([409, 'away']);
    expect((gone.asked.at(-1) as unknown[])?.[0]).toMatchObject({ type: 'agent-meters' });
    await gone.close();
    const silent = served();
    expect((await silent.post({ what: 'meters' })).statusCode).toBe(504);
    await silent.close();
  });

  it('stops a stopped request’s measurements, lets a finished turn’s run on, and stops with the server', async () => {
    const runner = { jobEnded: vi.fn(), close: vi.fn() } as unknown as MeasureRunner;
    const s = served({ runner });
    const end = s.ends[0] as (j: AgentJob) => void;
    end({ view: { id: 'agj_1', state: 'cancelled' } } as unknown as AgentJob);
    end({ view: { id: 'agj_2', state: 'failed' } } as unknown as AgentJob);
    end({ view: { id: 'agj_3', state: 'done' } } as unknown as AgentJob);
    end({ view: { id: 'agj_4', state: 'awaiting' } } as unknown as AgentJob);
    expect(vi.mocked(runner.jobEnded).mock.calls).toEqual([
      ['agj_1', true],
      ['agj_2', true],
      ['agj_3', false],
      ['agj_4', false],
    ]);
    await s.close();
    expect(runner.close).toHaveBeenCalled();
  });
});

describe('measuring in HO[LO]', () => {
  it('measures a take for a job’s tools, as the studio saved the song', async () => {
    const w = await agentWorld();
    try {
      // the song in the world's data folder, with its take
      const { song: made, dataDir } = takeWorld();
      const song = { ...structuredClone(w.s), tracks: [...w.s.tracks, ...made.tracks.slice(1)], key: 'D minor' };
      const dir = join(w.dataDir, 'audio', song.id);
      mkdirSync(dir, { recursive: true });
      const { readFileSync } = await import('node:fs');
      writeFileSync(join(dir, 'aud_take1.wav'), readFileSync(join(dataDir, 'audio', made.id, 'aud_take1.wav')));
      rmSync(join(dataDir, '..'), { recursive: true, force: true });
      await w.save(song);
      const { job, token } = await w.start({ project: song.id, text: 'How in tune is the vocal?' });
      const res = await w.tool(job, token, 'POST', '/measure', { what: 'take', track: 'trk_vocals' });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().result.notes.map((n: { target: number }) => n.target)).toEqual([62, 65, 69]);
      // a token that isn't the job's can't
      const other = await w.app.inject({
        method: 'POST',
        url: `/api/agent/jobs/${job}/measure`,
        headers: auth('x'.repeat(43)),
        payload: { what: 'take', track: 'trk_vocals' },
      });
      expect(other.statusCode).toBe(403);
    } finally {
      await w.close();
    }
  });
});
