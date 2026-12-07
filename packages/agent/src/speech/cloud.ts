/**
 * A recording's words written out by a service on the user's own API key, in place of HO[LO]'s own engine
 * (docs/agent.md, "Speech to text"). Called from the runner (or `holo speech words --via`), with the key
 * read from the keys file on this computer: the key goes to the service and nowhere else.
 *
 * - **ElevenLabs** (`scribe_v3`, `POST /v1/speech-to-text`): a time for every word, and sounds that
 *   aren't speech marked as such ("(humming)"). Its words are gathered into stretches at pauses.
 * - **OpenAI** (`gpt-transcribe`, `POST /v1/audio/transcriptions`): the words only, with no times. So that
 *   a recording's words and its melodies stay in order, each stretch asked for (`stretches`) is cut from
 *   the recording and sent on its own; with none asked for, the whole recording is one stretch.
 *
 * Both take the mono 16-bit WAV the engine takes (`engineWav`). Their refusals are said in plain words: a
 * key refused, an account out of credit, a service that's busy.
 */
import { PINS } from './pins.ts';
import type { Heard, SpokenSegment, SpokenWord } from './types.ts';

/** The services a key can be kept for. */
export const SPEECH_SERVICES = ['openai', 'elevenlabs'] as const;
export type SpeechService = (typeof SPEECH_SERVICES)[number];

export const SERVICE_NAMES: Record<SpeechService, string> = { openai: 'OpenAI', elevenlabs: 'ElevenLabs' };
/** The model each is asked for. */
export const SERVICE_MODELS: Record<SpeechService, string> = { openai: 'gpt-transcribe', elevenlabs: 'scribe_v3' };

const URLS: Record<SpeechService, string> = {
  openai: 'https://api.openai.com/v1/audio/transcriptions',
  elevenlabs: 'https://api.elevenlabs.io/v1/speech-to-text',
};

/** The most OpenAI takes in one request (bytes). */
const OPENAI_MAX = 25 * 1024 * 1024;
/** A pause between words this long (s) starts another stretch. */
const PAUSE = 0.8;
/** How long one request may take (ms). */
const REQUEST_MS = 120_000;

/** Something a service refused or failed at, said so it can be put right. */
export class CloudSpeechError extends Error {
  readonly reason: 'key' | 'credit' | 'busy' | 'too-big' | 'failed';
  constructor(message: string, reason: CloudSpeechError['reason']) {
    super(message);
    this.reason = reason;
  }
}

export interface CloudOptions {
  /** Stretches of the recording to write out each on its own, [start, end] in seconds (OpenAI). */
  stretches?: readonly (readonly [number, number])[];
  /** Words it may hear (section names, instruments, the song's title): OpenAI's `keywords[]`. */
  keywords?: readonly string[];
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

/** A WAV's samples: its rate, and where its 16-bit samples start and how many. */
function pcmOf(wav: Uint8Array): { rate: number; at: number; frames: number } {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (i: number) => String.fromCharCode(wav[i] ?? 0, wav[i + 1] ?? 0, wav[i + 2] ?? 0, wav[i + 3] ?? 0);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new CloudSpeechError('That isn’t a WAV', 'failed');
  let i = 12;
  let rate = 0;
  while (i + 8 <= wav.length) {
    const size = v.getUint32(i + 4, true);
    if (tag(i) === 'fmt ') {
      if (v.getUint16(i + 10, true) !== 1 || v.getUint16(i + 22, true) !== 16)
        throw new CloudSpeechError('The recording isn’t mono 16-bit', 'failed');
      rate = v.getUint32(i + 12, true);
    }
    if (tag(i) === 'data') return { rate, at: i + 8, frames: Math.floor(Math.min(size, wav.length - i - 8) / 2) };
    i += 8 + size + (size & 1);
  }
  throw new CloudSpeechError('The recording has no samples', 'failed');
}

/** A stretch of a mono 16-bit WAV, [from, to) seconds, as a WAV of its own. */
export function wavSlice(wav: Uint8Array, from: number, to: number): Uint8Array {
  const { rate, at, frames } = pcmOf(wav);
  const a = Math.max(0, Math.min(frames, Math.floor(from * rate)));
  const b = Math.max(a, Math.min(frames, Math.ceil(to * rate)));
  const bytes = (b - a) * 2;
  const out = new Uint8Array(44 + bytes);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  v.setUint32(4, 36 + bytes, true);
  out.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36);
  v.setUint32(40, bytes, true);
  out.set(wav.subarray(at + a * 2, at + b * 2), 44);
  return out;
}

/** What a service said when it refused, in its own words where it gave them. */
async function refusal(service: SpeechService, res: Response): Promise<CloudSpeechError> {
  const name = SERVICE_NAMES[service];
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // not JSON: the status says it
  }
  // OpenAI: {error: {message, type, code}}; ElevenLabs: {detail: {code, message}} (or a list, for a bad field)
  const error = (body.error ?? {}) as Record<string, unknown>;
  const detail = (Array.isArray(body.detail) ? {} : (body.detail ?? {})) as Record<string, unknown>;
  const code = String(error.code ?? detail.code ?? '');
  const said = String(error.message ?? detail.message ?? '').slice(0, 300);
  if (res.status === 401 || code === 'invalid_api_key')
    return new CloudSpeechError(`${name} refused the key kept for it: check it, or add another`, 'key');
  if (res.status === 402 || code === 'insufficient_quota' || code === 'insufficient_credits')
    return new CloudSpeechError(`The ${name} account is out of credit: add some there, then try again`, 'credit');
  if (res.status === 429)
    return new CloudSpeechError(`${name} is busy (too many requests just now): try again shortly`, 'busy');
  if (res.status === 413) return new CloudSpeechError(`The recording is too long for ${name}`, 'too-big');
  return new CloudSpeechError(`${name} answered ${res.status}${said ? `: ${said}` : ''}`, 'failed');
}

