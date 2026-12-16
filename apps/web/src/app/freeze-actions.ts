/**
 * Freezing tracks from the studio (@holo/session freeze.ts): each asked of the host with the song as
 * the studio has it (POST /api/projects/:id/freeze), which renders it in its queue and, once done,
 * freezes the track to its render through this studio (one step you can undo, arriving on the live
 * channel). Followed here as it goes (`freezing`, shown on the track's header), and said when it
 * can't be. Unfreezing is the studio's own: one step, the track played live again.
 *
 * A track that plays through installed plugins on this computer is rendered by its HO[LO] Engine
 * instead (only a plugin host loads a plugin): the render comes back here, goes to the song's files,
 * and the track is frozen to it, one step, as the host's own freezes are.
 */
import { freezeCopy, PLUGIN_SILENCE, trimSilence } from '@holo/agent/edits';
import { encodeWav } from '@holo/engine';
import {
  type AudioFile,
  freezeHosted,
  freezeKey,
  freezeRefusal,
  frozenState,
  type Op,
  type Track,
} from '@holo/session';
import { engineRender } from '../audio/engine-render.ts';
import { hosted } from '../audio/hosted.ts';
import { apply } from './actions.ts';
import { helloFields } from './agent.ts';
import { store, toast, useApp } from './store.ts';

/** How often the host is asked how far a freeze has got (ms). */
const EVERY_MS = 1000;
/** How long, after a render is done, the studio waits to hear the track frozen to it (ms). */
const LANDS_WITHIN = 15_000;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const headers = (): Record<string, string> => {
  const token = helloFields().agentToken;
  return { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
};

function setFreezing(track: string, value: { job: string; line: string } | null): void {
  store.set((s) => {
    const next = { ...s.freezing };
    if (value) next[track] = value;
    else delete next[track];
    return { freezing: next };
  });
}

const nameOf = (id: string) => store.get().project?.tracks.find((t) => t.id === id)?.name ?? 'The track';

/**
 * Freeze tracks (by id), or a stack's (`{ stack }`): asked of the host, each followed until its track
 * is frozen to its render or it can't be (said). A track the host won't freeze (armed, nothing to
 * play…) is said and passed over.
 */
export async function freezeTracks(what: { tracks: string[] } | { stack: string }): Promise<void> {
  const project = store.get().project;
  if (!project) return;
  // (those playing through installed plugins on this computer: rendered by its HO[LO] Engine)
  const ids = 'stack' in what ? project.tracks.filter((t) => t.stack === what.stack).map((t) => t.id) : what.tracks;
  const here = ids.filter((id) => freezeHosted(project, id).some((h) => hosted.isLocal(h)));
  if (!here.length) return askHost(what);
  const rest = ids.filter((id) => !here.includes(id));
  await Promise.all([...here.map((id) => freezeHere(id)), ...(rest.length ? [askHost({ tracks: rest })] : [])]);
}

/** Freezes the host makes (none of their plugins on this computer). */
async function askHost(what: { tracks: string[] } | { stack: string }): Promise<void> {
  const project = store.get().project;
  if (!project) return;
  let body: { jobs?: { track: string; id: string }[]; refused?: { track: string; error: string }[]; error?: string };
  try {
    const res = await fetch(`/api/projects/${project.id}/freeze`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ doc: project, ...what }),
    });
    body = (await res.json().catch(() => ({}))) as typeof body;
    if (res.status !== 202) {
      toast(body.error ?? `The host couldn’t freeze it (it answered ${res.status})`, 'error', 8000);
      return;
    }
  } catch {
    toast('The host couldn’t be reached: freezing a track renders it there', 'error', 8000);
    return;
  }
  // (a stack's tracks that couldn't be: said once, together)
  const refused = body.refused ?? [];
  if (refused.length && 'stack' in what)
    toast(`Not frozen: ${refused.map((r) => nameOf(r.track)).join(', ')} (${refused[0]?.error ?? ''})`, 'info', 8000);
  await Promise.all((body.jobs ?? []).map((j) => follow(j.track, j.id)));
}

/** Freezes HO[LO] Engine is rendering, by track. */
const rendering = new Map<string, { stop(): void }>();

