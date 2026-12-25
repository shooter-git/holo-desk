/**
 * Your presets in the studio: read from the host (`/api/presets`), so a preset saved on one device is
 * on the others. Read when the studio starts, again whenever its window comes back into view, and after
 * each change made here. Saving, renaming and deleting go to the host; using one is an edit of the
 * song (edits/presets.ts), one undo step.
 */
import {
  chainPlugins,
  effectPatch,
  type NewPreset,
  type Preset,
  type PresetKind,
  yourSoundTrack,
} from '@holo/agent/edits';
import { newPlugin, type Op, type Plugin } from '@holo/session';
import { useSyncExternalStore } from 'react';
import { apply, selectTrack } from './actions.ts';
import { store, toast } from './store.ts';

let presets: Preset[] = [];
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};

/** Your presets as last read. */
export const yourPresets = (): Preset[] => presets;

/** Your presets, read again from the host (quietly: a host out of reach keeps the last list). */
export async function readPresets(): Promise<Preset[]> {
  try {
    const res = await fetch('/api/presets');
    if (res.ok) {
      presets = (await res.json()) as Preset[];
      changed();
    }
  } catch {
    // (offline: the list as it was)
  }
  return presets;
}

let watching = false;
/** Read now, and whenever the studio comes back into view (another device may have saved one). */
export function watchPresets(): void {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  void readPresets();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void readPresets();
  });
}

/** Your presets of a kind (and a type), kept current in a component. */
export function usePresets(kind?: PresetKind, type?: string): Preset[] {
  const all = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      watchPresets();
      return () => listeners.delete(l);
    },
    yourPresets,
    yourPresets,
  );
  return all.filter((p) => (!kind || p.kind === kind) && (!type || p.type === type));
}

async function send<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', what?: unknown): Promise<T> {
  // (said to be JSON only when there is some: the host refuses an empty body that claims to be, a delete's)
  const sent =
    what === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) };
  const res = await fetch(path, { method, ...sent });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HO[LO] didn’t keep it (${res.status})`);
  return body;
}

/** A name asked for (the studio's own prompt), or null when it's let go. */
export function askName(what: string, start: string): string | null {
  const name = window.prompt(what, start)?.trim();
  return name ? name.slice(0, 80) : null;
}

/** A preset saved on the host (one of the same kind, type and name is replaced), then read again. */
export async function savePreset(p: NewPreset): Promise<void> {
  try {
    const kept = await send<Preset>('/api/presets', 'POST', p);
    await readPresets();
    toast(`Saved ${kept.name}: in every song, on every device`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

export async function renamePreset(p: Preset): Promise<void> {
  const name = askName('A new name', p.name);
  if (!name || name === p.name) return;
  try {
    await send(`/api/presets/${p.id}`, 'PATCH', { name });
    await readPresets();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

export async function deletePreset(p: Preset): Promise<void> {
  if (!window.confirm(`Delete ${p.name}? It goes from every song's list, on every device.`)) return;
  try {
    await send(`/api/presets/${p.id}`, 'DELETE');
    await readPresets();
    toast(`Deleted ${p.name}`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/** An effect preset of yours on a plugin: one undo step. */
export function applyEffectPreset(target: string, plugin: Plugin, preset: Preset, name: string): void {
  try {
    apply(
      [{ op: 'updatePlugin', target, plugin: plugin.id, patch: effectPatch(plugin, preset) }],
      `${name}: ${preset.name}`,
    );
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/** A chain of yours added to a channel, after what's there. */
export function addYourChain(target: string, preset: Preset): void {
  const slot = preset.type === 'midiFx' ? 'midiFx' : 'inserts';
  const ops: Op[] = chainPlugins(preset, newPlugin).map((plugin) => ({ op: 'addPlugin', target, slot, plugin }));
  apply(ops, `Chain: ${preset.name}`);
}

/** A sound of yours as a new track under the selected one. */
export function addYourSound(preset: Preset): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  const index = s.selectedTrack ? p.tracks.findIndex((t) => t.id === s.selectedTrack) + 1 : p.tracks.length;
  try {
    const { ops, track } = yourSoundTrack(p, preset, { index });
    apply(ops, 'New Track');
    selectTrack(track.id);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}
