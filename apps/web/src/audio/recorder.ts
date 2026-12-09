/**
 * Streams recorded audio chunks to a dedicated worker so WAV interleaving, incremental waveform
 * peaks, and contiguous channel assembly never touch the UI thread. Falls back in-process when
 * Web Workers aren't available (e.g. Node/Vitest).
 */
import { wavHeader } from '@holo/engine';
import { PEAK_STEP, type Peaks } from './files.ts';
import type { RecordOut } from './record.worker.ts';
import RecordWorker from './record.worker.ts?worker';

export interface FinishedTake {
  wav: Blob;
  channels: Float32Array[];
  peaks: Peaks;
  frames: number;
  sr: number;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function fitLength(src: Float32Array | null, len: number): Float32Array {
  const out = new Float32Array(len);
  if (src) out.set(src.length > len ? src.subarray(0, len) : src);
  return out;
}

function isTransferable(arr: Float32Array): boolean {
  return (
    !(typeof SharedArrayBuffer !== 'undefined' && arr.buffer instanceof SharedArrayBuffer) &&
    arr.byteOffset === 0 &&
    arr.byteLength === arr.buffer.byteLength
  );
}

/** In-process mirror of record.worker.ts for environments without Web Workers. */
class LocalAccumulator {
  private readonly sr: number;
  private readonly stereo: boolean;
  private readonly shared: boolean;
  private totalFrames = 0;
  private wavChunks: BlobPart[] = [];
  private leftChunks: Float32Array[] = [];
  private rightChunks: Float32Array[] = [];
  private peakMin = new Float32Array(2048);
  private peakMax = new Float32Array(2048);
  private peakCount = 0;
  private bucketPos = 0;
  private curLo = 0;
  private curHi = 0;

  constructor(sr: number, stereo: boolean, shared: boolean) {
    this.sr = sr;
    this.stereo = stereo;
    this.shared = shared;
  }

  private growPeaks(): void {
    const nextMin = new Float32Array(this.peakMin.length * 2);
    const nextMax = new Float32Array(this.peakMax.length * 2);
    nextMin.set(this.peakMin);
    nextMax.set(this.peakMax);
    this.peakMin = nextMin;
    this.peakMax = nextMax;
  }

  push(left: Float32Array, right: Float32Array | null): void {
    const len = left.length;
    if (len === 0) return;
    if (this.stereo) {
      const r = right && right.length === len ? right : fitLength(right, len);
      if (LITTLE_ENDIAN) {
        const interleaved = new Float32Array(len * 2);
        for (let i = 0, p = 0; i < len; i++) {
          interleaved[p++] = left[i] as number;
          interleaved[p++] = r[i] as number;
        }
        this.wavChunks.push(new Uint8Array(interleaved.buffer));
      } else {
        const bytes = new Uint8Array(len * 8);
        const view = new DataView(bytes.buffer);
        for (let i = 0, p = 0; i < len; i++) {
          view.setFloat32(p, left[i] as number, true);
          p += 4;
          view.setFloat32(p, r[i] as number, true);
          p += 4;
        }
        this.wavChunks.push(bytes);
      }
      this.leftChunks.push(left);
      this.rightChunks.push(r);
      for (let i = 0; i < len; i++) {
        const lv = left[i] as number;
        if (lv < this.curLo) this.curLo = lv;
        if (lv > this.curHi) this.curHi = lv;
        const rv = r[i] as number;
        if (rv < this.curLo) this.curLo = rv;
        if (rv > this.curHi) this.curHi = rv;
        if (++this.bucketPos === PEAK_STEP) {
          if (this.peakCount === this.peakMin.length) this.growPeaks();
          this.peakMin[this.peakCount] = this.curLo;
          this.peakMax[this.peakCount] = this.curHi;
          this.peakCount++;
          this.bucketPos = 0;
          this.curLo = 0;
          this.curHi = 0;
        }
      }
    } else {
      if (LITTLE_ENDIAN) {
        const isShared = typeof SharedArrayBuffer !== 'undefined' && left.buffer instanceof SharedArrayBuffer;
        const own = isShared ? left.slice() : left;
        this.wavChunks.push(new Uint8Array(own.buffer as ArrayBuffer, own.byteOffset, own.byteLength));
        this.leftChunks.push(own);
      } else {
        const bytes = new Uint8Array(len * 4);
        const view = new DataView(bytes.buffer);
        for (let i = 0, p = 0; i < len; i++, p += 4) view.setFloat32(p, left[i] as number, true);
        this.wavChunks.push(bytes);
        this.leftChunks.push(left);
      }
      for (let i = 0; i < len; i++) {
        const lv = left[i] as number;
        if (lv < this.curLo) this.curLo = lv;
        if (lv > this.curHi) this.curHi = lv;
        if (++this.bucketPos === PEAK_STEP) {
          if (this.peakCount === this.peakMin.length) this.growPeaks();
          this.peakMin[this.peakCount] = this.curLo;
          this.peakMax[this.peakCount] = this.curHi;
          this.peakCount++;
          this.bucketPos = 0;
          this.curLo = 0;
          this.curHi = 0;
        }
      }
    }
    this.totalFrames += len;
  }

