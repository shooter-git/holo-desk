/**
 * Note names and a small text notation for writing notes quickly (the AI uses it, and so can you):
 *
 *     "D5:1 | B5:2 A5:1 F#5:1 A5:2 | r:3 (D4 F#4 A4):3"
 *
 *  - NOTE:DUR is a note, r:DUR a rest, (A B C):DUR a chord; "|" is only for reading
 *  - a suffix ! accents the note, ? makes it a ghost (soft), ~ ties it into the next same pitch
 *  - durations count a unit you choose (an eighth, a sixteenth…) and may be 1/2 or 1.5
 *  - a velocity can be given per note: E4:2@96
 *  - a sharp or flat is kept as written on the score (Bb4 stays B♭, A#4 stays A♯)
 *  - [pizz] puts the notes after it on Pizzicato, until another: [arco] (the instrument's own),
 *    [pizz], [spic], [trem], [stac], [marc], [fp] (articulations.ts; their names work too, [pizzicato])
 *
 * Note names are scientific pitch (middle C, MIDI 60, is C4) unless you ask for middle C to be
 * named C3.
 */
import { ARTICULATIONS, findArticulationKind } from './articulations.ts';
import type { Note } from './types.ts';

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export type MiddleC = 'C4' | 'C3';

const octaveShift = (middleC: MiddleC) => (middleC === 'C3' ? 2 : 1);

export function noteName(pitch: number, middleC: MiddleC = 'C4'): string {
  const p = Math.round(pitch);
  const cents = Math.round((pitch - p) * 100);
  const name = `${SHARPS[((p % 12) + 12) % 12]}${Math.floor(p / 12) - octaveShift(middleC)}`;
  return cents ? `${name}${cents > 0 ? '+' : ''}${cents}c` : name;
}

/** "C#4", "Db4", "Bb-1", "E4+25c"; or a plain MIDI number "61". */
export function parseNoteName(text: string, middleC: MiddleC = 'C4'): number {
  return parseSpelledName(text, middleC).p;
}

const STEPS = 'CDEFGAB';

/**
 * A note name with how it was spelled: the pitch, and [letter 0–6, accidental, pitch] for a name
 * written with a letter (a plain MIDI number has no spelling). The score keeps the spelling.
 */
