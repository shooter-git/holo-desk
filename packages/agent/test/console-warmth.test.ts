/**
 * Console Warmth through the agent's tools: song_set switches it on, sets its drive and tone and says
 * where Stereo Out takes it, track_set says where a track or a bus takes it, song_show reads it back,
 * and a frozen track's render leaves it out (the track takes it live as it plays).
 */
import { newBus, newPlugin } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { freezeCopy } from '../src/edits/freeze.ts';
import { call, lastOps, refused, setup } from './helpers.ts';

describe('Console Warmth', () => {
  it('is switched on and set by song_set, its tone alone once it has been on', async () => {
    const api = setup();
    expect(await refused(api, 'song_set', { warmth_tone: 1 })).toContain('never been on');
    const said = await call(api, 'song_set', { warmth: -2 });
    expect(lastOps(api)).toEqual([{ op: 'setProject', patch: { warmth: { drive: -2, tone: 0 } } }]);
    expect(said.text).toBe('Set Console Warmth tape 2, tone middle.');
    await call(api, 'song_set', { warmth_tone: 2 });
    expect(api.project.warmth).toEqual({ drive: -2, tone: 2 });
    // (setting it switches it on again when it was off)
    api.project.warmth = { drive: 3, tone: 0, off: true };
    await call(api, 'song_set', { warmth: 3 });
    expect(api.project.warmth).toEqual({ drive: 3, tone: 0 });
    await expect(call(api, 'song_set', { warmth: 6 })).rejects.toThrow();
  });

  it('is switched off and on again by its power, its drive and tone kept', async () => {
    const api = setup();
    expect(await refused(api, 'song_set', { warmth_power: 'off' })).toContain('never been on');
    // the first time on, it starts where the window's power button starts it
    expect((await call(api, 'song_set', { warmth_power: 'on' })).text).toContain('Console Warmth on, tape 2');
    expect(api.project.warmth).toEqual({ drive: -2, tone: 0 });
    await call(api, 'song_set', { warmth: 3, warmth_tone: -1 });
    expect((await call(api, 'song_set', { warmth_power: 'off' })).text).toContain('Console Warmth off (kept at');
    expect(lastOps(api)).toEqual([{ op: 'setProject', patch: { warmth: { drive: 3, tone: -1, off: true } } }]);
    await call(api, 'song_set', { warmth_power: 'on' });
    expect(api.project.warmth).toEqual({ drive: 3, tone: -1 });
    expect(await refused(api, 'song_set', { warmth: 2, warmth_power: 'off' })).toContain('switches it on');
  });

  it('is placed on every track at once, each bus left as it was', async () => {
    const api = setup();
    api.project.buses.push({ ...newBus('Drums'), id: 'bus_drums' });
    const bass = api.project.tracks.find((t) => t.name === 'Bass');
    if (bass) bass.channel.warmth = 'before';
    const said = await call(api, 'song_set', { warmth_tracks: 'before' });
    expect(said.text).toContain('every track takes Console Warmth before its plugins');
    // (the Bass takes it before them already: no change for it)
    expect(lastOps(api)).toEqual(
      api.project.tracks
        .filter((t) => t.name !== 'Bass')
        .map((t) => ({ op: 'updateChannel', target: t.id, patch: { warmth: 'before' } })),
    );
    await call(api, 'song_set', { warmth_tracks: 'off', warmth: 1 });
    expect(api.project.tracks.every((t) => t.channel.warmth === 'off')).toBe(true);
    expect(api.project.warmth).toEqual({ drive: 1, tone: 0 });
    expect(api.project.buses.find((b) => b.id === 'bus_drums')?.channel.warmth).toBeUndefined();
  });

  it('is placed on a track or a bus by track_set', async () => {
    const api = setup();
    api.project.buses.push({ ...newBus('Drums'), id: 'bus_drums' });
    const track = await call(api, 'track_set', { track: 'Bass', warmth: 'before' });
    expect(lastOps(api)).toEqual([{ op: 'updateChannel', target: 'trk_bass', patch: { warmth: 'before' } }]);
    expect(track.text).toContain('Console Warmth before its plugins');
    await call(api, 'track_set', { track: 'Drums', warmth: 'after' });
    expect(lastOps(api)).toEqual([{ op: 'updateChannel', target: 'bus_drums', patch: { warmth: 'after' } }]);
    await call(api, 'track_set', { track: 'Strummed', warmth: 'off' });
    expect(api.project.tracks.find((t) => t.id === 'trk_strum')?.channel.warmth).toBe('off');
  });

  it('is placed on Stereo Out by song_set only when asked, each track keeping its own', async () => {
    const api = setup();
    await call(api, 'song_set', { warmth: -2 });
    expect(api.project.master.warmth).toBeUndefined();
    await call(api, 'track_set', { track: 'Bass', warmth: 'off' });
    const said = await call(api, 'song_set', { warmth_stereo_out: 'before' });
    expect(said.text).toBe('Set Stereo Out takes Console Warmth before its plugins.');
    expect(lastOps(api)).toEqual([{ op: 'updateChannel', target: 'master', patch: { warmth: 'before' } }]);
    // (the Bass still without it, every other track still after its plugins)
    expect(api.project.tracks.find((t) => t.id === 'trk_bass')?.channel.warmth).toBe('off');
    const shown = (await call(api, 'song_show')).text;
    expect(shown).toContain('but Bass (off); on no bus; on Stereo Out (before its plugins)');
    // Stereo Out only: every track off, Stereo Out after its plugins, in one call
    await call(api, 'song_set', { warmth_tracks: 'off', warmth_stereo_out: 'after' });
    expect(api.project.tracks.every((t) => t.channel.warmth === 'off')).toBe(true);
    expect(api.project.master.warmth).toBe('after');
    await call(api, 'song_set', { warmth_stereo_out: 'off' });
    expect(api.project.master.warmth).toBe('off');
    await expect(call(api, 'song_set', { warmth_stereo_out: 'middle' })).rejects.toThrow();
    // track_set says where to set it instead
    expect(await refused(api, 'track_set', { track: 'Stereo Out', warmth: 'before' })).toContain('warmth_stereo_out');
  });

  it("shows in fx's chain where a strip takes it, and isn't added as a plugin", async () => {
    const api = setup();
    api.project.master.inserts = [newPlugin('limiter')];
    // (not switched on: no line)
    expect((await call(api, 'fx', { action: 'show', target: 'master' })).text).not.toContain('Console Warmth');
    await call(api, 'song_set', { warmth: -2, warmth_stereo_out: 'before' });
    const master = (await call(api, 'fx', { action: 'show', target: 'master' })).text.split('\n');
    expect(master[1]).toContain('Console Warmth, tape 2, tone middle, before its plugins');
    expect(master[1]).toContain('warmth_stereo_out');
    expect(master[2]).toContain('1. Limiter');
    // a track with no plugins still shows it, after them
    const bass = (await call(api, 'fx', { action: 'show', target: 'Bass' })).text;
    expect(bass).toContain('Console Warmth, tape 2, tone middle, after its plugins');
    expect(bass).toContain('track_set "warmth"');
    // asked for as a plugin: where it's set instead (and Tape Warmth, the plugin, named)
    const said = await refused(api, 'fx', { action: 'add', target: 'master', plugin: 'warmth' });
    expect(said).toContain('warmth_stereo_out');
    expect(said).toContain('Tape Warmth');
    expect(await refused(api, 'fx', { action: 'add', target: 'Bass', plugin: 'Console Warmth' })).toContain(
      "isn't a plugin",
    );
  });

  it('is read back by song_show: its settings, and the strips that take it otherwise', async () => {
    const api = setup();
    api.project.buses.push({ ...newBus('Drums'), id: 'bus_drums' });
    await call(api, 'song_set', { warmth: 2, warmth_tone: -1 });
    await call(api, 'track_set', { track: 'Bass', warmth: 'before' });
    await call(api, 'track_set', { track: 'Drums', warmth: 'after' });
    const shown = (await call(api, 'song_show')).text;
    expect(shown).toContain(
      'Console Warmth valves 2, tone darker 1: on every track after its plugins, but Bass (before its plugins); on the bus Drums (after its plugins)',
    );
  });

  it("is left out of a frozen track's render", () => {
    const api = setup();
    api.project.warmth = { drive: -3, tone: 0 };
    const render = freezeCopy(api.project, 'trk_strings');
    expect(render.song.warmth).toBeUndefined();
  });
});
