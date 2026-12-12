import { describe, expect, it } from 'vitest';
import type { WantedClip } from '../src/audio/engine.ts';
import type { CachedFile } from '../src/audio/files.ts';
import { GRACE_MS, type KeepInput, keepPlan } from '../src/audio/kept-audio.ts';
import type { KeptFile } from '../src/audio/store.worker.ts';

// What a device keeps of songs' audio: the songs in use, what they can play, one of each.

const NOW = 10 * GRACE_MS;
const OLD = NOW - 2 * GRACE_MS;

const copy = (project: string, file: string, rate = 44100, o: Partial<KeptFile> = {}): KeptFile => ({
  name: `rec-${project}-${file}-${rate}`,
  project,
  file,
  copy: `p65536|${project}|${file}|s1|r${rate}`,
  bytes: 100,
  used: OLD,
  at: OLD,
  complete: true,
  ...o,
});
const download = (project: string, file: string, o: Partial<CachedFile> = {}): CachedFile => ({
  url: `http://h/api/projects/${project}/files/${file}`,
  project,
  file,
  peaks: false,
  bytes: 120,
  at: OLD,
  ...o,
});
const peaks = (project: string, file: string): CachedFile => ({
  ...download(project, file),
  url: `http://h/api/projects/${project}/files/${file}?peaks=1`,
  peaks: true,
  bytes: 4,
});
const streamed = (project: string, file: string, rate = 44100): WantedClip => ({
  file,
  copy: `p65536|${project}|${file}|s1|r${rate}`,
  streamed: true,
  needsFile: false,
});
const held = (project: string, file: string, rate = 44100): WantedClip => ({
  ...streamed(project, file, rate),
  streamed: false,
});

const base = (o: Partial<KeepInput>): KeepInput => ({
  now: NOW,
  protect: new Set(),
  keep: new Set(),
  open: null,
  urgent: false,
  copies: [],
  cached: [],
  ...o,
});

