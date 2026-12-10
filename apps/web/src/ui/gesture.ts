/**
 * Pointer gestures on the editors' canvases, shared by the tracks area, the piano roll and the
 * audio editor: one capture for a drag that ends cleanly however the pointer leaves (lifted,
 * canceled, joined by a second finger, or held still for a menu), the two-finger pinch, scrolling
 * when a drag reaches an edge, and the wheel.
 */
import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useRef } from 'react';

/** How long a finger rests before the press opens a menu. */
export const LONG_PRESS_MS = 500;
/** How close to an edge a drag starts scrolling the view. */
const EDGE_PX = 24;

/** On a Mac, Control-click is the right click (a one-button mouse, or a trackpad set up that way). */
export const MAC =
  typeof navigator !== 'undefined' &&
  /mac/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
      navigator.platform ??
      '',
  );

/** A press that asks for the menu, not a click or a drag: the right button, or Control-click on a Mac. */
export function isMenuPress(e: { button: number; ctrlKey: boolean; pointerType: string }, mac = MAC): boolean {
  return e.button === 2 || (mac && e.button === 0 && e.ctrlKey && e.pointerType !== 'touch');
}

export interface Gesture {
  /** The last pointer event seen (where the pointer rests while the view scrolls under it). */
  last: PointerEvent;
  /** Whether the pointer has traveled past the threshold (a tap is not a drag). */
  moved: boolean;
  /** Which way the view may scroll when the pointer nears an edge. */
  edgeScroll?: 'x' | 'xy';
  /** Run onMove again with the last event: the view scrolled under a still pointer. */
  replay(): void;
  /** End the gesture without its onUp: a second finger, a long press, the component going away. */
  abort(): void;
}

export interface GestureOptions {
  /** Pixels the pointer may wander before it counts as a drag: 10 for a finger, 3 for a mouse. */
  threshold?: number;
  /**
   * Take the pointer only once it has moved past the threshold, so a click or double-click still
   * lands on what was pressed (a captured pointer's click goes to the element holding it).
   */
  lazy?: boolean;
  edgeScroll?: 'x' | 'xy';
  onMove?: (ev: PointerEvent, g: Gesture) => void;
  onUp?: (ev: PointerEvent, g: Gesture) => void;
  /** A finger held still: the gesture is aborted and this runs instead (the long press is touch's right click). */
  onLongPress?: (ev: PointerEvent) => void;
  /** The gesture ended without onUp: undo any preview it had put up. */
  onAbort?: () => void;
}

/** Taken as a drag starts; what it returns lets go once the drag's onUp or onAbort has run. */
let holdForDrag: () => () => void = () => () => undefined;

/**
 * What a drag holds while it lasts: the studio's actions hold the agent's changes back, so they
 * don't land under a drag (which works from the song as it was pressed) and its own step lands first.
 */
export function holdDuringDrags(take: () => () => void): void {
  holdForDrag = take;
}

/** Capture the pointer from a pointerdown and follow it to the end. */
export function capture(e: ReactPointerEvent, o: GestureOptions): Gesture {
  const el = e.currentTarget as HTMLElement;
  const id = e.pointerId;
  const touch = e.pointerType === 'touch';
  const threshold = o.threshold ?? (touch ? 10 : 3);
  const x0 = e.clientX;
  const y0 = e.clientY;
  let done = false;
  let timer = 0;
  const letGo = holdForDrag();
  const g: Gesture = {
    last: e.nativeEvent,
    moved: false,
    edgeScroll: o.edgeScroll,
    replay: () => {
      if (!done) o.onMove?.(g.last, g);
    },
    abort: () => {
      if (done) return;
      finish();
      try {
        o.onAbort?.();
      } finally {
        letGo();
      }
    },
  };
  // until it holds the pointer, a lazy gesture hears it wherever it goes
  const on: HTMLElement | Window = o.lazy ? window : el;
  const take = () => {
    try {
      el.setPointerCapture(id);
    } catch {
      // the pointer may already be gone
    }
  };
  const finish = () => {
    done = true;
    window.clearTimeout(timer);
    on.removeEventListener('pointermove', move as EventListener);
    on.removeEventListener('pointerup', up as EventListener);
    on.removeEventListener('pointercancel', cancel as EventListener);
    try {
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    } catch {
      // the element may already be gone
    }
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    g.last = ev;
    if (!g.moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) >= threshold) {
      g.moved = true;
      window.clearTimeout(timer);
      if (o.lazy) take();
    }
    o.onMove?.(ev, g);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    g.last = ev;
    finish();
    try {
      o.onUp?.(ev, g);
    } finally {
      letGo();
    }
  };
  const cancel = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    g.abort();
  };
  if (!o.lazy) take();
  on.addEventListener('pointermove', move as EventListener);
  on.addEventListener('pointerup', up as EventListener);
  on.addEventListener('pointercancel', cancel as EventListener);
  if (touch && o.onLongPress) {
    timer = window.setTimeout(() => {
      if (done || g.moved) return;
      g.abort();
      navigator.vibrate?.(10);
      o.onLongPress?.(g.last);
    }, LONG_PRESS_MS);
  }
  return g;
}

