/** Your presets from the terminal: saved from a song, listed, renamed, deleted, exported and brought back. */
import type { Preset } from '@holo/agent/edits';
import { newPlugin, newProject, newTrack } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { type Call, presetsCommand } from '../src/presets-cli.ts';

/** The host's /api/presets, in memory. */
function host(): { call: Call; kept: Preset[] } {
  const kept: Preset[] = [];
  let n = 0;
  const call = (async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const kind = new URL(path, 'http://x').searchParams.get('kind');
    if (method === 'GET') return kept.filter((p) => !kind || p.kind === kind);
    if (method === 'POST') {
      const save = (x: Preset, rename: boolean) => {
        let name = x.name;
        while (rename && kept.some((k) => k.kind === x.kind && k.type === x.type && k.name === name)) name += ' 2';
        const p = { ...x, name, id: `pre_${++n}`, made: 'now' };
        kept.push(p);
        return p;
      };
      return Array.isArray(body) ? body.map((x) => save(x, true)) : save(body, false);
    }
    const id = path.split('/').at(-1);
    const at = kept.findIndex((p) => p.id === id);
    if (method === 'PATCH') (kept[at] as Preset).name = body.name;
    if (method === 'DELETE') kept.splice(at, 1);
    return {};
  }) as Call;
  return { call, kept };
}

function song() {
  const p = newProject('Song');
  const vocal = newTrack('Vocal', { type: 'synth', preset: 'Soft Keys' });
  vocal.channel.inserts = [
    { ...newPlugin('eq'), id: 'fx_eq' },
    { ...newPlugin('compressor', { threshold: -22 }), id: 'fx_comp', settings: { sidechain: 'trk_x' } },
  ];
  p.tracks = [vocal];
  return p;
}

describe('your presets from the terminal', () => {
  it('saves an effect (leaving out what names the song), a chain and a track as a sound', async () => {
    const { call, kept } = host();
    const p = song();
    expect(
      (await presetsCommand(call, p, { action: 'save', track: 'Vocal', plugin: 'compressor', name: 'Warm Vocal' }))
        .text,
    ).toMatch(/^Saved Warm Vocal, one of your effect presets \(compressor\)/);
    expect(kept[0]?.data).toEqual({ params: expect.objectContaining({ threshold: -22 }) });
    await presetsCommand(call, p, { action: 'save', track: 'Vocal', chain: 'audio', name: 'Vocal Chain' });
    expect(kept[1]?.kind).toBe('chain');
    await presetsCommand(call, p, { action: 'save', kind: 'track', track: 'Vocal', name: 'Vocal Sound' });
    expect(kept[2]).toMatchObject({ kind: 'track', type: 'Keys' });
    expect((await presetsCommand(call, null, { action: 'list' })).text).toMatch(
      /Your effect presets:\n {2}Warm Vocal \(compressor\)\nYour chains:\n {2}Vocal Chain \(inserts\)\nYour track sounds:/,
    );
  });

  it('renames, deletes, exports and imports', async () => {
    const { call, kept } = host();
    const p = song();
    await presetsCommand(call, p, { action: 'save', track: 'Vocal', plugin: 'eq', name: 'Air' });
    await presetsCommand(call, null, { action: 'rename', name: 'air', to: 'More Air' });
    expect(kept[0]?.name).toBe('More Air');
    const out = await presetsCommand(call, null, { action: 'export' });
    expect(out.presets).toEqual([{ kind: 'effect', type: 'eq', name: 'More Air', data: kept[0]?.data }]);
    expect((await presetsCommand(call, null, { action: 'import', presets: out.presets })).text).toMatch(/1 renamed/);
    await presetsCommand(call, null, { action: 'delete', name: 'More Air 2' });
    expect(kept.map((k) => k.name)).toEqual(['More Air']);
    await expect(presetsCommand(call, null, { action: 'delete', name: 'Nope' })).rejects.toThrow(/no preset "Nope"/);
    await expect(presetsCommand(call, null, { action: 'import', presets: [{ x: 1 }] })).rejects.toThrow(
      /as holo presets export/,
    );
  });
});
