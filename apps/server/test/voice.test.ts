/**
 * A voice request's take split on the server (agent/voice.ts): only a device allowed to use the agent, with
 * it on, and only its own take; the melodies by pitch (a stand-in for the measuring child), the words by
 * what's chosen (a stand-in for speech.ts) around them, joined; each melody its own attachment, its stretch
 * of the take as it was recorded and its notes in the meta; and the melodies alone, said why, when speech
 * to text can't be had.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeWav, encodeWav } from '@holo/engine';
import Fastify from 'fastify';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Attachments } from '../src/agent/attachments.ts';
import type { MeasureRunner } from '../src/agent/measure/runner.ts';
import type { VoiceResult } from '../src/agent/measure/tasks.ts';
import { voiceRoutes } from '../src/agent/voice.ts';
import { type Speech, type SpeechEngine, SpeechRefusal, type TranscribeAsk } from '../src/speech.ts';

const DEVICE = 'Bearer device-token';
const OTHER = 'Bearer other-device';
const PROJECT = 'prj_voice00001';

/** A take: 12 s of mono 16-bit at 8 kHz, a ramp so a slice shows where it came from. */
function takeWav(): Buffer {
  const rate = 8000;
  const x = new Float32Array(12 * rate);
  for (let i = 0; i < x.length; i++) x[i] = ((i % 8000) / 8000) * 0.5;
  return Buffer.from(encodeWav([x], rate, 'pcm24'));
}

// what the measuring child finds in it: a melody from 4 s to 9 s, speech either side
const PITCH: VoiceResult = {
  kind: 'voice',
  name: 'take.wav',
  seconds: 12,
  melodies: [{ start: 4, end: 9, notes: 8, steady: 0.95, tuned: 0.9, median: 0.55, held: 4.8 }],
  speech: [
    [0.3, 3.8],
    [9.4, 11.6],
  ],
  notes: [
    { t: 1, d: 0.2, p: 52.3 },
    { t: 4.1, d: 0.5, p: 60.2, db: -12 },
    { t: 4.7, d: 0.5, p: 62.1, db: -18 },
    { t: 8.4, d: 0.55, p: 64.0, db: -14 },
    { t: 10, d: 0.2, p: 50.1 },
  ],
  quality: {
    peak: -6,
    voice: -20,
    room: -62,
    rumble: -50,
    narrow: false,
    cutOut: [],
    clipped: 0,
    issues: [],
    words: '',
  },
};

/** The same take as the measuring child hears one recorded faintly, on a headset's microphone. */
const FAINT: VoiceResult = {
  ...PITCH,
  quality: {
    peak: -34,
    voice: -47,
    room: -63,
    rumble: -17,
    narrow: true,
    cutOut: [],
    clipped: 0,
    issues: [
      { kind: 'quiet', text: 'very quiet' },
      { kind: 'noisy', text: 'noisy' },
      { kind: 'headset', text: 'sounds like a Bluetooth or headset microphone' },
    ],
    words: 'Hard to hear: very quiet and noisy.',
  },
};

const made: string[] = [];
let closing: (() => Promise<void>) | null = null;
afterEach(async () => {
  await closing?.();
  closing = null;
});
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

interface World {
  app: ReturnType<typeof Fastify>;
  attachments: Attachments;
  take: string;
  asked: { wavSeconds: number; ask: TranscribeAsk }[];
}

