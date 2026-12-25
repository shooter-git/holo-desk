/**
 * A save is one write to the disk: the song, the packs it names, its length and its place in the history
 * all kept, or none of them, whatever goes wrong; and a copy of the database made meanwhile is whole.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newProject, type Project } from '@holo/session';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/db.ts';

const open: { store: Store; dir: string }[] = [];
afterEach(() => {
  for (const { store, dir } of open.splice(0)) {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
function library() {
  const dir = mkdtempSync(join(tmpdir(), 'holo-store-saves-'));
  const store = new Store(dir);
  open.push({ store, dir });
  const song = store.save({ ...newProject('One'), id: 'prj_one' }, null, 'studio') as Project;
  return { store, dir, song };
}
/** Everything kept of the songs. */
const kept = (store: Store) =>
  ['projects', 'song_packs', 'song_stats', 'revisions'].map((t) => store.database.prepare(`SELECT * FROM ${t}`).all());

describe('a save', () => {
  it.each(['song_packs', 'song_stats', 'revisions'])(
    'keeps nothing when writing %s fails, says why, and the next one goes on from the same revision',
    (table) => {
      const { store, song } = library();
      const before = kept(store);
      store.database.exec(
        `CREATE TRIGGER refuse BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'not today'); END`,
      );
      // (another's save: a place in the history too)
      const save = () => store.save({ ...song, title: 'Two' }, song.revision, 'Agent');
      expect(save).toThrow('not today');
      expect(store.database.isTransaction).toBe(false);
      expect(kept(store)).toEqual(before);
      store.database.exec('DROP TRIGGER refuse');
      expect(save()).toMatchObject({ title: 'Two', revision: song.revision + 1 });
      expect(store.history('prj_one').map((h) => h.revision)).toEqual([song.revision + 1, song.revision]);
    },
  );

  it('refused over a newer one, writes nothing and leaves the database to others', () => {
    const { store, dir, song } = library();
    const before = kept(store);
    expect(store.save({ ...song, title: 'Two' }, song.revision + 5, 'studio')).toBeNull();
    expect(store.database.isTransaction).toBe(false);
    expect(kept(store)).toEqual(before);
    const other = new DatabaseSync(join(dir, 'holo.db'));
    other.exec("INSERT INTO settings (key, value) VALUES ('a', 'b')");
    other.close();
    expect(store.setting('a')).toBe('b');
  });

  it('on a full disk says so, and is as before once there’s room', () => {
    const { store, song } = library();
    const before = kept(store);
    const { page_count: pages } = store.database.prepare('PRAGMA page_count').get() as { page_count: number };
    store.database.exec(`PRAGMA max_page_count = ${pages}`);
    const save = () => store.save({ ...song, title: 'x'.repeat(100_000) }, song.revision, 'Agent');
    expect(save).toThrow('database or disk is full');
    expect(store.database.isTransaction).toBe(false);
    expect(kept(store)).toEqual(before);
    store.database.exec(`PRAGMA max_page_count = ${pages + 1000}`);
    expect(save()?.revision).toBe(song.revision + 1);
  });

  it('is part of what’s being written already, where there is any', () => {
    const { store, song } = library();
    const before = kept(store);
    store.database.exec('BEGIN');
    expect(store.save({ ...song, title: 'Two' }, song.revision, 'Agent')?.revision).toBe(song.revision + 1);
    expect(store.snapshotNow('prj_one', 'Agent')).toBe(song.revision + 1);
    expect(store.database.isTransaction).toBe(true);
    store.database.exec('ROLLBACK');
    expect(kept(store)).toEqual(before);
  });

  it('while the database is being copied: both are done, and the copy is whole', async () => {
    const { store, dir, song } = library();
    let now = song;
    for (let i = 0; i < 10; i++) {
      const file = join(dir, `copy-${i}.db`);
      // (the copy's first step comes as the save is made)
      const copying = store.backup(file);
      now = store.save({ ...now, title: `Take ${i}` }, now.revision, `a${i}`) as Project;
      await copying;
      const copy = new DatabaseSync(file, { readOnly: true });
      expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      // (from before the save, or after it)
      const { revision } = copy.prepare('SELECT revision FROM projects').get() as { revision: number };
      expect([now.revision - 1, now.revision]).toContain(revision);
      copy.close();
    }
    // (and saves after it are one write again)
    store.database.exec("CREATE TRIGGER refuse BEFORE INSERT ON song_packs BEGIN SELECT RAISE(ABORT, 'no'); END");
    expect(() => store.save({ ...now, title: 'Two' }, now.revision, 'studio')).toThrow('no');
    expect(store.row('prj_one')?.revision).toBe(now.revision);
  });
});
