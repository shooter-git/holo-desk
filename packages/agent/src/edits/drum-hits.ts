/**
 * A Drum Replacer's hits as a drum part (its "Hits to MIDI"): the hits it hears in its track's
 * recordings, as notes of its piece on a new track that plays its kit, placed under the track. The
 * studio's button and the agent's fx tool both make the track with this, from hits found where each
 * of them can hear the recordings (the studio in the page, the agent on the host).
 */
import {
  DRUM_PIECES,
  type Instrument,
  newRegion,
  newTrack,
  type Plugin,
  PPQ,
  paramValue,
  type Track,
} from '@holo/session';

/** A hit: where it is (ticks of the song as played) and how hard (1–127). */
export interface DrumHit {
  tick: number;
  velocity: number;
}

/** The kit a Drum Replacer plays, as the engine reads its "kit" setting (kitSource). */
export type DrumKit = { kind: 'synth'; preset: string } | { kind: 'pack'; key: string };

/**
 * The new track for a replacer's hits, and where it goes (under the track); null when there are none
 * or the track has no audible region. Its notes are sixteenths of the replacer's piece at each hit's
 * velocity, in the song's order, in one region over the track's audible regions; it plays the kit.
 */
export function drumHitsTrack(
  tracks: readonly Track[],
  track: Track,
  plugin: Plugin,
  hits: readonly DrumHit[],
  kit: DrumKit,
): { track: Track; index: number } | null {
  const audible = track.regions.filter((r) => r.audio && !r.muted);
  if (!hits.length || !audible.length) return null;
  const key = DRUM_PIECES[Math.round(paramValue('replacer', plugin.params, 'piece'))]?.key ?? 36;
  let instrument: Instrument;
  if (kit.kind === 'synth') instrument = { type: 'synth', preset: kit.preset };
  else {
    const [pack = '', ...rest] = kit.key.split('/');
    instrument = { type: 'sampler', pack, name: rest.join('/') };
  }
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const r of audible) {
    start = Math.min(start, r.start);
    end = Math.max(end, r.start + r.length);
  }
  const region = newRegion(start, end - start, `${track.name} hits`);
  region.notes = [...hits]
    .sort((a, b) => a.tick - b.tick)
    .map((h) => ({ t: Math.max(0, Math.round(h.tick) - start), d: PPQ / 4, p: key, v: h.velocity }));
  const made = newTrack(`${track.name} Hits`, instrument, track.color);
  made.regions = [region];
  return { track: made, index: tracks.findIndex((x) => x.id === track.id) + 1 };
}
