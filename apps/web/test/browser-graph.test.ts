import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';

// Everything the studio's page and its workers load, from file to file as the dev server serves them. A
// module that wants one of Node's own (node:fs) stops the page there, where the dev server hands it over as
// it is; the built studio leaves out what isn't used, so nothing else says so.

const root = resolve(import.meta.dirname, '../../..');

interface Node {
  type: string;
  [key: string]: unknown;
}
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && 'type' in v;
const words = (v: unknown) => (isNode(v) && typeof v.value === 'string' ? v.value : null);

/** What a file asks for as it loads or later: imports and re-exports (types left out), import() and workers. */
function asksFor(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  const asked: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) for (const x of v) walk(x);
    if (!isNode(v)) return;
    const from = words(v.source);
    if (/^(Import|ExportNamed|ExportAll)Declaration$/.test(v.type) && from !== null) {
      const names = (v.specifiers ?? []) as Node[];
      const kinds = names.map((n) => n.importKind ?? n.exportKind);
      const types = v.importKind === 'type' || v.exportKind === 'type';
      if (!types && !(names.length && kinds.every((k) => k === 'type'))) asked.push(from);
      return;
    }
    if (v.type === 'ImportExpression' && from !== null) asked.push(from);
    // new URL('./x.worker.ts', import.meta.url)
    if (v.type === 'NewExpression' && isNode(v.callee) && v.callee.name === 'URL') {
      const at = words((v.arguments as unknown[])[0]);
      if (at && /^\.{1,2}\/.*\.tsx?$/.test(at)) asked.push(at);
    }
    for (const [key, x] of Object.entries(v)) if (key !== 'type') walk(x);
  };
  walk((parseAst(code, { lang: file.endsWith('x') ? 'tsx' : 'ts' }) as unknown as Node).body);
  return asked;
}

/** The file a name leads to, for the studio's own code and HO[LO]'s packages (null: someone else's). */
function fileOf(asked: string, from: string): string | null {
  const name = asked.replace(/[?#].*$/, '');
  if (name.startsWith('.')) return resolve(dirname(from), name);
  const [, pkg, rest] = /^@holo\/([^/]+)(\/.+)?$/.exec(name) ?? [];
  if (!pkg) return null;
  const home = join(root, 'packages', pkg);
  const { exports } = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')) as {
    exports: Record<string, string>;
  };
  const at = exports[`.${rest ?? ''}`];
  if (!at) throw new Error(`${relative(root, from)} asks for ${name}, which @holo/${pkg} doesn't export`);
  return join(home, at);
}

describe('what the studio loads in a browser', () => {
  it('never reaches a module of Node’s own', () => {
    /** Each file reached, and the file that asked for it. */
    const by = new Map<string, string | null>([[join(root, 'apps/web/src/main.tsx'), null]]);
    const wrong: string[] = [];
    for (const [file] of by) {
      if (!/\.tsx?$/.test(file)) continue;
      for (const asked of asksFor(file)) {
        if (asked.startsWith('node:')) {
          const way = [`${asked}`];
          for (let f: string | null | undefined = file; f; f = by.get(f)) way.unshift(relative(root, f));
          wrong.push(way.join(' → '));
          continue;
        }
        const next = fileOf(asked, file);
        if (next && existsSync(next) && !by.has(next)) by.set(next, file);
      }
    }
    expect(wrong).toEqual([]);
    // (it did look: the page, its workers, and the packages behind them)
    const reached = [...by.keys()].map((f) => relative(root, f));
    expect(reached.length).toBeGreaterThan(300);
    expect(reached).toContain('apps/web/src/audio/render.worker.ts');
    expect(reached).toContain('packages/music/src/stems.ts');
  });
});
