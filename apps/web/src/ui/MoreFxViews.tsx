/**
 * The displays of the later stock plugins' windows, and the side chain's menu. Those that show what
 * the plugin hears (the Tuner, the Analyzer, each band's reduction) read its own readings from the
 * engine once a frame while the window is open (`engine.pluginScope`) and draw on a canvas; the rest
 * draw when their settings change and not otherwise.
 */
import {
  AN_BANDS,
  AN_CORRELATION,
  AN_INTEGRATED,
  AN_MOMENTARY,
  AN_PEAK_L,
  AN_PEAK_R,
  AN_POINTS,
  AN_RMS_L,
  AN_RMS_R,
  AN_SHORT,
  AN_TRUE_PEAK,
  ANALYZER_BANDS,
  ANALYZER_POINTS,
  ampCurve,
  autoFilterResponse,
  cabinetResponse,
  chordNotes,
  chordShape,
  dynEqBand,
  FILTER_ENV_OCTAVES,
  FILTER_LFO_OCTAVES,
  VOCODER_MAX,
} from '@holo/engine';
import {
  ANALYZER_TILTS,
  MULTIBAND_NAMES,
  type Op,
  type Plugin,
  type Project,
  paramValue,
  pluginDef,
  REPEAT_BEATS,
  sidechainOf,
} from '@holo/session';
import { ChevronDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { apply, beginGesture, endGesture, gestureChange } from '../app/actions.ts';
import { engine } from '../audio/engine.ts';
import { startDrag } from './controls.tsx';
import { prepare, useFrame } from './frame.ts';
import { openMenuAt } from './menu.tsx';

const LCD = '#07090b';
const GRID = 'rgba(255,255,255,0.06)';
const LABEL = '#4f7d8c';
const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
const CYAN = '120,214,255';
const AMBER = '255,176,92';
const GREEN = '126,224,138';
const RED = '255,122,122';
/** A band's color, low to high. */
const BAND_RGB = ['255,170,92', '255,215,94', '79,214,192', '165,139,255'];

const LOW = 20;
const HIGH = 20000;
/** Where a frequency is across a display, on an even scale of octaves. */
const fx = (f: number, width: number) => (Math.log(f / LOW) / Math.log(HIGH / LOW)) * width;
const fAt = (x: number, width: number) => LOW * (HIGH / LOW) ** (x / width);
const FREQS = new Float64Array(240).map((_, i) => LOW * (HIGH / LOW) ** (i / 239));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The display's dark face, with its frequency lines and their names. */
function freqFace(ctx: CanvasRenderingContext2D, width: number, h: number): void {
  ctx.fillStyle = LCD;
  ctx.fillRect(0, 0, width, h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = GRID;
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
    ctx.beginPath();
    ctx.moveTo(Math.round(fx(f, width)) + 0.5, 0);
    ctx.lineTo(Math.round(fx(f, width)) + 0.5, h);
    ctx.stroke();
  }
  ctx.fillStyle = LABEL;
  ctx.font = FONT;
  for (const [f, label] of [
    [100, '100'],
    [1000, '1k'],
    [10000, '10k'],
  ] as const)
    ctx.fillText(label, fx(f, width) + 3, h - 4);
}

/** A curve of decibels over FREQS, drawn between `top` dB at the display's top and `bottom` at its foot. */
function trace(
  ctx: CanvasRenderingContext2D,
  db: ArrayLike<number>,
  width: number,
  h: number,
  top: number,
  bottom: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < db.length; i++) {
    const px = (i / (db.length - 1)) * width;
    const py = ((top - clamp(db[i] as number, bottom, top)) / (top - bottom)) * h;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
}

function glow(ctx: CanvasRenderingContext2D, rgb: string, width = 2): void {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = `rgba(${rgb},0.14)`;
  ctx.lineWidth = width + 7;
  ctx.stroke();
  ctx.strokeStyle = `rgba(${rgb},0.22)`;
  ctx.lineWidth = width + 3;
  ctx.stroke();
  ctx.strokeStyle = `rgb(${rgb})`;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** The plugin's readings while its window is open: it's the one the engine reads from. */
function useScope(target: string, plugin: string): void {
  useEffect(() => engine.watchPlugin(target, plugin), [target, plugin]);
}

// ---- the side chain ----

/**
 * What a plugin listens to: itself, or another track or a bus. In the window's header, for the
 * plugins that can (a compressor, a gate, the Auto Filter, the Dynamic EQ, the Vocoder).
 */
export function SidechainButton({ target, plugin, project }: { target: string; plugin: Plugin; project: Project }) {
  const def = pluginDef(plugin.type);
  if (!def?.sidechain) return null;
  const now = sidechainOf(plugin);
  const sources = [
    ...project.tracks
      .filter((t) => t.id !== target)
      .map((t) => ({ id: t.id, name: t.name, gone: Boolean(t.inactive) })),
    ...project.buses.filter((b) => b.id !== target).map((b) => ({ id: b.id, name: b.name, gone: false })),
  ];
  const current = sources.find((s) => s.id === now);
  const set = (id: string, name: string) =>
    apply(
      [{ op: 'updatePlugin', target, plugin: plugin.id, patch: { settings: { sidechain: id } } } satisfies Op],
      id ? `${def.name}: side chain from ${name}` : `${def.name}: no side chain`,
    );
  return (
    <button
      type="button"
      className={`btn choice-menu sidechain-btn${current ? ' on' : ''}`}
      aria-haspopup="menu"
      title="Side chain: the track or bus this plugin listens to in place of its own sound"
      onClick={(e) =>
        openMenuAt(e.currentTarget, [
          { label: 'None (its own sound)', checked: !current, onSelect: () => set('', '') },
          ...sources.map((s) => ({
            label: s.gone ? `${s.name} (inactive)` : s.name,
            checked: s.id === now,
            focus: s.id === now,
            onSelect: () => set(s.id, s.name),
          })),
        ])
      }
    >
      <span className="muted sidechain-label">Side chain</span>
      <span className="grow">{current ? current.name : 'None'}</span>
      <ChevronDown size={12} aria-hidden="true" />
    </button>
  );
}

// ---- Tuner ----

const TUNER_H = 190;
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/**
 * The Tuner's face: the note in the middle, a needle over a scale of cents either side of it (green
 * inside three), and the pitch in hertz. A reading is held for a moment after the sound stops, and
 * the needle glides to each new one.
 */
export function TunerView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const state = useRef({ cents: 0, note: -1, hz: 0, seen: 0, drawn: '' });
  useFrame((now) => {
    const scope = engine.pluginScope(plugin.id);
    const s = state.current;
    const hz = scope?.[0] ?? 0;
    const ref4 = scope?.[3] || paramValue('tuner', plugin.params, 'ref');
    if (hz > 0 && (scope?.[1] ?? 0) > 0.6) {
      const midi = 69 + 12 * Math.log2(hz / ref4);
      const note = Math.round(midi);
      const cents = (midi - note) * 100;
      // (a new note: the needle starts from where it is; the same one: it glides)
      s.cents = note === s.note ? s.cents + (cents - s.cents) * 0.25 : cents;
      s.note = note;
      s.hz = hz;
      s.seen = now;
    } else if (now - s.seen > 1500) s.note = -1;
    const key = s.note < 0 ? 'none' : `${s.note}|${s.cents.toFixed(1)}|${s.hz.toFixed(1)}|${width}`;
    if (key === s.drawn) return s.note >= 0;
    s.drawn = key;
    const ctx = prepare(ref.current, width, TUNER_H, true);
    if (!ctx) return false;
    ctx.fillStyle = LCD;
    ctx.fillRect(0, 0, width, TUNER_H);
    const cx = width / 2;
    const cy = TUNER_H + 70;
    const radius = TUNER_H + 22;
    // the scale: fifty cents either side, a tick every five
    const angle = (c: number) => -Math.PI / 2 + (clamp(c, -50, 50) / 50) * 0.5;
    const tuned = s.note >= 0 && Math.abs(s.cents) <= 3;
    for (let c = -50; c <= 50; c += 5) {
      const a = angle(c);
      const long = c % 10 === 0;
      ctx.strokeStyle = c === 0 ? `rgba(${GREEN},0.9)` : long ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = c === 0 ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      ctx.lineTo(cx + Math.cos(a) * (radius - (long ? 12 : 7)), cy + Math.sin(a) * (radius - (long ? 12 : 7)));
      ctx.stroke();
    }
    ctx.font = FONT;
    ctx.fillStyle = LABEL;
    ctx.textAlign = 'center';
    for (const c of [-50, -25, 25, 50]) {
      const a = angle(c);
      ctx.fillText(
        `${c > 0 ? '+' : '−'}${Math.abs(c)}`,
        cx + Math.cos(a) * (radius - 24),
        cy + Math.sin(a) * (radius - 24),
      );
    }
    // the band that counts as in tune
    ctx.strokeStyle = `rgba(${GREEN},${tuned ? 0.5 : 0.16})`;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 6, angle(-3), angle(3));
    ctx.stroke();
    if (s.note >= 0) {
      const rgb = tuned ? GREEN : Math.abs(s.cents) < 15 ? AMBER : RED;
      const a = angle(s.cents);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (radius + 2), cy + Math.sin(a) * (radius + 2));
      ctx.lineTo(cx + Math.cos(a) * (radius - 58), cy + Math.sin(a) * (radius - 58));
      glow(ctx, rgb, 2.5);
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.font = '700 54px Inter Variable, system-ui, sans-serif';
      const name = NOTE_NAMES[((s.note % 12) + 12) % 12] as string;
      ctx.fillText(name, cx - 8, TUNER_H - 52);
      const w = ctx.measureText(name).width;
      ctx.font = '600 18px Inter Variable, system-ui, sans-serif';
      ctx.fillStyle = `rgba(${rgb},0.7)`;
      ctx.textAlign = 'left';
      ctx.fillText(String(Math.floor(s.note / 12) - 1), cx - 8 + w / 2 + 3, TUNER_H - 52);
      ctx.textAlign = 'center';
      ctx.font = '600 12px JetBrains Mono Variable, ui-monospace, monospace';
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      const off = Math.round(s.cents * 10) / 10;
      ctx.fillText(`${off > 0 ? '+' : off < 0 ? '−' : ''}${Math.abs(off).toFixed(1)} cents`, cx, TUNER_H - 28);
      ctx.fillStyle = LABEL;
      ctx.fillText(`${s.hz.toFixed(2)} Hz`, cx, TUNER_H - 10);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.font = '700 54px Inter Variable, system-ui, sans-serif';
      ctx.fillText('–', cx, TUNER_H - 52);
      ctx.font = FONT;
      ctx.fillStyle = LABEL;
      ctx.fillText('Play one note', cx, TUNER_H - 24);
    }
    ctx.textAlign = 'left';
    return s.note >= 0;
  });
  return (
    <canvas
      ref={ref}
      className="scope-canvas"
      role="img"
      aria-label="Tuner"
      style={{ display: 'block', width, height: TUNER_H }}
    />
  );
}

