/**
 * The Piano Roll's clipboard: the selected notes copied (Ctrl+C) or cut (Ctrl+X), pasted (Ctrl+V) at
 * the playhead on the selected track, as the Score pastes its own. It's in memory, this tab's own. A
 * note pasted onto another track keeps its articulation where that track is offered the same one (its
 * list takes it), and plays on the instrument itself where it isn't.
 */
import { notesOnArticulations } from '@holo/agent/edits';
import { DIVISIONS, meterAt, type Note, newRegion, noteArticulation, type Op, PPQ, ticksPerBar } from '@holo/session';
import { engine } from '../audio/engine.ts';
import { apply, deleteNotes } from './actions.ts';
import { copied } from './last-copied.ts';
import { offersFor } from './note-shaping.ts';
import { store, toast } from './store.ts';

interface Held {
  /** Ticks from the first one's start; each note's articulation as its kind ("pizz"), or none. */
  notes: Note[];
  length: number;
}

let held: Held | null = null;

const count = (n: number) => (n === 1 ? 'one note' : `${n} notes`);

/** Copy the selected notes (and with `cut`, take them away): false when none are selected. */
export function copyRollNotes(cut = false): boolean {
  const s = store.get();
  const p = s.project;
  if (!p || !s.selectedNotes.length) return false;
  const wanted = new Set(s.selectedNotes);
  const found: Note[] = [];
  for (const t of p.tracks)
    for (const r of t.regions)
      for (const n of r.notes)
        if (wanted.has(n)) {
          const kind = noteArticulation(t, n.art);
          const { art: _, ...rest } = n;
          found.push(kind.suffix ? { ...rest, t: r.start + n.t, art: kind.kind } : { ...rest, t: r.start + n.t });
        }
  if (!found.length) return false;
  const start = Math.min(...found.map((n) => n.t));
  const end = Math.max(...found.map((n) => n.t + n.d));
  held = {
    notes: found.map((n) => ({ ...n, t: n.t - start })).sort((a, b) => a.t - b.t || a.p - b.p),
    length: end - start,
  };
  copied('notes', pasteRollNotes);
  if (cut) deleteNotes(s.selectedNotes);
  toast(`${cut ? 'Cut' : 'Copied'} ${count(found.length)}`, 'info', 1800);
  return true;
}

/** Paste what's copied at the playhead on the selected track: false with nothing copied. */
export function pasteRollNotes(): boolean {
  const s = store.get();
  const p = s.project;
  const track = p?.tracks.find((t) => t.id === s.selectedTrack);
  if (!p || !held) return false;
  if (!track || track.kind === 'audio') {
    toast('Select an instrument track to paste the notes on');
    return true;
  }
  const at = Math.max(0, Math.round(engine.positionTick()));
  const placed = held.notes.map((n) => ({ ...n, t: n.t + at }));
  // (on this track's own articulations: one it isn't offered plays on the instrument itself)
  const offers = offersFor(track);
  const offered = placed.map((n) => {
    if (!n.art || offers.some((o) => o.kind === n.art)) return n;
    const { art: _, ...rest } = n;
    return rest;
  });
  const on = notesOnArticulations(track, offers, offered);
  const notes = typeof on === 'string' ? placed.map(({ art: _, ...n }) => n) : on.notes;
  const end = at + held.length;
  const ops: Op[] = [];
  if (typeof on !== 'string' && on.list !== track.articulations)
    ops.push({ op: 'updateTrack', track: track.id, patch: { articulations: [...on.list] } });
  const inside = track.regions.find((r) => !r.audio && at >= r.start && at < r.start + r.length);
  const grid = DIVISIONS[s.grid] ?? PPQ / 4;
  let pasted: Note[];
  if (inside) {
    pasted = notes.map((n) => ({ ...n, t: n.t - inside.start }));
    if (end > inside.start + inside.length)
      ops.push({
        op: 'updateRegion',
        track: track.id,
        region: inside.id,
        patch: { length: Math.ceil((end - inside.start) / grid) * grid },
      });
    ops.push({ op: 'addNotes', track: track.id, region: inside.id, notes: pasted });
  } else {
    const bar = ticksPerBar(meterAt(p.meter, at));
    const from = Math.floor(at / bar) * bar;
    const region = newRegion(from, Math.max(bar, Math.ceil((end - from) / bar) * bar), '');
    pasted = notes.map((n) => ({ ...n, t: n.t - from }));
    ops.push({ op: 'addRegion', track: track.id, region: { ...region, notes: pasted } });
  }
  if (apply(ops, 'Paste Notes')) store.set({ selectedNotes: pasted });
  return true;
}
