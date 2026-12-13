/**
 * A box that scrolls without a scrollbar says there is more by fading the edge that has it. This
 * keeps the marks its style fades by: data-above and data-below for a box that scrolls up and down,
 * data-before and data-after for one that scrolls sideways.
 */
import { type RefObject, useEffect } from 'react';

/** Whether a scrolled box holds more before and after what it shows (its scroll, its content's size, its own). */
export function scrollCue(start: number, content: number, box: number): { before: boolean; after: boolean } {
  return { before: start > 1, after: content - box - start > 1 };
}

/**
 * The boxes whose marks are due. They're all read before any is marked: a mark changes the box's
 * style, so a box read after another was marked has the page laid out again first. A mixer's
 * strips, opened together and each read and marked in turn, laid the page out once for each strip,
 * and a big song's mixer took a second to open.
 */
const due = new Map<HTMLElement, 'x' | 'y'>();
let queued = false;

function markDue(): void {
  queued = false;
  const read = [...due].map(([el, axis]) => ({
    el,
    axis,
    cue:
      axis === 'y'
        ? scrollCue(el.scrollTop, el.scrollHeight, el.clientHeight)
        : scrollCue(Math.abs(el.scrollLeft), el.scrollWidth, el.clientWidth),
  }));
  due.clear();
  for (const { el, axis, cue } of read) {
    el.toggleAttribute(axis === 'y' ? 'data-above' : 'data-before', cue.before);
    el.toggleAttribute(axis === 'y' ? 'data-below' : 'data-after', cue.after);
  }
}

/**
 * Mark a box once the code running now is done, with every other box marked meanwhile. (That is
 * still before the page is drawn again: nothing is ever shown with the marks it had before.)
 */
export function markScrollCue(el: HTMLElement, axis: 'x' | 'y'): void {
  due.set(el, axis);
  if (queued) return;
  queued = true;
  queueMicrotask(markDue);
}

/**
 * One watcher for every box's size and the sizes of what's directly in it. A change anywhere comes
 * in one call, so the boxes it touched are marked together. (A watcher of each box's own was called
 * for each box in turn, and each call's marks were made before the next box was read: a big song's
 * mixer, as its strips settled, was laid out again once for each strip.) An element can be watched
 * for more than one box (a box inside another), and is let go once no box needs it.
 */
const owners = new Map<Element, Map<HTMLElement, 'x' | 'y'>>();
let sizes: ResizeObserver | null = null;

function sizesNow(): ResizeObserver {
  sizes ??= new ResizeObserver((entries) => {
    for (const entry of entries) for (const [box, axis] of owners.get(entry.target) ?? []) markScrollCue(box, axis);
  });
  return sizes;
}

function watchFor(el: Element, box: HTMLElement, axis: 'x' | 'y'): void {
  let boxes = owners.get(el);
  if (!boxes) {
    boxes = new Map();
    owners.set(el, boxes);
    sizesNow().observe(el);
  }
  boxes.set(box, axis);
}

function unwatchFor(el: Element, box: HTMLElement): void {
  const boxes = owners.get(el);
  if (!boxes) return;
  boxes.delete(box);
  if (boxes.size) return;
  owners.delete(el);
  sizes?.unobserve(el);
}

/**
 * Keep a box's marks from now on: read again as it scrolls, and as it or anything directly in it
 * changes size or comes and goes (what a box holds can outgrow it without the box itself changing).
 * Returns what stops it, letting go of everything it watched.
 */
export function watchBox(el: HTMLElement, axis: 'x' | 'y'): () => void {
  const on = () => markScrollCue(el, axis);
  el.addEventListener('scroll', on, { passive: true });
  let watched = new Set<Element>();
  const watch = () => {
    const now = new Set<Element>([el, ...el.children]);
    for (const x of watched) if (!now.has(x)) unwatchFor(x, el);
    for (const x of now) if (!watched.has(x)) watchFor(x, el, axis);
    watched = now;
  };
  const children = new MutationObserver(() => {
    watch();
    on();
  });
  children.observe(el, { childList: true });
  watch();
  on();
  return () => {
    el.removeEventListener('scroll', on);
    children.disconnect();
    for (const x of watched) unwatchFor(x, el);
    watched.clear();
    due.delete(el);
  };
}

/** Keep a scrolling box's marks while it's shown (watchBox). */
export function useScrollCue(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y' = 'y'): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return watchBox(el, axis);
  }, [ref, axis]);
}

/** How many elements the shared watcher holds (none once every box has gone). */
export const watchedCount = (): number => owners.size;
