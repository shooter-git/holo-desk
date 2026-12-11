/**
 * Displays for the plugins that had none, each drawn from the plugin's own arithmetic as it is set (no
 * guess at what it does): Saturation's curve and a tone through it, Space Reverb's tail, Lo-Fi's steps.
 * Drawn in SVG in their window's colors (plugin-look.ts sets them as CSS variables).
 */
import { paramValue } from '@holo/session';
import type { ReactNode } from 'react';

const H = 128;

/** A display's frame: its grid lines across and down, and what's drawn in it. */
function Frame({ width, cols, rows, children }: { width: number; cols: number; rows: number; children: ReactNode }) {
  return (
    <svg width={width} height={H} className="pro-display" aria-hidden="true">
      {Array.from({ length: cols - 1 }, (_, i) => (
        <line
          key={`c${i}`}
          x1={((i + 1) * width) / cols}
          x2={((i + 1) * width) / cols}
          y1={0}
          y2={H}
          className="pd-grid"
        />
      ))}
      {Array.from({ length: rows - 1 }, (_, i) => (
        <line key={`r${i}`} x1={0} x2={width} y1={((i + 1) * H) / rows} y2={((i + 1) * H) / rows} className="pd-grid" />
      ))}
      {children}
    </svg>
  );
}

const path = (pts: [number, number][]) =>
  pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

/**
 * Saturation: its curve (level in across, out up, as its drive bends it and its mix blends it back;
 * before its tone, a filter that bends no curve), and a tone at full level through it beside.
 */
export function SaturationView({ params, width }: { params: Record<string, number>; width: number }) {
  const v = (id: string) => paramValue('saturator', params, id);
  const drive = 10 ** (v('drive') / 20);
  const mix = v('mix') / 100;
  // (as the engine has it: soft clipping, normalized so a quiet signal keeps its level)
  const level = Math.min(1 / Math.tanh(drive), 1 / drive + 0.5);
  const shape = (x: number) => Math.tanh(x * drive) * level * mix + x * (1 - mix);
  const box = H - 16;
  const span = 1.35;
  const cx = (x: number) => 8 + ((x + 1) / 2) * box;
  const cy = (y: number) => 8 + (1 - (y / span + 1) / 2) * box;
  const curve: [number, number][] = [];
  for (let i = 0; i <= 80; i++) {
    const x = -1 + (2 * i) / 80;
    curve.push([cx(x), cy(shape(x))]);
  }
  const waveX = box + 28;
  const waveW = width - waveX - 10;
  const wy = (y: number) => H / 2 - (y / span) * (H / 2 - 8);
  const tone: [number, number][] = [];
  const out: [number, number][] = [];
  for (let i = 0; i <= 160; i++) {
    const x = waveX + (waveW * i) / 160;
    const s = Math.sin((i / 160) * Math.PI * 4);
    tone.push([x, wy(s)]);
    out.push([x, wy(shape(s))]);
  }
  return (
    <Frame width={width} cols={1} rows={4}>
      <rect x={8} y={8} width={box} height={box} className="pd-box" />
      <line x1={cx(-1)} y1={cy(-1)} x2={cx(1)} y2={cy(1)} className="pd-ref" />
      <path d={path(curve)} className="pd-line" />
      <line x1={waveX - 14} x2={waveX - 14} y1={8} y2={H - 8} className="pd-rule" />
      <path d={path(tone)} className="pd-ref" />
      <path d={path(out)} className="pd-line" />
      <text x={14} y={22} className="pd-text">
        Curve
      </text>
      <text x={waveX} y={22} className="pd-text">
        A tone through it
      </text>
    </Frame>
  );
}

/** Space Reverb's tail: nothing for its pre-delay, then down 60 dB over its decay time (its comb's own math). */
export function ReverbTailView({ params, width }: { params: Record<string, number>; width: number }) {
  const v = (id: string) => paramValue('reverb', params, id);
  const pre = v('predelay') / 1000;
  const decay = v('decay');
  const span = Math.max(0.5, (pre + decay) * 1.15);
  const x = (t: number) => 10 + ((width - 20) * t) / span;
  // the level in dB, -60 at the bottom
  const y = (db: number) => 12 + ((H - 26) * -db) / 66;
  const pts: [number, number][] = [
    [x(0), y(-66)],
    [x(pre), y(-66)],
    [x(pre), y(0)],
  ];
  for (let i = 1; i <= 60; i++) {
    const t = pre + (decay * 1.1 * i) / 60;
    pts.push([x(t), y(Math.max(-66, (-60 * (t - pre)) / decay))]);
  }
  const area = `${path(pts)} L${pts.at(-1)?.[0] ?? x(span)} ${y(-66)} Z`;
  const step = span > 4 ? 1 : span > 1.6 ? 0.5 : 0.25;
  const ticks = Array.from({ length: Math.floor(span / step) }, (_, i) => (i + 1) * step);
  return (
    <Frame width={width} cols={1} rows={1}>
      {[-12, -24, -36, -48, -60].map((db) => (
        <line key={db} x1={0} x2={width} y1={y(db)} y2={y(db)} className="pd-grid" />
      ))}
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={0} y2={H - 14} className="pd-grid" />
          <text x={x(t)} y={H - 3} textAnchor="middle" className="pd-text">
            {t}s
          </text>
        </g>
      ))}
      <path d={area} className="pd-fill" />
      <path d={path(pts)} className="pd-line" />
      <line x1={x(pre + decay)} x2={x(pre + decay)} y1={8} y2={H - 14} className="pd-mark" />
      {/* (its words after the mark, or before it where they'd run past the display's edge) */}
      <text
        x={x(pre + decay) + (x(pre + decay) + 100 > width ? -5 : 5)}
        y={20}
        textAnchor={x(pre + decay) + 100 > width ? 'end' : 'start'}
        className="pd-text"
      >
        −60 dB at {decay.toFixed(2)} s
      </text>
    </Frame>
  );
}

/** Lo-Fi's steps: two cycles of a 1 kHz tone at the studio's rate, held at its rate and cut to its bits. */
export function CrushView({ params, width }: { params: Record<string, number>; width: number }) {
  const v = (id: string) => paramValue('lofi', params, id);
  const sr = 44100;
  const levels = 2 ** (v('bits') - 1);
  const rate = Math.min(sr, v('rate'));
  const n = Math.round((2 * sr) / 1000);
  const x = (i: number) => 10 + ((width - 20) * i) / n;
  const y = (s: number) => H / 2 - s * (H / 2 - 12);
  const tone: [number, number][] = [];
  const held: [number, number][] = [];
  let hold = 1;
  let last = 0;
  for (let i = 0; i <= n; i++) {
    const s = 0.9 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    tone.push([x(i), y(s)]);
    // (as the engine holds a sample until its rate's next, then rounds it to its steps)
    hold += rate / sr;
    if (hold >= 1) {
      hold -= 1;
      last = Math.round(s * levels) / levels;
    }
    if (held.length) held.push([x(i), held.at(-1)?.[1] ?? y(last)]);
    held.push([x(i), y(last)]);
  }
  return (
    <Frame width={width} cols={8} rows={4}>
      <path d={path(tone)} className="pd-ref" />
      <path d={path(held)} className="pd-line" />
      <text x={14} y={20} className="pd-text">
        {v('bits')} bit · {(rate / 1000).toFixed(1)} kHz
      </text>
    </Frame>
  );
}
