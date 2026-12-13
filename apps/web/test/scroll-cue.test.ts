import { beforeAll, describe, expect, it, vi } from 'vitest';
import { markScrollCue, scrollCue, watchBox, watchedCount } from '../src/ui/scroll-cue.ts';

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

/** The browser's size watcher, standing in: what it watches, and a call telling it some of them changed size. */
class Sizes {
  static made = 0;
  static last: Sizes;
  watched = new Set<object>();
  constructor(private call: (entries: { target: object }[]) => void) {
    Sizes.made++;
    Sizes.last = this;
  }
  observe(el: object) {
    this.watched.add(el);
  }
  unobserve(el: object) {
    this.watched.delete(el);
  }
  disconnect() {
    this.watched.clear();
  }
  /** These elements changed size, told in one call. */
  resize(...els: object[]) {
    this.call(els.map((target) => ({ target })));
  }
}

/** The watcher of a box's children, standing in: the box it watches, and a call telling it they changed. */
class Children {
  static all: Children[] = [];
  target: object | null = null;
  constructor(readonly changed: () => void) {
    Children.all.push(this);
  }
  observe(target: object) {
    this.target = target;
  }
  disconnect() {
    this.target = null;
  }
  static of(box: HTMLElement): Children {
    const found = Children.all.find((c) => c.target === box);
    if (!found) throw new Error('no watcher on that box');
    return found;
  }
}

/** A scrolled box standing in, with children (plain stand-ins, or other boxes) and scroll listeners. */
function scroller(name: string, log: string[], children: object[] = []) {
  const { el } = box(name, log, { top: 0, content: 400, height: 120 });
  const listeners = new Set<unknown>();
  Object.assign(el, {
    children,
    addEventListener: (_: string, fn: unknown) => listeners.add(fn),
    removeEventListener: (_: string, fn: unknown) => listeners.delete(fn),
  });
  return { el, listeners, setChildren: (now: object[]) => Object.assign(el, { children: now }) };
}

/** The marks asked for so far are made (they wait for the code that asked to be done). */
const settle = () => Promise.resolve();

describe('watching scrolled boxes', () => {
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', Sizes);
    vi.stubGlobal('MutationObserver', Children);
  });

  it('marks every box one change of sizes touched together: each read before any is marked', async () => {
    const log: string[] = [];
    const childA = { name: 'a slot' };
    const childB = { name: 'b slot' };
    const a = scroller('a', log, [childA]);
    const b = scroller('b', log, [childB]);
    const stops = [watchBox(a.el, 'y'), watchBox(b.el, 'y')];
    await settle();
    log.length = 0;
    // (each strip had a watcher of its own, called one after another, each strip read and marked
    // before the next was read: the page was laid out again for every strip)
    expect(Sizes.made).toBe(1);
    Sizes.last.resize(childA, childB, b.el);
    await settle();
    expect(log).toEqual(['read a', 'read b', 'mark a', 'mark a', 'mark b', 'mark b']);
    for (const stop of stops) stop();
    expect(watchedCount()).toBe(0);
    expect(Sizes.last.watched.size).toBe(0);
  });

  it('lets a child go when it leaves the box, and watches one that comes', async () => {
    const log: string[] = [];
    const [one, two, three] = [{ n: 1 }, { n: 2 }, { n: 3 }];
    const s = scroller('slots', log, [one, two]);
    const stop = watchBox(s.el, 'y');
    expect([...Sizes.last.watched]).toEqual([s.el, one, two]);
    await settle();
    log.length = 0;
    s.setChildren([two, three]);
    Children.of(s.el).changed();
    expect(Sizes.last.watched.has(one)).toBe(false);
    expect(Sizes.last.watched.has(three)).toBe(true);
    // and the box is read again: what it holds changed
    await settle();
    expect(log).toEqual(['read slots', 'mark slots', 'mark slots']);
    stop();
    expect(watchedCount()).toBe(0);
  });

  it('watches a box inside another for both, and lets it go only once neither needs it', async () => {
    const log: string[] = [];
    const inner = scroller('inner', log);
    const outer = scroller('outer', log, [inner.el]);
    const stopInner = watchBox(inner.el, 'y');
    const stopOuter = watchBox(outer.el, 'y');
    await settle();
    log.length = 0;
    Sizes.last.resize(inner.el);
    await settle();
    expect(log.filter((l) => l.startsWith('read'))).toEqual(['read inner', 'read outer']);
    stopInner();
    // still a child of the outer box
    expect(Sizes.last.watched.has(inner.el)).toBe(true);
    expect(inner.listeners.size).toBe(0);
    stopOuter();
    expect(watchedCount()).toBe(0);
    expect(Sizes.last.watched.size).toBe(0);
  });

  it("doesn't mark a box that has gone before its marks were made", async () => {
    const log: string[] = [];
    const s = scroller('gone', log);
    const stop = watchBox(s.el, 'y');
    stop();
    await settle();
    expect(log).toEqual([]);
  });
});
