/** Knobs, faders and meters: the hands-on parts of the mixer and the plugins. */
import { formatParam, fromUnit, type ParamDef, toUnit } from '@holo/session';
import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame } from './frame.ts';
import { screenDpr } from './gesture.ts';
import { entryText, parseParam } from './param-entry.ts';
import { pastSlop, upDownOnly } from './slop.ts';
import { sideways, WheelSteps } from './wheel-steps.ts';

// ---- the fader law: about 0 dB at 84% of the travel, +6 dB at the top ----

export const faderToDb = (p: number): number => (p <= 0.0005 ? -144 : 20 * Math.log10(2 * p ** 4));
export const dbToFader = (db: number): number => (db <= -144 ? 0 : (10 ** (db / 20) / 2) ** 0.25);
export const formatDb = (db: number): string => (db <= -144 ? '-∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);

interface DragOptions {
  onStart?: () => void;
  onMove: (dx: number, dy: number, e: PointerEvent) => void;
  /** Always called, so a gesture ends even when the browser took the pointer for a scroll (`canceled`). */
  onEnd?: (canceled: boolean) => void;
}

/** Pointer drag with capture: works with a mouse, a pen and a finger. */
export function startDrag(e: ReactPointerEvent, opts: DragOptions): void {
  const el = e.currentTarget as HTMLElement;
  const id = e.pointerId;
  el.setPointerCapture(id);
  let lastX = e.clientX;
  let lastY = e.clientY;
  opts.onStart?.();
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    opts.onMove(ev.clientX - lastX, ev.clientY - lastY, ev);
    lastX = ev.clientX;
    lastY = ev.clientY;
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    opts.onEnd?.(ev.type === 'pointercancel');
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

/** How far a drag has come from where it began: under this it was a tap. */
export const TAP = 4;

// ---- keys and the wheel: one gesture per burst ----

/**
 * Keys and wheel ticks arrive one at a time; a run of them is one gesture (one undo step, one
 * save): it begins with the first and ends when they stop for a moment.
 */
function useBurst(onBegin?: () => void, onEnd?: () => void, idle = 300) {
  const latest = useRef({ onBegin, onEnd });
  latest.current = { onBegin, onEnd };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    latest.current.onEnd?.();
  }, []);
  useEffect(() => flush, [flush]);
  return useMemo(
    () => ({
      flush,
      tick(change: () => void) {
        if (timer.current === null) latest.current.onBegin?.();
        else clearTimeout(timer.current);
        change();
        timer.current = setTimeout(flush, idle);
      },
    }),
    [flush, idle],
  );
}

/**
 * The wheel over a control, in steps: a mouse's notch, or as much of a trackpad's swipe (see
 * WheelSteps). React's onWheel is passive, so the page would scroll under the control: listen
 * ourselves. A wheel turned sideways is left alone, to scroll what the control sits in.
 */
function useWheel(ref: RefObject<HTMLElement | null>, onSteps: (steps: number, e: WheelEvent) => void): void {
  const latest = useRef(onSteps);
  latest.current = onSteps;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const count = new WheelSteps();
    const on = (e: WheelEvent) => {
      if (sideways(e)) return;
      e.preventDefault();
      const steps = count.take(e, e.timeStamp);
      if (steps) latest.current(steps, e);
    };
    el.addEventListener('wheel', on, { passive: false });
    return () => el.removeEventListener('wheel', on);
  }, [ref]);
}

