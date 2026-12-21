/**
 * Bringing what the user attached into the song (`import`): a recording onto an audio track (a new one,
 * or one the song has), or a MIDI or MusicXML file as tracks of notes, fitted to the song by
 * `mergeOps` (@holo/session). HO[LO] makes the recording one of the song's files (as WAV) or reads the
 * file into notes; the tool then sends the changes as one batch, one undo step with the rest of the
 * request. A recording only a browser can decode is converted by the studio, which can take longer than
 * a call: then the tool says so, and the same call again carries on.
 *
 * A sung, hummed or played line comes in as notes too (`as: "notes"`): its notes found on the host
 * (measure `melody`), read as a melody (edits/melody.ts) at the song's tempo (or setting it: `tempo`
 * adopt), moved into the song's key unless told otherwise, and merged as a MIDI file is.
 */
import { pickupWords, readMelody, type SungNote } from '@holo/score';
import {
  type AudioFile,
  applyOp,
  barLineBefore,
  barToTick,
  bpmAt,
  formatBarBeat,
  keyAt,
  keysOf,
  keyText,
  MergeError,
  mergeOps,
  meterAt,
  newAudioTrack,
  newRegion,
  newTrackColor,
  noteName,
  type Op,
  type Project,
  type ProjectPatch,
  playedTimes,
  playMap,
  secondsToTick,
  ticksPerBar,
  tickToSeconds,
} from '@holo/session';
import { ApiError, type ImportAnswer, type MeasureBody } from '../api.ts';
import { fitProject } from '../edits/fit-instruments.ts';
import { linesUpClearly, matchRecording, oneTempo, readingWords } from '../edits/match-recording.ts';
import { heardPoorlyLine, keyMove, melodySong } from '../edits/melody.ts';
import { sections, sectionsNamed } from '../edits/sections.ts';
import {
  barOf,
  barsText,
  change,
  getAttachment,
  HOST_DECODES,
  need,
  num,
  plural,
  position,
  str,
  type Tool,
  type ToolContext,
  ToolError,
  type ToolResult,
  trackRef,
} from './common.ts';
import { readRecording } from './regions.ts';

/** An attachment's id, as HO[LO] makes them. */
const ATTACHMENT_ID = /^att_[0-9a-f]{12}$/;

/** Where something goes: a position (bar.beat), or a section's name ("Verse 2"), at its first bar. */
function where(song: Project, text: string): { tick: number; section?: string } {
  const t = text.trim();
  if (!/^[a-z]/i.test(t) || /^t:/i.test(t)) return { tick: position(song, t, 'at') };
  const all = sections(song);
  const found = sectionsNamed(all, t);
  const listed = all
    .filter((s) => s.name)
    .map((s) => `"${s.name}" (${barsText(song, s.from, s.to)})`)
    .join(', ');
  if (!found.length)
    throw new ToolError(
      `"${t}" is neither a position (bar.beat, e.g. "17") nor a section. The sections: ${listed || 'none (no markers)'}`,
    );
  if (found.length > 1)
    throw new ToolError(
      `${found.length} sections are named "${t}": say which, "${t} 1" … "${t} ${found.length}" (${listed})`,
    );
  const s = found[0] as (typeof found)[number];
  return { tick: s.from, section: t };
}

/** What HO[LO] made of the attachment, or a plain reason it couldn't. */
async function bring(ctx: ToolContext, id: string): Promise<ImportAnswer> {
  if (!ATTACHMENT_ID.test(id))
    throw new ToolError(`"${id}" isn't an attachment's id: they look like att_0123456789ab, as the request lists them`);
  try {
    return await ctx.api.importAttachment(id);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    if (err.status === 404)
      throw new ToolError(
        `Attachment ${id} is gone: HO[LO] keeps attachments for 7 days (or there was never one with that id). Ask the user to attach it again.`,
      );
    if (err.status === 403 && /attachment/i.test(err.message))
      throw new ToolError(
        `Attachment ${id} isn't this conversation's: you can import only what was attached to this song's requests in it.`,
      );
    // a picture or a text, a file it can't read, a studio that couldn't convert it: said as HO[LO] says it
    if (err.status === 400 || err.status === 409 || err.status === 415) throw new ToolError(err.message);
    throw err;
  }
}