// ---- Analyzer ----

const AN_H = 250;
/** The height of the levels and loudness where they go under the spectrum. */
const AN_UNDER = 216;
const AN_TOP = 6;
const AN_FLOOR = -90;

/**
 * The Analyzer's face. Left, the spectrum: a filled curve with a held line above it, leaned by Tilt
 * so an even mix reads level. Right: each side's level (its peak over its average), the loudness
 * now, lately and since the song started against the target, the true peak, how alike the two sides
 * are, and a cloud of where the sound sits between them.
 */
export function AnalyzerView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const held = useRef(new Float32Array(ANALYZER_BANDS).fill(-200));
  const shown = useRef(new Float32Array(ANALYZER_BANDS).fill(-200));
  const tilt = ANALYZER_TILTS[Math.round(paramValue('analyzer', plugin.params, 'tilt'))] ?? 0;
  const hold = paramValue('analyzer', plugin.params, 'hold') >= 0.5;
  const goal = paramValue('analyzer', plugin.params, 'target');
  useFrame(() => {
    const scope = engine.pluginScope(plugin.id);
    // (a narrow window, a phone's: the levels and loudness go under the spectrum, not beside it)
    const under = width < 400;
    const ctx = prepare(ref.current, width, under ? AN_H + AN_UNDER : AN_H, true);
    if (!ctx) return false;
    const side = under ? 0 : width >= 520 ? 250 : 190;
    const sw = width - side - (side ? 10 : 0);
    freqFace(ctx, sw, AN_H);
    const y = (db: number) => ((AN_TOP - clamp(db, AN_FLOOR, AN_TOP)) / (AN_TOP - AN_FLOOR)) * (AN_H - 14);
    ctx.font = FONT;
    for (const d of [0, -20, -40, -60, -80]) {
      ctx.strokeStyle = d === 0 ? 'rgba(92,184,255,0.25)' : GRID;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y(d)) + 0.5);
      ctx.lineTo(sw, Math.round(y(d)) + 0.5);
      ctx.stroke();
      ctx.fillStyle = LABEL;
      ctx.fillText(String(d), 4, y(d) - 3);
    }
    let moving = false;
    if (scope) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let b = 0; b < ANALYZER_BANDS; b++) {
        const f = LOW * (HIGH / LOW) ** ((b + 0.5) / ANALYZER_BANDS);
        // (leaned about 1 kHz: an even mix falls about 3 dB an octave untilted)
        const db = (scope[AN_BANDS + b] as number) + tilt * Math.log2(f / 1000);
        const was = shown.current[b] as number;
        const v = db > was ? db : was + (db - was) * 0.5;
        shown.current[b] = v;
        if (v > (held.current[b] as number)) held.current[b] = v;
        else held.current[b] = (held.current[b] as number) - 0.12;
        if (v > AN_FLOOR + 1) moving = true;
        xs.push(((b + 0.5) / ANALYZER_BANDS) * sw);
        ys.push(y(v));
      }
      const fill = ctx.createLinearGradient(0, 0, 0, AN_H);
      fill.addColorStop(0, `rgba(${CYAN},0.42)`);
      fill.addColorStop(1, `rgba(${CYAN},0.03)`);
      ctx.beginPath();
      ctx.moveTo(0, AN_H);
      for (let b = 0; b < xs.length; b++) ctx.lineTo(xs[b] as number, ys[b] as number);
      ctx.lineTo(sw, AN_H);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.beginPath();
      for (let b = 0; b < xs.length; b++) {
        if (b === 0) ctx.moveTo(xs[b] as number, ys[b] as number);
        else ctx.lineTo(xs[b] as number, ys[b] as number);
      }
      glow(ctx, CYAN, 1.5);
      if (hold) {
        ctx.beginPath();
        for (let b = 0; b < ANALYZER_BANDS; b++) {
          const py = y(held.current[b] as number);
          if (b === 0) ctx.moveTo(xs[b] as number, py);
          else ctx.lineTo(xs[b] as number, py);
        }
        ctx.strokeStyle = `rgba(${AMBER},0.6)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (side) drawMeters(ctx, scope, sw + 10, side, goal);
    else {
      ctx.save();
      ctx.translate(0, AN_H + 6);
      drawMeters(ctx, scope, 0, width, goal, AN_UNDER - 6);
      ctx.restore();
    }
    return moving;
  });
  const tall = width < 400 ? AN_H + AN_UNDER : AN_H;
  return (
    <canvas
      ref={ref}
      className="scope-canvas"
      role="img"
      aria-label="Analyzer"
      style={{ display: 'block', width, height: tall }}
    />
  );
}

/** The Analyzer's right-hand panel: levels, loudness, true peak, and the stereo picture. */
function drawMeters(
  ctx: CanvasRenderingContext2D,
  scope: Float32Array | null,
  x0: number,
  w: number,
  goal: number,
  h = AN_H,
): void {
  ctx.fillStyle = LCD;
  ctx.fillRect(x0, 0, w, h);
  ctx.font = FONT;
  const read = (i: number) => (scope ? (scope[i] as number) : -120);
  // each side's level: its peak as a line over its average as a bar
  const lv = (db: number) => clamp((db + 60) / 66, 0, 1);
  const barW = w - 44;
  for (const [k, peak, rms, name] of [
    [0, AN_PEAK_L, AN_RMS_L, 'L'],
    [1, AN_PEAK_R, AN_RMS_R, 'R'],
  ] as const) {
    const y = 10 + k * 13;
    ctx.fillStyle = LABEL;
    ctx.fillText(name, x0 + 6, y + 8);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(x0 + 18, y, barW, 9);
    const g = ctx.createLinearGradient(x0 + 18, 0, x0 + 18 + barW, 0);
    g.addColorStop(0, `rgba(${GREEN},0.85)`);
    g.addColorStop(0.8, `rgba(${GREEN},0.85)`);
    g.addColorStop(0.92, `rgba(${AMBER},0.9)`);
    g.addColorStop(1, `rgba(${RED},0.95)`);
    ctx.fillStyle = g;
    ctx.fillRect(x0 + 18, y, barW * lv(read(rms)), 9);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(x0 + 18 + barW * lv(read(peak)) - 1, y, 2, 9);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.textAlign = 'right';
    ctx.fillText(read(peak) > -100 ? read(peak).toFixed(1) : '−∞', x0 + w - 4, y + 8);
    ctx.textAlign = 'left';
  }
  // loudness: three readings against the target
  const ly = 46;
  const lh = 74;
  const ll = (v: number) => ly + lh - clamp((v + 36) / 36, 0, 1) * lh;
  ctx.fillStyle = LABEL;
  ctx.fillText('LUFS', x0 + 6, ly - 2);
  const cols = [
    ['Now', AN_MOMENTARY],
    ['3 s', AN_SHORT],
    ['Song', AN_INTEGRATED],
  ] as const;
  const colW = Math.min(44, (w * 0.56 - 10) / 3);
  cols.forEach(([name, at], k) => {
    const cx = x0 + 8 + k * (colW + 4);
    const v = read(at);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(cx, ly + 4, colW, lh);
    const over = v > goal + 1;
    ctx.fillStyle = `rgba(${over ? AMBER : CYAN},${k === 2 ? 0.95 : 0.6})`;
    ctx.fillRect(cx, ll(v) + 4, colW, ly + lh - ll(v));
    ctx.fillStyle = LABEL;
    ctx.fillText(name, cx, ly + lh + 16);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '600 10.5px JetBrains Mono Variable, ui-monospace, monospace';
    ctx.fillText(v > -100 ? v.toFixed(1) : '–', cx, ly + lh + 29);
    ctx.font = FONT;
  });
  // (the target, a line across the three)
  ctx.strokeStyle = `rgba(${GREEN},0.8)`;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x0 + 6, Math.round(ll(goal)) + 4.5);
  ctx.lineTo(x0 + 10 + 3 * (colW + 4), Math.round(ll(goal)) + 4.5);
  ctx.stroke();
  ctx.setLineDash([]);
  // the stereo picture: left up to the left, right up to the right, mono straight up
  const gx = x0 + w * 0.56 + 6;
  const gw = w - w * 0.56 - 12;
  const gcx = gx + gw / 2;
  const gcy = ly + 4 + lh / 2;
  const reach = Math.min(gw, lh) / 2;
  ctx.strokeStyle = GRID;
  ctx.beginPath();
  ctx.moveTo(gcx - reach, gcy);
  ctx.lineTo(gcx + reach, gcy);
  ctx.moveTo(gcx, gcy - reach);
  ctx.lineTo(gcx, gcy + reach);
  ctx.moveTo(gcx - reach * 0.7, gcy - reach * 0.7);
  ctx.lineTo(gcx + reach * 0.7, gcy + reach * 0.7);
  ctx.moveTo(gcx + reach * 0.7, gcy - reach * 0.7);
  ctx.lineTo(gcx - reach * 0.7, gcy + reach * 0.7);
  ctx.stroke();
  if (scope) {
    ctx.fillStyle = `rgba(${CYAN},0.75)`;
    for (let p = 0; p < ANALYZER_POINTS; p++) {
      const l = scope[AN_POINTS + p * 2] as number;
      const r = scope[AN_POINTS + p * 2 + 1] as number;
      // (the middle and the side, drawn so a quiet sound still shows)
      const mid = (l + r) * Math.SQRT1_2;
      const sd = (r - l) * Math.SQRT1_2;
      const mag = Math.hypot(mid, sd);
      if (mag < 1e-5) continue;
      const k = (Math.min(1, mag ** 0.5 * 1.2) / mag) * reach;
      ctx.fillRect(gcx + sd * k - 0.75, gcy - mid * k - 0.75, 1.5, 1.5);
    }
  }
  // true peak, and how alike the two sides are
  const ty = ly + lh + 44;
  const tp = read(AN_TRUE_PEAK);
  ctx.fillStyle = LABEL;
  ctx.fillText('True peak', x0 + 6, ty);
  ctx.fillStyle = tp > -1 ? `rgb(${RED})` : 'rgba(255,255,255,0.85)';
  ctx.font = '600 10.5px JetBrains Mono Variable, ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(tp > -100 ? `${tp.toFixed(1)} dBTP` : '–', x0 + w - 4, ty);
  ctx.textAlign = 'left';
  ctx.font = FONT;
  const cy2 = ty + 16;
  ctx.fillStyle = LABEL;
  ctx.fillText('−1', x0 + 6, cy2 + 8);
  ctx.textAlign = 'right';
  ctx.fillText('+1', x0 + w - 4, cy2 + 8);
  ctx.textAlign = 'left';
  const cw = w - 52;
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  ctx.fillRect(x0 + 24, cy2, cw, 9);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(x0 + 24 + cw / 2, cy2, 1, 9);
  const corr = scope ? (scope[AN_CORRELATION] as number) : 0;
  ctx.fillStyle = `rgb(${corr < -0.05 ? RED : GREEN})`;
  ctx.fillRect(x0 + 24 + (cw / 2) * (1 + corr) - 2, cy2 - 1, 4, 11);
  ctx.fillStyle = LABEL;
  ctx.fillText('Stereo: opposite … mono', x0 + 6, cy2 + 24);
}

// ---- Multiband Compressor ----

const MB_H = 180;

/**
 * The Multiband Compressor's four bands across the spectrum: where each begins and ends (drag a
 * line between two), its threshold as a line, the level going in as a bar rising to it, and its
 * reduction hanging from the top.
 */
export function MultibandView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const params = plugin.params;
  const v = (id: string) => paramValue('multiband', params, id);
  const xLow = v('xLow');
  const xMid = Math.max(v('xMid'), xLow * 1.26);
  const xHigh = Math.max(v('xHigh'), xMid * 1.26);
  const edges = [LOW, xLow, xMid, xHigh, HIGH];
  useFrame(() => {
    const ctx = prepare(ref.current, width, MB_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    freqFace(ctx, width, MB_H);
    const y = (db: number) => 16 + ((0 - clamp(db, -60, 0)) / 60) * (MB_H - 34);
    let moving = false;
    for (let b = 0; b < 4; b++) {
      const x0 = fx(edges[b] as number, width);
      const x1 = fx(edges[b + 1] as number, width);
      const rgb = BAND_RGB[b] as string;
      const on = v(`on${b + 1}`) >= 0.5;
      ctx.fillStyle = `rgba(${rgb},${on ? 0.07 : 0.02})`;
      ctx.fillRect(x0, 0, x1 - x0, MB_H);
      const level = scope ? (scope[4 + b] as number) : -120;
      const red = scope ? (scope[b] as number) : 0;
      if (level > -60) {
        moving = true;
        const g = ctx.createLinearGradient(0, y(level), 0, y(-60));
        g.addColorStop(0, `rgba(${rgb},0.75)`);
        g.addColorStop(1, `rgba(${rgb},0.08)`);
        ctx.fillStyle = g;
        ctx.fillRect(x0 + 6, y(level), x1 - x0 - 12, y(-60) - y(level));
      }
      if (red < -0.05) {
        ctx.fillStyle = `rgba(${RED},0.85)`;
        ctx.fillRect(x0 + 6, 3, x1 - x0 - 12, Math.min(MB_H - 40, -red * 4));
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.font = FONT;
        ctx.fillText(`${red.toFixed(1)}`, x0 + 9, 14 + Math.min(MB_H - 40, -red * 4));
      }
      if (on) {
        const ty = Math.round(y(v(`t${b + 1}`))) + 0.5;
        ctx.strokeStyle = `rgb(${rgb})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x0 + 3, ty);
        ctx.lineTo(x1 - 3, ty);
        ctx.stroke();
      }
      ctx.font = FONT;
      ctx.fillStyle = `rgba(${rgb},${on ? 0.95 : 0.4})`;
      ctx.fillText(on ? (MULTIBAND_NAMES[b] as string) : `${MULTIBAND_NAMES[b]} (off)`, x0 + 6, MB_H - 18);
    }
    for (const f of [xLow, xMid, xHigh]) {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(fx(f, width)) + 0.5, 0);
      ctx.lineTo(Math.round(fx(f, width)) + 0.5, MB_H);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillRect(Math.round(fx(f, width)) - 3, MB_H / 2 - 9, 7, 18);
    }
    return moving;
  });
  /** A drag from near one of the three lines moves it; from inside a band, up and down, its threshold. */
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const ids = ['xLow', 'xMid', 'xHigh'];
    const at = [xLow, xMid, xHigh].map((f) => Math.abs(fx(f, width) - px));
    const near = at.indexOf(Math.min(...at));
    const def = pluginDef('multiband');
    if ((at[near] as number) <= 9) {
      const id = ids[near] as string;
      const p = def?.params.find((x) => x.id === id);
      let x = fx(v(id), width);
      startDrag(e, {
        onStart: () => beginGesture(`Multiband Compressor: ${p?.name ?? id}`),
        onMove: (dx) => {
          x += dx;
          const f = clamp(fAt(x, width), p?.min ?? 20, p?.max ?? 20000);
          gestureChange([
            { op: 'updatePlugin', target, plugin: plugin.id, patch: { params: { [id]: Math.round(f) } } } satisfies Op,
          ]);
        },
        onEnd: endGesture,
      });
      return;
    }
    const band = edges.findIndex(
      (_, i) => i < 4 && px >= fx(edges[i] as number, width) && px < fx(edges[i + 1] as number, width),
    );
    if (band < 0) return;
    const id = `t${band + 1}`;
    let t = v(id);
    startDrag(e, {
      onStart: () => beginGesture(`Multiband Compressor: ${MULTIBAND_NAMES[band]} Threshold`),
      onMove: (_dx, dy) => {
        t = clamp(t - (dy / (MB_H - 34)) * 60, -60, 0);
        gestureChange([
          {
            op: 'updatePlugin',
            target,
            plugin: plugin.id,
            patch: { params: { [id]: Math.round(t * 10) / 10 } },
          } satisfies Op,
        ]);
      },
      onEnd: endGesture,
    });
  };
  return (
    <canvas
      ref={ref}
      className="scope-canvas drag"
      role="img"
      aria-label="The four bands: drag a line between two to move it, a band up or down for its threshold"
      onPointerDown={down}
      style={{ display: 'block', width, height: MB_H, touchAction: 'none' }}
    />
  );
}

