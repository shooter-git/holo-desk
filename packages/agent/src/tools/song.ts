/**
 * The song as a whole: what's open and where the user is, its overview, and its settings (title,
 * tempo, meter, key, markers, the cycle, a loop). Also the raw operations, for what no other tool
 * covers.
 */
import {
  barToTick,
  bpmAt,
  COMMENT_MAX,
  type KeyPoint,
  keysOf,
  type MeterPoint,
  meterAt,
  newId,
  type Op,
  type Project,
  type ProjectPatch,
  parseKey,
  projectEnd,
  type TempoPoint,
  ticksPerBar,
  tickToBarBeat,
  WARMTH_DRIVE_MAX,
  WARMTH_START,
  WARMTH_TONE_MAX,
  type Warmth,
  type WarmthPlace,
  warmthPlace,
  warmthText,
} from '@holo/session';
import { ApiError, type CycleFrom, type LinkedComputer } from '../api.ts';
import type { Args } from '../args.ts';
import { withChord } from '../edits/chords.ts';
import type { KitMap } from '../edits/steps.ts';
import {
  parseMeter,
  type RecordingsFollow,
  rampAt,
  tempoOps,
  withMeterAt,
  withoutMeterAt,
  withoutTempoAt,
  withTempoAt,
  writtenTempo,
} from '../edits/tempo.ts';
import {
  semitonesTo,
  type TransposeOptions,
  transposeLabel,
  transposeLines,
  transposeRefusal,
  transposeSong,
} from '../edits/transpose.ts';
import {
  barOf,
  barsText,
  bool,
  change,
  need,
  num,
  plural,
  position,
  str,
  type Tool,
  type ToolContext,
  ToolError,
  type ToolResult,
} from './common.ts';
import { onSong, SONG_ARG, songLines, songNamed } from './other-songs.ts';

const at = (project: Project, tick: number): string => {
  const p = tickToBarBeat(project.meter, tick);
  return `${p.bar}.${p.beat}.${p.div}`;
};

export const songStatus: Tool = {
  name: 'song_status',
  kind: 'see',
  summary: ({ middleC }) =>
    `Where the user is now: the song's title, who it's by, its album and creation, tempo, meter, key and length; its tracks; the playhead (bar.beat.sixteenth) and whether it's playing; what's selected; the cycle; the editor in front; how note names are written here (middle C, MIDI 60, is ${middleC}); and the studio's commands a button in your reply can run. Cheap: call it first, and again after the user may have moved. "links": true also lists the computers linked to this studio (holo link: an experience's music folder on another computer), connected or not, and the experiences each offers with their pieces; read only: approving and unlinking a computer are the user's, in Settings › Other devices. "songs": true also lists the user's other songs (title, id, artist and album or experience): the tools that read take one as "song".`,
  args: [
    { name: 'songs', type: 'boolean', describe: "Also list the user's other songs", default: false },
    {
      name: 'links',
      type: 'boolean',
      describe: 'Also list the computers linked here and the experiences each offers',
      default: false,
    },
  ],
  async run(ctx, args) {
    const [state, project, commands] = await Promise.all([
      ctx.api.state(),
      ctx.api.song(),
      // (the studio's own list; none where there's no studio, as in the terminal)
      ctx.api.commands().then(
        (c) => c.commands,
        () => [],
      ),
    ]);
    const bars = barOf(project, projectEnd(project) - 1);
    // the tempo and meter where the playhead is, and how many changes the song has
    const here = typeof state.playhead === 'number' ? Math.max(0, state.playhead) : 0;
    const m = meterAt(project.meter, here);
    const ramp = rampAt(project, here);
    const tempos = writtenTempo(project.tempo).filter((p) => p.tick > 0).length;
    const meters = project.meter.filter((p) => p.tick > 0).length;
    const changes = [
      tempos ? plural(tempos, 'tempo change') : '',
      meters ? plural(meters, 'time signature change') : '',
    ].filter(Boolean);
    const lines = [
      `"${project.title}": ${bpmAt(project.tempo, here)} bpm${ramp ? ` (${ramp.slower ? 'rit.' : 'accel.'} to ${ramp.to} by ${at(project, ramp.end)})` : ''}, ${m.num}/${m.den}, ${project.key ?? 'no key set'}, ${plural(bars, 'bar')}${changes.length ? ` (the tempo and meter at the playhead; the song has ${changes.join(' and ')}: song_show lists them)` : ''}`,
      ...(Array.isArray(state.about) ? state.about.filter((l): l is string => typeof l === 'string') : []),
      `Tracks: ${
        project.tracks
          .map(
            (t) =>
              `${t.name}${t.inactive ? ' (inactive)' : ''}${t.channel.mute ? ' (muted)' : ''}${t.channel.solo ? ' (solo)' : ''}`,
          )
          .join(', ') || 'none'
      }`,
    ];
    // (they've left for now: what follows is what their studio showed as they went)
    if (state.away)
      lines.push(
        'Their studio is in the background or closed: your changes still land; what is to be heard or seen goes in your reply’s view, for when they’re back.',
      );
    if (typeof state.playhead === 'number')
      lines.push(
        `Playhead: ${at(project, state.playhead)}${state.recording ? ' (recording)' : state.playing ? ' (playing)' : ' (stopped)'}`,
      );
    const sel = state.selection;
    if (sel) {
      const track = sel.track ? (project.tracks.find((t) => t.id === sel.track)?.name ?? sel.track) : null;
      const bits = [
        track ? `track ${track}` : 'no track',
        sel.regions?.length ? plural(sel.regions.length, 'region') : '',
        sel.notes ? plural(sel.notes, 'note') : '',
        typeof sel.from === 'number' && typeof sel.to === 'number' && sel.to > sel.from
          ? barsText(project, sel.from, sel.to)
          : '',
      ].filter(Boolean);
      lines.push(`Selected: ${bits.join(', ')}`);
    }
    const cycle = state.cycle ?? project.cycle;
    // where Play starts while it's on, as that studio has it (one from before this doesn't say)
    const from = state.cycle?.from;
    const starts =
      from === 'top'
        ? 'Play and Record start at its start every time (play_from "top")'
        : from === 'playhead'
          ? 'Play starts at the playhead when it\'s inside it (play_from "playhead")'
          : '';
    lines.push(
      `Cycle: ${cycle.on ? `on, ${barsText(project, cycle.start, cycle.end)}${starts ? `; ${starts}` : ''}` : `off${starts ? ` (when it's on, ${starts})` : ''}`}`,
    );
    if (state.view) lines.push(`View: ${state.view}`);
    if (state.scan) lines.push(`Scan window open on scan ${state.scan}`);
    lines.push(`Note names: middle C (MIDI 60) is ${ctx.middleC}.`);
    if (commands.length)
      lines.push(`Commands a button can run: ${commands.map((c) => `${c.id} (${c.title})`).join(', ')}`);
    if (args.songs === true) lines.push(...songLines(await ctx.api.songs()));
    if (args.links === true) lines.push(...linkLines((await ctx.api.links()).links));
    return { text: lines.join('\n') };
  },
};

