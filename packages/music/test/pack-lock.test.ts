/** How a pack's map is asked for from HO[LO] Packs, when GitHub can't answer just now. */
import { expect, it } from 'vitest';
import { asksAgain } from '../src/pack-lock.ts';

/** A server that answers with each status in turn, then goes on with the last. */
function server(...statuses: number[]) {
  let asked = 0;
  const get = asksAgain(
    async () => {
      const status = statuses[Math.min(asked++, statuses.length - 1)] as number;
      return { ok: status === 200, status, text: async () => `answer ${asked}` };
    },
    { wait: 1 },
  );
  return { get, asked: () => asked };
}

it('asks again while the server says it can’t answer just now', async () => {
  const s = server(503, 429, 200);
  const res = await s.get('https://example.test/pack.json');
  expect([res.ok, await res.text(), s.asked()]).toEqual([true, 'answer 3', 3]);
});

it('gives up after a few times, with the server’s answer', async () => {
  const s = server(503);
  expect((await s.get('https://example.test/pack.json')).status).toBe(503);
  expect(s.asked()).toBe(4);
});

it('waits once, not for each file in turn, and is patient again once the server answers', async () => {
  const s = server(503, 503, 503, 503, 503, 503, 200, 503, 200);
  const status = async () => (await s.get('https://example.test/pack.json')).status;
  expect([await status(), s.asked()]).toEqual([503, 4]);
  expect([await status(), s.asked()]).toEqual([503, 5]);
  expect([await status(), s.asked()]).toEqual([503, 6]);
  expect([await status(), s.asked()]).toEqual([200, 7]);
  expect([await status(), s.asked()]).toEqual([200, 9]);
});

it('takes a file that isn’t there, or no network, as it comes', async () => {
  const s = server(404);
  expect((await s.get('https://example.test/pack.json')).status).toBe(404);
  expect(s.asked()).toBe(1);
  let asked = 0;
  const offline = asksAgain(async () => {
    asked++;
    throw new TypeError('fetch failed');
  });
  await expect(offline('https://example.test/pack.json')).rejects.toThrow('fetch failed');
  expect(asked).toBe(1);
});
