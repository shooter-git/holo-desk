import { describe, expect, it } from 'vitest';
import { toLoadText } from '../src/ui/ControlBar.tsx';

describe('the display’s caption while a song’s sounds load', () => {
  it('counts one sound as one, and more as more', () => {
    expect(toLoadText(1)).toBe('1 sound to load');
    expect(toLoadText(2)).toBe('2 sounds to load');
    expect(toLoadText(12)).toBe('12 sounds to load');
  });

  it('leaves the word out where the display is compact', () => {
    expect(toLoadText(1, true)).toBe('1 to load');
    expect(toLoadText(2, true)).toBe('2 to load');
  });
});
