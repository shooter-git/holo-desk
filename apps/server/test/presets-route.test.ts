/** Your presets on the host: kept in holo.db, so every song and every device has them. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-presets-'));
let built: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  built = await buildApp(
    {
      port: 0,
      host: '127.0.0.1',
      dataDir: join(work, 'data'),
      creationsDir: join(work, 'creations'),
      webDir: join(work, 'no-web'),
      install: 'checkout' as const,
      repoDir: resolve(import.meta.dirname, '../../..'),
      networkMidi: null,
    },
    { computerName: '0f1e2d3c4b5a' },
  );
}, 30_000);
afterAll(async () => {
  await built.app.close();
  rmSync(work, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  built.app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });

const vocal = { kind: 'effect', type: 'compressor', name: 'Warm Vocal', data: { params: { threshold: -24 } } };

describe('your presets', () => {
  it('keeps one, lists it, saves it again in its place, renames and deletes it', async () => {
    const made = (await call('POST', '/api/presets', vocal)).json() as { id: string; name: string };
    expect(made.name).toBe('Warm Vocal');
    const again = (await call('POST', '/api/presets', { ...vocal, data: { params: { threshold: -18 } } })).json() as {
      id: string;
    };
    expect(again.id).toBe(made.id);
    const listed = (await call('GET', '/api/presets?kind=effect&type=compressor')).json() as {
      name: string;
      data: { params: { threshold: number } };
    }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]?.data.params.threshold).toBe(-18);
    expect((await call('GET', '/api/presets?kind=chain')).json()).toEqual([]);
    const renamed = await call('PATCH', `/api/presets/${made.id}`, { name: 'Close Vocal' });
    expect(renamed.json()).toMatchObject({ name: 'Close Vocal' });
    expect((await call('DELETE', `/api/presets/${made.id}`)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/presets/${made.id}`)).statusCode).toBe(404);
  });

  it('brings several in, keeping names with " 2" on a clash, and refuses what isn’t a preset', async () => {
    await call('POST', '/api/presets', vocal);
    const res = await call('POST', '/api/presets', [vocal, { ...vocal, type: 'eq' }]);
    expect(res.statusCode).toBe(201);
    expect((res.json() as { name: string }[]).map((p) => p.name)).toEqual(['Warm Vocal 2', 'Warm Vocal']);
    expect((await call('POST', '/api/presets', { kind: 'nonsense', type: 'x', name: 'y', data: {} })).statusCode).toBe(
      400,
    );
    expect((await call('PATCH', '/api/presets/pre_none', { name: 'x' })).statusCode).toBe(404);
  });
});
