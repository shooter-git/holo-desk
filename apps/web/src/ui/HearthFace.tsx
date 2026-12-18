/**
 * Hearth's face: an enameled faceplate with an arched window, the valves glowing behind it (brighter as
 * Drive rises and as the sound heats them), and between them a dial whose needle reads Heat against
 * its sweet spot. Under the window the three big controls; behind them, a page for the tone, Hot, Auto
 * gain and the noise.
 *
 * The audio never pays for it: the glass, the valves and the dial are drawn once for a size, onto a
 * canvas of their own; a frame only lays that down again, with the glow and the needle over it, when
 * one of them has moved, at the screen's pace and only while the window is open and seen.
 */
import { HEARTH_SWEET } from '@holo/engine';
import { type Plugin, paramValue } from '@holo/session';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import '../styles/hearth.css';

interface Props {
  target: string;
  plugin: Plugin;
  setting: (id: string, size: number, label?: string) => ReactNode;
}

/** The dial's span (Heat, dB) and its height in the window. */
const LO = -20;
const HI = 12;
const H = 184;
/** The needle's sweep either side of upright (radians). */
const SWEEP = (52 * Math.PI) / 180;

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const angleOf = (db: number) => -SWEEP + ((clamp(db, LO, HI) - LO) / (HI - LO)) * 2 * SWEEP;

/** Where Heat is: under the sweet spot, in it, over it (on toward distortion), or past where it's plainly hot. */
type Zone = 'cool' | 'sweet' | 'warm' | 'hot';
function zoneOf(heat: number): Zone {
  if (heat < HEARTH_SWEET.from) return 'cool';
  if (heat <= HEARTH_SWEET.to) return 'sweet';
  return heat < HEARTH_SWEET.hot ? 'warm' : 'hot';
}
const ZONE_WORDS: Record<Zone, string> = {
  cool: 'Cool: push it harder',
  sweet: 'In the sweet spot',
  warm: 'Warm and thick',
  hot: 'Hot: breaking up',
};

// ---- the still picture: the glass, the valves' insides, the dial ----

interface Geometry {
  w: number;
  valves: number[];
  valveW: number;
  valveH: number;
  base: number;
  cx: number;
  cy: number;
  r: number;
}

function geometry(w: number): Geometry {
  const valveW = clamp(w * 0.09, 34, 50);
  const r = clamp(Math.min(H - 66, w * 0.24), 70, 118);
  return {
    w,
    valves: [w * 0.14, w * 0.86],
    valveW,
    valveH: clamp(H - 44, 100, 140),
    base: H - 14,
    cx: w / 2,
    cy: H - 16,
    r,
  };
}

function drawValve(ctx: CanvasRenderingContext2D, x: number, g: Geometry): void {
  const { valveW: vw, valveH: vh, base } = g;
  const top = base - vh;
  // its socket, dark and a little shiny
  const sock = ctx.createLinearGradient(0, base - 6, 0, base + 10);
  sock.addColorStop(0, '#2a211c');
  sock.addColorStop(1, '#0c0908');
  ctx.fillStyle = sock;
  ctx.beginPath();
  ctx.roundRect(x - vw * 0.62, base - 6, vw * 1.24, 14, 4);
  ctx.fill();
  // the glass: a capsule, its top a dome with the getter's silver
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x - vw / 2, base - 4);
  ctx.lineTo(x - vw / 2, top + vw / 2);
  ctx.arc(x, top + vw / 2, vw / 2, Math.PI, 0);
  ctx.lineTo(x + vw / 2, base - 4);
  ctx.closePath();
  const glass = ctx.createLinearGradient(x - vw / 2, 0, x + vw / 2, 0);
  glass.addColorStop(0, 'rgba(255,240,220,0.10)');
  glass.addColorStop(0.5, 'rgba(255,240,220,0.03)');
  glass.addColorStop(1, 'rgba(255,240,220,0.08)');
  ctx.fillStyle = glass;
  ctx.fill();
  ctx.clip();
  const getter = ctx.createRadialGradient(x, top + vw * 0.35, 1, x, top + vw * 0.35, vw * 0.7);
  getter.addColorStop(0, 'rgba(190,190,200,0.55)');
  getter.addColorStop(0.6, 'rgba(120,110,120,0.25)');
  getter.addColorStop(1, 'rgba(60,50,60,0)');
  ctx.fillStyle = getter;
  ctx.fillRect(x - vw, top, 2 * vw, vw);
  // the micas, and the plate: two grey boxes with their seams
  const pTop = top + vw * 0.95;
  const pH = vh * 0.48;
  ctx.fillStyle = 'rgba(210,200,190,0.22)';
  ctx.fillRect(x - vw * 0.42, pTop - 4, vw * 0.84, 2);
  ctx.fillRect(x - vw * 0.42, pTop + pH + 2, vw * 0.84, 2);
  for (const side of [-1, 1]) {
    const px = x + side * vw * 0.2;
    const plate = ctx.createLinearGradient(px - vw * 0.14, 0, px + vw * 0.14, 0);
    plate.addColorStop(0, '#3b3a3c');
    plate.addColorStop(0.5, '#6a686b');
    plate.addColorStop(1, '#2e2d30');
    ctx.fillStyle = plate;
    ctx.fillRect(px - vw * 0.14, pTop, vw * 0.28, pH);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(px - 0.75, pTop + 3, 1.5, pH - 6);
  }
  // the leads down to the pins
  ctx.strokeStyle = 'rgba(200,190,170,0.35)';
  ctx.lineWidth = 1;
  for (let k = -2; k <= 2; k++) {
    ctx.beginPath();
    ctx.moveTo(x + k * vw * 0.1, pTop + pH + 4);
    ctx.lineTo(x + k * vw * 0.13, base - 4);
    ctx.stroke();
  }
  ctx.restore();
  // a highlight down its edge
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x - vw * 0.34, base - 10);
  ctx.lineTo(x - vw * 0.34, top + vw * 0.5);
  ctx.stroke();
}

