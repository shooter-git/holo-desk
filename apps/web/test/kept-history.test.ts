import { serialize } from 'node:v8';
import { applyOps, newProject, newRegion, newTrack, type Project } from '@holo/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type History, push, pushOrMergeJob, travel } from '../src/app/history.ts';
import {
  browserShelf,
  type IdbShelf,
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
  it('a saved song’s, with the revision it leads up to', () => {
    const { state } = edited(7);
    expect(toKeep(state, 'abc', 42)).toEqual({
      project: state.project?.id,
      revision: 7,
      undo: state.undo,
      redo: [],
      kept: 42,
      made: 'abc',
    });
  });

  it('none while the song isn’t saved as it is, or has no history', () => {
    const { state } = edited();
    for (const saveState of ['dirty', 'saving', 'offline', 'conflict', 'error'] as const)
      expect(toKeep({ ...state, saveState }, '')).toBeNull();
    expect(toKeep({ ...state, undo: [], redo: [] }, '')).toBeNull();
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

// ---- gesture-aware debouncing, list caching, batch dropMany, single-tx readBoth ----

class TrackedShelf extends MemoryShelf {
  lists = 0;
  readBothCalls = 0;
  dropManyCalls: string[][] = [];
  gets = 0;
  unsavedReads = 0;

  override async get(project: string) {
    this.gets++;
    return super.get(project);
  }
  override async unsaved(project: string) {
    this.unsavedReads++;
    return super.unsaved(project);
  }
  override async list() {
    this.lists++;
    return super.list();
  }
  async readBoth(project: string): Promise<{ unsaved: Unsaved | null; kept: Kept | null }> {
    if (this.fail) throw new Error('refused');
    this.readBothCalls++;
    const u = this.unsavedItems.get(project);
    const k = this.items.get(project);
    return {
      unsaved: u ? structuredClone(u) : null,
      kept: k ? structuredClone(k) : null,
    };
  }
  async dropMany(projects: string[]): Promise<void> {
    this.dropManyCalls.push([...projects]);
    for (const p of projects) this.items.delete(p);
  }
}

describe('gesture-aware debouncing & keeper optimizations', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces rapid edits so only the latest state is written once after quiet delay', async () => {
    vi.useFakeTimers();
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 250 });
    const base = { ...newProject('Song'), revision: 1 };
    let song = base;
    let h: History = { undo: [], redo: [] };

    for (let i = 0; i < 5; i++) {
      h = push(h, { project: song, label: `Edit ${i}`, at: i });
      song = titled(song, `Title ${i}`);
      keeper.changed({ project: song, serverRevision: 1, saveState: 'dirty', ...h });
      await vi.advanceTimersByTimeAsync(100);
    }
    // 100ms after the 5th edit, still inside the 250ms debounce window: zero writes so far
    expect(shelf.unsavedPuts).toBe(0);

    await vi.advanceTimersByTimeAsync(150);
    expect(shelf.unsavedPuts).toBe(1);
    expect(shelf.unsavedItems.get(song.id)?.song.title).toBe('Title 4');
    expect(shelf.unsavedItems.get(song.id)?.undo).toHaveLength(5);
  });

  it('setGesturing(true) pauses pending and new writes mid-drag; setGesturing(false) resumes debounced write', async () => {
    vi.useFakeTimers();
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 250 });
    const base = { ...newProject('Song'), revision: 1 };
    let song = base;
    let h: History = { undo: [], redo: [] };

    // Edit right before a drag starts a debounce timer
    h = push(h, { project: song, label: 'Before drag', at: 1 });
    song = titled(song, 'Before');
    keeper.changed({ project: song, serverRevision: 1, saveState: 'dirty', ...h });
    await vi.advanceTimersByTimeAsync(100);

    // Drag begins: cancels pre-drag timer and suppresses all mid-drag writes
    keeper.setGesturing(true);
    for (let i = 0; i < 10; i++) {
      song = titled(song, `Drag ${i}`);
      keeper.changed({ project: song, serverRevision: 1, saveState: 'dirty', ...h });
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(shelf.unsavedPuts).toBe(0);

    // Drag ends: schedules debounced write
    keeper.setGesturing(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(shelf.unsavedPuts).toBe(0);
    await vi.advanceTimersByTimeAsync(50);
    expect(shelf.unsavedPuts).toBe(1);
    expect(shelf.unsavedItems.get(song.id)?.song.title).toBe('Drag 9');
  });

  it('flushNow() always writes immediately even while gesturing (crash-safety)', async () => {
    vi.useFakeTimers();
    const shelf = new MemoryShelf();
    const keeper = new Keeper(shelf, { delay: 250 });
    const { state } = edited(2);

    keeper.setGesturing(true);
    keeper.changed({ ...state, saveState: 'dirty' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shelf.unsavedPuts).toBe(0);

    // pagehide / visibilitychange: hidden / song switch
    await keeper.flushNow();
    expect(shelf.unsavedPuts).toBe(1);
    expect(shelf.unsavedItems.get(state.project?.id as string)?.song.title).toBe('Three');
  });

  it('caches knownKept to avoid shelf.list() on repeated saves and uses batch dropMany() on overflow', async () => {
    const shelf = new TrackedShelf();
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited(1);
    const baseSong = state.project as Project;

    // Repeated saves of the same song only call list() once
    for (let rev = 1; rev <= 5; rev++) {
      keeper.changed({ ...state, serverRevision: rev });
      await keeper.flush();
    }
    expect(shelf.puts).toBe(5);
    expect(shelf.lists).toBe(1);

    // Seed KEEP_SONGS + 2 extra songs directly to trigger multi-item overflow on next new song save
    for (let i = 0; i < KEEP_SONGS + 2; i++) {
      const id = `prj_seed_${i}`;
      shelf.items.set(id, {
        project: id,
        revision: 1,
        undo: state.undo,
        redo: [],
        kept: i + 1,
        made: '',
      });
    }
    keeper.changed({ ...state, project: { ...baseSong, id: 'prj_trigger' }, serverRevision: 2 });
    await keeper.flush();

    expect(shelf.dropManyCalls).toHaveLength(1);
    expect(shelf.dropManyCalls[0]?.length).toBeGreaterThanOrEqual(3);
    expect(shelf.items.size).toBe(KEEP_SONGS);
    expect(shelf.items.has('prj_trigger')).toBe(true);
  });

  it('uses single-transaction readBoth() when supported by the shelf', async () => {
    const shelf = new TrackedShelf();
    const { state } = edited(3);
    const writer = new Keeper(shelf, { delay: 0 });
    writer.changed(state);
    await writer.flush();

    const reader = new Keeper(shelf, { delay: 0 });
    const restored = await reader.open(structuredClone(state.project as Project));
    expect(restored?.kind).toBe('history');
    expect(shelf.readBothCalls).toBe(1);
    expect(shelf.gets).toBe(0);
    expect(shelf.unsavedReads).toBe(0);
  });
});

