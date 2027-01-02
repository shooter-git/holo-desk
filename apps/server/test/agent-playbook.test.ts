/** Settings › Agent's Mixing playbook: off until it's turned on, then told to each run. */
import { afterEach, expect, it } from 'vitest';
import { agentApp, auth, CLAUDE, waitFor } from './agent-fakes.ts';

type App = Awaited<ReturnType<typeof agentApp>>;
const open: App[] = [];
afterEach(async () => {
  for (const t of open.splice(0)) await t.close().catch(() => undefined);
});

it('is off by default, and a run hears of it only when it’s on', async () => {
  const t = await agentApp();
  open.push(t);
  const run = t.runner([CLAUDE]);
  const { token } = await t.pair(run);
  const settings = async (payload?: object) =>
    (
      await t.app.inject({
        method: payload ? 'PUT' : 'GET',
        url: '/api/agent/settings',
        headers: auth(token),
        ...(payload ? { payload } : {}),
      })
    ).json() as { playbook?: boolean; enabled: boolean };
  const ask = async (title: string) => {
    const s = await t.song(title);
    t.studio(token, s.id, title);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/agent/requests',
      headers: auth(token),
      payload: { project: s.id, text: 'Mix it' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const job = (res.json() as { job: string }).job;
    await waitFor(() => run.got('agent-run').some((m) => m.job === job));
    return run.got('agent-run').find((m) => m.job === job);
  };
  expect((await settings()).playbook).toBe(false);
  expect(await ask('One')).not.toHaveProperty('playbook');
  const on = await settings({ playbook: true });
  expect(on).toMatchObject({ playbook: true, enabled: true });
  expect(await ask('Two')).toMatchObject({ playbook: true });
  expect((await settings({ playbook: 'yes' })) as object).toMatchObject({ error: 'playbook is true or false' });
  expect((await settings({ playbook: false })).playbook).toBe(false);
});
