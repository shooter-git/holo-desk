import { serialize } from 'node:v8';
import { applyOps, newProject, newRegion, newTrack, type Project } from '@holo/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type History, push, pushOrMergeJob, travel } from '../src/app/history.ts';
import {
  behind,
  browserShelf,
  KEEP_SONGS,
  type Keepable,
  Keeper,
  type Kept,
  overflow,
  type Restored,
  restorable,
  type Shelf,
  sameSong,
  stepJobs,
  toKeep,
  toKeepUnsaved,
  type Unsaved,
} from '../src/app/kept-history.ts';

/** The browser's database in miniature: what goes in is cloned as one value, as the database clones it. */
class MemoryShelf implements Shelf {
  items = new Map<string, Kept>();
  unsavedItems = new Map<string, Unsaved>();
  puts = 0;
  unsavedPuts = 0;
  fail = false;
  async get(project: string) {
    if (this.fail) throw new Error('refused');
    const k = this.items.get(project);
    return k && structuredClone(k);
  }
  async put(kept: Kept) {
    if (this.fail) throw new Error('refused');
    this.puts++;
    this.items.set(kept.project, structuredClone(kept));
    this.unsavedItems.delete(kept.project);
  }
  async delete(project: string) {
    this.items.delete(project);
  }
  async list() {
    return [...this.items.values()].map(({ project, kept }) => ({ project, kept }));
  }
  async unsaved(project: string) {
    if (this.fail) throw new Error('refused');
    const u = this.unsavedItems.get(project);
    return u && structuredClone(u);
  }
  async keepUnsaved(unsaved: Unsaved) {
    if (this.fail) throw new Error('refused');
    this.unsavedPuts++;
    this.unsavedItems.set(unsaved.project, structuredClone(unsaved));
  }
  async dropUnsaved(project: string) {
    this.unsavedItems.delete(project);
  }
}

/** The history a song opened with, if that's what came back. */
const historyOf = (r: Restored | null): History | null => (r?.kind === 'history' ? r : null);

const titled = (p: Project, title: string): Project => applyOps(p, [{ op: 'setProject', patch: { title } }]);

/** A song edited a few times, and saved as revision `revision`. */
function edited(revision = 3): { state: Keepable; songs: Project[] } {
  const first = { ...newProject('Song'), revision };
  let h: History = { undo: [], redo: [] };
  let song = first;
  const songs = [first];
  for (const [i, t] of ['One', 'Two', 'Three'].entries()) {
    h = push(h, { project: song, label: `Title ${t}`, at: 1000 + i });
    song = titled(song, t);
    songs.push(song);
  }
  return { state: { project: song, serverRevision: revision, saveState: 'saved', ...h }, songs };
}

