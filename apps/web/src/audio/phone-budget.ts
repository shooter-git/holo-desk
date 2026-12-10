/**
 * What a song holds on a phone or a tablet, worked out before anything of it loads: the samples of the
 * keys it plays on each sampled instrument (song-samples.ts), at the engine's rate, and its recordings
 * when they're held in memory. A phone's browser allows a page far less than a computer's (Safari ends
 * one at about 1.3 GB), and a song past that would end the page as it loads, again each time it opens.
 * So past `PHONE_BUDGET`, the studio asks before it loads (app/heavy-songs.ts).
 */
import { songClips, songImpulses } from '@holo/engine';
import { frozenState, type Project, performed } from '@holo/session';
import type { InstrumentMap } from './pack-files.ts';
import { songKeys, zonesForKeys } from './song-samples.ts';

/**
 * The most a song's samples, impulses and recordings may come to on a phone or a tablet (bytes):
 * leaves safe headroom below iOS Safari's ~1.0-1.4 GB WebContent Jetsam ceiling for browser baseline,
 * worker heaps, canvas textures, and transient decode allocations.
 */
export const PHONE_BUDGET = 600 * 2 ** 20;

/** What recordings played from the device's storage hold whatever their length (the stream's slots). */
const STREAM_SLOTS = 64 * 2 ** 20;
/** Estimated memory per unique Convolution Reverb / Shimmer impulse + active Convolver (~30 MiB). */
const IMPULSE_COST = 30 * 2 ** 20;

/** One sampled instrument's part of the estimate, and the tracks that play it. */
export interface InstrumentCost {
  /** "pack/name" */
  key: string;
  /** Its name, as the Library shows it. */
  name: string;
  bytes: number;
  tracks: { id: string; name: string }[];
}

export interface SongCost {
  /** Everything: samples and recordings. */
  bytes: number;
  /** Biggest first. */
  instruments: InstrumentCost[];
  recordings: number;
}

/**
 * What a song would hold here, from its instruments' maps (those not given, or whose sizes their
 * host doesn't say, count nothing). `rate`: the engine's. `streams`: recordings play from the device's
 * storage. A track inactive, or frozen to a current render, plays no samples, and its render is a
 * recording like any other.
 */
export function songCost(
  written: Project,
  maps: ReadonlyMap<string, InstrumentMap>,
  rate: number,
  streams: boolean,
): SongCost {
  const project = performed(written);
  const keys = songKeys(written);
  const instruments: InstrumentCost[] = [];
  for (const [key, played] of keys) {
    const map = maps.get(key);
    const held = map?.held;
    if (!map || !held) continue;
    const zones = played === null ? map.zones.map((_, i) => i) : [...zonesForKeys(map.zones, played)];
    // (zones that play the same stretch of the same file share one copy)
    const seen = new Set<string>();
    let bytes = 0;
    for (const i of zones) {
      const z = map.zones[i];
      const size = held[i];
      if (!z || size === null || size === undefined) continue;
      const one = `${z.file}|${z.start}|${z.end}|${z.fadeOut ?? 0}`;
      if (seen.has(one)) continue;
      seen.add(one);
      bytes += size * (z.rate > 0 ? rate / z.rate : 1);
    }
    const tracks = project.tracks
      .filter(
        (t) =>
          !t.inactive &&
          [t.instrument, ...t.articulations.map((a) => a.instrument)].some(
            (i) => (i.type === 'sampler' || i.type === 'performance') && `${i.pack}/${i.name}` === key,
          ),
      )
      .map((t) => ({ id: t.id, name: t.name }));
    const isPerformance = project.tracks.some(
      (t) =>
        !t.inactive &&
        [t.instrument, ...t.articulations.map((a) => a.instrument)].some(
          (i) => i.type === 'performance' && `${i.pack}/${i.name}` === key,
        ),
    );
    // Performance instruments hold a Float32 stereo planned copy in addition to sampler zones (~2x)
    const total = isPerformance ? bytes * 2 : bytes;
    // (a kit a plugin plays has no track of its own: it counts, and can't be left out)
    instruments.push({ key, name: map.title ?? map.name ?? key, bytes: Math.round(total), tracks });
  }
  // Sample instruments (type: 'sample') decoded into Float32 in RAM
  const fileById = new Map((written.files ?? []).map((f) => [f.id, f]));
  for (const t of project.tracks) {
    if (t.inactive || t.instrument.type !== 'sample') continue;
    const f = fileById.get(t.instrument.file);
    if (!f) continue;
    const bytes = Math.round(f.seconds * rate * Math.min(2, f.channels) * 4);
    instruments.push({ key: `sample/${f.id}`, name: t.name, bytes, tracks: [{ id: t.id, name: t.name }] });
  }
  instruments.sort((a, b) => b.bytes - a.bytes);
  // its recordings, held 16-bit (compact.ts), or the stream's slots
  let recordings = 0;
  if (streams) recordings = songClips(project).length ? STREAM_SLOTS : 0;
  else {
    const files = new Set(songClips(project).map((c) => c.file));
    for (const f of written.files ?? []) if (files.has(f.id)) recordings += f.seconds * rate * f.channels * 2;
  }
  const impulses = songImpulses(project, rate).length * IMPULSE_COST;
  const bytes = instruments.reduce((n, i) => n + i.bytes, 0) + recordings + impulses;
  return { bytes: Math.round(bytes), instruments, recordings: Math.round(recordings) };
}

/**
 * The tracks to leave out on this device so the song fits: those of the biggest instruments, one
 * instrument at a time, until what's left is within the budget (none when it fits already). A track
 * frozen to a current render plays none of its samples, so it's never one.
 */
export function tracksToLeaveOut(written: Project, cost: SongCost, budget = PHONE_BUDGET): string[] {
  let left = cost.bytes;
  const out = new Set<string>();
  for (const i of cost.instruments) {
    if (left <= budget) break;
    const tracks = i.tracks.filter((t) => frozenState(written, t.id) !== 'fresh');
    if (!tracks.length) continue;
    for (const t of tracks) out.add(t.id);
    left -= i.bytes;
  }
  return [...out];
}