function drawDial(ctx: CanvasRenderingContext2D, g: Geometry): void {
  const { cx, cy, r } = g;
  const a = (t: number) => t - Math.PI / 2;
  // its face: cream, warmer toward the middle
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 10, a(-SWEEP - 0.2), a(SWEEP + 0.2));
  ctx.arc(cx, cy, r * 0.32, a(SWEEP + 0.2), a(-SWEEP - 0.2), true);
  ctx.closePath();
  const face = ctx.createRadialGradient(cx, cy - r * 0.6, r * 0.1, cx, cy - r * 0.4, r * 1.2);
  face.addColorStop(0, '#f6ead0');
  face.addColorStop(1, '#d9c39a');
  ctx.fillStyle = face;
  ctx.fill();
  ctx.strokeStyle = '#8a6a3c';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
  // the sweet spot, a band of amber; past it, the red
  const band = (from: number, to: number, color: string, width: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, r - 6, a(angleOf(from)), a(angleOf(to)));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  band(LO, HEARTH_SWEET.from, 'rgba(70,52,30,0.35)', 2);
  band(HEARTH_SWEET.from, HEARTH_SWEET.to, '#e39a2d', 7);
  band(HEARTH_SWEET.to, HEARTH_SWEET.hot, '#d9692a', 7);
  band(HEARTH_SWEET.hot, HI, '#b4321f', 7);
  // its scale
  ctx.fillStyle = '#4a3622';
  ctx.strokeStyle = '#4a3622';
  ctx.font = `600 ${r > 100 ? 10 : 9}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let d = LO; d <= HI; d += 2) {
    const t = a(angleOf(d));
    const major = d % 4 === 0;
    const r1 = r - 11;
    const r2 = r1 - (major ? 8 : 4);
    ctx.lineWidth = major ? 1.4 : 0.9;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(t) * r1, cy + Math.sin(t) * r1);
    ctx.lineTo(cx + Math.cos(t) * r2, cy + Math.sin(t) * r2);
    ctx.stroke();
    if (major) {
      const rt = r2 - 9;
      ctx.fillText(d > 0 ? `+${d}` : `${d}`, cx + Math.cos(t) * rt, cy + Math.sin(t) * rt);
    }
  }
  // its words
  ctx.font = '800 11px system-ui, sans-serif';
  ctx.fillStyle = '#6b4a24';
  ctx.fillText('H E A T', cx, cy - r * 0.48);
  ctx.font = '600 8.5px system-ui, sans-serif';
  ctx.fillStyle = '#8a6a3c';
  const sweet = a(angleOf((HEARTH_SWEET.from + HEARTH_SWEET.to) / 2));
  ctx.save();
  ctx.translate(cx + Math.cos(sweet) * (r + 3), cy + Math.sin(sweet) * (r + 3));
  ctx.rotate(sweet + Math.PI / 2);
  ctx.fillText('SWEET SPOT', 0, 0);
  ctx.restore();
}

function drawStill(canvas: HTMLCanvasElement, g: Geometry, dpr: number): void {
  canvas.width = Math.round(g.w * dpr);
  canvas.height = Math.round(H * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // the hearth's back: soot-dark, with a little warmth at its floor
  const back = ctx.createLinearGradient(0, 0, 0, H);
  back.addColorStop(0, '#0d0907');
  back.addColorStop(1, '#1d120c');
  ctx.fillStyle = back;
  ctx.fillRect(0, 0, g.w, H);
  // a faint firebrick course behind the valves
  ctx.strokeStyle = 'rgba(120,60,35,0.12)';
  ctx.lineWidth = 1;
  for (let y = H - 8, row = 0; y > 10; y -= 14, row++) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(g.w, y + 0.5);
    ctx.stroke();
    for (let x = (row % 2) * 22; x < g.w; x += 44) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, y);
      ctx.lineTo(x + 0.5, y - 14);
      ctx.stroke();
    }
  }
  for (const x of g.valves) drawValve(ctx, x, g);
  drawDial(ctx, g);
}

/** The valves' glow (0 … 1), the needle (dB) and the hot lamp, over the still picture. */
function drawLive(
  ctx: CanvasRenderingContext2D,
  still: HTMLCanvasElement,
  g: Geometry,
  glow: number,
  needle: number,
  hot: boolean,
): void {
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(still, 0, 0, g.w, H);
  if (glow > 0.002) {
    ctx.globalCompositeOperation = 'lighter';
    for (const x of g.valves) {
      const fy = g.base - g.valveH * 0.42;
      // the heaters' orange, through the plates' seams and all round the glass
      const halo = ctx.createRadialGradient(x, fy, 2, x, fy, g.valveW * (1.1 + glow));
      halo.addColorStop(0, `rgba(255,150,60,${0.55 * glow})`);
      halo.addColorStop(0.45, `rgba(235,90,25,${0.22 * glow})`);
      halo.addColorStop(1, 'rgba(120,30,0,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(x - g.valveW * 2.2, fy - g.valveW * 2.2, g.valveW * 4.4, g.valveW * 4.4);
      const core = ctx.createLinearGradient(0, fy - g.valveH * 0.22, 0, fy + g.valveH * 0.22);
      core.addColorStop(0, 'rgba(255,170,80,0)');
      core.addColorStop(0.5, `rgba(255,190,110,${0.85 * glow})`);
      core.addColorStop(1, 'rgba(255,170,80,0)');
      ctx.fillStyle = core;
      ctx.fillRect(x - 1.6, fy - g.valveH * 0.22, 3.2, g.valveH * 0.44);
    }
    // its light on the hearth's floor
    const floor = ctx.createRadialGradient(g.cx, H + 30, 10, g.cx, H + 30, g.w * 0.6);
    floor.addColorStop(0, `rgba(255,120,40,${0.16 * glow})`);
    floor.addColorStop(1, 'rgba(255,120,40,0)');
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, g.w, H);
    ctx.globalCompositeOperation = 'source-over';
  }
  // the needle, its shadow, and its pivot's brass cap
  const t = angleOf(needle) - Math.PI / 2;
  const len = g.r - 4;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(40,25,10,0.25)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(g.cx + 2, g.cy + 2);
  ctx.lineTo(g.cx + 2 + Math.cos(t) * len, g.cy + 2 + Math.sin(t) * len);
  ctx.stroke();
  ctx.strokeStyle = '#2a1a10';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(g.cx, g.cy);
  ctx.lineTo(g.cx + Math.cos(t) * len, g.cy + Math.sin(t) * len);
  ctx.stroke();
  const cap = ctx.createRadialGradient(g.cx - 2, g.cy - 2, 1, g.cx, g.cy, 9);
  cap.addColorStop(0, '#f3d48a');
  cap.addColorStop(1, '#7a5520');
  ctx.fillStyle = cap;
  ctx.beginPath();
  ctx.arc(g.cx, g.cy, 8, 0, 2 * Math.PI);
  ctx.fill();
  // the hot lamp, top right of the dial: lit while the peaks are past the sweet spot's end
  const lx = g.cx + g.r * 0.78;
  const ly = g.cy - g.r * 0.98;
  const lamp = ctx.createRadialGradient(lx, ly, 0.5, lx, ly, hot ? 9 : 5);
  lamp.addColorStop(0, hot ? '#ffd2a0' : '#4a2018');
  lamp.addColorStop(0.5, hot ? 'rgba(255,70,30,0.9)' : '#2a120d');
  lamp.addColorStop(1, hot ? 'rgba(255,60,20,0)' : 'rgba(0,0,0,0)');
  ctx.fillStyle = lamp;
  ctx.beginPath();
  ctx.arc(lx, ly, hot ? 9 : 5, 0, 2 * Math.PI);
  ctx.fill();
  ctx.font = '800 7.5px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = hot ? '#ffb39a' : 'rgba(201,162,90,0.6)';
  ctx.fillText('HOT', lx, ly + 8);
}

/** The window: glass, valves, dial; the glow and the needle kept up at the screen's pace, while they move. */
function HearthWindow({
  target,
  plugin,
  width,
  onZone,
}: {
  target: string;
  plugin: Plugin;
  width: number;
  onZone: (z: Zone | null) => void;
}) {
  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useRef<{ el: HTMLCanvasElement; key: string } | null>(null);
  const drive = paramValue('hearth', plugin.params, 'drive');
  const hotMode = paramValue('hearth', plugin.params, 'hot') >= 0.5;
  // the heaters' own glow: as hard as Drive (and Hot) push them, nothing while bypassed
  const idle = plugin.bypass ? 0 : 0.3 + 0.55 * (drive / 10) + (hotMode ? 0.15 : 0);
  const state = useRef({ needle: LO - 2, glow: -1, heard: 0, drawn: '', zone: null as Zone | null });
  useEffect(() => {
    state.current.drawn = '';
  });
  useFrame((now) => {
    const s = state.current;
    const w = Math.round(width);
    if (w <= 0) return false;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const key = `${w}|${dpr}`;
    if (!still.current || still.current.key !== key) {
      const el = still.current?.el ?? document.createElement('canvas');
      drawStill(el, geometry(w), dpr);
      still.current = { el, key };
      s.drawn = '';
    }
    const scope = plugin.bypass ? null : engine.pluginScope(plugin.id);
    const heat = scope ? (scope[0] as number) : LO - 6;
    const peak = scope ? (scope[2] as number) : LO - 6;
    if (heat > LO - 4) s.heard = now;
    const sounding = now - s.heard < 600;
    // the needle eases (the engine's Heat already has a VU's pace) and falls to rest when stopped
    s.needle += (clamp(heat, LO - 2, HI + 1) - s.needle) * 0.3;
    // the glow warms with the sound's heat and cools after it, slower than the needle (as a heater does)
    const want = Math.min(1, idle + (sounding ? 0.3 * clamp((heat - LO) / (HI - LO), 0, 1) : 0));
    s.glow = s.glow < 0 ? want : s.glow + (want - s.glow) * (want > s.glow ? 0.08 : 0.03);
    const zone = sounding ? zoneOf(heat) : null;
    if (zone !== s.zone) {
      s.zone = zone;
      onZone(zone);
    }
    const lit = sounding && peak > HEARTH_SWEET.hot;
    const drawnKey = `${s.needle.toFixed(1)}|${s.glow.toFixed(3)}|${lit}|${key}`;
    const moving = sounding || Math.abs(s.needle - (LO - 2)) > 0.05 || Math.abs(want - s.glow) > 0.003;
    if (drawnKey === s.drawn) return moving;
    s.drawn = drawnKey;
    const ctx = prepare(canvas.current, w, H, true);
    if (!ctx) return false;
    drawLive(ctx, still.current.el, geometry(w), s.glow, s.needle, lit);
    return moving;
  });
  return (
    <canvas
      ref={canvas}
      className="hearth-canvas"
      role="img"
      aria-label="Valves glowing with the drive, and a meter of Heat against its sweet spot"
      style={{ width, height: H }}
    />
  );
}

/** Hearth's whole face: the window, the big three, and the page behind them. */
export function HearthFace({ target, plugin, setting }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const { w } = useSize(box);
  const [inside, setInside] = useState(false);
  const [zone, setZone] = useState<Zone | null>(null);
  const hot = paramValue('hearth', plugin.params, 'hot') >= 0.5;
  return (
    <div className={`hearth-face${hot ? ' is-hot' : ''}`}>
      <div className="hearth-arch" ref={box}>
        {w > 0 && <HearthWindow target={target} plugin={plugin} width={w} onZone={setZone} />}
      </div>
      <div className="hearth-plate">
        <div className="hearth-badge" aria-hidden="true">
          <span>Hearth</span>
          <small>Valve mixer-preamp</small>
        </div>
        {inside ? (
          <div className="hearth-inside">
            <div className="hearth-group">
              <span className="hearth-engrave">Tone</span>
              <div className="hearth-row">
                {setting('bass', 58)}
                {setting('treble', 58)}
              </div>
            </div>
            <div className="hearth-group">
              <span className="hearth-engrave">Character</span>
              <div className="hearth-row">
                {setting('hot', 0)}
                {setting('autoGain', 0)}
                {setting('noise', 0)}
              </div>
            </div>
          </div>
        ) : (
          <div className="hearth-front">
            <div className="hearth-side">{setting('output', 60)}</div>
            <div className={`hearth-drive${zone ? ` z-${zone}` : ''}`}>
              {setting('drive', 104)}
              <span className="hearth-zone" aria-live="polite">
                {zone ? ZONE_WORDS[zone] : 'Drive into the sweet spot'}
              </span>
            </div>
            <div className="hearth-side">{setting('mix', 60)}</div>
          </div>
        )}
        <div className="hearth-pages" role="tablist" aria-label="Hearth's pages">
          <button
            type="button"
            role="tab"
            aria-selected={!inside}
            className={inside ? '' : 'on'}
            onClick={() => setInside(false)}
          >
            Front
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inside}
            className={inside ? 'on' : ''}
            onClick={() => setInside(true)}
          >
            Inside
          </button>
        </div>
      </div>
    </div>
  );
}
