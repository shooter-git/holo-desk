/**
 * The timeline's clipboard: regions copied (Ctrl C) or cut (Ctrl X) from their tracks and pasted
 * (Ctrl V) onto others. With no region selected, Copy takes all of the selected track's: pasted onto
 * another track they go to the same places in time, so a whole part is on another instrument in two
 * keys. Selected regions go to the playhead, or with Ctrl Shift V to the places they came from. The
 * copy and the paste are the shared edit the agent's `regions` tool makes (edits/regions.ts); a paste
 * is one undo step. It's in memory, this tab's own, and outlasts the song: pasted into another one,
 * its recordings are copied into that song's files first.
 */
import {
  type CopiedRegions,
  copiedWords,
  copyRegions,
  moveRegions,
  pasteRegions,
  pasteTargets,
  type RegionMove,
} from '@holo/agent/edits';
import type { AudioFile, Op, Project } from '@holo/session';
import { engine } from '../audio/engine.ts';
import { apply, refreshRouting, showNow } from './actions.ts';
import { bringFile } from './fx-clipboard.ts';
import { copied, lastCopied, pressedIn } from './last-copied.ts';
import { offersFor } from './note-shaping.ts';
import { regionsMeant } from './region-choice.ts';
import { shownTracks } from './shown-tracks.ts';
import { store, toast } from './store.ts';
import { selectedTracks } from './track-selection.ts';

let held: CopiedRegions | null = null;
/** Recordings brought into a song by a paste, by the song and what they were in theirs: once is enough. */
const brought = new Map<string, Promise<AudioFile>>();
/** Pastes still waiting for their recordings. */
const coming = new Set<string>();
/** The track that was selected when they were copied. */
let from: string | null = null;

/** What's copied, for the menus that paste it. */
export const heldRegions = (): CopiedRegions | null => held;

/** Regions are what Ctrl V pastes: copied, and after any notes were. */
export const pastesRegions = (): boolean => !!held && lastCopied() === 'regions';

const say = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error');
const sentence = (notes: string[]) => `${notes.join('; ')}.`.replace(/^./, (c) => c.toUpperCase());

function hold(c: CopiedRegions): void {
  held = c;
  from = store.get().selectedTrack;
  copied('regions', pasteHeldRegions);
}

/**
 * Copy the selected regions, or with none selected (or a track chosen since) all of the selected tracks'.
 * Cut takes selected regions alone, never a whole track's. False when there are none.
 */
export function copySelectedRegions(cut = false): boolean {
  const s = store.get();
  const p = s.project;
  if (!p) return false;
  // (an id an undo has taken away since isn't selected any more)
  const picked = copyRegions(p, regionsMeant(s));
  if (!picked) return !cut && copyTrackRegions(selectedTracks(s));
  if (cut) {
    const ops: Op[] = picked.lanes.flatMap((l) =>
      l.regions.map(({ region }) => ({ op: 'removeRegion', track: l.track, region: region.id })),
    );
    if (!apply(ops, ops.length > 1 ? 'Cut Regions' : 'Cut Region')) return true;
    store.set({ selectedRegions: [] });
  }
  hold(picked);
  toast(`${cut ? 'Cut' : 'Copied'} ${copiedWords(picked)}`, 'info', 1800);
  return true;
}

/** Copy all of some tracks' regions (a track's menu, or Copy with no region selected). False with none on them. */
export function copyTrackRegions(tracks: readonly string[]): boolean {
  const p = store.get().project;
  if (!p) return false;
  const ids = p.tracks.filter((t) => tracks.includes(t.id)).flatMap((t) => t.regions.map((r) => r.id));
  const all = copyRegions(p, ids, true);
  if (!all) return false;
  hold(all);
  toast(`Copied ${copiedWords(all)}: paste on another track for the same places`, 'info', 2600);
  return true;
}

export interface PasteAt {
  /** The first track to paste on (the selected one when absent). */
  onto?: string;
  /** Where the earliest goes: a tick, 'playhead', or 'same' for the places they came from. */
  at?: number | 'playhead' | 'same';
}

/**
 * The track each copied track's regions go on, and where the earliest starts (null: the same places).
 * Several tracks' regions, with no other track chosen since, go back on their own tracks. Unless
 * told where, a whole track's go to the same places on another track, everything else to the playhead.
 */
