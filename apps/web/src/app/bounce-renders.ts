/**
 * Renders a bounce made here needs first. The page's renderer loads no installed plugins, and this
 * computer's HO[LO] Engine loads only its own: each heard track that plays through one they don't,
 * whose render is missing or out of date, is rendered by its plugins' host (asked of HO[LO]: POST
 * /api/projects/:id/bounce-renders, each followed as a freeze is) and played in the bounce as if it
 * were frozen to it. The song itself isn't changed. What can't be rendered so is said (`warnings`):
 * such a track plays the render it has, out of date, or nothing.
 *
 * A bounce the host makes (the stems) can't load this computer's plugins either: their tracks are
 * rendered here first, by HO[LO] Engine (renderedHere), and kept with the song as files the host's
 * bounce plays.
 */
import { freezeCopy, PLUGIN_SILENCE, trimSilence } from '@holo/agent/edits';
import { encodeWav } from '@holo/engine';
import {
  type AudioFile,
  bounceNeeds,
  bounceRefusal,
  bounceWith,
  freezeHosted,
  freezeKey,
  type PlaysHosted,
  type Project,
} from '@holo/session';
import { engineRender, rendersInEngine } from '../audio/engine-render.ts';
import { hosted } from '../audio/hosted.ts';

/** How often a render's job is asked about (ms). */
const EVERY_MS = 1000;

type Fetch = typeof fetch;

export interface Prepared {
  /** The song as the bounce plays it: those tracks playing their renders. */
  song: Project;
  /** What it can't play as the song is, one line each. */
  warnings: string[];
}

interface RenderJob {
  state?: string;
  line?: string;
  error?: string | null;
  freeze?: { track?: string; key?: string; file?: AudioFile | null } | null;
}

/**
 * The song as a bounce made here plays it (`plays`: what this computer's HO[LO] Engine loads, when it
 * makes the bounce; none, in the page), its renders made first; `onLine` says how they go.
 */
export async function prepareBounce(
  project: Project,
  plays: PlaysHosted | undefined,
  o: { onLine?: (line: string) => void; fetch?: Fetch; wait?: (ms: number) => Promise<void> } = {},
): Promise<Prepared> {
  const fetcher = o.fetch ?? fetch;
  const wait = o.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const needs = bounceNeeds(project, plays);
  const warnings = needs.left.map((l) => `${l} was left out (only its plugin host plays it)`);
  if (!needs.tracks.length) return { song: project, warnings };
  const name = (id: string) => project.tracks.find((t) => t.id === id)?.name ?? 'A track';
  let asked: { jobs?: { track: string; id: string }[]; warnings?: string[] } = {};
  try {
    const res = await fetcher(`/api/projects/${encodeURIComponent(project.id)}/bounce-renders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ doc: project, tracks: needs.tracks }),
    });
    if (!res.ok) throw new Error(String(res.status));
    asked = (await res.json()) as typeof asked;
  } catch {
    for (const id of needs.tracks) warnings.push(`${name(id)} wasn’t rendered (HO[LO] couldn’t be asked to)`);
    return { song: project, warnings };
  }
  warnings.push(...(asked.warnings ?? []));
  const jobs = asked.jobs ?? [];
  const made: { track: string; key: string; file: AudioFile }[] = [];
  for (const [i, j] of jobs.entries()) {
    const which = jobs.length > 1 ? ` (${i + 1} of ${jobs.length})` : '';
    for (;;) {
      let job: RenderJob | null = null;
      try {
        const res = await fetcher(`/api/bounce-jobs/${encodeURIComponent(j.id)}`);
        if (res.status === 404) {
          warnings.push(`${name(j.track)} wasn’t rendered (HO[LO] was started again)`);
          break;
        }
        if (res.ok) job = (await res.json()) as RenderJob;
      } catch {
        // (out of reach a moment: asked again)
      }
      if (job?.state === 'done' && job.freeze?.file && job.freeze.key) {
        made.push({ track: j.track, key: job.freeze.key, file: job.freeze.file });
        break;
      }
      if (job?.state === 'failed' || job?.state === 'done') {
        warnings.push(`${name(j.track)} couldn’t be rendered (${job.error ?? 'it didn’t say why'})`);
        break;
      }
      if (job) o.onLine?.(`Rendering ${name(j.track)} on its plugin host${which}${job.line ? `: ${job.line}` : ''}`);
      await wait(EVERY_MS);
    }
  }
  return { song: bounceWith(project, made), warnings };
}

/** What a bounce couldn't play as the song is, in one line (empty: nothing). */
export function warningsLine(warnings: readonly string[]): string {
  return warnings.join('. ');
}

/**
 * A render of installed plugins kept with the song as one of its files (POST /api/projects/:id/files):
 * its silence at the end taken off (their residue under a 24-bit step is silence), a 32-bit float WAV.
 */
export async function keepRender(
  project: string,
  name: string,
  channels: Float32Array[],
  sampleRate: number,
): Promise<AudioFile> {
  const kept = trimSilence(channels, PLUGIN_SILENCE);
  // (a render: the host deletes it a while after the song stops naming it, or never names it)
  const res = await fetch(`/api/projects/${project}/files?name=${encodeURIComponent(name)}&render=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-holo-audio' },
    body: encodeWav(kept, sampleRate, 'float32') as unknown as BodyInit,
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok || !body.id) throw new Error(body.error ?? `the host didn’t keep its render (${res.status})`);
  return { id: body.id, name, seconds: (kept[0]?.length ?? 0) / sampleRate, rate: sampleRate, channels: kept.length };
}

/**
 * The song as a bounce the host makes plays it: each heard track of installed plugins on this computer
 * whose render is missing or out of date, rendered here by HO[LO] Engine first (the host's renderer
 * loads none). The host renders those on plugin hosts linked to it itself.
 */
export async function renderedHere(project: Project, onLine?: (line: string) => void): Promise<Prepared> {
  if (!rendersInEngine(project)) return { song: project, warnings: [] };
  const local = (h: Parameters<PlaysHosted>[0]) => hosted.isLocal(h);
  const mine = bounceNeeds(project).tracks.filter((id) => freezeHosted(project, id).some(local));
  const warnings: string[] = [];
  const made: { track: string; key: string; file: AudioFile }[] = [];
  for (const [i, id] of mine.entries()) {
    const t = project.tracks.find((x) => x.id === id);
    if (!t) continue;
    const why = bounceRefusal(project, id, local);
    if (why) {
      warnings.push(`${t.name} wasn’t rendered (${why})`);
      continue;
    }
    const which = mine.length > 1 ? ` (${i + 1} of ${mine.length})` : '';
    try {
      const copy = freezeCopy(project, id, local);
      const { channels, sampleRate } = await engineRender(copy.song, {
        from: 0,
        to: copy.to,
        tail: copy.tail,
        finish: false,
        loop: false,
        onProgress: (line) => onLine?.(`Rendering ${t.name} here${which}: ${line}`),
      }).done;
      const file = await keepRender(project.id, `${t.name} (rendered).wav`, channels, sampleRate);
      made.push({ track: id, key: freezeKey(project, id) ?? '', file });
    } catch (err) {
      warnings.push(`${t.name} couldn’t be rendered (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return { song: bounceWith(project, made), warnings };
}
