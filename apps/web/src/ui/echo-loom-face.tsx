/**
 * Echo Loom's face. Over its knobs, the machine its style is: a loop of tape running past its record
 * head and its playback heads (the heads where the echoes are), an oil can's turning drum and its
 * wipers, a bucket brigade's chain of cells, or a digital memory's grid. What comes in is written onto
 * it and travels to the heads in the echo's own time: the sound is seen on the tape. Under it, every
 * echo of a click drawn on time, left above and right below, darker the more passes it has made.
 *
 * Its plate, the machine and the faceplate's colors follow the style. The still parts (the plate, the
 * timeline) are drawn once a setting or the size changes; only the moving tape is drawn each frame,
 * and only while the song plays and the window is in sight. The audio never waits on any of it.
 */

import { ECHO_SCOPE, echoShape, echoTaps } from '@holo/engine';
import { bpmAt, ECHO_MODES, ECHO_STYLES, paramValue } from '@holo/session';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/store.ts';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import type { FaceProps } from './pro-faces.tsx';
import '../styles/echo-loom.css';

type Machine = 'tape' | 'drum' | 'bbd' | 'digital';

/** Each style's machine and faceplate: its plate, its ink and its glow. */
const LOOKS: { machine: Machine; plate: string; ink: string; glow: string; tape: string }[] = [
  { machine: 'tape', plate: '#2b211b', ink: '#f2dcc0', glow: '#f0a35a', tape: '#5a3524' }, // Studio Tape
  { machine: 'tape', plate: '#1b2620', ink: '#dcefd6', glow: '#9fd36b', tape: '#3e3426' }, // Space Heads
  { machine: 'tape', plate: '#2a1a12', ink: '#ffe2bd', glow: '#ffb04a', tape: '#4c2c1a' }, // Tube Loop
  { machine: 'drum', plate: '#141414', ink: '#efe2b8', glow: '#d9c27a', tape: '#2c2a26' }, // Oil Can
  { machine: 'bbd', plate: '#161b27', ink: '#d6deff', glow: '#ff6a5a', tape: '#232a3a' }, // Bucket Brigade
  { machine: 'digital', plate: '#172024', ink: '#c9f4ef', glow: '#5ad1c8', tape: '#1d2c30' }, // Early Digital
  { machine: 'digital', plate: '#1b1e23', ink: '#e4ecff', glow: '#8fb8ff', tape: '#242a33' }, // Clean Digital
  { machine: 'tape', plate: '#2a2520', ink: '#f6e6c4', glow: '#f0d49a', tape: '#3b2e25' }, // Worn Cassette
  { machine: 'tape', plate: '#112019', ink: '#d2f5df', glow: '#7fe0a0', tape: '#2f3a2c' }, // Dub Space
  { machine: 'digital', plate: '#1b1828', ink: '#e6defc', glow: '#b9a6ff', tape: '#272238' }, // Diffuse Digital
];

const LOOM_H = 150;
const LINE_H = 64;

/** What came in, a few times a frame-second: a ring of (time, level), to read back by age. */
class History {
  private readonly t = new Float64Array(512);
  private readonly v = new Float32Array(512);
  private at = 0;
  push(now: number, level: number): void {
    this.at = (this.at + 1) & 511;
    this.t[this.at] = now;
    this.v[this.at] = level;
  }
  /** The levels from now back `span` ms, evenly into `out` (one sweep back through what's kept; 0 before it). */
  fill(now: number, span: number, out: Float32Array): void {
    const n = out.length;
    let i = this.at;
    let seen = 0;
    for (let k = 0; k < n; k++) {
      const want = now - (k / (n - 1)) * span;
      while (seen < 511 && (this.t[i] as number) > want) {
        i = (i - 1) & 511;
        seen++;
      }
      out[k] = seen < 511 && (this.t[i] as number) > 0 ? (this.v[i] as number) : 0;
    }
  }
  clear(): void {
    this.t.fill(0);
    this.v.fill(0);
  }
}

