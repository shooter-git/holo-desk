/**
 * Precision EQ's window: its curve over the band, drawn from each band's analog shape, with the
 * sound's spectrum behind it (before and after, as the analyzer is set), and a band to work on below.
 *
 * On the display: a double-click (or a double tap) where there's no band adds one (a cut at either
 * end, a notch near the bottom, a bell elsewhere, its gain where it was placed); a band is dragged
 * by its dot (its frequency and gain; a cut's, notch's or band pass's height is its Q), Shift for
 * finer moves; the wheel over a band sets its Q (with Alt, how far it moves with the sound);
 * Alt-click bypasses it; a double-click on it takes it away. A dynamic band shows how far it can move
 * as a shaded band and its handle, and where it is now as it plays.
 */
import {
  bandCurve,
  GAINED,
  PLACE_LEFT,
  PLACE_MID,
  PLACE_RIGHT,
  PLACE_SIDE,
  PLACE_STEREO,
  PRECISION_MOVED,
  PRECISION_POINTS,
  PRECISION_POST,
  PRECISION_PRE,
  type PrecisionBand,
  precisionBands,
  precisionCurve,
  SHAPE_BAND_PASS,
  SHAPE_HIGH_CUT,
  SHAPE_LOW_CUT,
  SHAPE_NOTCH,
} from '@holo/engine';
import {
  type Op,
  type ParamDef,
  type Plugin,
  PRECISION_ANALYZER,
  PRECISION_BANDS,
  PRECISION_PLACES,
  PRECISION_RANGES,
  PRECISION_SHAPES,
  PRECISION_SLOPES,
  paramValue,
  pluginDef,
} from '@holo/session';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { apply, beginGesture, endGesture, gestureChange } from '../app/actions.ts';
import { engine } from '../audio/engine.ts';
import { startDrag } from './controls.tsx';
import { prepare, useFrame } from './frame.ts';
import { glass } from './plugin-look.ts';

const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
const RANGES = [3, 6, 12, 30];
/** The analyzer's lean (dB an octave around 1 kHz): an even mix reads level. */
const TILT = 4.5;
/** Each place's curve's color: both sides, left, right, middle, side. */
const PLACE_COLORS = ['#a6ecff', '#c9f59a', '#ff9d8a', '#a6ecff', '#ffc56b'];
const PLACE_SHORT = ['', 'L', 'R', 'M', 'S'];

/** A band's color, by its number: spread around the wheel so neighbours differ. */
export function precisionColor(n: number): string {
  const hue = ((n - 1) * 137.5) % 360;
  return `hsl(${hue.toFixed(0)} 80% 66%)`;
}

const X_LO = 20;
const X_HI = 20000;
const FREQS = Float64Array.from({ length: 260 }, (_, i) => X_LO * (X_HI / X_LO) ** (i / 259));
const POINT_FREQS = Float64Array.from(
  { length: PRECISION_POINTS },
  (_, i) => 20 * 1000 ** (i / (PRECISION_POINTS - 1)),
);

interface Props {
  target: string;
  plugin: Plugin;
  width: number;
  phone: boolean;
  /** One of the plugin's settings as a knob (the window's own, with its undo step). */
  knob: (def: ParamDef, value: number, label: string, color?: string) => ReactNode;
}

