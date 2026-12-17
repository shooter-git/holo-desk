/**
 * The audio files a song can play, as this device keeps them (kept-audio.ts): an audio region's clip
 * (muted or not, on any track, inactive ones too), a Sampler (a track's or an articulation's), a frozen
 * track's render, a Wow & Flutter's drift curve. The host's `songAudioIds` (apps/server song-file.ts)
 * names the same, and also the song's list of files: a file only that list names plays nowhere, and
 * the device needn't keep it (the host does). A new place for an audio file's id goes here too.
 *
 * An undo history holds a whole song per step, but its steps share every track and channel an edit
 * left alone: each is read once (WeakMap), so a history of hundreds of steps costs about one song.
 */
import { type Channel, type Instrument, type Project, renderFiles, type Track } from '@holo/session';

/** Only ids shaped as HO[LO] makes them: nothing else can be one of a song's files. */
const AUDIO_ID = /^aud_[a-z0-9]+$/;

const byTrack = new WeakMap<Track, readonly string[]>();
const byChannel = new WeakMap<Channel, readonly string[]>();

function sampleFile(i: Instrument | undefined, out: string[]): void {
  if (i?.type === 'sample' && typeof i.file === 'string') out.push(i.file);
}

function trackRefs(t: Track): readonly string[] {
  let ids = byTrack.get(t);
  if (ids) return ids;
  const out: string[] = [];
  for (const r of t.regions) if (r.audio) out.push(r.audio.file);
  sampleFile(t.instrument, out);
  for (const a of t.articulations ?? []) sampleFile(a.instrument, out);
  out.push(...renderFiles(t.frozen));
  out.push(...channelRefs(t.channel));
  ids = out;
  byTrack.set(t, ids);
  return ids;
}

function channelRefs(c: Channel): readonly string[] {
  let ids = byChannel.get(c);
  if (ids) return ids;
  const out: string[] = [];
  for (const p of c.inserts ?? []) {
    const curve = p.settings?.curve;
    if (p.type === 'wow' && typeof curve === 'string') out.push(curve);
  }
  ids = out;
  byChannel.set(c, ids);
  return ids;
}

/** Every audio file `songs` can play, put into `into` (a song's undo history, its versions). */
export function audioRefIds(songs: Iterable<Project | null | undefined>, into = new Set<string>()): Set<string> {
  for (const p of songs) {
    if (!p) continue;
    for (const t of p.tracks) for (const id of trackRefs(t)) if (AUDIO_ID.test(id)) into.add(id);
    for (const c of [p.master, ...p.buses.map((b) => b.channel)])
      for (const id of channelRefs(c)) if (AUDIO_ID.test(id)) into.add(id);
  }
  return into;
}