/** The keys a slider answers: the arrows step (Shift ten steps, Alt a tenth where it's continuous), Home and End go to the ends. */
function keyStep(e: ReactKeyboardEvent, fine: boolean): number | 'home' | 'end' | null {
  let dir = 0;
  if (e.key === 'ArrowUp' || e.key === 'ArrowRight') dir = 1;
  else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') dir = -1;
  else if (e.key === 'Home') return 'home';
  else if (e.key === 'End') return 'end';
  else return null;
  return dir * (e.shiftKey ? 10 : e.altKey && fine ? 0.1 : 1);
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// ---- shared SVG knob cap gradient (one <defs> in document.body instead of N duplicated per knob) ----

const KNOB_CAP_ID = 'holo-knob-cap';
const SVG_NS = 'http://www.w3.org/2000/svg';

function ensureKnobCapDef(): void {
  if (typeof document === 'undefined' || !document.body || document.getElementById(KNOB_CAP_ID)) return;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  svg.style.pointerEvents = 'none';
  svg.style.overflow = 'hidden';
  const defs = document.createElementNS(SVG_NS, 'defs');
  const grad = document.createElementNS(SVG_NS, 'radialGradient');
  grad.setAttribute('id', KNOB_CAP_ID);
  grad.setAttribute('cx', '40%');
  grad.setAttribute('cy', '30%');
  grad.setAttribute('r', '80%');
  const stop0 = document.createElementNS(SVG_NS, 'stop');
  stop0.setAttribute('offset', '0%');
  stop0.setAttribute('stop-color', '#4a515c');
  const stop1 = document.createElementNS(SVG_NS, 'stop');
  stop1.setAttribute('offset', '100%');
  stop1.setAttribute('stop-color', '#1c1f24');
  grad.append(stop0, stop1);
  defs.append(grad);
  svg.append(defs);
  document.body.append(svg);
}

// ---- shared visibility observer for meters and level bars ----

const visCallbacks = new WeakMap<Element, (visible: boolean) => void>();
let visObserver: IntersectionObserver | null = null;

/** Share a single IntersectionObserver across all meters and level bars so scrolling doesn't maintain N observers. */
export function observeVisible(el: Element, onChange: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => undefined;
  if (!visObserver) {
    visObserver = new IntersectionObserver((entries) => {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i] as IntersectionObserverEntry;
        visCallbacks.get(entry.target)?.(entry.isIntersecting);
      }
    });
  }
  visCallbacks.set(el, onChange);
  visObserver.observe(el);
  return () => {
    visCallbacks.delete(el);
    visObserver?.unobserve(el);
  };
}

// ---- knob ----

interface KnobProps {
  def: ParamDef;
  value: number;
  onChange: (v: number) => void;
  onBegin?: () => void;
  onEnd?: () => void;
  size?: number;
  color?: string;
  label?: string;
  compact?: boolean;
  /** Snap a drag to the default while it is within this much of it (a pan's center). */
  detent?: number;
}