// ---- Imager ----

const IM_H = 180;

/**
 * The Imager's four bands: each one's width as a shape about the middle line (0 % a line, 100 % the
 * dashed marks, 200 % the edges), and over it what comes out, as it plays: the band's correlation and
 * its side against its middle. A line between two bands drags sideways; a band, up and down, its width.
 */
export function ImagerView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const params = plugin.params;
  const v = (id: string) => paramValue('imager', params, id);
  const xLow = v('xLow');
  const xMid = Math.max(v('xMid'), xLow * 1.26);
  const xHigh = Math.max(v('xHigh'), xMid * 1.26);
  const edges = [LOW, xLow, xMid, xHigh, HIGH];
  const mid = IM_H / 2;
  const reach = IM_H / 2 - 24;
  useFrame(() => {
    const ctx = prepare(ref.current, width, IM_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    freqFace(ctx, width, IM_H);
    let moving = false;
    for (let b = 0; b < 4; b++) {
      const x0 = fx(edges[b] as number, width);
      const x1 = fx(edges[b + 1] as number, width);
      const rgb = BAND_RGB[b] as string;
      const w = v(`w${b + 1}`);
      const h = Math.max(1, (w / 200) * reach);
      ctx.fillStyle = `rgba(${rgb},0.06)`;
      ctx.fillRect(x0, 0, x1 - x0, IM_H);
      const g = ctx.createLinearGradient(0, mid - h, 0, mid + h);
      g.addColorStop(0, `rgba(${rgb},0.15)`);
      g.addColorStop(0.5, `rgba(${rgb},0.55)`);
      g.addColorStop(1, `rgba(${rgb},0.15)`);
      ctx.fillStyle = g;
      ctx.fillRect(x0 + 6, mid - h, x1 - x0 - 12, 2 * h);
      ctx.strokeStyle = `rgb(${rgb})`;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + 6.5, mid - h + 0.5, x1 - x0 - 13, 2 * h - 1);
      // where 100 % is: as the band came in
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1;
      for (const y of [mid - reach / 2, mid + reach / 2]) {
        ctx.beginPath();
        ctx.moveTo(x0 + 3, Math.round(y) + 0.5);
        ctx.lineTo(x1 - 3, Math.round(y) + 0.5);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.font = FONT;
      ctx.fillStyle = `rgba(${rgb},0.95)`;
      ctx.fillText(`${MULTIBAND_NAMES[b]} ${Math.round(w)}%`, x0 + 6, IM_H - 18);
      const corr = scope ? (scope[b] as number) : 0;
      const side = scope ? (scope[4 + b] as number) : -120;
      if (side > -119) {
        moving = true;
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.fillText(`${corr >= 0 ? '+' : ''}${corr.toFixed(2)}`, x0 + 6, 13);
        if (x1 - x0 > 96) ctx.fillText(side < -60 ? 'mono' : `side ${side.toFixed(0)} dB`, x0 + 46, 13);
      }
    }
    for (const f of [xLow, xMid, xHigh]) {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(fx(f, width)) + 0.5, 0);
      ctx.lineTo(Math.round(fx(f, width)) + 0.5, IM_H);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillRect(Math.round(fx(f, width)) - 3, mid - 9, 7, 18);
    }
    return moving;
  });
  /** A drag from near one of the three lines moves it; from inside a band, up and down, its width. */
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    const ids = ['xLow', 'xMid', 'xHigh'];
    const at = [xLow, xMid, xHigh].map((f) => Math.abs(fx(f, width) - px));
    const near = at.indexOf(Math.min(...at));
    const def = pluginDef('imager');
    if ((at[near] as number) <= 9) {
      const id = ids[near] as string;
      const p = def?.params.find((x) => x.id === id);
      let x = fx(v(id), width);
      startDrag(e, {
        onStart: () => beginGesture(`Imager: ${p?.name ?? id}`),
        onMove: (dx) => {
          x += dx;
          const f = clamp(fAt(x, width), p?.min ?? 20, p?.max ?? 20000);
          gestureChange([
            { op: 'updatePlugin', target, plugin: plugin.id, patch: { params: { [id]: Math.round(f) } } } satisfies Op,
          ]);
        },
        onEnd: endGesture,
      });
      return;
    }
    const band = edges.findIndex(
      (_, i) => i < 4 && px >= fx(edges[i] as number, width) && px < fx(edges[i + 1] as number, width),
    );
    if (band < 0) return;
    const id = `w${band + 1}`;
    let w = v(id);
    // dragging away from the middle line widens, toward it narrows
    const sign = py < mid ? -1 : 1;
    startDrag(e, {
      onStart: () => beginGesture(`Imager: ${MULTIBAND_NAMES[band]} Width`),
      onMove: (_dx, dy) => {
        w = clamp(w + ((sign * dy) / reach) * 200, 0, 200);
        gestureChange([
          { op: 'updatePlugin', target, plugin: plugin.id, patch: { params: { [id]: Math.round(w) } } } satisfies Op,
        ]);
      },
      onEnd: endGesture,
    });
  };
  return (
    <canvas
      ref={ref}
      className="scope-canvas drag"
      role="img"
      aria-label="The four bands' widths: drag a line between two to move it, a band away from the middle to widen it or toward it to narrow it"
      onPointerDown={down}
      style={{ display: 'block', width, height: IM_H, touchAction: 'none' }}
    />
  );
}