/** A color with an alpha (#rrggbb). */
function rgba(hex: string, a: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function EchoLoomFace({ target, plugin, setting, set }: FaceProps) {
  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);
  const params = plugin.params;
  const v = (id: string) => paramValue('echoloom', params, id);
  const style = Math.round(v('style'));
  const mode = Math.round(v('mode'));
  const sync = v('sync') >= 0.5;
  const look = LOOKS[style] ?? (LOOKS[0] as (typeof LOOKS)[number]);
  const [deep, setDeep] = useState(false);
  const playing = useApp((s) => s.playing) && !plugin.bypass;
  const tempo = useApp((s) => s.project?.tempo);
  const bpm = tempo ? bpmAt(tempo, Math.max(0, engine.positionTick())) : 120;
  const beat = 60 / bpm;
  // (the machine as wide as its frame inside the faceplate)
  const box = useRef<HTMLDivElement>(null);
  const { w } = useSize(box);
  const width = Math.max(240, (w || 600) - 2);
  const shape = useMemo(() => echoShape(params, beat), [params, beat]);
  const taps = useMemo(() => echoTaps(params, beat, 4, 72), [params, beat]);
  const loomRef = useRef<HTMLCanvasElement>(null);
  const lineRef = useRef<HTMLCanvasElement>(null);
  /** The still plate under the moving tape, drawn when a setting or the size changes. */
  const still = useRef<HTMLCanvasElement | null>(null);
  const state = useRef({
    phase: 0,
    last: 0,
    drawn: '',
    history: new History(),
    levels: new Float32Array(160),
    glowL: 0,
    glowR: 0,
  });
  const name = ECHO_STYLES[style] ?? '';

  // where the playback heads are: a share of the main head's time each
  const mainS = shape.left[shape.left.length - 1]?.time ?? 0.3;
  const heads = useMemo(() => shape.left.map((h) => h.time / Math.max(1e-3, mainS)), [shape, mainS]);
  // the plate and the machine's still parts: drawn into a canvas of their own once, for each frame to start from
  useEffect(() => {
    const c = still.current ?? document.createElement('canvas');
    still.current = c;
    const ctx = prepare(c, width, LOOM_H);
    if (!ctx) return;
    drawPlate(ctx, width, LOOM_H, look, name, heads);
    state.current.drawn = '';
  }, [width, look, name, heads]);

  // the timeline: every echo of a click on time
  useEffect(() => {
    const ctx = prepare(lineRef.current, width, LINE_H, true);
    if (!ctx) return;
    drawLine(ctx, width, LINE_H, look, taps, sync ? beat : 0);
  }, [width, look, taps, sync, beat]);

  useFrame((now) => {
    const s = state.current;
    const plate = still.current;
    if (!plate?.width) return false;
    const scope = engine.pluginScope(plugin.id);
    const live = playing && !document.hidden;
    const dt = s.last ? Math.min(100, now - s.last) : 0;
    s.last = now;
    // the main head's time now (it glides), or as set
    const timeS = scope && (scope[ECHO_SCOPE.timeL] as number) > 0 ? (scope[ECHO_SCOPE.timeL] as number) / 1000 : mainS;
    const input = scope ? (scope[ECHO_SCOPE.input] as number) : 0;
    s.glowL += ((scope ? (scope[ECHO_SCOPE.wetL] as number) : 0) - s.glowL) * 0.3;
    s.glowR += ((scope ? (scope[ECHO_SCOPE.wetR] as number) : 0) - s.glowR) * 0.3;
    if (live) {
      s.history.push(now, input);
      // the tape turns once round its loop in about three echoes, never faster than the eye
      s.phase = (s.phase + dt / 1000 / Math.max(0.25, timeS * 3)) % 1;
    }
    // (a frame that would draw what's there already draws nothing)
    const key = `${live ? s.phase.toFixed(4) : 'still'}|${Math.round(s.glowL * 100)}`;
    if (key === s.drawn) return false;
    s.drawn = key;
    const ctx = prepare(loomRef.current, width, LOOM_H, true);
    if (!ctx) return false;
    ctx.drawImage(plate, 0, 0, width, LOOM_H);
    s.history.fill(now, timeS * 1000, s.levels);
    const levels = s.levels;
    const ago = (f: number) => levels[Math.round(Math.max(0, Math.min(1, f)) * (levels.length - 1))] as number;
    drawMachine(
      ctx,
      width,
      LOOM_H,
      look,
      heads,
      false,
      s.phase,
      ago,
      Math.min(1, Math.max(s.glowL, s.glowR) * 2.5),
      live,
    );
    return live;
  });

  const pick = (id: 'style' | 'mode', i: number, label: string) => set({ [id]: i }, `Echo Loom: ${label}`);
  const rhythm = mode === 3;
  return (
    <div
      className={`echo-loom m-${look.machine}`}
      style={{ '--el-plate': look.plate, '--el-ink': look.ink, '--el-glow': look.glow } as React.CSSProperties}
    >
      <div className="el-styles" role="radiogroup" aria-label="Style">
        {ECHO_STYLES.map((s, i) => (
          // biome-ignore lint/a11y/useSemanticElements: a row of lit styles, as a radio group
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={i === style}
            className={`el-style${i === style ? ' on' : ''}`}
            style={{ '--el-chip': (LOOKS[i] as (typeof LOOKS)[number]).glow } as React.CSSProperties}
            onClick={() => pick('style', i, `style ${s}`)}
          >
            <i />
            {s}
          </button>
        ))}
      </div>
      <div className="el-loom" ref={box}>
        <canvas ref={loomRef} role="img" aria-label={`${name}: the echoes on their way to the heads`} />
        <canvas ref={lineRef} role="img" aria-label="Each echo on time, left above and right below" />
      </div>
      <div className="el-bar">
        <div className="el-modes" role="radiogroup" aria-label="Mode">
          {ECHO_MODES.map((m, i) => (
            // biome-ignore lint/a11y/useSemanticElements: the modes, as a radio group
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={i === mode}
              className={`el-mode${i === mode ? ' on' : ''}`}
              onClick={() => pick('mode', i, `mode ${m}`)}
            >
              {m}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`el-sync${sync ? ' on' : ''}`}
          aria-pressed={sync}
          onClick={() =>
            set({ sync: sync ? 0 : 1 }, sync ? 'Echo Loom: free time' : 'Echo Loom: in time with the song')
          }
        >
          <i />
          {sync ? 'Notes' : 'ms'}
        </button>
        <button
          type="button"
          className={`el-deep${deep ? ' on' : ''}`}
          aria-expanded={deep}
          onClick={() => setDeep(!deep)}
        >
          {deep ? 'Front' : 'Deeper'}
        </button>
      </div>
      {!deep ? (
        <div className="el-knobs">
          <div className="el-group time">
            {sync
              ? setting('note', 72, mode === 1 ? 'Left' : 'Time')
              : setting('time', 72, mode === 1 ? 'Left' : 'Time')}
            {mode === 1 && (sync ? setting('noteR', 72, 'Right') : setting('timeR', 72, 'Right'))}
          </div>
          <div className="el-group big">
            {setting('feedback', 66)}
            {setting('mix', 54)}
          </div>
          <div className="el-group">
            {setting('saturation', 48)}
            {setting('wobble', 48)}
          </div>
          <div className="el-group">
            {setting('lowcut', 40)}
            {setting('highcut', 40)}
          </div>
        </div>
      ) : (
        <div className="el-knobs deep">
          <div className="el-group">
            <span className="el-title">Style</span>
            {setting('character', 40)}
            {setting('diffusion', 40)}
          </div>
          <div className="el-group">
            <span className="el-title">Wobble</span>
            {setting('wobbleRate', 40, 'Rate')}
            {setting('wobbleShape', 0, 'Shape')}
          </div>
          <div className={`el-group${rhythm ? '' : ' faint'}`}>
            <span className="el-title">Feel</span>
            {setting('swing', 40)}
            {setting('accent', 40)}
          </div>
          <div className="el-group">
            <span className="el-title">Level</span>
            {setting('duck', 40)}
            {setting('input', 40)}
            {setting('output', 40)}
          </div>
        </div>
      )}
    </div>
  );
}

type Look = (typeof LOOKS)[number];

/** A look's glow at 21 levels of alpha, made once (a frame picks from them rather than writing colors). */
const SHADES = new Map<string, string[]>();
function shades(hex: string): string[] {
  let out = SHADES.get(hex);
  if (!out) {
    out = Array.from({ length: 21 }, (_, i) => rgba(hex, i / 20));
    SHADES.set(hex, out);
  }
  return out;
}
/** The shade nearest `a` (0–1). */
const shade = (all: string[], a: number) => all[Math.max(0, Math.min(20, Math.round(a * 20)))] as string;

/** Where a machine's parts are, for a width: worked out the same for its still layer and its moving one. */
function tapeGeometry(w: number) {
  const r = 34;
  const cy = 64;
  const x0 = 30 + r;
  const x1 = w - 30 - r;
  const rec = x0 + 10;
  const end = x1 - 4;
  return { r, cy, x0, x1, bottom: cy + r, rec, end, span: end - rec };
}

/**
 * The machine: its still layer (drawn once into the plate, with the plate) or its moving one (each
 * frame, over it). `heads` are where the playback heads read (a share of the main head's time), `phase`
 * how far the medium has turned, `ago(f)` the level that came in a share `f` of the time ago.
 */
function drawMachine(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  look: Look,
  heads: number[],
  still: boolean,
  phase = 0,
  ago: (f: number) => number = () => 0,
  glow = 0,
  live = false,
) {
  if (look.machine === 'drum') drawDrum(ctx, w, h, look, heads, still, phase, ago, glow);
  else if (look.machine === 'bbd') drawChain(ctx, w, look, heads, still, phase, ago, glow, live);
  else if (look.machine === 'digital') drawGrid(ctx, w, h, look, heads, still, ago, glow);
  else drawTape(ctx, w, look, heads, still, phase, ago, glow);
}

/** The faceplate and the machine's still parts: brushed, with the style's name engraved. */
function drawPlate(ctx: CanvasRenderingContext2D, w: number, h: number, look: Look, name: string, heads: number[]) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, look.plate);
  g.addColorStop(1, '#0b0b0c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // brushed grain: thin lines, the same each time
  ctx.globalAlpha = 0.05;
  ctx.fillStyle = look.ink;
  for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, (y * 7919) % 5 === 0 ? 1 : 0.5);
  ctx.globalAlpha = 1;
  ctx.font = '600 10px system-ui, sans-serif';
  ctx.fillStyle = rgba(look.ink, 0.45);
  ctx.textAlign = 'right';
  ctx.fillText(name.toUpperCase(), w - 12, 16);
  ctx.textAlign = 'left';
  drawMachine(ctx, w, h, look, heads, true);
}

