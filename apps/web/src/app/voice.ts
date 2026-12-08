/**
 * A request spoken into the bar's mic (docs/agent.md, "Voice requests"): recorded here, sent to the host,
 * split there into its words and its melodies (`POST /api/agent/voice`), and given back for the field to
 * show before it's sent: the words where the caret was, `[melody 1]` where each melody was sung, and the
 * take and each melody as files going with the request.
 *
 * The take is the microphone as it comes (no echo cancellation, noise suppression or gain: what's sung is
 * measured), taken through the studio's own audio (one context, as a phone has room for), with its level
 * for the meter. Where the studio's sound plays through HO[LO] Engine, the browser's own recorder takes it.
 */
import { engine } from '../audio/engine.ts';
import { call, upload } from './agent.ts';
import { decode, encodeWav, MAX_RECORDING_MS } from './attach.ts';
import { micError } from './voice-text.ts';

/** A take: one channel, at the rate it was recorded. */
export interface Take {
  samples: Float32Array;
  rate: number;
}

/** A take being recorded. */
export interface Recording {
  /** Stopped: the take, the microphone let go. */
  stop(): Promise<Take>;
  /** Thrown away: the microphone let go, nothing kept. */
  cancel(): void;
  /** Whether its level is known (the studio's audio takes it). */
  metered: boolean;
}

/** A melody sung in the take, as the host found it. */
export interface VoiceMelody {
  index: number;
  /** Its attachment on the host ("Melody 1.wav"): its stretch of the take, with its notes. */
  attachment: string;
  name: string;
  /** Seconds into the take. */
  start: number;
  end: number;
  notes: number;
  lyrics?: string;
}

/** The take split: the words with `[melody k]` in place, each melody, the take's own attachment. */
export interface VoiceSplit {
  text: string;
  melodies: VoiceMelody[];
  take: string;
  engine: string | null;
  /** Why the words weren't written out, when they weren't. */
  wordsError?: string;
  /**
   * How clearly the take was heard (the host's `takeQuality`): `words` says what was heard poorly ("Hard to
   * hear: very quiet and a low rumble. Melody 1: only 5 notes came through."), empty when it was
   * heard clearly. Missing from an older HO[LO].
   */
  quality?: { words: string };
}

/**
 * Record from the microphone (`device`: the input chosen in Settings › Audio) until stopped, thrown away,
 * or two minutes are up (`ended` is then called, for the field to stop it as Stop does). `level` hears
 * each block's peak while it records.
 */