  finish(): FinishedTake {
    if (this.bucketPos > 0) {
      if (this.peakCount === this.peakMin.length) this.growPeaks();
      this.peakMin[this.peakCount] = this.curLo;
      this.peakMax[this.peakCount] = this.curHi;
      this.peakCount++;
      this.bucketPos = 0;
      this.curLo = 0;
      this.curHi = 0;
    }
    const min = this.peakMin.slice(0, this.peakCount);
    const max = this.peakMax.slice(0, this.peakCount);
    const peaks: Peaks = { step: PEAK_STEP, rate: this.sr, min, max };
    const wav = new Blob([wavHeader(this.totalFrames, this.stereo ? 2 : 1, this.sr, 'float32'), ...this.wavChunks], {
      type: 'audio/wav',
    });

    const useShared = this.shared && typeof SharedArrayBuffer !== 'undefined';
    const alloc = (len: number) =>
      useShared ? new Float32Array(new SharedArrayBuffer(len * 4)) : new Float32Array(len);
    const chL = alloc(this.totalFrames);
    let off = 0;
    for (const c of this.leftChunks) {
      chL.set(c, off);
      off += c.length;
    }
    const channels: Float32Array[] = [chL];
    if (this.stereo) {
      const chR = alloc(this.totalFrames);
      let rOff = 0;
      for (const c of this.rightChunks) {
        chR.set(c, rOff);
        rOff += c.length;
      }
      channels.push(chR);
    }

    const frames = this.totalFrames;
    this.clear();
    return { wav, channels, peaks, frames, sr: this.sr };
  }

  clear(): void {
    this.wavChunks = [];
    this.leftChunks = [];
    this.rightChunks = [];
  }
}

export class TakeRecorder {
  private readonly stereo: boolean;
  private worker: Worker | null = null;
  private local: LocalAccumulator | null = null;
  private disposed = false;
  private finished = false;
  private finishPromise: Promise<FinishedTake> | null = null;
  private resolveFinish: ((take: FinishedTake) => void) | null = null;
  private rejectFinish: ((err: Error) => void) | null = null;

  constructor(sr: number, stereo: boolean, shared: boolean) {
    this.stereo = stereo;
    if (typeof Worker !== 'undefined') {
      const w = new RecordWorker();
      w.onmessage = (e: MessageEvent<RecordOut>) => {
        const msg = e.data;
        if (msg.type === 'done') {
          const resolve = this.resolveFinish;
          this.resolveFinish = null;
          this.rejectFinish = null;
          this.terminateWorker();
          resolve?.({
            wav: msg.wav,
            channels: msg.channels,
            peaks: msg.peaks,
            frames: msg.frames,
            sr: msg.sr,
          });
        } else if (msg.type === 'error') {
          const reject = this.rejectFinish;
          this.resolveFinish = null;
          this.rejectFinish = null;
          this.terminateWorker();
          reject?.(new Error(msg.message));
        }
      };
      w.onerror = (e: ErrorEvent) => {
        const reject = this.rejectFinish;
        this.resolveFinish = null;
        this.rejectFinish = null;
        this.terminateWorker();
        reject?.(new Error(e.message || 'Record worker failed'));
      };
      w.postMessage({ type: 'init', sr, stereo, shared });
      this.worker = w;
    } else {
      this.local = new LocalAccumulator(sr, stereo, shared);
    }
  }

  push(left: Float32Array, right: Float32Array | null): void {
    if (this.disposed || this.finished) return;
    if (this.worker) {
      const r = this.stereo ? right : null;
      const transfer: Transferable[] = [];
      if (isTransferable(left)) transfer.push(left.buffer as ArrayBuffer);
      if (r && isTransferable(r) && r.buffer !== left.buffer) transfer.push(r.buffer as ArrayBuffer);
      this.worker.postMessage({ type: 'push', left, right: r }, transfer);
    } else {
      this.local?.push(left, right);
    }
  }

  finish(): Promise<FinishedTake> {
    if (this.finishPromise) return this.finishPromise;
    if (this.disposed) return Promise.reject(new Error('Recorder was disposed'));
    this.finished = true;
    if (this.worker) {
      this.finishPromise = new Promise<FinishedTake>((resolve, reject) => {
        this.resolveFinish = resolve;
        this.rejectFinish = reject;
        this.worker?.postMessage({ type: 'finish' });
      });
      return this.finishPromise;
    }
    const result = this.local?.finish();
    this.local = null;
    if (!result) return Promise.reject(new Error('Recorder was disposed'));
    this.finishPromise = Promise.resolve(result);
    return this.finishPromise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.terminateWorker();
    this.local?.clear();
    this.local = null;
    const reject = this.rejectFinish;
    this.resolveFinish = null;
    this.rejectFinish = null;
    reject?.(new Error('Recorder was disposed'));
  }

  private terminateWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