/** The route over a real attachment store, a stand-in runner and a stand-in speech to text. */
function world(
  o: {
    engine?: SpeechEngine;
    on?: boolean;
    words?: (ask: TranscribeAsk, seconds: number) => unknown;
    pitch?: VoiceResult;
  } = {},
): World {
  const dir = mkdtempSync(join(tmpdir(), 'holo-voice-'));
  made.push(dir);
  const attachments = new Attachments(dir);
  const take = attachments.add('dev_1', PROJECT, 'take.wav', 'audio/wav', takeWav()).id;
  const asked: World['asked'] = [];
  const runner = {
    request: async () => ({ done: true, task: 'msr_voice', result: o.pitch ?? PITCH }),
    check: async () => null,
    close: () => undefined,
  } as unknown as MeasureRunner;
  const speech = {
    engine: () => o.engine ?? 'host',
    view: async () => ({}),
    close: () => undefined,
    transcribe: async (bytes: Uint8Array, ask: TranscribeAsk = {}) => {
      const seconds = decodeWav(bytes).channels[0]?.length ?? 0;
      const s = seconds / decodeWav(bytes).rate;
      asked.push({ wavSeconds: Math.round(s * 100) / 100, ask });
      if (o.words) return o.words(ask, s);
      return { segments: [], timing: 'stretches', engine: 'host', ms: 1, seconds: s };
    },
  } as unknown as Speech;
  const app = Fastify();
  const voice = voiceRoutes(app, {
    attachments,
    device: (h) => (h === DEVICE ? 'dev_1' : h === OTHER ? 'dev_2' : null),
    enabled: () => o.on ?? true,
    speech,
    runner,
    waitMs: 2000,
  });
  closing = async () => {
    voice.close();
    await app.close();
  };
  return { app, attachments, take, asked };
}

const start = (w: World, headers = { authorization: DEVICE }, payload: Record<string, unknown> = {}) =>
  w.app.inject({
    method: 'POST',
    url: '/api/agent/voice',
    headers,
    payload: { project: PROJECT, attachment: w.take, ...payload },
  });
const result = async (w: World, id: string, headers = { authorization: DEVICE }) =>
  w.app.inject({ url: `/api/agent/voice/${id}`, headers });