// ---- De-esser ----

const DS_H = 120;

/** The De-esser: where it listens across the spectrum, the level there against its threshold, and what it takes off. */
export function DeEsserView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const v = (id: string) => paramValue('deesser', plugin.params, id);
  const freq = v('freq');
  const threshold = v('threshold');
  const range = v('range');
  const wide = v('mode') >= 0.5;
  useFrame(() => {
    const ctx = prepare(ref.current, width, DS_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    freqFace(ctx, width, DS_H);
    // what it hears: a band around its frequency
    const heard = new Float64Array(FREQS.length);
    for (let i = 0; i < FREQS.length; i++) {
      const w = (FREQS[i] as number) / freq;
      const one = (w / 1.4) ** 2 / ((1 - w * w) ** 2 + (w / 1.4) ** 2);
      heard[i] = 10 * Math.log10(one * one + 1e-12);
    }
    trace(ctx, heard, width, DS_H, 6, -42);
    ctx.lineTo(width, DS_H);
    ctx.lineTo(0, DS_H);
    ctx.closePath();
    ctx.fillStyle = `rgba(${AMBER},0.12)`;
    ctx.fill();
    trace(ctx, heard, width, DS_H, 6, -42);
    ctx.strokeStyle = `rgba(${AMBER},0.8)`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // what comes down: the top from a little under it (Split), or everything (Wide)
    const from = wide ? 0 : fx(freq * 0.62, width);
    const red = scope ? (scope[1] as number) : 0;
    ctx.fillStyle = `rgba(${RED},${0.1 + Math.min(0.5, -red / 24)})`;
    ctx.fillRect(from, 0, width - from, Math.max(2, (-red / Math.max(1, range)) * (DS_H * 0.45)));
    // the level it hears, against the threshold
    const y = (db: number) => 8 + ((0 - clamp(db, -60, 0)) / 60) * (DS_H - 28);
    const mx = width - 26;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(mx, y(0), 12, y(-60) - y(0));
    const level = scope ? (scope[0] as number) : -120;
    ctx.fillStyle = `rgba(${level > threshold ? RED : CYAN},0.85)`;
    ctx.fillRect(mx, y(level), 12, y(-60) - y(level));
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mx - 5, Math.round(y(threshold)) + 0.5);
    ctx.lineTo(mx + 17, Math.round(y(threshold)) + 0.5);
    ctx.stroke();
    ctx.font = FONT;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    if (red < -0.05) ctx.fillText(`${red.toFixed(1)} dB`, from + 6, 13);
    return level > -60;
  });
  return (
    <canvas
      ref={ref}
      className="scope-canvas"
      role="img"
      aria-label="De-esser"
      style={{ display: 'block', width, height: DS_H }}
    />
  );
}

