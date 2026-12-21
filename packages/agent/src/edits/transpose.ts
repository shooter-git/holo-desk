/**
 * Transpose song: the whole song up or down in one step, as a songwriter does when the singer's range
 * turns out a tone lower than the demo. The notes of every pitched track (drums left alone), the key
 * and its changes, the chord symbols, and the key MIDI effects and Pitch Correction are set to (with
 * their key automation) all move by the same interval. Recordings keep their pitch, unless asked to
 * shift a one-line recording's notes, as the Notes view does.
 *
 * The studio's Transpose song… dialog, the agent's `song_set` (`transpose`) and `holo transpose` all
 * call `transposeSong`, so they make the same change and say the same about it.
 */
import { partDefaults, spellAs, transposeSpelling } from '@holo/score';
import {
  type AudioNotes,
  applyOps,
  isDrumTrack,
  type KeyPoint,
  keysOf,
  keyText,
  keyTonic,
  type Note,
  type NoteNotation,
  noteName,
  type Op,
  type Plugin,
  type Project,
  parseKey,
  pluginDef,
  shiftNotes,
  type Track,
  tickToBarBeat,
} from '@holo/session';
import { keyLetters, transposeChord } from './chords.ts';
import { outOfDateBy } from './freeze.ts';
import { type KitMap, playsHits } from './steps.ts';

/** The furthest a song is transposed at once, either way. */
export const TRANSPOSE_MOST = 12;

/**
 * Whether a track's notes are hits, not pitches: drums by either test HO[LO] has, the score's and MIDI
 * export's (`isDrumTrack`: its score says drums, Drum Synth, a kit or drum pack, a name like "Drums")
 * or the Step Grid's (`playsHits`: a drum preset, a sliced Sampler, a pack map with pads or unpitched
 * sounds). Moving them would put a kick on another pad. `map`: a sampled instrument's map, when known.
 */
export function isUnpitched(track: Track, map: KitMap | null): boolean {
  if (track.kind !== 'instrument') return false;
  return isDrumTrack(track) || playsHits(track.instrument, map);
}

/** What moves; each is on unless set false (recordings' lines: off unless set). */
export interface TransposeOptions {
  /** Notes on pitched tracks. */
  notes?: boolean;
  /** The key and its changes. */
  key?: boolean;
  /** The chord symbols. */
  chords?: boolean;
  /** The key that MIDI effects and Pitch Correction are set to, and its automation. */
  effects?: boolean;
  /** One-line recordings' notes (the Notes view's shift, read already): off unless true. */
  lines?: boolean;
  /** At six sharps or flats, which the new key is written with (F♯ major or G♭ major): sharps unless said. */
  spell?: 'sharp' | 'flat';
  /** The new first key exactly as chosen (transposing "to" a key): its spelling wins. */
  to?: Pick<KeyPoint, 'fifths' | 'mode'>;
}

export interface TransposeReport {
  semitones: number;
  /** The song's first key before and after (null: it has none). */
  from: string | null;
  to: string | null;
  /** Key changes later in the song, as they become ("E minor at bar 33"). */
  laterKeys: string[];
  /** Each track whose notes moved, and how many. */
  moved: { track: string; notes: number }[];
  /** Tracks left alone because they play hits (drums). */
  drums: string[];
  /** Chord symbols moved, and those left as written (N.C., "%", words). */
  chords: number;
  chordsKept: string[];
  /** Plugins whose key moved ("Harmonizer on Keys"). */
  effects: string[];
  /** Recordings' regions whose notes moved, and recordings left at their pitch (with why). */
  lines: string[];
  recordings: { track: string; why: string }[];
  /** Notes that would leave MIDI's 0–127: nothing is changed while there are any. */
  refused: { track: string; bars: string; high: boolean }[];
  /** Notes that move out of an instrument's usual range ("Violin: 3 notes below G3 (bars 12–14)"). */
  ranges: string[];
  /** Frozen tracks that play live, out of date, until frozen again. */
  frozen: string[];
}

/** A key's signature kept within six sharps or flats; at six, `lean` writes it with sharps or flats. */
export function keyWithin(fifths: number, lean: 'sharp' | 'flat' = 'sharp'): number {
  let x = fifths;
  while (x > 6) x -= 12;
  while (x < -6) x += 12;
  if (x === 6 && lean === 'flat') return -6;
  if (x === -6 && lean === 'sharp') return 6;
  return x;
}

const pc = (n: number): number => ((n % 12) + 12) % 12;
const tonicPc = (k: Pick<KeyPoint, 'fifths' | 'mode'>): number => {
  const tonic = parseKey(`${keyTonic(k)} major`);
  return pc((tonic?.fifths ?? 0) * 7);
};

