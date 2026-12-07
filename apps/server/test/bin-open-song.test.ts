/**
 * A song moved to the bin while a studio has it open: the studios with it open hear so (`binned`, with
 * its title), a studio on another song doesn't, and a save of it is turned away (410) so it stays in the
 * bin, its recordings gone with it, rather than coming back without them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newProject, type Project } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-bin-test-'));
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let port = 0;

beforeAll(async () => {
  ({ app } = await buildApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: join(work, 'data'),
    creationsDir: null,
    webDir: join(work, 'no-web'),
    install: 'checkout' as const,
    repoDir: resolve(import.meta.dirname, '../../..'),
    networkMidi: null,
  }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as { port: number }).port;
}, 30_000);
afterAll(async () => {
  await app.close();
  rmSync(work, { recursive: true, force: true });
});

const make = async (title: string) =>
  (await app.inject({ method: 'POST', url: '/api/projects', payload: newProject(title) as object })).json() as Project;

/** A studio on the live channel with `project` open: what it's told. */
async function studio(project: string) {
  const heard: Record<string, unknown>[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/live`);
  ws.onmessage = (e) => heard.push(JSON.parse(String(e.data)));
  await new Promise<void>((ok) => {
    ws.onopen = () => ok();
  });
  ws.send(JSON.stringify({ type: 'hello', role: 'editor', name: 'a studio' }));
  ws.send(JSON.stringify({ type: 'state', state: { project } }));
  await new Promise((ok) => setTimeout(ok, 100));
  return { heard, close: () => ws.close() };
}

describe('a song moved to the bin while it’s open', () => {
  it('tells the studios with it open, and only them', async () => {
    const open = await make('Rain');
    const other = await make('Snow');
    const on = await studio(open.id);
    const off = await studio(other.id);
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${open.id}` })).json()).toEqual({ ok: true });
    await new Promise((ok) => setTimeout(ok, 100));
    expect(on.heard).toContainEqual({ type: 'binned', project: open.id, title: 'Rain' });
    expect(off.heard.some((m) => m.type === 'binned')).toBe(false);
    on.close();
    off.close();
  });

  it('turns a save of it away, and it stays in the bin', async () => {
    const song = await make('Hail');
    await app.inject({ method: 'DELETE', url: `/api/projects/${song.id}` });
    const saved = await app.inject({
      method: 'PUT',
      url: `/api/projects/${song.id}`,
      payload: { doc: { ...song, title: 'Hail, edited' }, baseRevision: song.revision },
    });
    expect([saved.statusCode, saved.json()]).toEqual([
      410,
      { error: 'This song was moved to the bin', reason: 'binned' },
    ]);
    expect((await app.inject({ url: `/api/projects/${song.id}` })).statusCode).toBe(404);
    const listed = (await app.inject({ url: '/api/projects' })).json() as { id: string }[];
    expect(listed.some((r) => r.id === song.id)).toBe(false);
    // a song that isn't in the bin saves as ever
    const kept = await make('Sleet');
    const ok = await app.inject({
      method: 'PUT',
      url: `/api/projects/${kept.id}`,
      payload: { doc: { ...kept, title: 'Sleet, edited' }, baseRevision: kept.revision },
    });
    expect(ok.statusCode).toBe(200);
  });
});
