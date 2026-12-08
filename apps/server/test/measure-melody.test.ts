/**
 * A sung or played line's notes on the host (measure `melody`, for the import tool's `as: "notes"` and
 * analyze_played): found as the studio finds a recording's, in an attachment or one of the song's
 * files, once per file whoever asks; and read as a melody, the singer's tuning taken out.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeWav } from '@holo/engine';
import { readMelody } from '@holo/score';
import { PPQ, parseNoteName } from '@holo/session';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import type { JobRouteKit } from '../src/agent/job-routes/index.ts';
import { type AgentJob, Refusal } from '../src/agent/jobs.ts';
import measureRoutes from '../src/agent/measure/routes.ts';
import { MeasureRunner } from '../src/agent/measure/runner.ts';
import { runTask } from '../src/agent/measure/tasks.ts';
import { SR, takeWorld } from './measure-fakes.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const JOB = 'agj_00000000000d';
const ATT = 'att_00000000beef';
const MP3 = 'att_00000000f00d';

// a hymn tune in 4/4 from a quarter-note pickup: [start, length] in quarters, and its pitch
const HYMN: [number, number, string][] = (() => {
  const out: [number, number, string][] = [];
  let t = 0;
  const text =
    'g4:1 c5:1 c5:1 e5:1 g5:1 a5:2 g5:2 f5:1 f5:1 e5:1 e5:1 d5:4 e5:1 e5:1 d5:1 c5:1 b4:3/2 a4:1/2 g4:2 a4:1 b4:1 c5:1 d5:1 c5:3';
  for (const token of text.split(' ')) {
    const [p, l] = token.split(':') as [string, string];
    const [a, b] = l.split('/').map(Number) as [number, number | undefined];
    const beats = b ? a / b : a;
    out.push([t, beats, p]);
    t += beats;
  }
  return out;
})();

/** The hymn hummed at `bpm`, `cents` off: a voice-like tone (three partials), the downbeats louder, a gap between notes. */
function hum(bpm: number, cents: number): Float32Array {
  const beat = 60 / bpm;
  const lead = 0.5;
  const end = HYMN.reduce((m, [t, d]) => Math.max(m, t + d), 0);
  const out = new Float32Array(Math.round((lead + end * beat + 0.5) * SR));
  for (const [t, d, p] of HYMN) {
    const hz = 440 * 2 ** ((parseNoteName(p) + cents / 100 - 69) / 12);
    const amp = (t - 1 + 40) % 4 === 0 ? 0.35 : 0.22;
    const start = Math.round((lead + t * beat) * SR);
    const n = Math.round(d * beat * 0.85 * SR);
    const fade = Math.round(0.015 * SR);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / fade, (n - i) / fade);
      const x = (2 * Math.PI * hz * i) / SR;
      out[start + i] = amp * env * (Math.sin(x) + 0.4 * Math.sin(2 * x) + 0.2 * Math.sin(3 * x));
    }
  }
  return out;
}

