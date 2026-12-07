/**
 * A recording's words by a service on the user's own key (speech/cloud.ts), against a stand-in for each
 * service that answers as its documentation shows: what's sent (the address, the key's header, the model,
 * the fields, the recording), ElevenLabs' words gathered into stretches, OpenAI asked a stretch at a time,
 * and each kind of refusal said in plain words.
 */
import { describe, expect, it } from 'vitest';
import { type CloudSpeechError, cloudTranscribe, scribeHeard, wavSlice } from '../src/speech/index.ts';

/** A mono 16-bit WAV at 1 kHz whose sample n is n (so a slice shows where it came from). */
function ramp(seconds: number): Uint8Array {
  const frames = seconds * 1000;
  const b = Buffer.alloc(44 + frames * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + frames * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(1000, 24);
  b.writeUInt32LE(2000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) b.writeInt16LE(i % 32000, 44 + i * 2);
  return new Uint8Array(b);
}

interface Seen {
  url: string;
  headers: Record<string, string>;
  fields: Record<string, string | string[]>;
  file: Uint8Array | null;
}

/** A stand-in service: it records each request, and answers with what `answer` gives for it. */
function service(answer: (seen: Seen, n: number) => { status?: number; body: unknown }) {
  const seen: Seen[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    const fields: Seen['fields'] = {};
    let file: Uint8Array | null = null;
    for (const [k, v] of form.entries()) {
      if (typeof v === 'string') {
        const had = fields[k];
        fields[k] = had === undefined ? v : [...(Array.isArray(had) ? had : [had]), v];
      } else file = new Uint8Array(await v.arrayBuffer());
    }
    const s = { url, headers: init.headers as Record<string, string>, fields, file };
    seen.push(s);
    const { status = 200, body } = answer(s, seen.length - 1);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  return { seen, fetch };
}

// what ElevenLabs answers: words and the spaces between them, and a sound that isn't speech
const SCRIBE = {
  language_code: 'en',
  language_probability: 0.98,
  text: 'Add a vocal track (humming) then two harmonies.',
  words: [
    { text: 'Add', type: 'word', start: 0.4, end: 0.6, logprob: -0.1 },
    { text: ' ', type: 'spacing', start: 0.6, end: 0.62, logprob: 0 },
    { text: 'a', type: 'word', start: 0.62, end: 0.7, logprob: -0.1 },
    { text: ' ', type: 'spacing', start: 0.7, end: 0.72, logprob: 0 },
    { text: 'vocal', type: 'word', start: 0.72, end: 1.1, logprob: -0.1 },
    { text: ' ', type: 'spacing', start: 1.1, end: 1.12, logprob: 0 },
    { text: 'track', type: 'word', start: 1.12, end: 1.5, logprob: -0.1 },
    { text: ' ', type: 'spacing', start: 1.5, end: 1.6, logprob: 0 },
    { text: '(humming)', type: 'audio_event', start: 1.8, end: 6.2, logprob: 0 },
    { text: ' ', type: 'spacing', start: 6.2, end: 6.3, logprob: 0 },
    { text: 'then', type: 'word', start: 6.5, end: 6.8, logprob: -0.1 },
    { text: ' ', type: 'spacing', start: 6.8, end: 6.82, logprob: 0 },
    { text: 'two', type: 'word', start: 6.82, end: 7.0, logprob: -0.1 },
    { text: ' ', type: 'spacing', start: 7.0, end: 7.02, logprob: 0 },
    { text: 'harmonies.', type: 'word', start: 7.02, end: 7.6, logprob: -0.1 },
    // a pause long enough to start another stretch
    { text: ' ', type: 'spacing', start: 7.6, end: 9.0, logprob: 0 },
    { text: 'Thanks.', type: 'word', start: 9.0, end: 9.4, logprob: -0.1 },
  ],
};

const EL_KEY = `sk_${'0f'.repeat(24)}`;
const OA_KEY = `sk-proj-${'x'.repeat(40)}`;

describe('speech to text by ElevenLabs', () => {
  it('sends the recording to Scribe v3 with its key, asking for each word’s time and sounds marked', async () => {
    const s = service(() => ({ body: SCRIBE }));
    const wav = ramp(10);
    const heard = await cloudTranscribe('elevenlabs', wav, EL_KEY, { fetch: s.fetch });
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0]?.url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect(s.seen[0]?.headers).toEqual({ 'xi-api-key': EL_KEY });
    expect(s.seen[0]?.fields).toEqual({
      model_id: 'scribe_v3',
      timestamps_granularity: 'word',
      tag_audio_events: 'true',
    });
    expect(s.seen[0]?.file).toEqual(wav);
    expect(heard.timing).toBe('words');
    expect(heard.segments).toEqual([
      { start: 0.4, end: 1.5, text: 'Add a vocal track' },
      { start: 6.5, end: 7.6, text: 'then two harmonies.' },
      { start: 9.0, end: 9.4, text: 'Thanks.' },
    ]);
    expect(heard.sounds).toEqual([{ start: 1.8, end: 6.2, text: '(humming)' }]);
    expect(heard.words?.map((w) => w.text)).toEqual([
      'Add',
      'a',
      'vocal',
      'track',
      'then',
      'two',
      'harmonies.',
      'Thanks.',
    ]);
    expect(heard.words?.[2]).toEqual({ start: 0.72, end: 1.1, text: 'vocal' });
  });

  it('reads an answer with nothing in it as no words', () => {
    expect(scribeHeard({ text: '', words: [] })).toEqual({ segments: [], words: [], sounds: [], timing: 'words' });
    expect(scribeHeard(null).segments).toEqual([]);
  });

  it('says plainly when it refuses: the key, no credits, too busy', async () => {
    const refused = async (status: number, detail: unknown) => {
      const s = service(() => ({ status, body: { detail } }));
      return cloudTranscribe('elevenlabs', ramp(1), EL_KEY, { fetch: s.fetch }).then(
        () => {
          throw new Error('not refused');
        },
        (e: unknown) => e as CloudSpeechError,
      );
    };
    const key = await refused(401, {
      type: 'authentication_error',
      code: 'invalid_api_key',
      message: 'The provided API key is invalid.',
    });
    expect([key.reason, key.message]).toEqual([
      'key',
      'ElevenLabs refused the key kept for it: check it, or add another',
    ]);
    // (what it really answers a made-up key with: 400, its code saying so)
    const real = await refused(400, {
      type: 'authentication_error',
      code: 'invalid_api_key',
      message: 'API key is invalid.',
      status: 'invalid_api_key',
      param: 'api_key',
    });
    expect(real.reason).toBe('key');
    const credit = await refused(402, {
      type: 'payment_required',
      code: 'insufficient_credits',
      message: 'Not enough credits.',
    });
    expect([credit.reason, credit.message]).toEqual([
      'credit',
      'The ElevenLabs account is out of credit: add some there, then try again',
    ]);
    const busy = await refused(429, {
      type: 'rate_limit_error',
      code: 'rate_limit_exceeded',
      message: 'Too many requests.',
    });
    expect([busy.reason, busy.message]).toEqual([
      'busy',
      'ElevenLabs is busy (too many requests just now): try again shortly',
    ]);
    const field = await refused(422, [{ loc: ['body', 'model_id'], msg: 'field required', type: 'missing' }]);
    expect([field.reason, field.message]).toEqual(['failed', 'ElevenLabs answered 422']);
  });
});

describe('speech to text by OpenAI', () => {
  it('sends the whole recording to gpt-transcribe with its key, as one stretch, with the words to listen for', async () => {
    const s = service(() => ({ body: { text: ' Add a vocal track. ', languages: [{ code: 'en' }] } }));
    const wav = ramp(4);
    const heard = await cloudTranscribe('openai', wav, OA_KEY, {
      fetch: s.fetch,
      keywords: ['Verse 2', 'pre-chorus', 'bad<word>\nhere', ''],
    });
    expect(s.seen[0]?.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(s.seen[0]?.headers).toEqual({ authorization: `Bearer ${OA_KEY}` });
    expect(s.seen[0]?.fields).toEqual({
      model: 'gpt-transcribe',
      'keywords[]': ['Verse 2', 'pre-chorus', 'bad word  here'],
    });
    expect(s.seen[0]?.file).toEqual(wav);
    expect(heard).toMatchObject({ segments: [{ start: 0, end: 4, text: 'Add a vocal track.' }], timing: 'none' });
  });

  it('asks a stretch at a time when told the stretches, each cut from the recording, keeping their order', async () => {
    const texts = ['Add a vocal track to the second verse with this melody', '', 'then two harmonies'];
    const s = service((_seen, n) => ({ body: { text: texts[n] ?? '' } }));
    const heard = await cloudTranscribe('openai', ramp(10), OA_KEY, {
      fetch: s.fetch,
      stretches: [
        [0, 2.5],
        [3, 3.4],
        [8, 12],
      ],
    });
    expect(s.seen).toHaveLength(3);
    // each piece its own WAV: 2.5 s, 0.4 s, and to the recording's end
    const samples = (f: Uint8Array | null) => (f ? (f.length - 44) / 2 : 0);
    expect(s.seen.map((x) => samples(x.file))).toEqual([2500, 400, 2000]);
    const first = (f: Uint8Array | null) => (f ? Buffer.from(f).readInt16LE(44) : -1);
    expect(s.seen.map((x) => first(x.file))).toEqual([0, 3000, 8000]);
    expect(heard.segments).toEqual([
      { start: 0, end: 2.5, text: 'Add a vocal track to the second verse with this melody' },
      { start: 8, end: 10, text: 'then two harmonies' },
    ]);
  });

  it('says plainly when it refuses: the key, out of credit, too busy, anything else', async () => {
    const refused = async (status: number, error: unknown) => {
      const s = service(() => ({ status, body: { error } }));
      return cloudTranscribe('openai', ramp(1), OA_KEY, { fetch: s.fetch }).then(
        () => {
          throw new Error('not refused');
        },
        (e: unknown) => e as CloudSpeechError,
      );
    };
    expect((await refused(401, { message: 'Incorrect API key provided', code: 'invalid_api_key' })).reason).toBe('key');
    const credit = await refused(429, {
      message: 'You exceeded your current quota',
      type: 'insufficient_quota',
      code: 'insufficient_quota',
    });
    expect([credit.reason, credit.message]).toEqual([
      'credit',
      'The OpenAI account is out of credit: add some there, then try again',
    ]);
    expect((await refused(429, { message: 'Rate limit reached', code: 'rate_limit_exceeded' })).reason).toBe('busy');
    const other = await refused(400, { message: 'Invalid file format.', code: null });
    expect([other.reason, other.message]).toEqual(['failed', 'OpenAI answered 400: Invalid file format.']);
    await expect(
      cloudTranscribe('openai', ramp(1), OA_KEY, {
        fetch: (async () => {
          throw new TypeError('fetch failed');
        }) as unknown as typeof fetch,
      }),
    ).rejects.toThrow('OpenAI couldn’t be reached (fetch failed)');
    const stop = new AbortController();
    stop.abort();
    await expect(
      cloudTranscribe('openai', ramp(1), OA_KEY, {
        signal: stop.signal,
        fetch: (async (_u: string, init: RequestInit) => {
          if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
          return new Response('{}');
        }) as unknown as typeof fetch,
      }),
    ).rejects.toThrow('Stopped');
  });

  it('cuts a stretch from a mono 16-bit WAV as a WAV of its own', () => {
    const piece = Buffer.from(wavSlice(ramp(3), 1.25, 1.5));
    expect(piece.toString('ascii', 0, 4)).toBe('RIFF');
    expect(piece.readUInt32LE(24)).toBe(1000);
    expect(piece.readUInt32LE(40)).toBe(250 * 2);
    expect(piece.readInt16LE(44)).toBe(1250);
    expect(piece.readInt16LE(44 + 249 * 2)).toBe(1499);
    // past the end: up to it; backwards: nothing
    expect((wavSlice(ramp(1), 0.5, 9).length - 44) / 2).toBe(500);
    expect(wavSlice(ramp(1), 0.8, 0.2).length).toBe(44);
  });
});