// ---- IndexedDB incremental step storage (IdbShelf / browserShelf) ----

/**
 * Faithful in-memory IndexedDB fake supporting schema upgrades (v2 -> v3), compound keyPaths
 * (`['project', 'id']`), secondary indexes (`kept`, `byProject`), `getAll`, `openKeyCursor`,
 * `structuredClone` on writes, and transaction / store-put telemetry.
 */
class FakeIdb {
  version = 0;
  readonly stores = new Map<
    string,
    {
      keyPath: string | string[];
      indexes: Map<string, string>;
      rows: Map<string, { pk: IDBValidKey; value: unknown }>;
    }
  >();
  readonly putCounts = new Map<string, number>();
  readonly transactions: { stores: string[]; mode: IDBTransactionMode }[] = [];

  private encodeKey(key: IDBValidKey): string {
    return JSON.stringify(key);
  }

  private extractKey(value: Record<string, unknown>, keyPath: string | string[]): IDBValidKey {
    if (Array.isArray(keyPath)) return keyPath.map((k) => value[k] as IDBValidKey);
    return value[keyPath] as IDBValidKey;
  }

  private createStore(name: string, opts?: IDBObjectStoreParameters) {
    const keyPath = (opts?.keyPath ?? 'id') as string | string[];
    const meta = {
      keyPath,
      indexes: new Map<string, string>(),
      rows: new Map<string, { pk: IDBValidKey; value: unknown }>(),
    };
    this.stores.set(name, meta);
    return {
      createIndex(indexName: string, indexKeyPath: string) {
        meta.indexes.set(indexName, indexKeyPath);
        return {} as IDBIndex;
      },
    } as unknown as IDBObjectStore;
  }

