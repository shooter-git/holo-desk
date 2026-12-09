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
    const on = new Map<string, () => void>();
    const doc = {
      visibilityState: 'visible',
      addEventListener: (type: string, fn: () => void) => on.set(`document ${type}`, fn),
    };
    vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => on.set(type, fn) });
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
    on.get('pointermove')?.();
    vi.advanceTimersByTime(P.AWAY_MS - 1_000);
    expect(P.atDevice()).toBe(true);
    expect(told).toBe(0);
    vi.advanceTimersByTime(1_100);
    expect(P.atDevice()).toBe(false);
    expect(told).toBe(1);
    // a key: back at once
    on.get('keydown')?.();
    expect(P.atDevice()).toBe(true);
    expect(told).toBe(2);
    // hidden (another tab, the phone locked): away at once; shown again, back
    doc.visibilityState = 'hidden';
    on.get('document visibilitychange')?.();
    expect(P.atDevice()).toBe(false);
    // (used while hidden is no use: nobody sees it)
    on.get('pointerdown')?.();
    expect(P.atDevice()).toBe(false);
    doc.visibilityState = 'visible';
    on.get('document visibilitychange')?.();
    expect(P.atDevice()).toBe(true);
    expect(told).toBe(4);
    // a touch, a scroll, the wheel and the window's focus count too
    for (const type of ['touchstart', 'scroll', 'wheel', 'focus']) expect(on.has(type), type).toBe(true);
  });
});
