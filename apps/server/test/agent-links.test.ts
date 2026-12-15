import { afterEach, describe, expect, it } from 'vitest';
import { agentWorld, auth } from './agent-fakes.ts';

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

/** An experience as a link offers it. */
const offered = {
  id: 'exp_moon',
  name: 'moon-garden',
  title: 'Moon Garden',
  layout: 'private',
  pieces: [
    { piece: 'title-theme', title: 'Title Theme' },
    { piece: 'storm', title: 'Storm' },
  ],
};

describe('the agent listing the computers linked to the studio', () => {
  it('sees each, connected or not, with its experiences and their pieces, and nothing it could approve', async () => {
    const w = await agentWorld();
    close = w.close;
    const { job, token } = await w.start({ project: w.s.id, text: 'Which computers are linked?' });
    const links = async () => (await w.tool(job, token, 'GET', '/links')).json() as Record<string, unknown>;
    expect(await links()).toMatchObject({ links: [], canApprove: false });
    // an experience's computer asks, and the user's device approves it
    const asked = (
      await w.app.inject({
        method: 'POST',
        url: '/api/links/requests',
        payload: { name: 'work-laptop', creations: [offered] },
      })
    ).json() as { id: string; secret: string };
    // (asking, it isn't one yet, and the agent isn't shown who asks)
    expect((await links()).requests).toBeUndefined();
    const approved = await w.app.inject({
      method: 'POST',
      url: `/api/links/requests/${asked.id}/approve`,
      headers: auth(w.token),
      payload: {},
    });
    expect(approved.statusCode).toBe(200);
    await w.app.inject({ method: 'GET', url: `/api/links/requests/${asked.id}?secret=${asked.secret}` });
    const seen = await links();
    expect(seen).toMatchObject({
      canApprove: false,
      links: [
        {
          name: 'work-laptop',
          connected: false,
          creations: [{ id: 'exp_moon', title: 'Moon Garden', layout: 'private', pieces: ['storm', 'title-theme'] }],
          lastSend: null,
        },
      ],
    });
    expect(seen.requests).toBeUndefined();
    // the job's token removes nothing (only an allowed device does)
    const id = (seen.links as { id: string }[])[0]?.id;
    expect((await w.app.inject({ method: 'DELETE', url: `/api/links/${id}`, headers: auth(token) })).statusCode).toBe(
      401,
    );
  });
});
