import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_PRESS_MS } from '../src/ui/gesture.ts';
import { createHold } from '../src/ui/hold.ts';

/** A window that hears pointer events and keeps time with the test's clock. */
class Win extends EventTarget {
  setTimeout = (fn: () => void, ms: number) => setTimeout(fn, ms);
  clearTimeout = (t: ReturnType<typeof setTimeout>) => clearTimeout(t);
}

let win: Win;
const send = (type: string, at: { pointerId?: number; clientX?: number; clientY?: number } = {}) =>
  win.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, clientX: 100, clientY: 200, ...at }));
const finger = { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200 };
const mouse = { pointerType: 'mouse', pointerId: 1, clientX: 100, clientY: 200 };
const ask = (x = 100, y = 200) => ({ clientX: x, clientY: y, preventDefault: vi.fn() });

beforeEach(() => {
  vi.useFakeTimers();
  win = new Win();
  vi.stubGlobal('window', win);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a finger held on a control with a menu', () => {
  it('opens the menu where it rests, once it has rested long enough', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(menu).not.toHaveBeenCalled();
    expect(hold.opened).toBe(false);
    vi.advanceTimersByTime(1);
    expect(menu).toHaveBeenCalledExactlyOnceWith(100, 200);
    expect(hold.opened).toBe(true);
  });

  it('is a tap when it lifts first', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    vi.advanceTimersByTime(200);
    send('pointerup');
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menu).not.toHaveBeenCalled();
    expect(hold.opened).toBe(false);
  });

  it('is a scroll or a drag when it wanders off, or the browser takes it', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    send('pointermove', { clientX: 104, clientY: 203 });
    send('pointermove', { clientX: 100, clientY: 212 });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    hold.down(finger, menu);
    send('pointercancel');
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menu).not.toHaveBeenCalled();
  });

  it('still opens it after a tremble, and whatever another finger does', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    send('pointermove', { clientX: 104, clientY: 203 });
    send('pointerup', { pointerId: 2 });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menu).toHaveBeenCalledOnce();
  });

  it('opens it once where the browser asks for the menu too, whichever comes first', () => {
    const early = createHold();
    const menu = vi.fn();
    early.down(finger, menu);
    vi.advanceTimersByTime(300);
    const e = ask(101, 201);
    early.context(e, menu);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(early.opened).toBe(true);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menu).toHaveBeenCalledExactlyOnceWith(101, 201);

    const late = createHold();
    const other = vi.fn();
    late.down(finger, other);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    late.context(ask(), other);
    expect(other).toHaveBeenCalledOnce();
  });

  it('forgets the last press when the next begins', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(hold.opened).toBe(true);
    hold.down(finger, menu);
    expect(hold.opened).toBe(false);
  });

  it('waits no longer once its control has gone', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    hold.cancel();
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menu).not.toHaveBeenCalled();
  });
});

describe('a mouse on the same control', () => {
  it('opens the menu with a right-click, and never by resting', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(mouse, menu);
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(menu).not.toHaveBeenCalled();
    hold.context(ask(40, 50), menu);
    expect(menu).toHaveBeenCalledExactlyOnceWith(40, 50);
    // (its next click is the control's own)
    expect(hold.opened).toBe(false);
  });
});

describe('a finger the control keeps (a fader or a knob being ridden)', () => {
  it('opens nothing once the control has moved, however long it rests after', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    // (a nudge within the tremble the hold allows, that moved the fader)
    vi.advanceTimersByTime(200);
    send('pointermove', { clientX: 100, clientY: 206 });
    hold.keep();
    vi.advanceTimersByTime(LONG_PRESS_MS * 4);
    // the browser's own held-finger menu (Android's) neither
    const e = ask();
    hold.context(e, menu);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(menu).not.toHaveBeenCalled();
    expect(hold.opened).toBe(false);
  });

  it('opens nothing for a finger resting on it from the start (the song playing)', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    hold.keep();
    vi.advanceTimersByTime(LONG_PRESS_MS * 4);
    expect(menu).not.toHaveBeenCalled();
  });

  it('holds for that touch only: the next one, or a menu asked for once it lifts, opens it', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(finger, menu);
    hold.keep();
    send('pointerup');
    hold.context(ask(), menu);
    expect(menu).toHaveBeenCalledOnce();
    hold.down(finger, menu);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menu).toHaveBeenCalledTimes(2);
  });

  it('changes nothing for a mouse: its right-click is still the menu', () => {
    const hold = createHold();
    const menu = vi.fn();
    hold.down(mouse, menu);
    hold.keep();
    hold.context(ask(), menu);
    expect(menu).toHaveBeenCalledOnce();
  });
});
