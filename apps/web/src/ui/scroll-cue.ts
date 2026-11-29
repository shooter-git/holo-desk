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
 * Keep a scrolling box's marks. They are read again as the box scrolls, and as it or anything
 * directly in it changes size or comes and goes: what a box holds can outgrow it without the box
 * itself changing.
 */
export function useScrollCue(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y' = 'y'): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => markScrollCue(el, axis);
    el.addEventListener('scroll', on, { passive: true });
    const sizes = new ResizeObserver(on);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of el.children) sizes.observe(child);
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
      sizes.disconnect();
      children.disconnect();
    };
  }, [ref, axis]);
}
