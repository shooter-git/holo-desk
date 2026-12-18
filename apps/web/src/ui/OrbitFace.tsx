/**
 * The Orbit Filter's face: its filters' response, live (where the LFO, the rhythm and the envelope
 * have the cutoff now, a faint wake of where it just was), its motion under it (the rhythm's steps,
 * drawn and set by a finger, swung as they play; or the LFO's path as it runs), and a few big
 * controls. Its depth (the second filter, the LFO's and the rhythm's timing, the envelope's speed)
 * is on a second page.
 *
 * Nothing here runs on the audio thread. The response is worked out from the settings and the
 * cutoffs the engine reports, and drawn only when one of them has moved: at the display's rate
 * while the filter moves, not at all while it stands still.
 */

import { orbitResponse } from '@holo/engine';
import {
  type Op,
  ORBIT_CIRCUITS,
  ORBIT_MODES,
  ORBIT_MOTIONS,
  ORBIT_OCTAVES,
  ORBIT_SHAPES,
  ORBIT_SLOPES,
  ORBIT_STEPS,
  ORBIT_TYPES,
  type Plugin,
  paramValue,
} from '@holo/session';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { beginGesture, endGesture, gestureChange } from '../app/actions.ts';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import { glass } from './plugin-look.ts';
import type { FaceProps } from './pro-faces.tsx';
import './orbit-face.css';

const LOW = 20;
const HIGH = 20000;
const POINTS = 192;
const FREQS = new Float64Array(POINTS).map((_, i) => LOW * (HIGH / LOW) ** (i / (POINTS - 1)));
const fx = (f: number, w: number) => (Math.log(f / LOW) / Math.log(HIGH / LOW)) * w;
const TOP = 24;
const BOTTOM = -42;
const DISPLAY_H = 188;
const LANE_H = 92;
const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
/** How many of the cutoff's last places its wake shows. */
const WAKE = 5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A row of lit names, one of them chosen (a mode, a circuit, a response). */
function Pills({
  name,
  options,
  at,
  onPick,
  short,
}: {
  name: string;
  options: readonly string[];
  at: number;
  onPick: (i: number) => void;
  short?: readonly string[];
}) {
  return (
    <div className="orbit-pills" role="radiogroup" aria-label={name}>
      {options.map((o, i) => (
        // biome-ignore lint/a11y/useSemanticElements: a row of lit names, as a radio group
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={i === at}
          aria-label={`${name}: ${o}`}
          title={o}
          className={i === at ? 'on' : ''}
          onClick={() => onPick(i)}
        >
          {short?.[i] ?? o}
        </button>
      ))}
    </div>
  );
}

