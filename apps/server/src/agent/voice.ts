/**
 * A voice request's take split into its words and its melodies, for the bar to show before it's sent
 * (docs/agent.md, "Voice requests"): "add a vocal track to the second verse with this melody (hum hum
 * hum), then two harmonies" comes back as its words with `[melody 1]` where the humming was, and the
 * humming as an attachment of its own ("Melody 1.wav") that `import` with `as: "notes"` puts in the song.
 *
 *   POST /api/agent/voice       {project, attachment}: the take, sent as an attachment first → {id}
 *   GET  /api/agent/voice/:id   waits up to 25 s → {done:false, stage} | {done:true, text, melodies, …}
 *
 * For a device allowed to use the agent, with the agent on; a split is only its own device's to read. The
 * steps (@holo/score's voice.ts, @holo/agent/speech's `voiceWords`):
 *
 * 1. **The melodies, by pitch** (`voice` in the measuring child: the note detection, `findMelodies`,
 *    `speechStretches`).
 * 2. **The words**, by what's chosen to write them out (speech.ts), around the melodies so none straddles
 *    one's edge. Speech to text not set up, refused or failed: the melodies still come back, the words
 *    left for the user to type, and why said (`wordsError`).
 * 3. **The two joined** (`joinVoice`): words inside a melody veto it, unless they're vocables or it was
 *    plainly sung; the text with `[melody k]` in place.
 * 4. **Each melody an attachment**: its stretch of the take as it was recorded (32-bit float, so no
 *    sample changes), with its notes in the meta, as the studio measures a recording's.
 * 5. **How clearly it was heard** (@holo/agent/speech's `takeQuality`, in the measuring child, then
 *    `withMelodies`): what may make its melodies read wrong (quiet, noisy, a rumble, the microphone cutting
 *    out, a melody of a few notes), for the bar to say before it's sent, with Record again.
 */
import { randomBytes } from 'node:crypto';
import { engineWav, type TakeQuality, voiceWords, withMelodies } from '@holo/agent/speech';
import { encodeWav } from '@holo/engine';
import { joinVoice, type MelodySpan } from '@holo/score';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type Speech, type SpeechEngine, SpeechRefusal } from '../speech.ts';
import { ATTACHMENT_ID, type Attachments } from './attachments.ts';
import { MeasureRunner } from './measure/runner.ts';
import { decodeFile } from './measure/source.ts';
import type { VoiceResult } from './measure/tasks.ts';

/** How long a GET waits for the split (ms): the bar asks again past it. */
const WAIT_MS = 25_000;
/** A split is kept this long after it's done (ms). */
const KEEP_MS = 10 * 60_000;
/** Recordings the host decodes. */
const DECODED = new Set(['audio/wav', 'audio/x-wav', 'audio/flac', 'audio/aiff', 'audio/x-aiff']);
/** A melody's attachment runs a little either side of it (s): its first consonant, its last note's ring. */
const BEFORE = 0.15;
const AFTER = 0.25;

/** A melody of the take, as the bar shows it and the request names it. */
export interface VoiceMelodyView {
  index: number;
  /** Its attachment, and its name ("Melody 1.wav"). */
  attachment: string;
  name: string;
  /** Seconds into the take. */
  start: number;
  end: number;
  notes: number;
  /** Words sung in it, when it was plainly sung. */
  lyrics?: string;
}

export interface VoiceView {
  /** The request's words, with `[melody k]` where each was sung. */
  text: string;
  melodies: VoiceMelodyView[];
  /** The take, as it was attached. */
  take: string;
  /** What wrote out the words (null: none were). */
  engine: SpeechEngine | null;
  /** Why the words weren't written out, when they weren't. */
  wordsError?: string;
  /** How clearly the take was heard: `words` says what was heard poorly (empty: it was heard clearly). */
  quality: TakeQuality;
}

