/**
 * Installed plugins' named sounds and profiles (plugin-library.ts): a song's state kept as a sound,
 * listed for its plugin, used in another song as a state file of its own; a profile written and read
 * back, with what it may say checked.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeState, newProject } from '@holo/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-plugin-library-'));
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

const call = async <T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) => {
  const res = await built.app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as T };
};

const PLUGIN = { format: 'vst3', uid: 'ABCDEF0123456789ABCDEF0123456789' };
const q = `?format=${PLUGIN.format}&uid=${PLUGIN.uid}`;

describe('a plugin’s sounds and profile', () => {
  it('keeps a song’s state as a sound, lists it, and uses it in another song as a file of its own', async () => {
    const a = (await call<{ id: string }>('POST', '/api/projects', { doc: newProject('One') })).body.id;
    const b = (await call<{ id: string }>('POST', '/api/projects', { doc: newProject('Two') })).body.id;
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const file = encodeState(
      { ...PLUGIN, name: 'A Synth', saved: '2026-12-16T00:00:00.000Z', params: [0, 0.5] },
      bytes,
    );
    const up = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${a}/plugin-states`,
      headers: { 'content-type': 'application/x-holo-plugin-state' },
      payload: Buffer.from(file),
    });
    const state = up.json() as { file: string };
    const kept = await call<{ id: string; name: string; plugin: string }>('POST', '/api/plugin-sounds', {
      project: a,
      file: state.file,
      name: 'Glass Pad',
    });
    expect(kept.status).toBe(201);
    expect(kept.body.plugin).toBe('A Synth');
    // (the same name again: the same sound, kept anew)
    const again = await call<{ id: string }>('POST', '/api/plugin-sounds', {
      project: a,
      file: state.file,
      name: 'glass pad',
    });
    expect(again.body.id).toBe(kept.body.id);
    const list = await call<{ sounds: { name: string }[] }>('GET', `/api/plugin-sounds${q}`);
    expect(list.body.sounds.map((s) => s.name)).toEqual(['glass pad']);
    const used = await call<{ file: string; sha256: string; bytes: number }>(
      'POST',
      `/api/plugin-sounds/${kept.body.id}/use${q}`,
      { project: b },
    );
    expect(used.status).toBe(200);
    expect(used.body.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(used.body.bytes).toBe(5);
    expect(existsSync(join(work, 'data', 'audio', b, `${used.body.file}.hpst`))).toBe(true);
    const got = await built.app.inject({ method: 'GET', url: `/api/projects/${b}/plugin-states/${used.body.file}` });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.subarray(0, 4).toString()).toBe('HPST');
    // what isn't there, or isn't said
    expect((await call('POST', '/api/plugin-sounds', { project: a, file: 'pst_none', name: 'X' })).status).toBe(404);
    expect((await call('GET', '/api/plugin-sounds?format=vst3')).status).toBe(400);
    expect((await call('DELETE', `/api/plugin-sounds/${kept.body.id}${q}`)).status).toBe(200);
    expect((await call<{ sounds: unknown[] }>('GET', `/api/plugin-sounds${q}`)).body.sounds).toEqual([]);
  });

  it('writes a profile, keeping only what a profile says', async () => {
    expect((await call<{ profile: null }>('GET', `/api/plugin-profiles${q}`)).body.profile).toBeNull();
    const put = await call<{ profile: Record<string, unknown> }>('PUT', `/api/plugin-profiles${q}`, {
      macros: { '0': 'Brightness', x: 'junk', '1': '' },
      outputs: { '1': 'Snare' },
      realtime: true,
      notes: 'Bright pads',
      run: 'rm -rf /',
    });
    expect(put.body.profile).toEqual({
      ...PLUGIN,
      macros: { '0': 'Brightness' },
      outputs: { '1': 'Snare' },
      realtime: true,
      notes: 'Bright pads',
    });
    expect((await call<{ profile: unknown }>('GET', `/api/plugin-profiles${q}`)).body.profile).toEqual(
      put.body.profile,
    );
  });
});
