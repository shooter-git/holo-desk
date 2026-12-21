/**
 * Whether a track's notes are hits, not pitches: each key a sound of its own (a kick, a snare), so
 * moving a note to another key puts it on another pad. One test for every place that asks: MIDI
 * export (channel 10), the score (a drum part), the Step Grid, and a song's transpose, which leaves
 * drums where they are.
 */
import { DRUM_PRESETS } from './instruments.ts';
import { sampleValue } from './sample.ts';
import type { Instrument, Track } from './types.ts';

/** What of an instrument's map says it's a kit: named pads, or sounds that aren't played by pitch. */
export interface KitMap {
  pads?: readonly unknown[];
  pitched?: boolean;
}

/**
 * Whether an instrument plays each key as a sound of its own (a kit, a drum machine, single hits),
 * not as a pitch, by what it is: a drum preset, a Sampler in Slices (a piece of its recording on each
 * key), a pack instrument whose map has pads or unpitched sounds. `map`: a pack instrument's map (null
 * while it isn't known: then it isn't said to be one here, and `isUnpitched` goes by its name).
 */
export function playsHits(instrument: Instrument | null | undefined, map: KitMap | null): boolean {
  if (instrument?.type === 'synth') return DRUM_PRESETS.includes(instrument.preset);
  if (instrument?.type === 'sample') return sampleValue(instrument, 'mode') === 2;
  if ((instrument?.type !== 'sampler' && instrument?.type !== 'performance') || !map) return false;
  return Boolean(map.pads?.length) || map.pitched === false;
}

/** A pack instrument named as drums ("studio-kit", "orchestral-percussion"). */
const KIT_NAME = /kit|drum|perc/i;
/** A track named as drums. */
const DRUMS_NAMED = /\b(drums?|kit|percussion)\b/i;

/**
 * Whether a track plays drums: a part written as drums (its score says so), an instrument that plays
 * hits (`playsHits`), a pack instrument named as a kit while its map isn't known, or a track named
 * "Drums", "Kit" or "Percussion". `map`: its pack instrument's map, when known; a map that says it's
 * pitched outweighs the pack's name (a marimba from a percussion pack).
 */
export function isUnpitched(
  track: Pick<Track, 'kind' | 'name' | 'instrument' | 'score'>,
  map: KitMap | null = null,
): boolean {
  if (track.kind !== 'instrument') return false;
  if (track.score?.drums) return true;
  const i = track.instrument;
  if (playsHits(i, map)) return true;
  if (!map && (i.type === 'sampler' || i.type === 'performance') && KIT_NAME.test(`${i.pack}/${i.name}`)) return true;
  return DRUMS_NAMED.test(track.name);
}