describe('what a device keeps of songs’ audio', () => {
  it('lets go of every song not in use, and keeps those that are as they are', () => {
    const plan = keepPlan(
      base({
        protect: new Set(['prj_tab']),
        keep: new Set(['prj_before']),
        opening: 'prj_open',
        copies: [
          copy('prj_old', 'aud_1'),
          copy('prj_tab', 'aud_2'),
          copy('prj_before', 'aud_3'),
          copy('prj_open', 'aud_4'),
        ],
        cached: [download('prj_old', 'aud_1'), peaks('prj_old', 'aud_1'), download('prj_before', 'aud_3')],
      }),
    );
    expect(plan.copies).toEqual(['rec-prj_old-aud_1-44100']);
    expect(plan.cached.sort()).toEqual([download('prj_old', 'aud_1').url, peaks('prj_old', 'aud_1').url].sort());
    expect(plan.bytes).toBe(100 + 120 + 4);
  });

  it('plays a streamed file from its copy alone: its download goes once the copy is whole', () => {
    const open = { project: 'prj_a', named: new Set<string>(), wanted: [streamed('prj_a', 'aud_1')] };
    const cached = [download('prj_a', 'aud_1'), peaks('prj_a', 'aud_1')];
    // the copy still being written: the download stays (it's what's written from)
    const writing = keepPlan(
      base({ open, cached, copies: [copy('prj_a', 'aud_1', 44100, { complete: false, at: NOW })] }),
    );
    expect(writing).toMatchObject({ copies: [], cached: [] });
    const whole = keepPlan(base({ open, cached, copies: [copy('prj_a', 'aud_1')] }));
    expect(whole.copies).toEqual([]);
    expect(whole.cached).toEqual([download('prj_a', 'aud_1').url]);
  });

  it('keeps the download of a file that something reads as it is (its notes edited, a Sampler)', () => {
    const open = {
      project: 'prj_a',
      named: new Set<string>(),
      wanted: [{ ...streamed('prj_a', 'aud_1'), needsFile: true }],
    };
    const plan = keepPlan(base({ open, cached: [download('prj_a', 'aud_1')], copies: [copy('prj_a', 'aud_1')] }));
    expect(plan).toMatchObject({ copies: [], cached: [] });
  });

  it('holds a file from its copy when it has one (the choice changed to memory), else from its download', () => {
    const open = {
      project: 'prj_a',
      named: new Set<string>(),
      wanted: [held('prj_a', 'aud_1'), held('prj_a', 'aud_2')],
    };
    const plan = keepPlan(
      base({
        open,
        copies: [copy('prj_a', 'aud_1')],
        cached: [download('prj_a', 'aud_1'), download('prj_a', 'aud_2')],
      }),
    );
    expect(plan.copies).toEqual([]);
    expect(plan.cached).toEqual([download('prj_a', 'aud_1').url]);
  });

  it('lets a copy at another rate, or of a stretch no longer played, go', () => {
    const open = { project: 'prj_a', named: new Set<string>(), wanted: [streamed('prj_a', 'aud_1', 48000)] };
    const stretched = copy('prj_a', 'aud_1', 48000, {
      name: 'rec-stretched',
      copy: 'p65536|prj_a|aud_1|s1.5@e1|r48000',
    });
    const plan = keepPlan(
      base({ open, copies: [copy('prj_a', 'aud_1', 44100), copy('prj_a', 'aud_1', 48000), stretched] }),
    );
    expect(plan.copies.sort()).toEqual(['rec-prj_a-aud_1-44100', 'rec-stretched']);
  });

  it('keeps one of what a file only the history names has (the download first), and lets an unnamed one go', () => {
    const open = { project: 'prj_a', named: new Set(['aud_old', 'aud_hist']), wanted: [] };
    const plan = keepPlan(
      base({
        open,
        copies: [
          copy('prj_a', 'aud_old'),
          copy('prj_a', 'aud_hist'),
          copy('prj_a', 'aud_hist', 48000, { used: OLD + 5 }),
          copy('prj_a', 'aud_gone'),
        ],
        cached: [
          download('prj_a', 'aud_old'),
          peaks('prj_a', 'aud_old'),
          download('prj_a', 'aud_gone'),
          peaks('prj_a', 'aud_gone'),
        ],
      }),
    );
    // aud_old: its download stays (its copy goes); aud_hist: the newest copy stays; aud_gone: all of it goes
    expect(plan.copies.sort()).toEqual(
      ['rec-prj_a-aud_gone-44100', 'rec-prj_a-aud_hist-44100', 'rec-prj_a-aud_old-44100'].sort(),
    );
    expect(plan.cached.sort()).toEqual([download('prj_a', 'aud_gone').url, peaks('prj_a', 'aud_gone').url].sort());
  });

  it('leaves alone a file still being written, and a take the open song doesn’t name yet', () => {
    const open = { project: 'prj_a', named: new Set<string>(), wanted: [] };
    const plan = keepPlan(
      base({
        open,
        copies: [
          copy('prj_old', 'aud_1', 44100, { complete: false, at: NOW - 1000 }),
          copy('prj_old', 'aud_2', 44100, { at: NOW - 1000 }),
        ],
        // (a take uploaded a moment ago: the song doesn't name it yet)
        cached: [download('prj_a', 'aud_new', { at: NOW - 1000 })],
      }),
    );
    // (another song's finished copy goes, however new: nothing of a song not in use is kept)
    expect(plan).toMatchObject({ copies: ['rec-prj_old-aud_2-44100'], cached: [] });
    // urgent: the take goes too; the one being written never
    const urgent = keepPlan(
      base({
        open,
        urgent: true,
        copies: [copy('prj_old', 'aud_1', 44100, { complete: false, at: NOW - 1000 })],
        cached: [download('prj_a', 'aud_new', { at: NOW - 1000 })],
      }),
    );
    expect(urgent).toMatchObject({ copies: [], cached: [download('prj_a', 'aud_new').url] });
  });

  it('urgent: lets go of all the open song doesn’t play now, and the song before, never another tab’s', () => {
    const open = { project: 'prj_a', named: new Set(['aud_hist']), wanted: [streamed('prj_a', 'aud_1')] };
    const plan = keepPlan(
      base({
        open,
        urgent: true,
        protect: new Set(['prj_tab']),
        keep: new Set(['prj_before']),
        copies: [
          copy('prj_a', 'aud_1'),
          copy('prj_a', 'aud_hist'),
          copy('prj_before', 'aud_2'),
          copy('prj_tab', 'aud_3'),
        ],
        cached: [download('prj_a', 'aud_hist'), peaks('prj_a', 'aud_hist')],
      }),
    );
    expect(plan.copies.sort()).toEqual(['rec-prj_a-aud_hist-44100', 'rec-prj_before-aud_2-44100']);
    // (its peaks stay: the history's region still draws)
    expect(plan.cached).toEqual([download('prj_a', 'aud_hist').url]);
  });

  it('leaves a song another tab has too, and one with unsaved changes, as it is', () => {
    const plan = keepPlan(
      base({
        protect: new Set(['prj_a']),
        open: null,
        opening: null,
        urgent: true,
        copies: [copy('prj_a', 'aud_1')],
        cached: [download('prj_a', 'aud_1')],
      }),
    );
    expect(plan).toMatchObject({ copies: [], cached: [] });
  });

  it('keeps a held file’s download, and the song’s copies, where copies can’t be read', () => {
    const open = { project: 'prj_a', named: new Set<string>(), wanted: [held('prj_a', 'aud_1')] };
    const plan = keepPlan(
      base({ open, readable: false, copies: [copy('prj_a', 'aud_1')], cached: [download('prj_a', 'aud_1')] }),
    );
    expect(plan).toMatchObject({ copies: [], cached: [] });
    // (another song's go as ever)
    const other = keepPlan(base({ open, readable: false, copies: [copy('prj_old', 'aud_9')] }));
    expect(other.copies).toEqual(['rec-prj_old-aud_9-44100']);
  });

  it('leaves a file whose song can’t be told alone, unless it’s urgent', () => {
    const unknown = copy('', 'aud_1', 44100, { project: '', name: 'rec-unknown' });
    expect(keepPlan(base({ copies: [unknown] })).copies).toEqual([]);
    expect(keepPlan(base({ urgent: true, copies: [unknown] })).copies).toEqual(['rec-unknown']);
    // (one being written: never)
    const writing = { ...unknown, complete: false, at: NOW - 1000 };
    expect(keepPlan(base({ urgent: true, copies: [writing] })).copies).toEqual([]);
  });
});