/** A track rendered by this computer's HO[LO] Engine through its installed plugins, then frozen to it. */
async function freezeHere(track: string): Promise<void> {
  const project = store.get().project;
  const t = project?.tracks.find((x) => x.id === track);
  if (!project || !t) return;
  const why = freezeRefusal(project, track, (h) => hosted.isLocal(h));
  if (why) {
    toast(why, 'error', 8000);
    return;
  }
  const key = freezeKey(project, track) ?? '';
  const job = `engine:${track}:${Date.now().toString(36)}`;
  const mine = () => store.get().freezing[track]?.job === job;
  setFreezing(track, { job, line: '' });
  try {
    const copy = freezeCopy(project, track, (h) => hosted.isLocal(h));
    const r = engineRender(copy.song, {
      from: 0,
      to: copy.to,
      tail: copy.tail,
      finish: false,
      loop: false,
      onProgress: (line) => {
        if (mine()) setFreezing(track, { job, line });
      },
    });
    rendering.set(track, r);
    const { channels, sampleRate } = await r.done;
    if (!mine()) return;
    setFreezing(track, { job, line: 'freezing' });
    // (rendered by installed plugins: their residue under any recording format's step is silence)
    const kept = trimSilence(channels, PLUGIN_SILENCE);
    const name = `${t.name} (frozen).wav`;
    const res = await fetch(`/api/projects/${project.id}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-holo-audio' },
      body: encodeWav(kept, sampleRate, 'float32') as unknown as BodyInit,
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!res.ok || !body.id) throw new Error(body.error ?? `the host didn’t keep its render (${res.status})`);
    const now = store.get().project;
    if (now?.id !== project.id) return;
    if (freezeKey(now, track) !== key) throw new Error(`${t.name} changed while it was being frozen: freeze it again`);
    const file: AudioFile = {
      id: body.id,
      name,
      seconds: (kept[0]?.length ?? 0) / sampleRate,
      rate: sampleRate,
      channels: kept.length,
    };
    apply([{ op: 'setFrozen', track, frozen: { file: body.id, key, rate: sampleRate }, file }], `Freeze ${t.name}`);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    if (m !== 'Stopped' && mine()) toast(`${t.name} wasn’t frozen: ${m}`, 'error', 8000);
  } finally {
    rendering.delete(track);
    if (mine()) setFreezing(track, null);
  }
}

/** A host's job as it stands, as asked of it. */
interface JobState {
  state?: string;
  line?: string;
  error?: string | null;
  file?: string | null;
}

/** The job as the host has it: null out of reach a moment; 'gone' when the host no longer knows it. */
async function jobState(job: string): Promise<JobState | 'gone' | null> {
  try {
    const res = await fetch(`/api/bounce-jobs/${encodeURIComponent(job)}`);
    if (res.status === 404) return 'gone';
    return res.ok ? ((await res.json()) as JobState) : null;
  } catch {
    return null;
  }
}

/** A freeze followed to its end: its line on the track's header meanwhile, why it failed if it did. */
async function follow(track: string, job: string): Promise<void> {
  setFreezing(track, { job, line: '' });
  try {
    for (;;) {
      const state = await jobState(job);
      if (state === 'gone') {
        toast(`${nameOf(track)} wasn’t frozen: the host was started again`, 'error', 8000);
        return;
      }
      if (state?.state === 'failed') {
        if (state.error !== 'Stopped')
          toast(`${nameOf(track)} wasn’t frozen: ${state.error ?? 'the render failed'}`, 'error', 8000);
        return;
      }
      if (state?.state === 'done') {
        await landed(track, job, state.file ?? null);
        return;
      }
      if (state)
        setFreezing(track, { job, line: state.state === 'waiting' ? 'waiting its turn' : String(state.line ?? '') });
      await wait(EVERY_MS);
    }
  } finally {
    if (store.get().freezing[track]?.job === job) setFreezing(track, null);
  }
}

/** A render done: until the track is frozen to it here, or the host says it wasn't (changed meanwhile). */
async function landed(track: string, job: string, file: string | null): Promise<void> {
  setFreezing(track, { job, line: 'freezing' });
  const until = Date.now() + LANDS_WITHIN;
  while (Date.now() < until) {
    const t = store.get().project?.tracks.find((x) => x.id === track);
    if (file && t?.frozen?.file === file) return;
    const state = await jobState(job);
    if (state !== 'gone' && state?.state === 'failed') {
      toast(state.error ?? `${nameOf(track)} wasn’t frozen`, 'error', 8000);
      return;
    }
    await wait(400);
  }
}

/**
 * A freeze the host has under way for the open song, whoever asked (the agent, the command line,
 * another device): followed here as this studio's own are, its track's header showing it. One this
 * studio follows already is left as it is.
 */
export function followFreeze(track: string, job: string): void {
  if (store.get().freezing[track]?.job === job) return;
  void follow(track, job);
}

/** The open song's freezes under way on the host, followed (as the song opens, or the host is back). */
async function catchUpFreezes(project: string): Promise<void> {
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(project)}/freezes`);
    if (!res.ok) return;
    const { jobs } = (await res.json()) as { jobs?: { track: string; id: string }[] };
    if (store.get().project?.id !== project) return;
    for (const j of jobs ?? []) followFreeze(j.track, j.id);
  } catch {
    // (out of reach a moment: the next time it's back, they're asked for again)
  }
}

// as a song opens here, and whenever the host is back: what it has under way for it
let caughtUp: string | null = null;
store.subscribe(() => {
  const s = store.get();
  const key = s.connection === 'online' && s.project ? s.project.id : null;
  if (key === caughtUp) return;
  caughtUp = key;
  if (key) void catchUpFreezes(key);
});

