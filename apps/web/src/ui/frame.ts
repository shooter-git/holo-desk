/**
 * Drawing helpers: one animation loop for everything that moves (meters, the playhead), and a
 * hook that keeps a canvas sharp at the screen's pixel density as its box resizes.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** A frame's work. One that returns true asks for the screen's pace to be kept (it still has something moving). */
type Frame = (now: number) => unknown;
/** Pre-frame work (flings, animations) run before draw callbacks in the same animation frame. Return false to stop. */
type PreFrame = (now: number) => boolean;
const preFrames = new Set<PreFrame>();
const frames = new Set<Frame>();
let running = false;
let rafId = 0;

// The loop keeps the screen's pace while there is something to keep up with: a song playing, sound
// on the meters, an active fling or drag, a hand on the studio, or the song/view changing. Once
// idle for AWAKE_MS with nothing moving, it sleeps completely (zero timers, zero rAF callbacks).
// Anything that needs a frame again calls wake(), restarting requestAnimationFrame immediately.

/** How long the loop keeps the screen's pace after the last thing that asked for it (ms; >1500ms meter peak hold). */
const AWAKE_MS = 1600;
let awakeUntil = 0;
const keeping = new Set<() => boolean>();

function cancelRaf(id: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
}

function schedule(): void {
  if (rafId || typeof requestAnimationFrame !== 'function') return;
  running = true;
  rafId = requestAnimationFrame(loop);
}

function stopIfIdle(): void {
  if (frames.size || preFrames.size) return;
  if (rafId) {
    cancelRaf(rafId);
    rafId = 0;
  }
  running = false;
}

/** Ask for the screen's pace, from now and for a moment after. */
export function wake(): void {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  awakeUntil = Math.max(awakeUntil, now + AWAKE_MS);
  if (!running && (frames.size > 0 || preFrames.size > 0)) schedule();
}

/** Keep the screen's pace for as long as `busy` says so (a song playing); what it returns ends that. */
export function keepAwake(busy: () => boolean): () => void {
  keeping.add(busy);
  wake();
  return () => {
    keeping.delete(busy);
  };
}

/** Register a callback on the shared animation loop. Returns an unregister function. */
export function addFrame(fn: Frame): () => void {
  frames.add(fn);
  // (something new is on the screen: it's drawn at once)
  wake();
  return () => {
    frames.delete(fn);
    stopIfIdle();
  };
}

/**
 * Register pre-frame work (such as touch flings) that runs before draw callbacks in the exact same
 * animation frame. Returning false automatically unregisters it; the returned function cancels it.
 */
export function addPreFrame(fn: PreFrame): () => void {
  preFrames.add(fn);
  wake();
  return () => {
    if (!preFrames.delete(fn)) return;
    stopIfIdle();
  };
}

function awake(now: number): boolean {
  if (now < awakeUntil) return true;
  for (const busy of keeping) if (busy()) return true;
  return false;
}

function loop(now: number): void {
  rafId = 0;
  let asked = false;
  if (preFrames.size > 0) {
    for (const pf of preFrames) {
      if (pf(now)) asked = true;
      else preFrames.delete(pf);
    }
  }
  for (const f of frames) if (f(now) === true) asked = true;
  if (asked) awakeUntil = Math.max(awakeUntil, now + AWAKE_MS);
  if (!frames.size && !preFrames.size) {
    running = false;
    return;
  }
  if (preFrames.size > 0 || awake(now)) {
    schedule();
  } else {
    running = false;
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // a hand on the studio: it draws at the screen's pace while it's used (hovering does not wake it)
  const heard = { capture: true, passive: true } as const;
  for (const type of ['pointerdown', 'pointerup', 'wheel', 'keydown', 'touchstart'])
    window.addEventListener(type, wake, heard);
  window.addEventListener('resize', wake);
  window.addEventListener('focus', wake);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
    document.addEventListener('visibilitychange', wake);
}

/** Whether a media query holds, kept current as the window changes. */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/**
 * Call `fn` every animation frame while the component is mounted (the loop sleeps when idle and
 * wakes on demand). Returning true from it keeps the screen's pace, as wake() does.
 */
export function useFrame(fn: Frame): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => addFrame((now) => ref.current(now)), []);
}

