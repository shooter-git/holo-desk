import { describe, expect, it } from 'vitest';
import { onFontCome } from '../src/ui/frame.ts';

/** The page's fonts, as far as the canvases ask: whether theirs is there, and word of when it is. */
const fontsWith = (here: boolean) => {
  const asked = Promise.withResolvers<FontFace[]>();
  const seen = { loads: 0, redraws: 0 };
  const fonts = {
    check: () => here,
    load: () => {
      seen.loads++;
      return asked.promise;
    },
  } as unknown as FontFaceSet;
  return { fonts, seen, come: () => asked.resolve([]), fail: () => asked.reject(new Error('offline')) };
};
const settled = () => new Promise((r) => setTimeout(r));

describe('a canvas drawn before its typeface came', () => {
  it('is drawn once more when it comes', async () => {
    const { fonts, seen, come } = fontsWith(false);
    onFontCome(fonts, () => seen.redraws++);
    await settled();
    expect(seen.redraws).toBe(0);
    come();
    await settled();
    expect(seen).toEqual({ loads: 1, redraws: 1 });
  });

  it('isn’t drawn again, and nothing is waited for, where the typeface is there already', async () => {
    const { fonts, seen, come } = fontsWith(true);
    expect(onFontCome(fonts, () => seen.redraws++)).toBeUndefined();
    come();
    await settled();
    expect(seen).toEqual({ loads: 0, redraws: 0 });
  });

  it('is left as it is once its pane is gone, or where the typeface never comes', async () => {
    const gone = fontsWith(false);
    onFontCome(gone.fonts, () => gone.seen.redraws++)?.();
    gone.come();
    const offline = fontsWith(false);
    onFontCome(offline.fonts, () => offline.seen.redraws++);
    offline.fail();
    await settled();
    expect([gone.seen.redraws, offline.seen.redraws]).toEqual([0, 0]);
  });

  it('is left as it is by a browser that says nothing of its fonts', () => {
    expect(onFontCome(undefined, () => {})).toBeUndefined();
    expect(onFontCome({} as FontFaceSet, () => {})).toBeUndefined();
  });
});