describe('which history is kept', () => {
  it('a saved song’s, with the revision it leads up to, and the song then', () => {
    const { state } = edited(7);
    expect(toKeep(state, 'abc', 42)).toEqual({
      project: state.project?.id,
      revision: 7,
      undo: state.undo,
      redo: [],
      kept: 42,
      made: 'abc',
      song: state.project,
    });
  });

  it('changes not saved yet make room when the device’s storage is full, and are kept after all', async () => {
    const { state, songs } = edited(7);
    const unsaved = { ...state, saveState: 'dirty' as const, saved: songs[2] as Project };
    const shelf = new MemoryShelf();
    const keep = shelf.keepUnsaved.bind(shelf);
    let room = false;
    shelf.keepUnsaved = async (u: Unsaved) => {
      if (!room) throw new DOMException('full', 'QuotaExceededError');
      return keep(u);
    };
    let made = 0;
    const keeper = new Keeper(shelf, {
      delay: 0,
      full: async () => {
        made++;
        room = true;
      },
    });
    keeper.changed(unsaved);
    await keeper.flush();
    expect(made).toBe(1);
    expect(shelf.unsavedItems.has((state.project as Project).id)).toBe(true);
    expect(await keeper.unsavedSongs()).toEqual([(state.project as Project).id]);
  });

  it('changes not saved yet, with the song they were made on when it’s known, and both come back', async () => {
    const { state, songs } = edited(7);
    const base = songs[2] as Project;
    const unsaved = { ...state, saveState: 'dirty' as const, saved: base };
    expect(toKeepUnsaved(unsaved, 'abc', 42)?.baseSong).toBe(base);
    expect(toKeepUnsaved({ ...unsaved, saved: null }, 'abc', 42)).not.toHaveProperty('baseSong');
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    keeper.changed(unsaved);
    await keeper.flush();
    const opened = { ...(state.project as Project), title: 'Saved since', revision: 9 };
    const back = await new Keeper(shelf, { delay: 0 }).open(opened);
    expect(back).toMatchObject({ kind: 'unsaved', base: 7, baseSong: base });
    // and a history kept at an earlier revision comes back with the song it leads to
    const shelf2 = new MemoryShelf();
    const k2 = new Keeper(shelf2, { delay: 0 });
    k2.changed(state);
    await k2.flush();
    expect(await new Keeper(shelf2, { delay: 0 }).open(opened)).toMatchObject({
      kind: 'behind',
      revision: 7,
      song: state.project,
    });
  });

  it('none while the song isn’t saved as it is, or has no history', () => {
    const { state } = edited();
    for (const saveState of ['dirty', 'saving', 'offline', 'conflict', 'error'] as const)
      expect(toKeep({ ...state, saveState }, '')).toBeNull();
    expect(toKeep({ ...state, undo: [], redo: [] }, '')).toBeNull();
    // with a request of the agent's at work on it, the song is kept as saved even with no history:
    // what the agent saves on the host while it isn't open here comes back as its step on top of it
    expect(toKeep({ ...state, undo: [], redo: [], agent: true }, 'abc', 42)).toMatchObject({
      project: state.project?.id,
      revision: state.serverRevision,
      undo: [],
      redo: [],
      song: state.project,
    });
    // (never one that isn't saved as it is)
    expect(toKeep({ ...state, undo: [], redo: [], agent: true, saveState: 'dirty' }, '')).toBeNull();
    expect(toKeep({ ...state, project: null }, '')).toBeNull();
  });

  it('comes back only for the same song at the same revision, made by the same code', () => {
    const { state } = edited(5);
    const kept = toKeep(state, 'abc') as Kept;
    const song = state.project as Project;
    expect(restorable(kept, song, 'abc')).toEqual({ undo: kept.undo, redo: kept.redo });
    // saved since somewhere else: its steps no longer line up
    expect(restorable(kept, { ...song, revision: 6 }, 'abc')).toBeNull();
    expect(restorable(kept, { ...song, id: 'prj_other' }, 'abc')).toBeNull();
    expect(restorable(undefined, song, 'abc')).toBeNull();
    // HO[LO] updated with other code for songs: its steps hold songs as the code before wrote them
    expect(restorable(kept, song, 'def')).toBeNull();
  });

  it('the songs kept longest ago go past the limit', () => {
    const list = Array.from({ length: KEEP_SONGS + 3 }, (_, i) => ({ project: `prj_${i}`, kept: i }));
    expect(overflow(list)).toEqual(['prj_2', 'prj_1', 'prj_0']);
    expect(overflow(list.slice(0, 4))).toEqual([]);
  });

  it('the steps’ jobs, each once', () => {
    const song = newProject('Song');
    let h: History = { undo: [], redo: [] };
    h = pushOrMergeJob(h, song, 'Agent: A', 'agj_1', true, 1);
    h = push(h, { project: song, label: 'Mine', at: 2 });
    h = pushOrMergeJob(h, song, 'Agent: B', 'agj_2', true, 3);
    h = pushOrMergeJob(h, song, 'Agent: B', 'agj_1', false, 4);
    expect(stepJobs(h).sort()).toEqual(['agj_1', 'agj_2']);
  });
});

