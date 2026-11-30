/**
 * The bar (a desktop's: on a phone or a tablet it's the page, ui/TalkPage.tsx) hangs from the top of the
 * screen, so on a touch screen a swipe up puts it away, as a swipe down on a phone's top bar brings it.
 * The card goes up with the finger; let go far enough up, or flicked, it goes on up and the bar closes,
 * and otherwise it drops back into place. The page's swipes (ui/page-swipe.ts) are judged by the same
 * rules, toward the side that puts it away.
 *
 * A swipe that would scroll is the scroll's: one that starts on a reply (or the list) that can still
 * go on is left to it, and only once that's at its end does a swipe up take the card. A finger held
 * still before it moves is the caret's, a selection's or a menu's, a sideways drag or a swipe down is
 * the browser's, and a slider is its own. A tap is a tap.
 *
 * The bar, and the page, keep to what shows of the screen (above the keyboard, when it's up):
 * useShownRoom.
 */
import { type RefObject, useEffect, useLayoutEffect } from 'react';
import { isTouch } from '../app/layout.ts';
import { closeBar } from '../app/store.ts';

/** How far a finger goes before it's a swipe or a scroll (less is a tap): judged before the browser scrolls. */
export const MOVE_PX = 6;
/** A finger held still this long before it moves is a press (the caret, a selection, a menu), not a swipe. */
export const HOLD_MS = 300;
/** How far up the card is drawn for it to close when it's let go; or, flicked, how far and how fast (px a ms). */
export const CLOSE_PX = 72;
export const FLICK_PX = 16;
export const FLICK_SPEED = 0.4;
/** How long the card takes to drop back, or to go on up and away (the style's transitions, the same). */
const BACK_MS = 180;
const AWAY_MS = 180;

/** Whether a box that scrolls shows the end of what it holds (within a pixel). */
export function atEnd(s: { scrollTop: number; clientHeight: number; scrollHeight: number }): boolean {
  return s.scrollHeight - s.clientHeight - s.scrollTop <= 1;
}

/** The side a card is swiped toward to put it away: the bar up, the page down (held upright) or right (a sheet). */
export type Toward = 'up' | 'down' | 'right' | 'left';

const vertical = (toward: Toward) => toward === 'up' || toward === 'down';

/** How far a move of (dx, dy) goes toward a side (less than none: away from it). */
export function along(dx: number, dy: number, toward: Toward): number {
  if (toward === 'up') return -dy;
  if (toward === 'down') return dy;
  return toward === 'right' ? dx : -dx;
}

/**
 * What a finger that has gone (dx, dy) since it went down, `ms` ago, is doing: nothing yet (null, a
 * tap so far), drawing the card toward its side ('swipe'), or something that's the browser's ('pass':
 * a scroll, a drag across, a swipe the other way, or a press held first).
 */
export function judgeToward(dx: number, dy: number, ms: number, toward: Toward = 'up'): 'swipe' | 'pass' | null {
  if (Math.hypot(dx, dy) < MOVE_PX) return null;
  const across = vertical(toward) ? Math.abs(dx) : Math.abs(dy);
  return ms <= HOLD_MS && along(dx, dy, toward) > across ? 'swipe' : 'pass';
}

/** The bar's: a finger drawing the card up. */
export const judge = (dx: number, dy: number, ms: number): 'swipe' | 'pass' | null => judgeToward(dx, dy, ms, 'up');

/**
 * Where the card is, drawn by a finger now `d` px from where it went down along the swipe's axis (dy
 * for up and down, dx across): toward its side with it, never the other way.
 */
export function drawnToward(d: number, toward: Toward = 'up'): number {
  return toward === 'up' || toward === 'left' ? Math.min(0, d) : Math.max(0, d);
}

/** The bar's: the card goes up with the finger, never down. */
export const drawn = (dy: number): number => drawnToward(dy, 'up');

/**
 * How fast a finger was going toward a side as it let go (px a ms), from where it was in the last
 * `window` ms: none if it rested before it let go.
 */
export function speedToward(
  moves: { x?: number; y?: number; at: number }[],
  now: number,
  toward: Toward = 'up',
  window = 100,
): number {
  const last = moves[moves.length - 1];
  if (!last || now - last.at > window) return 0;
  const first = moves.find((m) => last.at - m.at <= window) ?? last;
  if (last.at <= first.at) return 0;
  const d = (m: { x?: number; y?: number }) => (vertical(toward) ? (m.y ?? 0) : (m.x ?? 0));
  const moved = vertical(toward) ? along(0, d(last) - d(first), toward) : along(d(last) - d(first), 0, toward);
  return moved / (last.at - first.at);
}