/** The parts asked for: names, or numbers from 1. */
function partsOf(raw: unknown): (string | number)[] | undefined {
  if (raw === undefined) return undefined;
  const list = raw as unknown[];
  if (
    !list.every(
      (p) => (typeof p === 'string' && p.trim() && p.length <= 80) || (Number.isInteger(p) && (p as number) > 0),
    )
  )
    throw new ToolError(
      '"parts" are the names of the file\'s parts or their numbers from 1, e.g. ["Violin I", "Cello"] or [1, 3]',
    );
  return list.length ? (list as (string | number)[]) : undefined;
}

const channelsText = (n: number) => (n === 1 ? 'mono' : n === 2 ? 'stereo' : `${n} channels`);

/** A recording as a region from `at`, on the audio track named or a new one. */
/** The song's tempo and key taken from a recording just placed, when it's all there is in it; else what it was heard as. */
async function adoptRecording(ctx: ToolContext, before: Project, track: string, region: string): Promise<string> {
  const read = await readRecording(ctx, track, region);
  if ('pending' in read)
    return 'Its tempo and key are still being read: regions "match" sets the song to them once they are (it waits up to 40 s a call).';
  const r = read.reading;
  const heard = `Heard: ${readingWords(r)}`;
  if (before.tracks.some((t) => t.regions.length))
    return `${heard} The song has other parts, so its tempo and key are kept: regions "match" sets it to this recording.`;
  const now = await ctx.api.song();
  try {
    const match = matchRecording(now, region, r, {
      bpm: r.steady && oneTempo(now) ? r.bpm : null,
      key: r.keySure && r.key ? r.key.text : null,
      lineUp: linesUpClearly(r, r.bpm),
    });
    await change(ctx, now, match.ops, match.label);
    return `${match.said} ${heard}`;
  } catch {
    return `${heard} There was nothing to take from it.`;
  }
}