function placed(p: Project, c: CopiedRegions, to: PasteAt): { targets: string[]; at: number | null } {
  const s = store.get();
  const onto = to.onto ?? s.selectedTrack;
  if (!onto) throw new Error('Select the track to paste on');
  const own = c.lanes.map((l) => l.track);
  const back =
    !to.onto &&
    own.length > 1 &&
    onto === from &&
    c.song === p.id &&
    own.every((id) => p.tracks.some((t) => t.id === id));
  const targets = back ? own : pasteTargets(shownTracks(p.tracks, showNow(s)), c, onto);
  const elsewhere = c.song !== p.id || targets.some((id, i) => id !== own[i]);
  const at = to.at ?? (c.whole && elsewhere ? 'same' : 'playhead');
  if (at === 'same') return { targets, at: null };
  return { targets, at: at === 'playhead' ? Math.max(0, Math.round(engine.positionTick())) : at };
}

/** Paste the copied regions. False with none copied (a reason they can't be pasted is said). */
export function pasteHeldRegions(to: PasteAt = {}): boolean {
  const c = held;
  const p = store.get().project;
  if (!c || !p) return false;
  let where: ReturnType<typeof placed>;
  try {
    where = placed(p, c, to);
    // (worked out before any recording is fetched: a paste that can't be made says so at once)
    pasteRegions(p, c, { ...where, offers: offersFor });
  } catch (err) {
    say(err);
    return true;
  }
  // (a recording an undo has taken off the song's list since is put back on it)
  if (c.song === p.id || !c.files.length) paste(p, c, where, c.song === p.id ? adding(c.files) : []);
  // (pressed again while they're on their way: they're coming)
  else {
    const paste = JSON.stringify([p.id, c.lanes.map((l) => l.regions.map((r) => r.region.id)), where]);
    if (coming.has(paste)) return true;
    coming.add(paste);
    void pasteFrom(p.id, c, where).finally(() => coming.delete(paste));
  }
  return true;
}

const adding = (files: Iterable<AudioFile>): Op[] => [...files].map((file) => ({ op: 'addFile', file }));

/** Regions of another song: their recordings copied into this one's files, then pasted. */
async function pasteFrom(song: string, c: CopiedRegions, where: ReturnType<typeof placed>): Promise<void> {
  const files = new Map<string, AudioFile>();
  const key = (f: AudioFile) => `${song} ${c.song} ${f.id}`;
  if (c.files.some((f) => !brought.has(key(f)))) toast('Copying their recordings into this song…', 'info', 2600);
  try {
    await Promise.all(
      c.files.map(async (f) => {
        let mine = brought.get(key(f));
        if (!mine) {
          mine = bringFile(c.song, song, f.id, f.name).then(({ id }) => ({ ...f, id }));
          brought.set(key(f), mine);
          // (one that didn't come is asked for again by the next paste)
          mine.catch(() => brought.delete(key(f)));
        }
        files.set(f.id, await mine);
      }),
    );
  } catch (err) {
    toast(`Not pasted: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return;
  }
  const p = store.get().project;
  // (another song was opened meanwhile: it isn't what was asked for)
  if (p?.id !== song) return;
  const mine: CopiedRegions = {
    ...c,
    lanes: c.lanes.map((l) => ({
      ...l,
      regions: l.regions.map(({ region, seconds }) => ({
        seconds,
        region: region.audio
          ? { ...region, audio: { ...region.audio, file: files.get(region.audio.file)?.id ?? region.audio.file } }
          : region,
      })),
    })),
  };
  paste(p, mine, where, adding(files.values()));
}

function paste(p: Project, c: CopiedRegions, where: ReturnType<typeof placed>, first: Op[]): void {
  let pasted: ReturnType<typeof pasteRegions>;
  try {
    pasted = pasteRegions(p, c, { ...where, offers: offersFor });
  } catch (err) {
    say(err);
    return;
  }
  const n = pasted.made.length;
  if (!apply([...first, ...pasted.ops], n > 1 ? 'Paste Regions' : 'Paste Region')) return;
  const s = store.get();
  // the pasted regions are what's selected, on the track they went to (a selection of several stays theirs)
  const target = where.targets[0] as string;
  const chosen = selectedTracks(s).includes(target);
  store.set({ selectedRegions: pasted.made, selectedNotes: [], ...(chosen ? {} : { selectedTrack: target }) });
  pressedIn(false);
  refreshRouting();
  if (pasted.notes.length) toast(sentence(pasted.notes));
}

/** Regions dragged to other places, or with `copy` copied there (Alt): one undo step. */
export function dropRegions(moves: readonly RegionMove[], copy: boolean): void {
  const p = store.get().project;
  if (!p) return;
  const { ops, notes } = moveRegions(p, moves, offersFor, copy);
  if (ops.length && apply(ops, copy ? 'Copy Regions' : 'Move Regions') && notes.length) toast(sentence(notes));
}