export const Knob = memo(function Knob({
  def,
  value,
  onChange,
  onBegin,
  onEnd,
  size = 42,
  color = 'var(--accent)',
  label,
  compact,
  detent,
}: KnobProps) {
  const root = useRef<HTMLDivElement>(null);
  const unit = useRef(toUnit(def, value));
  useEffect(() => {
    ensureKnobCapDef();
  }, []);
  const burst = useBurst(onBegin, onEnd);
  const u = toUnit(def, value);
  const a0 = -135;
  const a = a0 + u * 270;
  const r = size / 2 - 4;
  const c = size / 2;
  const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const arc = (from: number, to: number) => {
    const large = to - from > 180 ? 1 : 0;
    return `M ${c + r * Math.cos(rad(from))} ${c + r * Math.sin(rad(from))} A ${r} ${r} 0 ${large} 1 ${c + r * Math.cos(rad(to))} ${c + r * Math.sin(rad(to))}`;
  };
  const bipolar = def.min < 0 && def.max > 0 && !def.options;
  const zero = bipolar ? a0 + toUnit(def, 0) * 270 : a0;
  const name = label ?? def.name;
  const text = formatParam(def, value);
  // The value, typed: a click on it (or Enter on the knob) puts a field in its place. Enter or
  // leaving the field sets what was typed, as one step; Escape leaves the knob as it was.
  const [typing, setTyping] = useState(false);
  const canceled = useRef(false);
  const enter = (typed: string) => {
    setTyping(false);
    const v = canceled.current ? null : parseParam(def, typed);
    canceled.current = false;
    if (v === null || v === value) return;
    burst.flush();
    onBegin?.();
    onChange(v);
    onEnd?.();
  };
  // one step: the parameter's own, or a hundredth of the travel
  const continuous = !def.step || def.scale === 'log';
  const stepUnit = continuous ? 0.01 : (def.step as number) / (def.max - def.min);
  const nudge = (steps: number) => onChange(fromUnit(def, clamp01(u + steps * stepUnit)));
  useWheel(root, (steps, e) => {
    const fine = e.shiftKey && continuous ? 0.25 : 1;
    burst.tick(() => nudge(-steps * (continuous ? 2 : 1) * fine));
  });
  const lit = Math.abs(a - zero) > 0.5 ? (a > zero ? arc(zero, a) : arc(a, zero)) : null;
  return (
    <div
      ref={root}
      className="knob"
      role="slider"
      tabIndex={0}
      aria-label={name}
      aria-valuemin={def.min}
      aria-valuemax={def.max}
      aria-valuenow={value}
      aria-valuetext={text}
      title={`${name}: ${text} (double-click resets, Shift for fine${compact ? '' : ', click the value to type one'})`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        burst.flush();
        unit.current = toUnit(def, value);
        // under a finger in the mixer's strips a knob answers to up and down alone: a sideways swipe
        // is the browser's, and scrolls the strips (slop.ts)
        const upDown = upDownOnly(e);
        const rise = pastSlop();
        startDrag(e, {
          onStart: onBegin,
          onMove: (dx, dy, ev) => {
            const by = upDown ? -rise(dy) : dx - dy;
            if (by === 0) return;
            const speed = ev.shiftKey ? 0.0015 : 0.006;
            unit.current = clamp01(unit.current + by * speed);
            let v = fromUnit(def, unit.current);
            if (detent !== undefined && Math.abs(v - def.default) <= detent) v = def.default;
            onChange(v);
          },
          onEnd,
        });
      }}
      onDoubleClick={() => {
        burst.flush();
        onBegin?.();
        onChange(def.default);
        onEnd?.();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !compact && !typing) {
          e.preventDefault();
          e.stopPropagation();
          setTyping(true);
          return;
        }
        const k = keyStep(e, continuous);
        if (k === null) return;
        e.preventDefault();
        burst.tick(() => {
          if (k === 'home') onChange(def.min);
          else if (k === 'end') onChange(def.max);
          else nudge(k);
        });
      }}
    >
      <svg width={size} height={size} aria-hidden="true">
        <path d={arc(a0, a0 + 270)} stroke="#0b0d10" strokeWidth="3.5" fill="none" strokeLinecap="round" />
        {lit && (
          <>
            {/* a wider, fainter stroke under the arc is its glow: a filter would be repainted on every move */}
            <path d={lit} strokeWidth="7" fill="none" strokeLinecap="round" style={{ stroke: color, opacity: 0.3 }} />
            <path d={lit} strokeWidth="3.5" fill="none" strokeLinecap="round" style={{ stroke: color }} />
          </>
        )}
        <circle cx={c} cy={c} r={r - 5} fill={`url(#${KNOB_CAP_ID})`} stroke="#000" strokeWidth="1" />
        <line
          x1={c + (r - 12) * Math.cos(rad(a)) * 0.3}
          y1={c + (r - 12) * Math.sin(rad(a)) * 0.3}
          x2={c + (r - 7) * Math.cos(rad(a))}
          y2={c + (r - 7) * Math.sin(rad(a))}
          stroke="#e8edf3"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
      {!compact &&
        (typing ? (
          <input
            className="input knob-entry"
            // biome-ignore lint/a11y/noAutofocus: the field appears because the value was clicked
            autoFocus
            defaultValue={entryText(def, value)}
            inputMode={def.options || def.unit === 'LR' ? 'text' : 'decimal'}
            aria-label={`${name}: type a value`}
            onFocus={(e) => e.currentTarget.select()}
            // (the field is in the knob: a press, a double-click or a key in it isn't the knob's)
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') canceled.current = true;
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                e.currentTarget.blur();
                root.current?.focus({ preventScroll: true });
              }
            }}
            onBlur={(e) => enter(e.currentTarget.value)}
          />
        ) : (
          // (the knob takes the keyboard, and Enter on it opens the field: this is its readout)
          <span
            className="knob-value"
            title="Click to type a value"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={() => setTyping(true)}
          >
            {text}
          </span>
        ))}
      {!compact && <span className="knob-label">{name}</span>}
    </div>
  );
});

/** Pan, as the mixer counts it: 64 steps each side of the center, with a detent there (as HO[LO] Remote has). */
const PAN: ParamDef = { id: 'pan', name: 'Pan', min: -64, max: 64, default: 0, step: 1, unit: 'LR' };

export const PanKnob = memo(function PanKnob({
  value,
  onChange,
  onBegin,
  onEnd,
}: {
  value: number;
  onChange: (v: number) => void;
  onBegin?: () => void;
  onEnd?: () => void;
}) {
  const steps = Math.round(value * 64);
  const handleChange = useCallback((v: number) => onChange(Math.max(-1, Math.min(1, v / 64))), [onChange]);
  return (
    <div className="pan-knob">
      <Knob
        def={PAN}
        value={steps}
        onChange={handleChange}
        onBegin={onBegin}
        onEnd={onEnd}
        size={34}
        compact
        detent={2}
        label="Pan"
      />
      <span className="knob-value mono pan-readout">
        {steps === 0 ? 'C' : `${steps < 0 ? 'L' : 'R'}${Math.abs(steps)}`}
      </span>
    </div>
  );
});