/** One request, its time limit and the caller's stop both ending it. */
async function ask(service: SpeechService, key: string, form: FormData, o: CloudOptions): Promise<unknown> {
  const time = AbortSignal.timeout(REQUEST_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, time]) : time;
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(URLS[service], {
      method: 'POST',
      headers: service === 'openai' ? { authorization: `Bearer ${key}` } : { 'xi-api-key': key },
      body: form,
      signal,
    });
  } catch (err) {
    if (o.signal?.aborted) throw new CloudSpeechError('Stopped', 'failed');
    if (time.aborted) throw new CloudSpeechError(`${SERVICE_NAMES[service]} didn’t answer within 2 minutes`, 'failed');
    throw new CloudSpeechError(
      `${SERVICE_NAMES[service]} couldn’t be reached (${err instanceof Error ? err.message : err})`,
      'failed',
    );
  }
  if (!res.ok) throw await refusal(service, res);
  return res.json();
}

const fileOf = (wav: Uint8Array) => new Blob([new Uint8Array(wav)], { type: 'audio/wav' });

/** ElevenLabs' words, as it answers them. */
interface ScribeWord {
  text?: unknown;
  type?: unknown;
  start?: unknown;
  end?: unknown;
}

/** ElevenLabs' answer: its words (and sounds) gathered into stretches at pauses and at each sound. */
export function scribeHeard(answer: unknown): Omit<Heard, 'ms'> {
  const list = Array.isArray((answer as { words?: unknown })?.words) ? (answer as { words: ScribeWord[] }).words : [];
  const words: SpokenWord[] = [];
  const sounds: SpokenWord[] = [];
  const segments: SpokenSegment[] = [];
  let open: { start: number; end: number; text: string } | null = null;
  const close = () => {
    if (open?.text.trim()) segments.push({ start: open.start, end: open.end, text: open.text.trim() });
    open = null;
  };
  for (const w of list) {
    const text = typeof w.text === 'string' ? w.text : '';
    const start = typeof w.start === 'number' ? w.start : null;
    const end = typeof w.end === 'number' ? w.end : start;
    if (w.type === 'spacing') {
      if (open) open.text += text;
      continue;
    }
    if (start === null || end === null) continue;
    if (w.type === 'audio_event') {
      close();
      sounds.push({ start, end, text });
      continue;
    }
    if (w.type !== 'word') continue;
    words.push({ start, end, text });
    if (open && start - open.end >= PAUSE) close();
    if (!open) open = { start, end, text };
    else {
      open.end = end;
      open.text += text;
    }
  }
  close();
  return { segments, words, sounds, timing: 'words' };
}

/** A recording's words, by a service on the key kept for it. `wav` is a mono 16-bit WAV. */
export async function cloudTranscribe(
  service: SpeechService,
  wav: Uint8Array,
  key: string,
  o: CloudOptions = {},
): Promise<Heard> {
  const started = Date.now();
  if (service === 'elevenlabs') {
    const form = new FormData();
    form.set('model_id', SERVICE_MODELS.elevenlabs);
    form.set('timestamps_granularity', 'word');
    form.set('tag_audio_events', 'true');
    form.set('file', fileOf(wav), 'take.wav');
    const answer = await ask('elevenlabs', key, form, o);
    return { ...scribeHeard(answer), ms: Date.now() - started };
  }
  // OpenAI: each stretch on its own, so the order of words and melodies holds without times
  const { rate, frames } = pcmOf(wav);
  const seconds = frames / rate;
  const stretches = o.stretches?.length ? o.stretches : [[0, seconds] as const];
  const segments: SpokenSegment[] = [];
  for (const [from, to] of stretches) {
    const piece = stretches.length === 1 && from <= 0 && to >= seconds ? wav : wavSlice(wav, from, to);
    if (piece.length > OPENAI_MAX)
      throw new CloudSpeechError('A stretch of the recording is too long for OpenAI (25 MB at most)', 'too-big');
    const form = new FormData();
    form.set('model', SERVICE_MODELS.openai);
    for (const k of (o.keywords ?? []).slice(0, 100)) {
      const word = k.replace(/[<>\r\n]/g, ' ').trim();
      if (word) form.append('keywords[]', word);
    }
    form.set('file', fileOf(piece), 'take.wav');
    const answer = (await ask('openai', key, form, o)) as { text?: unknown };
    const text = typeof answer.text === 'string' ? answer.text.trim() : '';
    if (text) segments.push({ start: from, end: Math.min(to, seconds), text });
  }
  return { segments, timing: 'none', ms: Date.now() - started };
}

/** (The pins' model and the services' models, said together where a choice is shown.) */
export const engineName = (via: 'host' | SpeechService): string =>
  via === 'host' ? `${PINS.model.name} on HO[LO]’s computer` : `${SERVICE_NAMES[via]} (${SERVICE_MODELS[via]})`;
