/**
 * The Level Wrecker's face: its name, the Simple / Deluxe switch, the breathing gauge, three big
 * knobs, and in Deluxe a row for Darkness, Release, Mix and the Character lights.
 *
 * The gauge makes the pumping visible: on the left a glowing lung that swells as the level control
 * rides the gain up in the gaps and clenches as a hit slams it down (its rings marked in dB); from it,
 * flowing right, the gain's last two seconds as a band of breath. It reads the plugin's own readings
 * (a handful of floats the engine already sends while the window is open) and draws on a canvas only
 * when they change, at the display's pace, and not at all while out of sight.
 */
import { WRECKER_TRAIL, WRECKER_TRAIL_AT } from '@holo/engine';
import { paramValue } from '@holo/session';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import type { FaceProps } from './pro-faces.tsx';
import './wrecker-face.css';

const H = 176;
/** The gain the gauge shows: from slammed down to ridden up (dB). */
const LO = -36;
const HI = 40;
const CHARACTERS = ['Tube', 'Wreck', 'Broken'] as const;

/** Where a gain sits on the gauge, 0 (slammed) to 1 (ridden all the way up). */
const reach = (db: number) => Math.min(1, Math.max(0, (db - LO) / (HI - LO)));

/** The glow's color at a gain: a hot red when crushed, amber at rest, a pale gold riding up. */
function heat(db: number, alpha = 1): string {
  const t = reach(db);
  const k = (LO * -1) / (HI - LO);
  // (red-orange 255,74,42 → amber 255,170,72 at 0 dB → pale gold 255,231,176)
  const [r, g, b] =
    t < k
      ? [255, 74 + (170 - 74) * (t / k), 42 + (72 - 42) * (t / k)]
      : [255, 170 + (231 - 170) * ((t - k) / (1 - k)), 72 + (176 - 72) * ((t - k) / (1 - k))];
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${alpha})`;
}

/**
 * Draws the gauge: `gain` now (dB), `trail` newest first (dB, NaN where there's none yet), `drive`
 * how hard the tubes are hit (0–1). Exported for its tests.
 */
export function drawGauge(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  gain: number,
  trail: ArrayLike<number>,
  drive: number,
  live: boolean,
): void {
  // the ground: a smoked glass, darker at its edges
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#1b1112');
  bg.addColorStop(1, '#0b0708');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  const cx = h / 2;
  const cy = h / 2;
  const rMin = 12;
  const rMax = h / 2 - 8;
  const rad = (db: number) => rMin + (rMax - rMin) * reach(db);
  // the band of breath: newest at the lung's edge, flowing right, fading as it goes
  const x0 = cx + rMax + 10;
  const span = w - x0 - 8;
  const n = trail.length;
  if (span > 20 && n > 1) {
    const mid = cy;
    const half = (db: number) => 3 + (h / 2 - 14) * reach(db);
    // (the 0 dB lines, faint)
    ctx.strokeStyle = 'rgba(255,200,140,0.12)';
    ctx.setLineDash([2, 5]);
    ctx.beginPath();
    ctx.moveTo(x0, mid - half(0));
    ctx.lineTo(x0 + span, mid - half(0));
    ctx.moveTo(x0, mid + half(0));
    ctx.lineTo(x0 + span, mid + half(0));
    ctx.stroke();
    ctx.setLineDash([]);
    const grad = ctx.createLinearGradient(x0, 0, x0 + span, 0);
    grad.addColorStop(0, heat(gain, live ? 0.85 : 0.35));
    grad.addColorStop(1, heat(gain, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < n; i++) {
      const v = trail[i] as number;
      const x = x0 + (span * i) / (n - 1);
      const y = mid - half(Number.isFinite(v) ? v : 0);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else ctx.lineTo(x, y);
    }
    for (let i = n - 1; i >= 0; i--) {
      const v = trail[i] as number;
      const x = x0 + (span * i) / (n - 1);
      ctx.lineTo(x, mid + half(Number.isFinite(v) ? v : 0));
    }
    ctx.closePath();
    ctx.fill();
    // its crest, brighter
    ctx.strokeStyle = heat(gain, live ? 0.9 : 0.3);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const v = trail[i] as number;
      const x = x0 + (span * i) / (n - 1);
      const y = mid - half(Number.isFinite(v) ? v : 0);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(240,220,200,0.4)';
    ctx.font = '600 9px var(--font, sans-serif)';
    ctx.textAlign = 'right';
    ctx.fillText('2 s', x0 + span, h - 6);
    ctx.textAlign = 'left';
    ctx.fillText('now', x0, h - 6);
  }
  // the lung's rings, marked in dB (the labels down a diagonal, to the upper left, so they spread)
  ctx.strokeStyle = 'rgba(255,214,170,0.16)';
  for (const db of [-24, -12, 0, 12, 24, 36]) {
    ctx.beginPath();
    ctx.arc(cx, cy, rad(db), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,214,170,0.5)';
  ctx.font = '600 8.5px var(--font, sans-serif)';
  ctx.textAlign = 'center';
  for (const db of [0, 24]) {
    const r = rad(db);
    const lx = cx - r * Math.SQRT1_2;
    const ly = cy - r * Math.SQRT1_2;
    ctx.fillStyle = '#0d0809';
    ctx.fillRect(lx - 11, ly - 6, 22, 11);
    ctx.fillStyle = 'rgba(255,214,170,0.55)';
    ctx.fillText(db > 0 ? `+${db}` : `${db}`, lx, ly + 3);
  }
  ctx.textAlign = 'left';
  // the lung: a glow as big as the gain, hotter as it clenches, its edge roughened by the drive
  const r = rad(gain);
  const glow = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
  glow.addColorStop(0, heat(gain, live ? 0.95 : 0.4));
  glow.addColorStop(0.7, heat(gain, live ? 0.45 : 0.15));
  glow.addColorStop(1, heat(gain, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = heat(gain, live ? 0.9 : 0.35);
  ctx.lineWidth = 1.5 + 2.5 * drive;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1;
  // the reading in its middle
  ctx.fillStyle = live ? '#fff3e6' : 'rgba(255,243,230,0.5)';
  ctx.font = '800 17px var(--font, sans-serif)';
  ctx.textAlign = 'center';
  ctx.fillText(`${gain >= 0.05 ? '+' : ''}${gain.toFixed(1)}`, cx, cy + 6);
  ctx.font = '700 8px var(--font, sans-serif)';
  ctx.fillText('dB', cx, cy + 17);
  ctx.textAlign = 'left';
}

function WreckerGauge({ target, plugin, width }: FaceProps & { width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef({ gain: 0, at: -1, drawn: '', trail: new Float32Array(WRECKER_TRAIL).fill(Number.NaN) });
  // (a new width, or new settings: drawn again on the next frame)
  useLayoutEffect(() => {
    state.current.drawn = '';
  });
  useFrame(() => {
    const s = state.current;
    const scope = engine.pluginScope(plugin.id);
    const live = scope !== null && !plugin.bypass;
    const want = live ? (scope[0] as number) : 0;
    // (a meter's swing: quick to clench, a touch slower to open)
    s.gain += (want - s.gain) * (want < s.gain ? 0.6 : 0.35);
    if (Math.abs(want - s.gain) < 0.05) s.gain = want;
    const hard = live ? (scope[2] as number) : 0;
    const key = `${s.gain.toFixed(1)}|${hard.toFixed(2)}|${width}|${live}`;
    let moved = key !== s.drawn;
    const at = live ? Math.round(scope[3] as number) : -1;
    if (live && at !== s.at) {
      // newest first, from the ring the engine keeps (which goes round in silence too: the same trail still)
      for (let i = 0; i < WRECKER_TRAIL; i++) {
        const k = (at - 1 - i + 2 * WRECKER_TRAIL) % WRECKER_TRAIL;
        const gain = scope[WRECKER_TRAIL_AT + k] as number;
        if (!(Math.abs(gain - (s.trail[i] as number)) < 0.01)) moved = true;
        s.trail[i] = gain;
      }
    }
    s.at = at;
    if (!moved) return false;
    s.drawn = key;
    const ctx = prepare(canvas.current, width, H, true);
    if (!ctx) return false;
    drawGauge(ctx, width, H, s.gain, s.trail, hard, live);
    return live;
  });
  void target;
  return <canvas ref={canvas} className="wrecker-gauge" style={{ width, height: H }} />;
}

export function WreckerFace(props: FaceProps) {
  const { target, plugin, setting, set } = props;
  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);
  const v = (id: string) => Math.round(paramValue('wrecker', plugin.params, id));
  const deluxe = v('mode') === 1;
  const character = v('character');
  const face = useRef<HTMLDivElement>(null);
  const { w } = useSize(face);
  return (
    <div className={`wrecker-face${deluxe ? ' deluxe' : ''}`} ref={face}>
      <div className="wrecker-head">
        <div className="wrecker-logo">
          <span>Level Wrecker</span>
          <small>Automatic level control, past all sense</small>
        </div>
        <div className="wrecker-mode" role="radiogroup" aria-label="Mode">
          {['Simple', 'Deluxe'].map((m, i) => (
            // biome-ignore lint/a11y/useSemanticElements: a lit mode, as a radio
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={v('mode') === i}
              className={v('mode') === i ? 'on' : ''}
              onClick={() => set({ mode: i }, `Level Wrecker: ${m.toLowerCase()}`)}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="wrecker-window">
        <WreckerGauge {...props} width={w ? Math.max(240, w - 58) : 560} />
      </div>
      <div className="wrecker-knobs">
        <div className="wrecker-knob big">
          {setting('crush', 92, '')}
          <span>Crush</span>
        </div>
        <div className="wrecker-knob big">
          {setting('distortion', 92, '')}
          <span>Distortion</span>
        </div>
        <div className="wrecker-knob">
          {setting('output', 62, '')}
          <span>Output</span>
        </div>
      </div>
      {deluxe && (
        <div className="wrecker-deluxe">
          {setting('darkness', 50)}
          {setting('release', 50)}
          {setting('mix', 50)}
          <div className="wrecker-character">
            <span>Character</span>
            <div role="radiogroup" aria-label="Character">
              {CHARACTERS.map((c, i) => (
                // biome-ignore lint/a11y/useSemanticElements: a lit character, as a radio
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={character === i}
                  className={character === i ? 'on' : ''}
                  onClick={() => set({ character: i }, `Level Wrecker: ${c.toLowerCase()}`)}
                >
                  <i />
                  {c}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
