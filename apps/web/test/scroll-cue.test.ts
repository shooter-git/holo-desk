import { describe, expect, it } from 'vitest';
import { markScrollCue, scrollCue } from '../src/ui/scroll-cue.ts';

describe('which edges of a scrolled box have more', () => {
  it('neither, when everything shows', () => {
    expect(scrollCue(0, 120, 120)).toEqual({ before: false, after: false });
  });

  it('after at the start, both in the middle, before at the end', () => {
    expect(scrollCue(0, 400, 120)).toEqual({ before: false, after: true });
    expect(scrollCue(100, 400, 120)).toEqual({ before: true, after: true });
    expect(scrollCue(280, 400, 120)).toEqual({ before: true, after: false });
  });

  it('a pixel’s rounding isn’t more', () => {
    expect(scrollCue(0.5, 120.6, 120)).toEqual({ before: false, after: false });
  });
});

/** A box standing in for a scrolled one: what's read of it and marked on it goes, in order, to the log. */
function box(name: string, log: string[], size: { top: number; content: number; height: number }) {
  const marks = new Set<string>();
  const el = {
    get scrollTop() {
      log.push(`read ${name}`);
      return size.top;
    },
    get scrollHeight() {
      return size.content;
    },
    get clientHeight() {
      return size.height;
    },
    toggleAttribute(attr: string, on: boolean) {
      log.push(`mark ${name}`);
      if (on) marks.add(attr);
      else marks.delete(attr);
      return on;
    },
  };
  return { el: el as unknown as HTMLElement, marks };
}

describe('marking scrolled boxes', () => {
  it('reads every box marked together before it marks any, and each once', async () => {
    // (a mark read after another was written lays the page out again: a mixer's strips, opened
    // together, laid it out once for each strip)
    const log: string[] = [];
    const top = box('top', log, { top: 0, content: 400, height: 120 });
    const middle = box('middle', log, { top: 100, content: 400, height: 120 });
    const whole = box('whole', log, { top: 0, content: 120, height: 120 });
    for (const b of [top, middle, whole, top]) markScrollCue(b.el, 'y');
    // nothing yet: the marks wait for the code that asked for them to be done
    expect(log).toEqual([]);
    await Promise.resolve();
    expect(log).toEqual([
      'read top',
      'read middle',
      'read whole',
      'mark top',
      'mark top',
      'mark middle',
      'mark middle',
      'mark whole',
      'mark whole',
    ]);
    expect([...top.marks]).toEqual(['data-below']);
    expect([...middle.marks].sort()).toEqual(['data-above', 'data-below']);
    expect([...whole.marks]).toEqual([]);

    // asked again later, a box is read again
    log.length = 0;
    markScrollCue(whole.el, 'y');
    await Promise.resolve();
    expect(log).toEqual(['read whole', 'mark whole', 'mark whole']);
  });
});
