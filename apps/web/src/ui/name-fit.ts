/**
 * A window's name in its header (ui/window.tsx), whole however long it is and however narrow the window
 * or the screen: measured, never guessed from how many letters it has. Where it doesn't fit on one line
 * at its own size, the room left of it (a stage's header leaves some, to set the name off from the
 * buttons) gives way first, then the name gets smaller, down to `NAME_SMALLEST` of its size; and where it
 * still doesn't fit, it takes more lines at that size, broken between its words (data-wrap,
 * styles/app.css), the header growing to hold them. Never cut short at either side, never an ellipsis.
 */
import { type RefObject, useEffect, useLayoutEffect } from 'react';

/** The smallest a name gets before it takes another line, as a share of its own size. */
export const NAME_SMALLEST = 0.68;
/** The room a header keeps left of its name however long the name is (its own, where that's less). */
const LEAD_LEAST = 18;
/** Never smaller than this on one line, whatever its own size. */
const LEAST_PX = 10;

/**
 * The size to try first for a name `natural` px wide at `size` px, in `room` px: as big as fits, as text
 * of the same letters is as wide as its size (its spacing in em with it), between `least` and `size`.
 */
export function nameSize(size: number, natural: number, room: number, least: number): number {
  if (natural <= room || natural <= 0) return size;
  return Math.max(least, Math.min(size, Math.floor((size * room) / natural)));
}

/** The name's own words (not its category or family, a smaller line of its own) as they're drawn now. */
function wordsBox(name: HTMLElement): { left: number; right: number } | null {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const node of name.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      left = Math.min(left, r.left);
      right = Math.max(right, r.right);
    }
  }
  return left <= right ? { left, right } : null;
}

/** The room inside the name's box, between its padding. */
function roomOf(name: HTMLElement): { left: number; right: number } {
  const box = name.getBoundingClientRect();
  const cs = getComputedStyle(name);
  return {
    left: box.left + Number.parseFloat(cs.paddingLeft),
    right: box.right - Number.parseFloat(cs.paddingRight),
  };
}

/** How far the name's words reach past the room it has, on either side (or anything else in it does). */
function over(name: HTMLElement): number {
  const spill = Math.max(0, name.scrollWidth - name.clientWidth);
  const words = wordsBox(name);
  if (!words) return spill;
  const room = roomOf(name);
  return Math.max(spill, room.left - words.left, words.right - room.right);
}

const fits = (name: HTMLElement) => over(name) <= 0.5;

/** Fit a header's name to the room it has now (nothing where it has no name, or isn't laid out). */
export function fitName(header: HTMLElement): void {
  const name = header.querySelector<HTMLElement>(':scope > .name');
  if (!name || !header.clientWidth) return;
  // (as the stylesheet draws it, then measured)
  name.style.removeProperty('font-size');
  name.style.removeProperty('white-space');
  name.removeAttribute('data-wrap');
  header.removeAttribute('data-wrap');
  header.style.removeProperty('padding-left');
  header.style.removeProperty('height');
  header.style.removeProperty('min-height');
  if (fits(name)) return;
  // the room left of the name first, down to what any header keeps
  const lead = Number.parseFloat(getComputedStyle(header).paddingLeft) || 0;
  const leadLeast = Math.min(lead, LEAD_LEAST);
  if (lead > leadLeast) {
    header.style.paddingLeft = `${Math.max(leadLeast, lead - Math.ceil(over(name)) * 2)}px`;
    if (fits(name)) return;
    header.style.paddingLeft = `${leadLeast}px`;
    if (fits(name)) return;
  }
  // then smaller, on its one line: a first guess from the letters' widths, then a pixel at a time
  const size = Number.parseFloat(getComputedStyle(name).fontSize) || 12;
  const least = Math.max(LEAST_PX, Math.round(size * NAME_SMALLEST));
  const words = wordsBox(name);
  const room = roomOf(name);
  let px = words ? nameSize(size, words.right - words.left, room.right - room.left, least) : size;
  name.style.fontSize = `${px}px`;
  while (!fits(name) && px > least) {
    px -= 1;
    name.style.fontSize = `${px}px`;
  }
  if (fits(name)) return;
  // then on more lines at that size, broken between its words, the header as tall as they need (and
  // never less tall than it was); set here, over whatever a skin's header keeps to one line and one height
  header.style.minHeight = `${header.offsetHeight}px`;
  header.style.height = 'auto';
  name.style.whiteSpace = 'normal';
  name.setAttribute('data-wrap', '');
  header.setAttribute('data-wrap', '');
}

/**
 * Keep a window's header name fitted: as it opens, whenever the header's width changes (a window on a
 * narrower screen, a phone turned), when what's in the header changes (its words, a button shown), and
 * once a font still loading has come.
 */
export function useFitName(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const header = ref.current;
    if (!header) return;
    fitName(header);
    // (what the header holds changing: fitted before it's drawn; the fitting itself changes no words)
    const words = new MutationObserver(() => fitName(header));
    words.observe(header, { childList: true, subtree: true, characterData: true });
    return () => words.disconnect();
  }, [ref]);
  useEffect(() => {
    const header = ref.current;
    if (!header || typeof ResizeObserver === 'undefined') return;
    let width = header.clientWidth;
    let frame = 0;
    // (in the next frame: fitted in the observer's own call, the header's new height is one it misses)
    const again = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitName(header));
    };
    const watch = new ResizeObserver(() => {
      if (header.clientWidth === width) return;
      width = header.clientWidth;
      again();
    });
    watch.observe(header);
    document.fonts?.addEventListener('loadingdone', again);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      document.fonts?.removeEventListener('loadingdone', again);
    };
  }, [ref]);
}
