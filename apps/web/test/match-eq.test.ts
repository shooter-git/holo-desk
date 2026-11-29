/** Match… in the Parametric EQ's window: the host's match asked for, waited for, and set as one undo step. */
import { newPlugin, newProject } from '@holo/session';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as MatchModule from '../src/app/match-eq.ts';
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
let M: typeof MatchModule;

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
  M = await import('../src/app/match-eq.ts');
});

describe('Match… in the Parametric EQ', () => {
  it('asks the host, waits while it measures, and sets the bands as one undo step, all or half', async () => {
    const song = newProject('Match');
    const peq = { ...newPlugin('peq'), id: 'fx_peq' };
    song.master.inserts = [peq];
    S.store.set({ project: song, undo: [], redo: [] });
    const match = {
      reference: 'Released',
      before: 2.6,
      after: 0.5,
      bands: [{ kind: 'highshelf', freq: 8000, q: 0.7, gain: 3.1 }],
      full: { t1: 6, f1: 8000, g1: 3.1, q1: 0.7, w1: 0, t2: 0, w2: 0 },
      half: { t1: 6, f1: 8000, g1: 1.6, q1: 0.7, w1: 0, t2: 0, w2: 0 },
    };
    const asked: { url: string; body?: unknown }[] = [];
    let polls = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      const answer =
        init?.method === 'POST'
          ? { done: false, task: 'msr_1', progress: 0.3, stage: 'Rendering' }
          : ++polls < 2
            ? { done: false, task: 'msr_1', progress: 0.7, stage: 'Rendering' }
            : { done: true, task: 'msr_1', result: { kind: 'plugin', method: 'match', match } };
      return new Response(JSON.stringify(answer), { status: 200 });
    });
    const seen: number[] = [];
    const got = await M.measureMatch('master', 'fx_peq', 'trk_ref', (f) => seen.push(f));
    expect(asked[0]).toEqual({
      url: `/api/projects/${song.id}/measure`,
      body: { what: 'plugin', track: 'master', plugin: 'fx_peq', against: 'trk_ref' },
    });
    expect(asked.slice(1).map((a) => a.url)).toEqual([
      `/api/projects/${song.id}/measure/msr_1`,
      `/api/projects/${song.id}/measure/msr_1`,
    ]);
    expect(seen).toEqual([0.3, 0.7]);
    M.setMatch('master', 'fx_peq', got, 'half');
    const s = S.store.get();
    expect(s.project?.master.inserts[0]?.params).toMatchObject({ t1: 6, f1: 8000, g1: 1.6 });
    expect(s.undo).toHaveLength(1);
    expect(s.undo[0]?.label).toBe('Match EQ to Released (half)');
  });

  it('says what the host refused', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Too long' }), { status: 422 }));
    await expect(M.measureMatch('master', 'fx_peq', 'trk_ref')).rejects.toThrow('Too long');
  });
});
