/**
 * A recording's words written out on this computer (docs/agent.md, "Speech to text"): the program set up by
 * install.ts, run once per recording and gone when it's done (nothing is held between requests).
 *
 * It's sherpa-onnx's `sherpa-onnx-vad-with-offline-asr`: Silero VAD finds each stretch of speech (singing
 * and humming are left out), and Parakeet writes out its words. It reads a mono WAV (16-bit or float: an
 * attachment is made one first, `engineWav`), and prints a line for each stretch:
 *
 *   0.358 -- 4.108: Ask not what your country can do for you.
 *
 * Run at the lowest priority, on at most four threads (one fewer than the computer has), so the studio and
 * its renders keep their share; stopped after a time that grows with the recording.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { availableParallelism, setPriority } from 'node:os';
import { SpeechError, type SpeechFiles } from './install.ts';
import type { Heard, SpokenSegment } from './types.ts';

/** What a stretch's line looks like. */
const LINE = /^\s*(\d+(?:\.\d+)?)\s+--\s+(\d+(?:\.\d+)?):\s?(.*)$/;

/** The stretches the program printed, in order (anything else it printed left out). */
export function segmentsOf(out: string): SpokenSegment[] {
  const segments: SpokenSegment[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (!m) continue;
    const text = (m[3] ?? '').trim();
    if (!text) continue;
    segments.push({ start: Number(m[1]), end: Number(m[2]), text });
  }
  return segments;
}

/** The threads it runs on: one fewer than the computer has, at most four, at least one. */
export const speechThreads = (cores = availableParallelism()): number => Math.max(1, Math.min(4, cores - 1));

/** How long it's given (ms): a minute to load and start, and then the recording's length again. */
export const speechTimeout = (seconds: number): number => Math.min(10 * 60_000, 60_000 + Math.max(0, seconds) * 1000);

export interface TranscribeOptions {
  /** How long the recording is (s), for its time limit. */
  seconds?: number;
  threads?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** How the program is started (tests stand in for it). */
  spawn?: (command: string, args: string[]) => ChildProcess;
}

/** The program's arguments for a recording (its model's files, the voice detector, the threads). */
export function speechArgs(files: SpeechFiles, wav: string, threads: number): string[] {
  const m = files.model;
  return [
    '--print-args=false',
    `--silero-vad-model=${m['silero_vad.onnx']}`,
    `--tokens=${m['tokens.txt']}`,
    `--encoder=${m['encoder.int8.onnx']}`,
    `--decoder=${m['decoder.int8.onnx']}`,
    `--joiner=${m['joiner.int8.onnx']}`,
    '--model-type=nemo_transducer',
    `--num-threads=${threads}`,
    wav,
  ];
}

/** The words in a mono WAV (`wav`, a file on this computer), with where each stretch of speech is. */
export function transcribe(files: SpeechFiles, wav: string, o: TranscribeOptions = {}): Promise<Heard> {
  const started = Date.now();
  const threads = o.threads ?? speechThreads();
  const timeoutMs = o.timeoutMs ?? speechTimeout(o.seconds ?? 120);
  const start =
    o.spawn ??
    ((command: string, args: string[]) =>
      spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new SpeechError('Stopped', 'failed'));
    let child: ChildProcess;
    try {
      child = start(files.program, speechArgs(files, wav, threads));
    } catch (err) {
      return reject(
        new SpeechError(`The speech engine couldn’t start (${err instanceof Error ? err.message : err})`, 'broken'),
      );
    }
    // (the lowest priority there is: on Windows, below normal)
    try {
      if (child.pid) setPriority(child.pid, 19);
    } catch {
      // not allowed here: it runs at the runner's own priority
    }
    let out = '';
    const tail: string[] = [];
    let ended: 'time' | 'stopped' | null = null;
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        tail.push(line.trim());
        if (tail.length > 12) tail.shift();
      }
    });
    const stop = (why: 'time' | 'stopped') => {
      ended = why;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('time'), timeoutMs);
    const onAbort = () => stop('stopped');
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (err) => {
      finish();
      reject(new SpeechError(`The speech engine couldn’t start (${err.message})`, 'broken'));
    });
    child.on('close', (code) => {
      finish();
      if (ended === 'time')
        return reject(
          new SpeechError(`Writing out the words took longer than ${Math.round(timeoutMs / 1000)} s`, 'failed'),
        );
      if (ended === 'stopped') return reject(new SpeechError('Stopped', 'failed'));
      // (it says it can't read a file on its error stream, and still ends well)
      const unread = tail.find((l) => /^Failed to read/.test(l));
      if (unread) return reject(new SpeechError('The speech engine couldn’t read the recording', 'failed'));
      if (code !== 0)
        return reject(
          new SpeechError(
            `The speech engine stopped (exit ${code}): ${tail.slice(-3).join(' ') || 'it said nothing'}`,
            'failed',
          ),
        );
      resolve({ segments: segmentsOf(out), timing: 'stretches', ms: Date.now() - started });
    });
  });
}