// ---- Transient Shaper ----

const TS_H = 120;
const TS_POINTS = 240;

/** The Transient Shaper's gain as it goes by: up where it lifts a hit's front or its ring, down where it softens them. */
export function TransientView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const history = useRef(new Float32Array(TS_POINTS));
  const at = useRef(0);
  useFrame(() => {
    const ctx = prepare(ref.current, width, TS_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    const g = scope ? (scope[0] as number) : 0;
    history.current[at.current] = g;
    at.current = (at.current + 1) % TS_POINTS;
    ctx.fillStyle = LCD;
    ctx.fillRect(0, 0, width, TS_H);
    const y = (db: number) => TS_H / 2 - (clamp(db, -18, 18) / 18) * (TS_H / 2 - 8);
    ctx.font = FONT;
    for (const d of [-12, 0, 12]) {
      ctx.strokeStyle = d === 0 ? 'rgba(92,184,255,0.25)' : GRID;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y(d)) + 0.5);
      ctx.lineTo(width, Math.round(y(d)) + 0.5);
      ctx.stroke();
      ctx.fillStyle = LABEL;
      ctx.fillText(d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '0 dB', 4, y(d) - 3);
    }
    let moving = false;
    ctx.beginPath();
    ctx.moveTo(0, y(0));
    for (let i = 0; i < TS_POINTS; i++) {
      const v = history.current[(at.current + i) % TS_POINTS] as number;
      if (Math.abs(v) > 0.05) moving = true;
      ctx.lineTo((i / (TS_POINTS - 1)) * width, y(v));
    }
    ctx.lineTo(width, y(0));
    ctx.closePath();
    ctx.fillStyle = `rgba(${CYAN},0.22)`;
    ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < TS_POINTS; i++) {
      const px = (i / (TS_POINTS - 1)) * width;
      const py = y(history.current[(at.current + i) % TS_POINTS] as number);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    glow(ctx, CYAN, 1.5);
    // what it sees now: a hit's front, and its ring
    const bars: [string, number, string][] = [
      ['Attack', scope ? (scope[1] as number) : 0, AMBER],
      ['Sustain', scope ? (scope[2] as number) : 0, GREEN],
    ];
    bars.forEach(([name, value, rgb], k) => {
      const bx = width - 78;
      const by = 8 + k * 14;
      ctx.fillStyle = LABEL;
      ctx.fillText(name, bx - 44, by + 8);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(bx, by, 70, 8);
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.fillRect(bx, by, 70 * clamp(value, 0, 1), 8);
    });
    return moving;
  });
  return (
    <canvas
      ref={ref}
      className="scope-canvas"
      role="img"
      aria-label="Transient Shaper"
      style={{ display: 'block', width, height: TS_H }}
    />
  );
}