/**
 * How far "to" a key is from the song's key, in semitones: the nearer way (`way` "near", up at a
 * tritone), or "up" or "down". Throws an Error that says why it can't: no key, the same key, or
 * another mode (a transpose keeps the mode: A minor goes to D minor, not D major).
 */
export function semitonesTo(
  project: Pick<Project, 'key' | 'keys'>,
  to: Pick<KeyPoint, 'fifths' | 'mode'>,
  way: 'near' | 'up' | 'down' = 'near',
): number {
  const first = keysOf(project)[0];
  if (!first) throw new Error('The song has no key to move from: say how many semitones instead');
  if (first.mode !== to.mode)
    throw new Error(
      `A transpose keeps the mode: the song is in ${keyText(first)}, so it goes to ${keyTonic(to)} ${first.mode}, not ${keyText(to)}`,
    );
  const up = pc(tonicPc(to) - tonicPc(first));
  if (up === 0) throw new Error(`The song is in ${keyText(first)} already`);
  if (way === 'up') return up;
  if (way === 'down') return up - 12;
  return up <= 6 ? up : up - 12;
}

const barsText = (bars: readonly number[]): string => {
  const lo = Math.min(...bars);
  const hi = Math.max(...bars);
  return lo === hi ? `bar ${lo}` : `bars ${lo}–${hi}`;
};

/** A count with its noun: "1 note", "3 notes". */
const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The key in force at a tick, and how it moves there: its letter steps and its new signature. */
interface KeyMove {
  tick: number;
  letters: number;
  key: Pick<KeyPoint, 'fifths' | 'mode'> | null;
}

/** A note moved, its spelling hint with it (kept while it still names the note's pitch). */
function moveNote(n: Note, semitones: number, letters: number): Note {
  const p = n.p + semitones;
  if (!n.n?.sp && !n.n?.tb) return { ...n, p };
  // (a tab position was for the old pitch: the score finds the string again)
  const { sp, tb: _tb, ...rest } = n.n;
  const written: NoteNotation = { ...rest };
  if (sp && sp[2] === n.p) {
    const moved = transposeSpelling(spellAs(n.p, sp[0]), semitones, letters);
    if (Math.abs(moved.alter) <= 2) written.sp = [moved.step, moved.alter, p];
  }
  const out: Note = { ...n, p };
  if (Object.keys(written).length) out.n = written;
  else delete out.n;
  return out;
}

/** Plugins on a channel with a key of their own (Harmonizer, Scale Quantizer, Chord Trigger, Pitch Correction). */
const keyed = (list: readonly Plugin[] | undefined): Plugin[] =>
  (list ?? []).filter((p) => pluginDef(p.type)?.params.some((d) => d.id === 'key' && d.max === 11));

/**
 * The whole song moved by `semitones` (−12 … 12): the operations that do it as one change, and what
 * it did, left alone, warns of and refuses. `mapOf` gives a sampled instrument's map, so a kit is
 * known as one. When `report.refused` has anything, `ops` is empty: nothing would be changed.
 */