/** A head's body: a block with its gap, its name under it. */
function headBody(ctx: CanvasRenderingContext2D, x: number, y: number, look: Look, label: string) {
  const hw = 16;
  const g = ctx.createLinearGradient(x - hw / 2, 0, x + hw / 2, 0);
  g.addColorStop(0, '#5d5d62');
  g.addColorStop(0.5, '#c9c9cf');
  g.addColorStop(1, '#4a4a4f');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(x - hw / 2, y, hw, 18, [7, 7, 2, 2]);
  ctx.fill();
  ctx.fillStyle = '#101012';
  ctx.fillRect(x - 0.5, y, 1, 8);
  ctx.font = '9px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = rgba(look.ink, 0.55);
  ctx.fillText(label, x, y + 30);
  ctx.textAlign = 'left';
}

/** A head's lamp, lit by what it plays: a halo and a dot. */
function headLamp(ctx: CanvasRenderingContext2D, x: number, y: number, all: string[], lit: number) {
  if (lit < 0.03) return;
  ctx.fillStyle = shade(all, 0.25 * lit);
  ctx.beginPath();
  ctx.arc(x, y, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = shade(all, 0.4 + 0.6 * lit);
  ctx.beginPath();
  ctx.arc(x, y, 3, 0, Math.PI * 2);
  ctx.fill();
}

/** A tape loop: round its two guides, the record head left on the bottom run, the playback heads after it. */
function drawTape(
  ctx: CanvasRenderingContext2D,
  w: number,
  look: Look,
  heads: number[],
  still: boolean,
  phase: number,
  ago: (f: number) => number,
  glow: number,
) {
  const { r, cy, x0, x1, bottom, rec, end, span } = tapeGeometry(w);
  const at = (f: number) => rec + Math.max(0.04, Math.min(1, f)) * span;
  if (still) {
    for (const cx of [x0, x1]) {
      const face = ctx.createRadialGradient(cx - 8, cy - 10, 2, cx, cy, r - 6);
      face.addColorStop(0, '#2a2a2e');
      face.addColorStop(1, '#0a0a0c');
      ctx.fillStyle = face;
      ctx.beginPath();
      ctx.arc(cx, cy, r - 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgba(look.ink, 0.1);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r - 14, 0, Math.PI * 2);
      ctx.stroke();
    }
    // the loop itself: its edge, its oxide, a sheen along it
    ctx.beginPath();
    ctx.roundRect(x0 - r, cy - r, x1 - x0 + 2 * r, 2 * r, r);
    ctx.strokeStyle = '#050505';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.strokeStyle = look.tape;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = rgba(look.ink, 0.12);
    ctx.lineWidth = 1;
    ctx.stroke();
    headBody(ctx, rec - 22, bottom + 6, look, 'E');
    headBody(ctx, rec, bottom + 6, look, 'R');
    heads.forEach((f, i) => {
      headBody(ctx, at(f), bottom + 6, look, String(i + 1));
    });
    return;
  }
  const all = shades(look.glow);
  // the guides' spokes, turning with the tape
  ctx.strokeStyle = shade(shades(look.ink), 0.3);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const cx of [x0, x1]) {
    for (let k = 0; k < 3; k++) {
      const a = phase * Math.PI * 6 + (k * Math.PI * 2) / 3;
      ctx.moveTo(cx + Math.cos(a) * 5, cy + Math.sin(a) * 5);
      ctx.lineTo(cx + Math.cos(a) * (r - 10), cy + Math.sin(a) * (r - 10));
    }
  }
  ctx.stroke();
  // what's written on it: the bottom run, from the record head to the last playback head, as it ages
  for (let x = rec; x < end; x += 3) {
    const lvl = Math.min(1, ago((x - rec) / span) * 4);
    if (lvl < 0.03) continue;
    const hgt = 2 + 6 * lvl;
    ctx.fillStyle = shade(all, 0.18 * lvl);
    ctx.fillRect(x - 1, bottom - hgt / 2 - 4, 4, hgt + 8);
    ctx.fillStyle = shade(all, 0.3 + 0.7 * lvl);
    ctx.fillRect(x, bottom - hgt / 2, 2, hgt);
  }
  // the tape's own grain, moving with it
  ctx.fillStyle = shade(shades(look.ink), 0.18);
  for (let x = rec + ((phase * 400) % 14); x < end; x += 14) ctx.fillRect(x, bottom - 3, 1, 6);
  headLamp(ctx, rec, bottom + 19, all, Math.min(1, ago(0) * 3));
  heads.forEach((f, i) => {
    headLamp(ctx, at(f), bottom + 19, all, glow * (i === heads.length - 1 ? 1 : 0.7));
  });
}