/** The bar's: how fast a finger was going up as it let go. */
export const speedUp = (moves: { y: number; at: number }[], now: number, window = 100): number =>
  speedToward(moves, now, 'up', window);

/**
 * Whether a finger let go `up` px toward the side that puts the card away (above where it went down,
 * for the bar), going that way at `speed`, closes it.
 */
export const closes = (up: number, speed: number): boolean =>
  up >= CLOSE_PX || (up >= FLICK_PX && speed >= FLICK_SPEED);

/** Less motion is asked for: a card swiped away is gone, or back, at once. */
export const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How near words that are selected a finger is taken to be going for the selection's handles. */
const HANDLE_PX = 30;

/**
 * Whether a swipe up from (x, y) may take the card: not from a control of the reply's (a slider), not
 * from selected words or their handles, and not where what's under the finger can still scroll on.
 */
function mayTake(target: EventTarget | null, x: number, y: number, card: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest('input, textarea, select, [contenteditable]');
  if (control && !control.closest('.field')) return false;
  if (control instanceof HTMLInputElement && control.selectionStart !== control.selectionEnd) return false;
  const selected = document.getSelection();
  if (selected && !selected.isCollapsed && selected.rangeCount) {
    const r = selected.getRangeAt(0).getBoundingClientRect();
    if (x > r.left - HANDLE_PX && x < r.right + HANDLE_PX && y > r.top - HANDLE_PX && y < r.bottom + HANDLE_PX)
      return false;
  }
  for (let el: Element | null = target; el && el !== card; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY) && !atEnd(el))
      return false;
  }
  return true;
}

/**
 * A swipe up on the card closes the bar. The listeners are the card's own (a finger that starts outside
 * it is the scrim's), and the one for moves isn't passive: once a swipe has the card, the browser
 * mustn't scroll or bounce what's under the finger too.
 */
export function useSwipeUpToClose(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const card = ref.current;
    if (!card) return;
    let from: { x: number; y: number; at: number } | null = null;
    let swiping = false;
    let moves: { y: number; at: number }[] = [];
    let timer = 0;
    // the click a swipe ends with goes nowhere (a swipe that began on a button doesn't press it)
    let quietUntil = 0;

    const place = (state: 'drag' | 'back' | 'away' | null, y = 0) => {
      if (state) card.dataset.swipe = state;
      else delete card.dataset.swipe;
      card.style.setProperty('--swipe', `${y}px`);
    };
    // (with less motion asked for, it's back, or closed, at once)
    const back = () => {
      if (reducedMotion()) {
        place(null);
        return;
      }
      place('back');
      timer = window.setTimeout(() => place(null), BACK_MS);
    };
    // on up, out of sight, then it's closed
    const away = () => {
      if (reducedMotion()) {
        closeBar();
        return;
      }
      const y = Number.parseFloat(card.style.getPropertyValue('--swipe')) || 0;
      place('away', y - card.getBoundingClientRect().bottom - 8);
      timer = window.setTimeout(closeBar, AWAY_MS);
    };

    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      // a second finger ends a swipe, and the card drops back
      if (swiping) back();
      swiping = false;
      from =
        e.touches.length === 1 && t && mayTake(e.target, t.clientX, t.clientY, card)
          ? { x: t.clientX, y: t.clientY, at: e.timeStamp }
          : null;
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!from || !t || e.touches.length !== 1) return;
      const dy = t.clientY - from.y;
      if (!swiping) {
        const said = judge(t.clientX - from.x, dy, e.timeStamp - from.at);
        if (!said) return;
        if (said === 'pass') {
          from = null;
          return;
        }
        swiping = true;
        moves = [{ y: from.y, at: from.at }];
        window.clearTimeout(timer);
      }
      if (e.cancelable) e.preventDefault();
      moves.push({ y: t.clientY, at: e.timeStamp });
      if (moves.length > 16) moves.shift();
      place('drag', drawn(dy));
    };
    const end = (e: TouchEvent) => {
      const was = from;
      from = null;
      if (!was || !swiping) return;
      swiping = false;
      quietUntil = performance.now() + 300;
      const last = moves[moves.length - 1];
      const up = last ? was.y - last.y : 0;
      // (a touch the browser took back is let go of where it was)
      if (e.type === 'touchend' && closes(up, speedUp(moves, e.timeStamp))) away();
      else back();
    };
    const click = (e: MouseEvent) => {
      if (performance.now() >= quietUntil) return;
      e.preventDefault();
      e.stopPropagation();
    };

    card.addEventListener('touchstart', start, { passive: true });
    card.addEventListener('touchmove', move, { passive: false });
    card.addEventListener('touchend', end, { passive: true });
    card.addEventListener('touchcancel', end, { passive: true });
    card.addEventListener('click', click, true);
    return () => {
      window.clearTimeout(timer);
      card.removeEventListener('touchstart', start);
      card.removeEventListener('touchmove', move);
      card.removeEventListener('touchend', end);
      card.removeEventListener('touchcancel', end);
      card.removeEventListener('click', click, true);
    };
  }, [ref]);
}

