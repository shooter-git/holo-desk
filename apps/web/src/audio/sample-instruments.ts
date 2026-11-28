/**
 * Sampler instruments into the audio thread: each is one of the song's own audio files, decoded at
 * the audio thread's rate and built into the sampler its settings ask for (@holo/engine's
 * buildSampleSampler). A setting moved makes a new sound of the same audio, built again here; the
 * engine lets the old one go.
 */
import { buildSampleSampler } from '@holo/engine';
import { type Project, type SampleInstrument, sampleKey, sampleKeyFile } from '@holo/session';
import { engine } from './engine.ts';
import { audioFiles } from './files.ts';

/** The Sampler instruments the song has now, by the key the engine knows each by. */
const wanted = new Map<string, { project: string; inst: SampleInstrument }>();
const loading = new Set<string>();
/** What went wrong loading one, by its file (shown in its window). */
export const sampleErrors = new Map<string, string>();
const listeners = new Set<() => void>();
export const onSampleLoaded = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

function load(key: string): void {
  const ctx = engine.ctx;
  const want = wanted.get(key);
  if (!ctx || !want || loading.has(key) || engine.hasSampler(key)) return;
  loading.add(key);
  audioFiles
    .load(want.project, { file: want.inst.file, stretch: 1 }, ctx)
    .then((channels) => {
      // still the sound the song plays, on the audio thread it was decoded for?
      if (engine.ctx !== ctx || !wanted.has(key)) return;
      engine.addSampler(buildSampleSampler(want.inst, channels, ctx.sampleRate), ctx.sampleRate);
      sampleErrors.delete(want.inst.file);
    })
    .catch((err: unknown) => {
      sampleErrors.set(want.inst.file, err instanceof Error ? err.message : String(err));
    })
    .finally(() => {
      loading.delete(key);
      for (const fn of listeners) fn();
    });
}

/** The song's Sampler instruments, loaded where they aren't yet (an inactive track's aren't: it isn't heard). */
export function loadSampleInstruments(project: Project): void {
  wanted.clear();
  for (const t of project.tracks) {
    if (t.inactive) continue;
    for (const inst of [t.instrument, ...t.articulations.map((a) => a.instrument)]) {
      if (inst.type !== 'sample' || !inst.file) continue;
      wanted.set(sampleKey(inst), { project: project.id, inst });
    }
  }
  audioFiles.know(project.files ?? []);
  for (const key of wanted.keys()) load(key);
}

// a new audio thread needs them again
engine.onRestart((keys) => {
  for (const key of keys) if (sampleKeyFile(key)) load(key);
});
