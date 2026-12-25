import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// One pair of undo and redo shows at a time: the control bar's where it has one, an editor's where it
// hasn't (UndoRedo.tsx). What says so is a class on the studio, set by the same View option that puts
// the pair in the bar, and one width where the bar gives its pair up and the editors take theirs back.

const read = (file: string) => readFileSync(resolve(import.meta.dirname, '../src', file), 'utf8');
const css = read('styles/app.css').replace(/\/\*[\s\S]*?\*\//g, '');

describe('undo and redo', () => {
  it('has the bar and the editors change over at the same width', () => {
    const bar = /@media \(max-width: (\d+)px\) \{(?:(?!@media)[\s\S])*?\.control-bar \.cb-undo,/.exec(css);
    const pane =
      /@media \(min-width: (\d+)px\) \{\s*\.app\.bar-undo:not\(\.phone\) \.pane-undo \{\s*display: none;/.exec(css);
    expect(Number(pane?.[1])).toBe(Number(bar?.[1]) + 1);
  });

  it("says the bar has its pair by the View option that puts it there, and not on a phone, whose bar isn't that one", () => {
    expect(read('ui/ControlBar.tsx')).toContain('{show.barUndo && <UndoRedo group="seg cb-undo" />}');
    const app = read('ui/App.tsx');
    expect(app).toContain("const barUndo = useShow('barUndo');");
    expect(app.match(/bar-undo/g)).toHaveLength(1);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: App.tsx's own words
    expect(app).toContain("<div className={`app${barUndo ? ' bar-undo' : ''}`} inert={inert}>");
  });

  // each figure the position display writes would have every element under the studio looked at again
  it("asks nothing of what's inside the studio with a :has() on the studio itself", () => {
    expect(css.match(/\.app(?:[.:][\w-]+(?:\([^()]*\))?)*:has\(/g)).toBeNull();
  });
});
