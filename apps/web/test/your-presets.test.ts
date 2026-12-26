/** Your presets in the studio: saved, renamed and deleted on the host, which holds every request to what it says it is. */
import type { Preset } from '@holo/agent/edits';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StoreModule from '../src/app/store.ts';
import type * as PresetsModule from '../src/app/your-presets.ts';

let S: typeof StoreModule;
let P: typeof PresetsModule;
let kept: Preset[] = [];

/** The host's /api/presets, as Fastify answers: a body that's said to be JSON and isn't there is refused. */
async function host(input: string, init?: RequestInit): Promise<Response> {
  const req = new Request(`http://studio.test${input}`, init);
  const body = await req.text();
  if (req.headers.get('content-type')?.startsWith('application/json') && !body)
    return Response.json(
      { error: "Body cannot be empty when content-type is set to 'application/json'" },
      { status: 400 },
    );
  // (words with no type at all come as text, which the host has no use for)
  if (body && !req.headers.get('content-type')?.startsWith('application/json'))
    return Response.json({ error: 'Unsupported Media Type' }, { status: 415 });
  const id = input.split('/')[3];
  const found = kept.find((p) => p.id === id);
  if (req.method === 'GET') return Response.json(kept);
  if (req.method === 'POST') {
    const made = { ...(JSON.parse(body) as Preset), id: `pre_${kept.length + 1}`, made: '2026-01-01T00:00:00.000Z' };
    kept = [...kept, made];
    return Response.json(made);
  }
  if (!found) return Response.json({ error: 'No such preset' }, { status: 404 });
  if (req.method === 'PATCH') Object.assign(found, JSON.parse(body));
  if (req.method === 'DELETE') kept = kept.filter((p) => p !== found);
  return Response.json({ ok: true });
}

const says = () => S.store.get().toasts.map((t) => [t.kind, t.text]);

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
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
  vi.stubGlobal('fetch', vi.fn(host));
  S = await import('../src/app/store.ts');
  P = await import('../src/app/your-presets.ts');
  // (the studio's modules can take a while to load on a busy computer)
}, 60_000);
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  kept = [];
  S.store.set({ toasts: [] });
  await P.savePreset({ kind: 'effect', type: 'compressor', name: 'Warm Vocal', data: { params: { threshold: -24 } } });
});

describe('your presets on the host', () => {
  it('saves one, and has it in the list', () => {
    expect(P.yourPresets().map((p) => p.name)).toEqual(['Warm Vocal']);
    expect(kept[0]?.data).toEqual({ params: { threshold: -24 } });
  });

  it('renames one', async () => {
    vi.stubGlobal('prompt', () => 'Close Vocal');
    await P.renamePreset(P.yourPresets()[0] as Preset);
    expect(P.yourPresets().map((p) => p.name)).toEqual(['Close Vocal']);
    expect(says().some(([kind]) => kind === 'error')).toBe(false);
  });

  it('deletes one once you say so: it goes from the host and from the list', async () => {
    const one = P.yourPresets()[0] as Preset;
    vi.stubGlobal('confirm', () => false);
    await P.deletePreset(one);
    expect(kept).toHaveLength(1);
    vi.stubGlobal('confirm', () => true);
    await P.deletePreset(one);
    expect(kept).toEqual([]);
    expect(P.yourPresets()).toEqual([]);
    expect(says().at(-1)?.[1]).toBe('Deleted Warm Vocal');
  });

  it('says why when the host refuses', async () => {
    const one = P.yourPresets()[0] as Preset;
    kept = [];
    await P.deletePreset(one);
    expect(says().at(-1)).toEqual(['error', 'No such preset']);
  });
});
