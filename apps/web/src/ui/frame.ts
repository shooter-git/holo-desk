/**
 * Drawing helpers: one animation loop for everything that moves (meters, the playhead), paused where
 * a part is out of sight (FramePause), and a hook that keeps a canvas sharp at the screen's pixel
 * density as its box resizes.
 */
import {
  createContext,
  createElement,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/** A frame's work. One that returns true asks for the screen's pace to be kept (it still has something moving). */
type Frame = (now: number) => unknown;
const frames = new Set<Frame>();
let running = false;

// The loop keeps the screen's pace while there is something to keep up with: a song playing, sound
// on the meters, a hand on the mouse, the keys or the glass, the song or the view changing. With
// none of that for a moment it rests, and looks ten times a second: a studio left open, stopped,
// no longer runs every frame's work at the screen's rate. Whatever needs the pace again asks for
// it (wake), and gets its frame at once.

/** How long the loop keeps the screen's pace after the last thing that asked for it (ms). */
const AWAKE_MS = 1200;
/** Its pace at rest (ms a frame). */
const REST_MS = 100;
let awakeUntil = 0;
/** The timer of a frame put off while at rest (0: none). */
let resting = 0;
const keeping = new Set<() => boolean>();

/** Ask for the screen's pace, from now and for a moment after. */
export function wake(): void {
  awakeUntil = performance.now() + AWAKE_MS;
  if (!resting) return;
  window.clearTimeout(resting);
  resting = 0;
  requestAnimationFrame(loop);
}

/** Keep the screen's pace for as long as `busy` says so (a song playing); what it returns ends that. */
export function keepAwake(busy: () => boolean): () => void {
  keeping.add(busy);
  wake();
  return () => {
    keeping.delete(busy);
  };
}

function awake(now: number): boolean {
  if (now < awakeUntil) return true;
  for (const busy of keeping) if (busy()) return true;
  return false;
}

function loop(now: number): void {
  let asked = false;
  for (const f of frames) if (f(now) === true) asked = true;
  if (asked) awakeUntil = now + AWAKE_MS;
  if (!frames.size) {
    running = false;
    return;
  }
  if (awake(now)) requestAnimationFrame(loop);
  else
    resting = window.setTimeout(() => {
      resting = 0;
      requestAnimationFrame(loop);
    }, REST_MS);
}

if (typeof window !== 'undefined') {
  // a hand on the studio: it draws at the screen's pace while it's used
  const heard = { capture: true, passive: true } as const;
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown', 'touchstart', 'touchmove'])
    window.addEventListener(type, wake, heard);
  window.addEventListener('resize', wake);
  window.addEventListener('focus', wake);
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
 * A part of the studio that's out of sight (the panes under the agent's page on a phone held upright):
 * its frames are skipped while it is, and it's drawn again on its first frame back. A part inside a
 * paused one is paused with it.
 */
interface PauseScope {
  paused: boolean;
  parent: PauseScope | null;
}

const PauseContext = createContext<PauseScope | null>(null);

function isPaused(scope: PauseScope | null): boolean {
  for (let s = scope; s; s = s.parent) if (s.paused) return true;
  return false;
}

/**
 * What's inside isn't drawn while `paused`: every useFrame under it skips its frames. Each draws what
 * it has to as its first frame back comes (it reads the song and the playhead as they are then), and
 * that frame comes at once.
 */
export function FramePause({ paused, children }: { paused: boolean; children?: ReactNode }) {
  const parent = useContext(PauseContext);
  const scope = useRef<PauseScope>({ paused, parent });
  scope.current.paused = paused;
  scope.current.parent = parent;
  useEffect(() => {
    if (!paused) wake();
  }, [paused]);
  return createElement(PauseContext.Provider, { value: scope.current }, children);
}

/**
 * Call `fn` every animation frame while the component is mounted (ten times a second while the
 * loop rests), unless it's under a FramePause that's paused. Returning true from it keeps the
 * screen's pace, as wake() does.
 */
export function useFrame(fn: Frame): void {
  const ref = useRef(fn);
  ref.current = fn;
  const pause = useContext(PauseContext);
  useEffect(() => {
    const f: Frame = (now) => (isPaused(pause) ? undefined : ref.current(now));
    frames.add(f);
    // (something new is on the screen: it's drawn at once)
    wake();
    if (!running) {
      running = true;
      requestAnimationFrame(loop);
    }
    return () => {
      frames.delete(f);
    };
    // (the scope is the same object for as long as the component is mounted where it is)
  }, [pause]);
}

/** The typeface the panes' canvases write in, and as document.fonts asks for it. */
const CANVAS_FACE = 'Inter Variable';
const CANVAS_FONT = `600 11px "${CANVAS_FACE}"`;

/** Whether that typeface is here to draw with. */
function fontHere(fonts: FontFaceSet): boolean {
  // (one of its files is in, too: Safari's check says yes while the first is still being fetched)
  let loaded = false;
  fonts.forEach((f) => {
    if (f.status === 'loaded' && f.family.includes(CANVAS_FACE)) loaded = true;
  });
  return loaded && fonts.check(CANVAS_FONT);
}

/**
 * Call `then` once the canvases' typeface has come, if it's still on its way; what this returns stops
 * waiting for it. Where it's there already, or never comes, `then` isn't called.
 */
export function onFontCome(fonts: FontFaceSet | undefined, then: () => void): (() => void) | undefined {
  if (!fonts?.load || fontHere(fonts)) return;
  let waiting = true;
  fonts.load(CANVAS_FONT).then(
    () => {
      if (waiting) then();
    },
    () => {},
  );
  return () => {
    waiting = false;
  };
}

/**
 * Have a pane drawn once more as its typeface comes. The page's own words change to a font when it
 * loads; a canvas keeps what it was drawn with, which on a first visit was the browser's fallback,
 * till something else redrew it. `dirty` is the pane's own mark for its next frame to draw it.
 */
export function useFontRedraw(dirty: RefObject<boolean>): void {
  useEffect(() => {
    let stop: (() => void) | undefined;
    // (asked in the frame of its first drawing: on a repeat visit the typeface, kept by the browser,
    // comes between the pane's coming and that, and it needn't be drawn twice)
    const first = requestAnimationFrame(() => {
      stop = onFontCome(document.fonts, () => {
        dirty.current = true;
        wake();
      });
    });
    return () => {
      cancelAnimationFrame(first);
      stop?.();
    };
  }, [dirty]);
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
    const measure = () => {
      const r = el.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
    measure();
  });
  // (and forgets what it observed: in development React unmounts and mounts everything once more, and
  // the second time has to observe it again)
  useEffect(
    () => () => {
      observer.current?.disconnect();
      observed.current = null;
    },
    [],
  );
  return size;
}