  private makeDb(): IDBDatabase {
    const self = this;
    const db = {
      get objectStoreNames() {
        const names = [...self.stores.keys()];
        return {
          contains: (name: string) => self.stores.has(name),
          length: names.length,
        } as unknown as DOMStringList;
      },
      createObjectStore: (name: string, opts?: IDBObjectStoreParameters) => self.createStore(name, opts),
      close: () => undefined,
      onversionchange: null as ((ev: Event) => void) | null,
      transaction(storeNames: string | string[], mode: IDBTransactionMode = 'readonly') {
        const list = Array.isArray(storeNames) ? [...storeNames] : [storeNames];
        self.transactions.push({ stores: list, mode });
        let pending = 0;
        let completed = false;
        const tx = {
          error: null as DOMException | null,
          oncomplete: null as (() => void) | null,
          onabort: null as (() => void) | null,
          onerror: null as (() => void) | null,
          objectStore(name: string) {
            const meta = self.stores.get(name);
            if (!meta) throw new Error(`Missing store: ${name}`);
            const makeReq = <T>(exec: () => T): IDBRequest<T> => {
              pending++;
              const req = {
                result: undefined as unknown as T,
                error: null as DOMException | null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              };
              queueMicrotask(() => {
                try {
                  req.result = exec();
                  req.onsuccess?.();
                } catch (err) {
                  req.error = err as DOMException;
                  tx.error = err as DOMException;
                  req.onerror?.();
                  tx.onerror?.();
                } finally {
                  pending--;
                  if (pending === 0 && !completed) {
                    completed = true;
                    queueMicrotask(() => {
                      if (pending === 0) tx.oncomplete?.();
                    });
                  }
                }
              });
              return req as unknown as IDBRequest<T>;
            };

            const makeCursorReq = (
              entries: { key: IDBValidKey; primaryKey: IDBValidKey }[],
            ): IDBRequest<IDBCursor | null> => {
              let idx = 0;
              pending++;
              const req = {
                result: null as IDBCursor | null,
                error: null as DOMException | null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              };
              const step = () => {
                queueMicrotask(() => {
                  if (idx < entries.length) {
                    const entry = entries[idx++] as { key: IDBValidKey; primaryKey: IDBValidKey };
                    req.result = {
                      key: entry.key,
                      primaryKey: entry.primaryKey,
                      continue: () => step(),
                    } as unknown as IDBCursor;
                    req.onsuccess?.();
                  } else {
                    req.result = null;
                    req.onsuccess?.();
                    pending--;
                    if (pending === 0 && !completed) {
                      completed = true;
                      queueMicrotask(() => {
                        if (pending === 0) tx.oncomplete?.();
                      });
                    }
                  }
                });
              };
              step();
              return req as unknown as IDBRequest<IDBCursor | null>;
            };

            return {
              get: (key: IDBValidKey) =>
                makeReq(() => {
                  const row = meta.rows.get(self.encodeKey(key));
                  return row ? structuredClone(row.value) : undefined;
                }),
              put: (value: unknown) => {
                if (mode !== 'readwrite') throw new Error('Readonly transaction');
                const cloned = structuredClone(value) as Record<string, unknown>;
                const pk = self.extractKey(cloned, meta.keyPath);
                self.putCounts.set(name, (self.putCounts.get(name) ?? 0) + 1);
                return makeReq(() => {
                  meta.rows.set(self.encodeKey(pk), { pk, value: cloned });
                  return pk;
                });
              },
              delete: (key: IDBValidKey) => {
                if (mode !== 'readwrite') throw new Error('Readonly transaction');
                return makeReq(() => {
                  meta.rows.delete(self.encodeKey(key));
                  return undefined;
                });
              },
              clear: () => {
                if (mode !== 'readwrite') throw new Error('Readonly transaction');
                return makeReq(() => {
                  meta.rows.clear();
                  return undefined;
                });
              },
              index: (indexName: string) => {
                const indexKeyPath = meta.indexes.get(indexName);
                if (!indexKeyPath) throw new Error(`Missing index: ${indexName}`);
                const matching = (query?: IDBValidKey) => {
                  const list: { key: IDBValidKey; primaryKey: IDBValidKey; value: unknown }[] = [];
                  for (const row of meta.rows.values()) {
                    const key = (row.value as Record<string, unknown>)[indexKeyPath] as IDBValidKey;
                    if (query === undefined || self.encodeKey(key) === self.encodeKey(query)) {
                      list.push({ key, primaryKey: row.pk, value: row.value });
                    }
                  }
                  list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
                  return list;
                };
                return {
                  getAll: (query?: IDBValidKey) => makeReq(() => matching(query).map((e) => structuredClone(e.value))),
                  openKeyCursor: (query?: IDBValidKey) =>
                    makeCursorReq(matching(query).map(({ key, primaryKey }) => ({ key, primaryKey }))),
                } as unknown as IDBIndex;
              },
            } as unknown as IDBObjectStore;
          },
        };
        return tx as unknown as IDBTransaction;
      },
    };
    return db as unknown as IDBDatabase;
  }