describe('the keeper', () => {
  it('keeps the history, and a reload brings it back to undo and redo as before', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state, songs } = edited();
    keeper.changed(state);
    await keeper.flush();
    const song = state.project as Project;

    // the page reloads: a new keeper, the song as the host has it
    const back = historyOf(await new Keeper(shelf, { delay: 0 }).open(structuredClone(song))) as History;
    expect(back.undo.map((s) => s.label)).toEqual(['Title One', 'Title Two', 'Title Three']);
    expect(back.undo.map((s) => s.at)).toEqual([1000, 1001, 1002]);
    const undone = travel(back, song, -3);
    expect(undone?.project).toEqual(songs[0]);
    const redone = travel(undone?.history as History, undone?.project as Project, 2);
    expect(redone?.project.title).toBe('Two');
  });

  it('a history at an earlier revision comes back as behind, for the agent’s changes saved since to go on top', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited(5);
    keeper.changed(state);
    await keeper.flush();
    const song = state.project as Project;
    // the page was let go; the agent saved two revisions meanwhile
    const later = { ...titled(song, 'Lifted'), revision: 7 };
    const back = await new Keeper(shelf, { delay: 0 }).open(later);
    expect(back).toMatchObject({ kind: 'behind', revision: 5 });
    expect((back as History).undo.map((s) => s.label)).toEqual(['Title One', 'Title Two', 'Title Three']);
    // not one at a later revision, another song's, or kept by other code
    expect(behind(toKeep(state, 'abc') as Kept, { ...song, revision: 4 }, 'abc')).toBeNull();
    expect(behind(toKeep(state, 'abc') as Kept, { ...later, id: 'prj_other' }, 'abc')).toBeNull();
    expect(behind(toKeep(state, 'abc') as Kept, later, 'def')).toBeNull();
    expect(behind(toKeep(state, 'abc') as Kept, later, 'abc')).toMatchObject({ revision: 5 });
  });

  it('keeps the same history once', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited();
    keeper.changed(state);
    keeper.changed({ ...state });
    await keeper.flush();
    keeper.changed(state);
    await keeper.flush();
    expect(shelf.puts).toBe(1);
    // a step renamed (the agent's job ended): kept again
    keeper.changed({ ...state, undo: state.undo.map((s) => ({ ...s, label: 'Renamed' })) });
    await keeper.flush();
    expect(shelf.puts).toBe(2);
  });

  it('no history while the song has changes not yet saved (they’re kept as such)', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    keeper.changed({ ...edited().state, saveState: 'dirty' });
    await keeper.flush();
    expect(shelf.puts).toBe(0);
    expect(shelf.unsavedPuts).toBe(1);
  });

  it('what it brought back isn’t kept again', async () => {
    const shelf = new MemoryShelf();
    const { state } = edited();
    await (async () => {
      const k = new Keeper(shelf, { delay: 0 });
      k.changed(state);
      await k.flush();
    })();
    const keeper = new Keeper(shelf, { delay: 0 });
    const song = state.project as Project;
    const back = historyOf(await keeper.open(song)) as History;
    keeper.changed({ ...state, undo: back.undo, redo: back.redo });
    await keeper.flush();
    expect(shelf.puts).toBe(1);
  });

  it('a song’s history on its way in is kept before the song opens again', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 60_000 });
    const { state } = edited();
    keeper.changed(state);
    // (not flushed: the song is opened again at once, as a reload of the same song would)
    expect(historyOf(await keeper.open(state.project as Project))?.undo).toHaveLength(3);
  });

  it('keeps a limited number of songs, letting the oldest go', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited();
    for (let i = 0; i < KEEP_SONGS + 2; i++) {
      keeper.changed({ ...state, project: { ...(state.project as Project), id: `prj_${i}` } });
      await keeper.flush();
    }
    expect(shelf.items.size).toBe(KEEP_SONGS);
    expect(shelf.items.has('prj_0')).toBe(false);
    expect(shelf.items.has(`prj_${KEEP_SONGS + 1}`)).toBe(true);
  });

  it('a history kept by other code for songs doesn’t come back', async () => {
    const shelf = new MemoryShelf();
    const { state } = edited();
    const before = new Keeper(shelf, { made: 'abc', delay: 0 });
    before.changed(state);
    await before.flush();
    const song = state.project as Project;
    expect(await new Keeper(shelf, { made: 'def' }).open(song)).toBeNull();
    expect(historyOf(await new Keeper(shelf, { made: 'abc' }).open(song))?.undo).toHaveLength(3);
  });

  it('a database that refuses is no error: nothing comes back', async () => {
    const shelf = new MemoryShelf();
    shelf.fail = true;
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited();
    keeper.changed(state);
    await expect(keeper.flush()).resolves.toBeUndefined();
    await expect(keeper.open(state.project as Project)).resolves.toBeNull();
    // and no database at all
    const none = new Keeper(null, { delay: 0 });
    none.changed(state);
    await expect(none.open(state.project as Project)).resolves.toBeNull();
  });
});

