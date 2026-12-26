import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as MenuModule from '../src/ui/menu.tsx';

let M: typeof MenuModule;
beforeAll(async () => {
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
  M = await import('../src/ui/menu.tsx');
});

describe('a menu that says when it’s closed', () => {
  it('says so once, closed or with another opened in its place', () => {
    const said: string[] = [];
    M.openMenu(0, 0, [], () => said.push('first'));
    M.openMenu(0, 0, [], () => said.push('second'));
    expect(said).toEqual(['first']);
    M.closeMenu();
    M.closeMenu();
    expect(said).toEqual(['first', 'second']);
    M.openMenu(0, 0, []);
    M.closeMenu();
    expect(said).toHaveLength(2);
  });
});
