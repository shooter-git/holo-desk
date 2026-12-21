/**
 * The song matched to a recording: the host reads its tempo, bars and key (one reading for every device,
 * a phone included), and the change is the shared edit the agent and `holo match` make too
 * (edits/match-recording.ts). A recording just brought in gets a quiet offer when it's worth one.
 */
import {
  type MatchChoice,
  matchOffer,
  matchRecording,
  offerWords,
  recordingRegion,
  type TempoReading,
} from '@holo/agent/edits';
import type { Op } from '@holo/session';
import { apply, saveNow } from './actions.ts';
import { store, toast } from './store.ts';

interface Answer {
  done: boolean;
  progress?: number;
  result?: TempoReading & { kind: string };
  error?: string;
}

/**
 * A recording's reading, from the host: asked again while it's still being read (each ask waits up to
 * 40 s). `progress`: how far it has got (0–1). Throws an Error with the host's words when it can't be read.
 */
export async function readTempo(
  regionId: string,
  progress: (fraction: number) => void = () => undefined,
  stopped: () => boolean = () => false,
): Promise<TempoReading> {
  const p = store.get().project;
  if (!p) throw new Error('No song is open');
  const { track } = recordingRegion(p, regionId);
  // (the host reads the song as it's kept: this region has to be in it)
  await saveNow();
  while (!stopped()) {
    const res = await fetch(`/api/projects/${p.id}/measure`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ what: 'tempo', track: track.id, region: regionId }),
    });
    const a = (await res.json().catch(() => ({}))) as Answer;
    if (!res.ok) throw new Error(a.error ?? `The recording couldn’t be read (${res.status})`);
    if (a.done && a.result) return a.result;
    progress(a.progress ?? 0);
  }
  throw new Error('Stopped');
}

/** "Match the song to this recording…": the dialog, for a region that plays one. */
export function openMatch(regionId: string): void {
  store.set({ dialog: 'match', matchRegion: regionId });
}

/** The selected recording, when exactly one region is selected and it plays one (for the command bar). */
export function selectedRecording(): string | null {
  const s = store.get();
  const [id, more] = s.selectedRegions;
  if (!id || more) return null;
  return s.project?.tracks.some((t) => t.regions.some((r) => r.id === id && r.audio)) ? id : null;
}

/** The song matched, as one undo step. */
export function matchNow(regionId: string, reading: TempoReading, choice: MatchChoice): boolean {
  const p = store.get().project;
  if (!p) return false;
  try {
    const m = matchRecording(p, regionId, reading, choice);
    if (!apply(m.ops, m.label)) return false;
    toast(m.said, 'info', 6000);
    return true;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return false;
  }
}

/**
 * Recordings just brought in (by a drop, the menu, the agent or `holo audio`) read in the background, and
 * the match offered when it's worth it: a steady tempo the song isn't at, a clear key it isn't in. Several
 * at once are a session's tracks, not one to match a song to: nothing is offered.
 */
export function offerMatches(ops: readonly Op[]): void {
  const files = new Map(ops.flatMap((o) => (o.op === 'addFile' ? [[o.file.id, o.file] as const] : [])));
  const placed = ops.flatMap((o) =>
    o.op === 'addRegion' && o.region.audio && files.has(o.region.audio.file) ? [o.region] : [],
  );
  const [region] = placed;
  if (!region || placed.length > 1 || (files.get(region.audio?.file ?? '')?.seconds ?? 0) < 10) return;
  void (async () => {
    try {
      const song = store.get().project?.id;
      const reading = await readTempo(region.id, undefined, () => store.get().project?.id !== song);
      const p = store.get().project;
      if (!p || p.id !== song) return;
      const now = recordingRegion(p, region.id).region;
      const offer = matchOffer(p, now, reading);
      if (!offer) return;
      toast(`${now.name || 'The recording'} sounds like ${offerWords(offer)}.`, 'info', 15_000, {
        label: 'Match…',
        run: () => openMatch(region.id),
      });
    } catch {
      // (nothing to offer: the recording is in the song all the same, and its menu says why when asked)
    }
  })();
}