describe('when it’s written', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A studio changing its song: each `move` is a new song, not saved yet. */
  function moved() {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 100 });
    const { state } = edited();
    let n = 0;
    const move = (delay?: number) => {
      const title = `Move ${++n}`;
      keeper.changed({ ...state, project: titled(state.project as Project, title), saveState: 'dirty' }, delay);
      return title;
    };
    const kept = () => shelf.unsavedItems.get((state.project as Project).id)?.song.title;
    return { shelf, keeper, move, kept };
  }

  it('a tenth of a second after the first change, with what came since', async () => {
    const { shelf, move, kept } = moved();
    move();
    await vi.advanceTimersByTimeAsync(60);
    const last = move();
    await vi.advanceTimersByTimeAsync(39);
    expect(shelf.unsavedPuts).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(kept()).toBe(last);
    expect(shelf.unsavedPuts).toBe(1);
  });

  it('about once a second through a control’s moves, and a tenth of a second after it’s let go', async () => {
    const { shelf, move, kept } = moved();
    // (3 s of moves, 60 a second)
    let last = '';
    for (let i = 0; i < 180; i++) {
      last = move(1000);
      await vi.advanceTimersByTimeAsync(1000 / 60);
    }
    expect(shelf.unsavedPuts).toBeGreaterThanOrEqual(2);
    expect(shelf.unsavedPuts).toBeLessThanOrEqual(3);
    const puts = shelf.unsavedPuts;
    last = move();
    await vi.advanceTimersByTimeAsync(100);
    expect(shelf.unsavedPuts).toBe(puts + 1);
    expect(kept()).toBe(last);
  });

  it('a control that’s never let go is kept all the same', async () => {
    const { move, kept } = moved();
    const last = move(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(kept()).toBe(last);
  });

  it('a write due soon isn’t put off by a change that could wait longer', async () => {
    const { move, kept } = moved();
    move();
    await vi.advanceTimersByTimeAsync(50);
    const last = move(1000);
    await vi.advanceTimersByTimeAsync(50);
    expect(kept()).toBe(last);
  });

  it('at once when it’s asked for, and the next change as soon as any', async () => {
    const { shelf, keeper, move, kept } = moved();
    const held = move(1000);
    await keeper.flush();
    expect(kept()).toBe(held);
    await vi.advanceTimersByTimeAsync(2000);
    expect(shelf.unsavedPuts).toBe(1);
    const next = move();
    await vi.advanceTimersByTimeAsync(100);
    expect(kept()).toBe(next);
    // (and a held one after it waits its second again)
    const last = move(1000);
    await vi.advanceTimersByTimeAsync(999);
    expect(kept()).toBe(next);
    await vi.advanceTimersByTimeAsync(1);
    expect(kept()).toBe(last);
  });
});

/** The song as the host has it after a save of `song` (a revision on, saved a moment later). */
const asSaved = (song: Project, revision: number): Project => ({
  ...structuredClone(song),
  revision,
  modified: '2030-01-01T00:00:00.000Z',
});

/** A reload: a new page's keeper, on the same database. */
const reload = (shelf: Shelf, made = '') => new Keeper(shelf, { made, delay: 0 });

