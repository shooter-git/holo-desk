/**
 * The Performance player and its dynamics from the agent's tools: where a new track starts, the switch,
 * what a slur says off it, and the Dynamics lane written, shown and cleared in percent.
 */
import {
  type Note,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  parseProject,
  type Track,
  trackLane,
} from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fakeJobApi, type PackSummary } from '../src/api.ts';
import { laneTolerance, thinPoints } from '../src/edits/automation.ts';
import { BAR, call, refused } from './helpers.ts';

const PACK: PackSummary = {
  id: 'orch',
  name: 'Orchestra',
  instruments: [
    { name: 'violins', title: 'Violins', category: 'Strings', performance: 'sus' },
    { name: 'violins_pizz', title: 'Violins Pizzicato', category: 'Strings', performance: 'short' },
    { name: 'cellos', title: 'Cellos', category: 'Strings', performance: 'sus' },
    { name: 'horns', title: 'Horns', category: 'Brass', performance: 'sus' },
    { name: 'piano', title: 'Piano', category: 'Keys' },
  ],
};

function strings(): Project {
  const p = newProject('Phrases');
  p.tempo = [{ tick: 0, bpm: 120 }];
  const t: Track = { ...newTrack('Violins', { type: 'sampler', pack: 'orch', name: 'violins' }), id: 'trk_v' };
  t.regions = [
    {
      ...newRegion(0, BAR * 8),
      id: 'rgn_v',
      notes: [0, 1, 2, 3].map((i): Note => ({ t: i * PPQ, d: PPQ / 2, p: 67 + i, v: 90 })),
    },
  ];
  const piano: Track = { ...newTrack('Piano', { type: 'sampler', pack: 'orch', name: 'piano' }), id: 'trk_p' };
  piano.regions = [{ ...newRegion(0, BAR * 8), id: 'rgn_p', notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] }];
  p.tracks = [t, piano];
  return parseProject(p);
}
const setup = () => fakeJobApi(strings(), { packs: [PACK] });
const named = (p: Project, name: string) => p.tracks.find((t) => t.name === name) as Track;

