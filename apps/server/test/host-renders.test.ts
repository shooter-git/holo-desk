/**
 * Frozen tracks' renders on the host: kept while their song names them, deleted 30 days after it stops
 * (frozen again, unfrozen, the track gone); a song's other files never.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProject, type Project } from '@holo/session';
import { afterAll, describe, expect, it } from 'vitest';
import { noteRender, RENDER_KEPT_MS, sweepRenders } from '../src/host-renders.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'holo-renders-'));
  made.push(dataDir);
  const dir = join(dataDir, 'audio', 'prj_r');
  mkdirSync(dir, { recursive: true });
  for (const id of ['aud_old', 'aud_new', 'aud_take']) writeFileSync(join(dir, `${id}.wav`), 'RIFF');
  const song: Project = { ...newProject('Renders'), id: 'prj_r' };
  song.files = [
    { id: 'aud_new', name: 'Pad (frozen).wav', seconds: 4, rate: 48000, channels: 2 },
    { id: 'aud_take', name: 'take.wav', seconds: 4, rate: 48000, channels: 1 },
  ];
  noteRender(dataDir, 'prj_r', 'aud_old');
  noteRender(dataDir, 'prj_r', 'aud_new');
  const has = (id: string) => existsSync(join(dir, `${id}.wav`));
  return { dataDir, dir, song, has };
}

describe('frozen tracks’ renders on the host', () => {
  it('deletes one its song let go of 30 days ago, and keeps the rest', () => {
    const { dataDir, dir, song, has } = setup();
    const t0 = 1_000_000;
    // the first look marks the render the song no longer names
    expect(sweepRenders(dataDir, () => song, t0)).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, '.renders.json'), 'utf8'))).toEqual({
      aud_old: { unused: t0 },
      aud_new: {},
    });
    // a day on, still there (Undo finds it)
    expect(sweepRenders(dataDir, () => song, t0 + 24 * 3600 * 1000)).toBe(0);
    expect(has('aud_old')).toBe(true);
    // 30 days on: gone; the song's render and its recording stay
    expect(sweepRenders(dataDir, () => song, t0 + RENDER_KEPT_MS)).toBe(1);
    expect([has('aud_old'), has('aud_new'), has('aud_take')]).toEqual([false, true, true]);
    expect(JSON.parse(readFileSync(join(dir, '.renders.json'), 'utf8'))).toEqual({ aud_new: {} });
  });

  it('keeps one its song names again (an Undo), its 30 days starting over', () => {
    const { dataDir, song, has } = setup();
    const t0 = 1_000_000;
    sweepRenders(dataDir, () => song, t0);
    const undone = {
      ...song,
      files: [
        ...(song.files ?? []),
        { id: 'aud_old', name: 'Pad (frozen).wav', seconds: 4, rate: 48000, channels: 2 as const },
      ],
    };
    sweepRenders(dataDir, () => undone, t0 + 3 * 24 * 3600 * 1000);
    // let go again: 30 days from then, not from the first time
    sweepRenders(dataDir, () => song, t0 + 4 * 24 * 3600 * 1000);
    expect(sweepRenders(dataDir, () => song, t0 + RENDER_KEPT_MS + 24 * 3600 * 1000)).toBe(0);
    expect(has('aud_old')).toBe(true);
    expect(sweepRenders(dataDir, () => song, t0 + 4 * 24 * 3600 * 1000 + RENDER_KEPT_MS)).toBe(1);
  });

  it('leaves a song the host no longer has as it is', () => {
    const { dataDir, has } = setup();
    expect(sweepRenders(dataDir, () => null, 0)).toBe(0);
    expect(sweepRenders(dataDir, () => null, RENDER_KEPT_MS * 2)).toBe(0);
    expect(has('aud_old')).toBe(true);
  });
});