describe('changes not saved yet', () => {
  it('are kept with the revision they were made on, the song and its history', () => {
    const { state } = edited(4);
    const u = toKeepUnsaved({ ...state, saveState: 'dirty' }, 'abc', 42);
    expect(u).toEqual({
      project: state.project?.id,
      base: 4,
      song: state.project,
      undo: state.undo,
      redo: [],
      kept: 42,
      made: 'abc',
    });
    for (const saveState of ['dirty', 'saving', 'offline', 'conflict', 'error'] as const)
      expect(toKeepUnsaved({ ...state, saveState }, '')).not.toBeNull();
    expect(toKeepUnsaved(state, '')).toBeNull();
  });

  it('a reload opens the song with them, on the revision they were made on, Undo and all', async () => {
    const shelf = new MemoryShelf();
    const { state, songs } = edited(4);
    const keeper = new Keeper(shelf, { delay: 0 });
    keeper.changed({ ...state, saveState: 'dirty' });
    await keeper.flush();
    // the host still has the song from before them
    const back = await reload(shelf).open({ ...(songs[0] as Project), revision: 4 });
    expect(back?.kind).toBe('unsaved');
    if (back?.kind !== 'unsaved') return;
    expect(back.song).toEqual(state.project);
    expect(back.base).toBe(4);
    expect(back.undo.map((s) => s.label)).toEqual(['Title One', 'Title Two', 'Title Three']);
    expect(travel(back, back.song, -3)?.project).toEqual(songs[0]);
  });

  it('kept once while they’re the same (dirty, saving, the host away)', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited();
    for (const saveState of ['dirty', 'saving', 'offline'] as const) {
      keeper.changed({ ...state, saveState });
      await keeper.flush();
    }
    expect(shelf.unsavedPuts).toBe(1);
  });

  it('once saved, the history is kept and they go, in the same write', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited(4);
    keeper.changed({ ...state, saveState: 'dirty' });
    await keeper.flush();
    keeper.changed({ ...state, serverRevision: 5 });
    await keeper.flush();
    expect(shelf.unsavedItems.size).toBe(0);
    expect(shelf.items.get(state.project?.id as string)?.revision).toBe(5);
  });

  it('their save got to the host before the page went: they go, and the history comes back', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited(4);
    keeper.changed({ ...state, saveState: 'saving' });
    await keeper.flush();
    const back = await reload(shelf).open(asSaved(state.project as Project, 5));
    expect(back?.kind).toBe('history');
    expect(historyOf(back)?.undo).toHaveLength(3);
    expect(shelf.unsavedItems.size).toBe(0);
  });

  it('the song changed somewhere else since: they come back on their own revision (the save asks which to keep)', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited(4);
    keeper.changed({ ...state, saveState: 'offline' });
    await keeper.flush();
    const elsewhere = { ...titled(state.project as Project, 'Elsewhere'), revision: 6 };
    const back = await reload(shelf).open(elsewhere);
    expect(back?.kind).toBe('unsaved');
    if (back?.kind === 'unsaved') expect([back.song.title, back.base]).toEqual(['Three', 4]);
  });

  it('the other version chosen: they go, and don’t come back', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 60_000 });
    const { state } = edited(4);
    keeper.changed({ ...state, saveState: 'dirty' });
    await keeper.flush();
    // a newer change still waiting to be written goes with them
    keeper.changed({ ...state, project: titled(state.project as Project, 'Four'), saveState: 'conflict' });
    const theirs = { ...titled(state.project as Project, 'Theirs'), revision: 6 };
    expect(await keeper.open(theirs, { discard: true })).toBeNull();
    expect(shelf.unsavedItems.size).toBe(0);
    expect(await reload(shelf).open(theirs)).toBeNull();
  });

  it('a song opening keeps its kept changes, though its state is saved and empty till they’re read', async () => {
    const shelf = new MemoryShelf();
    const { state, songs } = edited(4);
    const before = new Keeper(shelf, { delay: 0 });
    before.changed({ ...state, saveState: 'dirty' });
    await before.flush();
    const keeper = reload(shelf);
    const host = { ...(songs[0] as Project), revision: 4 };
    const opening = keeper.open(host);
    // (the studio's state changes to the song as the host has it, with no history, as it opens)
    keeper.changed({ project: host, serverRevision: 4, saveState: 'saved', undo: [], redo: [] });
    expect((await opening)?.kind).toBe('unsaved');
    await keeper.flush();
    expect(shelf.unsavedItems.size).toBe(1);
  });

  it('kept by other code for songs: the song comes back as this code reads it, without its history', async () => {
    const shelf = new MemoryShelf();
    const { state, songs } = edited(4);
    const before = new Keeper(shelf, { made: 'abc', delay: 0 });
    before.changed({ ...state, saveState: 'dirty' });
    await before.flush();
    const back = await reload(shelf, 'def').open({ ...(songs[0] as Project), revision: 4 });
    expect(back?.kind).toBe('unsaved');
    if (back?.kind !== 'unsaved') return;
    expect(back.song.title).toBe('Three');
    expect([back.undo, back.redo]).toEqual([[], []]);
    // saved with no history to keep, they go
    const keeper = reload(shelf, 'def');
    await keeper.open({ ...(songs[0] as Project), revision: 4 });
    keeper.changed({ project: back.song, serverRevision: 5, saveState: 'saved', undo: [], redo: [] });
    await keeper.flush();
    expect(shelf.unsavedItems.size).toBe(0);
  });

  it('several songs’ changes waiting are all kept (another song opened before the write)', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 60_000 });
    const { state } = edited();
    keeper.changed({ ...state, saveState: 'dirty' });
    keeper.changed({ ...state, project: { ...(state.project as Project), id: 'prj_other' }, saveState: 'dirty' });
    await keeper.flush();
    expect([...shelf.unsavedItems.keys()].sort()).toEqual([state.project?.id, 'prj_other'].sort());
  });

  it('are never let go to make room for histories', async () => {
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited();
    keeper.changed({ ...state, project: { ...(state.project as Project), id: 'prj_unsaved' }, saveState: 'offline' });
    for (let i = 0; i < KEEP_SONGS + 2; i++) {
      keeper.changed({ ...state, project: { ...(state.project as Project), id: `prj_${i}` } });
      await keeper.flush();
    }
    expect(shelf.unsavedItems.has('prj_unsaved')).toBe(true);
  });

  it('a song is the same but for its revision and when it was saved', () => {
    const { state } = edited();
    const song = state.project as Project;
    expect(sameSong(song, asSaved(song, 9))).toBe(true);
    expect(sameSong(song, titled(song, 'Other'))).toBe(false);
  });
});

