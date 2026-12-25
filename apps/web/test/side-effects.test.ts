import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseAst, type UserConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import config from '../vite.config.ts';

// The studio is built taking the engine's and the session's modules at their word: loading one does
// nothing but fill tables of its own, so one that nothing is used from is left out (vite.config.ts).
// A module that did more as it loaded, one that put an instrument in another module's table, say, would
// be left out just the same, without a word, and only from the built studio. So none may:
//   - no import for its effect alone (`import './x.ts'`);
//   - no statement of a module's own that calls what another module gives it, or writes to it;
//   - nor one that does either to what every module shares (globalThis.x = 1, registerProcessor(…)).
// What a constant is worth may be worked out with another module's functions, as long as nothing in the
// other module is changed by it.

const root = resolve(import.meta.dirname, '../../..');
const PACKAGES = ['packages/engine/src', 'packages/session/src'];
/** Node's own way into a render's thread: it's started, never imported, and never in the studio. */
const ENTRIES = ['packages/engine/src/render-thread.ts'];

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && 'type' in v;

/** The name something is reached from: `TABLE` for TABLE, TABLE.a and TABLE[0].b. */
function rootName(node: unknown): string {
  let n = node;
  while (isNode(n) && n.type !== 'Identifier') n = n.object ?? n.expression;
  return isNode(n) ? String(n.name) : '';
}

/** Ways to change a list, a map or an object it's given. */
const CHANGES = /^(push|unshift|splice|pop|shift|sort|reverse|fill|copyWithin|set|add|delete|clear)$/;

/** What every module shares, reached without an import. */
const SHARED = ['globalThis', 'self', 'window', 'process', 'registerProcessor', 'addEventListener', 'postMessage'];

/** What a module does to others as it loads, each in a few words of its own. */
function doesToOthers(code: string): string[] {
  const { body } = parseAst(code, { lang: 'ts' }) as unknown as { body: Node[] };
  const theirs = new Set(SHARED);
  const found: string[] = [];
  const say = (n: Node) => found.push(code.slice(n.start, n.end).replace(/\s+/g, ' ').slice(0, 80));
  for (const s of body) {
    if (s.type !== 'ImportDeclaration') continue;
    const names = s.specifiers as { local: { name: string } }[];
    if (!names.length) say(s);
    for (const n of names) theirs.add(n.local.name);
  }
  /** `loose`: a statement, not what a constant is worth, so a call in it is there for what it does. */
  const walk = (v: unknown, loose: boolean): void => {
    if (Array.isArray(v)) for (const x of v) walk(x, loose);
    if (!isNode(v)) return;
    // (what's in a function runs when it's called, not as the module loads)
    if (/^(Function|Arrow|Method|TS(Interface|TypeAlias|Declare))/.test(v.type)) return;
    if (v.type === 'PropertyDefinition' && !v.static) return;
    if (v.type === 'AssignmentExpression' && theirs.has(rootName(v.left))) say(v);
    if (/^(Update|Unary)Expression$/.test(v.type) && /^(\+\+|--|delete)$/.test(String(v.operator)))
      if (theirs.has(rootName(v.argument))) say(v);
    if (v.type === 'CallExpression' || v.type === 'NewExpression') {
      const callee = v.callee as Node;
      const method = isNode(callee.property) ? String(callee.property.name) : '';
      const given = (v.arguments as Node[]).some((a) => a.type === 'Identifier' && theirs.has(String(a.name)));
      if (theirs.has(rootName(callee)) && (loose || CHANGES.test(method))) say(v);
      else if (given && (loose || (rootName(callee) === 'Object' && /^(assign|define)/.test(method)))) say(v);
    }
    for (const [key, x] of Object.entries(v)) if (key !== 'type') walk(x, loose || v.type === 'StaticBlock');
  };
  for (const s of body) {
    if (s.type === 'ImportDeclaration') continue;
    const said = isNode(s.declaration) ? s.declaration : s;
    walk(said, !/Declaration$/.test(said.type));
  }
  return found;
}

describe("what the engine's and the session's modules do as they load", () => {
  it('is nothing to any other module, so the build can leave out the ones it uses nothing from', () => {
    const wrong: string[] = [];
    let read = 0;
    for (const dir of PACKAGES)
      for (const f of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
        const file = `${dir}/${f.replaceAll('\\', '/')}`;
        if (!file.endsWith('.ts') || ENTRIES.includes(file)) continue;
        read++;
        for (const what of doesToOthers(readFileSync(join(root, file), 'utf8'))) wrong.push(`${file}: ${what}`);
      }
    expect(wrong).toEqual([]);
    expect(read).toBeGreaterThan(100);
  });

  it('is told apart from filling a table of its own', () => {
    const given = `import { TABLE, put, gain } from './other.ts';\n`;
    for (const bad of [
      `import './other.ts';`,
      `import {} from './other.ts';`,
      `${given}put('bell', 1);`,
      `${given}TABLE.push(1);`,
      `${given}TABLE.bell = 1;`,
      `${given}TABLE.count++;`,
      `${given}delete TABLE.bell;`,
      `${given}for (const n of [1, 2]) TABLE[n] = n;`,
      `${given}Object.assign(TABLE, { bell: 1 });`,
      `${given}if (gain) put('bell', 1);`,
      `${given}export const size = TABLE.push(1);`,
      `${given}class Bell { static { put('bell', Bell); } }`,
      `globalThis.bell = 1;`,
      `registerProcessor('bell', class {});`,
      `self.addEventListener('message', () => {});`,
    ])
      expect(doesToOthers(bad), bad).toHaveLength(1);
    for (const fine of [
      `${given}const MINE: number[] = [];\nfor (let i = 0; i < 9; i++) MINE[i] = TABLE[i] * 2;`,
      `${given}export const LOUD = gain(-6);\nexport const NAMES = TABLE.map((t) => t.name);`,
      `${given}const MINE = new Map<string, number>();\nMINE.set('bell', 1);`,
      `${given}export function bell() { put('bell', 1); TABLE.push(1); }`,
      `${given}export class Bell { size = put('bell', 1); ring() { TABLE.push(1); } }`,
      `import type { Bell } from './other.ts';\nexport type { Bell };`,
    ])
      expect(doesToOthers(fine), fine).toEqual([]);
  });

  it("is what the build is told of theirs and of nobody else's, on Windows too, for the page and the workers", () => {
    const { build, worker } = config as UserConfig;
    for (const { treeshake } of [build?.rolldownOptions ?? {}, worker?.rolldownOptions ?? {}]) {
      const keeps = (treeshake as { moduleSideEffects: (id: string) => boolean }).moduleSideEffects;
      expect(keeps('/desk/packages/engine/src/fm.ts')).toBe(false);
      expect(keeps('/desk/packages/session/src/index.ts')).toBe(false);
      expect(keeps('C:\\desk\\packages\\engine\\src\\notes\\interp.ts')).toBe(false);
      expect(keeps('/desk/packages/music/src/index.ts')).toBe(true);
      expect(keeps('/desk/apps/web/src/main.tsx')).toBe(true);
      expect(keeps('/desk/apps/web/src/audio/worklet/processor.ts')).toBe(true);
    }
  });
});