export interface Size {
  w: number;
  h: number;
}

/** Track an element's size (it may appear later than the component: it's checked every render). */
export function useSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const observed = useRef<HTMLElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === observed.current) return;
    observer.current?.disconnect();
    observed.current = el;
    if (!el) return;
    const applySize = (width: number, height: number) => {
      const w = Math.round(width);
      const h = Math.round(height);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    observer.current = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      applySize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.current.observe(el);
    const r = el.getBoundingClientRect();
    applySize(r.width, r.height);
  });
  useEffect(() => () => observer.current?.disconnect(), []);
  return size;
}

/** Where each playhead was last put, so a frame that leaves it there writes nothing. */
const placed = new WeakMap<HTMLElement, { x: number; rec: boolean }>();

/**
 * Put a playhead at x, in its pane's pixels, or hide it when that's outside the pane (`width`).
 * The playhead is an element of its own, a line as tall as the pane (.playhead), and moving it is
 * a transform: nothing is laid out or painted again. Drawn on a canvas the size of the pane, every
 * pixel it moved had the whole canvas cleared and put on the screen again.
 */
export function movePlayhead(el: HTMLElement | null, x: number, width: number, rec = false): void {
  if (!el) return;
  const at = x >= 0 && x <= width ? x : Number.NaN;
  const was = placed.get(el);
  if (was && Object.is(was.x, at) && was.rec === rec) return;
  placed.set(el, { x: at, rec });
  if (Number.isNaN(at)) {
    el.style.visibility = 'hidden';
    return;
  }
  el.style.visibility = 'visible';
  // (the line is the middle of a band three pixels wide)
  el.style.transform = `translateX(${at - 1}px)`;
  if (was?.rec !== rec) el.classList.toggle('rec', rec);
}

/** What a canvas that paints every pixel of itself is made with: nothing shows through it. */
const OPAQUE: CanvasRenderingContext2DSettings = { alpha: false };

/**
 * Size a canvas for the screen's pixel density and return its 2D context, scaled to CSS pixels.
 * `opaque` is for a canvas whose every drawing starts by filling all of it (a timeline, a ruler, a
 * meter): it has no alpha channel, so the page under it needn't be blended with it each time it
 * changes. It must be asked for the same way every time: a canvas keeps the context it's first given.
 */
export function prepare(
  canvas: HTMLCanvasElement | null,
  w: number,
  h: number,
  opaque = false,
): CanvasRenderingContext2D | null {
  if (!canvas || w <= 0 || h <= 0) return null;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  const ctx = canvas.getContext('2d', opaque ? OPAQUE : undefined);
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** A CSS color with a new alpha. Works for #rgb and #rrggbb. */
export function alpha(hex: string, a: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  const n = Number.parseInt(h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function mix(hex: string, toward: string, t: number): string {
  const parse = (x: string) => {
    let h = x.replace('#', '');
    if (h.length === 3) h = h.replace(/./g, (c) => c + c);
    const n = Number.parseInt(h.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
  };
  const a = parse(hex);
  const b = parse(toward);
  const c = a.map((v, i) => Math.round(v + ((b[i] as number) - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** Logic-style velocity colors: soft notes cool, hard notes hot. */
export function velocityColor(v: number): string {
  const stops: [number, string][] = [
    [0, '#6d5bd0'],
    [40, '#4b8df0'],
    [70, '#3ccf9a'],
    [95, '#d6d84a'],
    [112, '#f59a3d'],
    [127, '#f2504d'],
  ];
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = stops[i] as [number, string];
    const [v0, c0] = stops[i - 1] as [number, string];
    if (v <= v1) return mix(c0, c1, (v - v0) / (v1 - v0));
  }
  return '#f2504d';
}