export function transposeSong(
  project: Project,
  semitones: number,
  options: TransposeOptions = {},
  mapOf: (track: Track) => KitMap | null = () => null,
): { ops: Op[]; report: TransposeReport } {
  const s = Math.round(semitones);
  if (!Number.isFinite(semitones) || s !== semitones || Math.abs(s) > TRANSPOSE_MOST || s === 0)
    throw new Error(`A transpose is a whole number of semitones, from −${TRANSPOSE_MOST} to ${TRANSPOSE_MOST}, not 0`);
  const on = (k: keyof TransposeOptions) => options[k] !== false;
  const lean = options.spell ?? 'sharp';
  const keys = keysOf(project);
  const first = keys[0];

  // ---- the key: each point moved by the same interval, spelled within six sharps or flats ----
  // (transposing to a key: the first is as chosen, the others move by as much on the line of fifths)
  const by = options.to && first ? options.to.fifths - first.fifths : 7 * s;
  const shift = (k: KeyPoint, i: number): KeyPoint =>
    i === 0 && options.to ? { ...k, fifths: options.to.fifths } : { ...k, fifths: keyWithin(k.fifths + by, lean) };
  const newKeys = keys.map(shift);
  // where no key is set (before the first, or a song with none), as if in C major
  const plain = keyWithin(7 * s, lean);
  const moves: KeyMove[] = [
    { tick: Number.NEGATIVE_INFINITY, letters: keyLetters(s, plain), key: null },
    ...keys.map((k, i) => {
      const to = newKeys[i] as KeyPoint;
      return { tick: k.tick, letters: keyLetters(s, to.fifths - k.fifths), key: to };
    }),
  ];
  const moveAt = (tick: number): KeyMove => {
    let found = moves[0] as KeyMove;
    for (const m of moves) if (m.tick <= tick) found = m;
    return found;
  };
  const bar = (tick: number) => tickToBarBeat(project.meter, Math.max(0, tick)).bar;

  const report: TransposeReport = {
    semitones: s,
    from: first ? keyText(first) : null,
    to: first ? keyText(newKeys[0] as KeyPoint) : null,
    laterKeys: [],
    moved: [],
    drums: [],
    chords: 0,
    chordsKept: [],
    effects: [],
    lines: [],
    recordings: [],
    refused: [],
    ranges: [],
    frozen: [],
  };
  const ops: Op[] = [];

  // ---- notes ----
  for (const track of project.tracks) {
    if (track.kind === 'audio') {
      const recorded = track.regions.filter((r) => r.audio);
      if (!recorded.length) continue;
      if (!options.lines) {
        report.recordings.push({ track: track.name, why: 'a recording keeps its pitch' });
        continue;
      }
      let shifted = 0;
      for (const r of recorded) {
        const notes = r.audio?.notes as AudioNotes | undefined;
        if (notes?.mode !== 'mono' || !notes.n.length) continue;
        const next = shiftNotes(
          notes,
          notes.n.map((_n, i) => i),
          s,
        );
        if (next === notes) continue;
        ops.push({
          op: 'updateRegion',
          track: track.id,
          region: r.id,
          patch: { audio: { ...(r.audio as NonNullable<typeof r.audio>), notes: next } },
        });
        shifted++;
        report.lines.push(r.name ? `${track.name} (${r.name})` : track.name);
      }
      if (shifted < recorded.length)
        report.recordings.push({
          track: track.name,
          why: shifted
            ? "its other recordings aren't read as one line"
            : 'not read as one line (its notes are found in the Notes view: a sung or played line, not chords)',
        });
      continue;
    }
    if (!on('notes')) continue;
    const midi = track.regions.filter((r) => !r.audio && r.notes.length);
    if (!midi.length) continue;
    if (isUnpitched(track, mapOf(track))) {
      report.drums.push(track.name);
      continue;
    }
    const pitches = midi.flatMap((r) => r.notes.map((n) => n.p));
    const range = partDefaults(track, pitches).range;
    let moved = 0;
    const out: { high: boolean; bars: number[] }[] = [];
    const low: number[] = [];
    const high: number[] = [];
    const trackOps: Op[] = [];
    for (const r of midi) {
      const notes = r.notes.map((n) => {
        const tick = r.start + n.t;
        const p = n.p + s;
        if (p < 0 || p > 127) out.push({ high: p > 127, bars: [bar(tick)] });
        if (range) {
          const [lo, hi] = range;
          const was = n.p >= lo - 2 && n.p <= hi + 2;
          if (was && p < lo - 2) low.push(bar(tick));
          if (was && p > hi + 2) high.push(bar(tick));
        }
        moved++;
        return moveNote(n, s, moveAt(tick).letters);
      });
      trackOps.push({ op: 'setNotes', track: track.id, region: r.id, notes });
    }
    if (out.length) {
      for (const way of [true, false]) {
        const bars = out.filter((o) => o.high === way).flatMap((o) => o.bars);
        if (bars.length) report.refused.push({ track: track.name, bars: barsText(bars), high: way });
      }
      continue;
    }
    ops.push(...trackOps);
    report.moved.push({ track: track.name, notes: moved });
    if (range && low.length)
      report.ranges.push(`${track.name}: ${count(low.length, 'note')} below ${noteName(range[0])} (${barsText(low)})`);
    if (range && high.length)
      report.ranges.push(
        `${track.name}: ${count(high.length, 'note')} above ${noteName(range[1])} (${barsText(high)})`,
      );
  }

  // ---- the key, the chords and the plugins' keys ----
  const patch: { keys?: KeyPoint[]; key?: string | null; chords?: Project['chords'] } = {};
  if (on('key') && first) {
    patch.keys = newKeys;
    // the song's own words for its key kept, with the new tonic: "E harmonic minor" → "F# harmonic minor"
    const was = parseKey(project.key);
    const words = project.key?.trim() ?? '';
    const named = /^([A-Ga-g][#b♯♭]*)(.*)$/.exec(words);
    const to = newKeys[0] as KeyPoint;
    if (was && first.tick === 0 && was.fifths === first.fifths && was.mode === first.mode && named)
      patch.key = `${keyTonic(to)}${named[2] ?? ''}`;
    report.laterKeys = newKeys.slice(1).map((k) => `${keyText(k)} at bar ${bar(k.tick)}`);
  } else if (first) {
    report.to = report.from;
  }
  if (on('chords') && project.chords.length) {
    const chords = project.chords.map((c) => {
      const m = moveAt(c.tick);
      const moved = transposeChord(c.symbol, s, m.letters, m.key);
      if (moved === null) {
        report.chordsKept.push(c.symbol);
        return c;
      }
      report.chords++;
      return { ...c, symbol: moved };
    });
    if (report.chords) patch.chords = chords;
  }
  if (Object.keys(patch).length) ops.unshift({ op: 'setProject', patch });

  if (on('effects')) {
    const channels: {
      id: string;
      name: string;
      inserts: Plugin[];
      midi: Plugin[];
      automation: Track['channel']['automation'];
    }[] = [
      ...project.tracks.map((t) => ({
        id: t.id,
        name: t.name,
        inserts: t.channel.inserts,
        midi: t.midiFx ?? [],
        automation: t.channel.automation,
      })),
      ...project.buses.map((b) => ({
        id: b.id,
        name: b.name,
        inserts: b.channel.inserts,
        midi: [],
        automation: b.channel.automation,
      })),
      {
        id: 'master',
        name: 'Stereo Out',
        inserts: project.master.inserts,
        midi: [],
        automation: project.master.automation,
      },
    ];
    for (const ch of channels) {
      for (const p of [...keyed(ch.midi), ...keyed(ch.inserts)]) {
        const def = pluginDef(p.type);
        const now = p.params.key ?? def?.params.find((d) => d.id === 'key')?.default ?? 0;
        ops.push({ op: 'updatePlugin', target: ch.id, plugin: p.id, patch: { params: { key: pc(now + s) } } });
        const lane = ch.automation?.find((a) => a.param === `fx:${p.id}:key`);
        if (lane?.points.length)
          ops.push({
            op: 'setAutomation',
            target: ch.id,
            param: lane.param,
            points: lane.points.map(([t, v]): [number, number] => [t, pc(Math.round(v) + s)]),
            mode: lane.mode,
          });
        report.effects.push(`${def?.name ?? p.type} on ${ch.name}`);
      }
    }
  }

  if (report.refused.length) return { ops: [], report };
  if (ops.length) {
    try {
      report.frozen = outOfDateBy(project, applyOps(project, ops)).map((t) => t.name);
    } catch {
      // (the song takes them as one change; what this side makes of it doesn't matter here)
    }
  }
  return { ops, report };
}

/** A transpose's label for undo: "Transpose song +2 (to D major)". */
export function transposeLabel(report: Pick<TransposeReport, 'semitones' | 'to' | 'from'>): string {
  const by = `${report.semitones > 0 ? '+' : '−'}${Math.abs(report.semitones)}`;
  return `Transpose song ${by}${report.to && report.to !== report.from ? ` (to ${report.to})` : ''}`;
}

const list = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/** Why a transpose can't be made, in words; null when it can. */
export function transposeRefusal(report: TransposeReport): string | null {
  if (!report.refused.length) return null;
  const by = `${report.semitones > 0 ? 'up' : 'down'} ${Math.abs(report.semitones)}`;
  const where = report.refused.map((r) => `${r.track} (${r.bars}, ${r.high ? 'above G9' : 'below C-1'})`);
  return `Can't transpose ${by}: notes would leave MIDI's range (0–127) on ${list(where)}. Move those notes an octave first, or transpose the other way.`;
}

/** What a transpose did, left alone and warns of, as a few lines: what the agent and `holo transpose` say. */
export function transposeLines(report: TransposeReport): string[] {
  const lines: string[] = [];
  const notes = report.moved.reduce((n, m) => n + m.notes, 0);
  const what: string[] = [];
  if (notes) what.push(`${count(notes, 'note')} on ${list(report.moved.map((m) => m.track))}`);
  if (report.to && report.to !== report.from)
    what.push(
      `the key ${report.from} → ${report.to}${report.laterKeys.length ? ` (and its changes: ${report.laterKeys.join(', ')})` : ''}`,
    );
  if (report.chords) what.push(count(report.chords, 'chord symbol'));
  if (report.effects.length) what.push(`the key of ${list(report.effects)}`);
  if (report.lines.length) what.push(`the sung or played line of ${list(report.lines)}`);
  lines.push(`${transposeLabel(report)}: ${what.length ? list(what) : 'nothing to move'}.`);
  if (report.drums.length) lines.push(`Left alone (drums: their keys are pads): ${list(report.drums)}.`);
  if (report.chordsKept.length)
    lines.push(
      `Chord symbols left as written (not chords): ${list([...new Set(report.chordsKept)].map((c) => `"${c}"`))}.`,
    );
  if (report.recordings.length)
    lines.push(`Recordings at their own pitch: ${list(report.recordings.map((r) => `${r.track} (${r.why})`))}.`);
  if (report.ranges.length) lines.push(`Out of the usual range now: ${report.ranges.join('; ')}.`);
  if (report.frozen.length) lines.push(`Frozen, playing live until frozen again: ${list(report.frozen)}.`);
  return lines;
}