export function PrecisionEqView({ target, plugin, width, phone, knob }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const params = plugin.params;
  const v = (id: string) => paramValue('precisioneq', params, id);
  const def = pluginDef('precisioneq');
  const H = phone ? 230 : 300;
  const range = RANGES[Math.round(v('display'))] ?? 12;
  const analyzer = Math.round(v('analyzer'));
  const bands = useMemo(() => precisionBands(params), [params]);
  const [selected, setSelected] = useState<number | null>(null);
  const sel = bands.find((b) => b.n === selected) ?? null;
  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);

  const x = (f: number) => (Math.log(Math.min(X_HI, Math.max(X_LO, f)) / X_LO) / Math.log(X_HI / X_LO)) * width;
  const fAt = (px: number) => X_LO * (X_HI / X_LO) ** (Math.min(width, Math.max(0, px)) / width);
  const top = 14;
  const bottom = H - 18;
  const y = (db: number) =>
    top + ((range - Math.max(-range * 1.1, Math.min(range * 1.1, db))) / (2 * range)) * (bottom - top);
  const dbAt = (py: number) => range - ((py - top) / (bottom - top)) * 2 * range;
  const nodeY = (b: PrecisionBand) => (GAINED.has(b.shape) ? y(b.gain) : y(0));

  // the curves (worked out when the settings change; only the analyzer and the moving bands animate)
  const curves = useMemo(() => {
    const places = new Set(bands.filter((b) => !b.bypass).map((b) => b.place));
    const shown: { place: number; db: Float64Array }[] = [];
    if (places.has(PLACE_LEFT) || places.has(PLACE_RIGHT)) {
      shown.push({ place: PLACE_LEFT, db: precisionCurve(params, FREQS, PLACE_LEFT) });
      shown.push({ place: PLACE_RIGHT, db: precisionCurve(params, FREQS, PLACE_RIGHT) });
    }
    if (places.has(PLACE_MID) || places.has(PLACE_SIDE)) {
      shown.push({ place: PLACE_MID, db: precisionCurve(params, FREQS, PLACE_MID) });
      shown.push({ place: PLACE_SIDE, db: precisionCurve(params, FREQS, PLACE_SIDE) });
    }
    if (!shown.length) shown.push({ place: PLACE_STEREO, db: precisionCurve(params, FREQS, PLACE_STEREO) });
    const own = bands.map((b) => ({ band: b, db: bandCurve(b, FREQS) }));
    const reach = bands
      .filter((b) => b.range !== 0)
      .map((b) => ({ band: b, db: bandCurve(b, FREQS, b.gain + b.range) }));
    return { shown, own, reach };
  }, [bands, params]);

  const state = useRef({
    drawn: '',
    seen: 0,
    pre: new Float32Array(PRECISION_POINTS),
    post: new Float32Array(PRECISION_POINTS),
  });
  useLayoutEffect(() => {
    state.current.drawn = '';
  });
  useFrame((now) => {
    const s = state.current;
    const scope = engine.pluginScope(plugin.id);
    if (scope) s.seen = now;
    const playing = scope !== null && now - s.seen < 1500;
    let moving = false;
    for (let p = 0; p < PRECISION_POINTS; p++) {
      const pre = scope && analyzer & 1 ? (scope[PRECISION_PRE + p] as number) : -160;
      const post = scope && analyzer >= 2 ? (scope[PRECISION_POST + p] as number) : -160;
      const a = (s.pre[p] as number) + (pre - (s.pre[p] as number)) * 0.4;
      const b = (s.post[p] as number) + (post - (s.post[p] as number)) * 0.4;
      if (Math.abs(a - (s.pre[p] as number)) > 0.05 || Math.abs(b - (s.post[p] as number)) > 0.05) moving = true;
      s.pre[p] = a;
      s.post[p] = b;
    }
    const moved = bands.map((b) => (scope ? (scope[PRECISION_MOVED + b.n - 1] as number) : 0));
    const key = `${moving}|${moved.map((m) => m.toFixed(2)).join(',')}|${selected}|${width}|${H}`;
    if (!moving && key === s.drawn) return playing;
    s.drawn = key;
    const ctx = prepare(ref.current, width, H, true);
    if (!ctx) return false;
    ctx.fillStyle = glass(ctx).lcd;
    ctx.fillRect(0, 0, width, H);
    // the grid: frequencies, and the gains the range shows
    ctx.lineWidth = 1;
    ctx.strokeStyle = glass(ctx).grid;
    for (const f of [
      30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000,
      8000, 9000, 10000,
    ]) {
      ctx.globalAlpha = [100, 1000, 10000].includes(f) ? 1.8 : 0.7;
      ctx.beginPath();
      ctx.moveTo(Math.round(x(f)) + 0.5, 0);
      ctx.lineTo(Math.round(x(f)) + 0.5, H);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const step = range <= 3 ? 1 : range <= 6 ? 2 : range <= 12 ? 3 : 10;
    ctx.font = FONT;
    for (let d = -range; d <= range + 1e-9; d += step) {
      ctx.strokeStyle = d === 0 ? glass(ctx).zero : glass(ctx).grid;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y(d)) + 0.5);
      ctx.lineTo(width, Math.round(y(d)) + 0.5);
      ctx.stroke();
      ctx.fillStyle = glass(ctx).label;
      ctx.textAlign = 'right';
      ctx.fillText(d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '0', width - 4, y(d) - 3);
    }
    ctx.textAlign = 'left';
    for (const [f, label] of [
      [100, '100'],
      [1000, '1k'],
      [10000, '10k'],
    ] as const)
      ctx.fillText(label, x(f) + 3, H - 5);
    // the spectrum behind: before (faint), after (brighter), leaned by TILT, −90…0 over the height
    const spec = (vals: Float32Array, fill: string, line: string | null) => {
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let p = 0; p < PRECISION_POINTS; p++) {
        const f = POINT_FREQS[p] as number;
        const db = (vals[p] as number) + TILT * Math.log2(f / 1000);
        const py = H - ((Math.max(-90, Math.min(0, db)) + 90) / 90) * (H - 10);
        ctx.lineTo(x(f), py);
      }
      ctx.lineTo(width, H);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (line) {
        ctx.strokeStyle = line;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };
    if (analyzer & 1) spec(s.pre, 'rgba(255,255,255,0.045)', null);
    if (analyzer >= 2) spec(s.post, 'rgba(92,184,255,0.10)', 'rgba(120,214,255,0.35)');
    const trace = (db: ArrayLike<number>) => {
      ctx.beginPath();
      for (let i = 0; i < FREQS.length; i++) {
        const px = (i / (FREQS.length - 1)) * width;
        if (i === 0) ctx.moveTo(px, y(db[i] as number));
        else ctx.lineTo(px, y(db[i] as number));
      }
    };
    // each dynamic band's reach, shaded between where it stands and as far as it can move
    for (const { band, db } of curves.reach) {
      const own = curves.own.find((o) => o.band.n === band.n)?.db;
      if (!own) continue;
      ctx.beginPath();
      for (let i = 0; i < FREQS.length; i++) {
        const px = (i / (FREQS.length - 1)) * width;
        if (i === 0) ctx.moveTo(px, y(own[i] as number));
        else ctx.lineTo(px, y(own[i] as number));
      }
      for (let i = FREQS.length - 1; i >= 0; i--) ctx.lineTo((i / (FREQS.length - 1)) * width, y(db[i] as number));
      ctx.closePath();
      ctx.fillStyle = withAlpha(precisionColor(band.n), band.n === selected ? 0.22 : 0.12);
      ctx.fill();
    }
    // each band's own shape, thin, the chosen one brighter
    for (const { band, db } of curves.own) {
      trace(db);
      ctx.strokeStyle = withAlpha(precisionColor(band.n), band.bypass ? 0.15 : band.n === selected ? 0.9 : 0.4);
      ctx.lineWidth = band.n === selected ? 1.6 : 1;
      ctx.stroke();
    }
    // a dynamic band where it is now, as it plays
    bands.forEach((band, i) => {
      const m = moved[i] as number;
      if (!band.range || Math.abs(m) < 0.05) return;
      trace(bandCurve(band, FREQS, band.gain + m));
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = precisionColor(band.n);
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.setLineDash([]);
    });
    // the curve(s): what plays
    for (const { place, db } of curves.shown) {
      trace(db);
      const rgb = PLACE_COLORS[place] ?? '#a6ecff';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = withAlpha(rgb, 0.16);
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.strokeStyle = rgb;
      ctx.lineWidth = 2;
      if (place === PLACE_SIDE || place === PLACE_RIGHT) ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (curves.shown.length > 1) {
      ctx.font = FONT;
      let at = 8;
      for (const { place } of curves.shown) {
        ctx.fillStyle = PLACE_COLORS[place] ?? '#fff';
        const word = (PRECISION_PLACES[place] ?? '') as string;
        ctx.fillText(word, at, 12);
        at += ctx.measureText(word).width + 10;
      }
    }
    // the bands' dots: number, color, where they work; bypassed ones hollow
    for (const band of bands) {
      const bx = x(band.freq);
      const by = nodeY(band);
      const color = precisionColor(band.n);
      if (band.range) {
        const ry = y(band.gain + band.range);
        ctx.strokeStyle = withAlpha(color, 0.6);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx, ry);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(bx, ry - 5);
        ctx.lineTo(bx + 5, ry);
        ctx.lineTo(bx, ry + 5);
        ctx.lineTo(bx - 5, ry);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(bx, by, band.n === selected ? 9 : 7.5, 0, Math.PI * 2);
      if (band.bypass) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = band.n === selected ? '#fff' : glass(ctx).lcd;
        ctx.lineWidth = band.n === selected ? 2 : 1.5;
        ctx.stroke();
      }
      ctx.fillStyle = band.bypass ? color : glass(ctx).lcd;
      ctx.font = '700 9px Inter Variable, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(band.n), bx, by + 3.2);
      const tag = PLACE_SHORT[band.place];
      if (tag) {
        ctx.fillStyle = PLACE_COLORS[band.place] ?? '#fff';
        ctx.font = '700 8.5px Inter Variable, system-ui, sans-serif';
        ctx.fillText(tag, bx, by + 19);
      }
      ctx.textAlign = 'left';
    }
    if (!bands.length) {
      ctx.fillStyle = glass(ctx).label;
      ctx.font = '600 12px Inter Variable, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(phone ? 'Double-tap to add a band' : 'Double-click to add a band', width / 2, H / 2 - 12);
      ctx.textAlign = 'left';
    }
    return playing || moving;
  });

  const set = (patch: Record<string, number>, label: string) =>
    apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { params: patch } } satisfies Op], label);

  /** The band under a point (its dot, or a dynamic band's reach handle), nearest first. */
  const hit = (px: number, py: number): { band: PrecisionBand; reach: boolean } | null => {
    let best: { band: PrecisionBand; reach: boolean } | null = null;
    let dist = phone ? 22 : 14;
    for (const band of bands) {
      const bx = x(band.freq);
      const d = Math.hypot(bx - px, nodeY(band) - py);
      if (d < dist) {
        dist = d;
        best = { band, reach: false };
      }
      if (band.range) {
        const r = Math.hypot(bx - px, y(band.gain + band.range) - py);
        if (r < dist) {
          dist = r;
          best = { band, reach: true };
        }
      }
    }
    return best;
  };

  /** A new band where a double-click (or tap) lands: its shape by where. */
  const add = (px: number, py: number) => {
    const free = Array.from({ length: PRECISION_BANDS }, (_, i) => i + 1).find(
      (n) => Math.round(paramValue('precisioneq', params, `t${n}`)) === 0,
    );
    if (!free) return;
    const freq = Math.round(fAt(px) * 10) / 10;
    const gain = Math.round(dbAt(py) * 10) / 10;
    const edge = px / width;
    const shape = edge < 0.06 ? SHAPE_LOW_CUT : edge > 0.94 ? SHAPE_HIGH_CUT : py > y(-range * 0.8) ? SHAPE_NOTCH : 1;
    const patch: Record<string, number> = {
      [`t${free}`]: shape,
      [`f${free}`]: freq,
      [`g${free}`]: shape === 1 ? Math.max(-30, Math.min(30, gain)) : 0,
      [`q${free}`]: shape === SHAPE_NOTCH ? 4 : shape === 1 ? 1 : Math.SQRT1_2,
      [`s${free}`]: shape === SHAPE_LOW_CUT || shape === SHAPE_HIGH_CUT ? 3 : 1,
      [`w${free}`]: 0,
      [`d${free}`]: 0,
      [`h${free}`]: -80,
      [`e${free}`]: 0,
      [`x${free}`]: 0,
    };
    set(patch, `Precision EQ: band ${free} added`);
    setSelected(free);
  };

  const remove = (n: number) => {
    set({ [`t${n}`]: 0, [`d${n}`]: 0 }, `Precision EQ: band ${n} taken away`);
    if (selected === n) setSelected(null);
  };

  const lastTap = useRef({ at: 0, x: 0, y: 0 });

  return (
    <div className="precision-eq" style={{ width }}>
      <div className="precision-tools">
        <label className="precision-tool">
          <span className="muted">Range</span>
          <select
            className="select"
            value={Math.round(v('display'))}
            onChange={(e) => set({ display: Number(e.target.value) }, 'Precision EQ: display range')}
          >
            {PRECISION_RANGES.map((r, i) => (
              <option key={r} value={i}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="precision-tool">
          <span className="muted">Analyzer</span>
          <select
            className="select"
            value={analyzer}
            onChange={(e) => set({ analyzer: Number(e.target.value) }, 'Precision EQ: analyzer')}
          >
            {PRECISION_ANALYZER.map((r, i) => (
              <option key={r} value={i}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <span className="muted precision-hint">
          {phone
            ? 'Double-tap to add · drag a band · tap to choose it'
            : 'Double-click: add · drag · wheel: Q (Alt: range) · Alt-click: bypass · double-click a band: remove'}
        </span>
      </div>
      <canvas
        ref={ref}
        role="img"
        aria-label="Precision EQ curve"
        tabIndex={0}
        style={{ display: 'block', width, height: H, touchAction: 'none', cursor: 'crosshair' }}
        onKeyDown={(e) => {
          if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
            e.preventDefault();
            remove(selected);
          }
        }}
        onWheel={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const h = hit(e.clientX - rect.left, e.clientY - rect.top);
          if (!h) return;
          e.preventDefault();
          const b = h.band;
          if (e.altKey && GAINED.has(b.shape)) {
            const now = paramValue('precisioneq', params, `d${b.n}`);
            set({ [`d${b.n}`]: clamp(now - Math.sign(e.deltaY) * 0.5, -30, 30) }, `Precision EQ: band ${b.n} range`);
          } else {
            const now = paramValue('precisioneq', params, `q${b.n}`);
            set({ [`q${b.n}`]: clamp(now * 2 ** (-e.deltaY / 600), 0.025, 40) }, `Precision EQ: band ${b.n} Q`);
          }
          setSelected(b.n);
        }}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - rect.left;
          const py = e.clientY - rect.top;
          const h = hit(px, py);
          // a double tap or click: a band away, or one added
          const t = lastTap.current;
          const double = e.timeStamp - t.at < 320 && Math.hypot(px - t.x, py - t.y) < 18;
          lastTap.current = { at: e.timeStamp, x: px, y: py };
          if (double) {
            lastTap.current.at = 0;
            if (h && !h.reach) remove(h.band.n);
            else if (!h) add(px, py);
            return;
          }
          if (!h) {
            setSelected(null);
            return;
          }
          const b = h.band;
          setSelected(b.n);
          if (e.altKey) {
            set({ [`x${b.n}`]: b.bypass ? 0 : 1 }, `Precision EQ: band ${b.n} ${b.bypass ? 'on' : 'bypassed'}`);
            return;
          }
          // dragging: a dot moves frequency and gain (a cut's, notch's or band pass's height is its Q);
          // a reach handle moves how far it goes
          const raw = (id: string) => paramValue('precisioneq', params, `${id}${b.n}`);
          let bx = x(raw('f'));
          let by = h.reach ? y(raw('g') + raw('d')) : nodeY(b);
          const q0 = raw('q');
          let lift = 0;
          const gained = GAINED.has(b.shape);
          const heightIsQ = [SHAPE_LOW_CUT, SHAPE_HIGH_CUT, SHAPE_NOTCH, SHAPE_BAND_PASS].includes(b.shape);
          startDrag(e, {
            onStart: () => beginGesture(`Precision EQ: band ${b.n}`),
            onMove: (dx, dy, ev) => {
              const k = ev.shiftKey ? 0.25 : 1;
              const patch: Record<string, number> = {};
              if (h.reach) {
                by = Math.max(top, Math.min(bottom, by + dy * k));
                patch[`d${b.n}`] = round1(clamp(dbAt(by) - raw('g'), -30, 30));
              } else {
                bx = Math.max(0, Math.min(width, bx + dx * k));
                patch[`f${b.n}`] = Math.round(fAt(bx) * 10) / 10;
                if (gained) {
                  by = Math.max(top, Math.min(bottom, by + dy * k));
                  patch[`g${b.n}`] = round1(clamp(dbAt(by), -30, 30));
                } else if (heightIsQ) {
                  lift += dy * k;
                  patch[`q${b.n}`] = Math.round(clamp(q0 * 2 ** (-lift / 60), 0.025, 40) * 1000) / 1000;
                }
              }
              gestureChange([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { params: patch } } satisfies Op]);
            },
            onEnd: endGesture,
          });
        }}
      />
      {sel && def ? (
        <div className="precision-band">
          <div className="precision-band-head">
            <span className="peq-num" style={{ background: precisionColor(sel.n) }}>
              {sel.n}
            </span>
            <select
              className="select"
              aria-label={`Band ${sel.n} shape`}
              value={sel.shape}
              onChange={(e) => set({ [`t${sel.n}`]: Number(e.target.value) }, `Precision EQ: band ${sel.n} shape`)}
            >
              {PRECISION_SHAPES.map((s, i) =>
                i === 0 ? null : (
                  <option key={s} value={i}>
                    {s}
                  </option>
                ),
              )}
            </select>
            <select
              className="select"
              aria-label={`Band ${sel.n} slope`}
              value={Math.round(v(`s${sel.n}`))}
              onChange={(e) => set({ [`s${sel.n}`]: Number(e.target.value) }, `Precision EQ: band ${sel.n} slope`)}
            >
              {PRECISION_SLOPES.map((s, i) =>
                s === 'Brickwall' && sel.shape !== SHAPE_LOW_CUT && sel.shape !== SHAPE_HIGH_CUT ? null : (
                  <option key={s} value={i}>
                    {s === 'Brickwall' ? s : `${s} dB/oct`}
                  </option>
                ),
              )}
            </select>
            <div className="seg" role="radiogroup" aria-label={`Band ${sel.n}: where it works`}>
              {PRECISION_PLACES.map((p, i) => (
                // biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={sel.place === i}
                  title={p}
                  className={`btn tight${sel.place === i ? ' on' : ''}`}
                  onClick={() => set({ [`w${sel.n}`]: i }, `Precision EQ: band ${sel.n} ${p}`)}
                >
                  {i === 0 ? 'LR' : PLACE_SHORT[i]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`btn tight${sel.bypass ? ' on' : ''}`}
              onClick={() => set({ [`x${sel.n}`]: sel.bypass ? 0 : 1 }, `Precision EQ: band ${sel.n} bypass`)}
            >
              Bypass
            </button>
            <button type="button" className="btn tight" onClick={() => remove(sel.n)}>
              Remove
            </button>
          </div>
          <div className="precision-band-knobs">
            {(['f', 'g', 'q', 'd', 'h'] as const).map((k) => {
              const p = def.params.find((d) => d.id === `${k}${sel.n}`);
              if (!p) return null;
              const off = (k === 'g' || k === 'd' || k === 'h') && !GAINED.has(sel.shape);
              const label = { f: 'Freq', g: 'Gain', q: 'Q', d: 'Dynamic', h: 'Threshold' }[k];
              return (
                <div key={k} className={`precision-knob${off || (k === 'h' && sel.range === 0) ? ' dim' : ''}`}>
                  {knob(p, paramValue('precisioneq', params, p.id), label, precisionColor(sel.n))}
                </div>
              );
            })}
            {sel.range !== 0 && (
              <button
                type="button"
                className={`btn tight${sel.keyed ? ' on' : ''}`}
                title="This band listens to the side chain, not its own sound"
                onClick={() => set({ [`e${sel.n}`]: sel.keyed ? 0 : 1 }, `Precision EQ: band ${sel.n} side chain`)}
              >
                Side chain
              </button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

/** A color (#rrggbb or hsl(…)) at an alpha. */
function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('#')) {
    const n = Number.parseInt(color.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  return color.replace('hsl(', 'hsl(').replace(')', ` / ${alpha})`);
}