/** The response, live, with the wake of where the cutoff just was. */
function OrbitDisplay({ plugin, width }: { plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const v = (id: string) => paramValue('orbit', plugin.params, id);
  const mode = Math.round(v('mode'));
  const link = v('link') >= 0.5;
  const cutoff = v('cutoff');
  const cutoff2 = link ? cutoff * 2 ** (v('offset') / 12) : v('cutoff2');
  const res = v('resonance') / 100;
  const shape = {
    mode,
    circuit: Math.round(v('circuit')),
    type: Math.round(v('type')),
    slope: Math.round(v('slope')),
    type2: Math.round(v('type2')),
    slope2: Math.round(v('slope2')),
    res,
    res2: link ? res : v('resonance2') / 100,
  };
  const motion = Math.round(v('motion'));
  const amount = v('amount') / 100;
  const envAmount = v('envAmount') / 100;
  // (what the settings are, as one word: a change of any redraws it)
  const key = `${width}|${JSON.stringify(shape)}|${cutoff}|${cutoff2}|${motion}|${amount}|${envAmount}`;
  const last = useRef({ key: '', f1: 0, f2: 0, env: -1 });
  const wake = useRef<number[]>([]);
  const curve = useRef(new Float64Array(POINTS));
  const ghost = useRef(new Float64Array(POINTS));
  useFrame(() => {
    const scope = engine.pluginScope(plugin.id);
    const f1 = scope && (scope[0] as number) > 0 ? (scope[0] as number) : cutoff;
    const f2 = mode > 0 && scope && (scope[1] as number) > 0 ? (scope[1] as number) : cutoff2;
    const env = scope ? (scope[2] as number) : 0;
    const was = last.current;
    const moved = Math.abs(Math.log2(f1 / (was.f1 || 1))) > 0.002 || Math.abs(Math.log2(f2 / (was.f2 || 1))) > 0.002;
    // (nothing new: no drawing, but the screen's pace kept while it plays and can move)
    const live = scope !== null && (motion > 0 || envAmount !== 0);
    if (!moved && was.key === key && Math.abs(env - was.env) < 0.004) return live;
    // the wake: the cutoff's last few places, oldest first
    const w = wake.current;
    // (stopped: no wake of where it was)
    if (!scope) w.length = 0;
    else if (moved) {
      w.push(f1);
      if (w.length > WAKE) w.shift();
    }
    last.current = { key, f1, f2, env };
    const ctx = prepare(ref.current, width, DISPLAY_H, true);
    if (!ctx) return false;
    draw(ctx, f1, f2, env);
    return live;
  });

  function draw(ctx: CanvasRenderingContext2D, f1: number, f2: number, env: number) {
    const g = glass(ctx);
    const h = DISPLAY_H;
    const y = (db: number) => ((TOP - clamp(db, BOTTOM, TOP)) / (TOP - BOTTOM)) * h;
    ctx.fillStyle = g.lcd;
    ctx.fillRect(0, 0, width, h);
    // a warm light where the cutoff is, as wide as the resonance is narrow
    const cx = fx(f1, width);
    const halo = ctx.createRadialGradient(cx, y(0), 0, cx, y(0), 60 + 160 * (1 - res));
    halo.addColorStop(0, `rgba(${g.lampRgb},${0.1 + 0.14 * res})`);
    halo.addColorStop(1, `rgba(${g.lampRgb},0)`);
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, width, h);
    // the grid: octaves' landmarks, and the levels
    ctx.lineWidth = 1;
    ctx.strokeStyle = g.grid;
    ctx.beginPath();
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(fx(f, width)) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (const db of [12, -12, -24, -36]) {
      ctx.moveTo(0, Math.round(y(db)) + 0.5);
      ctx.lineTo(width, Math.round(y(db)) + 0.5);
    }
    ctx.stroke();
    ctx.strokeStyle = g.zero;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(y(0)) + 0.5);
    ctx.lineTo(width, Math.round(y(0)) + 0.5);
    ctx.stroke();
    ctx.font = FONT;
    ctx.fillStyle = g.label;
    for (const [f, label] of [
      [100, '100'],
      [1000, '1k'],
      [10000, '10k'],
    ] as const)
      ctx.fillText(label, fx(f, width) + 3, h - 5);
    // how far it is moved: the LFO's or the rhythm's reach, and the envelope's
    const reach = motion === 1 ? Math.abs(amount) * ORBIT_OCTAVES * 0.5 : 0;
    const up = (motion === 2 ? Math.max(0, amount) * ORBIT_OCTAVES : reach) + Math.max(0, envAmount) * ORBIT_OCTAVES;
    const down =
      (motion === 2 ? Math.max(0, -amount) * ORBIT_OCTAVES : reach) + Math.max(0, -envAmount) * ORBIT_OCTAVES;
    if (up + down > 0.05) {
      const lo = fx(clamp(cutoff * 2 ** -down, LOW, HIGH), width);
      const hi = fx(clamp(cutoff * 2 ** up, LOW, HIGH), width);
      const band = ctx.createLinearGradient(lo, 0, hi, 0);
      band.addColorStop(0, `rgba(${g.altRgb},0)`);
      band.addColorStop(0.5, `rgba(${g.altRgb},0.08)`);
      band.addColorStop(1, `rgba(${g.altRgb},0)`);
      ctx.fillStyle = band;
      ctx.fillRect(lo, 0, hi - lo, h);
    }
    const trace = (db: Float64Array) => {
      ctx.beginPath();
      for (let i = 0; i < POINTS; i++) {
        const px = (i / (POINTS - 1)) * width;
        if (i === 0) ctx.moveTo(px, y(db[i] as number));
        else ctx.lineTo(px, y(db[i] as number));
      }
    };
    // the wake, faint and fading
    const w = wake.current;
    for (let i = 0; i < w.length - 1; i++) {
      orbitResponse(shape, w[i] as number, f2, FREQS, ghost.current);
      trace(ghost.current);
      ctx.strokeStyle = `rgba(${g.lampRgb},${0.05 + (0.18 * (i + 1)) / w.length})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // each filter of two on its own, faintly: the first in the lamp, the second in its other color
    if (mode > 0) {
      const one = { ...shape, mode: 0 };
      orbitResponse(one, f1, f1, FREQS, ghost.current);
      trace(ghost.current);
      ctx.strokeStyle = `rgba(${g.lampRgb},0.45)`;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      orbitResponse({ ...one, type: shape.type2, slope: shape.slope2, res: shape.res2 }, f2, f2, FREQS, ghost.current);
      trace(ghost.current);
      ctx.strokeStyle = `rgba(${g.altRgb},0.7)`;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // what it does now: filled under, lit along its edge
    const db = orbitResponse(shape, f1, f2, FREQS, curve.current);
    trace(db);
    ctx.lineTo(width, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, `rgba(${g.lightRgb},0.26)`);
    fill.addColorStop(1, `rgba(${g.lightRgb},0.02)`);
    ctx.fillStyle = fill;
    ctx.fill();
    trace(db);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(${g.lampRgb},0.16)`;
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.strokeStyle = `rgba(${g.lampRgb},0.3)`;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = `rgb(${g.lightRgb})`;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    // the cutoffs, as points of light on the curve
    const dot = (f: number, rgb: string) => {
      const i = clamp(Math.round((Math.log(f / LOW) / Math.log(HIGH / LOW)) * (POINTS - 1)), 0, POINTS - 1);
      const px = fx(f, width);
      const py = y(db[i] as number);
      ctx.fillStyle = `rgba(${rgb},0.25)`;
      ctx.beginPath();
      ctx.arc(px, py, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.beginPath();
      ctx.arc(px, py, 3, 0, Math.PI * 2);
      ctx.fill();
    };
    if (mode > 0) dot(f2, g.altRgb);
    dot(f1, g.lightRgb);
    // its cutoff in words, and the envelope as a thin column at the right
    ctx.fillStyle = g.label;
    ctx.font = FONT;
    const hz = f1 >= 1000 ? `${(f1 / 1000).toFixed(f1 >= 10000 ? 1 : 2)} kHz` : `${Math.round(f1)} Hz`;
    ctx.fillText(hz, 8, 14);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(width - 8, 8, 3, h - 26);
    ctx.fillStyle = `rgb(${g.altRgb})`;
    const eh = (h - 26) * clamp(env, 0, 1);
    ctx.fillRect(width - 8, 8 + h - 26 - eh, 3, eh);
  }

  return (
    <canvas
      ref={ref}
      className="scope-canvas orbit-display"
      role="img"
      aria-label="The filter's response, as it moves"
      style={{ display: 'block', width, height: DISPLAY_H }}
    />
  );
}

/** Where each of `n` steps starts and ends across `width`, swung by `groove` (the second of each pair starts late). */
function stepEdges(n: number, groove: number, width: number): Float64Array {
  const edges = new Float64Array(n + 1);
  const pairs = Math.ceil(n / 2);
  const pw = width / (n / 2);
  const s = 0.5 + groove * 0.25;
  for (let p = 0; p < pairs; p++) {
    edges[p * 2] = p * pw;
    if (p * 2 + 1 <= n) edges[p * 2 + 1] = p * pw + pw * s;
  }
  edges[n] = width;
  return edges;
}

/**
 * The motion, under the response: the rhythm's steps (drag across them to set their levels; the
 * one playing lit), or the LFO's path as it runs, or the envelope's while nothing else moves it.
 */
function MotionLane({ target, plugin, width }: { target: string; plugin: Plugin; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const v = (id: string) => paramValue('orbit', plugin.params, id);
  const motion = Math.round(v('motion'));
  const n = Math.round(v('steps'));
  const groove = v('groove') / 100;
  const levels = Array.from({ length: ORBIT_STEPS }, (_, i) => v(`s${i + 1}`) / 100);
  const shape = Math.round(v('shape'));
  const key = `${width}|${motion}|${n}|${groove}|${levels.join(',')}|${shape}`;
  const last = useRef({ key: '', step: -2, mod: 0 });
  // (the motion's last moments, a value a frame, for the LFO's and the envelope's path)
  const trail = useRef(new Float32Array(160));
  const head = useRef(0);
  useFrame(() => {
    const scope = engine.pluginScope(plugin.id);
    const step = scope ? (scope[3] as number) : -1;
    const value = scope ? (motion === 0 ? (scope[2] as number) : (scope[4] as number)) : 0;
    const was = last.current;
    const lit = Math.floor(step);
    const moving = motion !== 2 && scope !== null && Math.abs(value - was.mod) > 1e-4;
    const live = scope !== null;
    if (was.key === key && lit === Math.floor(was.step) && !moving) return live;
    if (motion !== 2) {
      trail.current[head.current] = value;
      head.current = (head.current + 1) % trail.current.length;
    }
    last.current = { key, step, mod: value };
    const ctx = prepare(ref.current, width, LANE_H, true);
    if (!ctx) return false;
    const g = glass(ctx);
    ctx.fillStyle = g.lcd;
    ctx.fillRect(0, 0, width, LANE_H);
    ctx.font = FONT;
    if (motion === 2) {
      const edges = stepEdges(n, groove, width);
      for (let i = 0; i < n; i++) {
        const x0 = (edges[i] as number) + 2;
        const x1 = (edges[i + 1] as number) - 2;
        const level = levels[i] as number;
        const bh = Math.max(2, (LANE_H - 14) * level);
        const on = i === lit;
        // its slot, then its level
        ctx.fillStyle = i % 4 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.04)';
        ctx.fillRect(x0, 4, x1 - x0, LANE_H - 14);
        const bar = ctx.createLinearGradient(0, LANE_H - 10 - bh, 0, LANE_H - 10);
        bar.addColorStop(0, `rgba(${g.lightRgb},${on ? 1 : 0.85})`);
        bar.addColorStop(1, `rgba(${g.lampRgb},${on ? 0.9 : 0.45})`);
        ctx.fillStyle = bar;
        ctx.fillRect(x0, LANE_H - 10 - bh, x1 - x0, bh);
        if (on) {
          ctx.fillStyle = `rgba(${g.lampRgb},0.22)`;
          ctx.fillRect(x0 - 2, 2, x1 - x0 + 4, LANE_H - 10);
        }
        ctx.fillStyle = on ? `rgb(${g.lightRgb})` : g.label;
        if (x1 - x0 > 12) ctx.fillText(String(i + 1), x0 + 2, LANE_H - 1);
      }
    } else {
      // the path: oldest at the left, now at the right; the LFO swings about the middle, the envelope rises from the foot
      const t = trail.current;
      const len = t.length;
      const mid = motion === 1 ? LANE_H / 2 : LANE_H - 8;
      const span = motion === 1 ? LANE_H / 2 - 8 : LANE_H - 16;
      ctx.strokeStyle = g.grid;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(mid) + 0.5);
      ctx.lineTo(width, Math.round(mid) + 0.5);
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < len; i++) {
        const val = t[(head.current + i) % len] as number;
        const px = (i / (len - 1)) * (width - 12);
        const py = mid - clamp(val, -1, 1) * span;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(${motion === 1 ? g.lampRgb : g.altRgb},0.25)`;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = `rgb(${motion === 1 ? g.lightRgb : g.altRgb})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      const nowY = mid - clamp(value, -1, 1) * span;
      ctx.fillStyle = `rgb(${g.lightRgb})`;
      ctx.beginPath();
      ctx.arc(width - 12, nowY, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = g.label;
      ctx.fillText(motion === 1 ? (ORBIT_SHAPES[shape] ?? '') : 'Envelope', 8, 13);
    }
    return live;
  });

  // a drag across the steps sets each one it passes to where the pointer is
  const drag = useRef<{ last: number } | null>(null);
  const levelAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left;
    const edges = stepEdges(n, groove, width);
    let i = 0;
    while (i < n - 1 && x >= (edges[i + 1] as number)) i++;
    const level = Math.round(clamp((LANE_H - 10 - (e.clientY - box.top)) / (LANE_H - 14), 0, 1) * 100);
    return { i, level };
  };
  const paint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { i, level } = levelAt(e);
    const params: Record<string, number> = { [`s${i + 1}`]: level };
    // (a quick drag skips none of the steps between)
    const from = drag.current?.last ?? i;
    for (let j = Math.min(from, i); j <= Math.max(from, i); j++) params[`s${j + 1}`] = level;
    if (drag.current) drag.current.last = i;
    gestureChange([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { params } } satisfies Op]);
  };
  const steps = motion === 2;
  return (
    <canvas
      ref={ref}
      className={`scope-canvas orbit-lane${steps ? ' drag' : ''}`}
      role="img"
      aria-label={
        steps ? 'The rhythm: drag up and down across the steps to set their levels' : 'The motion, as it runs'
      }
      style={{ display: 'block', width, height: LANE_H, touchAction: steps ? 'none' : undefined }}
      onPointerDown={
        steps
          ? (e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              beginGesture('Orbit Filter: rhythm');
              drag.current = { last: levelAt(e).i };
              paint(e);
            }
          : undefined
      }
      onPointerMove={steps ? (e) => drag.current && paint(e) : undefined}
      onPointerUp={
        steps
          ? () => {
              drag.current = null;
              endGesture();
            }
          : undefined
      }
      onPointerCancel={
        steps
          ? () => {
              drag.current = null;
              endGesture();
            }
          : undefined
      }
    />
  );
}