/** The computers linked to the studio, in words: a line each, with the experiences it offers. */
export function linkLines(links: readonly LinkedComputer[]): string[] {
  if (!links.length)
    return [
      "No computer is linked to this studio (holo link, on the computer with an experience's folder, offers its music here).",
    ];
  const offer = (c: LinkedComputer['creations'][number]) => {
    const pieces = c.pieces ?? [];
    const has = pieces.length
      ? `${plural(pieces.length, 'piece')}: ${pieces.slice(0, 12).join(', ')}${pieces.length > 12 ? ', …' : ''}`
      : 'no pieces yet';
    const state = {
      stopped: '; not shared now, the user stopped it: Share again in Songs starts it',
      missing: '; not shared now: its folder isn’t where it was on that computer',
      left: '; not shared now: holo link there doesn’t share it',
      connected: '',
      offline: '',
    }[c.state ?? 'connected'];
    const waits = c.waiting ? `; ${plural(c.waiting, 'song')} waiting to be sent into it` : '';
    return `"${c.title}" (${c.name}, ${c.layout === 'private' ? 'private music' : 'public music'}; ${has}${state}${waits})`;
  };
  return [
    'Computers linked to this studio (approving and unlinking them are the user’s, in Settings › Other devices):',
    ...links.map((l) => {
      const offered = l.creations.length ? l.creations.map(offer).join('; ') : 'no experiences';
      const last = l.lastSend ? `; last Send: ${l.lastSend.piece} into "${l.lastSend.creation}"` : '';
      return `- ${l.name}, ${l.connected ? 'connected' : 'offline (its songs already in the studio open and play; Sends wait, and go in when it’s back)'}: ${offered}${last}`;
    }),
  ];
}

export const songShow: Tool = {
  name: 'song_show',
  kind: 'see',
  summary:
    'The whole song as text: tempo and meter changes, key, length, cycle, markers, repeats, mastering, and every track (id in [brackets], instrument, regions, note count, bars it spans, level, pan, plugins, automation), bus and the master. Read it before changing anything; use notes_show or score_show for the notes themselves. "song" reads another of the user\'s songs.',
  args: [SONG_ARG],
  async run(ctx, args) {
    return { text: (await (await onSong(ctx, args)).api.describe()).text };
  },
};

/** Where a song's tempo or meter changes are (after its first), for a refusal that names them. */
function changesAt(project: Project, what: 'tempo' | 'meter'): string {
  const ticks = (what === 'tempo' ? writtenTempo(project.tempo) : project.meter)
    .map((p) => p.tick)
    .filter((t) => t > 0);
  return ticks.length ? `they're at ${ticks.map((t) => at(project, t)).join(', ')}` : `the song has none`;
}

/**
 * song_set's tempo: a step at "at" (the first point without it), a gradual change from "ramp_from"
 * arriving there, words and a metronome mark, or a change taken away; as the shared edit makes them.
 */
function setTempo(project: Project, tick: number, args: Args, where: string, done: string[]): Op[] {
  const bpm = num(args, 'tempo');
  const rampText = str(args, 'ramp_from');
  const words = str(args, 'text');
  const mm = bool(args, 'mm');
  const follow: RecordingsFollow = str(args, 'recordings') === 'move' ? 'move' : 'keep';
  const marks = { ...(words !== undefined ? { text: words } : {}), ...(mm !== undefined ? { mm } : {}) };
  const said = (p: { text?: string; mm?: boolean }) =>
    [p.text ? ` "${p.text}"` : '', p.mm ? ' with its metronome mark' : ''].join('');
  let written: TempoPoint[] | null = null;
  if (str(args, 'remove') === 'tempo') {
    if (tick === 0) throw new ToolError("The song's first tempo can't be taken away: set it instead");
    if (!writtenTempo(project.tempo).some((p) => p.tick === tick))
      throw new ToolError(`No tempo change at ${at(project, tick)}: ${changesAt(project, 'tempo')}`);
    written = withoutTempoAt(project, tick);
    done.push(`no tempo change${where}`);
  } else if (rampText !== undefined) {
    if (bpm === undefined || !str(args, 'at'))
      throw new ToolError(
        'A gradual change needs "tempo" (what it arrives at) and "at" (where), e.g. {"tempo": 72, "at": "33", "ramp_from": "31"}',
      );
    const from = position(project, rampText, 'start of the gradual change');
    if (from >= tick) throw new ToolError('"ramp_from" is where the change starts: before "at", where it arrives');
    // (it runs from one to the other: a change between them goes)
    const between = { tempo: project.tempo.filter((p) => p.gen || p.tick <= from || p.tick >= tick) };
    const start = withTempoAt(between, from, {
      ramp: { end: tick, to: bpm },
      ...(words !== undefined ? { text: words } : {}),
    });
    written = withTempoAt({ tempo: start }, tick, { bpm, ...(mm !== undefined ? { mm } : {}) });
    const was = start.find((p) => p.tick === from)?.bpm ?? bpm;
    done.push(
      `${words?.trim() || (bpm < was ? 'rit.' : 'accel.')} from ${at(project, from)} to ${at(project, tick)}, ${was} → ${bpm}`,
    );
  } else if (bpm !== undefined || words !== undefined || mm !== undefined) {
    written = withTempoAt(project, tick, { ...(bpm !== undefined ? { bpm } : {}), ...marks });
    const point = written.find((p) => p.tick === tick);
    done.push(
      bpm !== undefined ? `tempo ${bpm}${said(marks)}${where}` : `tempo${point ? said(point) : ''}${where}`.trim(),
    );
  }
  return written ? tempoOps(project, written, { recordings: follow }) : [];
}

