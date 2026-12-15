/**
 * A finger held still on one of the studio's own controls (a slot in the mixer) is its right-click:
 * the control's menu opens where the finger rests. Some browsers raise `contextmenu` for a held
 * finger (Android's), others never do (an iPhone's), so a control with a menu can't leave a finger
 * to that event: it times the press itself, and opens the menu once whichever comes first.
 */
import { useEffect, useRef } from 'react';
import { LONG_PRESS_MS } from './gesture.ts';

type OpenAt = (x: number, y: number) => void;

/** How far a resting finger may wander before it isn't holding (px), as on the editors' canvases. */
const WANDER = 10;

interface Press {
  pointerType: string;
  pointerId: number;
  clientX: number;
  clientY: number;
}

interface MenuAsk {
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

export interface Hold {
  /** From the control's pointerdown: a finger that then rests there opens `menu` under it. */
  down(e: Press, menu: OpenAt): void;
  /** From the control's contextmenu: the right-click's menu, and a held finger's where the browser raises this for it. */
  context(e: MenuAsk, menu: OpenAt): void;
  /** Whether the press last begun opened the menu: what ends it (a click, a drag's end) isn't the control's. */
  readonly opened: boolean;
  /**
   * The finger now down is the control's (a fader or a knob it has moved, or one held as the song
   * plays: riding it): no menu for it, from the timer or from the browser's contextmenu.
   */
  keep(): void;
  /** Stop waiting on a finger: the control has gone. */
  cancel(): void;
}

export function createHold(): Hold {
  let opened = false;
  /** The finger now down was kept by the control (keep()); a press after it starts afresh. */
  let kept = false;
  /** Whether the press last begun is a finger's. */
  let finger = false;
  /** Ends the wait on the finger now down, if there is one. */
  let letGo: (() => void) | null = null;
  return {
    get opened() {
      return opened;
    },
    down(e, menu) {
      letGo?.();
      opened = false;
      kept = false;
      finger = e.pointerType === 'touch';
      if (!finger) return;
      const { pointerId: id, clientX: x, clientY: y } = e;
      const timer = window.setTimeout(() => {
        letGo?.();
        opened = true;
        navigator.vibrate?.(10);
        menu(x, y);
      }, LONG_PRESS_MS);
      // (a finger that wanders off, lifts first, or is taken by the browser for a scroll isn't holding)
      const move = (ev: PointerEvent) => {
        if (ev.pointerId === id && Math.hypot(ev.clientX - x, ev.clientY - y) > WANDER) letGo?.();
      };
      const end = (ev: PointerEvent) => {
        if (ev.pointerId === id) letGo?.();
      };
      letGo = () => {
        letGo = null;
        window.clearTimeout(timer);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    },
    keep() {
      if (!finger || opened || kept) return;
      letGo?.();
      kept = true;
      // (until the finger lifts: a menu asked for after that, a key's or a click's, is a menu)
      const lift = () => {
        kept = false;
        window.removeEventListener('pointerup', lift);
        window.removeEventListener('pointercancel', lift);
      };
      window.addEventListener('pointerup', lift);
      window.addEventListener('pointercancel', lift);
    },
    context(e, menu) {
      e.preventDefault();
      // a finger the control kept (a fader being ridden): the browser's held-finger menu isn't wanted
      if (kept) return;
      // the timer got there first: the menu is open already
      if (opened) return;
      // raised for a finger still down: this is its menu, and the timer has nothing left to open
      if (letGo) {
        letGo();
        opened = true;
      }
      menu(e.clientX, e.clientY);
    },
    cancel() {
      letGo?.();
    },
  };
}

/** One control's (or one strip's: a finger holds one slot at a time) held-finger menu. */
export function useHold(): Hold {
  const ref = useRef<Hold | null>(null);
  ref.current ??= createHold();
  const hold = ref.current;
  useEffect(() => () => hold.cancel(), [hold]);
  return hold;
}
