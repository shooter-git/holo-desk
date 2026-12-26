/** What the build fetches: asked for again when a server fails for a moment, and said when it can't be had. */
import { describe, expect, it, vi } from 'vitest';
import { download } from '../src/download.ts';

describe('a download of the build’s', () => {
  const answers = (...list: (Response | Error)[]) => {
    const get = vi.fn(async () => {
      const next = list.shift();
      if (!next || next instanceof Error) throw next ?? new Error('asked once too often');
      return next;
    });
    return { get: get as unknown as typeof fetch, asked: () => get.mock.calls.length };
  };
  const bad = (status: number) => new Response('<html>not the file</html>', { status });

  it('is asked for again after an error, or no answer', async () => {
    const { get, asked } = answers(bad(503), new Error('fetch failed'), bad(429), new Response('the file'));
    expect((await download('https://x.test/f', { get, wait: 0 })).toString()).toBe('the file');
    expect(asked()).toBe(4);
  });

  it('says why it can’t be had, and never hands on an error page as the file', async () => {
    const down = answers(bad(503), bad(503), bad(503), bad(502));
    await expect(download('https://x.test/f', { get: down.get, tries: 4, wait: 0 })).rejects.toThrow(
      'https://x.test/f couldn’t be fetched: the server answered 502',
    );
    const gone = answers(bad(404));
    await expect(download('https://x.test/f', { get: gone.get, wait: 0 })).rejects.toThrow('answered 404');
    expect(gone.asked()).toBe(1);
  });
});