export async function recordVoice(
  level: (peak: number) => void,
  ended: () => void,
  device: string | null = null,
): Promise<Recording> {
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error(micError(null, false));
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // (the input chosen in Settings › Audio, when it's there)
        ...(device ? { deviceId: { ideal: device } } : {}),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch (err) {
    throw new Error(micError(err));
  }
  const release = () => {
    for (const t of stream.getTracks()) t.stop();
  };
  const timer = window.setTimeout(ended, MAX_RECORDING_MS);
  const ctx = engine.ctx;
  // (a phone suspends it while the page is away)
  if (ctx && !engine.remote && ctx.state !== 'running') await ctx.resume().catch(() => undefined);
  if (ctx && !engine.remote && ctx.state === 'running') {
    const source = ctx.createMediaStreamSource(stream);
    // (it plays nothing, but only what's connected to the speakers is sure to be run)
    const node = new AudioWorkletNode(ctx, 'holo-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    const blocks: Float32Array[] = [];
    let last: (() => void) | null = null;
    node.port.onmessage = (e: MessageEvent<{ samples: Float32Array; peak: number; last?: boolean }>) => {
      blocks.push(e.data.samples);
      if (e.data.last) last?.();
      else level(e.data.peak);
    };
    source.connect(node);
    node.connect(ctx.destination);
    const end = () => {
      window.clearTimeout(timer);
      source.disconnect();
      node.disconnect();
      release();
    };
    return {
      metered: true,
      stop: () =>
        new Promise<Take>((done) => {
          last = () => {
            end();
            const samples = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
            let at = 0;
            for (const b of blocks) {
              samples.set(b, at);
              at += b.length;
            }
            done({ samples, rate: ctx.sampleRate });
          };
          node.port.postMessage('stop');
        }),
      cancel: end,
    };
  }
  // HO[LO] Engine plays the studio's sound (or it hasn't started): the browser's own recorder
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  recorder.start(1000);
  return {
    metered: false,
    stop: () =>
      new Promise<Take>((done, fail) => {
        window.clearTimeout(timer);
        recorder.onstop = () => {
          release();
          new Blob(chunks, { type: recorder.mimeType })
            .arrayBuffer()
            .then(decode)
            .then(({ samples, sampleRate }) => done({ samples, rate: sampleRate }), fail);
        };
        if (recorder.state !== 'inactive') recorder.stop();
      }),
    cancel: () => {
      window.clearTimeout(timer);
      recorder.onstop = release;
      if (recorder.state !== 'inactive') recorder.stop();
      else release();
    },
  };
}

/**
 * The take sent to the host and split there: how far it's got said as it goes ("Finding the melodies"),
 * then the words and the melodies. Each melody is a file on the host already, as the take is.
 */
export async function splitVoice(take: Take, project: string, stage: (s: string) => void): Promise<VoiceSplit> {
  stage('Sending the recording');
  const wav = encodeWav(take.samples, take.rate);
  const attachment = await upload(
    {
      blob: new Blob([wav], { type: 'audio/wav' }),
      name: 'Voice request.wav',
      type: 'audio/wav',
      kind: 'audio',
      meta: null,
    },
    project,
  );
  const { id } = await call<{ id: string }>('POST', '/api/agent/voice', { project, attachment });
  for (;;) {
    const r = await call<({ done: false; stage: string } | { done: true }) & Partial<VoiceSplit>>(
      'GET',
      `/api/agent/voice/${encodeURIComponent(id)}`,
    );
    if (r.done) return r as VoiceSplit;
    if (r.stage) stage(r.stage);
  }
}

/** A stretch of the take as a WAV, to hear a melody's chip (0.15 s before it to 0.25 s after, as the host cut it). */
export function takeSlice(take: Take, start: number, end: number): Blob {
  const from = Math.max(0, Math.round((start - 0.15) * take.rate));
  const to = Math.min(take.samples.length, Math.round((end + 0.25) * take.rate));
  return new Blob([encodeWav(take.samples.subarray(from, to), take.rate)], { type: 'audio/wav' });
}

// ---- a take for the terminal (`holo voice --record`) ----

/** A take the terminal asked for: the bar records it, labelled so, and gives it back here. */
export interface TerminalAsk {
  /** It stops by itself after this long (0: at Stop, or after two minutes). */
  seconds: number;
  /** The take, or null when it was thrown away; `error`: why it couldn't be recorded. */
  done: (take: Take | null, error?: string) => void;
}

let terminalAsk: TerminalAsk | null = null;
const askListeners = new Set<() => void>();

/** The terminal's ask waiting for the field, if one is (the field takes it as it records it). */
export function terminalAskNow(): TerminalAsk | null {
  return terminalAsk;
}

/** Hear when the terminal asks (the field, while it shows): what stops hearing it. */
export function onTerminalAsk(listener: () => void): () => void {
  askListeners.add(listener);
  return () => askListeners.delete(listener);
}

/**
 * The terminal asks the studio for a take (the live channel's `voice-record`): the bar opens (`open`) and
 * its field records it; the take comes back when Stop is pressed or `seconds` are up, null when it's
 * thrown away. One asked before and still waiting is given up on.
 */
export function recordForTerminal(seconds: number, open: () => void): Promise<Take | null> {
  terminalAsk?.done(null, 'Another take was asked for');
  return new Promise((resolve, reject) => {
    const ask: TerminalAsk = {
      seconds,
      done: (take, error) => {
        if (terminalAsk === ask) terminalAsk = null;
        if (error) reject(new Error(error));
        else resolve(take);
      },
    };
    terminalAsk = ask;
    open();
    for (const listener of askListeners) listener();
  });
}
