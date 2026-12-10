/**
 * Audio regions on screen and under the pointer: their waveforms drawn as the song plays them
 * (offset, stretch, gain, fades). The arithmetic of trimming, stretching and fading them is
 * @holo/session's (audio-region.ts), shared by the tracks area, the Audio Editor and the agent.
 */
import { type AudioClip, PPQ, type Project, type Region, secondsToTick, tickToSeconds } from '@holo/session';
import { engine } from '../audio/engine.ts';
import { audioFiles, type Peaks } from '../audio/files.ts';

export { fadeTo, fileSpan, setStretch, trimEnd, trimStart } from '@holo/session';

export interface WaveView {
  tickToX(tick: number): number;
  xToTick(x: number): number;
}

export interface WaveStyle {
  /** The ticks to draw: the region's own, or wider to show the rest of the recording. */
  from: number;
  to: number;
  y: number;
  h: number;
  color: string;
  /** Inside the region the gain and fades shape it; outside it's drawn as recorded. */
  shaped: boolean;
  canvasWidth: number;
}

interface MipLevel {
  min: Float32Array;
  max: Float32Array;
}

interface PeakMips {
  /** Level 0 is base peaks (1x); coarser levels aggregate 16x blocks (16x, 256x, 4096x). */
  levels: MipLevel[];
}

const MIP_SHIFT = 4;
const MIP_BLOCK = 1 << MIP_SHIFT;
const MIP_MASK = MIP_BLOCK - 1;
const MAX_MIP_LEVELS = 4;

const peakMipsCache = new WeakMap<Peaks, PeakMips>();

function buildMipLevel(prev: MipLevel): MipLevel {
  const count = prev.min.length >> MIP_SHIFT;
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  const pMin = prev.min;
  const pMax = prev.max;
  for (let k = 0; k < count; k++) {
    const base = k << MIP_SHIFT;
    let lo = pMin[base] as number;
    let hi = pMax[base] as number;
    const end = base + MIP_BLOCK;
    for (let i = base + 1; i < end; i++) {
      const a = pMin[i] as number;
      const b = pMax[i] as number;
      if (a < lo) lo = a;
      if (b > hi) hi = b;
    }
    min[k] = lo;
    max[k] = hi;
  }
  return { min, max };
}

function getPeakMips(peaks: Peaks): PeakMips {
  let mips = peakMipsCache.get(peaks);
  if (mips) return mips;
  const levels: MipLevel[] = [{ min: peaks.min, max: peaks.max }];
  let cur = levels[0] as MipLevel;
  while (levels.length < MAX_MIP_LEVELS && cur.min.length >= MIP_BLOCK) {
    cur = buildMipLevel(cur);
    levels.push(cur);
  }
  mips = { levels };
  peakMipsCache.set(peaks, mips);
  return mips;
}

function queryMips(mips: PeakMips, start: number, end: number, out: [number, number]): [number, number] {
  const baseLen = (mips.levels[0] as MipLevel).min.length;
  let a = start < 0 ? 0 : start;
  let b = end > baseLen ? baseLen : end;
  let lo = 0;
  let hi = 0;
  if (a < b) {
    const levels = mips.levels;
    const lastLevel = levels.length - 1;
    for (let lvl = 0; lvl <= lastLevel; lvl++) {
      const { min, max } = levels[lvl] as MipLevel;
      if (lvl < lastLevel) {
        const a1 = (a + MIP_MASK) & ~MIP_MASK;
        const b1 = b & ~MIP_MASK;
        if (a1 < b1) {
          for (let i = a; i < a1; i++) {
            const vLo = min[i] as number;
            const vHi = max[i] as number;
            if (vLo < lo) lo = vLo;
            if (vHi > hi) hi = vHi;
          }
          for (let i = b1; i < b; i++) {
            const vLo = min[i] as number;
            const vHi = max[i] as number;
            if (vLo < lo) lo = vLo;
            if (vHi > hi) hi = vHi;
          }
          a = a1 >> MIP_SHIFT;
          b = b1 >> MIP_SHIFT;
          continue;
        }
      }
      for (let i = a; i < b; i++) {
        const vLo = min[i] as number;
        const vHi = max[i] as number;
        if (vLo < lo) lo = vLo;
        if (vHi > hi) hi = vHi;
      }
      break;
    }
  }
  out[0] = lo;
  out[1] = hi;
  return out;
}

