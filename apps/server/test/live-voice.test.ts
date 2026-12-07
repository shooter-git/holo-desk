/**
 * `holo voice --record` on the server (live-voice.ts): the open studio asked for a take with a one-time
 * token, its take sent to that token and answered to the terminal as a WAV; no studio, a studio that
 * couldn't record, a token nothing asked for, and what isn't a WAV, each said.
 */
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { Live } from '../src/live.ts';
import { liveVoiceRoutes } from '../src/live-voice.ts';

/** A WAV of a few samples. */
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
  for (let i = 0; i < n; i++) b.writeInt16LE(i * 7, 44 + i * 2);
  return b;
};

/** The routes over a stand-in studio: what it was asked, and what it does (sends a take, or refuses). */
function world(studio: 'records' | 'refuses' | 'none' | 'says-only') {
  const app = Fastify();
  app.addContentTypeParser(['audio/wav'], (_req, payload, done) => done(null, payload));
  const asked: Record<string, unknown>[] = [];
  const live = {
    editor: () => (studio === 'none' ? null : { name: 'studio' }),
    request: async (_editor: unknown, msg: Record<string, unknown>, timeoutMs: number) => {
      asked.push({ ...msg, timeoutMs });
      if (studio === 'refuses') return { ok: false, error: 'The take was thrown away in the studio' };
      if (studio === 'records') {
        const put = await app.inject({
          method: 'PUT',
          url: `/api/live/voice/${msg.token}`,
          headers: { 'content-type': 'audio/wav' },
          payload: wav(100),
        });
        expect(put.json()).toEqual({ ok: true });
      }
      return { ok: true };
    },
  } as unknown as Live;
  liveVoiceRoutes(app, live);
  return { app, asked };
}

describe('a take recorded in the studio for the terminal', () => {
  it('asks the studio with a token of its own, and answers the take it sends as a WAV', async () => {
    const w = world('records');
    const r = await w.app.inject({ method: 'POST', url: '/api/live/voice', payload: { seconds: 9 } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('audio/wav');
    expect(r.rawPayload).toEqual(wav(100));
    expect(w.asked).toEqual([
      { type: 'voice-record', token: expect.stringMatching(/^[a-f0-9]{32}$/), seconds: 9, timeoutMs: 99_000 },
    ]);
    // (until Stop: two minutes and the slack)
    await w.app.inject({ method: 'POST', url: '/api/live/voice', payload: {} });
    expect(w.asked[1]).toMatchObject({ seconds: 0, timeoutMs: 210_000 });
    // a token used once is gone
    const again = await w.app.inject({
      method: 'PUT',
      url: `/api/live/voice/${w.asked[0]?.token}`,
      headers: { 'content-type': 'audio/wav' },
      payload: wav(4),
    });
    expect(again.statusCode).toBe(404);
    await w.app.close();
  });

  it('says why when there’s no studio, it couldn’t record, or the seconds aren’t right', async () => {
    const none = world('none');
    const r = await none.app.inject({ method: 'POST', url: '/api/live/voice', payload: {} });
    expect([r.statusCode, r.json().error]).toEqual([409, 'No studio is open: open HO[LO] in a browser first']);
    expect(
      (await none.app.inject({ method: 'POST', url: '/api/live/voice', payload: { seconds: 500 } })).statusCode,
    ).toBe(409);
    await none.app.close();
    const refuses = world('refuses');
    const no = await refuses.app.inject({ method: 'POST', url: '/api/live/voice', payload: {} });
    expect([no.statusCode, no.json().error]).toEqual([409, 'The take was thrown away in the studio']);
    const bad = await refuses.app.inject({ method: 'POST', url: '/api/live/voice', payload: { seconds: 0 } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'seconds is 1 to 120']);
    await refuses.app.close();
  });

  it('takes a take only for a token it asked with, and only a WAV', async () => {
    const w = world('says-only');
    const nothing = await w.app.inject({
      method: 'PUT',
      url: `/api/live/voice/${'a'.repeat(32)}`,
      headers: { 'content-type': 'audio/wav' },
      payload: wav(4),
    });
    expect(nothing.statusCode).toBe(404);
    // a studio that says it recorded but sends nothing: said so (after a while)
    const asking = w.app.inject({ method: 'POST', url: '/api/live/voice', payload: { seconds: 1 } });
    await new Promise((r) => setTimeout(r, 50));
    const token = w.asked[0]?.token as string;
    const notWav = await w.app.inject({
      method: 'PUT',
      url: `/api/live/voice/${token}`,
      headers: { 'content-type': 'audio/wav' },
      payload: Buffer.from('not a recording at all, not even close to one'),
    });
    expect([notWav.statusCode, notWav.json().error]).toEqual([415, 'The take isn’t a WAV']);
    const fine = await w.app.inject({
      method: 'PUT',
      url: `/api/live/voice/${token}`,
      headers: { 'content-type': 'audio/wav' },
      payload: wav(8),
    });
    expect(fine.json()).toEqual({ ok: true });
    expect((await asking).rawPayload).toEqual(wav(8));
    await w.app.close();
  });
});