// ---- Dynamic EQ ----

const DQ_H = 180;
const dqY = (db: number) => DQ_H / 2 - (clamp(db, -20, 20) / 20) * (DQ_H / 2 - 10);

/**
 * The Dynamic EQ's curve: the gains that are always there (faint), and over them the curve as it is
 * this instant, each band moving with what it hears. A band's handle drags to its frequency and
 * gain; the line hanging from it is how far its Dynamic can take it.
 */
export function DynEqView({
  target,
  plugin,
  width,
  sr,
}: {
  target: string;
  plugin: Plugin;
  width: number;
  sr: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const params = plugin.params;
  const v = (id: string) => paramValue('dyneq', params, id);
  useFrame(() => {
    const ctx = prepare(ref.current, width, DQ_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    freqFace(ctx, width, DQ_H);
    ctx.font = FONT;
    for (const d of [-12, 0, 12]) {
      ctx.strokeStyle = d === 0 ? 'rgba(92,184,255,0.25)' : GRID;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(dqY(d)) + 0.5);
      ctx.lineTo(width, Math.round(dqY(d)) + 0.5);
      ctx.stroke();
    }
    ctx.fillStyle = LABEL;
    ctx.fillText('+12', 4, dqY(12) - 3);
    ctx.fillText('−12', 4, dqY(-12) - 3);
    const fixed = new Float64Array(FREQS.length);
    const live = new Float64Array(FREQS.length);
    let moving = false;
    for (let b = 1; b <= 4; b++) {
      if (v(`on${b}`) < 0.5) continue;
      const kind = Math.round(v(`t${b}`));
      const now = scope ? (scope[b - 1] as number) : v(`g${b}`);
      if (Math.abs(now - v(`g${b}`)) > 0.05) moving = true;
      const still = dynEqBand(kind, v(`f${b}`), v(`q${b}`), v(`g${b}`), FREQS, sr);
      const moved = dynEqBand(kind, v(`f${b}`), v(`q${b}`), now, FREQS, sr);
      for (let i = 0; i < FREQS.length; i++) {
        fixed[i] = (fixed[i] as number) + (still[i] as number);
        live[i] = (live[i] as number) + (moved[i] as number);
      }
    }
    const curve = (db: Float64Array) => {
      ctx.beginPath();
      for (let i = 0; i < db.length; i++) {
        const px = (i / (db.length - 1)) * width;
        if (i === 0) ctx.moveTo(px, dqY(db[i] as number));
        else ctx.lineTo(px, dqY(db[i] as number));
      }
    };
    curve(fixed);
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();
    curve(live);
    ctx.lineTo(width, dqY(0));
    ctx.lineTo(0, dqY(0));
    ctx.closePath();
    ctx.fillStyle = `rgba(${CYAN},0.14)`;
    ctx.fill();
    curve(live);
    glow(ctx, CYAN, 1.8);
    for (let b = 1; b <= 4; b++) {
      const on = v(`on${b}`) >= 0.5;
      const rgb = BAND_RGB[b - 1] as string;
      const px = fx(v(`f${b}`), width);
      const py = dqY(v(`g${b}`));
      const range = v(`rg${b}`);
      if (on && range !== 0) {
        ctx.strokeStyle = `rgba(${rgb},0.7)`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, dqY(v(`g${b}`) + range));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = on ? `rgb(${rgb})` : `rgba(${rgb},0.3)`;
      ctx.fill();
      ctx.fillStyle = '#07090b';
      ctx.font = '700 9px Inter Variable, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(b), px, py + 3);
      ctx.textAlign = 'left';
    }
    return moving;
  });
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    let best = 0;
    let dist = Infinity;
    for (let b = 1; b <= 4; b++) {
      const d = Math.hypot(fx(v(`f${b}`), width) - px, dqY(v(`g${b}`)) - py);
      if (d < dist) {
        dist = d;
        best = b;
      }
    }
    if (dist > 18) return;
    let x = fx(v(`f${best}`), width);
    let g = v(`g${best}`);
    startDrag(e, {
      onStart: () => beginGesture(`Dynamic EQ: Band ${best}`),
      onMove: (dx, dy) => {
        x += dx;
        g = clamp(g - (dy / (DQ_H / 2 - 10)) * 20, -18, 18);
        gestureChange([
          {
            op: 'updatePlugin',
            target,
            plugin: plugin.id,
            patch: {
              params: {
                [`f${best}`]: Math.round(clamp(fAt(x, width), 20, 20000)),
                [`g${best}`]: Math.round(g * 10) / 10,
              },
            },
          } satisfies Op,
        ]);
      },
      onEnd: endGesture,
    });
  };
  return (
    <canvas
      ref={ref}
      className="scope-canvas drag"
      role="img"
      aria-label="The four bands: drag a band's handle to its frequency and gain"
      onPointerDown={down}
      style={{ display: 'block', width, height: DQ_H, touchAction: 'none' }}
    />
  );
}

