/**
 * Frozen tracks' renders on the host (host-bounce.ts writes them, as songs' audio files): each kept while
 * its song names it, and deleted once it has gone unnamed for 30 days (frozen again to a new render,
 * unfrozen, its track deleted: the song lets go of it then, @holo/session ops.ts `letGoRender`). An Undo,
 * or a revision brought back, within those 30 days finds it still there (a studio's undo history is kept
 * on its device, and the device no longer keeps a render nothing plays); after it, the track plays live,
 * marked out of date, until it's frozen again.
 *
 * Which of a song's files are renders is kept beside them, in `data/audio/<song>/.renders.json`: only
 * those are ever deleted, never a recording or anything else the song had.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Project } from '@holo/session';
import { songAudioIds } from './song-file.ts';

/** How long a render the song no longer names is kept (ms). */
export const RENDER_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const INDEX = '.renders.json';

/** A song's renders, by file id: since when its song hasn't named it, if it hasn't. */
type RenderIndex = Record<string, { unused?: number }>;

const folder = (dataDir: string, project: string) => join(dataDir, 'audio', project.replace(/[^\w-]/g, ''));

function readIndex(dir: string): RenderIndex {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, INDEX), 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as RenderIndex) : {};
  } catch {
    return {};
  }
}

function writeIndex(dir: string, index: RenderIndex): void {
  if (!Object.keys(index).length) rmSync(join(dir, INDEX), { force: true });
  else writeFileSync(join(dir, INDEX), `${JSON.stringify(index)}\n`);
}

/** A render written for a song: one of its files the sweep may delete once the song lets go of it. */
export function noteRender(dataDir: string, project: string, file: string): void {
  const dir = folder(dataDir, project);
  if (!existsSync(dir)) return;
  const index = readIndex(dir);
  index[file] = {};
  writeIndex(dir, index);
}

/**
 * Every song's renders looked at: one its song names again is kept, one it has stopped naming is
 * marked from now, and one unnamed for `RENDER_KEPT_MS` is deleted. A song the host no longer has is
 * left as it is (its folder goes with it). How many were deleted.
 */
export function sweepRenders(dataDir: string, songOf: (id: string) => Project | null, now = Date.now()): number {
  const root = join(dataDir, 'audio');
  if (!existsSync(root)) return 0;
  let deleted = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    if (!existsSync(join(dir, INDEX))) continue;
    const song = songOf(entry.name);
    if (!song) continue;
    const named = new Set(songAudioIds(song));
    const index = readIndex(dir);
    let changed = false;
    for (const [file, seen] of Object.entries(index)) {
      if (named.has(file)) {
        if (seen.unused !== undefined) {
          index[file] = {};
          changed = true;
        }
      } else if (seen.unused === undefined) {
        index[file] = { unused: now };
        changed = true;
      } else if (now - seen.unused >= RENDER_KEPT_MS) {
        // (a render's WAV, or an installed plugin's saved state: whatever ending it has)
        const stem = file.replace(/[^\w-]/g, '');
        for (const f of readdirSync(dir)) if (f.startsWith(`${stem}.`)) rmSync(join(dir, f), { force: true });
        delete index[file];
        changed = true;
        deleted++;
      }
    }
    if (changed) writeIndex(dir, index);
  }
  return deleted;
}
