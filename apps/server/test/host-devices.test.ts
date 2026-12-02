/**
 * Settings › Other devices on the server: it asks the runner on this computer (keyed, and able to) and
 * says what it said, checked; it turns HO[LO] on or off on the tailnet only for a browser on this
 * computer, never for a request through Tailscale Serve, another device, another site or a proxy.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { agentApp, type FakeSocket, type Msg, settle } from './agent-fakes.ts';

const URL_ = 'https://studio.example.ts.net:47801';
const HERE = { host: '127.0.0.1:47800', origin: 'http://127.0.0.1:47800' };

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function setup() {
  const t = await agentApp();
  close = t.close;
  return t;
}

/** A runner here that can drive Tailscale: answers each ask as `answer` says (null: nothing). */
function tailnetRunner(
  t: Awaited<ReturnType<typeof setup>>,
  answer: (action: string) => Msg | null,
  hello: Msg = { key: t.key, caps: { render: true, agent: true, tailnet: true } },
): FakeSocket & { asked: string[] } {
  const ws = t.connect({ role: 'runner', name: 'runner', ...hello }) as FakeSocket & { asked: string[] };
  ws.asked = [];
  const send = ws.send.bind(ws);
  ws.send = (data: string) => {
    send(data);
    const msg = JSON.parse(data) as Msg;
    if (msg.type !== 'host-tailnet') return;
    ws.asked.push(String(msg.action));
    const reply = answer(String(msg.action));
    if (reply) queueMicrotask(() => ws.say({ type: 'host-tailnet-state', answers: msg.id, ...reply }));
  };
  return ws;
}

const said = (state: Msg, more: Msg = {}): Msg => ({
  state,
  problem: null,
  link: null,
  working: null,
  platform: 'linux',
  ...more,
});