/** Exact min/max across base peak indices `[start, end)`, accelerated by cached 16x/256x/4096x mipmaps. */
export function peakMinMax(peaks: Peaks, start: number, end: number, out: [number, number] = [0, 0]): [number, number] {
  return queryMips(getPeakMips(peaks), start, end, out);
}

const seconds = (project: Project, from: number, to: number) =>
  tickToSeconds(project.tempo, to) - tickToSeconds(project.tempo, from);

/** Draws a clip's waveform; false while its peaks are still on their way. */
export function drawClipWave(
  ctx: CanvasRenderingContext2D,
  project: Project,
  region: Pick<Region, 'start' | 'length'>,
  clip: AudioClip,
  view: WaveView,
  style: WaveStyle,
): boolean {
  const peaks = audioFiles.peaks.get(clip.file);
  if (!peaks) {
    audioFiles.know(project.files ?? []);
    audioFiles.ensurePeaks(project.id, clip.file, engine.ctx ?? undefined);
    return false;
  }
  const mips = getPeakMips(peaks);
  const mm: [number, number] = [0, 0];
  const tempo = project.tempo;
  const s0 = tickToSeconds(tempo, region.start);
  const total = seconds(project, region.start, region.start + region.length);
  const mid = style.y + style.h / 2;
  const half = Math.max(1, style.h / 2 - 2);
  const gain = style.shaped ? Math.min(4, 10 ** (clip.gain / 20)) : 1;
  const perPeak = peaks.rate / peaks.step;
  const from = Math.max(0, Math.floor(view.tickToX(style.from)));
  const to = Math.min(style.canvasWidth, Math.ceil(view.tickToX(style.to)));
  // one tempo: seconds are a straight line of ticks, so skip the tempo-map walk per pixel
  const single = tempo.length === 1 ? 60 / ((tempo[0]?.bpm ?? 120) * PPQ) : 0;
  const at = (px: number) => {
    const tick = Math.max(0, view.xToTick(px));
    return (single ? tick * single : tickToSeconds(tempo, tick)) - s0;
  };
  ctx.fillStyle = style.color;
  ctx.beginPath();
  let drawn = false;
  let sa = at(from);
  for (let px = from; px < to; px++) {
    const sb = at(px + 1);
    const i0 = Math.floor((clip.offset + sa / clip.stretch) * perPeak);
    const i1 = Math.max(i0 + 1, Math.ceil((clip.offset + sb / clip.stretch) * perPeak));
    if (i0 >= peaks.min.length) break;
    if (i1 > 0) {
      queryMips(mips, i0, i1, mm);
      const lo = mm[0];
      const hi = mm[1];
      let g = gain;
      if (style.shaped) {
        if (clip.fadeIn > 0 && sa < clip.fadeIn) g *= Math.max(0, sa) / clip.fadeIn;
        if (clip.fadeOut > 0 && total - sa < clip.fadeOut) g *= Math.max(0, total - sa) / clip.fadeOut;
      }
      const top = mid - Math.min(1, hi * g) * half;
      const bottom = mid - Math.max(-1, lo * g) * half;
      ctx.rect(px, top, 1, Math.max(1, bottom - top));
      drawn = true;
    }
    sa = sb;
  }
  if (drawn) ctx.fill();
  return true;
}

/** The fades' shaded corners and lines over a region drawn from x to x + w. */
export function drawFades(
  ctx: CanvasRenderingContext2D,
  project: Project,
  region: Pick<Region, 'start' | 'length'>,
  clip: AudioClip,
  view: WaveView,
  y: number,
  h: number,
): void {
  const x0 = view.tickToX(region.start);
  const x1 = view.tickToX(region.start + region.length);
  const total = seconds(project, region.start, region.start + region.length);
  const s0 = tickToSeconds(project.tempo, region.start);
  const at = (sec: number) => view.tickToX(secondsToTick(project.tempo, s0 + sec));
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.fillStyle = 'rgba(8,10,13,0.45)';
  ctx.lineWidth = 1;
  const corner = (xa: number, ya: number, xb: number, yb: number, xc: number, yc: number) => {
    ctx.beginPath();
    ctx.moveTo(xa, ya);
    ctx.lineTo(xb, yb);
    ctx.lineTo(xc, yc);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(xa, ya);
    ctx.lineTo(xb, yb);
    ctx.stroke();
  };
  if (clip.fadeIn > 0) corner(x0, y + h, at(clip.fadeIn), y, x0, y);
  if (clip.fadeOut > 0) corner(x1, y + h, at(total - clip.fadeOut), y, x1, y);
}