/** An oil can: the drum turning, the record wiper at the top, the pickups round it by their times. */
function drawDrum(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  look: Look,
  heads: number[],
  still: boolean,
  phase: number,
  ago: (f: number) => number,
  glow: number,
) {
  const cx = w / 2;
  const cy = h / 2 + 4;
  const r = Math.min(h / 2 - 16, w / 4);
  const reach = Math.PI * 1.6;
  const top = -Math.PI / 2;
  const wiperAt = (a: number) => [cx + Math.cos(a) * (r + 6), cy + Math.sin(a) * (r + 6)] as const;
  if (still) {
    const g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.4, r * 0.1, cx, cy, r);
    g.addColorStop(0, '#3a3833');
    g.addColorStop(1, '#0c0c0b');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    const wiper = (a: number, label: string) => {
      const [x, y] = wiperAt(a);
      ctx.fillStyle = '#8c8a83';
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '9px system-ui, sans-serif';
      ctx.fillStyle = rgba(look.ink, 0.55);
      ctx.fillText(label, x + (Math.cos(a) >= 0 ? 8 : -14), y + 3);
    };
    wiper(top, 'R');
    heads.forEach((f, i) => {
      wiper(top + Math.min(1, f) * reach, String(i + 1));
    });
    return;
  }
  const all = shades(look.glow);
  // the charge on its rim: from the record wiper round to the last pickup, as it ages
  const segs = 64;
  ctx.lineCap = 'butt';
  for (let k = 0; k < segs; k++) {
    const lvl = Math.min(1, ago(k / segs) * 4);
    if (lvl < 0.03) continue;
    const a = top + (k / segs) * reach;
    ctx.strokeStyle = shade(all, 0.15 + 0.8 * lvl);
    ctx.lineWidth = 2 + 6 * lvl;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 5, a, a + reach / segs + 0.01);
    ctx.stroke();
  }
  // the drum's ribs, turning
  ctx.strokeStyle = shade(shades(look.ink), 0.15);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = 0; k < 12; k++) {
    const a = phase * Math.PI * 2 + (k * Math.PI) / 6;
    ctx.moveTo(cx + Math.cos(a) * r * 0.25, cy + Math.sin(a) * r * 0.25);
    ctx.lineTo(cx + Math.cos(a) * r * 0.85, cy + Math.sin(a) * r * 0.85);
  }
  ctx.stroke();
  const [rx, ry] = wiperAt(top);
  headLamp(ctx, rx, ry, all, Math.min(1, ago(0) * 3));
  heads.forEach((f) => {
    const [x, y] = wiperAt(top + Math.min(1, f) * reach);
    headLamp(ctx, x, y, all, glow);
  });
}