async function placeRecording(
  ctx: ToolContext,
  song: Project,
  file: AudioFile,
  how: 'copied' | 'converted' | 'studio',
  at: number,
  track: string | undefined,
  name: string | undefined,
  extra: string[],
  adopt = false,
): Promise<ToolResult> {
  const target = track ? trackRef(song, track) : null;
  if (target && target.kind !== 'audio')
    throw new ToolError(
      `"${target.name}" is an instrument track: a recording goes on an audio track (name one, or leave "track" out for a new one)`,
    );
  const label = name?.trim() || file.name.replace(/\.[^.]+$/, '') || 'Audio';
  const ops: Op[] = [{ op: 'addFile', file }];
  let onto = target;
  if (!onto) {
    onto = newAudioTrack(
      label,
      newTrackColor(song.tracks, { kind: 'audio', instrument: { type: 'none' }, name: label }),
    );
    ops.push({ op: 'addTrack', track: onto });
  }
  const end = Math.max(at + 1, Math.round(secondsToTick(song.tempo, tickToSeconds(song.tempo, at) + file.seconds)));
  const region = newRegion(at, end - at, label);
  region.audio = { file: file.id, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
  ops.push({ op: 'addRegion', track: onto.id, region });
  await change(ctx, song, ops, `Import ${file.name}`);
  const overlaps = target
    ? target.regions.filter((r) => r.start < end && at < r.start + r.length && r.id !== region.id).length
    : 0;
  const lines = [
    `Imported "${file.name}" (${file.seconds.toFixed(1)} s, ${Math.round(file.rate / 100) / 10} kHz ${channelsText(file.channels)}${how === 'copied' ? '' : ', kept as WAV'}) onto ${target ? `"${onto.name}"` : `a new audio track "${onto.name}" (${onto.id})`}: region ${region.id} "${label}", ${formatBarBeat(song.meter, at)} to ${formatBarBeat(song.meter, end)}.`,
  ];
  if (overlaps)
    lines.push(
      `It overlaps ${plural(overlaps, 'region')} already on "${onto.name}": where takes overlap, the later one plays.`,
    );
  lines.push(...extra);
  // asked to take its tempo: an empty song is matched to it; in one with something in it, it's only said
  if (adopt) lines.push(await adoptRecording(ctx, song, onto.id, region.id));
  return { text: lines.join('\n'), progress: `Imported ${file.name} on ${onto.name}, ${barsText(song, at, end)}` };
}

// ---- a sung or played line, as notes ----

/** A key reading this sure (a correlation) is set on a new song, and named without "perhaps". */
const SURE_KEY = 0.55;
/** A sung tempo this far from the song's (a share) is said: the line plays faster or slower than sung. */
const TEMPO_APART = 0.08;

interface Line {
  name: string;
  notes: SungNote[];
  /** What was heard poorly in it, as the host says it (none: it was heard clearly). */
  heard?: string;
}

const AGAIN =
  'Call import again with the same arguments: it carries on (each call waits up to 40 s). Meanwhile, tell the user if it is long.';

/**
 * A recording's notes as a line, found on the host (measure `melody`); why to call again; or null when
 * the attachment isn't a recording (a MIDI file or a score: notes already).
 */
async function lineOf(ctx: ToolContext, id: string): Promise<Line | { pending: string } | null> {
  const a = await getAttachment(ctx, id);
  if (a.type === 'audio/midi' || !a.type.startsWith('audio/')) return null;
  let body: MeasureBody = { what: 'melody', attachment: id };
  if (!HOST_DECODES.has(a.type)) {
    // (MP3, Ogg, M4A) made WAV by the studio first, as a recording's import is (one of the song's files, not placed)
    const brought = await bring(ctx, id);
    if (!brought.done) return { pending: `${brought.line}. ${AGAIN}` };
    if (brought.kind !== 'audio') return null;
    body = { what: 'melody', audio: brought.file.id };
  }
  let m: Awaited<ReturnType<ToolContext['api']['measure']>>;
  try {
    m = await ctx.api.measure(body);
  } catch (err) {
    if (err instanceof ApiError && [400, 403, 404, 415, 422].includes(err.status))
      throw new ToolError(
        `${a.name} couldn't be read as notes: ${err.message.replace(/^The measurement failed: /, '')}`,
      );
    throw err;
  }
  if (!m.done)
    return {
      pending: `Still finding the notes in ${a.name}: ${Math.round(m.progress * 100)}% done (${m.stage}). ${AGAIN}`,
    };
  if (m.result.kind !== 'melody') throw new ToolError(`HO[LO] answered with something other than ${a.name}'s notes`);
  const heard = m.result.quality?.words;
  return { name: a.name, notes: m.result.notes, ...(heard ? { heard } : {}) };
}

/** −6…5 semitones, the nearer way round. */
const nearestShift = (k: number) => ((((k + 6) % 12) + 12) % 12) - 6;

/** "up 3 semitones", "down an octave". */
function moveWords(shift: number): string {
  const n = Math.abs(shift);
  const size = n === 12 ? 'an octave' : n === 24 ? 'two octaves' : plural(n, 'semitone');
  return `${shift > 0 ? 'up' : 'down'} ${size}`;
}

/** How a move was asked for: into the song's key (the default), not at all, or by semitones. */
function transposeOf(raw: string | undefined): 'key' | 'none' | number {
  const t = raw?.trim().toLowerCase();
  if (!t || t === 'key') return 'key';
  if (t === 'none' || t === '0') return t === '0' ? 0 : 'none';
  const n = Number(t);
  if (!Number.isInteger(n) || Math.abs(n) > 24)
    throw new ToolError('"transpose" is "key", "none", or whole semitones from -24 to 24 (e.g. "-12", "5")');
  return n;
}

interface MelodyPlacing {
  atText: string | undefined;
  playhead: number;
  track: string | undefined;
  name: string | undefined;
  adopt: boolean;
  strength: number;
  transpose: 'key' | 'none' | number;
}

/** A line read as a melody and put in the song: on a new track or one named, as one undo step. */
async function placeMelody(ctx: ToolContext, song: Project, line: Line, o: MelodyPlacing): Promise<ToolResult> {
  if (!line.notes.some((n) => n.p !== null))
    throw new ToolError(
      `No notes were found in ${line.name}: a melody is read from one voice or instrument at a time (not chords), sung, hummed or played clearly${line.heard ? `. ${line.heard}` : ''}`,
    );
  // an empty song taking the line's tempo: its tempo, meter, key and pickup, for the whole song
  const whole = o.adopt && song.tracks.every((t) => !t.regions.length);
  const near = o.atText ? where(song, o.atText).tick : o.playhead;
  const m = meterAt(song.meter, near);
  const meter = `${m.num}/${m.den}`;
  const hints = whole ? {} : o.adopt ? { meter } : { bpm: bpmAt(song.tempo, near), meter };
  let reading = readMelody(line.notes, hints);
  // (a meter the reading doesn't know, 11/8: read free, its beats laid in the song's bars as they come)
  if (!reading.tempo && reading.notes >= 4 && 'meter' in hints) {
    const { meter: _, ...free } = hints;
    reading = readMelody(line.notes, free);
  }

  let patch: ProjectPatch | null = null;
  const set: string[] = [];
  if (whole) {
    patch = {};
    if (reading.tempo) {
      patch.tempo = [{ tick: 0, bpm: reading.tempo.quarterBpm }];
      set.push(`tempo ${reading.tempo.quarterBpm}`);
    }
    if (reading.meter) {
      const { num: n, den, pickup } = reading.meter;
      patch.meter = [{ tick: 0, num: n, den, ...(pickup ? { pickup } : {}) }];
      set.push(`${reading.meter.time}${pickup ? ` with a pickup of ${pickupWords(pickup, den)} (bar 0)` : ''}`);
    }
    if (reading.key && reading.key.score >= SURE_KEY) {
      // (moved by semitones as asked, the song's key with it)
      const by = typeof o.transpose === 'number' ? o.transpose : 0;
      const key = by
        ? keyText({ fifths: nearestShift(reading.key.fifths + 7 * by), mode: reading.key.mode })
        : reading.key.key;
      patch.key = key;
      set.push(key);
    }
  }
  const target: Project = patch ? applyOp(song, { op: 'setProject', patch }) : song;
  const spot = o.atText ? where(target, o.atText) : null;
  // from the bar the playhead is in, when no place was said (the song's first bar, for an empty song set from it)
  const at = spot ? spot.tick : whole ? barToTick(target.meter, 1) : barLineBefore(target.meter, o.playhead);

  const songKey = keyAt(keysOf(target), at);
  let shift = 0;
  let moveLine = '';
  if (typeof o.transpose === 'number') {
    shift = o.transpose;
    if (shift) moveLine = `Moved ${moveWords(shift)}, as asked.`;
  } else if (o.transpose === 'key' && !whole) {
    if (!songKey) moveLine = 'The song has no key: kept as sung.';
    else {
      const move = keyMove(reading.line, songKey.fifths, reading.key);
      shift = move.shift;
      const pct = (v: number) => `${Math.round(v * 100)}%`;
      moveLine = shift
        ? `Moved ${moveWords(shift)} into the song's key (${keyText(songKey)}): ${pct(move.after)} of it in the key, against ${pct(move.before)} as sung.`
        : move.before >= 0.9
          ? `It's in the song's key (${keyText(songKey)}) as sung.`
          : `Kept as sung: no move puts it better in the song's key (${keyText(songKey)}); ${pct(move.before)} of it is in the key.`;
      // in the key's notes, but sung around another home note (a fourth or a fifth away): said, not moved
      const sung = reading.key;
      const home = sung ? nearestShift((songKey.fifths - sung.fifths) * 7) : 0;
      if (!shift && sung && sung.score >= SURE_KEY && sung.mode === songKey.mode && home)
        moveLine += ` It was sung in ${sung.key}: "transpose" "${home}" puts its home note on the song's.`;
    }
  }

  const into = o.track ? trackRef(target, o.track) : undefined;
  if (into?.kind === 'audio')
    throw new ToolError(
      `"${into.name}" is an audio track: a melody's notes go on an instrument track (or leave "track" out for a new one)`,
    );
  const imported = melodySong(reading, {
    strength: o.strength,
    shift,
    name: o.name ?? 'Melody',
    bpm: bpmAt(target.tempo, at),
    meter: meterAt(target.meter, at),
  });
  let merged: ReturnType<typeof mergeOps>;
  try {
    merged = mergeOps(target, imported, {
      at,
      tempo: o.adopt && !whole ? 'adopt' : 'keep',
      ...(into ? { into: into.id } : {}),
      ...(o.name ? { name: o.name } : {}),
    });
  } catch (err) {
    if (err instanceof MergeError) throw new ToolError(err.message);
    throw err;
  }
  const ops: Op[] = [...(patch && Object.keys(patch).length ? [{ op: 'setProject', patch } as Op] : []), ...merged.ops];
  await change(ctx, song, ops, `Import ${line.name} as notes`);

  const part = merged.parts[0];
  if (!part) throw new ToolError('Nothing came in');
  const r = reading;
  const [lo, hi] = r.range;
  const names = (a: number, b: number) => `${noteName(a, ctx.middleC)}–${noteName(b, ctx.middleC)}`;
  const heard = [
    plural(r.notes, 'note'),
    names(lo, hi),
    r.tempo
      ? `sung at about ${r.tempo.quarterBpm}${r.tempo.beat === 'dotted quarter' ? ` (${r.tempo.bpm} dotted quarters a minute)` : ''}${r.tempo.confidence < 0.3 ? ' (its beat hard to hear)' : ''}`
      : 'too few notes to hear a beat (laid out as sung)',
    r.meter
      ? `${r.meter.time}${r.meter.pickup ? ` with a pickup of ${pickupWords(r.meter.pickup, r.meter.den)}` : ''}`
      : '',
    r.key ? `${r.key.score >= SURE_KEY ? '' : 'perhaps '}in ${r.key.key}` : '',
  ].filter(Boolean);
  const tuning =
    Math.abs(r.tuning) >= 10 || r.drift >= 25
      ? ` The singer's tuning (${Math.abs(Math.round(r.tuning))} cents ${r.tuning < 0 ? 'flat' : 'sharp'}${r.drift >= 25 ? `, wandering ${Math.round(r.drift)} cents` : ''}) was taken out before rounding.`
      : '';
  const lines = [`Read "${line.name}" as a melody: ${heard.join(', ')}.${tuning}`];
  if (line.heard) lines.push(heardPoorlyLine(line.heard));
  if (whole)
    lines.push(
      set.length
        ? `The song takes it from the melody, for the whole song: ${set.join(', ')}.${reading.key && reading.key.score < SURE_KEY ? " Its key wasn't clear: the song's key is as it was." : ''}`
        : 'Too little to hear a tempo, meter or key in: the song keeps its own.',
    );
  else if (merged.tempo === 'adopted' && r.tempo)
    lines.push(`The song's tempo gives way to the melody's ${r.tempo.quarterBpm} while it runs.`);
  else if (r.tempo) {
    const songBpm = bpmAt(song.tempo, at);
    const apart = Math.abs(r.tempo.quarterBpm - songBpm) / songBpm;
    if (apart >= TEMPO_APART)
      lines.push(
        `It plays at the song's tempo (${Math.round(songBpm)}), its beats kept: ${r.tempo.quarterBpm < songBpm ? 'faster' : 'slower'} than it was sung.`,
      );
  }
  if (moveLine) lines.push(shift ? `${moveLine} Now ${names(lo + shift, hi + shift)}.` : moveLine);
  // its first full bar, where it was put (a pickup before it, in the bar before)
  const first = merged.offset + (imported.meter[0]?.pickup ? ticksPerBar(imported.meter[0]) : 0);
  const named = spot?.section ? ` ("${spot.section}")` : '';
  const from =
    first > part.start
      ? `, from bar ${barOf(target, first)}${named} with its pickup in bar ${barOf(target, part.start)}`
      : named
        ? `, from bar ${barOf(target, first)}${named}`
        : '';
  const grid =
    o.strength >= 100
      ? `on the ${r.grid === 'triplets' ? 'triplet ' : ''}grid`
      : o.strength <= 0
        ? 'as sung (not quantized)'
        : `${o.strength}% of the way onto the grid`;
  lines.push(
    `${part.added ? `On a new track "${part.name}" (${part.track})` : `On "${part.name}"`}: ${plural(part.notes, 'note')}, ${barsText(target, part.start, part.end)}${from}; ${grid}.`,
  );
  // (the tempo's said above, in a melody's words)
  lines.push(...merged.notes.filter((n) => !n.startsWith("The file's tempo")));
  const map = playMap(target);
  if (map) {
    let most = 1;
    for (let t = part.start; t < part.end; t += Math.max(1, Math.round((part.end - part.start) / 16)))
      most = Math.max(most, playedTimes(map, t).length);
    if (most > 1)
      lines.push(
        `Some of those bars play ${most === 2 ? 'twice' : `${most} times`} (the song's repeats): the melody plays each time through.`,
      );
  }
  if (part.added)
    lines.push('The new track plays a synth for now: give it a voice that fits with track_set (a choir, a lead).');
  return {
    text: lines.join('\n'),
    progress: `Imported ${line.name} as notes on ${part.name}, ${barsText(target, part.start, part.end)}`,
  };
}

export const importTool: Tool = {
  name: 'import',
  kind: 'change',
  summary:
    'Bring an attachment into the song (its id is in the request\'s list): a recording (WAV, FLAC, AIFF, MP3, Ogg, M4A: a dropped file or a microphone take) becomes a region on an audio track; a MIDI or MusicXML file (.mid, .musicxml, .xml, .mxl) becomes tracks of notes. "at" is where it starts (bar.beat, e.g. "5"; the playhead when left out, at its bar for notes). "track": an audio track of the song\'s for a recording, or an instrument track for one part of a MIDI or MusicXML file (left out: a new track each). "name" names the new track. For a recording, "tempo" adopt reads its tempo and key and sets an empty song to them (in a song with other parts it only says them: regions "match" sets the song). For MIDI and MusicXML: "tempo" keep (default: the song keeps its tempo, the notes keep their beats) or adopt (the song takes the file\'s tempo for as long as the file runs), and "parts" which of the file\'s parts, by name or number (every part when left out; attachment_get lists them). The song keeps its meter and key; each part\'s region starts and ends on the song\'s bar lines; new tracks get instruments that fit them from what\'s installed (by their names, their General MIDI programs and channel 10 for drums: an installed sound of the family, else a built-in synth; "instruments": "stand-in" puts every part on Soft Keys and drums on Drum Synth instead), and the answer names each choice. A recording only a browser can decode (MP3, Ogg, M4A) is converted by the studio: if this answers that it\'s still converting, call it again with the same arguments. A sung, hummed or played line comes in as notes with "as": "notes": read as a melody (its tempo, meter, key and pickup heard, the singer\'s tuning taken out), fitted to the song\'s tempo, moved into the song\'s key ("transpose") and onto the grid ("quantize"); with tempo adopt an empty song takes the melody\'s tempo, meter, key and pickup. "at" can be a section\'s name ("Verse 2").',
  args: [
    { name: 'attachment', type: 'string', describe: "The attachment's id (att_…)", required: true, maxLength: 80 },
    {
      name: 'at',
      type: 'string',
      describe:
        'Where it starts: bar.beat.sixteenth, e.g. "5" or "17.3", or a section\'s name, e.g. "Verse 2" (the playhead when left out)',
      maxLength: 60,
    },
    {
      name: 'track',
      type: 'string',
      describe:
        'An existing track to put it on: an audio track for a recording, an instrument track for one part of notes',
      maxLength: 120,
    },
    { name: 'name', type: 'string', describe: 'The new track’s (and a recording’s region’s) name', maxLength: 60 },
    {
      name: 'tempo',
      type: 'enum',
      values: ['keep', 'adopt'],
      describe:
        'MIDI, MusicXML and as notes: keep the song’s tempo (the default), or adopt the file’s or the melody’s while it runs (an empty song takes a melody’s tempo, meter, key and pickup). A recording: adopt sets an empty song to its tempo and key, and only says them in one with other parts',
    },
    {
      name: 'instruments',
      type: 'enum',
      values: ['fit', 'stand-in'],
      describe:
        'MIDI and MusicXML: new tracks on instruments that fit their parts from what is installed (fit, the default), or all on stand-in synths (stand-in)',
    },
    {
      name: 'as',
      type: 'enum',
      values: ['audio', 'notes'],
      describe:
        'A recording: "audio" (the default) puts the recording on an audio track; "notes" reads it as a sung, hummed or played melody and writes its notes on an instrument track',
    },
    {
      name: 'quantize',
      type: 'integer',
      describe: 'As notes: how far onto the grid, 100 (the default: on it) to 0 (as sung)',
      min: 0,
      max: 100,
    },
    {
      name: 'transpose',
      type: 'string',
      describe:
        'As notes: "key" (the default: moved into the song’s key when it isn’t in it), "none", or semitones ("-12", "5")',
      maxLength: 8,
    },
    {
      name: 'parts',
      type: 'array',
      describe:
        'MIDI and MusicXML: which of the file’s parts, by name or number from 1, e.g. ["Violin I", "Cello"] or ["2"]',
      // text, a number among it ("2"): Gemini (Antigravity) refuses a list whose items have no type
      items: 'string',
      maxLength: 64,
    },
  ],
  async run(ctx, args) {
    const id = need(args, 'attachment');
    const parts = partsOf(args.parts);
    const song = await ctx.api.song();
    const atText = str(args, 'at')?.trim() || undefined;
    // where it goes, read before the import (which can take a while): the playhead now, when unsaid
    const playhead = atText ? 0 : Math.max(0, Math.round((await ctx.api.state()).playhead ?? 0));
    if (str(args, 'as') === 'notes') {
      const transpose = transposeOf(str(args, 'transpose'));
      const line = await lineOf(ctx, id);
      if (line && 'pending' in line) return { text: line.pending };
      if (line)
        return placeMelody(ctx, song, line, {
          atText,
          playhead,
          track: str(args, 'track')?.trim() || undefined,
          name: str(args, 'name')?.trim() || undefined,
          adopt: str(args, 'tempo') === 'adopt',
          strength: num(args, 'quantize') ?? 100,
          transpose,
        });
      // (a MIDI file or a score is notes already: brought in as it always is)
    }
    const at = atText ? where(song, atText).tick : playhead;
    const answer = await bring(ctx, id);
    if (!answer.done)
      return {
        text: `${answer.line}. Call import again with the same arguments: it carries on with the same conversion (each call waits up to 40 s). Meanwhile, tell the user if it's long.`,
      };
    const track = str(args, 'track')?.trim() || undefined;
    const name = str(args, 'name')?.trim() || undefined;
    if (answer.kind === 'audio') {
      const adopt = str(args, 'tempo') === 'adopt';
      const extra =
        parts || args.quantize !== undefined || args.transpose !== undefined
          ? [
              '("parts" is for MIDI and MusicXML, "quantize" and "transpose" for "as": "notes": a recording plays at its own speed.)',
            ]
          : [];
      return placeRecording(ctx, song, answer.file, answer.how, at, track, name, extra, adopt);
    }

    // notes: from the bar the playhead is in, when no place was said
    const from = atText ? at : barLineBefore(song.meter, at);
    const into = track ? trackRef(song, track) : undefined;
    if (into?.kind === 'audio')
      throw new ToolError(
        `"${into.name}" is an audio track: notes go on an instrument track (or leave "track" out for new ones)`,
      );
    // the parts on instruments that fit them, from what's installed (edits/fit-instruments.ts), unless asked not to
    const mode = str(args, 'instruments') === 'stand-in' ? 'stand-in' : 'fit';
    let incoming = answer.song;
    let chose: string[] = [];
    let fuller: string | null = null;
    if (answer.parts?.length && !into) {
      const packs = await ctx.api.packs().catch(() => []);
      const available = mode === 'fit' ? (await ctx.api.packsAvailable().catch(() => ({ packs: [] }))).packs : [];
      const fitted = fitProject(answer.song, answer.parts, { packs, available }, mode);
      incoming = fitted.project;
      chose = fitted.lines;
      fuller = fitted.fuller;
    }
    let merged: ReturnType<typeof mergeOps>;
    try {
      merged = mergeOps(song, incoming, {
        at: from,
        tempo: str(args, 'tempo') === 'adopt' ? 'adopt' : 'keep',
        ...(parts ? { parts } : {}),
        ...(into ? { into: into.id } : {}),
        ...(name ? { name } : {}),
      });
    } catch (err) {
      if (err instanceof MergeError) throw new ToolError(err.message);
      throw err;
    }
    await change(ctx, song, merged.ops, `Import ${answer.name}`);
    const kind = answer.format === 'midi' ? 'MIDI' : 'MusicXML';
    const lines = [
      `Imported "${answer.name}" (${kind}) at ${formatBarBeat(song.meter, from)}, the song's tempo ${merged.tempo === 'adopted' ? "giving way to the file's while it runs" : 'kept'}:`,
      ...merged.parts.map(
        (p) =>
          `- ${p.added ? `new track "${p.name}" (${p.track})` : `onto "${p.name}"`}${p.part !== p.name ? `, its part "${p.part}"` : ''}: ${plural(p.notes, 'note')}, ${barsText(song, p.start, p.end)}`,
      ),
      ...merged.notes,
      ...answer.warnings.slice(0, 5).map((w) => `The file: ${w}`),
    ];
    const added = merged.parts.filter((p) => p.added);
    if (added.length && (mode === 'stand-in' || !chose.length))
      lines.push('The new tracks play a synth for now: give them instruments that fit with track_set.');
    else if (added.length) {
      const said = chose.filter((c) => added.some((p) => c.startsWith(`${p.part} →`)));
      if (said.length) lines.push(`Their instruments: ${said.join(', ')}.`);
      if (fuller) lines.push(fuller);
    }
    const end = Math.max(...merged.parts.map((p) => p.end));
    return {
      text: lines.join('\n'),
      progress: `Imported ${answer.name}: ${plural(merged.parts.length, merged.parts.some((p) => p.added) ? 'track' : 'part')}, ${barsText(song, Math.min(...merged.parts.map((p) => p.start)), end)}`,
    };
  },
};

export const importTools: Tool[] = [importTool];
