import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// A touch screen has no pointer resting anywhere, yet a phone keeps a tapped button's :hover until the next
// tap somewhere else: a hover drawn there sticks to whatever was tapped last (a window's About or Close left
// as a dark square over its icon). So a button's hover, a plugin window's and a Mixer slot's are drawn only
// where there's a pointer to rest (@media (hover: hover)); a press shows while it's held (:active).

interface Rule {
  selector: string;
  line: number;
  /** The @media conditions it's inside. */
  media: string[];
}

/** The stylesheet's rules: each one's selector, its line, and the @media blocks around it. */
function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = '';
  let line = 1;
  let start = 1;
  for (const ch of text) {
    if (ch === '\n') line++;
    if (ch === '{') {
      const prelude = buf.trim();
      if (!prelude.startsWith('@')) {
        out.push({
          selector: prelude.replace(/\s+/g, ' '),
          line: start,
          media: stack.filter((p) => p.startsWith('@media')),
        });
      }
      stack.push(prelude);
      buf = '';
    } else if (ch === '}' || ch === ';') {
      if (ch === '}') stack.pop();
      buf = '';
    } else {
      if (!buf.trim() && ch.trim()) start = line;
      buf += ch;
    }
  }
  return out;
}

const css = readFileSync(resolve(import.meta.dirname, '../src/styles/app.css'), 'utf8');
const all = rules(css);
const pointerOnly = (r: Rule) => r.media.some((m) => /\(\s*hover\s*:\s*hover\s*\)/.test(m));

/** What a finger presses in a window or the Mixer: buttons, a window's own controls, a strip's slots. */
const PRESSED =
  /\.btn\b|\.plugin-window|\.slot\b|\.slot-edit|\.kit-pad\b|\.fm6-op\b|\.prism-source\b|\.pro-step\b|\.sq-key\b|\.knob-value\b|\.stage-pages\b/;

describe('hovers on a touch screen', () => {
  it('reads the stylesheet', () => {
    expect(all.length).toBeGreaterThan(2000);
    expect(all.some((r) => r.selector === '.btn' && !r.media.length)).toBe(true);
  });

  it("draws a button's, a window's or a slot's hover only where a pointer can rest", () => {
    const sticky = all
      .filter((r) => r.selector.includes(':hover') && !pointerOnly(r))
      .flatMap((r) =>
        r.selector
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.includes(':hover') && PRESSED.test(s))
          // (a bare button's hover undoes the button's: nothing is drawn)
          .filter((s) => !/^\.btn\.bare:hover$/.test(s))
          .map((s) => `${r.line}: ${s}`),
      );
    expect(sticky).toEqual([]);
  });

  it("gives a window's buttons a press that shows while held, a ghost's in its own ink", () => {
    const active = all.filter(
      (r) => r.selector.includes('.plugin-window') && r.selector.includes(':active') && !r.media.length,
    );
    expect(active.some((r) => /button:not\(/.test(r.selector))).toBe(true);
    expect(active.some((r) => /\.btn\.ghost/.test(r.selector))).toBe(true);
    const ghost = css.slice(css.indexOf('.plugin-window :is(.btn.ghost, .pro-step):not(.on, :disabled):active'));
    expect(ghost.slice(0, 200)).toMatch(/currentColor/);
  });

  it("keeps a lit ghost (About while open) in its own ink, not the studio's blue fill", () => {
    const lit = all.find((r) => r.selector === '.plugin-window .btn.ghost.on');
    expect(lit).toBeDefined();
    const body = css.slice(css.indexOf('.plugin-window .btn.ghost.on {'));
    expect(body.slice(0, body.indexOf('}'))).toMatch(/background: color-mix\(in srgb, currentColor/);
  });
});

describe("a menu's lit row", () => {
  it('is the one with the keyboard, never one lit by the pointer alone (two rows lit at once)', () => {
    const lit = all
      .flatMap((r) => r.selector.split(',').map((s) => s.trim()))
      .filter((s) => s.startsWith('.menu .item'));
    expect(lit).toContain('.menu .item:focus-visible');
    expect(lit.filter((s) => s.includes(':hover') && !s.includes(':focus'))).toEqual([]);
  });
});