/** A bucket brigade: a chain of cells the charge steps along, its clock lit as it steps. */
function drawChain(
  ctx: CanvasRenderingContext2D,
  w: number,
  look: Look,
  heads: number[],
  still: boolean,
  phase: number,
  ago: (f: number) => number,
  glow: number,
  live: boolean,
) {
  const cells = Math.max(16, Math.min(48, Math.floor((w - 60) / 14)));
  const x0 = 30;
  const cw = (w - 60) / cells;
  const y = 46;
  const headX = (f: number) => x0 + Math.min(1, f) * (w - 60);
  if (still) {
    ctx.fillStyle = '#0e1119';
    for (let k = 0; k < cells; k++) ctx.fillRect(x0 + k * cw + 1, y, cw - 2, 34);
    ctx.strokeStyle = rgba(look.ink, 0.3);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y + 44);
    ctx.lineTo(w - 30, y + 44);
    ctx.stroke();
    ctx.font = '9px system-ui, sans-serif';
    ctx.fillStyle = rgba(look.ink, 0.55);
    ctx.fillText('CLK', x0 - 22, y + 34);
    heads.forEach((f, i) => {
      const x = headX(f);
      ctx.fillStyle = rgba(look.glow, 0.3);
      ctx.beginPath();
      ctx.moveTo(x, y + 46);
      ctx.lineTo(x - 5, y + 56);
      ctx.lineTo(x + 5, y + 56);
      ctx.fill();
      ctx.fillStyle = rgba(look.ink, 0.55);
      ctx.fillText(String(i + 1), x - 3, y + 68);
    });
    return;
  }
  const all = shades(look.glow);
  for (let k = 0; k < cells; k++) {
    const lvl = Math.min(1, ago((k + 0.5) / cells) * 4);
    if (lvl < 0.03) continue;
    ctx.fillStyle = shade(all, 0.15 + 0.8 * lvl);
    const fh = 30 * lvl;
    ctx.fillRect(x0 + k * cw + 3, y + 32 - fh, cw - 6, fh);
  }
  const tick = live && phase * 64 - Math.floor(phase * 64) < 0.5;
  ctx.fillStyle = tick ? look.glow : shade(all, 0.25);
  ctx.beginPath();
  ctx.arc(x0 - 12, y + 17, 4, 0, Math.PI * 2);
  ctx.fill();
  heads.forEach((f) => {
    headLamp(ctx, headX(f), y + 52, all, glow);
  });
}