/** Stop a track's freeze under way (what the host had rendered goes). */
export async function stopFreezing(track: string): Promise<void> {
  const job = store.get().freezing[track]?.job;
  if (!job) return;
  setFreezing(track, null);
  if (job.startsWith('engine:')) {
    rendering.get(track)?.stop();
    return;
  }
  await fetch(`/api/bounce-jobs/${encodeURIComponent(job)}`, { method: 'DELETE' }).catch(() => undefined);
}

const hinted = new Set<string>();

/**
 * What's played into a frozen track isn't heard (it plays its render): said the first time it
 * happens, for each track.
 */
export function hintFrozen(id: string | null): void {
  const p = store.get().project;
  const t = id ? p?.tracks.find((x) => x.id === id) : undefined;
  if (!p || !t?.frozen || hinted.has(t.id) || frozenState(p, t.id) !== 'fresh') return;
  hinted.add(t.id);
  toast(`${t.name} is frozen: it plays its render. Unfreeze it to play it live`, 'info', 6000);
}

/** Unfreeze tracks: one step, each played live again (their renders stay with the song: Undo freezes them again). */
export function unfreezeTracks(ids: readonly string[], label = 'Unfreeze'): void {
  const project = store.get().project;
  if (!project) return;
  for (const id of ids) hinted.delete(id);
  const ops: Op[] = ids
    .filter((id) => project.tracks.some((t) => t.id === id && t.frozen))
    .map((id) => ({ op: 'setFrozen', track: id, frozen: null }));
  if (ops.length) apply(ops, label);
}

/** What a track's freeze looks like now: freezing (how far), frozen and current, out of date, or not frozen. */
export type FreezeLook =
  | { kind: 'freezing'; line: string }
  | { kind: 'fresh' }
  | { kind: 'stale' }
  | { kind: 'live'; refusal: string | null };

export function freezeLook(
  project: Parameters<typeof frozenState>[0],
  track: Track,
  freezing: Record<string, { job: string; line: string }>,
): FreezeLook {
  const busy = freezing[track.id];
  if (busy) return { kind: 'freezing', line: busy.line };
  const state = frozenState(project, track.id);
  if (state === 'fresh') return { kind: 'fresh' };
  if (state === 'stale' || state === 'missing') return { kind: 'stale' };
  // (plugins on this computer freeze here, those on a plugin host linked to this HO[LO] there)
  return { kind: 'live', refusal: freezeRefusal(project, track.id, (h) => hosted.reachable(h)) };
}

/**
 * A track's freeze as it looks now, for a header or a strip: read as one word (and a line), so a
 * change elsewhere in the song (a fader dragged) doesn't draw it again.
 */
export function useFreezeLook(track: Track): FreezeLook {
  const said = useApp((s) => {
    if (!s.project) return 'live:';
    const look = freezeLook(s.project, track, s.freezing);
    return look.kind === 'freezing'
      ? `freezing:${look.line}`
      : look.kind === 'live'
        ? `live:${look.refusal ?? ''}`
        : look.kind;
  });
  if (said === 'fresh' || said === 'stale') return { kind: said };
  const [kind, ...rest] = said.split(':');
  const text = rest.join(':');
  return kind === 'freezing' ? { kind: 'freezing', line: text } : { kind: 'live', refusal: text || null };
}

/** A track's freeze in a word, by its id ('live' for none, or for a bus): what a Mixer strip frosts by. */
export function useFreezeKind(id: string | null | undefined): FreezeLook['kind'] {
  return useApp((s) => {
    const t = id && s.project ? s.project.tracks.find((x) => x.id === id) : undefined;
    return t && s.project ? freezeLook(s.project, t, s.freezing).kind : 'live';
  });
}

/** Whether a track plays its frozen render now (its Record and input monitoring are off meanwhile). */
export function usePlaysRender(id: string | null | undefined): boolean {
  return useApp((s) => {
    const t = id ? s.project?.tracks.find((x) => x.id === id) : undefined;
    return !!(t?.frozen && s.project && frozenState(s.project, t.id) === 'fresh');
  });
}

/** Why a frozen track's Record and monitoring do nothing, said on them. */
export const FROZEN_INPUT = 'Frozen: it plays its render. Unfreeze it to record or monitor on it';

/**
 * A freeze's state in a word or two, for a header's line beside what the track plays (the snowflake
 * says it's frozen): frozen, out of date, freezing (how far), or waiting to freeze.
 */
export function freezeWords(look: FreezeLook): string {
  if (look.kind === 'freezing') {
    if (look.line === 'waiting its turn') return 'waiting to freeze';
    const pct = /(\d+)\s*%/.exec(look.line)?.[1];
    return pct ? `freezing ${pct}%` : 'freezing';
  }
  if (look.kind === 'fresh') return 'frozen';
  if (look.kind === 'stale') return 'out of date';
  return '';
}
