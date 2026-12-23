import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProject, type Project } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { heardKey, Levels, songIds } from '../src/agent/measure/levels.ts';
import { MeasureRunner } from '../src/agent/measure/runner.ts';
import { Store } from '../src/db.ts';
import { FakeChild } from './measure-fakes.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const loudness = (integrated: number) => ({
  seconds: 180,
  integrated,
  momentaryMax: integrated + 6,
  shortTermMax: integrated + 4,
  range: 7,
  truePeak: -2,
  samplePeak: -2.2,
  over: 0,
  overRuns: 0,
});

/** Songs in a library, and their levels measured by a stand-in child. */
function world(titles: string[]) {
  const dataDir = mkdtempSync(join(tmpdir(), 'holo-levels-'));
  made.push(dataDir);
  const store = new Store(dataDir);
  const songs = titles.map((title) => {
    const p = newProject(title);
    p.finish = { lufs: -16, ceiling: -1, glue: false, lowcut: 28, tilt: 0 };
    return store.save(p, null, 'test') as Project;
  });
  const child = new FakeChild();
  const runner = new MeasureRunner({ spawn: () => child });
  const kit = { live: { editor: () => null } as never, store, dataDir };
  const levels = new Levels(kit, runner, 5);
  const close = () => {
    levels.close();
    runner.close();
  };
  return { store, songs, ids: songs.map((s) => s.id), child, runner, kit, levels, close };
}

const until = async (what: () => boolean) => {
  for (let n = 0; !what() && n < 400; n++) await new Promise((r) => setTimeout(r, 5));
  expect(what()).toBe(true);
};

/** The child's answer to the last thing it was sent. */
const answer = (child: FakeChild, lufs: number) => {
  const { id } = child.sent.at(-1) as { id: string };
  child.emit('message', {
    type: 'done',
    id,
    result: { kind: 'levels', played: loudness(lufs), bounced: loudness(-16), errors: [] },
  });
};

describe('an album’s levels', () => {
  it('measures the songs one after another, keeps them, and measures only what changed since', async () => {
    const w = world(['One', 'Two']);
    try {
      expect(w.levels.rows(w.ids).map((r) => [r.title, r.levels, r.state])).toEqual([
        ['One', null, null],
        ['Two', null, null],
      ]);
      w.levels.measure(w.ids);
      await until(() => w.child.sent.length === 1);
      expect(w.levels.rows(w.ids).map((r) => r.state)).toEqual(['measuring', 'waiting']);
      answer(w.child, -20);
      await until(() => w.child.sent.length === 2);
      answer(w.child, -14);
      await until(() => w.levels.rows(w.ids).every((r) => !r.state));
      const rows = w.levels.rows(w.ids);
      expect(rows.map((r) => [r.levels?.played.lufs, r.levels?.bounced?.lufs, r.stale])).toEqual([
        [-20, -16, false],
        [-14, -16, false],
      ]);
      // kept: a server started again has them
      expect(new Levels(w.kit, w.runner).rows(w.ids)[0]?.levels?.played.lufs).toBe(-20);
      // up to date: nothing is measured again
      w.levels.measure(w.ids);
      expect(w.levels.rows(w.ids).every((r) => !r.state)).toBe(true);
      // renamed, still up to date; its master turned down, not
      const one = w.store.get(w.ids[0] as string) as Project;
      w.store.save({ ...one, title: 'One, renamed', notes: 'a comment' }, null, 'test');
      expect(w.levels.rows(w.ids)[0]).toMatchObject({ title: 'One, renamed', stale: false });
      const again = w.store.get(w.ids[0] as string) as Project;
      w.store.save({ ...again, master: { ...again.master, volume: -3 } }, null, 'test');
      expect(w.levels.rows(w.ids).map((r) => r.stale)).toEqual([true, false]);
      w.levels.measure(w.ids);
      expect(w.levels.rows(w.ids).map((r) => !!r.state)).toEqual([true, false]);
    } finally {
      w.close();
    }
  });

  it('lets another render go first, and stops when told to', async () => {
    const w = world(['One', 'Two']);
    try {
      const other = w.runner.request(
        { job: 'agj_1', project: 'prj_x', key: 'mix', lane: 'render', estimate: 5, input: {} as never },
        10,
      );
      await other;
      w.levels.measure(w.ids);
      await new Promise((r) => setTimeout(r, 40));
      expect(w.child.sent).toHaveLength(1);
      expect(w.levels.rows(w.ids).map((r) => r.state)).toEqual(['waiting', 'waiting']);
      w.levels.stop();
      expect(w.levels.rows(w.ids).map((r) => r.state)).toEqual([null, null]);
    } finally {
      w.close();
    }
  });

  it('says why a song couldn’t be measured, and goes on to the next', async () => {
    const w = world(['One', 'Two']);
    try {
      w.levels.measure(w.ids);
      await until(() => w.child.sent.length === 1);
      w.child.emit('message', { type: 'failed', id: (w.child.sent[0] as { id: string }).id, error: 'no sound' });
      await until(() => w.child.sent.length === 2);
      expect(w.levels.rows(w.ids)[0]).toMatchObject({ error: 'no sound', state: null, levels: null });
      // stopped halfway: that's no failure
      w.levels.stop();
      await until(() => w.levels.rows(w.ids).every((r) => !r.state));
      expect(w.levels.rows(w.ids)[1]?.error).toBeUndefined();
    } finally {
      w.close();
    }
  });

  it('goes by what is heard of a song', () => {
    const p = newProject('One');
    expect(heardKey({ ...p, revision: 9, title: 'Two', cycle: { on: true, start: 0, end: 960 } })).toBe(heardKey(p));
    expect(heardKey({ ...p, finish: { lufs: -14, ceiling: -1, glue: false, lowcut: 28, tilt: 0 } })).not.toBe(
      heardKey(p),
    );
    expect(songIds('prj_a,prj_b,prj_a')).toEqual(['prj_a', 'prj_b']);
    expect(() => songIds([])).toThrow(/list of song ids/);
    expect(() => songIds(['../x'])).toThrow(/list of song ids/);
  });
});