export function parseSpelledName(text: string, middleC: MiddleC = 'C4'): { p: number; sp?: [number, number, number] } {
  if (/^\d+(\.\d+)?$/.test(text)) return { p: Number(text) };
  const m = /^([A-Ga-g])([#b♯♭]*)(-?\d+)(?:([+-]\d+)c)?$/.exec(text.trim());
  if (!m) throw new Error(`Not a note name: "${text}"`);
  const [, letter = 'C', accidentals = '', octave = '4', cents] = m;
  let alter = 0;
  for (const a of accidentals) alter += a === '#' || a === '♯' ? 1 : -1;
  const pc = (LETTER[letter.toUpperCase()] ?? 0) + alter;
  const p = (Number(octave) + octaveShift(middleC)) * 12 + pc + (cents ? Number(cents) / 100 : 0);
  return { p, sp: [STEPS.indexOf(letter.toUpperCase()), alter, p] };
}

function parseDuration(s: string): number {
  if (s.includes('/')) {
    const [a = '0', b = '1'] = s.split('/');
    return Number(a) / Number(b);
  }
  return Number(s);
}

export interface ParseOptions {
  /** Ticks per notation unit (e.g. 480 for eighths at 960 PPQ). */
  unit: number;
  /** Tick of the first note. */
  start?: number;
  /** Velocity of an unmarked note. */
  velocity?: number;
  middleC?: MiddleC;
  /** Fraction of each duration a note sounds (1 = legato). */
  gate?: number;
}

/**
 * Notes from the notation. A note after an articulation marker ([pizz]) carries that articulation's
 * kind as its `art` ("pizz"): the writer puts it on the track's own articulation of that kind.
 */
export function parseNotation(text: string, options: ParseOptions): Note[] {
  const { unit, start = 0, velocity = 90, middleC = 'C4', gate = 1 } = options;
  const notes: Note[] = [];
  const open = new Map<number, Note>();
  let t = start;
  let art: string | undefined;
  const tokens = text.match(/\([^)]*\)\S*|\S+/g) ?? [];
  for (const raw of tokens) {
    if (raw === '|') continue;
    const marker = /^\[([^\]]*)\]$/.exec(raw);
    if (marker) {
      const kind = findArticulationKind(marker[1] ?? '');
      if (!kind)
        throw new Error(`"${raw}" isn't an articulation: ${ARTICULATIONS.map((a) => `[${a.kind}]`).join(', ')}`);
      art = kind.suffix ? kind.kind : undefined;
      continue;
    }
    let token = raw;
    let accent = 0;
    let tie = false;
    let vel = velocity;
    const velMatch = /@(\d+)$/.exec(token);
    if (velMatch) {
      vel = Number(velMatch[1]);
      token = token.slice(0, velMatch.index);
    }
    while (/[!?~]$/.test(token)) {
      const c = token[token.length - 1];
      if (c === '!') accent += 20;
      else if (c === '?') accent -= 35;
      else tie = true;
      token = token.slice(0, -1);
    }
    const colon = token.lastIndexOf(':');
    if (colon < 0) throw new Error(`"${raw}" needs a duration, like ${raw}:1`);
    const head = token.slice(0, colon);
    const d = parseDuration(token.slice(colon + 1)) * unit;
    if (!Number.isFinite(d) || d <= 0) throw new Error(`Bad duration in "${raw}"`);
    if (head !== 'r') {
      const pitches = head.startsWith('(') ? head.slice(1, -1).trim().split(/\s+/) : [head];
      for (const name of pitches) {
        const { p, sp } = parseSpelledName(name, middleC);
        const v = Math.max(1, Math.min(127, vel + accent));
        const held = open.get(p);
        if (held && held.t + held.d === t) {
          held.d += d;
          if (!tie) open.delete(p);
          continue;
        }
        const note: Note = art ? { t, d, p, v, art } : { t, d, p, v };
        // a sharp or a flat is kept as written; a plain letter is spelled by the key on the score
        if (sp && sp[1] !== 0) note.n = { sp };
        notes.push(note);
        if (tie) open.set(p, note);
      }
    }
    t += d;
  }
  if (gate < 1) for (const n of notes) n.d = Math.max(1, Math.round(n.d * gate));
  return notes;
}

/**
 * Notes back to the notation (chords grouped, rests filled), in a unit of `unit` ticks. With `kindOf`
 * (a note's articulation's kind, "arco" for none), a marker goes before each change of articulation.
 */
export function formatNotation(
  notes: readonly Note[],
  unit: number,
  start = 0,
  middleC: MiddleC = 'C4',
  kindOf?: (n: Note) => string,
): string {
  const sorted = notes.slice().sort((a, b) => a.t - b.t || a.p - b.p);
  const out: string[] = [];
  let t = start;
  let art = 'arco';
  const fmt = (ticks: number) => {
    const n = ticks / unit;
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
  };
  for (let i = 0; i < sorted.length; ) {
    const first = sorted[i] as Note;
    const group: Note[] = [];
    while (i < sorted.length && (sorted[i] as Note).t === first.t) group.push(sorted[i++] as Note);
    if (first.t > t) out.push(`r:${fmt(first.t - t)}`);
    if (kindOf) {
      const kind = kindOf(first);
      if (kind !== art) out.push(`[${kind}]`);
      art = kind;
    }
    const d = Math.min(...group.map((n) => n.d));
    const names = group.map((n) => noteName(n.p, middleC));
    out.push(group.length > 1 ? `(${names.join(' ')}):${fmt(d)}` : `${names[0]}:${fmt(d)}`);
    t = Math.max(t, first.t + d);
  }
  return out.join(' ');
}
