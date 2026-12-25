import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

describe('whether the pointer is a finger', () => {
  it('is asked of one query, and answered as it is now', async () => {
    // (a laptop whose screen folds back: its pointer goes from a mouse to a finger and back)
    const query = { matches: false };
    const matchMedia = vi.fn(() => query);
    vi.stubGlobal('window', { matchMedia, innerWidth: 1440, innerHeight: 900, addEventListener: () => undefined });
    const { isTouch } = await import('../src/app/layout.ts');
    matchMedia.mockClear();
    expect(isTouch()).toBe(false);
    query.matches = true;
    expect(isTouch()).toBe(true);
    query.matches = false;
    expect(isTouch()).toBe(false);
    expect(matchMedia).toHaveBeenCalledTimes(1);
    expect(matchMedia).toHaveBeenCalledWith('(pointer: coarse)');
  });
});