  asFactory(): IDBFactory {
    const self = this;
    return {
      open(_name: string, version?: number) {
        const db = self.makeDb();
        const req = {
          result: db,
          error: null as DOMException | null,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        };
        queueMicrotask(() => {
          const target = version ?? (self.version || 1);
          if (target > self.version) {
            self.version = target;
            req.onupgradeneeded?.();
          }
          req.onsuccess?.();
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;
  }
}

describe('IdbShelf incremental step storage', () => {
  it('stores only newly added steps incrementally and reuses step IDs across reload', async () => {
    const idb = new FakeIdb();
    const shelf = browserShelf(idb.asFactory()) as IdbShelf;

    const first = { ...newProject('Song'), revision: 1 };
    let song = first;
    let h: History = { undo: [], redo: [] };
    for (let i = 0; i < 5; i++) {
      h = push(h, { project: song, label: `Step ${i}`, at: 100 + i });
      song = titled(song, `S${i}`);
    }

    // Initial save writes 5 step rows + lightweight songs record with undoRefs
    await shelf.put({ project: song.id, revision: 1, undo: h.undo, redo: h.redo, kept: 10, made: 'm1' });
    expect(idb.putCounts.get('steps')).toBe(5);
    const rawSong = idb.stores.get('songs')?.rows.get(JSON.stringify(song.id))?.value as Record<string, unknown>;
    expect(Array.isArray(rawSong.undoRefs)).toBe(true);
    expect(rawSong.undo).toBeUndefined();

    // Add 1 more step and save: ONLY 1 step row is written!
    h = push(h, { project: song, label: 'Step 5', at: 105 });
    song = titled(song, 'S5');
    await shelf.put({ project: song.id, revision: 2, undo: h.undo, redo: h.redo, kept: 20, made: 'm1' });
    expect(idb.putCounts.get('steps')).toBe(6);

    // Reload with a brand new shelf instance: single readonly transaction reads both stores + steps
    const reloaded = browserShelf(idb.asFactory()) as IdbShelf;
    idb.transactions.length = 0;
    const both = await reloaded.readBoth(song.id);
    expect(idb.transactions).toEqual([{ stores: ['unsaved', 'songs', 'steps'], mode: 'readonly' }]);
    expect(both.unsaved).toBeNull();
    expect(both.kept?.undo.map((s) => s.label)).toEqual(['Step 0', 'Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5']);

    // Edit once on the restored history: ONLY 1 new step is written (none of the 6 restored steps are re-cloned!)
    const restoredHistory: History = { undo: both.kept?.undo ?? [], redo: both.kept?.redo ?? [] };
    const nextH = push(restoredHistory, { project: song, label: 'Step 6', at: 106 });
    const nextSong = titled(song, 'S6');
    await reloaded.keepUnsaved({
      project: nextSong.id,
      base: 2,
      song: nextSong,
      undo: nextH.undo,
      redo: nextH.redo,
      kept: 30,
      made: 'm1',
    });
    expect(idb.putCounts.get('steps')).toBe(7);
  });

  it('upgrades from v2, reads legacy inline records losslessly, and migrates them on next write', async () => {
    const idb = new FakeIdb();
    // Simulate an existing v2 database with inline `undo`/`redo` arrays
    await new Promise<void>((resolve) => {
      const req = idb.asFactory().open('holo-undo', 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        const songs = db.createObjectStore('songs', { keyPath: 'project' });
        songs.createIndex('kept', 'kept');
        db.createObjectStore('unsaved', { keyPath: 'project' });
      };
      req.onsuccess = () => resolve();
    });

    const { state } = edited(3);
    const project = state.project as Project;
    const legacyKept: Kept = {
      project: project.id,
      revision: 3,
      undo: state.undo,
      redo: [],
      kept: 100,
      made: 'v2',
    };
    const legacyUnsaved: Unsaved = {
      project: 'prj_legacy_unsaved',
      base: 2,
      song: { ...project, id: 'prj_legacy_unsaved' },
      undo: state.undo,
      redo: [],
      kept: 101,
      made: 'v2',
    };
    idb.stores
      .get('songs')
      ?.rows.set(JSON.stringify(legacyKept.project), { pk: legacyKept.project, value: legacyKept });
    idb.stores
      .get('unsaved')
      ?.rows.set(JSON.stringify(legacyUnsaved.project), { pk: legacyUnsaved.project, value: legacyUnsaved });

    // Opening via v3 browserShelf upgrades schema and reads both legacy records
    const shelf = browserShelf(idb.asFactory()) as IdbShelf;
    const readKept = await shelf.readBoth(project.id);
    expect(idb.version).toBe(3);
    expect(idb.stores.has('steps')).toBe(true);
    expect(readKept.kept?.undo.map((s) => s.label)).toEqual(['Title One', 'Title Two', 'Title Three']);

    const readUnsaved = await shelf.readBoth('prj_legacy_unsaved');
    expect(readUnsaved.unsaved?.undo.map((s) => s.label)).toEqual(['Title One', 'Title Two', 'Title Three']);

    // Next write migrates the legacy steps into the `steps` store
    const extra = push({ undo: readKept.kept?.undo ?? [], redo: [] }, { project, label: 'Title Four', at: 1003 });
    await shelf.put({ project: project.id, revision: 4, undo: extra.undo, redo: extra.redo, kept: 200, made: 'v2' });
    expect(idb.stores.get('steps')?.rows.size).toBe(4);
    const upgraded = idb.stores.get('songs')?.rows.get(JSON.stringify(project.id))?.value as Record<string, unknown>;
    expect(Array.isArray(upgraded.undoRefs)).toBe(true);
    expect(upgraded.undo).toBeUndefined();
  });

  it('garbage-collects orphaned steps on overwrite, delete, dropUnsaved, dropMany, and clear', async () => {
    const idb = new FakeIdb();
    const shelf = browserShelf(idb.asFactory()) as IdbShelf;
    const { state } = edited(1);
    const p1 = state.project as Project;
    const p2 = { ...p1, id: 'prj_two' };

    // Save p1 (3 steps) and p2 (3 steps) => 6 step rows total
    await shelf.put({ project: p1.id, revision: 1, undo: state.undo, redo: [], kept: 1, made: '' });
    await shelf.put({ project: p2.id, revision: 1, undo: state.undo, redo: [], kept: 2, made: '' });
    expect(idb.stores.get('steps')?.rows.size).toBe(6);

    // Overwrite p1 with only the first step => 2 orphaned steps for p1 are deleted
    await shelf.put({ project: p1.id, revision: 2, undo: state.undo.slice(0, 1), redo: [], kept: 3, made: '' });
    expect(idb.stores.get('steps')?.rows.size).toBe(4);

    // Add unsaved on p1 with a 2nd step (shares step 0 with songs, adds step 1)
    await shelf.keepUnsaved({
      project: p1.id,
      base: 2,
      song: p1,
      undo: state.undo.slice(0, 2),
      redo: [],
      kept: 4,
      made: '',
    });
    expect(idb.stores.get('steps')?.rows.size).toBe(5);

    // dropUnsaved(p1): removes unsaved-only step 1, preserves step 0 still referenced by songs!
    await shelf.dropUnsaved(p1.id);
    expect(idb.stores.get('steps')?.rows.size).toBe(4);
    expect((await shelf.get(p1.id))?.undo).toHaveLength(1);

    // Now add unsaved on p1 again (with step 2 only), then delete(p1) (songs record goes):
    // step 0 (songs-only) is GC'd while step 2 (unsaved) is preserved!
    await shelf.keepUnsaved({
      project: p1.id,
      base: 2,
      song: p1,
      undo: state.undo.slice(2, 3),
      redo: [],
      kept: 5,
      made: '',
    });
    await shelf.delete(p1.id);
    expect(await shelf.get(p1.id)).toBeUndefined();
    expect((await shelf.unsaved(p1.id))?.undo.map((s) => s.label)).toEqual(['Title Three']);
    // 1 step for p1 (unsaved) + 3 steps for p2 (songs) = 4
    expect(idb.stores.get('steps')?.rows.size).toBe(4);

    // dropUnsaved(p1) now removes the last remaining step for p1 (both songs & unsaved gone)
    await shelf.dropUnsaved(p1.id);
    expect(idb.stores.get('steps')?.rows.size).toBe(3);

    // dropMany removes multiple projects + their steps in a single readwrite transaction
    const p3 = { ...p1, id: 'prj_three' };
    await shelf.put({ project: p3.id, revision: 1, undo: state.undo, redo: [], kept: 6, made: '' });
    expect(idb.stores.get('steps')?.rows.size).toBe(6);
    idb.transactions.length = 0;
    await shelf.dropMany([p2.id, p3.id]);
    expect(idb.transactions).toEqual([{ stores: ['songs', 'unsaved', 'steps'], mode: 'readwrite' }]);
    expect(idb.stores.get('steps')?.rows.size).toBe(0);

    // clear() empties all stores and resets persisted tracking so new writes still persist steps
    await shelf.put({ project: p1.id, revision: 1, undo: state.undo, redo: [], kept: 7, made: '' });
    expect(idb.stores.get('steps')?.rows.size).toBe(3);
    await shelf.clear();
    expect(idb.stores.get('songs')?.rows.size).toBe(0);
    expect(idb.stores.get('unsaved')?.rows.size).toBe(0);
    expect(idb.stores.get('steps')?.rows.size).toBe(0);
    await shelf.put({ project: p1.id, revision: 1, undo: state.undo, redo: [], kept: 8, made: '' });
    expect(idb.stores.get('steps')?.rows.size).toBe(3);
  });

  it('degrades safely if a referenced step row is missing (never corrupts history or loses unsaved song)', async () => {
    const idb = new FakeIdb();
    const shelf = browserShelf(idb.asFactory()) as IdbShelf;
    const { state } = edited(2);
    const project = state.project as Project;

    await shelf.put({ project: project.id, revision: 2, undo: state.undo, redo: [], kept: 1, made: '' });
    await shelf.keepUnsaved({
      project: 'prj_unsaved',
      base: 2,
      song: { ...project, id: 'prj_unsaved' },
      undo: state.undo,
      redo: [],
      kept: 2,
      made: '',
    });

    // Simulate missing step rows
    idb.stores.get('steps')?.rows.clear();

    const reloaded = browserShelf(idb.asFactory()) as IdbShelf;
    // Corrupt kept history safely returns null instead of sparse Step[]
    expect((await reloaded.readBoth(project.id)).kept).toBeNull();
    // Unsaved song edits are STILL preserved even if step rows were missing
    const u = (await reloaded.readBoth('prj_unsaved')).unsaved;
    expect(u?.song.title).toBe('Three');
    expect(u?.undo).toEqual([]);
    expect(u?.redo).toEqual([]);
  });

  it('end-to-end Keeper + IdbShelf: overflow eviction cleans up evicted projects’ steps', async () => {
    const idb = new FakeIdb();
    const shelf = browserShelf(idb.asFactory()) as IdbShelf;
    const keeper = new Keeper(shelf, { delay: 0 });
    const { state } = edited(1);
    const base = state.project as Project;

    for (let i = 0; i < KEEP_SONGS + 3; i++) {
      keeper.changed({ ...state, project: { ...base, id: `prj_${i}` } });
      await keeper.flush();
    }

    expect(idb.stores.get('songs')?.rows.size).toBe(KEEP_SONGS);
    // Exactly KEEP_SONGS * 3 steps remain — all 3 evicted projects' steps were GC'd
    expect(idb.stores.get('steps')?.rows.size).toBe(KEEP_SONGS * 3);
  });
});
