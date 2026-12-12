import { describe, expect, it } from 'vitest';
import { DOWNLOADS_KEY, DownloadIndex } from '../src/audio/download-index.ts';

function memory(): Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

describe('the download index', () => {
  it('knows nothing, and keeps nothing, until begun', () => {
    const s = memory();
    const d = new DownloadIndex(s);
    expect(d.begun).toBe(false);
    d.note('/api/projects/p/files/a', 10, 1);
    expect(d.entries()).toEqual([]);
    expect(s.map.has(DOWNLOADS_KEY)).toBe(false);
  });

  it('keeps what is noted, and lets go of what is dropped', () => {
    const d = new DownloadIndex(memory());
    d.begin();
    expect(d.begun).toBe(true);
    d.note('/api/projects/p/files/a', 10, 1);
    d.note('/api/projects/p/files/b?peaks=1', 2, 3);
    expect(d.has('/api/projects/p/files/a')).toBe(true);
    expect(d.entries()).toEqual([
      { url: '/api/projects/p/files/a', bytes: 10, at: 1 },
      { url: '/api/projects/p/files/b?peaks=1', bytes: 2, at: 3 },
    ]);
    d.drop(['/api/projects/p/files/a']);
    expect(d.entries()).toEqual([{ url: '/api/projects/p/files/b?peaks=1', bytes: 2, at: 3 }]);
  });

  it('is shared: another tab sees what one notes', () => {
    const s = memory();
    const one = new DownloadIndex(s);
    const two = new DownloadIndex(s);
    one.begin();
    one.note('/x', 5, 1);
    two.note('/y', 6, 2);
    expect(one.entries().map((e) => e.url)).toEqual(['/x', '/y']);
  });

  it('takes a broken or foreign index for none (the cache is let go of whole)', () => {
    const s = memory();
    s.setItem(DOWNLOADS_KEY, '{not json');
    expect(new DownloadIndex(s).begun).toBe(false);
    s.setItem(DOWNLOADS_KEY, JSON.stringify({ v: 2, files: {} }));
    expect(new DownloadIndex(s).begun).toBe(false);
  });

  it('works without storage, and with storage that refuses', () => {
    expect(new DownloadIndex(null).begun).toBe(false);
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    const d = new DownloadIndex(full);
    expect(() => d.begin()).not.toThrow();
    expect(d.begun).toBe(false);
  });
});