/** Where each playhead was last put, so a frame that leaves it there writes nothing. */
const placed = new WeakMap<HTMLElement, { x: number; rec: boolean }>();

/**
 * In Chromium a playhead is moved by the time of an animation that never runs, not by its style. A
 * style's transform has it put the whole page's list of layers together again on each move, so on
 * nearly every frame of a song playing; the time of an animation that's already there doesn't. It's
 * drawn the same. Only Chromium has userAgentData (on a page it trusts, as the studio's is): every
 * other browser keeps the style.
 */
const BY_TIME = typeof navigator !== 'undefined' && 'userAgentData' in navigator;
/** How far a playhead's animation goes: a pixel a millisecond, so every whole pixel is exact. */
const REACH = 16384;
/** Each playhead's animation. It's over anything a style says, so nothing else may set a playhead's transform. */
const slides = new WeakMap<HTMLElement, Animation>();

/** Stand a playhead at `at`: the line is the middle of a band three pixels wide. */
function slide(el: HTMLElement, at: number): void {
  if (!BY_TIME) {
    el.style.transform = `translateX(${at - 1}px)`;
    return;
  }
  let a = slides.get(el);
  if (!a) {
    const ends = [{ transform: 'translateX(-1px)' }, { transform: `translateX(${REACH - 1}px)` }];
    a = el.animate(ends, { duration: REACH, fill: 'both' });
    a.pause();
    slides.set(el, a);
  }
  a.currentTime = at;
}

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
  slide(el, at);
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

/** Velocity colors: soft notes cool, hard notes hot. */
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