describe('Settings › Other devices', () => {
  it('says when no runner here can do it, and asks the one that can', async () => {
    const t = await setup();
    const get = () => t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE });
    expect((await get()).json()).toEqual({
      install: 'checkout',
      runner: false,
      runnerState: 'none',
      here: true,
      signIn: false,
      tailnet: null,
      problem: null,
      link: null,
      working: null,
      gettingCertificate: false,
      platform: null,
    });
    const post = await t.app.inject({ method: 'POST', url: '/api/host/tailnet', headers: HERE, payload: { on: true } });
    expect(post.statusCode).toBe(409);
    expect(post.json()).toMatchObject({ reason: 'no-runner' });

    // a runner without the key, or an older one that can't: never asked, never heard
    const unkeyed = tailnetRunner(t, () => said({ state: 'on', url: URL_ }), {
      caps: { render: true, agent: true, tailnet: true },
    });
    const older = tailnetRunner(t, () => null, { key: t.key, caps: { render: true, agent: true } });
    unkeyed.say({ type: 'host-tailnet-state', ...said({ state: 'on', url: URL_ }) });
    await settle();
    // (the older runner, keyed, is the one the studio hears of: it doesn't do this yet)
    expect((await get()).json()).toMatchObject({ runner: false, runnerState: 'old', tailnet: null });
    expect([...unkeyed.asked, ...older.asked]).toEqual([]);

    const runner = tailnetRunner(t, () => said({ state: 'off', url: URL_ }));
    expect((await get()).json()).toMatchObject({
      runner: true,
      here: true,
      tailnet: { state: 'off', url: URL_ },
      platform: 'linux',
    });
    expect(runner.asked).toEqual(['look']);
    // asked again within a second and a half: what it last said
    await get();
    expect(runner.asked).toEqual(['look']);
  });

  it('turns HO[LO] on and off for a browser on this computer', async () => {
    const t = await setup();
    let on = false;
    const runner = tailnetRunner(t, (action) => {
      if (action === 'on') on = true;
      if (action === 'off') on = false;
      return said({ state: on ? 'on' : 'off', url: URL_ });
    });
    const post = (payload: Msg) => t.app.inject({ method: 'POST', url: '/api/host/tailnet', headers: HERE, payload });
    const turned = await post({ on: true });
    expect(turned.statusCode).toBe(200);
    expect(turned.json()).toMatchObject({ tailnet: { state: 'on', url: URL_ }, here: true });
    expect((await post({ on: false })).json()).toMatchObject({ tailnet: { state: 'off' } });
    expect((await post({ cancel: true })).statusCode).toBe(200);
    expect(runner.asked).toEqual(['on', 'off', 'cancel']);
    expect((await post({ on: 'yes' })).statusCode).toBe(400);
  });

  it('starts a sign-in for a browser on this computer, with a runner that can; its link only for that browser', async () => {
    const t = await setup();
    const link = 'https://login.tailscale.com/a/0123456789ab';
    let started = false;
    const runner = tailnetRunner(
      t,
      (action) => {
        if (action === 'login') started = true;
        // (as a runner on Windows says it: the sign-in under way, Tailscale's link, then its status has it)
        return said(
          { state: 'signed-out', url: started ? link : null },
          { working: started ? 'login' : null, link: started ? link : null, platform: 'win32' },
        );
      },
      { key: t.key, caps: { render: true, agent: true, tailnet: true, tailnetLogin: true } },
    );
    const get = (headers: Record<string, string> = HERE, remoteAddress = '127.0.0.1') =>
      t.app.inject({ method: 'GET', url: '/api/host/devices', headers, remoteAddress });
    expect((await get()).json()).toMatchObject({ signIn: true, tailnet: { state: 'signed-out', url: null } });
    const post = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
      t.app.inject({ method: 'POST', url: '/api/host/tailnet', headers, remoteAddress, payload: { login: true } });
    // another device can't (whoever followed its link would sign this computer in to their tailnet)
    expect((await post({ host: 'studio.example.ts.net:47801', origin: URL_ }, '100.64.0.2')).statusCode).toBe(403);
    expect(runner.asked).toEqual(['look']);
    const asked = await post(HERE);
    expect(asked.statusCode).toBe(200);
    expect(asked.json()).toMatchObject({
      working: 'login',
      link,
      tailnet: { state: 'signed-out', url: link },
      platform: 'win32',
    });
    expect(runner.asked).toEqual(['look', 'login']);
    const away = await get({ host: 'studio.example.ts.net:47801', origin: URL_ }, '100.64.0.2');
    expect(away.json()).toMatchObject({ here: false, working: 'login', link: null, tailnet: { url: null } });
  });

  it('asks no runner to sign in that would only look (one started before HO[LO] was updated)', async () => {
    const t = await setup();
    const runner = tailnetRunner(t, () => said({ state: 'signed-out', url: null }, { platform: 'win32' }));
    const get = await t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE });
    expect(get.json()).toMatchObject({ signIn: false, tailnet: { state: 'signed-out' } });
    const post = await t.app.inject({
      method: 'POST',
      url: '/api/host/tailnet',
      headers: HERE,
      payload: { login: true },
    });
    expect([post.statusCode, post.json().reason]).toEqual([409, 'old-runner']);
    expect(post.json().error).toContain('pnpm runner');
    expect(runner.asked).toEqual(['look']);
  });

  it('never turns it on for another device, Tailscale Serve, another site or a proxy', async () => {
    const t = await setup();
    const runner = tailnetRunner(t, () => said({ state: 'off', url: URL_ }));
    const post = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
      t.app.inject({ method: 'POST', url: '/api/host/tailnet', headers, remoteAddress, payload: { on: true } });
    // a phone on the tailnet, straight (were HO[LO] listening there)
    expect((await post(HERE, '100.64.0.2')).statusCode).toBe(403);
    // through Tailscale Serve: from 127.0.0.1, but for the tailnet name, forwarded, with the tailnet user
    const serve = {
      host: 'studio.example.ts.net:47801',
      origin: URL_,
      'x-forwarded-for': '100.64.0.2',
      'tailscale-user-login': 'person@example.com',
    };
    expect((await post(serve)).statusCode).toBe(403);
    // forwarded by a proxy on this computer, even naming loopback
    expect((await post({ ...HERE, 'x-forwarded-for': '192.168.1.20' })).statusCode).toBe(403);
    // Docker's: the host's browser arrives from the bridge
    expect((await post(HERE, '172.17.0.1')).statusCode).toBe(403);
    // no page asked it, or a page of another computer's on the network
    expect((await post({ host: HERE.host })).statusCode).toBe(403);
    expect((await post({ host: HERE.host, origin: 'http://192.168.1.20:47800' })).statusCode).toBe(403);
    // another site entirely: the guard's refusal
    expect((await post({ host: HERE.host, origin: 'https://example.com' })).statusCode).toBe(403);
    expect(runner.asked.filter((a) => a !== 'look')).toEqual([]);

    // reading it from another device is fine, but it's not "here"
    const from = await t.app.inject({
      method: 'GET',
      url: '/api/host/devices',
      headers: { host: 'studio.example.ts.net:47801', origin: URL_ },
      remoteAddress: '100.64.0.2',
    });
    expect(from.json()).toMatchObject({ here: false, tailnet: { state: 'off' } });
  });

  it('passes on only what checks out of what a runner says', async () => {
    const t = await setup();
    let reply = said({ state: 'off', url: URL_ });
    tailnetRunner(t, () => reply);
    const get = async () => {
      await new Promise((r) => setTimeout(r, 1600));
      return (await t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE })).json();
    };
    expect(await get()).toMatchObject({ tailnet: { state: 'off' } });
    // not a state: what it said before stands
    reply = said({ state: 'on', url: 'javascript:alert(1)' });
    expect(await get()).toMatchObject({ tailnet: { state: 'off' } });
    reply = said(
      { state: 'no-https', host: 'studio.example.ts.net' },
      { working: 'on', link: 'javascript:alert(1)', platform: 'Windows NT', problem: { state: 'odd' } },
    );
    expect(await get()).toMatchObject({
      tailnet: { state: 'no-https' },
      working: 'on',
      link: null,
      platform: null,
      problem: null,
    });
    reply = said(
      { state: 'no-https', host: 'studio.example.ts.net' },
      { working: 'on', link: 'https://login.tailscale.com/f/serve?node=nEXAMPLE1' },
    );
    expect(await get()).toMatchObject({ link: 'https://login.tailscale.com/f/serve?node=nEXAMPLE1' });
    // a link of a login server of the tailnet's own (Headscale, say): https, any host; never plain http
    reply = said(
      { state: 'signed-out', url: null },
      { working: 'login', link: 'https://headscale.example.com/register/nodekey:0123', platform: 'win32' },
    );
    expect(await get()).toMatchObject({ link: 'https://headscale.example.com/register/nodekey:0123' });
    reply = said(
      { state: 'signed-out', url: null },
      { working: 'login', link: 'http://headscale.example.com/register/nodekey:0123', platform: 'win32' },
    );
    expect(await get()).toMatchObject({ link: null });
    // just turned on, Tailscale getting the certificate: said only as true (a runner before this says nothing)
    reply = said({ state: 'on', url: URL_ }, { gettingCertificate: true });
    expect(await get()).toMatchObject({ tailnet: { state: 'on' }, gettingCertificate: true });
    reply = said({ state: 'on', url: URL_ }, { gettingCertificate: 'yes' });
    expect(await get()).toMatchObject({ gettingCertificate: false });
    reply = said({ state: 'on', url: URL_ });
    expect(await get()).toMatchObject({ gettingCertificate: false });
    // (each look waits out the second and a half between looks)
  }, 30_000);

  it('asks one look at a time, however many studios ask at once', async () => {
    const t = await setup();
    const runner = tailnetRunner(t, () => null);
    // a runner slow to answer: every studio's look waits on the one ask
    const looks = Array.from({ length: 30 }, () =>
      t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(runner.asked).toEqual(['look']);
    runner.say({ type: 'host-tailnet-state', answers: 't1', ...said({ state: 'off', url: URL_ }) });
    for (const r of await Promise.all(looks)) expect(r.json()).toMatchObject({ tailnet: { state: 'off' } });
    expect(runner.asked).toEqual(['look']);
  });

  it('gives Tailscale’s links only to the host’s own browser', async () => {
    const t = await setup();
    const signIn = 'https://login.tailscale.com/a/0123456789ab';
    tailnetRunner(t, () =>
      said({ state: 'signed-out', url: signIn }, { link: 'https://login.tailscale.com/f/serve?node=nEXAMPLE1' }),
    );
    const here = (await t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE })).json();
    expect(here).toMatchObject({ tailnet: { state: 'signed-out', url: signIn }, link: expect.stringContaining('/f/') });
    // a phone on the tailnet, or a computer on the network with `pnpm lan`: whoever followed the sign-in
    // link would sign this computer in to their own tailnet
    for (const [headers, remoteAddress] of [
      [{ host: 'studio.example.ts.net:47801', origin: URL_ }, '100.64.0.2'],
      [{ host: '192.168.1.5:47843', origin: 'https://192.168.1.5:47843' }, '192.168.1.20'],
    ] as const) {
      const away = (await t.app.inject({ method: 'GET', url: '/api/host/devices', headers, remoteAddress })).json();
      expect(away).toMatchObject({ here: false, tailnet: { state: 'signed-out', url: null }, link: null });
    }
  });

  it('gives what Tailscale said when it refused only to the host’s own browser (it may hold a link)', async () => {
    const t = await setup();
    const refused = 'To authenticate, visit:\n\n\thttps://headscale.example.com/register/nodekey:0123\n\ntimeout';
    tailnetRunner(t, () =>
      said({ state: 'signed-out', url: null, expired: true }, { problem: { state: 'failed', said: refused } }),
    );
    const here = (await t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE })).json();
    expect(here).toMatchObject({ problem: { state: 'failed', said: refused } });
    const away = (
      await t.app.inject({
        method: 'GET',
        url: '/api/host/devices',
        headers: { host: 'studio.example.ts.net:47801', origin: URL_ },
        remoteAddress: '100.64.0.2',
      })
    ).json();
    // that it refused, and that the computer's sign-in expired, still said
    expect(away).toMatchObject({
      here: false,
      problem: { state: 'failed', said: '' },
      tailnet: { state: 'signed-out', url: null, expired: true },
    });
    expect(JSON.stringify(away)).not.toContain('headscale.example.com');
  });

  it('takes the host by any spelling of loopback, but only a page of this server’s own', async () => {
    const t = await setup();
    tailnetRunner(t, () => said({ state: 'off', url: URL_ }));
    const post = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
      t.app.inject({ method: 'POST', url: '/api/host/tailnet', headers, remoteAddress, payload: { cancel: true } });
    expect((await post({ host: 'LOCALHOST:47800', origin: 'http://localhost:47800' })).statusCode).toBe(200);
    expect((await post({ host: '[::1]:47800', origin: 'http://[::1]:47800' }, '::1')).statusCode).toBe(200);
    expect((await post(HERE, '::ffff:127.0.0.1')).statusCode).toBe(200);
    // another program's page on this computer
    expect((await post({ host: HERE.host, origin: 'http://127.0.0.1:3000' })).statusCode).toBe(403);
    expect((await post({ host: HERE.host, origin: 'null' })).statusCode).toBe(403);
  });

  it('hears only the runner it asks, and forgets one that left', async () => {
    const t = await setup();
    const first = tailnetRunner(t, () => said({ state: 'off', url: URL_ }));
    const second = tailnetRunner(t, () => said({ state: 'on', url: URL_ }));
    const get = async () => (await t.app.inject({ method: 'GET', url: '/api/host/devices', headers: HERE })).json();
    expect(await get()).toMatchObject({ tailnet: { state: 'off' } });
    second.say({ type: 'host-tailnet-state', ...said({ state: 'on', url: URL_ }) });
    await settle();
    expect(await get()).toMatchObject({ tailnet: { state: 'off' } });
    expect(second.asked).toEqual([]);
    first.close();
    second.close();
    await settle();
    expect(await get()).toMatchObject({ runner: false, runnerState: 'none', tailnet: null });
  });

  it('says so when the runner doesn’t answer a change', async () => {
    const t = await setup();
    tailnetRunner(t, () => null);
    const quiet = await t.app.inject({
      method: 'POST',
      url: '/api/host/tailnet',
      headers: HERE,
      payload: { on: true },
    });
    expect(quiet.statusCode).toBe(504);
    expect(quiet.json().error).toContain('didn’t answer');
  }, 10_000);
});