// ---- Auto Filter ----

const AF_H = 150;

/** The Auto Filter's curve where its cutoff is now (each side's, where they differ), over the range its LFO and envelope sweep it through. */
export function AutoFilterView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const v = (id: string) => paramValue('autofilter', plugin.params, id);
  const type = Math.round(v('type'));
  const steep = v('slope') >= 0.5;
  const cutoff = v('cutoff');
  const resonance = v('resonance');
  const lfo = (Math.abs(v('lfoDepth')) / 100) * FILTER_LFO_OCTAVES;
  const env = (v('envDepth') / 100) * FILTER_ENV_OCTAVES;
  useFrame(() => {
    const ctx = prepare(ref.current, width, AF_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    freqFace(ctx, width, AF_H);
    // how far it can be swept
    const lo = clamp(cutoff * 2 ** (-lfo + Math.min(0, env)), LOW, HIGH);
    const hi = clamp(cutoff * 2 ** (lfo + Math.max(0, env)), LOW, HIGH);
    if (hi > lo * 1.02) {
      ctx.fillStyle = `rgba(${AMBER},0.09)`;
      ctx.fillRect(fx(lo, width), 0, fx(hi, width) - fx(lo, width), AF_H);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(fx(cutoff, width)) + 0.5, 0);
    ctx.lineTo(Math.round(fx(cutoff, width)) + 0.5, AF_H);
    ctx.stroke();
    ctx.setLineDash([]);
    const left = scope && (scope[0] as number) > 0 ? (scope[0] as number) : cutoff;
    const right = scope && (scope[1] as number) > 0 ? (scope[1] as number) : cutoff;
    if (Math.abs(Math.log2(left / right)) > 0.02) {
      trace(ctx, autoFilterResponse(type, steep, right, resonance, FREQS), width, AF_H, 30, -48);
      ctx.strokeStyle = `rgba(${GREEN},0.7)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    const curve = autoFilterResponse(type, steep, left, resonance, FREQS);
    trace(ctx, curve, width, AF_H, 30, -48);
    ctx.lineTo(width, AF_H);
    ctx.lineTo(0, AF_H);
    ctx.closePath();
    ctx.fillStyle = `rgba(${CYAN},0.12)`;
    ctx.fill();
    trace(ctx, curve, width, AF_H, 30, -48);
    glow(ctx, CYAN, 1.8);
    // the envelope it follows
    const e = scope ? (scope[2] as number) : 0;
    ctx.font = FONT;
    ctx.fillStyle = LABEL;
    ctx.fillText('Envelope', width - 118, 14);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(width - 70, 6, 62, 8);
    ctx.fillStyle = `rgb(${AMBER})`;
    ctx.fillRect(width - 70, 6, 62 * clamp(e, 0, 1), 8);
    return Math.abs(Math.log2(left / cutoff)) > 0.01 || e > 0.01;
  });
  return (
    <canvas
      ref={ref}
      className="scope-canvas"
      role="img"
      aria-label="Auto Filter"
      style={{ display: 'block', width, height: AF_H }}
    />
  );
}

// ---- Flanger ----

const FL_H = 120;

/** The Flanger's comb: its notches with the delay at its middle (bright), at its shortest and its longest (faint). */
export function FlangerView({ params, width }: { params: Record<string, number>; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, FL_H, true);
    if (!ctx) return;
    const v = (id: string) => paramValue('flanger', params, id);
    freqFace(ctx, width, FL_H);
    const mix = v('mix') / 100;
    const dry = Math.cos((mix * Math.PI) / 2);
    const wet = Math.sin((mix * Math.PI) / 2);
    const fb = v('feedback') / 100;
    const depth = v('depth') / 100;
    const zero = v('mode') >= 0.5;
    const center = v('delay') / 1000;
    /** The comb with the copy `delay` seconds late: the sound plus the copy, the copy going round again. */
    const comb = (delay: number) => {
      const out = new Float64Array(FREQS.length);
      for (let i = 0; i < FREQS.length; i++) {
        const w = 2 * Math.PI * (FREQS[i] as number) * delay;
        // the copy: e^(-jw) / (1 - fb e^(-jw))
        const dr = 1 - fb * Math.cos(w);
        const di = fb * Math.sin(w);
        const den = dr * dr + di * di;
        const cr = (Math.cos(w) * dr - -Math.sin(w) * di) / den;
        const ci = (-Math.sin(w) * dr - Math.cos(w) * di) / den;
        const re = dry + wet * cr;
        const im = wet * ci;
        out[i] = 10 * Math.log10(re * re + im * im + 1e-9);
      }
      return out;
    };
    const short = zero ? Math.max(2e-5, center * (1 - depth)) : center * 2 ** (-2 * depth);
    const long = zero ? center * (1 + depth) : center * 2 ** (2 * depth);
    for (const d of [short, long]) {
      trace(ctx, comb(d), width, FL_H, 14, -36);
      ctx.strokeStyle = `rgba(${AMBER},0.35)`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    trace(ctx, comb(center), width, FL_H, 14, -36);
    glow(ctx, CYAN, 1.6);
    ctx.font = FONT;
    ctx.fillStyle = LABEL;
    ctx.fillText(`${(short * 1000).toFixed(2)} – ${(long * 1000).toFixed(1)} ms`, 6, 13);
  }, [params, width]);
  return <canvas ref={ref} role="img" aria-label="Flanger" style={{ display: 'block', width, height: FL_H }} />;
}

// ---- Vocoder ----

const VC_H = 130;

/** The Vocoder's bands: how much of the voice is in each, now. */
export function VocoderView({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useScope(target, plugin.id);
  const low = paramValue('vocoder', plugin.params, 'low');
  const high = Math.max(paramValue('vocoder', plugin.params, 'high'), low * 2);
  useFrame(() => {
    const ctx = prepare(ref.current, width, VC_H, true);
    if (!ctx) return false;
    const scope = engine.pluginScope(plugin.id);
    freqFace(ctx, width, VC_H);
    const count = scope ? clamp(Math.round(scope[0] as number), 0, VOCODER_MAX) : 0;
    let moving = false;
    for (let b = 0; b < count; b++) {
      const f = low * (high / low) ** (count > 1 ? b / (count - 1) : 0);
      const half = (Math.log(high / low) / Math.log(HIGH / LOW) / Math.max(1, count - 1)) * width * 0.4;
      const level = scope ? clamp(scope[1 + b] as number, 0, 1) : 0;
      if (level > 0.01) moving = true;
      const x = fx(f, width);
      const h = level * (VC_H - 26);
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(x - half, 6, half * 2, VC_H - 26);
      const g = ctx.createLinearGradient(0, VC_H - 20 - h, 0, VC_H - 20);
      g.addColorStop(0, `rgba(${CYAN},0.95)`);
      g.addColorStop(1, `rgba(${CYAN},0.25)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - half, VC_H - 20 - h, half * 2, h);
    }
    return moving;
  });
  return (
    <canvas
      ref={ref}
      className="scope-canvas"
      role="img"
      aria-label="Vocoder"
      style={{ display: 'block', width, height: VC_H }}
    />
  );
}