describe('the Performance player from the agent', () => {
  it('starts new bowed strings on it, others off it, and as it’s told', async () => {
    const api = setup();
    const r = await call(api, 'track_add', { name: 'Low', instrument: 'orch/cellos' });
    expect(named(api.project, 'Low').instrument).toEqual({ type: 'performance', pack: 'orch', name: 'cellos' });
    expect(r.text).toContain('orch/cellos (on the Performance player)');
    await call(api, 'track_add', { name: 'Horns', instrument: 'orch/horns' });
    expect(named(api.project, 'Horns').instrument.type).toBe('sampler');
    await call(api, 'track_add', { name: 'Sung', instrument: 'orch/horns', performance: true });
    expect(named(api.project, 'Sung').instrument.type).toBe('performance');
    await call(api, 'track_add', { name: 'Stiff', instrument: 'orch/cellos', performance: false });
    expect(named(api.project, 'Stiff').instrument.type).toBe('sampler');
    expect(await refused(api, 'track_add', { name: 'No', instrument: 'orch/piano', performance: true })).toContain(
      'no Performance data',
    );
    expect(await refused(api, 'track_add', { name: 'No', instrument: 'synth:Warm Pad', performance: true })).toContain(
      "Only a pack's instrument",
    );
    // (the tracks the song had are as they were)
    expect(named(api.project, 'Violins').instrument.type).toBe('sampler');
  });

  it('puts a track on it and takes it off, and keeps it there when its instrument changes', async () => {
    const api = setup();
    await call(api, 'regions', {
      action: 'articulation',
      track: 'Violins',
      start: '1',
      end: '1.2',
      articulation: 'pizz',
    });
    const r = await call(api, 'track_set', { track: 'Violins', performance: true });
    expect(r.text).toBe('Violins: on the Performance player.');
    expect(named(api.project, 'Violins').instrument.type).toBe('performance');
    expect(named(api.project, 'Violins').articulations.map((a) => a.instrument.type)).toEqual(['performance']);
    expect(await refused(api, 'track_set', { track: 'Violins', performance: true })).toContain('already');
    await call(api, 'track_set', { track: 'Violins', instrument: 'orch/horns' });
    expect(named(api.project, 'Violins').instrument).toMatchObject({ type: 'performance', name: 'horns' });
    await call(api, 'track_set', { track: 'Violins', performance: false });
    // (off it on purpose: another that could be isn't put on it)
    await call(api, 'track_set', { track: 'Violins', instrument: 'orch/cellos' });
    expect(named(api.project, 'Violins').instrument.type).toBe('sampler');
    expect(await refused(api, 'track_set', { track: 'Piano', performance: true })).toContain('no Performance data');
    expect((await call(api, 'instruments', { search: 'strings' })).text).toContain('[Strings] (Performance)');
  });

  it('says a slur won’t be heard off it, and nothing of it on it', async () => {
    const api = setup();
    const slur = (track: string) => call(api, 'regions', { action: 'shape', track, shape: 'slur' });
    expect((await slur('Violins')).text).toMatch(/won't be heard.*track_set "performance": true/);
    expect((await slur('Piano')).text).toContain('has no Performance player');
    await call(api, 'track_set', { track: 'Violins', performance: true });
    expect((await slur('Violins')).text).not.toContain('Performance');
    // (the other shapes are heard anywhere)
    expect((await call(api, 'regions', { action: 'shape', track: 'Piano', shape: 'separate' })).text).not.toContain(
      'Performance',
    );
  });
});

describe('the Dynamics lane from the agent', () => {
  it('is written, shown and listed in percent, over a stretch, with a mode, and cleared', async () => {
    const api = setup();
    const automate = (args: object) => call(api, 'automate', { target: 'Violins', param: 'dynamics', ...args });
    expect(await refused(api, 'automate', { target: 'Violins', param: 'dynamics', points: '1=40' })).toContain(
      `track_set "performance": true`,
    );
    await call(api, 'track_set', { track: 'Violins', performance: true });
    expect((await call(api, 'automate', { target: 'Violins', action: 'list' })).text).toContain(
      'dynamics (Dynamics): 0..100 %, each note as hard as its velocity',
    );
    await automate({ points: '1=20 5=85 9=30' });
    const lane = () => trackLane(named(api.project, 'Violins'), 'dynamics');
    expect(lane()?.points).toEqual([
      [0, 0.2],
      [BAR * 4, 0.85],
      [BAR * 8, 0.3],
    ]);
    // (kept with the instrument, never as a lane of the channel's)
    expect(named(api.project, 'Violins').channel.automation ?? []).toEqual([]);
    expect((await automate({ action: 'show' })).text).toContain('1=20 5=85 9=30');
    await automate({ action: 'replace', points: '3=60 4=70', mode: 'touch' });
    expect(lane()?.mode).toBe('touch');
    expect(lane()?.points.at(-1)).toEqual([BAR * 8, 0.3]);
    expect((await call(api, 'automate', { target: 'Violins', mode: 'latch' })).text).toContain('1 lane');
    expect(lane()?.mode).toBe('latch');
    expect(await refused(api, 'automate', { target: 'Violins', param: 'dynamics', points: '1=0.4 5=0.9' })).toContain(
      'in percent',
    );
    expect(await refused(api, 'automate', { target: 'Violins', param: 'dynamics', points: '1=120' })).toContain(
      '0 to 100',
    );
    await automate({ action: 'clear' });
    expect(lane()).toBeUndefined();
  });

  it('is thinned along the curve it plays, eased between its points', () => {
    const p = strings();
    const channel = named(p, 'Violins').channel;
    const target = { param: 'dynamics', name: 'Dynamics', min: 0, max: 1, unit: '%', stepped: false, value: 0.6 };
    const ramp = Array.from({ length: 101 }, (_, i): [number, number] => [i * 100, i / 100]);
    const thin = thinPoints(ramp, laneTolerance(channel, target));
    expect(thin.length).toBeGreaterThan(3);
    expect(thin.length).toBeLessThan(20);
    for (const [t, v] of ramp) {
      const i = Math.max(
        1,
        thin.findIndex((x) => x[0] >= t),
      );
      const [t0, v0] = thin[i - 1] as [number, number];
      const [t1, v1] = thin[i] as [number, number];
      const u = 0.5 - 0.5 * Math.cos((Math.PI * (t - t0)) / (t1 - t0));
      expect(Math.abs(v0 + (v1 - v0) * u - v)).toBeLessThanOrEqual(0.0151);
    }
  });
});
