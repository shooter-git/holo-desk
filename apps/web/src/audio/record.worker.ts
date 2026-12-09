/// <reference lib="webworker" />
/**
 * Recording off the page's thread: each audio chunk coming from the worklet is immediately
 * interleaved for WAV, folded into incremental waveform peaks, and stored for final channel
 * assembly (directly in SharedArrayBuffer when the audio engine uses shared memory). Stopping
 * wraps the pre-interleaved chunks and a 44-byte RIFF header in a Blob without copying the audio.
 */
import { wavHeader } from '@holo/engine';
import type { Peaks } from './files.ts';

const PEAK_STEP = 256;
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export type RecordIn =
  | { type: 'init'; sr: number; stereo: boolean; shared: boolean }
  | { type: 'push'; left: Float32Array; right: Float32Array | null }
  | { type: 'finish' };

export type RecordOut =
  | { type: 'done'; wav: Blob; channels: Float32Array[]; peaks: Peaks; frames: number; sr: number }
  | { type: 'error'; message: string };

let sr = 48000;
let stereo = false;
let shared = false;
let totalFrames = 0;

let wavChunks: BlobPart[] = [];
let leftChunks: Float32Array[] = [];
let rightChunks: Float32Array[] = [];

let peakMin = new Float32Array(2048);
let peakMax = new Float32Array(2048);
let peakCount = 0;
let bucketPos = 0;
let curLo = 0;
let curHi = 0;

function reset(nextSr: number, nextStereo: boolean, nextShared: boolean): void {
  sr = nextSr;
  stereo = nextStereo;
  shared = nextShared;
  totalFrames = 0;
  wavChunks = [];
  leftChunks = [];
  rightChunks = [];
  peakMin = new Float32Array(2048);
  peakMax = new Float32Array(2048);
  peakCount = 0;
  bucketPos = 0;
  curLo = 0;
  curHi = 0;
}

function growPeaks(): void {
  const nextMin = new Float32Array(peakMin.length * 2);
  const nextMax = new Float32Array(peakMax.length * 2);
  nextMin.set(peakMin);
  nextMax.set(peakMax);
  peakMin = nextMin;
  peakMax = nextMax;
}

function fitLength(src: Float32Array | null, len: number): Float32Array {
  const out = new Float32Array(len);
  if (src) out.set(src.length > len ? src.subarray(0, len) : src);
  return out;
}

function pushChunk(left: Float32Array, right: Float32Array | null): void {
  const len = left.length;
  if (len === 0) return;

  if (stereo) {
    const r = right && right.length === len ? right : fitLength(right, len);
    if (LITTLE_ENDIAN) {
      const interleaved = new Float32Array(len * 2);
      for (let i = 0, p = 0; i < len; i++) {
        interleaved[p++] = left[i] as number;
        interleaved[p++] = r[i] as number;
      }
      wavChunks.push(new Uint8Array(interleaved.buffer));
    } else {
      const bytes = new Uint8Array(len * 8);
      const view = new DataView(bytes.buffer);
      for (let i = 0, p = 0; i < len; i++) {
        view.setFloat32(p, left[i] as number, true);
        p += 4;
        view.setFloat32(p, r[i] as number, true);
        p += 4;
      }
      wavChunks.push(bytes);
    }
    leftChunks.push(left);
    rightChunks.push(r);
    for (let i = 0; i < len; i++) {
      const lv = left[i] as number;
      if (lv < curLo) curLo = lv;
      if (lv > curHi) curHi = lv;
      const rv = r[i] as number;
      if (rv < curLo) curLo = rv;
      if (rv > curHi) curHi = rv;
      if (++bucketPos === PEAK_STEP) {
        if (peakCount === peakMin.length) growPeaks();
        peakMin[peakCount] = curLo;
        peakMax[peakCount] = curHi;
        peakCount++;
        bucketPos = 0;
        curLo = 0;
        curHi = 0;
      }
    }
  } else {
    if (LITTLE_ENDIAN) {
      const isShared = typeof SharedArrayBuffer !== 'undefined' && left.buffer instanceof SharedArrayBuffer;
      const own = isShared ? left.slice() : left;
      wavChunks.push(new Uint8Array(own.buffer as ArrayBuffer, own.byteOffset, own.byteLength));
      leftChunks.push(own);
    } else {
      const bytes = new Uint8Array(len * 4);
      const view = new DataView(bytes.buffer);
      for (let i = 0, p = 0; i < len; i++, p += 4) view.setFloat32(p, left[i] as number, true);
      wavChunks.push(bytes);
      leftChunks.push(left);
    }
    for (let i = 0; i < len; i++) {
      const lv = left[i] as number;
      if (lv < curLo) curLo = lv;
      if (lv > curHi) curHi = lv;
      if (++bucketPos === PEAK_STEP) {
        if (peakCount === peakMin.length) growPeaks();
        peakMin[peakCount] = curLo;
        peakMax[peakCount] = curHi;
        peakCount++;
        bucketPos = 0;
        curLo = 0;
        curHi = 0;
      }
    }
  }
  totalFrames += len;
}

function finishTake(): void {
  if (bucketPos > 0) {
    if (peakCount === peakMin.length) growPeaks();
    peakMin[peakCount] = curLo;
    peakMax[peakCount] = curHi;
    peakCount++;
    bucketPos = 0;
    curLo = 0;
    curHi = 0;
  }
  const min = peakMin.slice(0, peakCount);
  const max = peakMax.slice(0, peakCount);
  const peaks: Peaks = { step: PEAK_STEP, rate: sr, min, max };

  const channelCount = stereo ? 2 : 1;
  const wav = new Blob([wavHeader(totalFrames, channelCount, sr, 'float32'), ...wavChunks], { type: 'audio/wav' });

  const useShared = shared && typeof SharedArrayBuffer !== 'undefined';
  const alloc = (len: number) => (useShared ? new Float32Array(new SharedArrayBuffer(len * 4)) : new Float32Array(len));

  const chL = alloc(totalFrames);
  let off = 0;
  for (const c of leftChunks) {
    chL.set(c, off);
    off += c.length;
  }
  const channels: Float32Array[] = [chL];
  if (stereo) {
    const chR = alloc(totalFrames);
    let rOff = 0;
    for (const c of rightChunks) {
      chR.set(c, rOff);
      rOff += c.length;
    }
    channels.push(chR);
  }

  const frames = totalFrames;
  const rate = sr;
  wavChunks = [];
  leftChunks = [];
  rightChunks = [];

  const transfer: Transferable[] = [min.buffer as ArrayBuffer, max.buffer as ArrayBuffer];
  if (!useShared) {
    for (const c of channels) transfer.push(c.buffer as ArrayBuffer);
  }
  const reply: RecordOut = { type: 'done', wav, channels, peaks, frames, sr: rate };
  (self as unknown as Worker).postMessage(reply, transfer);
}

self.onmessage = (e: MessageEvent<RecordIn>) => {
  try {
    const msg = e.data;
    if (msg.type === 'init') reset(msg.sr, msg.stereo, msg.shared);
    else if (msg.type === 'push') pushChunk(msg.left, msg.right);
    else if (msg.type === 'finish') finishTake();
  } catch (err) {
    const reply: RecordOut = { type: 'error', message: err instanceof Error ? err.message : String(err) };
    (self as unknown as Worker).postMessage(reply);
  }
};
