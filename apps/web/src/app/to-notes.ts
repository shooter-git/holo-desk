/**
 * Turn into notes, from the Mixer's MIDI-effect slot and the effect's window: what a track's MIDI
 * effect plays (the Session Drummer's hits, an arpeggio…) written as its notes, over the cycle while
 * it's on, else the track's regions (else the song), and the effect bypassed: one undo step, so Undo
 * brings it back. The agent's `fx` to_notes and `holo fx to-notes` run the same (@holo/agent/edits).
 */
import { TO_NOTES, toNotesOps, toNotesRefusal, toNotesSpan } from '@holo/agent/edits';
import { meterAt, type Plugin, pluginDef, projectEnd, ticksPerBar } from '@holo/session';
import { apply } from './actions.ts';
import { store, toast } from './store.ts';

/** Whether a plugin on a target can be turned into notes (a MIDI effect on a track). */
export function turnsIntoNotes(target: string, plugin: Plugin): boolean {
  const p = store.get().project;
  return (
    !!p?.tracks.some((t) => t.id === target && t.midiFx.includes(plugin)) &&
    (TO_NOTES as readonly string[]).includes(plugin.type)
  );
}

export function turnIntoNotes(target: string, pluginId: string): void {
  const p = store.get().project;
  const track = p?.tracks.find((t) => t.id === target);
  const plugin = track?.midiFx.find((x) => x.id === pluginId);
  if (!p || !track || !plugin) return;
  const refusal = toNotesRefusal(track, plugin);
  if (refusal) {
    toast(refusal);
    return;
  }
  const span = toNotesSpan(p, track) ?? {
    from: 0,
    to: Math.max(projectEnd(p), ticksPerBar(meterAt(p.meter, 0)) * 4),
  };
  const name = pluginDef(plugin.type)?.name ?? plugin.type;
  const { ops, notes } = toNotesOps(p, track, plugin, span);
  if (apply(ops, `${name} into notes`))
    toast(`${name}: ${notes} note${notes === 1 ? '' : 's'}, the effect bypassed (Undo brings it back)`);
}