/** Inputs that bring up no keyboard: a press, a pick or a slide. */
const NO_TEXT = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** The parts of an element in focus that say whether it takes text (an Element's, or a test's stand-in). */
export type Focused = {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
  shadowRoot?: { activeElement: Focused | null } | null;
};

/**
 * Whether what's in focus takes text, as only then can a keyboard on the screen be up: a field, an
 * editable element, a list to pick from, or a frame (what's in focus inside it can't be seen from here).
 */
export function takesText(el: Focused | null): boolean {
  let at = el;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  if (!at) return false;
  if (at.isContentEditable) return true;
  const tag = at.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'IFRAME') return true;
  return tag === 'INPUT' && !NO_TEXT.has((at.type ?? 'text').toLowerCase());
}

/** Whether what's in focus in the document takes text (takesText). */
export const typing = (): boolean => takesText(document.activeElement);

/** What shows of the page while a keyboard may cover its foot: from the top, how tall, and whether the foot is hidden. */
export type Shown = { top: number; height: number; covered: boolean };

/**
 * What shows of the page, the window `tall` and the visual viewport `top` and `height` down it: nothing
 * kept back (null) unless something takes text, since only then can a keyboard be up. A visual viewport
 * still saying a keyboard's height after it has gone (iOS, back from another app) leaves the page
 * whole.
 */
export function shownOf(tall: number, top: number, height: number, text: boolean): Shown | null {
  if (!text) return null;
  return { top, height, covered: tall - top - height > 1 };
}

/** How long a keyboard takes to come or go; what shows is measured again after it (iOS can be late saying). */
const SETTLE_MS = 400;

/**
 * Calls `fit` whenever what shows of the page may have changed: the visual viewport resized or
 * scrolled, the window resized, focus going into or out of a field, or the page shown again after
 * another app (iOS can come back still saying the keyboard's height, and send nothing as it learns
 * otherwise), and once more after each of the last two, when a keyboard would have settled. On a
 * touch screen a field in focus lets go of it as the page goes out of sight. Returns what stops it.
 */
export function watchShown(fit: () => void): () => void {
  const view = window.visualViewport;
  let timer = 0;
  const settle = () => {
    fit();
    window.clearTimeout(timer);
    timer = window.setTimeout(fit, SETTLE_MS);
  };
  const shown = () => {
    if (document.visibilityState === 'visible') settle();
    // a field in focus as another app comes lets go of it on a touch screen: its keyboard goes with
    // the page, and iOS can come back with the field in focus and no keyboard, still saying its height
    else if (isTouch() && typing()) (document.activeElement as HTMLElement | null)?.blur?.();
  };
  view?.addEventListener('resize', fit);
  view?.addEventListener('scroll', fit);
  window.addEventListener('resize', fit);
  document.addEventListener('focusin', settle);
  document.addEventListener('focusout', settle);
  document.addEventListener('visibilitychange', shown);
  window.addEventListener('pageshow', settle);
  window.addEventListener('focus', settle);
  return () => {
    window.clearTimeout(timer);
    view?.removeEventListener('resize', fit);
    view?.removeEventListener('scroll', fit);
    window.removeEventListener('resize', fit);
    document.removeEventListener('focusin', settle);
    document.removeEventListener('focusout', settle);
    document.removeEventListener('visibilitychange', shown);
    window.removeEventListener('pageshow', settle);
    window.removeEventListener('focus', settle);
  };
}

/**
 * What of the page shows, as --shown-top and --shown-height on the scrim (or the page's room): on a
 * phone, whose keyboard may cover the page rather than make it shorter, the bar or the page keeps
 * within it. data-covered says the foot of the screen is hidden (by the keyboard), and with it the room
 * kept for the home bar. With nothing that takes text in focus, no keyboard can be up: the properties
 * go, and the style's own (the whole screen) hold.
 */
export function useShownRoom(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const view = window.visualViewport;
    if (!el || !view) return;
    const fit = () => {
      const shown = shownOf(window.innerHeight, view.offsetTop, view.height, typing());
      if (shown) {
        el.style.setProperty('--shown-top', `${shown.top}px`);
        el.style.setProperty('--shown-height', `${shown.height}px`);
      } else {
        el.style.removeProperty('--shown-top');
        el.style.removeProperty('--shown-height');
      }
      el.toggleAttribute('data-covered', shown?.covered ?? false);
    };
    fit();
    return watchShown(fit);
  }, [ref]);
}