// ---- Amp ----

const AMP_H = 140;

/** The Amp: its cabinet's response with the microphone where it stands, and beside it how its stages flatten a note off as it's pushed. */
export function AmpView({ params, width, sr }: { params: Record<string, number>; width: number; sr: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, AMP_H, true);
    if (!ctx) return;
    const v = (id: string) => paramValue('amp', params, id);
    const square = Math.min(AMP_H, Math.round(width * 0.3));
    const cw = width - square - 8;
    freqFace(ctx, cw, AMP_H);
    const cab = Math.round(v('cabinet'));
    const curve = cabinetResponse(cab, v('mic') / 100, FREQS, sr);
    trace(ctx, curve, cw, AMP_H, 15, -45);
    ctx.lineTo(cw, AMP_H);
    ctx.lineTo(0, AMP_H);
    ctx.closePath();
    ctx.fillStyle = `rgba(${AMBER},0.1)`;
    ctx.fill();
    trace(ctx, curve, cw, AMP_H, 15, -45);
    glow(ctx, AMBER, 1.6);
    ctx.font = FONT;
    ctx.fillStyle = LABEL;
    ctx.fillText(cab ? 'Cabinet' : 'No cabinet', 6, 13);
    // the stages: level out for level in
    const x0 = cw + 8;
    ctx.fillStyle = LCD;
    ctx.fillRect(x0, 0, square, AMP_H);
    const inputs = Float64Array.from({ length: 61 }, (_, i) => -60 + i);
    const out = ampCurve(Math.round(v('model')), v('gain'), inputs);
    const px = (db: number) => x0 + 6 + ((db + 60) / 60) * (square - 12);
    const py = (db: number) => AMP_H - 8 - ((clamp(db, -60, 6) + 60) / 66) * (AMP_H - 16);
    ctx.strokeStyle = GRID;
    ctx.beginPath();
    ctx.moveTo(px(-60), py(-60));
    ctx.lineTo(px(0), py(0));
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < inputs.length; i++) {
      if (i === 0) ctx.moveTo(px(inputs[i] as number), py(out[i] as number));
      else ctx.lineTo(px(inputs[i] as number), py(out[i] as number));
    }
    glow(ctx, CYAN, 1.6);
    ctx.fillStyle = LABEL;
    ctx.fillText('Drive', x0 + 6, 13);
  }, [params, width, sr]);
  return <canvas ref={ref} role="img" aria-label="Amp" style={{ display: 'block', width, height: AMP_H }} />;
}

// ---- the MIDI effects ----

const KB_H = 74;
const BLACK = new Set([1, 3, 6, 8, 10]);

/** A Chord Trigger's chord on middle C, on a keyboard: the key struck in blue, the notes it adds in amber. */
export function ChordView({ params, width }: { params: Record<string, number>; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, KB_H, true);
    if (!ctx) return;
    ctx.fillStyle = LCD;
    ctx.fillRect(0, 0, width, KB_H);
    const notes = new Set(chordNotes(60, chordShape(params)));
    const first = 36;
    const last = 96;
    const whites: number[] = [];
    for (let k = first; k <= last; k++) if (!BLACK.has(k % 12)) whites.push(k);
    const kw = (width - 12) / whites.length;
    const color = (k: number) => (k === 60 ? `rgb(${CYAN})` : notes.has(k) ? `rgb(${AMBER})` : null);
    whites.forEach((k, i) => {
      ctx.fillStyle = color(k) ?? '#dfe5ea';
      ctx.fillRect(6 + i * kw + 0.5, 8, kw - 1, KB_H - 16);
    });
    whites.forEach((k, i) => {
      if (!BLACK.has((k + 1) % 12) || k + 1 > last) return;
      ctx.fillStyle = color(k + 1) ?? '#15191e';
      ctx.fillRect(6 + (i + 1) * kw - kw * 0.3, 8, kw * 0.6, (KB_H - 16) * 0.62);
    });
  }, [params, width]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="The chord middle C plays"
      style={{ display: 'block', width, height: KB_H }}
    />
  );
}

const RP_H = 84;

/** A Note Repeat's hits over two beats: when each falls, how hard, and how far it has moved in pitch. */
export function RepeatView({ params, width }: { params: Record<string, number>; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, RP_H, true);
    if (!ctx) return;
    const v = (id: string) => paramValue('repeat', params, id);
    ctx.fillStyle = LCD;
    ctx.fillRect(0, 0, width, RP_H);
    const rate = REPEAT_BEATS[Math.round(v('rate'))] ?? 0.25;
    const count = Math.round(v('count'));
    const ramp = 1 + v('ramp') / 100;
    const pitch = Math.round(v('pitch'));
    const swing = v('swing') / 100;
    const gate = Math.max(0.05, v('gate') / 100);
    const beats = 2;
    const x = (beat: number) => 8 + (beat / beats) * (width - 16);
    ctx.font = FONT;
    for (let b = 0; b <= beats * 4; b++) {
      ctx.strokeStyle = b % 4 === 0 ? 'rgba(255,255,255,0.12)' : GRID;
      ctx.beginPath();
      ctx.moveTo(Math.round(x(b / 4)) + 0.5, 0);
      ctx.lineTo(Math.round(x(b / 4)) + 0.5, RP_H);
      ctx.stroke();
    }
    const most = count === 0 ? Math.ceil(beats / rate) : count;
    for (let k = 0; k <= most; k++) {
      const at = k * rate + (k % 2 === 1 ? swing * rate * 0.5 : 0);
      if (at >= beats) break;
      const vel = Math.min(1, 0.8 * ramp ** k);
      if (vel < 0.01) break;
      const lift = clamp(k * pitch, -24, 24);
      const h = 8 + vel * (RP_H - 44);
      const py = RP_H - 12 - h - (lift / 24) * 14 - 14;
      ctx.fillStyle = k === 0 ? `rgb(${CYAN})` : `rgba(${AMBER},${0.35 + 0.65 * vel})`;
      ctx.fillRect(x(at), py + 14, Math.max(2, (x(rate * gate) - x(0)) * 0.96), h);
    }
    ctx.fillStyle = LABEL;
    ctx.fillText(count === 0 ? 'While the key is held' : `${count} after each note`, 8, RP_H - 3);
  }, [params, width]);
  return <canvas ref={ref} role="img" aria-label="Note Repeat" style={{ display: 'block', width, height: RP_H }} />;
}
