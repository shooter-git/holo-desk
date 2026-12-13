import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NAME_SMALLEST, nameSize } from '../src/ui/name-fit.ts';

// A window's words are whole on every screen: its name in its header fitted to the room it has (measured,
// never guessed from how many letters it has), and nothing in it cut short with an ellipsis or a limit on
// its lines, nor squeezed under the control beside it. What's drawn is checked in a browser
// (tools/ui-check.mjs, windowWhole); this keeps the stylesheet and the sizes from going back.

interface Rule {
  selector: string;
  media: string[];
  body: string;
}

/** The stylesheet's rules: each one's selector, the @media blocks around it, and its declarations. */
function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = '';
  for (const ch of text) {
    if (ch === '{') {
      stack.push(buf.trim().replace(/\s+/g, ' '));
      buf = '';
    } else if (ch === '}') {
      const prelude = stack.pop() ?? '';
      if (!prelude.startsWith('@'))
        out.push({ selector: prelude, media: stack.filter((p) => p.startsWith('@media')), body: buf });
      buf = '';
    } else buf += ch;
  }
  return out;
}

const css = readFileSync(resolve(import.meta.dirname, '../src/styles/app.css'), 'utf8');
const all = rules(css);
const declared = (selector: string, property: string) =>
  all.filter(
    (r) =>
      r.selector.split(',').some((s) => s.trim() === selector) && new RegExp(`(^|;|\\s)${property}\\s*:`).test(r.body),
  );

describe('a window’s name in its header', () => {
  it('keeps its own size where it fits', () => {
    expect(nameSize(28, 250, 300, 19)).toBe(28);
    expect(nameSize(28, 300, 300, 19)).toBe(28);
  });

  it('gets as much smaller as its room is short, to a whole pixel that fits', () => {
    // (Analog Machine at 28 px is ~285 px wide; in 220 px it's 21 px)
    expect(nameSize(28, 285, 220, 19)).toBe(21);
    expect((nameSize(28, 285, 220, 19) * 285) / 28).toBeLessThanOrEqual(220);
  });

  it('never smaller than its least, never bigger than its own size', () => {
    expect(nameSize(28, 900, 100, 19)).toBe(19);
    expect(nameSize(12, 40, 1000, 10)).toBe(12);
    expect(NAME_SMALLEST).toBeGreaterThan(0.5);
    expect(NAME_SMALLEST).toBeLessThan(1);
  });

  it('is fitted by measuring, not guessed from how many letters it has', () => {
    const mixer = readFileSync(resolve(import.meta.dirname, '../src/ui/Mixer.tsx'), 'utf8');
    expect(mixer).not.toMatch(/length > \d+ \? ' long'/);
    expect(declared('.plugin-window.panel.stage-layout header .name.long', 'font-size')).toEqual([]);
    const win = readFileSync(resolve(import.meta.dirname, '../src/ui/window.tsx'), 'utf8');
    expect(win).toMatch(/useFitName\(head\)/);
  });

  it('takes more lines where even its least size doesn’t fit, with no limit on them', () => {
    const fit = readFileSync(resolve(import.meta.dirname, '../src/ui/name-fit.ts'), 'utf8');
    expect(fit).toMatch(/name\.style\.whiteSpace = 'normal'/);
    expect(declared('.plugin-window header[data-wrap] > .name[data-wrap]', 'overflow-wrap').length).toBe(1);
    const clamped = all.filter((r) => /header \.name/.test(r.selector) && /line-clamp/.test(r.body));
    expect(clamped.map((r) => r.selector)).toEqual([]);
  });
});

describe('words in a window, whole', () => {
  // what was cut short with an ellipsis or a limit on its lines, and where it takes more lines now
  const WHOLE = [
    '.kit-pad-name',
    '.plugin-window.sheet .kit-pad-name',
    '.preset-box-name .grow',
    '.plugin-window header .owner-name',
    '.pro-toolbar .sidechain-btn .grow',
    '.studio-band-name',
    '.eq-band > .label',
  ];
  for (const selector of WHOLE)
    it(`${selector}: no ellipsis, no limit on its lines, not kept to one line`, () => {
      const mine = all.filter((r) => r.selector.split(',').some((s) => s.trim() === selector));
      expect(mine.length, `${selector} has rules`).toBeGreaterThan(0);
      for (const r of mine) {
        expect(r.body, selector).not.toMatch(/text-overflow:\s*ellipsis/);
        expect(r.body, selector).not.toMatch(/line-clamp/);
        expect(r.body, selector).not.toMatch(/white-space:\s*nowrap/);
      }
    });

  it('a pad’s row is as tall as its longest name', () => {
    expect(declared('.kit-pad-grid', 'grid-auto-rows')[0]?.body).toMatch(/grid-auto-rows:\s*minmax\(56px,\s*auto\)/);
  });

  it('a control in a plugin’s face is never squeezed under the next one', () => {
    const cell = declared('.pl-cell', 'flex-shrink');
    expect(cell[0]?.body).toMatch(/flex-shrink:\s*0/);
    expect(cell[0]?.media).toEqual([]);
    // (where a row or the sections haven't the room, they take another line, on every screen)
    expect(declared('.pl-row', 'flex-wrap').find((r) => !r.media.length)?.body).toMatch(/flex-wrap:\s*wrap/);
    expect(declared('.pl-secs:not(.pl-grid)', 'flex-wrap').find((r) => !r.media.length)?.body).toMatch(
      /flex-wrap:\s*wrap/,
    );
  });

  it('a face is measured with every row on one line (and the window made as wide as that)', () => {
    const measuring = all.find((r) => r.selector === '[data-measuring] :is(.pl-secs, .pl-row)');
    expect(measuring?.body).toMatch(/flex-wrap:\s*nowrap/);
    const mixer = readFileSync(resolve(import.meta.dirname, '../src/ui/Mixer.tsx'), 'utf8');
    expect(mixer).toMatch(/measureLayout\(face\)/);
  });
});