describe('a voice request’s take, split on the server', () => {
  it('is only for a device allowed to use the agent, with it on, and its own take', async () => {
    const w = world();
    expect((await start(w, { authorization: 'Bearer nobody' })).statusCode).toBe(401);
    expect((await start(w, { authorization: OTHER })).statusCode).toBe(404);
    expect((await start(w, { authorization: DEVICE }, { project: 'prj_another001' })).statusCode).toBe(404);
    expect((await start(w, { authorization: DEVICE }, { attachment: 'att_nothing' })).statusCode).toBe(400);
    const png = w.attachments.add('dev_1', PROJECT, 'shot.png', 'image/png', Buffer.from('x')).id;
    expect((await start(w, { authorization: DEVICE }, { attachment: png })).json().reason).toBe('not-audio');
    await closing?.();
    const off = world({ on: false });
    expect((await start(off)).json()).toEqual({ error: 'The agent is off', reason: 'off' });
  });

  it('gives the words with each melody where it was sung, and the melody as an attachment of its own', async () => {
    const w = world({
      words: (_ask, s) => ({
        // HO[LO]'s engine on the take with its silences (a second at 4 s and at 9 s): speech, "mm", speech
        segments: [
          { start: 0.4, end: 3.7, text: 'Add a vocal track to the second verse with this melody,' },
          { start: 5.5, end: 9.5, text: 'Mm, mm.' },
          { start: 11.5, end: 13.4, text: 'then two harmonies.' },
        ],
        timing: 'stretches',
        engine: 'host',
        ms: 2500,
        seconds: s,
      }),
    });
    const { id } = (await start(w)).json();
    expect(id).toMatch(/^vox_[a-f0-9]{12}$/);
    const r = await result(w, id);
    expect(r.statusCode, r.body).toBe(200);
    const view = r.json();
    expect(view).toMatchObject({
      done: true,
      text: 'Add a vocal track to the second verse with this melody, [melody 1] then two harmonies.',
      take: w.take,
      engine: 'host',
    });
    // heard clearly: nothing to say about it
    expect(view.quality).toMatchObject({ issues: [], words: '' });
    // HO[LO]'s own engine was given the take with a second's silence at each of the melody's edges
    expect(w.asked.map((a) => a.wavSeconds)).toEqual([14]);
    expect(view.melodies).toEqual([
      { index: 1, attachment: expect.stringMatching(/^att_/), name: 'Melody 1.wav', start: 4, end: 9, notes: 8 },
    ]);
    const melody = w.attachments.get(view.melodies[0].attachment);
    expect(melody).toMatchObject({ device: 'dev_1', project: PROJECT, name: 'Melody 1.wav', type: 'audio/wav' });
    // its stretch of the take, 0.15 s before to 0.25 s after, as it was recorded
    const audio = decodeWav(new Uint8Array(readFileSync(w.attachments.file(melody?.id ?? '') ?? '')));
    expect(audio.rate).toBe(8000);
    expect(audio.channels[0]?.length).toBe(Math.round(5.4 * 8000));
    expect(audio.channels[0]?.[0]).toBeCloseTo((((3.85 * 8000) % 8000) / 8000) * 0.5, 4);
    // its notes, from its own start, velocities from their levels; the speech's left out
    expect(melody?.meta).toEqual({
      seconds: 5.4,
      monophonic: true,
      notes: [
        [0.25, 0.5, 60, 110],
        [0.85, 0.5, 62, 98],
        [4.55, 0.55, 64, 106],
      ],
      melody: { take: w.take, index: 1, start: 4, end: 9 },
    });
    // only its own device reads it
    expect((await result(w, id, { authorization: OTHER })).statusCode).toBe(404);
  });

  it('sends OpenAI the speech and the melody a stretch at a time', async () => {
    const w = world({
      engine: 'openai',
      words: (_ask, s) => ({
        segments: [
          { start: 0.3, end: 3.8, text: 'Use this for the chorus' },
          { start: 9.4, end: 11.6, text: 'and make it louder' },
        ],
        timing: 'none',
        engine: 'openai',
        ms: 900,
        seconds: s,
      }),
    });
    const view = (await result(w, (await start(w)).json().id)).json();
    expect(w.asked).toEqual([
      {
        wavSeconds: 12,
        ask: {
          engine: 'openai',
          stretches: [
            [0.3, 3.8],
            [4, 9],
            [9.4, 11.6],
          ],
        },
      },
    ]);
    expect(view.text).toBe('Use this for the chorus [melody 1] and make it louder');
    expect(view.engine).toBe('openai');
  });

  it('gives the melodies alone, and why, when the words can’t be written out', async () => {
    const w = world({
      words: () => {
        throw new SpeechRefusal(409, 'Speech to text isn’t set up: Settings › Agent › Voice', 'not-set-up');
      },
    });
    const view = (await result(w, (await start(w)).json().id)).json();
    expect(view).toMatchObject({
      done: true,
      text: '[melody 1]',
      engine: null,
      wordsError: 'Speech to text isn’t set up: Settings › Agent › Voice',
    });
    expect(view.melodies).toHaveLength(1);
  });

  it('says what was heard poorly, a melody of few notes among it, for the bar to offer Record again', async () => {
    const few: VoiceResult = {
      ...FAINT,
      melodies: [{ ...(FAINT.melodies[0] as VoiceResult['melodies'][0]), notes: 4 }],
    };
    const w = world({ pitch: few });
    const view = (await result(w, (await start(w)).json().id)).json();
    expect(view.quality.words).toBe(
      'Hard to hear: very quiet and noisy. Sounds like a Bluetooth or headset microphone. Melody 1: only 4 notes came through.',
    );
    expect(view.quality.issues.map((i: { kind: string; melody?: number }) => [i.kind, i.melody])).toEqual([
      ['quiet', undefined],
      ['noisy', undefined],
      ['headset', undefined],
      ['thin', 1],
    ]);
  });

  it('says how far it has got while it works, and that one from before a restart is gone', async () => {
    const w = world({ words: () => new Promise(() => undefined) });
    const { id } = (await start(w)).json();
    expect((await result(w, id)).json()).toEqual({ done: false, stage: 'Writing out the words' });
    expect((await result(w, 'vox_000000000000')).statusCode).toBe(404);
  });
});
