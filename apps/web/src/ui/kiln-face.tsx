/**
 * Kiln's face: a faceplate whose material changes with the style (cream enamel and brass for Tape,
 * brushed blue-grey steel for Console, hammertone slate for Preamp, smoked amber glass for Triode,
 * black anodized metal for Pentode), and in it a furnace window: the sound going in drawn as a faint
 * line, what the curve makes of it as a glowing one that visibly bends and flattens as Drive rises,
 * hotter in color the harder it's hit. Beside it, the curve itself.
 *
 * What it costs: nothing on the audio thread (the engine only copies a captured wave into its scope).
 * The plate and the window's frame are drawn once per style and size and kept; the wave is drawn when
 * the settings change, and while playing only when a new capture has come in, at most 30 times a
 * second, only while the window is open and in sight (useFrame pauses with it).
 */
import { KILN_SCOPE_WAVE, KILN_STYLE_DEFS, KILN_STYLES, KILN_WAVE, kilnCurve, kilnWave } from '@holo/engine';
import { paramValue } from '@holo/session';
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import type { FaceProps } from './pro-faces.tsx';
import '../styles/kiln.css';

/** Each style's material: the plate, its lettering, its trim, and the glow the window has. */
interface Material {
  plate: string;
  ink: string;
  trim: string;
  /** The furnace's inside, cold. */
  well: string;
  /** What the wave is drawn in at no heat ("r,g,b"), and white-hot. */
  ember: [number, number, number];
  /** A short line under the style's name. */
  line: string;
}

const MATERIALS: Material[] = [
  {
    plate: '#d8ccb1',
    ink: '#3b2a1a',
    trim: '#a8823c',
    well: '#1b1208',
    ember: [255, 128, 46],
    line: 'Tube record amp · 1950s',
  },
  {
    plate: '#56626e',
    ink: '#eef1f3',
    trim: '#9aa7b2',
    well: '#0d1216',
    ember: [255, 150, 60],
    line: 'Transistor desk · 1960s',
  },
  {
    plate: '#36414b',
    ink: '#e7e1d6',
    trim: '#c8452f',
    well: '#110d0c',
    ember: [255, 108, 52],
    line: 'Class-A preamp · 1970s',
  },
  {
    plate: '#3a2a1c',
    ink: '#f6d9a8',
    trim: '#c27a3c',
    well: '#140b04',
    ember: [255, 160, 70],
    line: 'Tube distortion · warm, even',
  },
  {
    plate: '#151517',
    ink: '#f3e9e4',
    trim: '#e2422e',
    well: '#0a0606',
    ember: [255, 84, 46],
    line: 'Tube distortion · bright, aggressive',
  },
];

const WINDOW_H = 200;
const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The wave's color at a heat (0 cool – 1 white-hot). */
function heatColor(m: Material, heat: number): [number, number, number] {
  const h = clamp(heat, 0, 1);
  const [r, g, b] = m.ember;
  // ember → gold → white
  const mid: [number, number, number] = [255, 196, 120];
  if (h < 0.6) {
    const t = h / 0.6;
    return [r + (mid[0] - r) * t, g + (mid[1] - g) * t, b + (mid[2] - b) * t];
  }
  const t = (h - 0.6) / 0.4;
  return [255, mid[1] + (246 - mid[1]) * t, mid[2] + (228 - mid[2]) * t];
}

