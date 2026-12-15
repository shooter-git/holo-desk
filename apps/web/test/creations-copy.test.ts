/**
 * An experience's copy of its song's piece (Get its copy from Harbour, Keep Harbour's, holo pull): taken
 * by the studio that has the song open as one undo step on the song as it is, never a replace that loses
 * its history.
 */
import { applyOps, newProject, type Project } from '@holo/session';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ActionsModule from '../src/app/actions.ts';
import type * as StoreModule from '../src/app/store.ts';

/** A browser's storage, as far as the studio uses it. */
class Storage {
  items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

let S: typeof StoreModule;
let A: typeof ActionsModule;

beforeAll(async () => {
  vi.stubGlobal('localStorage', new Storage());
  vi.stubGlobal('window', globalThis);
  // what the studio's layout and audio modules look at as they load
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('document', {
    addEventListener() {},
    removeEventListener() {},
    documentElement: { style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} } },
    visibilityState: 'visible',
    hidden: false,
  });
  S = await import('../src/app/store.ts');
  A = await import('../src/app/actions.ts');
});

/** An experience's song (an app's), open and saved at revision 3, with a step of its own to undo. */
function openSong(): { song: Project; copy: Project } {
  const first = { ...newProject('Theme'), revision: 2 };
  first.origin = { creation: 'harbour', piece: 'theme', exportedAt: '2026-12-15T00:00:00.000Z' };
  const song = { ...applyOps(first, [{ op: 'setProject', patch: { title: 'Theme, mixed here' } }]), revision: 3 };
  // the experience's copy, as the host saved it in the song's place
  const copy = {
    ...applyOps(first, [{ op: 'setProject', patch: { title: 'Theme, as the app has it' } }]),
    revision: 4,
  };
  S.store.set({
    project: song,
    serverRevision: 3,
    saveState: 'saved',
    undo: [{ project: first, label: 'Title', at: 1 }],
    redo: [],
    toasts: [],
  });
  return { song, copy };
}

/** A host answering the song's routes with the experience's copy. */
function host(copy: Project, calls: string[]): void {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === `/api/projects/${copy.id}` || url === `/api/projects/${copy.id}/creation/copy`)
      return new Response(JSON.stringify(copy), { status: 200 });
    return new Response('{}', { status: 404 });
  });
}

describe("an experience's copy, in the open song", () => {
  it('comes in as one undo step when the host saves it in the song’s place, and Undo brings the song back', async () => {
    const { song, copy } = openSong();
    host(copy, []);
    await A.savedCreationsCopy(song.id, 4);
    let s = S.store.get();
    expect(s.project?.title).toBe('Theme, as the app has it');
    expect(s.serverRevision).toBe(4);
    expect(s.saveState).toBe('saved');
    // the history kept, the experience's copy a step on top of it
    expect(s.undo.map((x) => x.label)).toEqual(['Title', A.FOLDER_COPY]);
    expect(s.undo.at(-1)?.project).toBe(song);
    A.undo();
    s = S.store.get();
    expect(s.project?.title).toBe('Theme, mixed here');
    expect(s.undo.map((x) => x.label)).toEqual(['Title']);
    // a word of it again (another device's, or the live channel's after the answer) changes nothing
    await A.savedCreationsCopy(song.id, 4);
    expect(S.store.get().project?.title).toBe('Theme, mixed here');
  });

  it('is got from the host by Get its copy (Keep Harbour’s too), as one step', async () => {
    const { song, copy } = openSong();
    const calls: string[] = [];
    host(copy, calls);
    expect(await A.getCreationsCopy()).toBe(true);
    expect(calls).toEqual([`POST /api/projects/${song.id}/creation/copy`]);
    const s = S.store.get();
    expect(s.project?.title).toBe('Theme, as the app has it');
    expect(s.undo.map((x) => x.label)).toEqual(['Title', A.FOLDER_COPY]);
    expect(s.toasts.at(-1)?.text).toMatch(/Undo brings back what you had/);
  });

  it('isn’t taken over changes of the studio’s own that the host hasn’t got', async () => {
    const { song, copy } = openSong();
    S.store.set({ saveState: 'dirty' });
    // (a host that can't be reached: the studio's changes stay to be saved)
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    await A.savedCreationsCopy(song.id, copy.revision);
    const s = S.store.get();
    expect(s.project).toBe(song);
    expect(s.undo.map((x) => x.label)).toEqual(['Title']);
  });
});
