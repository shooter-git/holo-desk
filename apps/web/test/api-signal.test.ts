import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/app/api.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api AbortSignal support', () => {
  it('forwards AbortSignal to fetch for project, projects and creations', async () => {
    const calls: { url: string; signal?: AbortSignal | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, signal: init?.signal });
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    const c1 = new AbortController();
    const c2 = new AbortController();
    const c3 = new AbortController();
    await api.projects(c1.signal);
    await api.project('song-1', c2.signal);
    await api.creations(c3.signal);

    expect(calls).toEqual([
      { url: '/api/projects', signal: c1.signal },
      { url: '/api/projects/song-1', signal: c2.signal },
      { url: '/api/creations', signal: c3.signal },
    ]);
  });

  it('rejects with AbortError when signal is aborted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }),
    );

    const controller = new AbortController();
    const promise = api.project('song-1', controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});