type Split =
  | { state: 'working'; stage: string }
  | { state: 'done'; view: VoiceView }
  | { state: 'failed'; status: number; error: string; reason: string };

export interface VoiceOptions {
  attachments: Attachments;
  /** The device an Authorization header names, if it's one allowed to use the agent. */
  device: (authorization: string | undefined) => string | null;
  /** Whether the agent is on. */
  enabled: () => boolean;
  speech: Speech;
  runner?: MeasureRunner;
  /** The data folder, for its own runner (RunnerOptions). */
  dataDir?: string;
  waitMs?: number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function voiceRoutes(app: FastifyInstance, o: VoiceOptions): { close: () => void } {
  const runner = o.runner ?? new MeasureRunner({ dataDir: o.dataDir });
  const waitMs = o.waitMs ?? WAIT_MS;
  const splits = new Map<string, { device: string; split: Split; waiting: (() => void)[]; timer?: NodeJS.Timeout }>();

  const settle = (id: string, split: Split) => {
    const s = splits.get(id);
    if (!s) return;
    s.split = split;
    for (const w of s.waiting.splice(0)) w();
    if (split.state !== 'working') {
      s.timer = setTimeout(() => splits.delete(id), KEEP_MS);
      s.timer.unref?.();
    }
  };

  /** The take's melodies by pitch, from the measuring child (as long as it takes). */
  async function byPitch(id: string, take: string, project: string, path: string, name: string): Promise<VoiceResult> {
    const job = `voice:${id}`;
    let answer = await runner.request({
      job,
      project,
      key: `voice:${take}`,
      lane: 'files',
      estimate: 3,
      input: { kind: 'voice', path, name },
      label: 'the melodies',
    });
    while (!answer.done) answer = (await runner.check(answer.task, project, job)) ?? answer;
    if (answer.result.kind !== 'voice') throw new Error('The take wasn’t read');
    return answer.result;
  }

  async function run(id: string, device: string, project: string, take: string): Promise<void> {
    const a = o.attachments.get(take);
    const path = o.attachments.file(take);
    if (!a || !path) throw new SpeechRefusal(404, 'The take is gone', 'gone');
    const pitch = await byPitch(id, take, project, path, a.name);
    const melodies: MelodySpan[] = pitch.melodies;
    settle(id, { state: 'working', stage: 'Writing out the words' });
    const engine = o.speech.engine();
    const decoded = decodeFile(path);
    const wav = engineWav(encodeWav(decoded.channels, decoded.rate, 'float32')).wav;
    let heard: Awaited<ReturnType<typeof voiceWords>> | null = null;
    let wordsError: string | undefined;
    try {
      heard = await voiceWords(wav, melodies, pitch.speech, engine, (w, stretches) =>
        o.speech.transcribe(w, { engine, ...(stretches ? { stretches } : {}) }),
      );
    } catch (err) {
      if (!(err instanceof SpeechRefusal)) throw err;
      wordsError = err.message;
    }
    const split = joinVoice(melodies, heard);
    // each melody its own attachment: its stretch of the take as it was recorded, its notes in the meta
    const seconds = (decoded.channels[0]?.length ?? 0) / decoded.rate;
    const loudest = Math.max(...pitch.notes.map((n) => n.db ?? Number.NEGATIVE_INFINITY));
    const views: VoiceMelodyView[] = split.melodies.map((m) => {
      const from = Math.max(0, m.start - BEFORE);
      const to = Math.min(seconds, m.end + AFTER);
      const a0 = Math.floor(from * decoded.rate);
      const b0 = Math.ceil(to * decoded.rate);
      const name = `Melody ${m.index}.wav`;
      const kept = o.attachments.add(
        device,
        project,
        name,
        'audio/wav',
        Buffer.from(
          encodeWav(
            decoded.channels.map((c) => c.slice(a0, b0)),
            decoded.rate,
            'float32',
          ),
        ),
      );
      const notes = pitch.notes
        .filter((n) => n.p !== null && n.t >= from && n.t + n.d <= to + 0.05)
        .map((n) => [
          r3(n.t - from),
          r3(n.d),
          Math.round(n.p as number),
          n.db !== undefined && Number.isFinite(loudest)
            ? Math.max(30, Math.min(127, Math.round(110 + 2 * (n.db - loudest))))
            : 100,
        ]);
      o.attachments.setMeta(kept.id, {
        seconds: r3(to - from),
        monophonic: true,
        notes,
        melody: { take, index: m.index, start: r3(m.start), end: r3(m.end) },
      });
      return {
        index: m.index,
        attachment: kept.id,
        name,
        start: r3(m.start),
        end: r3(m.end),
        notes: m.notes,
        ...(m.lyrics ? { lyrics: m.lyrics } : {}),
      };
    });
    settle(id, {
      state: 'done',
      view: {
        text: split.text,
        melodies: views,
        take,
        engine: heard ? engine : null,
        ...(wordsError ? { wordsError } : {}),
        quality: withMelodies(pitch.quality, pitch.notes, split.melodies),
      },
    });
  }

  const refuse = (reply: FastifyReply, status: number, error: string, reason?: string) =>
    reply.code(status).send({ error, ...(reason ? { reason } : {}) });
  const deviceOf = (req: FastifyRequest, reply: FastifyReply): string | null => {
    const device = o.device(req.headers.authorization);
    if (!device) {
      void refuse(reply, 401, 'Only a device allowed to use the agent may');
      return null;
    }
    if (!o.enabled()) {
      void refuse(reply, 409, 'The agent is off', 'off');
      return null;
    }
    return device;
  };

  app.post('/api/agent/voice', async (req, reply) => {
    const device = deviceOf(req, reply);
    if (!device) return reply;
    const b = (req.body ?? {}) as { project?: unknown; attachment?: unknown };
    if (typeof b.attachment !== 'string' || !ATTACHMENT_ID.test(b.attachment))
      return refuse(reply, 400, 'attachment is the take’s attachment id');
    const a = o.attachments.get(b.attachment);
    if (!a || a.device !== device || a.project !== b.project) return refuse(reply, 404, 'No such take');
    if (!DECODED.has(a.type))
      return refuse(reply, 415, 'A take is a WAV, FLAC or AIFF recording (the bar records WAV)', 'not-audio');
    const id = `vox_${randomBytes(6).toString('hex')}`;
    splits.set(id, { device, split: { state: 'working', stage: 'Finding the melodies' }, waiting: [] });
    run(id, device, a.project, a.id).catch((err: unknown) => {
      const r =
        err instanceof SpeechRefusal
          ? { status: err.status, error: err.message, reason: err.reason }
          : {
              status: 422,
              error: `The take couldn’t be split: ${err instanceof Error ? err.message : err}`,
              reason: 'failed',
            };
      settle(id, { state: 'failed', ...r });
    });
    return { id };
  });

  app.get('/api/agent/voice/:id', async (req, reply) => {
    const device = deviceOf(req, reply);
    if (!device) return reply;
    const id = (req.params as { id?: string }).id ?? '';
    const s = splits.get(id);
    if (!s || s.device !== device) return refuse(reply, 404, 'No such split (it may be from before HO[LO] restarted)');
    if (s.split.state === 'working')
      await new Promise<void>((done) => {
        const timer = setTimeout(done, waitMs);
        s.waiting.push(() => {
          clearTimeout(timer);
          done();
        });
      });
    const now = s.split;
    if (now.state === 'working') return { done: false, stage: now.stage };
    if (now.state === 'failed') return refuse(reply, now.status, now.error, now.reason);
    return { done: true, ...now.view };
  });

  return {
    close() {
      for (const s of splits.values()) if (s.timer) clearTimeout(s.timer);
      splits.clear();
      if (!o.runner) runner.close();
    },
  };
}
