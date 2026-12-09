import { describe, expect, it } from 'vitest';
import {
  applyOps,
  COMMENT_MAX,
  describeChanges,
  describeProject,
  freezeKey,
  newProject,
  newRegion,
  PPQ,
  type Project,
  parseProject,
  type Track,
} from '../src/index.ts';

/** Keys, with a bar of notes. */
function song(): Project {
  const p = newProject('Comments');
  const keys = p.tracks[0];
  if (!keys) throw new Error('no track');
  keys.regions = [{ ...newRegion(0, PPQ * 4), notes: [{ t: 0, d: PPQ, p: 60, v: 100 }] }];
  return p;
}

const keysOf = (p: Project) => p.tracks[0] as Track;
const reread = (p: Project) => parseProject(JSON.parse(JSON.stringify(p)));
const WORDS = 'Recorded with an SM-57, 5 cm off the grille.\nThe room had high ceilings.';

describe('a track’s comments', () => {
  it('are kept in the song as written, line breaks and all', () => {
    const p = song();
    const said = applyOps(p, [{ op: 'updateTrack', track: keysOf(p).id, patch: { comment: WORDS } }]);
    expect(keysOf(said).comment).toBe(WORDS);
    expect(keysOf(reread(said)).comment).toBe(WORDS);
  });

  it('blank, are none: the song reads as if there never were any', () => {
    const p = song();
    const said = applyOps(p, [{ op: 'updateTrack', track: keysOf(p).id, patch: { comment: WORDS } }]);
    for (const blank of ['', '  \n ']) {
      const cleared = applyOps(said, [{ op: 'updateTrack', track: keysOf(p).id, patch: { comment: blank } }]);
      expect('comment' in keysOf(cleared)).toBe(false);
    }
    const raw = JSON.parse(JSON.stringify(p));
    raw.tracks[0].comment = '   ';
    expect('comment' in keysOf(parseProject(raw))).toBe(false);
    raw.tracks[0].comment = 42;
    expect('comment' in keysOf(parseProject(raw))).toBe(false);
  });

  it('are kept up to a page long', () => {
    const raw = JSON.parse(JSON.stringify(song()));
    raw.tracks[0].comment = 'x'.repeat(COMMENT_MAX + 50);
    expect(keysOf(parseProject(raw)).comment).toHaveLength(COMMENT_MAX);
  });

  it('are never heard: a frozen track stays frozen when they change', () => {
    const p = song();
    const before = freezeKey(p, keysOf(p).id);
    const said = applyOps(p, [{ op: 'updateTrack', track: keysOf(p).id, patch: { comment: WORDS } }]);
    expect(freezeKey(said, keysOf(p).id)).toBe(before);
  });

  it('are in the song summary, one line, and in the changes', () => {
    const p = song();
    const said = applyOps(p, [{ op: 'updateTrack', track: keysOf(p).id, patch: { comment: WORDS } }]);
    expect(describeProject(p)).not.toContain('comments:');
    expect(describeProject(said)).toContain(`     comments: ${JSON.stringify(WORDS)}`);
    expect(describeChanges(p, said)).toContain('Keys: comments edited');
    expect(describeChanges(said, p)).toContain('Keys: comments cleared');
  });
});

describe('the song’s comments', () => {
  it('are its notes, in the summary and the changes', () => {
    const p = song();
    const said = applyOps(p, [{ op: 'setProject', patch: { notes: 'Tracked live.\nStill to do: the bridge.' } }]);
    expect(reread(said).notes).toBe('Tracked live.\nStill to do: the bridge.');
    expect(describeProject(said)).toContain('  comments: "Tracked live.\\nStill to do: the bridge."');
    expect(describeChanges(p, said)).toContain('Song comments edited');
    expect(describeChanges(said, p)).toContain('Song comments cleared');
    // (spaces at the end alone change nothing anyone reads)
    const spaced = applyOps(said, [{ op: 'setProject', patch: { notes: `${said.notes}  ` } }]);
    expect(describeChanges(said, spaced)).not.toContain('Song comments edited');
  });
});