// ---- meter ----

const METER_MIN = -60;
const meterPos = (g: number) => {
  const db = g > 1e-6 ? 20 * Math.log10(g) : -120;
  return Math.max(0, Math.min(1, (db - METER_MIN) / (6 - METER_MIN)));
};

/** How often a meter is drawn, at most (ms): thirty times a second reads as a meter on any screen. */
const METER_EVERY = 32;

/**
 * A stereo peak meter, drawn from the audio thread's shared numbers: thirty times a second at most
 * (a 144 Hz screen would have every strip's drawn five times as often), and not at all while it's
 * scrolled out of sight.
 */
export const Meter = memo(function Meter({ id, width = 14, height }: { id: string; width?: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<{ el: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null>(null);
  const hold = useRef({ l: 0, r: 0, t: 0 });
  // what the last frame drew, to the half pixel: a quiet meter is not repainted
  const drawn = useRef({ w: 0, h: 0, dpr: 0, l: -1, r: -1, hl: -1, hr: -1, over: -1 });
  const grad = useRef<{ ctx: CanvasRenderingContext2D; h: number; fill: CanvasGradient } | null>(null);
  const seen = useRef(true);
  const last = useRef(0);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    return observeVisible(el, (visible) => {
      seen.current = visible;
    });
  }, []);
  useFrame((now) => {
    if (!seen.current || now - last.current < METER_EVERY) return;
    last.current = now;
    const [l, r] = engine.meter(id);
    const h = hold.current;
    if (l > h.l || r > h.r || now - h.t > 1500) {
      h.l = Math.max(l, now - h.t > 1500 ? 0 : h.l);
      h.r = Math.max(r, now - h.t > 1500 ? 0 : h.r);
      h.t = now;
    }
    const pl = Math.round(meterPos(l) * height * 2) / 2;
    const pr = Math.round(meterPos(r) * height * 2) / 2;
    // a level on a meter keeps the screen's pace, song or no song (a part played live, a tail still
    // showing): that is what this frame returns
    const lit = pl > 0 || pr > 0;
    const phl = Math.round(meterPos(h.l) * height * 2) / 2;
    const phr = Math.round(meterPos(h.r) * height * 2) / 2;
    const over = (h.l > 1 ? 1 : 0) + (h.r > 1 ? 2 : 0);
    const d = drawn.current;
    const dpr = screenDpr();
    if (
      d.w === width &&
      d.h === height &&
      d.dpr === dpr &&
      d.l === pl &&
      d.r === pr &&
      d.hl === phl &&
      d.hr === phr &&
      d.over === over
    )
      return lit;
    // (the canvas is only touched once there is something new to draw on it)
    const el = canvas.current;
    if (!el) return lit;
    let ctx: CanvasRenderingContext2D | null;
    if (ctxRef.current?.el === el && d.w === width && d.h === height && d.dpr === dpr) {
      ctx = ctxRef.current.ctx;
    } else {
      ctx = prepare(el, width, height, true);
      if (!ctx) return lit;
      ctxRef.current = { el, ctx };
    }
    d.w = width;
    d.h = height;
    d.dpr = dpr;
    d.l = pl;
    d.r = pr;
    d.hl = phl;
    d.hr = phr;
    d.over = over;
    ctx.fillStyle = '#07090b';
    ctx.fillRect(0, 0, width, height);
    const bw = (width - 3) / 2;
    if (grad.current?.ctx !== ctx || grad.current.h !== height) {
      const fill = ctx.createLinearGradient(0, height, 0, 0);
      fill.addColorStop(0, '#1f9d5b');
      fill.addColorStop(0.62, '#3ddc84');
      fill.addColorStop(0.8, '#e2d54a');
      fill.addColorStop(0.9, '#f59a3d');
      fill.addColorStop(0.95, '#ff4f5e');
      grad.current = { ctx, h: height, fill };
    }
    const fill = grad.current.fill;
    // Left channel
    ctx.fillStyle = '#13171b';
    ctx.fillRect(1, 0, bw, height);
    ctx.fillStyle = fill;
    ctx.fillRect(1, height - pl, bw, pl);
    if (phl > 1) {
      ctx.fillStyle = h.l > 1 ? '#ff4f5e' : '#e8edf3';
      ctx.fillRect(1, height - phl, bw, 1.5);
    }
    // Right channel
    const xR = 1 + bw + 1;
    ctx.fillStyle = '#13171b';
    ctx.fillRect(xR, 0, bw, height);
    ctx.fillStyle = fill;
    ctx.fillRect(xR, height - pr, bw, pr);
    if (phr > 1) {
      ctx.fillStyle = h.r > 1 ? '#ff4f5e' : '#e8edf3';
      ctx.fillRect(xR, height - phr, bw, 1.5);
    }
    // segment lines every 6 dB
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    for (let db = 0; db >= METER_MIN; db -= 6) {
      const y = height - ((db - METER_MIN) / (6 - METER_MIN)) * height;
      ctx.fillRect(0, y, width, 1);
    }
    return lit;
  });
  return <canvas ref={canvas} className="meter-canvas" style={{ width, height }} />;
});

