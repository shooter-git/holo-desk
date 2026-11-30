/**
 * The window `holo host open` opens on the computer HO[LO] runs on: a ticket in its address, asked for
 * with the runner key, allows its browser with no code, once, within 10 minutes. Being on the same
 * computer counts for nothing on its own: no ticket, no device.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentApp } from './agent-fakes.ts';

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await close?.();
  close = null;
});

async function setup() {
  const t = await agentApp();
  close = t.close;
  const ticket = async (key: string | null = t.key) => {
    const r = await t.app.inject({
      method: 'POST',
      url: '/api/agent/here-ticket',
      headers: key === null ? {} : { 'x-holo-runner-key': key },
    });
    return { status: r.statusCode, ticket: (r.json() as { ticket?: string }).ticket ?? '' };
  };
  const redeem = (ticket: unknown, name = 'Edge on Windows') =>
    t.app.inject({ method: 'POST', url: '/api/agent/pair-here', payload: { ticket, name } });
  const info = (token?: string) =>
    t.app
      .inject({ method: 'GET', url: '/api/agent', headers: token ? { authorization: `Bearer ${token}` } : {} })
      .then((r) => r.json() as { enabled: boolean; allowed: boolean; pairing: boolean });
  return { ...t, ticket, redeem, info };
}

describe('the window holo host open opens', () => {
  it('is allowed with its ticket, and the agent stays as it was', async () => {
    const t = await setup();
    const { status, ticket } = await t.ticket();
    expect(status).toBe(200);
    expect(ticket).toMatch(/^[\w-]{43}$/);
    const r = await t.redeem(ticket);
    expect(r.statusCode).toBe(200);
    const { token, device } = r.json() as { token: string; device: { id: string; name: string } };
    expect(device.name).toBe('Edge on Windows');
    // allowed, and still off: turning it on asks for nothing more
    expect(await t.info(token)).toMatchObject({ enabled: false, allowed: true, pairing: false });
    const on = await t.app.inject({
      method: 'PUT',
      url: '/api/agent/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: { enabled: true },
    });
    expect(on.statusCode).toBe(200);
    expect(await t.info(token)).toMatchObject({ enabled: true, allowed: true });
  });

  it('gives a ticket only for this HO[LO]’s runner key', async () => {
    const t = await setup();
    expect((await t.ticket(null)).status).toBe(403);
    expect((await t.ticket('0'.repeat(64))).status).toBe(403);
    expect((await t.ticket('')).status).toBe(403);
  });

  it('allows nobody without one: being on this computer is no proof', async () => {
    const t = await setup();
    const here = { host: '127.0.0.1:47899', origin: 'http://127.0.0.1:47899' };
    for (const ticket of [undefined, '', 'x'.repeat(43), 'a'.repeat(101), 42]) {
      const r = await t.app.inject({
        method: 'POST',
        url: '/api/agent/pair-here',
        headers: here,
        payload: { ticket, name: 'Intruder' },
      });
      expect(r.statusCode, String(ticket)).toBeGreaterThanOrEqual(400);
    }
    expect(await t.info()).toMatchObject({ enabled: false, pairing: true });
  });

  it('works once', async () => {
    const t = await setup();
    const { ticket } = await t.ticket();
    expect((await t.redeem(ticket)).statusCode).toBe(200);
    const again = await t.redeem(ticket, 'Firefox on Linux');
    expect(again.statusCode).toBe(401);
  });

  it('used twice, allows neither: someone else read it on the way', async () => {
    const t = await setup();
    const { ticket } = await t.ticket();
    const first = (await t.redeem(ticket, 'Someone else')).json() as { token: string };
    expect(await t.info(first.token)).toMatchObject({ allowed: true });
    const second = await t.redeem(ticket);
    expect(second.statusCode).toBe(401);
    expect(second.json()).toMatchObject({ error: expect.stringMatching(/used twice/) });
    // the first one's device is gone, and a third try is refused too
    expect(await t.info(first.token)).toMatchObject({ allowed: false, pairing: true });
    expect((await t.redeem(ticket)).statusCode).toBe(401);
  });

  it('lapses after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t = await setup();
    const { ticket } = await t.ticket();
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1000);
    const r = await t.redeem(ticket);
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ error: expect.stringMatching(/lapsed/) });
  });

  it('keeps the 10 newest', async () => {
    const t = await setup();
    const tickets: string[] = [];
    for (let i = 0; i < 11; i++) tickets.push((await t.ticket()).ticket);
    expect((await t.redeem(tickets[0])).statusCode).toBe(401);
    expect((await t.redeem(tickets[1])).statusCode).toBe(200);
    expect((await t.redeem(tickets[10])).statusCode).toBe(200);
  });

  it('works with the agent on too, and the devices allowed hear of the new one', async () => {
    const t = await setup();
    const runner = t.runner();
    const first = await t.pair(runner);
    const desk = t.studio(first.token, null);
    const before = desk.sent.length;
    const { ticket } = await t.ticket();
    const r = await t.redeem(ticket);
    expect(r.statusCode).toBe(200);
    expect(desk.sent.slice(before).some((m) => m.type === 'agent-devices')).toBe(true);
    expect(await t.info()).toMatchObject({ enabled: true });
  });
});
