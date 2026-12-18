/**
 * Geode's window: the inside of a split stone. Each repeat is drawn as a cluster of crystal shards, one
 * per splice, set as high or low as that repeat is shifted and as wide as its splices are long, fading
 * and darkening with every pass round; backwards splices lean and catch the light the other way, hard
 * splices are blocky, smooth ones taper to points, and with Dual the right voice grows in its own color.
 * It's drawn from the settings alone (nothing is read from the sound), once when they change; while the
 * song plays a glint crosses it in time with the echo, drawn from that picture at most thirty times a
 * second and only while the window is open.
 */
import { bpmAt, GEODE_LOCKS, type GeodeShape, geodeLag, geodeShape, lockPitch, paramValue } from '@holo/session';
import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/store.ts';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import { glass } from './plugin-look.ts';
import type { FaceProps } from './pro-faces.tsx';
import './geode.css';

const H = 196;

/** A repeatable random run (a shard's scatter, the stone's lining): the same picture for the same settings. */
function seeded(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

interface Shard {
  /** Its start and end (seconds), pitch (semitones), level (0–1), which pass, which voice. */
  t0: number;
  t1: number;
  pitch: number;
  level: number;
  pass: number;
  right: boolean;
}

/** The shards the settings make, and the time the picture spans. */
export function geodeShards(s: GeodeShape): { shards: Shard[]; span: number; lag: number } {
  const ratio = 2 ** (Math.max(Math.abs(s.pitchL), Math.abs(s.pitchR)) / 12);
  const lag = geodeLag(s.delay, s.splice, s.reverse ? Math.max(ratio, 1) : ratio, s.reverse);
  const period = Math.max(0.004, s.splice * (1 - s.fade / 2));
  const passes = s.recycle <= 0.001 ? 1 : Math.min(12, Math.max(2, Math.ceil(Math.log(0.04) / Math.log(s.recycle))));
  const span = Math.max(0.25, Math.min(passes * lag + lag * 0.7, 9 * lag + 0.5));
  const shards: Shard[] = [];
  const voices = s.pitchL === s.pitchR ? [false] : [false, true];
  for (const right of voices) {
    const step = right ? s.pitchR : s.pitchL;
    const rand = seeded(right ? 9001 : 4242);
    for (let n = 1; n <= passes; n++) {
      const start = n * lag;
      if (start > span) break;
      // each pass is shifted once more; Tone takes more of it the higher it's gone
      const pitch = step * n;
      const f = 440 * 2 ** (pitch / 12);
      const toned = 1 / Math.sqrt(1 + (f / s.tone) ** 4);
      const level = s.recycle ** (n - 1) * toned;
      if (level < 0.02) break;
      // as many splices as fill a slice of the gap, never a crowd
      const count = Math.max(1, Math.min(7, Math.round((0.85 * lag) / period)));
      let t = start;
      for (let c = 0; c < count; c++) {
        const stretch = s.spliceMod > 0 ? 1 + 0.75 * s.spliceMod * (rand() * 2 - 1) : 1;
        const len = period * stretch;
        let p = pitch;
        if (s.pitchMod > 0) p = lockPitch(pitch + s.pitchMod * (rand() * 2 - 1), s.lock);
        shards.push({ t0: t, t1: t + len * 0.92, pitch: p, level, pass: n, right });
        t += len;
      }
    }
  }
  return { shards, span, lag };
}

/** The stone's picture: its hollow, its lattice, its lining and its shards. */
function drawStone(ctx: CanvasRenderingContext2D, s: GeodeShape, w: number, ms: number): void {
  const g = glass(ctx);
  const { shards, span } = geodeShards(s);
  // as many semitones either way as the brighter passes reach (two octaves at least, five at most)
  let reach = 24;
  for (const sh of shards) if (sh.level > 0.08) reach = Math.max(reach, Math.abs(sh.pitch) + 4);
  const SPAN = Math.min(60, reach);
  const left = 26;
  const right = w - 12;
  const x = (t: number) => left + (t / span) * (right - left);
  const y = (st: number) => H / 2 - (st / SPAN) * (H / 2 - 20);
  // the hollow: near black at its walls, lit faintly from within
  ctx.fillStyle = '#09070d';
  ctx.fillRect(0, 0, w, H);
  const glow = ctx.createRadialGradient(w * 0.42, H * 0.5, 4, w * 0.42, H * 0.5, Math.max(w * 0.62, H));
  glow.addColorStop(0, `rgba(${g.lampRgb},0.2)`);
  glow.addColorStop(0.5, `rgba(${g.lampRgb},0.07)`);
  glow.addColorStop(1, `rgba(${g.lampRgb},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, H);
  // the lining: small crystals along the rim, the same every time
  const lining = seeded(77);
  for (const edge of [0, 1]) {
    for (let px = -4; px < w + 8; ) {
      const wide = 5 + lining() * 10;
      const tall = 3 + lining() * 9;
      const base = edge ? H : 0;
      const dir = edge ? -1 : 1;
      const tip = px + wide * (0.3 + lining() * 0.4);
      ctx.beginPath();
      ctx.moveTo(px, base);
      ctx.lineTo(tip, base + dir * tall);
      ctx.lineTo(px + wide, base);
      ctx.fillStyle = `rgba(${g.lampRgb},${0.06 + lining() * 0.1})`;
      ctx.fill();
      px += wide * 0.75;
    }
  }
  // the lattice: the intervals a locked pitch may land on, or the octaves
  const steps = GEODE_LOCKS[s.lock]?.steps ?? [];
  ctx.font = '600 9px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const every = SPAN > 40 ? 24 : 12;
  for (let st = -SPAN; st <= SPAN; st++) {
    const within = ((st % 12) + 12) % 12;
    const octave = within === 0;
    const allowed = steps.length ? steps.includes(within) : octave;
    if (!allowed) continue;
    const yy = Math.round(y(st)) + 0.5;
    ctx.strokeStyle = st === 0 ? `rgba(${g.lampRgb},0.3)` : `rgba(${g.lampRgb},${octave ? 0.13 : 0.06})`;
    ctx.setLineDash(octave ? [] : [2, 5]);
    ctx.beginPath();
    ctx.moveTo(left - 4, yy);
    ctx.lineTo(right, yy);
    ctx.stroke();
    if (octave && st % every === 0) {
      ctx.fillStyle = `rgba(${g.lampRgb},0.55)`;
      ctx.fillText(st === 0 ? '0' : `${st > 0 ? '+' : '−'}${Math.abs(st)}`, 4, yy);
    }
  }
  ctx.setLineDash([]);
  // the thread each voice climbs or falls by: through the middle of each pass's splices
  const tilt = Math.sign(s.pitchL || s.pitchR) * Math.min(1, Math.abs(s.pitchL || s.pitchR) / 12) * 0.22;
  for (const right of [false, true]) {
    const mine = shards.filter((sh) => sh.right === right);
    if (!mine.length) continue;
    ctx.beginPath();
    ctx.moveTo(x(0), y(0));
    let pass = 0;
    for (const sh of mine) {
      if (sh.pass === pass) continue;
      pass = sh.pass;
      ctx.lineTo(x(sh.t0), y(sh.pass * (right ? s.pitchR : s.pitchL)));
    }
    ctx.strokeStyle = `rgba(${right ? g.altRgb : g.lightRgb},0.16)`;
    ctx.setLineDash([1, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // dust: specks of light around the brighter shards
  const dust = seeded(311);
  for (const sh of shards) {
    const specks = Math.round(sh.level * 5);
    for (let i = 0; i < specks; i++) {
      const px = x(sh.t0) + (dust() - 0.2) * (x(sh.t1) - x(sh.t0)) * 1.6;
      const py = y(sh.pitch) + (dust() - 0.5) * 34;
      ctx.fillStyle = `rgba(${sh.right ? g.altRgb : g.lightRgb},${0.15 + dust() * 0.5 * sh.level})`;
      ctx.fillRect(px, py, 1.2, 1.2);
    }
  }
  // the note played: a clear seed crystal at the start
  facet(
    ctx,
    x(0) - 4,
    x(Math.min(span * 0.05, s.splice)) + 4,
    y(0),
    16,
    0,
    0.9,
    '255,255,255',
    '255,255,255',
    0.9,
    false,
  );
  // the shards, farthest passes first so the nearest sit on top; the nearest glow
  const ordered = [...shards].sort((a, b) => b.pass - a.pass);
  for (const sh of ordered) {
    const x0 = x(sh.t0);
    const x1 = Math.min(right, x(sh.t1));
    if (x1 - x0 < 1.5 || x0 > right) continue;
    const yy = y(sh.pitch);
    if (yy < -20 || yy > H + 20) continue;
    const tall = Math.max(7, 30 - sh.pass * 2) * (0.7 + 0.3 * sh.level);
    const rgb = sh.right ? g.altRgb : g.lightRgb;
    const deep = sh.right ? g.altRgb : g.lampRgb;
    ctx.shadowColor = `rgba(${rgb},${0.6 * sh.level})`;
    ctx.shadowBlur = 10 * sh.level;
    facet(ctx, x0, x1, yy, tall, s.reverse ? -tilt : tilt, s.fade, rgb, deep, Math.min(1, 0.22 + sh.level), s.reverse);
    ctx.shadowBlur = 0;
  }
  // what it's set to, in a corner
  ctx.font = '600 10px system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = `rgba(${g.lightRgb},0.8)`;
  const fmt = (st: number) => `${st > 0 ? '+' : st < 0 ? '−' : ''}${Math.abs(Math.round(st * 10) / 10)}`;
  const pitches = s.pitchL === s.pitchR ? `${fmt(s.pitchL)} st` : `L ${fmt(s.pitchL)} · R ${fmt(s.pitchR)} st`;
  const words = `${pitches} · every ${Math.round(ms)} ms${s.reverse ? ' · reversed' : ''}`;
  ctx.fillText(words, right - ctx.measureText(words).width, H - 14);
}

/**
 * One shard: a long crystal from x0 to x1 around y, its ends tapered as far as the splices fade (a
 * hard splice is a block, a smooth one a point), leaning with the pitch, its lit face toward where it
 * starts playing (the far end, backwards).
 */
function facet(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  y: number,
  tall: number,
  tilt: number,
  fade: number,
  rgb: string,
  deep: string,
  a: number,
  back: boolean,
): void {
  const w = x1 - x0;
  const taper = Math.min(w * 0.48, Math.max(1, w * 0.5 * fade));
  const lean = tilt * w;
  const half = tall / 2;
  // its outline: a point (or a square end) at each side, the top and bottom edges leaning
  const pts: [number, number][] = [
    [x0, y + lean * 0.5],
    [x0 + taper, y - half + lean * 0.5 - lean * (taper / w)],
    [x1 - taper, y - half - lean * 0.5 + lean * (taper / w)],
    [x1, y - lean * 0.5],
    [x1 - taper, y + half - lean * 0.5 + lean * (taper / w)],
    [x0 + taper, y + half + lean * 0.5 - lean * (taper / w)],
  ];
  if (fade < 0.2) {
    // (a hard splice: square ends)
    pts[0] = [x0, y - half + lean * 0.5];
    pts[3] = [x1, y + half - lean * 0.5];
    pts.splice(4, 0, [x1, y - half - lean * 0.5]);
    pts.push([x0, y + half + lean * 0.5]);
  }
  ctx.beginPath();
  for (const [i, [px, py]] of pts.entries()) {
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
  const lit = back ? x1 : x0;
  const dark = back ? x0 : x1;
  const grad = ctx.createLinearGradient(lit, y - half, dark, y + half);
  grad.addColorStop(0, `rgba(${rgb},${0.95 * a})`);
  grad.addColorStop(0.45, `rgba(${rgb},${0.42 * a})`);
  grad.addColorStop(1, `rgba(${deep},${0.22 * a})`);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = `rgba(${rgb},${0.7 * a})`;
  ctx.stroke();
  // its inner faces: two cuts across, catching the light
  if (w > 7) {
    ctx.beginPath();
    const mid = x0 + w * (back ? 0.62 : 0.38);
    ctx.moveTo(pts[0]?.[0] ?? x0, pts[0]?.[1] ?? y);
    ctx.lineTo(mid, y - half * 0.15);
    ctx.lineTo(x1 - taper * 0.5, y - half * 0.55);
    ctx.moveTo(mid, y - half * 0.15);
    ctx.lineTo(x0 + w * 0.55, y + half * 0.8);
    ctx.strokeStyle = `rgba(255,255,255,${0.32 * a})`;
    ctx.stroke();
  }
}

/** The stone, drawn when its settings or its width change; a glint crosses it while the song plays. */
function GeodeStone({ params, width, playing }: { params: Record<string, number>; width: number; playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const project = useApp((s) => s.project);
  // (a synced splice or delay at the tempo where the playhead stands)
  const bpm = project ? bpmAt(project.tempo, Math.max(0, engine.positionTick())) : 120;
  const beat = 60 / Math.max(20, bpm);
  const shape = useMemo(() => geodeShape(params, beat), [params, beat]);
  const lagMs = useMemo(() => geodeShards(shape).lag * 1000, [shape]);
  /** The drawn stone, kept to draw the glint over. */
  const still = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, H, true);
    if (!ctx || !ref.current) return;
    drawStone(ctx, shape, width, lagMs);
    const keep = still.current ?? document.createElement('canvas');
    keep.width = ref.current.width;
    keep.height = ref.current.height;
    keep.getContext('2d')?.drawImage(ref.current, 0, 0);
    still.current = keep;
  }, [shape, width, lagMs]);
  return (
    <>
      <canvas
        ref={ref}
        role="img"
        aria-label={`Geode: repeats every ${Math.round(lagMs)} milliseconds`}
        style={{ display: 'block', width, height: H }}
      />
      {playing && <Glint canvas={ref} still={still} width={width} lag={lagMs / 1000} />}
    </>
  );
}

/** A soft band of light sweeping the stone once an echo, while the song plays (at most 30 frames a second). */
function Glint({
  canvas,
  still,
  width,
  lag,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  still: RefObject<HTMLCanvasElement | null>;
  width: number;
  lag: number;
}) {
  const last = useRef(0);
  useFrame((now) => {
    if (now - last.current < 33) return true;
    last.current = now;
    const c = canvas.current;
    const img = still.current;
    if (!c || !img) return false;
    const ctx = c.getContext('2d', { alpha: false });
    if (!ctx) return false;
    const dpr = c.width / Math.max(1, width);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(img, 0, 0);
    // across the stone once every echo, never slower than a slow breath
    const cycle = Math.max(0.6, Math.min(6, lag * 2));
    const at = ((now / 1000) % cycle) / cycle;
    const band = 46 * dpr;
    const cx = -band + at * (c.width + band * 2);
    const from = Math.max(0, Math.floor(cx - band));
    const to = Math.min(c.width, Math.ceil(cx + band));
    if (to > from) {
      ctx.globalCompositeOperation = 'lighter';
      // (the stone's own picture, again, over a band: only what's lit is brightened)
      for (let k = 0; k < 3; k++) {
        const inner = band * (1 - k * 0.33);
        const a0 = Math.max(0, Math.floor(cx - inner));
        const a1 = Math.min(c.width, Math.ceil(cx + inner));
        if (a1 <= a0) continue;
        ctx.globalAlpha = 0.16;
        ctx.drawImage(img, a0, 0, a1 - a0, c.height, a0, 0, a1 - a0, c.height);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  });
  return null;
}

/** Whether the deeper settings were last left open (the next Geode window opens the same way). */
let deepOpen = false;

/**
 * Geode's face: the stone; Pitch large, with its fine tune and its lock; Splice, Delay, Recycle and
 * Mix; Reverse. Deeper, behind a fold: tempo sync, Smooth, the right voice, Tone and the scatter.
 */
export function GeodeFace({ plugin, setting }: FaceProps) {
  const playing = useApp((s) => s.playing) && !plugin.bypass;
  const glassBox = useRef<HTMLDivElement>(null);
  const { w } = useSize(glassBox);
  const [deep, setDeep] = useState(deepOpen);
  const v = (id: string) => paramValue('geode', plugin.params, id);
  const sync = v('sync') >= 0.5;
  const dual = v('dual') >= 0.5;
  const fold = () => {
    deepOpen = !deep;
    setDeep(deepOpen);
  };
  return (
    <div className="geode-face">
      <div className="geode-glass" ref={glassBox}>
        {w > 0 && <GeodeStone params={plugin.params} width={w - 6} playing={playing} />}
      </div>
      <div className="geode-front">
        <div className="geode-pitch">
          {setting('pitch', 86)}
          <div className="geode-fine">
            {setting('detune', 36, 'Fine')}
            {setting('lock', 0, 'Lock')}
          </div>
        </div>
        <div className="geode-time">
          <div className="geode-pair">
            {sync ? setting('spliceNote', 58, 'Splice') : setting('splice', 58)}
            {sync ? setting('delayNote', 58, 'Delay') : setting('delay', 58)}
          </div>
          {setting('reverse', 0, 'Reverse')}
        </div>
        <div className="geode-loop">
          {setting('recycle', 70)}
          {setting('mix', 50)}
        </div>
      </div>
      <button type="button" className={`geode-fold${deep ? ' open' : ''}`} aria-expanded={deep} onClick={fold}>
        <span>{deep ? 'Less' : 'Deeper'}</span>
        <i aria-hidden="true" />
      </button>
      {deep && (
        <div className="geode-deep">
          <section>
            <h4>Time</h4>
            <div>{setting('sync', 0, 'Tempo sync')}</div>
          </section>
          <section>
            <h4>Splices</h4>
            <div>
              {setting('smooth', 44)}
              {setting('spliceMod', 44, 'Scatter')}
            </div>
          </section>
          <section className={dual ? '' : 'dim'}>
            <h4>Voices</h4>
            <div>
              {setting('dual', 0, 'Dual')}
              {setting('pitch2', 44, 'Right pitch')}
            </div>
          </section>
          <section>
            <h4>Color</h4>
            <div>
              {setting('tone', 44)}
              {setting('pitchMod', 44, 'Pitch scatter')}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