/** A titled group of controls on the face. */
function Group({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={`orbit-group${wide ? ' wide' : ''}`}>
      <h4>{title}</h4>
      <div className="orbit-controls">{children}</div>
    </section>
  );
}

export function OrbitFace({ target, plugin, setting, set }: FaceProps) {
  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);
  const box = useRef<HTMLDivElement>(null);
  const { w } = useSize(box);
  const [page, setPage] = useState<'play' | 'depth'>('play');
  const v = (id: string) => Math.round(paramValue('orbit', plugin.params, id));
  const mode = v('mode');
  const motion = v('motion');
  const sync = v('sync') === 1;
  const link = v('link') === 1;
  const pick = (id: string, word: string) => (i: number) => set({ [id]: i }, `Orbit Filter: ${word}`);
  // (the glass inside the face's padding and its own border)
  const shown = Math.max(200, (w || 760) - 34);
  return (
    <div className="orbit-face" ref={box}>
      <div className="orbit-top">
        <div className="orbit-logo">
          <span>Orbit</span>
          <small>Rhythmic filter</small>
        </div>
        <Pills name="Mode" options={ORBIT_MODES} at={mode} onPick={pick('mode', 'mode')} />
        <Pills
          name="Circuit"
          options={ORBIT_CIRCUITS}
          at={v('circuit')}
          onPick={pick('circuit', 'circuit')}
          short={['Ladder', 'SVF', 'Sallen-Key']}
        />
        <div className="orbit-pages" role="tablist" aria-label="Page">
          {(['play', 'depth'] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={page === p}
              className={page === p ? 'on' : ''}
              onClick={() => setPage(p)}
            >
              {p === 'play' ? 'Play' : 'Depth'}
            </button>
          ))}
        </div>
      </div>
      <div className="orbit-glass">
        <OrbitDisplay plugin={plugin} width={shown} />
        <MotionLane target={target} plugin={plugin} width={shown} />
      </div>
      {page === 'play' ? (
        <div className="orbit-row">
          <Group title={mode > 0 ? 'Filter 1' : 'Filter'}>
            <div className="orbit-stack">
              <Pills
                name="Response"
                options={ORBIT_TYPES}
                at={v('type')}
                onPick={pick('type', 'response')}
                short={['LP', 'HP', 'BP', 'BR']}
              />
              <Pills
                name="Slope"
                options={ORBIT_SLOPES}
                at={v('slope')}
                onPick={pick('slope', 'slope')}
                short={['6', '12', '18', '24']}
              />
            </div>
            {setting('cutoff', 74)}
            {setting('resonance', 58)}
            {setting('drive', 44)}
          </Group>
          <Group title="Envelope">
            {setting('envAmount', 50, 'Amount')}
            {setting('sensitivity', 38)}
          </Group>
          <Group title="Motion">
            <div className="orbit-stack">
              <Pills name="Motion" options={ORBIT_MOTIONS} at={motion} onPick={pick('motion', 'motion')} />
              {motion === 1 && setting('shape', 0)}
              {motion === 1 && (sync ? setting('division', 0) : setting('rate', 34))}
              {motion === 2 && setting('stepRate', 0)}
            </div>
            {setting('amount', 58)}
            {motion === 2 ? setting('steps', 38) : setting('smooth', 38)}
            {setting('groove', 38)}
          </Group>
          <Group title="Output">
            {setting('mix', 44)}
            {setting('output', 38)}
          </Group>
        </div>
      ) : (
        <div className="orbit-row depth">
          <Group title="Filter 2" wide>
            {mode === 0 ? (
              <p className="orbit-note">Choose Series or Parallel above for a second filter.</p>
            ) : (
              <>
                <div className="orbit-stack">
                  <Pills
                    name="Response 2"
                    options={ORBIT_TYPES}
                    at={v('type2')}
                    onPick={pick('type2', 'response 2')}
                    short={['LP', 'HP', 'BP', 'BR']}
                  />
                  <Pills
                    name="Slope 2"
                    options={ORBIT_SLOPES}
                    at={v('slope2')}
                    onPick={pick('slope2', 'slope 2')}
                    short={['6', '12', '18', '24']}
                  />
                </div>
                {setting('link', 0)}
                {link ? setting('offset', 46) : setting('cutoff2', 46)}
                {!link && setting('resonance2', 46)}
                {setting('mod2', 46)}
              </>
            )}
          </Group>
          <Group title="LFO">
            {setting('sync', 0)}
            {sync ? setting('division', 0) : setting('rate', 40)}
            {setting('stereo', 40)}
          </Group>
          <Group title="Rhythm">
            {setting('steps', 40)}
            {setting('stepRate', 0)}
            {setting('smooth', 40)}
          </Group>
          <Group title="Envelope">
            {setting('attack', 40)}
            {setting('release', 40)}
          </Group>
        </div>
      )}
    </div>
  );
}