/** A digital memory: a grid of words, filled as time passes, its read pointers where the heads are. */
function drawGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  look: Look,
  heads: number[],
  still: boolean,
  ago: (f: number) => number,
  glow: number,
) {
  const rows = 6;
  const cols = Math.max(16, Math.min(64, Math.floor((w - 60) / 10)));
  const x0 = 30;
  const y0 = 28;
  const cw = (w - 60) / cols;
  const ch = (h - 56) / rows;
  const n = rows * cols;
  const cell = (k: number) => [x0 + (k % cols) * cw + 1, y0 + Math.floor(k / cols) * ch + 1] as const;
  const marks = heads.map((f) => Math.min(n - 1, Math.round(Math.min(1, f) * (n - 1))));
  if (still) {
    ctx.fillStyle = '#0f1418';
    for (let k = 0; k < n; k++) {
      const [x, y] = cell(k);
      ctx.fillRect(x, y, cw - 2, ch - 2);
    }
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillStyle = rgba(look.ink, 0.5);
    ctx.fillText('W ▸', x0 - 2, y0 - 6);
    ctx.strokeStyle = rgba(look.glow, 0.5);
    ctx.lineWidth = 1;
    for (const k of marks) {
      const [x, y] = cell(k);
      ctx.strokeRect(x - 0.5, y - 0.5, cw - 1, ch - 1);
    }
    return;
  }
  const all = shades(look.glow);
  for (let k = 0; k < n; k++) {
    const lvl = Math.min(1, ago(k / (n - 1)) * 4);
    if (lvl < 0.03) continue;
    const [x, y] = cell(k);
    ctx.fillStyle = shade(all, 0.1 + 0.7 * lvl);
    ctx.fillRect(x, y, cw - 2, ch - 2);
  }
  ctx.fillStyle = shade(all, 0.5 + 0.5 * glow);
  for (const k of marks) {
    const [x, y] = cell(k);
    ctx.fillRect(x, y, cw - 2, ch - 2);
  }
}