/**
 * How far to scroll this frame while a drag rests near or past a box's edge: a steady pace in the
 * last pixels, faster the further the pointer has left the box.
 */
export function edgeScroll(
  ev: { clientX: number; clientY: number },
  rect: DOMRect,
  axes: 'x' | 'xy',
): { dx: number; dy: number } {
  const amount = (p: number, size: number) => {
    if (p < EDGE_PX) return -(8 + (EDGE_PX - p) / 4);
    if (p > size - EDGE_PX) return 8 + (p - (size - EDGE_PX)) / 4;
    return 0;
  };
  return {
    dx: amount(ev.clientX - rect.left, rect.width),
    dy: axes === 'xy' ? amount(ev.clientY - rect.top, rect.height) : 0,
  };
}

/** Two fingers on a canvas: their distance apart sets the zoom. */
export class Pinch {
  private pts = new Map<number, { x: number; y: number }>();
  /** From the second finger landing until the last one lifts; taps and drags are ignored meanwhile. */
  active = false;
  /** A finger landed: true once two are down. */
  down(e: ReactPointerEvent): boolean {
    if (e.pointerType !== 'touch') return false;
    this.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.untilGone(e.pointerId);
    if (this.pts.size >= 2) this.active = true;
    return this.active;
  }
  /**
   * A finger's lift is also heard at the window, after the canvas has had its turn. The canvas
   * doesn't always hear it: a finger held still opens a menu over the canvas, the gesture lets the
   * pointer go, and the lift can land on the menu. A finger still counted as down would make every
   * touch after it the second finger of a pinch, and no tap or drag would get through again.
   */
  private untilGone(id: number): void {
    if (typeof window === 'undefined') return;
    const gone = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointerup', gone);
      window.removeEventListener('pointercancel', gone);
      if (this.pts.delete(id) && this.pts.size === 0) this.active = false;
    };
    window.addEventListener('pointerup', gone);
    window.addEventListener('pointercancel', gone);
  }
  /**
   * A finger moved: the zoom factor and the point between the fingers, while two are down, and how far
   * apart they are across and up and down (for a view that zooms the way the fingers spread).
   */
  move(e: ReactPointerEvent): { factor: number; x: number; y: number; dx: number; dy: number } | null {
    if (e.pointerType !== 'touch' || this.pts.size !== 2 || !this.pts.has(e.pointerId)) return null;
    const [a, b] = [...this.pts.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const before = Math.hypot(a.x - b.x, a.y - b.y);
    this.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [c, d] = [...this.pts.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const after = Math.hypot(c.x - d.x, c.y - d.y);
    if (before < 20 || after < 20) return null;
    return {
      factor: after / before,
      x: (c.x + d.x) / 2,
      y: (c.y + d.y) / 2,
      dx: Math.abs(c.x - d.x),
      dy: Math.abs(c.y - d.y),
    };
  }
  /** A finger lifted: true when it was the pinch's last. */
  up(e: ReactPointerEvent): boolean {
    this.pts.delete(e.pointerId);
    if (this.active && this.pts.size === 0) {
      this.active = false;
      return true;
    }
    return false;
  }
}

/**
 * The wheel on an element, with the page kept still: React's own wheel listener is passive, so a
 * trackpad pinch (wheel with ctrlKey) would zoom the page as well as the view. Deltas come back in
 * pixels whatever the browser counts in.
 */
export function useWheel(
  ref: RefObject<HTMLElement | null>,
  handler: (e: WheelEvent, dx: number, dy: number) => void,
): void {
  const fn = useRef(handler);
  fn.current = handler;
  const bound = useRef<HTMLElement | null>(null);
  const unbind = useRef<() => void>(() => undefined);
  // the element may appear later than the component (it renders once there's a project)
  useEffect(() => {
    const el = ref.current;
    if (el === bound.current) return;
    unbind.current();
    bound.current = el;
    if (!el) return;
    const on = (e: WheelEvent) => {
      e.preventDefault();
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      fn.current(e, e.deltaX * k, e.deltaY * k);
    };
    el.addEventListener('wheel', on, { passive: false });
    unbind.current = () => el.removeEventListener('wheel', on);
  });
  useEffect(() => () => unbind.current(), []);
}

/** Device pixel ratio as the canvases use it (capped at 2 on touch to cut iPhone DPR=3 GPU RAM by 56%). */
export const screenDpr = () => {
  const cap = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 2 : 3;
  return Math.min(cap, window.devicePixelRatio || 1);
};