/** The measuring routes, the agent's and the command line's, with a hum attached (and an MP3 the host can't read). */
function served() {
  const { dataDir, song } = takeWorld();
  made.push(join(dataDir, '..'));
  const path = join(dataDir, '..', 'hum.wav');
  writeFileSync(path, encodeWav([hum(100, -30)], SR, 'pcm24'));
  const app = Fastify();
  const job = { view: { id: JOB, project: song.id, state: 'running' } } as unknown as AgentJob;
  const closing: (() => void)[] = [];
  const forJob: JobRouteKit['forJob'] = (handler) => async (req, reply) => {
    try {
      return await handler(req, reply, job);
    } catch (err) {
      if (err instanceof Refusal) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  };
  const files: Record<string, { type: string; name: string }> = {
    [ATT]: { type: 'audio/wav', name: 'hum.wav' },
    [MP3]: { type: 'audio/mpeg', name: 'hum.mp3' },
  };
  const kit = {
    app,
    J: '/api/agent/jobs/:job',
    forJob,
    jobs: {
      song: async () => structuredClone(song),
      studioBack: async () => ({}),
      mayRead: () => true,
      onJobEnd: () => undefined,
      progress: () => undefined,
    },
    store: { get: (id: string) => (id === song.id ? structuredClone(song) : null) },
    live: { editor: () => null, request: async () => ({ ok: true }) },
    attachments: {
      get: (id: string) => (files[id] ? { id, project: song.id, ...files[id] } : null),
      file: (id: string) => (files[id] ? path : null),
    },
    dataDir,
    onClose: (fn: () => void) => closing.push(fn),
  } as unknown as JobRouteKit;
  const runner = new MeasureRunner({});
  measureRoutes(kit, { runner });
  const agent = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/agent/jobs/${JOB}/measure`, payload });
  const close = async () => {
    for (const fn of closing) fn();
    await app.close();
  };
  return { song, dataDir, path, agent, close };
}

describe('a hummed line’s notes, found on the host', () => {
  it('are found in the recording and read as the melody hummed, the singer’s tuning taken out', async () => {
    const { path, close } = served();
    try {
      const r = await runTask({ kind: 'melody', path, name: 'hum.wav' }, () => {});
      if (r.kind !== 'melody') throw new Error(r.kind);
      expect(r).toMatchObject({ name: 'hum.wav', looks: 'mono' });
      expect(r.seconds).toBeCloseTo(0.5 + 32 * 0.6 + 0.5, 1);
      const pitched = r.notes.filter((n) => n.p !== null);
      expect(pitched).toHaveLength(HYMN.length);
      // each as hummed, 30 cents flat, to a cent; each with its level
      pitched.forEach((n, i) => {
        expect(Math.abs((n.p as number) - (parseNoteName(HYMN[i]?.[2] ?? '') - 0.3))).toBeLessThan(0.1);
        expect(n.db).toBeLessThan(0);
      });
      const reading = readMelody(r.notes);
      expect(reading.line.map((n) => n.pitch)).toEqual(HYMN.map(([, , p]) => parseNoteName(p)));
      expect(Math.abs(reading.tuning + 30)).toBeLessThan(10);
      expect(reading.tempo?.quarterBpm).toBeGreaterThanOrEqual(98);
      expect(reading.tempo?.quarterBpm).toBeLessThanOrEqual(102);
      expect(reading.meter).toMatchObject({ time: '4/4', pickup: PPQ });
      expect(reading.key?.key).toBe('C major');
      // in beats from bar 1: its pickup a quarter before
      expect(reading.line.slice(0, 3).map((n) => n.ticks)).toEqual([PPQ * 3, PPQ * 4, PPQ * 5]);
      // heard clearly: nothing to say of it
      expect(r.quality).toMatchObject({ issues: [], words: '' });
    } finally {
      await close();
    }
  }, 20_000);

  it('say what was heard poorly: the same hum recorded faintly, over a room’s hiss and a rumble', async () => {
    const { dataDir, close } = served();
    try {
      const faint = hum(100, -30);
      let s = 9;
      for (let i = 0; i < faint.length; i++) {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        s >>>= 0;
        faint[i] =
          (faint[i] as number) * 0.01 +
          ((s / 0xffffffff) * 2 - 1) * 0.0005 +
          Math.sin((2 * Math.PI * 35 * i) / SR) * 0.004;
      }
      const path = join(dataDir, '..', 'faint.wav');
      writeFileSync(path, encodeWav([faint], SR, 'float32'));
      const r = await runTask({ kind: 'melody', path, name: 'faint.wav' }, () => {});
      if (r.kind !== 'melody') throw new Error(r.kind);
      expect(r.quality.issues.map((i) => i.kind)).toEqual(expect.arrayContaining(['quiet', 'rumble']));
      expect(r.quality.words).toMatch(/^Hard to hear: very quiet, .*a low rumble\./);
    } finally {
      await close();
    }
  }, 20_000);

  it('find a hummed line as a melody, and the speech either side of it, in a voice request’s take', async () => {
    const { dataDir, close } = served();
    try {
      // a second of noise either side (a stand-in for speech: sound with no held pitch), the hymn between
      const noise = (seconds: number) => {
        const x = new Float32Array(Math.round(seconds * SR));
        // (xorshift: a plain linear generator's low bits repeat, and the detection hears that as a pitch)
        let s = 5;
        for (let i = 0; i < x.length; i++) {
          s ^= s << 13;
          s ^= s >>> 17;
          s ^= s << 5;
          s >>>= 0;
          x[i] = ((s / 0xffffffff) * 2 - 1) * 0.05;
        }
        return x;
      };
      const hymn = hum(100, -30);
      const take = new Float32Array(SR + hymn.length + SR);
      take.set(noise(1), 0);
      take.set(hymn, SR);
      take.set(noise(1), SR + hymn.length);
      const path = join(dataDir, '..', 'voice-take.wav');
      writeFileSync(path, encodeWav([take], SR, 'pcm24'));
      const r = await runTask({ kind: 'voice', path, name: 'voice-take.wav' }, () => {});
      if (r.kind !== 'voice') throw new Error(r.kind);
      expect(r.seconds).toBeCloseTo(take.length / SR, 2);
      expect(r.melodies).toHaveLength(1);
      const m = r.melodies[0];
      // the hymn's first note at 1.5 s (its own half second of lead in), its last note's end before the noise
      expect(Math.abs((m?.start ?? 0) - 1.5)).toBeLessThan(0.1);
      expect(m?.notes).toBe(HYMN.length);
      expect(m?.end).toBeLessThan(1 + hymn.length / SR);
      // sound either side of it: the stretches a service without times is sent
      expect(r.speech.length).toBe(2);
      expect(r.speech[0]?.[0]).toBeLessThan(0.2);
      expect(r.speech[1]?.[1]).toBeGreaterThan(take.length / SR - 0.2);
      expect(r.notes.filter((n) => n.p !== null)).toHaveLength(HYMN.length);
      // how clearly the take was heard, as a whole: clearly
      expect(r.quality.issues).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  it('come from an attachment or one of the song’s files, once each, and say what they need', async () => {
    const s = served();
    try {
      const a = await s.agent({ what: 'melody', attachment: ATT });
      expect(a.statusCode, a.body).toBe(200);
      expect(a.json()).toMatchObject({ done: true, result: { kind: 'melody', name: 'hum.wav' } });
      expect(a.json().result.notes.filter((n: { p: number | null }) => n.p !== null)).toHaveLength(HYMN.length);
      // asked again: the same measurement
      expect((await s.agent({ what: 'melody', attachment: ATT })).json()).toMatchObject({
        done: true,
        cached: true,
        task: a.json().task,
      });
      // one of the song's files (as the studio made an MP3 one)
      const f = await s.agent({ what: 'melody', audio: 'aud_take1' });
      expect(f.statusCode, f.body).toBe(200);
      expect(f.json().result).toMatchObject({ kind: 'melody', name: 'take.wav' });
      expect(f.json().result.notes.map((n: { p: number }) => n.p)).toEqual([62, 65.3, 69]);
      const refused = async (payload: Record<string, unknown>, status: number, error: RegExp) => {
        const r = await s.agent(payload);
        expect(r.statusCode, r.body).toBe(status);
        expect(r.json().error).toMatch(error);
      };
      await refused({ what: 'melody' }, 400, /A melody is read from a recording: attachment \(or audio/);
      await refused({ what: 'melody', audio: 'take1' }, 400, /audio is one of the song’s audio files/);
      await refused(
        { what: 'melody', attachment: MP3 },
        422,
        /Only WAV, FLAC and AIFF recordings are measured on the host/,
      );
      const gone = await s.agent({ what: 'melody', audio: 'aud_gone' });
      expect(gone.statusCode, gone.body).toBe(422);
      expect(gone.json().error).toBe('The measurement failed: The recording aud_gone is missing');
    } finally {
      await s.close();
    }
  }, 30_000);
});
