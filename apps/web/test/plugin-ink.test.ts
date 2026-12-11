/**
 * A plugin window's lettering, read on what it's printed on (its plate; an amp's control panel; a wooden
 * deck's aluminum): its words (the second ink, see-through over it) at 4.5:1 at least, its marks and scales
 * (the third) at 3:1.
 */
import { PLUGINS } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { contrast, inkStrength, pluginLook, type RGB } from '../src/ui/plugin-look.ts';

const rgb = (v: string): RGB =>
  v.startsWith('#')
    ? [Number.parseInt(v.slice(1, 3), 16), Number.parseInt(v.slice(3, 5), 16), Number.parseInt(v.slice(5, 7), 16)]
    : (v.split(',').map(Number) as RGB);
const over = (ground: RGB, ink: RGB, a: number): RGB => ground.map((g, i) => g + ((ink[i] as number) - g) * a) as RGB;

describe("a plugin window's lettering", () => {
  const types = [...PLUGINS.map((p) => p.type), 'warmth'];

  it('reads its words at 4.5:1 and its marks at 3:1 on its plate and its panel', () => {
    const faint: string[] = [];
    for (const type of types) {
      const style = pluginLook(type).style as Record<string, string>;
      const ink = rgb(style['--ink-rgb'] as string);
      const skin = pluginLook(type).skin;
      // (an amp's lettering is on its control panel, a wooden deck's on its aluminum)
      const grounds =
        skin === 'amp'
          ? [rgb(style['--panel'] as string)]
          : skin === 'wood'
            ? [rgb('#b9bec1')]
            : [rgb(style['--plate'] as string), rgb(style['--panel'] as string)];
      for (const ground of grounds) {
        const words = contrast(over(ground, ink, Number(style['--ink-2-a'])), ground);
        const marks = contrast(over(ground, ink, Number(style['--ink-3-a'])), ground);
        if (words < 4.5) faint.push(`${type} words ${words.toFixed(2)}`);
        if (marks < 3) faint.push(`${type} marks ${marks.toFixed(2)}`);
      }
    }
    expect(faint).toEqual([]);
  });

  it('keeps a dark plate as quiet as it was drawn, firmer only where a plate needs it', () => {
    // (a black rack unit's: as drawn; a charcoal strip's a touch firmer, still quiet)
    const dark = pluginLook('roomreverb').style as Record<string, string>;
    expect(Number(dark['--ink-2-a'])).toBe(0.68);
    expect(Number(dark['--ink-3-a'])).toBe(0.42);
    const strip = pluginLook('eq').style as Record<string, string>;
    expect(Number(strip['--ink-2-a'])).toBeLessThanOrEqual(0.8);
    expect(Number(strip['--ink-3-a'])).toBeLessThan(0.54);
    // (the Passive EQ's grey-blue enamel with dark lettering: both firmer)
    const enamel = pluginLook('passiveeq').style as Record<string, string>;
    expect(Number(enamel['--ink-2-a'])).toBeGreaterThan(0.68);
    expect(Number(enamel['--ink-3-a'])).toBeGreaterThan(0.42);
  });

  it('finds the least strength that reads, or all of it', () => {
    expect(inkStrength([255, 255, 255], [[0, 0, 0]], 0.42, 3)).toBe(0.42);
    expect(inkStrength([128, 128, 128], [[120, 120, 120]], 0.42, 4.5)).toBe(1);
    const a = inkStrength([29, 27, 24], [[143, 156, 166]], 0.42, 4.6);
    expect(contrast(over([143, 156, 166], [29, 27, 24], a), [143, 156, 166])).toBeGreaterThanOrEqual(4.6);
    expect(contrast(over([143, 156, 166], [29, 27, 24], a - 0.02), [143, 156, 166])).toBeLessThan(4.6);
  });
});