/** The plate and the window's frame, drawn once per style and size. */
function drawPlate(style: number, w: number, h: number): HTMLCanvasElement {
  const m = MATERIALS[style] as Material;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const c = document.createElement('canvas');
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = m.well;
  ctx.fillRect(0, 0, w, h);
  // the material, seen through the window's surround
  if (style === 1) {
    // brushed: fine horizontal streaks
    for (let y = 0; y < h; y += 1) {
      ctx.fillStyle = `rgba(255,255,255,${0.015 + 0.02 * Math.abs((Math.sin(y * 12.9898) * 43758.5453) % 1)})`;
      ctx.fillRect(0, y, w, 1);
    }
  } else if (style === 2) {
    // hammertone: soft dimples
    for (let i = 0; i < (w * h) / 140; i++) {
      const x = (Math.sin(i * 91.7) * 0.5 + 0.5) * w;
      const y = (Math.sin(i * 47.3 + 1) * 0.5 + 0.5) * h;
      const r = 2 + (i % 5);
      const g = ctx.createRadialGradient(x - r / 3, y - r / 3, 0, x, y, r);
      g.addColorStop(0, 'rgba(255,255,255,0.05)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
  } else if (style === 3) {
    // smoked glass: a warm sheen across
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, 'rgba(255,190,110,0.07)');
    g.addColorStop(0.5, 'rgba(255,190,110,0)');
    g.addColorStop(1, 'rgba(255,190,110,0.05)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  } else if (style === 4) {
    // anodized: a cold sheen top to bottom
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,0.06)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  } else {
    // enamel: a faint warm grain
    for (let i = 0; i < (w * h) / 90; i++) {
      const x = (Math.sin(i * 12.3) * 0.5 + 0.5) * w;
      const y = (Math.sin(i * 78.2 + 2) * 0.5 + 0.5) * h;
      ctx.fillStyle = 'rgba(255,220,170,0.035)';
      ctx.fillRect(x, y, 1, 1);
    }
  }
  // the furnace window: a rounded port with a trim ring
  const port = portRect(w, h);
  ctx.save();
  roundPath(ctx, port.x - 3, port.y - 3, port.w + 6, port.h + 6, port.r + 3);
  ctx.strokeStyle = m.trim;
  ctx.lineWidth = 2;
  ctx.stroke();
  roundPath(ctx, port.x, port.y, port.w, port.h, port.r);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fill();
  ctx.clip();
  // the grid: the curve's limits faint, its middle
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (const v of [-1, 0, 1]) {
    const y = Math.round(port.y + port.h / 2 - (v * port.h) / (2 * WAVE_SPAN)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(port.x, y);
    ctx.lineTo(port.x + port.w, y);
    ctx.stroke();
  }
  ctx.restore();
  return c;
}

/** How many curve units the window spans either side of its middle. */
const WAVE_SPAN = 1.7;

function portRect(w: number, h: number) {
  const curveW = w >= 460 ? Math.round(Math.min(170, w * 0.26)) : 0;
  return { x: 12, y: 12, w: w - 24 - (curveW ? curveW + 12 : 0), h: h - 24, r: 14, curveW };
}

function roundPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** A line through points, `n` of them across the port, `at(i)` in curve units. */
function line(
  ctx: CanvasRenderingContext2D,
  port: ReturnType<typeof portRect>,
  n: number,
  at: (i: number) => number,
): void {
  const mid = port.y + port.h / 2;
  const k = port.h / (2 * WAVE_SPAN);
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = port.x + (i / (n - 1)) * port.w;
    const y = mid - clamp(at(i), -WAVE_SPAN * 1.2, WAVE_SPAN * 1.2) * k;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/** The furnace window and the curve beside it. */
function KilnWindow({ target, plugin, width }: { target: string; plugin: FaceProps['plugin']; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const style = clamp(Math.round(paramValue('kiln', plugin.params, 'style')), 0, 4);
  const drive =
    paramValue('kiln', plugin.params, 'drive') + (paramValue('kiln', plugin.params, 'punish') >= 0.5 ? 20 : 0);
  const plate = useRef<{ key: string; canvas: HTMLCanvasElement | null }>({ key: '', canvas: null });
  const live = useRef({ heard: -1e9, count: -1, drawn: 0, heat: 0, zoom: 1 });
  const h = WINDOW_H;

  const draw = (wave: { input: ArrayLike<number>; output: ArrayLike<number> }, n: number, heat: number, zoom = 1) => {
    const ctx = prepare(ref.current, width, h, true);
    if (!ctx) return;
    const key = `${style}|${width}|${h}|${window.devicePixelRatio}`;
    if (plate.current.key !== key) plate.current = { key, canvas: drawPlate(style, width, h) };
    const m = MATERIALS[style] as Material;
    const pc = plate.current.canvas;
    if (pc) ctx.drawImage(pc, 0, 0, width, h);
    const port = portRect(width, h);
    const [r, g, b] = heatColor(m, heat);
    ctx.save();
    roundPath(ctx, port.x, port.y, port.w, port.h, port.r);
    ctx.clip();
    // the furnace's light, brighter the harder it's hit
    const glowA = 0.08 + 0.32 * clamp(heat, 0, 1);
    const bg = ctx.createRadialGradient(
      port.x + port.w / 2,
      port.y + port.h * 0.62,
      4,
      port.x + port.w / 2,
      port.y + port.h * 0.62,
      port.w * 0.6,
    );
    bg.addColorStop(0, `rgba(${r | 0},${g | 0},${b | 0},${glowA})`);
    bg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bg;
    ctx.fillRect(port.x, port.y, port.w, port.h);
    // what goes in: a faint line (it runs out of the window as Drive rises)
    line(ctx, port, n, (i) => (wave.input[i] as number) * zoom);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    // what comes out: glowing
    line(ctx, port, n, (i) => (wave.output[i] as number) * zoom);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(${r | 0},${g | 0},${b | 0},0.16)`;
    ctx.lineWidth = 11;
    ctx.stroke();
    ctx.strokeStyle = `rgba(${r | 0},${g | 0},${b | 0},0.35)`;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = `rgb(${Math.min(255, r + 30) | 0},${Math.min(255, g + 40) | 0},${Math.min(255, b + 50) | 0})`;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
    // the style's name and line, top left in the window
    ctx.font = '700 11px Inter Variable, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fillText(KILN_STYLES[style] ?? '', port.x + 12, port.y + 18);
    ctx.font = FONT;
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillText(m.line, port.x + 12, port.y + 31);
    // the curve beside the window: in along, out up, the bend Drive brings
    if (port.curveW) {
      const cx = port.x + port.w + 12;
      const cy = port.y;
      const cw = port.curveW;
      const ch = port.h;
      ctx.save();
      roundPath(ctx, cx, cy, cw, ch, 10);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fill();
      ctx.strokeStyle = `${m.trim}99`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.clip();
      const s = KILN_STYLE_DEFS[style];
      if (s) {
        // in along (silence to full scale, through Drive), out up, scaled to its own peak: a straight
        // line at no drive, bending to a flat-topped S as Drive rises
        const g0 = 10 ** (drive / 20);
        const mx = cx + cw / 2;
        const my = cy + ch / 2;
        const half = Math.min(cw, ch) / 2 - 14;
        const ys = new Float64Array(65);
        let top = 1e-9;
        for (let i = 0; i <= 64; i++) {
          const y = kilnCurve((-1 + i / 32) * g0 * s.scale, s);
          ys[i] = y;
          top = Math.max(top, Math.abs(y));
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.beginPath();
        ctx.moveTo(cx, my + 0.5);
        ctx.lineTo(cx + cw, my + 0.5);
        ctx.moveTo(mx + 0.5, cy);
        ctx.lineTo(mx + 0.5, cy + ch);
        ctx.stroke();
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(mx - half, my + half);
        ctx.lineTo(mx + half, my - half);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        for (let i = 0; i <= 64; i++) {
          const px = mx + (-1 + i / 32) * half;
          const py = my - ((ys[i] as number) / top) * half;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = `rgba(${r | 0},${g | 0},${b | 0},0.3)`;
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.strokeStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.font = FONT;
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillText('Curve', cx + 8, cy + 14);
      ctx.restore();
    }
  };

  // at rest (nothing heard): a test wave through the curve, drawn as the settings change
  const quiet = () => performance.now() - live.current.heard > 1200;
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn again whenever what it shows changes
  useLayoutEffect(() => {
    if (!quiet()) return;
    const wave = kilnWave(plugin.params, 160);
    draw(wave, 160, clamp(drive / 30, 0, 1));
  }, [plugin.params, width, style, drive]);

  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);
  useFrame((now) => {
    const st = live.current;
    const scope = engine.pluginScope(plugin.id);
    const playing = scope && (scope[0] as number) > -70;
    if (playing) st.heard = now;
    if (!scope || !playing) {
      // (back to the test wave a moment after the sound stops)
      if (st.count !== -1 && now - st.heard > 1200) {
        st.count = -1;
        draw(kilnWave(plugin.params, 160), 160, clamp(drive / 30, 0, 1));
      }
      return false;
    }
    const count = scope[3] as number;
    if (count === st.count || now - st.drawn < 33) return true;
    st.count = count;
    st.drawn = now;
    // the heat: how hard the curve was hit (its knee is at about 1), eased
    const hot = clamp(Math.log2(1 + (scope[2] as number)) / 3.5, 0, 1);
    st.heat += (hot - st.heat) * 0.35;
    const input = scope.subarray(KILN_SCOPE_WAVE, KILN_SCOPE_WAVE + KILN_WAVE);
    const output = scope.subarray(KILN_SCOPE_WAVE + KILN_WAVE, KILN_SCOPE_WAVE + 2 * KILN_WAVE);
    // (a quiet sound drawn larger, up to four times, so its shape reads; both lines alike)
    let peak = 1e-6;
    for (let i = 0; i < KILN_WAVE; i++) peak = Math.max(peak, Math.abs(output[i] as number));
    const want = clamp((0.7 * WAVE_SPAN) / peak, 1, 4);
    st.zoom += (want - st.zoom) * 0.2;
    draw({ input, output }, KILN_WAVE, st.heat, st.zoom);
    return true;
  });

  return (
    <canvas
      ref={ref}
      className="kiln-window"
      role="img"
      aria-label={`${KILN_STYLES[style]}: the sound going in and what the curve makes of it`}
      style={{ display: 'block', width, height: h }}
    />
  );
}

/** Kiln's face: the furnace window, the five styles, the big controls, and the shaping behind a fold. */
export function KilnFace({ target, plugin, setting, set }: FaceProps) {
  const style = clamp(Math.round(paramValue('kiln', plugin.params, 'style')), 0, 4);
  const punish = paramValue('kiln', plugin.params, 'punish') >= 0.5;
  const m = MATERIALS[style] as Material;
  const [deep, setDeep] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { w } = useSize(box);
  const vars = {
    '--kiln-plate': m.plate,
    '--kiln-ink': m.ink,
    '--kiln-trim': m.trim,
  } as CSSProperties;
  return (
    <div className={`kiln-face kiln-s${style}${punish ? ' punished' : ''}`} style={vars} ref={box}>
      <div className="kiln-head">
        <span className="kiln-logo">Kiln</span>
        <div className="kiln-styles" role="radiogroup" aria-label="Style">
          {KILN_STYLES.map((name, i) => (
            // biome-ignore lint/a11y/useSemanticElements: a row of lit styles, as a radio group
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={i === style}
              className={`kiln-style${i === style ? ' on' : ''}`}
              style={{ '--swatch': (MATERIALS[i] as Material).plate } as CSSProperties}
              onClick={() => set({ style: i }, `Kiln: ${name}`)}
            >
              <i />
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="kiln-port">
        {w > 0 && <KilnWindow target={target} plugin={plugin} width={Math.max(200, w - 28)} />}
      </div>
      <div className="kiln-knobs">
        <div className="kiln-knob big">{setting('drive', 86)}</div>
        <div className="kiln-knob">{setting('tone', 58)}</div>
        <div className="kiln-knob">{setting('mix', 58)}</div>
        <div className="kiln-knob">{setting('output', 46)}</div>
        <div className="kiln-switches">
          {setting('autoGain', 0, 'Auto gain')}
          <button
            type="button"
            className={`kiln-punish${punish ? ' on' : ''}`}
            aria-pressed={punish}
            title="Punish: 20 dB more drive"
            onClick={() => set({ punish: punish ? 0 : 1 }, `Kiln: punish ${punish ? 'off' : 'on'}`)}
          >
            Punish
          </button>
        </div>
      </div>
      <button
        type="button"
        className={`kiln-fold${deep ? ' open' : ''}`}
        aria-expanded={deep}
        onClick={() => setDeep(!deep)}
      >
        Shape {deep ? '▴' : '▾'}
      </button>
      {deep && (
        <div className="kiln-deep">
          <div className="kiln-group">
            <span className="kiln-group-name">Low cut</span>
            {setting('lowCut', 44, 'Freq')}
            {setting('thump', 44)}
          </div>
          <div className="kiln-group">
            <span className="kiln-group-name">High cut</span>
            {setting('highCut', 44, 'Freq')}
            {setting('slope', 0)}
          </div>
        </div>
      )}
    </div>
  );
}