describe("the browser's database", () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is told each write is whole as soon as it’s asked for, so one made as the page goes is kept', async () => {
    // (as a browser answers: later, and never once the page is gone)
    let asked: string[] = [];
    const store = new Proxy({}, { get: (_, what) => () => asked.push(String(what)) && { result: undefined } });
    const transaction = () => {
      const tx = { objectStore: () => store, commit: () => asked.push('commit'), oncomplete: () => {} };
      setTimeout(() => tx.oncomplete());
      return tx;
    };
    const open = () => {
      const req = { result: { transaction }, onsuccess: () => {} };
      setTimeout(() => req.onsuccess());
      return req;
    };
    vi.stubGlobal('indexedDB', { open });
    const shelf = browserShelf() as Shelf;
    const does = async (what: Promise<unknown>) => {
      await what;
      const was = asked;
      asked = [];
      return was;
    };
    expect(await does(shelf.keepUnsaved({ project: 'prj_a' } as Unsaved))).toEqual(['put', 'commit']);
    expect(await does(shelf.put({ project: 'prj_a' } as Kept))).toEqual(['delete', 'put', 'commit']);
    expect(await does(shelf.dropUnsaved('prj_a'))).toEqual(['delete', 'commit']);
    expect(await does(shelf.delete('prj_a'))).toEqual(['delete', 'commit']);
    expect(await does(shelf.unsaved('prj_a'))).toEqual(['get']);
  });
});

describe('what a long history costs to keep', () => {
  it('about one song and what its steps changed, not a song a step', () => {
    // 16 tracks of 500 notes each, then 300 edits of one track's name
    let song = newProject('Big');
    for (let t = 0; t < 16; t++) {
      const notes = Array.from({ length: 500 }, (_, i) => ({ t: i * 120, d: 96, p: 60 + (i % 12), v: 100 }));
      const track = {
        ...newTrack(`Track ${t}`, { type: 'synth', preset: 'Soft Keys' }),
        regions: [{ ...newRegion(0, 500 * 120), notes }],
      };
      song = applyOps(song, [{ op: 'addTrack', track }]);
    }
    let h: History = { undo: [], redo: [] };
    const track = song.tracks[0]?.id as string;
    for (let i = 0; i < 300; i++) {
      h = push(h, { project: song, label: 'Rename', at: i });
      song = applyOps(song, [{ op: 'updateTrack', track, patch: { name: `Name ${i}` } }]);
    }
    // v8's serializer stores a shared object once, as the browser's database does
    const one = serialize(song).length;
    const all = serialize({ undo: h.undo, redo: h.redo }).length;
    expect(all).toBeLessThan(one * 2);
    // without the sharing it would be 300 songs
    expect(JSON.stringify(h.undo).length).toBeGreaterThan(one * 100);
  });
});