// ---- fader ----

interface FaderProps {
  db: number;
  onChange: (db: number) => void;
  onBegin?: () => void;
  onEnd?: () => void;
  height: number;
  label?: string;
}

const SCALE = [6, 0, -6, -12, -24, -48];

export const Fader = memo(function Fader({ db, onChange, onBegin, onEnd, height, label = 'Volume' }: FaderProps) {
  const root = useRef<HTMLDivElement>(null);
  const pos = dbToFader(db);
  const travel = height - 26;
  const p = useRef(pos);
  const burst = useBurst(onBegin, onEnd);
  const step = (by: number) => onChange(Math.max(-144, Math.min(6, Math.round((db + by) * 10) / 10)));
  useWheel(root, (steps, e) => burst.tick(() => step(-steps * (e.shiftKey ? 0.1 : 1))));
  return (
    <div
      ref={root}
      className="fader"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={-144}
      aria-valuemax={6}
      aria-valuenow={Math.round(db * 10) / 10}
      aria-valuetext={`${formatDb(db)} dB`}
      style={{ height }}
      title={`${formatDb(db)} dB (double-click: 0 dB)`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        burst.flush();
        p.current = dbToFader(db);
        // (in a row of strips a finger's sideways swipe scrolls them, from a fader too: slop.ts)
        const upDown = upDownOnly(e);
        const rise = pastSlop();
        startDrag(e, {
          onStart: onBegin,
          onMove: (_dx, dy, ev) => {
            const by = upDown ? rise(dy) : dy;
            if (by === 0) return;
            p.current = Math.max(0, Math.min(1, p.current - by / travel / (ev.shiftKey ? 6 : 1)));
            const v = faderToDb(p.current);
            onChange(v > -0.25 && v < 0.25 ? 0 : Math.round(v * 10) / 10);
          },
          onEnd,
        });
      }}
      onDoubleClick={() => {
        burst.flush();
        onBegin?.();
        onChange(0);
        onEnd?.();
      }}
      onKeyDown={(e) => {
        const k = keyStep(e, true);
        if (k === null) return;
        e.preventDefault();
        burst.tick(() => {
          if (k === 'home') onChange(-144);
          else if (k === 'end') onChange(6);
          else step(k);
        });
      }}
    >
      <div className="fader-slot" />
      {SCALE.map((d) => (
        <div
          key={d}
          className={`fader-tick${d === 0 ? ' zero' : ''}`}
          style={{ top: 13 + (1 - dbToFader(d)) * travel - 0.5 }}
        />
      ))}
      {/* (moved by a transform: a fader dragged lays nothing out) */}
      <div className="fader-cap" style={{ transform: `translateY(${(1 - pos) * travel + 3}px)` }}>
        <div className="fader-cap-line" />
      </div>
    </div>
  );
});

/**
 * The name as it's set: HO heavy, [LO] with its lights out (the letters dimmed, thin brackets in the
 * studio's blue), and Desk beside it in a lighter weight wherever the whole name fits.
 */
export function Wordmark({ desk = false }: { desk?: boolean }) {
  return (
    <span className="wordmark" role="img" aria-label={desk ? 'HO[LO] Desk' : 'HO[LO]'}>
      <span className="ho">HO</span>
      <span className="br">[</span>
      <span className="lo">LO</span>
      <span className="br">]</span>
      {desk && <span className="desk">Desk</span>}
    </span>
  );
}
