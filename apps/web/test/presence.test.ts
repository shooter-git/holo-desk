import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('whether you’re at this device', () => {
  it('is HO[LO] in view, used within two minutes', async () => {
    const { isHere, AWAY_MS } = await import('../src/app/presence.ts');
    expect(AWAY_MS).toBe(120_000);
    expect(isHere(true, 0)).toBe(true);
    expect(isHere(true, AWAY_MS - 1)).toBe(true);
    expect(isHere(true, AWAY_MS)).toBe(false);
    expect(isHere(false, 0)).toBe(false);
  });

  it('leaves by itself once the page is left alone, and comes back as it’s used or shown again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    type Fn = (e?: Partial<PointerEvent>) => void;
    const handlers = new Map<string, Fn>();
    let focused = true;
    const doc = {
      visibilityState: 'visible',
      hasFocus: () => focused,
      addEventListener: (type: string, fn: Fn) => handlers.set(`document ${type}`, fn),
    };
    vi.stubGlobal('window', { addEventListener: (type: string, fn: Fn) => handlers.set(type, fn) });
    // (what you do is trusted; an event the page's own code dispatches isn't)
    const on = {
      get:
        (type: string) =>
        (e: Partial<PointerEvent> = {}) =>
          handlers.get(type)?.({ isTrusted: true, ...e }),
      has: (type: string) => handlers.has(type),
    };
    vi.stubGlobal('document', doc);
    const P = await import('../src/app/presence.ts');
    let told = 0;
    P.watchAtDevice(() => told++);
    P.installPresence();
    // the page just opened: you opened it
    expect(P.atDevice()).toBe(true);
    vi.advanceTimersByTime(P.AWAY_MS - 1_000);
    expect(P.atDevice()).toBe(true);
    // the pointer moved: two minutes from then
    on.get('pointermove')({ screenX: 10, screenY: 20 });
    vi.advanceTimersByTime(P.AWAY_MS - 1_000);
    expect(P.atDevice()).toBe(true);
    expect(told).toBe(0);
    vi.advanceTimersByTime(1_100);
    expect(P.atDevice()).toBe(false);
    expect(told).toBe(1);
    // not a "move" where the pointer already was (the page moved under it), nor an event the page made
    on.get('pointermove')({ screenX: 10, screenY: 20 });
    on.get('keydown')({ isTrusted: false });
    expect(P.atDevice()).toBe(false);
    // a key: back at once
    on.get('keydown')();
    expect(P.atDevice()).toBe(true);
    expect(told).toBe(2);
    // hidden (another tab, the phone locked): away at once; shown again, back
    doc.visibilityState = 'hidden';
    on.get('document visibilitychange')();
    expect(P.atDevice()).toBe(false);
    // (used while hidden is no use: nobody sees it)
    on.get('pointerdown')();
    expect(P.atDevice()).toBe(false);
    doc.visibilityState = 'visible';
    on.get('document visibilitychange')();
    expect(P.atDevice()).toBe(true);
    expect(told).toBe(4);
    // shown without the keys (a window above it closed, the screen woke): it waits to be used
    vi.advanceTimersByTime(P.AWAY_MS + 1_000);
    doc.visibilityState = 'hidden';
    on.get('document visibilitychange')();
    focused = false;
    doc.visibilityState = 'visible';
    on.get('document visibilitychange')();
    expect(P.atDevice()).toBe(false);
    // an instrument played into it (USB, HO[LO] Engine: audio/midi.ts): you're here
    P.played();
    expect(P.atDevice()).toBe(true);
    // a touch, the wheel and the window's focus count too; a scroll alone doesn't (the studio scrolls itself)
    for (const type of ['touchstart', 'wheel', 'focus']) expect(on.has(type), type).toBe(true);
    expect(on.has('scroll')).toBe(false);
  });
});