const meterName = (m: Pick<MeterPoint, 'num' | 'den' | 'groups'>) =>
  `${m.num}/${m.den}${m.groups ? ` (${m.groups.join('+')})` : ''}`;

const TRANSPOSE_PARTS = ['notes', 'key', 'chords', 'effects'] as const;
const TRANSPOSE_ONLY = ['transpose', 'transpose_way', 'transpose_leave', 'transpose_lines', 'transpose_spell'];

/** The sampled instruments' maps, so a kit is known as one (a map that can't be read: none). */
async function kitMaps(ctx: ToolContext, project: Project): Promise<Map<string, KitMap | null>> {
  const maps = new Map<string, KitMap | null>();
  for (const t of project.tracks) {
    const i = t.instrument;
    if (t.kind !== 'instrument' || (i.type !== 'sampler' && i.type !== 'performance')) continue;
    maps.set(t.id, await ctx.api.instrument(i.pack, i.name).catch(() => null));
  }
  return maps;
}

/** song_set's transpose: the whole song, through the shared edit, as the studio's Transpose song… does. */
async function transposeTool(ctx: ToolContext, project: Project, args: Args): Promise<ToolResult> {
  const others = Object.keys(args).filter(
    (k) => !TRANSPOSE_ONLY.includes(k) && args[k] !== undefined && args[k] !== false,
  );
  if (others.length)
    throw new ToolError(
      `Transpose the song on its own, then set ${others.map((k) => `"${k}"`).join(', ')} in another call`,
    );
  const said = (str(args, 'transpose') ?? '').trim();
  const leave = (Array.isArray(args.transpose_leave) ? args.transpose_leave : []).map((x) => String(x).toLowerCase());
  const odd = leave.filter((x) => !(TRANSPOSE_PARTS as readonly string[]).includes(x));
  if (odd.length)
    throw new ToolError(
      `"transpose_leave" takes ${TRANSPOSE_PARTS.map((x) => `"${x}"`).join(', ')}, not ${odd.join(', ')}`,
    );
  const spell = str(args, 'transpose_spell') === 'flat' ? 'flat' : 'sharp';
  const options: TransposeOptions = {
    ...Object.fromEntries(leave.map((x) => [x, false])),
    lines: bool(args, 'transpose_lines'),
    spell,
  };
  let semitones: number;
  if (/^[+\-−]?\d+$/.test(said.replace(/\s+/g, ''))) semitones = Number(said.replace(/\s+/g, '').replace('−', '-'));
  else {
    const to = parseKey(said.replace(/^to\s+/i, ''));
    if (!to) throw new ToolError(`"${said}" is neither semitones ("+2", "-3") nor a key ("D major")`);
    const way = (str(args, 'transpose_way') ?? 'near') as 'near' | 'up' | 'down';
    try {
      semitones = semitonesTo(project, to, way);
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : String(err));
    }
    options.to = to;
  }
  const maps = await kitMaps(ctx, project);
  let made: ReturnType<typeof transposeSong>;
  try {
    made = transposeSong(project, semitones, options, (t) => maps.get(t.id) ?? null);
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err));
  }
  const refusal = transposeRefusal(made.report);
  if (refusal) throw new ToolError(refusal);
  const label = transposeLabel(made.report);
  if (!made.ops.length)
    throw new ToolError(
      `${label}: nothing in the song moves (${transposeLines(made.report).slice(1).join(' ') || 'no notes, key, chords or keyed plugins'})`,
    );
  await change(ctx, project, made.ops, label);
  // (a frozen track out of date is said by the change itself)
  return { text: transposeLines({ ...made.report, frozen: [] }).join('\n'), progress: label };
}

