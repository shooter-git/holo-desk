/**
 * `holo voice --record`: a take recorded in the open studio for the terminal (docs/agent.md, "Voice
 * requests"). The studio's bar opens recording ("For the terminal"), the user speaks and hums, and Stop
 * sends the take here; the terminal gets it as a WAV and splits it there, as `holo voice FILE` does. The
 * in-app agent needn't be on: it's the terminal's.
 *
 *   POST /api/live/voice {seconds?}   → the take (audio/wav), once the studio has stopped it
 *   PUT  /api/live/voice/:token       the studio's take, once, for the ask its token names
 *
 * `seconds`: it stops by itself after that long (1–120); left out, at Stop, or after two minutes. 409
 * with no studio open, or when the studio couldn't record (the microphone refused, the take thrown away:
 * its words).
 */
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Live } from './live.ts';

/** The longest take (s), as the bar's mic has it. */
const MOST_SECONDS = 120;
/** A take is at most this big (a two-minute mono 16-bit WAV at 96 kHz is 23 MB). */
const MOST_BYTES = 64 * 1024 * 1024;
/** Past the take's own length, how long the studio has to send it (ms): its microphone asked for, the upload. */
const SLACK_MS = 90_000;

const TOKEN = /^[a-f0-9]{32}$/;

async function readAll(stream: Readable, most: number): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of stream) {
    size += (part as Buffer).length;
    if (size > most) return null;
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts);
}

export function liveVoiceRoutes(app: FastifyInstance, live: Live): void {
  // the asks waiting for their take: each token's
  const waiting = new Map<string, (take: Buffer) => void>();

  app.post<{ Body: { seconds?: unknown } | undefined }>('/api/live/voice', async (req, reply) => {
    const editor = live.editor();
    if (!editor) return reply.code(409).send({ error: 'No studio is open: open HO[LO] in a browser first' });
    const asked = req.body?.seconds;
    if (asked !== undefined && !(typeof asked === 'number' && asked >= 1 && asked <= MOST_SECONDS))
      return reply.code(400).send({ error: `seconds is 1 to ${MOST_SECONDS}` });
    const seconds = typeof asked === 'number' ? Math.round(asked) : 0;
    const token = randomBytes(16).toString('hex');
    const take = new Promise<Buffer>((resolve) => waiting.set(token, resolve));
    try {
      const answer = await live.request(
        editor,
        { type: 'voice-record', token, seconds },
        (seconds || MOST_SECONDS) * 1000 + SLACK_MS,
        true,
      );
      if (!answer.ok) return reply.code(409).send({ error: answer.error ?? 'The studio didn’t record' });
      // (sent before the studio answers: here already, or a moment away)
      const wav = await Promise.race([take, new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
      if (!wav) return reply.code(502).send({ error: 'The studio said it recorded, but its take never came' });
      return reply.type('audio/wav').send(wav);
    } finally {
      waiting.delete(token);
    }
  });

  app.put<{ Params: { token: string } }>('/api/live/voice/:token', async (req, reply) => {
    const deliver = TOKEN.test(req.params.token) ? waiting.get(req.params.token) : undefined;
    if (!deliver) return reply.code(404).send({ error: 'Nothing asked for this take (it may have waited too long)' });
    const wav = await readAll(req.body as Readable, MOST_BYTES);
    if (!wav) return reply.code(413).send({ error: 'The take is too big' });
    if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE')
      return reply.code(415).send({ error: 'The take isn’t a WAV' });
    waiting.delete(req.params.token);
    deliver(wav);
    return { ok: true };
  });
}