/** Each echo of a click on time: left above the line, right below, darker the more passes it has made. */
function drawLine(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  look: Look,
  taps: { time: number; side: 0 | 1; gain: number; passes: number }[],
  beat: number,
) {
  ctx.fillStyle = '#0d0d0f';
  ctx.fillRect(0, 0, w, h);
  const last = taps.length ? (taps[taps.length - 1] as (typeof taps)[number]).time : 1;
  const span = Math.min(4, Math.max(0.5, last * 1.05));
  const px = (t: number) => 12 + (t / span) * (w - 24);
  const mid = h / 2;
  // beats (in time with the song) or tenths of a second
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  const grid = beat > 0 ? beat : 0.1;
  for (let t = 0; t <= span; t += grid) ctx.fillRect(Math.round(px(t)), 4, 1, h - 8);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(12, mid, w - 24, 1);
  // the dry sound at 0
  ctx.fillStyle = rgba(look.ink, 0.6);
  ctx.fillRect(px(0) - 1, 6, 2, h - 12);
  for (const t of taps) {
    const x = px(t.time);
    const a = Math.min(1, t.gain);
    const len = (mid - 6) * Math.sqrt(a);
    const fade = 0.85 ** (t.passes - 1);
    ctx.fillStyle = rgba(look.glow, 0.25 + 0.75 * fade);
    if (t.side === 0) ctx.fillRect(x - 1.5, mid - len, 3, len);
    else ctx.fillRect(x - 1.5, mid + 1, 3, len);
  }
  ctx.font = '9px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.fillText('L', 2, 14);
  ctx.fillText('R', 2, h - 6);
  ctx.textAlign = 'right';
  ctx.fillText(`${span.toFixed(span < 2 ? 2 : 1)} s`, w - 4, h - 6);
  ctx.textAlign = 'left';
}