export const songSet: Tool = {
  name: 'song_set',
  kind: 'change',
  summary:
    'Change the song\'s settings: title, tempo (bpm), key ("D minor", "Bb major", "A lydian"; "none" clears it) and meter ("3/4", "6/8", "7/8 2+2+3" with the grouping in eighths). Without "at" they change from the start of the song; with "at" (a position, e.g. "17") a tempo, key or meter change is added there (a meter change only on a bar line). "comment" replaces the song\'s comments: plain words people keep with it (where it was recorded, what\'s still to do), never heard; song_show shows them, and "" clears them. Console Warmth ("warmth") is analog color on every track at once, after its plugins: -1…-5 tape (odd harmonics, the highs rounder, the lows fuller), 1…5 valves (even harmonics too, more forward), 0 none, two steps the usual start; "warmth_tone" -3 darker … 3 brighter changes the harmonics, not the EQ; it keeps the level; "warmth_power" "off" switches it off keeping both ("on" again brings them back); "warmth_tracks" sets where every track takes it at once, "warmth_stereo_out" where Stereo Out does (off unless set; "before" its plugins is the usual place, ahead of its limiter: the whole mix through it once more, on top of what the tracks take); track_set "warmth" says where a track or bus takes it. Also who it\'s by ("artist") and its "album" ("none" clears one): the library keeps those beside the song, so undo doesn\'t take them back, and a creation\'s song has its creation\'s. A gradual change (rit., accel.): "ramp_from" where it starts (from the tempo there), "at" where it arrives at "tempo", e.g. {"tempo": 72, "at": "33", "ramp_from": "31", "text": "rit."}. "text" puts words over a tempo change ("Allegro", "a tempo"; "" takes them away) and "mm" shows its metronome mark (♩ = 72) on the score; a gradual change\'s words go where it starts, its mark where it arrives. "remove": "tempo" or "meter" takes away the change at "at". When the tempo changes before a recording, the recording (audio at its own speed) keeps its time in seconds and its region\'s bars are worked out again ("recordings": "move" moves it with the bars instead); notes keep their bars. Example: {"tempo": 92, "key": "E minor"}; {"artist": "Example Artist"}. "transpose" moves the whole song, on its own: the notes of every pitched track (drums stay: their keys are pads), the key and its changes, the chord symbols (spelled for the new key) and the key of a Harmonizer, Scale Quantizer, Chord Trigger or Pitch Correction (with its automation), as one undo step; recordings keep their pitch unless "transpose_lines" shifts the ones read as one line. It answers with what moved, what it left, and notes it put out of an instrument\'s usual range; notes that would leave MIDI\'s range refuse it. E.g. {"transpose": "-2"}; {"transpose": "D major", "transpose_way": "down"}; {"transpose": "+3", "transpose_leave": ["chords"]}. Asked to start a new song: {"new": true, "title": "Rain", "request": "…"}, the rest of their request in their words; it starts there, with the request\'s attachments, and opens in their studio. Asked by name to change another of their songs: {"in_song": "Night Drive", "request": "…"} starts it there as a request of its own, with its own undo.',
  args: [
    { name: 'title', type: 'string', describe: "The song's title", maxLength: 200 },
    { name: 'tempo', type: 'number', describe: 'Quarter notes per minute, e.g. 96', min: 20, max: 400 },
    {
      name: 'key',
      type: 'string',
      describe: 'e.g. "D minor", "F# major", "A lydian"; "none" for no key',
      maxLength: 40,
    },
    { name: 'meter', type: 'string', describe: 'e.g. "3/4", "6/8", "7/8 2+2+3"', maxLength: 20 },
    {
      name: 'artist',
      type: 'string',
      describe: 'Who the song is by; "none" for no one (outside undo)',
      maxLength: 120,
    },
    { name: 'album', type: 'string', describe: 'The album it is on; "none" for none (outside undo)', maxLength: 120 },
    { name: 'comment', type: 'string', describe: 'Its comments, all of them; "" clears them', maxLength: COMMENT_MAX },
    {
      name: 'warmth',
      type: 'integer',
      describe: 'Console Warmth on every track: -5…-1 tape, 1…5 valves, 0 none',
      min: -WARMTH_DRIVE_MAX,
      max: WARMTH_DRIVE_MAX,
    },
    {
      name: 'warmth_tone',
      type: 'integer',
      describe: "Console Warmth's harmonics: -3 darker … 3 brighter",
      min: -WARMTH_TONE_MAX,
      max: WARMTH_TONE_MAX,
    },
    {
      name: 'warmth_power',
      type: 'enum',
      values: ['on', 'off'],
      describe: 'Console Warmth switched off (its drive and tone kept) or on again, as its power button',
    },
    {
      name: 'warmth_tracks',
      type: 'enum',
      values: ['after', 'before', 'off'],
      describe: 'Where every track takes Console Warmth at once: after its plugins, before them, or not at all',
    },
    {
      name: 'warmth_stereo_out',
      type: 'enum',
      values: ['after', 'before', 'off'],
      describe:
        'Where Stereo Out takes Console Warmth: before its plugins (the usual place, ahead of its limiter), after them, or not at all (as it starts)',
    },
    {
      name: 'at',
      type: 'string',
      describe:
        'Where a tempo, key or meter change starts (a gradual change: where it arrives), as bar.beat.sixteenth (e.g. "17"); leave out for the start',
    },
    {
      name: 'ramp_from',
      type: 'string',
      describe: 'With tempo and at: a gradual change (rit., accel.) from here, arriving at "tempo" at "at" (e.g. "31")',
    },
    {
      name: 'text',
      type: 'string',
      describe: 'Words over the tempo change: "Allegro", "rit.", "a tempo"; "" takes them away',
      maxLength: 60,
    },
    { name: 'mm', type: 'boolean', describe: 'Show the tempo change’s metronome mark (♩ = 72) on the score' },
    {
      name: 'remove',
      type: 'enum',
      values: ['tempo', 'meter'],
      describe: 'Take away the tempo or meter change at "at"',
    },
    {
      name: 'recordings',
      type: 'enum',
      values: ['keep', 'move'],
      describe:
        'When the tempo changes before a recording: it keeps its time in seconds (keep, the default) or moves with the bars (move)',
    },
    {
      name: 'transpose',
      type: 'string',
      describe:
        'Transpose the whole song: semitones ("+2", "-3", -12 to 12) or the key to go to ("D major"; the same mode as the song\'s), on its own',
      maxLength: 40,
    },
    {
      name: 'transpose_way',
      type: 'enum',
      values: ['near', 'up', 'down'],
      describe: 'With transpose to a key: the nearer way (the default), up or down',
    },
    {
      name: 'transpose_leave',
      type: 'array',
      items: 'string',
      maxLength: 4,
      describe: 'With transpose: what stays as it is, of "notes", "key", "chords" and "effects" (all move by default)',
    },
    {
      name: 'transpose_lines',
      type: 'boolean',
      describe:
        "With transpose: also shift recordings read as one sung or played line, as the Notes view's shift does (changes their sound; off by default)",
    },
    {
      name: 'transpose_spell',
      type: 'enum',
      values: ['sharp', 'flat'],
      describe:
        'With transpose: a key at six sharps or flats is written with sharps (F# major, the default) or flats (Gb major)',
    },
    { name: 'new', type: 'boolean', describe: 'Start a new song (with title and request)', default: false },
    {
      name: 'request',
      type: 'string',
      describe: 'With new or in_song: what to do there, in their words ([melody 1] as they said it)',
      maxLength: 4000,
    },
    {
      name: 'in_song',
      type: 'string',
      describe: 'Another of their songs, by title or id, to carry out "request" in: only one they named',
      maxLength: 200,
    },
  ],
  async run(ctx, args) {
    if (bool(args, 'new')) return startSong(ctx, args);
    if (str(args, 'in_song') !== undefined) return askInSong(ctx, args);
    const project = await ctx.api.song();
    if (str(args, 'transpose') !== undefined) return transposeTool(ctx, project, args);
    const atText = str(args, 'at');
    const tick = atText ? position(project, atText) : 0;
    const patch: ProjectPatch = {};
    const done: string[] = [];
    const where = tick > 0 ? ` at ${at(project, tick)}` : '';
    const title = str(args, 'title')?.trim();
    if (title) {
      patch.title = title;
      done.push(`title "${title}"`);
    }
    const remove = str(args, 'remove');
    if (remove && !atText) throw new ToolError(`Say "at": where the ${remove} change to take away is`);
    // the tempo: through the shared edit, so a gradual change plays and recordings stay where they sound
    const tempoChange = setTempo(project, tick, args, where, done);
    const meterText = str(args, 'meter');
    if (remove === 'meter') {
      if (tick === 0) throw new ToolError("The song's first time signature can't be taken away: set another instead");
      if (!project.meter.some((m) => m.tick === tick))
        throw new ToolError(`No meter change at ${at(project, tick)}: ${changesAt(project, 'meter')}`);
      patch.meter = withoutMeterAt(project, tick);
      done.push(`no meter change${where}`);
    }
    if (meterText) {
      let next: ReturnType<typeof parseMeter>;
      try {
        next = parseMeter(meterText);
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      if (tick !== 0 && barToTick(project.meter, barOf(project, tick)) !== tick)
        throw new ToolError(`A meter changes on a bar line: say a bar, e.g. "${barOf(project, tick) + 1}"`);
      patch.meter = withMeterAt(project, tick, next);
      done.push(`meter ${meterName(next)}${where}`);
    }
    const keyText = str(args, 'key')?.trim();
    if (keyText !== undefined) {
      const none = keyText === '' || /^(none|no key|null)$/i.test(keyText);
      const parsed = none ? null : parseKey(keyText);
      if (!none && !parsed) throw new ToolError(`"${keyText}" isn't a key: use e.g. "D minor", "Bb major", "A lydian"`);
      if (tick === 0) patch.key = none ? null : keyText;
      else {
        if (!parsed) throw new ToolError('A key change later in the song needs a key');
        const keys: KeyPoint[] = [...keysOf(project).filter((k) => k.tick !== tick), { tick, ...parsed }];
        patch.keys = keys.sort((a, b) => a.tick - b.tick);
      }
      done.push(none ? 'no key' : `key ${keyText}${where}`);
    }
    const comment = str(args, 'comment')?.replace(/\s+$/, '');
    if (comment !== undefined && comment.trim() !== (project.notes ?? '').trim()) {
      patch.notes = comment;
      done.push(comment.trim() ? 'comments' : 'comments cleared');
    }
    const drive = num(args, 'warmth');
    const tone = num(args, 'warmth_tone');
    if (drive !== undefined || tone !== undefined) {
      if (drive === undefined && !project.warmth)
        throw new ToolError('Console Warmth has never been on in this song: say "warmth" too (-2 is the usual start)');
      // (setting it switches it on, if it was off)
      const next: Warmth = {
        drive: Math.round(drive ?? project.warmth?.drive ?? 0),
        tone: Math.round(tone ?? project.warmth?.tone ?? 0),
      };
      patch.warmth = next;
      done.push(`Console Warmth ${warmthText(next)}`);
    }
    // its power button: off keeps its drive and tone, on brings them back (or its start, the first time)
    const power = str(args, 'warmth_power');
    if (power !== undefined) {
      if (power !== 'on' && power !== 'off') throw new ToolError('"warmth_power" is "on" or "off"');
      if (drive !== undefined || tone !== undefined)
        throw new ToolError('Setting "warmth" or "warmth_tone" switches it on: leave "warmth_power" out');
      const w = project.warmth;
      if (power === 'off') {
        if (!w) throw new ToolError('Console Warmth has never been on in this song: there is nothing to switch off');
        patch.warmth = { drive: w.drive, tone: w.tone, off: true };
        done.push(`Console Warmth off (kept at ${warmthText({ drive: w.drive, tone: w.tone })})`);
      } else {
        const next: Warmth = w ? { drive: w.drive, tone: w.tone } : WARMTH_START;
        patch.warmth = next;
        done.push(`Console Warmth on, ${warmthText(next)}`);
      }
    }
    // every track's place at once, as its window's every-track switch sets them (buses keep theirs)
    const place = str(args, 'warmth_tracks') as WarmthPlace | undefined;
    const channelOps: Op[] = [];
    if (place !== undefined) {
      if (place !== 'after' && place !== 'before' && place !== 'off')
        throw new ToolError('"warmth_tracks" is "after" (their plugins), "before" (them) or "off"');
      for (const t of project.tracks)
        if (warmthPlace(t.channel, 'track') !== place)
          channelOps.push({ op: 'updateChannel', target: t.id, patch: { warmth: place } });
      done.push(
        place === 'off' ? 'no Console Warmth on any track' : `every track takes Console Warmth ${place} its plugins`,
      );
    }
    // Stereo Out's place, as its own Warmth row sets it
    const out = str(args, 'warmth_stereo_out') as WarmthPlace | undefined;
    if (out !== undefined) {
      if (out !== 'after' && out !== 'before' && out !== 'off')
        throw new ToolError('"warmth_stereo_out" is "after" (its plugins), "before" (them) or "off"');
      if (warmthPlace(project.master, 'master') !== out)
        channelOps.push({ op: 'updateChannel', target: 'master', patch: { warmth: out } });
      done.push(
        out === 'off' ? 'no Console Warmth on Stereo Out' : `Stereo Out takes Console Warmth ${out} its plugins`,
      );
    }
    // who it's by and its album: the library's, beside the song (outside undo)
    const details: { artist?: string | null; album?: string | null } = {};
    for (const field of ['artist', 'album'] as const) {
      const v = str(args, field)?.trim();
      if (v === undefined) continue;
      details[field] = v === '' || /^(none|no one|nobody|null)$/i.test(v) ? null : v.replace(/\s+/g, ' ');
    }
    const outside = Object.keys(details).length > 0;
    if (!done.length && !outside)
      throw new ToolError(
        comment !== undefined
          ? `The song has ${comment.trim() ? 'those comments' : 'no comments'} already`
          : 'Say what to set: title, tempo (ramp_from, text, mm), key, meter, comment, warmth (warmth_tone, warmth_power, warmth_tracks, warmth_stereo_out), artist or album; or what to remove',
      );
    const label = done.join('; ');
    // (asked first: a creation's song refuses them, and then nothing else changes either)
    let saved: { artist: string | null; album: string | null } = { artist: null, album: null };
    if (outside) {
      try {
        saved = await ctx.api.details(details);
      } catch (err) {
        if (err instanceof ApiError && err.status === 400) throw new ToolError(err.message);
        throw err;
      }
    }
    // (the tempo in the same patch as the rest, the recordings it keeps in place after it)
    const [tempoSet, ...refits] = tempoChange;
    if (tempoSet?.op === 'setProject') Object.assign(patch, tempoSet.patch);
    const ops: Op[] = [
      ...(Object.keys(patch).length ? [{ op: 'setProject', patch } as Op] : []),
      ...refits,
      ...channelOps,
    ];
    if (ops.length) await change(ctx, project, ops, label[0]?.toUpperCase() + label.slice(1));
    if (!outside) return { text: `Set ${label}.`, progress: `Set ${label}` };
    const said = (['artist', 'album'] as const)
      .filter((f) => f in details)
      .map((f) => (saved[f] ? `${f} "${saved[f]}"` : `no ${f}`));
    const all = [...done, ...said].join('; ');
    const what = said.length === 1 ? `The ${Object.keys(details)[0]} is` : 'The artist and album are';
    return {
      text: `Set ${all}. ${what} kept beside the song, outside undo: undo doesn't take ${said.length === 1 ? 'it' : 'them'} back.`,
      progress: `Set ${all}`,
    };
  },
};

/**
 * A new song, started from a request ("start a new song called Rain…"): made empty under its title, the
 * request's attachments copied to it, opened in the studio, and the rest of the request (`request`)
 * started there as a request of its own. Its other settings are that request's to make.
 */
async function startSong(ctx: Parameters<Tool['run']>[0], args: Record<string, unknown>) {
  const title = need(args, 'title').trim();
  const request = str(args, 'request')?.trim();
  if (!request)
    throw new ToolError(
      'Say "request": what to do in the new song, in their words (its tracks, its tempo from a melody…)',
    );
  const others = ['tempo', 'key', 'meter', 'comment', 'artist', 'album', 'at', 'warmth', 'warmth_tone'].filter(
    (k) => args[k] !== undefined,
  );
  if (others.length)
    throw new ToolError(`With "new", say ${others.join(', ')} in "request": the new song's request sets them`);
  let made: Awaited<ReturnType<typeof ctx.api.newSong>>;
  try {
    made = await ctx.api.newSong({ title, request });
  } catch (err) {
    // (refused, or the terminal's: there `holo new` makes it)
    if (err instanceof ApiError && (err.status === 400 || err.status === 501)) throw new ToolError(err.message);
    throw err;
  }
  return {
    text: `Started "${made.title}" (${made.project})${made.opened ? ' and opened it in their studio' : ': their studio is away, and it opens there when they choose it'}. The rest of the request runs there now as a request of its own, with this request's attachments. Nothing changed in this song: finish, saying so.`,
    progress: `Started "${made.title}"`,
  };
}

/**
 * A change asked for in another of the user's songs: the request (`request`) started there as one of its
 * own, whether or not a studio has it open. This song isn't touched, and that one undoes on its own.
 */
async function askInSong(ctx: ToolContext, args: Args): Promise<ToolResult> {
  const request = str(args, 'request')?.trim();
  if (!request) throw new ToolError('Say "request": what to do in that song, in their words');
  const others = Object.keys(args).filter((k) => !['in_song', 'request', 'new'].includes(k) && args[k] !== undefined);
  if (others.length) throw new ToolError(`With "in_song", say ${others.join(', ')} in "request"`);
  const song = songNamed(await ctx.api.songs(), str(args, 'in_song') ?? '');
  if (song.here) throw new ToolError(`"${song.title}" is this song: change it with the tools`);
  try {
    await ctx.api.requestIn(song.id, request);
  } catch (err) {
    // (at work on another request, say, or the terminal's: there --song chooses)
    if (err instanceof ApiError && [400, 409, 501].includes(err.status)) throw new ToolError(err.message);
    throw err;
  }
  return {
    text: `Started in "${song.title}" [${song.id}], as a request of its own: its reply waits there, and it undoes there. It isn't done yet: say it's under way, not what it did. Nothing changed in this song.`,
    progress: `Started in "${song.title}"`,
  };
}

export const marker: Tool = {
  name: 'marker',
  kind: 'change',
  summary:
    'Add, rename or remove a marker (a named place on the timeline: "Verse", "Chorus"). {"at": "17", "name": "Chorus"} adds one at bar 17 (or renames the one already there); {"name": "Chorus", "remove": true} removes it (or give "at" to remove the one there).',
  args: [
    { name: 'at', type: 'string', describe: 'Its position, bar.beat.sixteenth, e.g. "17"' },
    { name: 'name', type: 'string', describe: 'Its name, e.g. "Chorus"', maxLength: 60 },
    { name: 'remove', type: 'boolean', describe: 'Remove the marker named, or the one at "at"', default: false },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const name = str(args, 'name')?.trim();
    const atText = str(args, 'at');
    const tick = atText ? position(project, atText) : undefined;
    if (bool(args, 'remove')) {
      const gone = project.markers.filter(
        (m) => (tick !== undefined && m.tick === tick) || (name && m.name.toLowerCase() === name.toLowerCase()),
      );
      if (!gone.length)
        throw new ToolError(
          `No such marker. The markers: ${project.markers.map((m) => `"${m.name}" at ${at(project, m.tick)}`).join(', ') || 'none'}`,
        );
      const markers = project.markers.filter((m) => !gone.includes(m));
      const label = `Removed marker ${gone.map((m) => `"${m.name}"`).join(', ')}`;
      await change(ctx, project, [{ op: 'setProject', patch: { markers } }], label);
      return { text: `${label}.`, progress: label };
    }
    if (tick === undefined || !name) throw new ToolError('A marker needs "at" and "name"');
    const there = project.markers.find((m) => m.tick === tick);
    const markers = there
      ? project.markers.map((m) => (m === there ? { ...m, name } : m))
      : [...project.markers, { id: newId('mrk'), tick, name }].sort((a, b) => a.tick - b.tick);
    const label = there
      ? `Renamed the marker at ${at(project, tick)} "${name}"`
      : `Marker "${name}" at ${at(project, tick)}`;
    await change(ctx, project, [{ op: 'setProject', patch: { markers } }], label);
    return { text: `${label}.`, progress: label };
  },
};

export const chords: Tool = {
  name: 'chords',
  kind: 'change',
  summary:
    'The song\'s chord symbols: what the Chords lane shows over the tracks and the Score over the staff (they\'re written, not played: no instrument follows them). With nothing, lists them by position. {"at": "9", "symbol": "Dm7"} sets the chord at a position (bar or bar.beat), replacing one there; {"at": "9.3", "remove": true} takes it away; "set" writes several at once: "9=Dm7 9.3=G7 10=Cmaj7" (an empty value removes: "11=").',
  args: [
    { name: 'at', type: 'string', describe: 'Where: a bar or bar.beat, e.g. "9" or "9.3"' },
    { name: 'symbol', type: 'string', describe: 'The chord as written, e.g. "Dm7", "G7/B", "Cmaj7"', maxLength: 24 },
    { name: 'remove', type: 'boolean', describe: 'Remove the chord at "at"', default: false },
    { name: 'set', type: 'string', describe: 'Several: "9=Dm7 9.3=G7 10=Cmaj7"', maxLength: 2000 },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const list = (p: Project) =>
      p.chords.length
        ? [...p.chords]
            .sort((a, b) => a.tick - b.tick)
            .map((c) => `${at(p, c.tick)} ${c.symbol}`)
            .join(', ')
        : 'none';
    const pairs: [number, string][] = [];
    const several = str(args, 'set')?.trim();
    if (several) {
      for (const word of several.split(/\s+/)) {
        const cut = word.indexOf('=');
        if (cut < 1) throw new ToolError(`"${word}" isn't a chord at a position: write them as "9=Dm7 9.3=G7"`);
        pairs.push([position(project, word.slice(0, cut)), word.slice(cut + 1)]);
      }
    }
    const where = str(args, 'at');
    if (where) {
      const tick = position(project, where);
      if (bool(args, 'remove')) {
        if (!project.chords.some((c) => c.tick === tick))
          throw new ToolError(`No chord at ${at(project, tick)}. The chords: ${list(project)}`);
        pairs.push([tick, '']);
      } else {
        const symbol = str(args, 'symbol')?.trim();
        if (!symbol) throw new ToolError('Say the chord: "symbol" (e.g. "Dm7"), or "remove": true');
        pairs.push([tick, symbol]);
      }
    }
    if (!pairs.length) return { text: `The chords: ${list(project)}.` };
    // one after the other, each on the song as the last left it: together they're one change
    let written = project.chords;
    for (const [tick, symbol] of pairs) written = withChord(written, tick, symbol);
    const song = { ...project, chords: written };
    const label =
      pairs.length === 1
        ? `Chord ${(pairs[0] as [number, string])[1] || 'removed'} at ${at(project, (pairs[0] as [number, string])[0])}`
        : `${plural(pairs.length, 'chord')} written`;
    await change(ctx, project, [{ op: 'setProject', patch: { chords: song.chords } }], label);
    return { text: `${label}. The chords now: ${list(song)}.`, progress: label };
  },
};

export const cycle: Tool = {
  name: 'cycle',
  kind: 'change',
  summary:
    'Set the cycle (the span playback loops over while the user works): {"from": "9", "to": "17"} loops bars 9–16 ("to" is where it ends, not played); "to" left out loops four bars. {"off": true} turns it off. "play_from" is where Play starts while it\'s on, in the user\'s studio (that device\'s setting, not the song\'s; song_status says which): "top", the default, the cycle\'s start every time, Record too, and Stop pressed again goes back there (the cycle shows teal); "playhead", from the playhead when it\'s inside the cycle (the cycle shows yellow). A transport play from a bar inside the cycle plays from that bar either way. It goes alone ({"play_from": "top"}) or with a span.',
  args: [
    { name: 'from', type: 'string', describe: 'Where it starts, bar.beat.sixteenth, e.g. "9"' },
    { name: 'to', type: 'string', describe: 'Where it ends (not played), e.g. "17"' },
    { name: 'off', type: 'boolean', describe: 'Turn the cycle off', default: false },
    {
      name: 'play_from',
      type: 'enum',
      values: ['top', 'playhead'],
      describe: 'Where Play starts while the cycle is on: "top" (its start, every time) or "playhead"',
    },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const playFrom = str(args, 'play_from') as CycleFrom | undefined;
    const said =
      playFrom === 'top'
        ? 'Play and Record start at the top of the cycle'
        : playFrom === 'playhead'
          ? 'Play starts at the playhead'
          : '';
    if (playFrom) await ctx.api.transport({ action: 'cycleFrom', from: playFrom });
    if (playFrom && !bool(args, 'off') && str(args, 'from') === undefined)
      return { text: `${said} while the cycle is on.`, progress: said };
    if (bool(args, 'off')) {
      await change(
        ctx,
        project,
        [{ op: 'setProject', patch: { cycle: { ...project.cycle, on: false } } }],
        'Cycle off',
      );
      return { text: `The cycle is off.${said ? ` ${said} once it's on.` : ''}`, progress: 'Cycle off' };
    }
    const start = position(project, str(args, 'from'), 'start');
    const toText = str(args, 'to');
    const end = toText ? position(project, toText, 'end') : start + ticksPerBar(meterAt(project.meter, start)) * 4;
    if (end <= start) throw new ToolError('The cycle ends after it starts');
    const label = `Cycle ${barsText(project, start, end)}`;
    await change(ctx, project, [{ op: 'setProject', patch: { cycle: { on: true, start, end } } }], label);
    return { text: `${label}, on.${said ? ` ${said}.` : ''}`, progress: label };
  },
};

export const looping: Tool = {
  name: 'looping',
  kind: 'change',
  summary:
    'Make the song a loop (a game\'s, an app\'s or a website\'s music): bounces and renders play it as it loops forever, its end ringing into its start, then "tail" seconds of its start again. {"start": "1", "end": "57", "tail": 4}; {"off": true} makes it an ordinary song again.',
  args: [
    { name: 'start', type: 'string', describe: 'Where the loop starts, e.g. "1"' },
    { name: 'end', type: 'string', describe: 'Where it ends and goes back to the start, e.g. "57"' },
    { name: 'tail', type: 'number', describe: 'Seconds of the start played again after a turn', min: 0, max: 60 },
    { name: 'off', type: 'boolean', describe: 'No longer a loop', default: false },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    if (bool(args, 'off')) {
      await change(ctx, project, [{ op: 'setProject', patch: { loop: null } }], 'Not a loop');
      return { text: 'The song is no longer a loop.', progress: 'Not a loop' };
    }
    const start = position(project, str(args, 'start'), 'start');
    const end = position(project, str(args, 'end'), 'end');
    if (end <= start) throw new ToolError('The loop ends after it starts');
    const tail = num(args, 'tail') ?? project.loop?.tail ?? 0;
    const label = `A loop: ${barsText(project, start, end)}, tail ${tail} s`;
    await change(ctx, project, [{ op: 'setProject', patch: { loop: { start, end, tail } } }], label);
    return { text: `${label}.`, progress: label };
  },
};

/** Each operation: the fields it needs, or why it isn't taken here. */
const OPS: Record<Op['op'], Record<string, 'string' | 'number' | 'object' | 'array'> | 'confirm' | string> = {
  setProject: { patch: 'object' },
  addTrack: { track: 'object' },
  removeTrack: 'confirm',
  moveTrack: { track: 'string', index: 'number' },
  updateTrack: { track: 'string', patch: 'object' },
  updateChannel: { target: 'string', patch: 'object' },
  addPlugin: { target: 'string', slot: 'string', plugin: 'object' },
  updatePlugin: { target: 'string', plugin: 'string', patch: 'object' },
  removePlugin: { target: 'string', plugin: 'string' },
  movePlugin: { target: 'string', plugin: 'string', index: 'number' },
  addBus: { bus: 'object' },
  removeBus: 'confirm',
  updateBus: { bus: 'string', patch: 'object' },
  moveBus: { bus: 'string' },
  orderBuses: { buses: 'array' },
  addRegion: { track: 'string', region: 'object' },
  updateRegion: { track: 'string', region: 'string', patch: 'object' },
  removeRegion: 'confirm',
  moveRegion: { from: 'string', to: 'string', region: 'string' },
  splitRegion: { track: 'string', region: 'string', at: 'number', id: 'string' },
  arrange: { edit: 'string', from: 'number', to: 'number' },
  setNotes:
    'setNotes replaces a whole region from your copy, and the user may be editing it: use setNotesIn (only the notes starting in [from, to)) or addNotes',
  addNotes: { track: 'string', region: 'string', notes: 'array' },
  setNotesIn: { track: 'string', region: 'string', from: 'number', to: 'number', notes: 'array' },
  setMarksIn: { track: 'string', region: 'string', from: 'number', to: 'number', marks: 'array' },
  setCC: { track: 'string', region: 'string', lane: 'string', points: 'array' },
  setAutomation: { target: 'string', param: 'string', points: 'array' },
  addFile: 'Files come from the user (a recording dropped on the studio); no tool adds one',
  setFrozen:
    'A track is frozen by rendering it on the host: track_set with "freeze" (true or false), or the stack tool\'s "freeze" and "unfreeze"',
  addStack: { stack: 'object', tracks: 'array' },
  updateStack: { stack: 'string', patch: 'object' },
  removeStack: { stack: 'string' },
  moveStack: { stack: 'string', index: 'number' },
};

const CONFIRM_FIELDS: Record<string, Record<string, 'string'>> = {
  removeTrack: { track: 'string' },
  removeBus: { bus: 'string' },
  removeRegion: { track: 'string', region: 'string' },
};

export const opsApply: Tool = {
  name: 'ops_apply',
  kind: 'change',
  summary:
    'Raw session operations, for what no other tool covers (moving or splitting regions, region names and colors, controller lanes, buses, sends, score marks…). Each is an object {"op": KIND, …} as in HO[LO]\'s session format, with ids from song_show (track ids trk_…, region ids rgn_…, bus ids bus_…); ticks are 960 to a quarter note, and note times are ticks from their region\'s start. Kinds: setProject (its patch also takes "midiMap", the song\'s MIDI controls, all of them: [{"port": "*", "channel": 0, "message": "cc", "number": 74, "target": TRACK_ID, "param": "fx:PLUGIN_ID:PARAM"}], as song_show lists them), addTrack, moveTrack, updateTrack, updateChannel (a track\'s or a bus\'s fader, pan, mute, sends, output: "target" its id), addPlugin, updatePlugin, removePlugin, movePlugin, addBus, updateBus (a bus\'s name and color only), moveBus (its place in the mixer: "index" from 0, or "before" or "after" a bus id; nothing heard changes), orderBuses ("buses": ids in the mixer\'s order), addRegion, updateRegion, moveRegion, splitRegion (track, region, at a tick inside it, id for the right half), arrange (edit insert, delete, copy or move; from, to and at in ticks on bar lines), addNotes, setNotesIn (replaces only the notes starting in [from, to)), setMarksIn, setCC, setAutomation, and the track stacks\' addStack, updateStack, removeStack, moveStack (the stack tool does these by name); removeTrack, removeRegion, removeBus, and arrange\'s delete and move only with "confirm": true. They\'re tried first and refused, with the reason, if any would fail (a patch field the op doesn\'t take, a bus routed into a loop). Example: {"ops": [{"op": "updateRegion", "track": "trk_…", "region": "rgn_…", "patch": {"name": "Intro"}}], "label": "Named the intro"}.',
  args: [
    {
      name: 'ops',
      type: 'array',
      items: 'object',
      describe: 'The operations, in order',
      required: true,
      maxLength: 200,
    },
    { name: 'label', type: 'string', describe: 'What they do, in a few words', required: true, maxLength: 80 },
    {
      name: 'confirm',
      type: 'boolean',
      describe: 'true to allow removing tracks, regions or buses, or deleting or moving bars',
      default: false,
    },
  ],
  async run(ctx, args) {
    const list = (args.ops as Record<string, unknown>[]) ?? [];
    if (!list.length) throw new ToolError('No operations');
    const confirm = bool(args, 'confirm') === true;
    list.forEach((op, i) => {
      const kind = op.op;
      if (typeof kind !== 'string' || !(kind in OPS))
        throw new ToolError(`ops[${i}]: "op" must be one of ${Object.keys(OPS).join(', ')}`);
      let rule = OPS[kind as Op['op']];
      if (rule === 'confirm') {
        if (!confirm)
          throw new ToolError(`ops[${i}]: ${kind} removes something: send "confirm": true if the user wants it`);
        rule = CONFIRM_FIELDS[kind] ?? {};
      }
      if (typeof rule === 'string') throw new ToolError(`ops[${i}]: ${rule}`);
      if (kind === 'arrange' && (op.edit === 'delete' || op.edit === 'move') && !confirm)
        throw new ToolError(
          `ops[${i}]: arrange ${op.edit} takes bars out of the song: send "confirm": true if the user wants it`,
        );
      for (const [field, type] of Object.entries(rule)) {
        const v = op[field];
        const ok =
          type === 'array'
            ? Array.isArray(v)
            : type === 'object'
              ? typeof v === 'object' && v !== null && !Array.isArray(v)
              : typeof v === type;
        if (!ok)
          throw new ToolError(`ops[${i}] (${kind}): "${field}" must be ${type === 'array' ? 'a list' : `a ${type}`}`);
      }
    });
    const project = await ctx.api.song();
    const label = need(args, 'label');
    const revision = await change(ctx, project, list as unknown as Op[], label);
    return {
      text: `Applied ${plural(list.length, 'operation')}: ${label}${revision ? ` (revision ${revision})` : ''}.`,
      progress: label,
    };
  },
};

export const songTools: Tool[] = [songStatus, songShow, songSet, marker, chords, cycle, looping, opsApply];
