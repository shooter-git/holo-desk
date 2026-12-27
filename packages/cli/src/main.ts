#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
/**
 * holo: HO[LO] Desk from the command line. Everything it changes goes through the open studio when
 * there is one (so you see and hear it at once, and can undo it), or straight to the saved song.
 * Run `holo help` for the commands.
 */
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import {
  articulationListOp,
  BPM_MAX,
  BPM_MIN,
  keptPoints,
  laneTolerance,
  meterOps,
  meterText,
  notesOnArticulations,
  outOfDateBy,
  outOfDateLine,
  type PackInstruments,
  type PresetKind,
  parseMeter,
  spliceLane,
  tempoOps,
  thinPoints,
  trackOffers,
  withMeterAt,
  withoutMeterAt,
  withoutTempoAt,
  withTempoAt,
  withTempoUpToDate,
  writtenTempo,
} from '@holo/agent/edits';
import { MONITOR_MODES, MONITOR_NAMES, type MonitorMode } from '@holo/engine';
import { installKind } from '@holo/host/install-kind';
import { ownPacksText, songFileSizeProblem } from '@holo/host/song-file';
import { newerStudio, renderNeeds, startHolo } from '@holo/host/words';
import {
  AUTOMATION_MODES,
  type AutomationMode,
  applyOps,
  asTrackColor,
  automationModeName,
  automationTargets,
  COMMENT_MAX,
  canPerform,
  chosenInstrument,
  DIVISIONS,
  DYNAMICS,
  FM6_SOUNDS,
  findTrack,
  formatBarBeat,
  hasDynamics,
  type Instrument,
  isTrackIcon,
  type KitPad,
  kitPadKnobs,
  type MiddleC,
  macroValues,
  meterAt,
  type Note,
  newAudioTrack,
  newPlugin,
  newRegion,
  newTrack,
  newTrackColor,
  noteName,
  type Op,
  onPerformance,
  PLUGINS,
  PPQ,
  PRISM_SOUNDS,
  type Project,
  packLookup,
  padLines,
  parseNotation,
  parsePosition,
  parseProject,
  performanceSwitch,
  playsDynamics,
  pluginDef,
  type SampleMic,
  SYNTH_MACROS,
  SYNTH_PRESETS,
  samplerKnobs,
  samplerKnobValue,
  secondsToTick,
  synthParam,
  type TempoPoint,
  TRACK_ICONS,
  type Track,
  ticksPerBar,
  tickToSeconds,
  trackLanes,
  WARMTH_DRIVE_MAX,
  WARMTH_START,
  WARMTH_TONE_MAX,
  type Warmth,
  warmthPlace,
  warmthText,
} from '@holo/session';
import { FREEZE_AGAIN, TOOL_HELP } from './commands.ts';
import type { ShareState } from './link.ts';
import { scanCommand } from './scan.ts';
import { scoreCommand } from './score.ts';

const BASE = (process.env.HOLO_URL ?? `http://127.0.0.1:${process.env.HOLO_PORT ?? 47800}`).replace(/\/$/, '');
const AUTHOR = process.env.HOLO_AUTHOR ?? 'AI';

// ---- arguments ----

const argv = process.argv.slice(2);
const command = argv.shift() ?? 'help';
const flags = new Map<string, string | true>();
const words: string[] = [];
/** Flags that never take a value. */
const SWITCHES = new Set([
  'replace',
  'new',
  // (holo track duplicate's and holo stack duplicate's: the sound alone, no regions)
  'empty',
  // (holo fx copy's: the plugin's automation with it)
  'automation',
  // (holo sound save's: the instrument alone)
  'instrument-only',
  'help',
  'no-wait',
  'smooth',
  'linear',
  'thin',
  'no-finish',
  'no-loop',
  'all-samples',
  'stems',
  'whole',
  // (experiences: holo init, build, send, update-engine and experience)
  'private',
  'public',
  'no-lfs',
  'no-trace',
  'force',
  'older',
  'any-node',
  'from-experience',
  // (the commands that do what the agent's tools do)
  'confirm',
  'clear',
  'json',
  'analyze',
  'available',
  'remove',
  // (holo articulations: drop those no note is on)
  'refresh',
  // (holo tempo's)
  'mark',
  'no-mark',
  // (holo match's, and holo audio's --match)
  'match',
  'no-tempo',
  'line-up',
  'no-line-up',
  // (holo transpose's)
  'up',
  'down',
  'no-notes',
  'no-key',
  'no-chords',
  'no-effects',
  'lines',
  'flat',
  // (holo mcp's)
  'all-songs',
  // (holo link's: only while its window is open)
  'here',
  'read-only',
  'shared',
]);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] as string;
  if (a.startsWith('--')) {
    const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
    const next = argv[i + 1];
    if (inline !== undefined) flags.set(k, inline);
    else if (SWITCHES.has(k)) flags.set(k, true);
    else if (next !== undefined && !next.startsWith('--')) {
      flags.set(k, next);
      i++;
    } else flags.set(k, true);
  } else words.push(a);
}
const flag = (k: string): string | undefined => {
  const v = flags.get(k);
  return v === true ? '' : v;
};
const has = (k: string) => flags.has(k);

// ---- the server ----

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: init?.body ? { 'content-type': 'application/json', ...init?.headers } : init?.headers,
    });
  } catch {
    throw new Error(`HO[LO] isn't answering at ${BASE}. ${startHolo(installKind())}`);
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      msg = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      // plain text
    }
    throw new Error(msg || `${res.status} ${res.statusText}`);
  }
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('json') ? JSON.parse(text) : text) as T;
}

interface LiveState {
  editor: boolean;
  state: {
    project: string | null;
    title: string | null;
    playing: boolean;
    recording: boolean;
    tick: number;
    position: string;
    bpm: number;
    selection: { track: string | null; regions: string[]; notes: number };
    cycle: { on: boolean; start: number; end: number; from?: 'playhead' | 'top' };
    middleC: MiddleC;
    midiPorts: string[];
    latencyMs: number | null;
    device: string;
  } | null;
  peers: { role: string; name: string }[];
}

const live = () => call<LiveState>('/api/live/state');

/** The song to work on: --song, else the one open in the studio, else the most recent. */
async function songId(): Promise<string> {
  const given = flag('song');
  if (given) return given;
  const l = await live();
  if (l.state?.project) return l.state.project;
  const rows = await call<{ id: string }[]>('/api/projects');
  if (!rows[0]) throw new Error('There are no songs yet: make one with `holo new "Title"`');
  return rows[0].id;
}

const song = async (): Promise<Project> => call<Project>(`/api/projects/${await songId()}`);

async function ops(project: Project, list: Op[], label: string): Promise<void> {
  const r = await call<{ via: string; revision?: number }>(`/api/projects/${project.id}/ops`, {
    method: 'POST',
    body: JSON.stringify({ ops: list, author: AUTHOR, label }),
  });
  console.log(
    `${label} (${r.via === 'studio' ? 'in the open studio' : 'saved'}${r.revision ? `, revision ${r.revision}` : ''})`,
  );
  // a frozen track edited plays live until it's frozen again: said, as the agent is told
  let thawed: Track[] = [];
  try {
    thawed = outOfDateBy(project, applyOps(project, list));
  } catch {
    // (HO[LO] took it: what this side makes of it doesn't matter)
  }
  if (thawed.length) console.log(outOfDateLine(thawed, FREEZE_AGAIN));
}

// ---- helpers ----

/** How notes are named: --names c3 (middle C is C3), else scientific (middle C is C4). */
const names = (): MiddleC => {
  const n = flag('names')?.toUpperCase();
  if (n === 'C3') return 'C3';
  if (n === undefined || n === 'C4') return 'C4';
  throw new Error('--names takes c3 (middle C is C3) or c4 (middle C is C4, the default)');
};

function unitTicks(): number {
  const u = flag('unit') ?? '1/8';
  const t = DIVISIONS[u];
  if (!t) throw new Error(`--unit must be one of ${Object.keys(DIVISIONS).join(', ')}`);
  return t;
}

function parseInstrument(spec: string, project?: Project): Instrument {
  if (spec.startsWith('synth:')) return { type: 'synth', preset: spec.slice(6) };
  if (/^sample:/i.test(spec)) {
    // a Sampler: one of the song's own recordings, by its id or its name, played from the keys
    const want = spec.slice(7).trim().toLowerCase();
    const bare = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase();
    const files = project?.files ?? [];
    const file =
      files.find((f) => f.id === want) ??
      files.find((f) => f.name.toLowerCase() === want || bare(f.name) === want) ??
      files.find((f) => bare(f.name).startsWith(want));
    if (!file)
      throw new Error(
        `No recording "${spec.slice(7).trim()}" in the song${files.length ? `: ${files.map((f) => f.name).join(', ')}` : ' (holo audio brings one in)'}. For an audio region's stretch: holo sampler make NAME --region REGION`,
      );
    return { type: 'sample', file: file.id };
  }
  if ((SYNTH_PRESETS as readonly string[]).includes(spec)) return { type: 'synth', preset: spec };
  const [pack, name] = spec.split('/');
  if (pack && name) return { type: 'sampler', pack, name };
  throw new Error(
    `Instrument "${spec}": use a preset ("synth:Warm Pad") or pack/name ("vsco2/violins_pizz"); \`holo instruments\` lists them`,
  );
}

/** `--performance on|off`, where it's given. */
function performanceFlag(): boolean | undefined {
  const v = flag('performance');
  if (v === undefined) return undefined;
  if (!/^(on|off)$/i.test(v)) throw new Error('--performance is on or off');
  return v.toLowerCase() === 'on';
}

/** An instrument as a track takes it: on the Performance player where it starts there, or as `--performance` says. */
function onPlayer(
  next: Instrument,
  current: Instrument | null,
  packs: PackInstruments[],
  on: boolean | undefined,
): Instrument {
  if (on && !canPerform(next, packs))
    throw new Error(
      next.type === 'sampler'
        ? `${next.pack}/${next.name} has no Performance data in its pack: it plays a note at a time`
        : "Only a pack's instrument has a Performance player",
    );
  return chosenInstrument(next, current, packs, on);
}

function trackOf(project: Project, ref: string | undefined) {
  if (!ref) {
    throw new Error(`Say which track (--track NAME). Tracks: ${project.tracks.map((t) => t.name).join(', ')}`);
  }
  const t = findTrack(project, ref);
  if (!t) throw new Error(`No track "${ref}". Tracks: ${project.tracks.map((x) => x.name).join(', ')}`);
  return t;
}

function position(project: Project, text: string | undefined, fallback = 0): number {
  return text ? parsePosition(project.meter, text) : fallback;
}

function parseParams(list: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const w of list) {
    // (a kit's microphone knobs are mic:<id>)
    const m = /^([\w:-]+)=(-?[\d.]+)$/.exec(w);
    if (!m) throw new Error(`"${w}": parameters are name=number (e.g. mix=30)`);
    out[m[1] as string] = Number(m[2]);
  }
  return out;
}

/** Notes into a track from `start`: into the region there (grown to fit), or a new one on whole bars. */
function writeOps(
  project: Project,
  trackRef: string,
  start: number,
  notes: Note[],
  replace: boolean,
): { ops: Op[]; region: string } {
  const track = trackOf(project, trackRef);
  const end = Math.max(start + 1, ...notes.map((n) => n.t + n.d));
  const bar = ticksPerBar(meterAt(project.meter, start));
  const list: Op[] = [];
  const region = track.regions.find((r) => start >= r.start && start < r.start + r.length);
  if (!region) {
    const s = Math.floor(start / bar) * bar;
    const fresh = newRegion(s, Math.max(bar, Math.ceil((end - s) / bar) * bar), '');
    fresh.notes = notes.map((n) => ({ ...n, t: n.t - s }));
    list.push({ op: 'addRegion', track: track.id, region: fresh });
    return { ops: list, region: fresh.id };
  }
  if (end > region.start + region.length) {
    list.push({
      op: 'updateRegion',
      track: track.id,
      region: region.id,
      patch: { length: Math.ceil((end - region.start) / bar) * bar },
    });
  }
  const shifted = notes.map((n) => ({ ...n, t: n.t - (region as { start: number }).start }));
  if (replace) {
    const kept = region.notes.filter((n) => {
      const at = (region as { start: number }).start + n.t;
      return at < start || at >= end;
    });
    list.push({ op: 'setNotes', track: track.id, region: region.id, notes: [...kept, ...shifted] });
  } else list.push({ op: 'addNotes', track: track.id, region: region.id, notes: shifted });
  return { ops: list, region: region.id };
}

// ---- commands ----

const HELP = `holo: HO[LO] Desk from the command line (server: ${BASE})

Seeing
  holo status                         the studio: song, playhead, selection, MIDI devices, latency
  holo songs                          every song
  holo show [--track T] [--from 9] [--to 17] [--names c3]
                                      the song, or a track's notes bar by bar
  holo score show [--part P1] [--bars 5-8]   the song as a score, bar by bar (holo score help for more)
  holo instruments                    built-in presets, every sample-pack instrument, and the installed plugin
                                      instruments an open studio reaches (--instrument "plugin:NAME")
  holo plugins [TYPE|--type TYPE]     the stock plugins: each one's parameters, ranges and presets (or one's)

Writing (positions are bar.beat.sixteenth: 14, 14.3, 14.3.2; notes as "D5:1 B5:2 (D4 F#4 A4):2 r:1";
  [pizz] … [arco] puts the notes between on the track's Pizzicato: holo articulations lists what it's offered)
  holo write --track T --at 14 [--unit 1/8] [--velocity 90] [--replace] "NOTES"
  holo score write FILE|-|"bar 5 …"   bars of a score from text, as \`holo score show\` prints them
  holo scan list | show SCAN | status   sheet music scanned in the studio, read a system at a time
  holo clear --track T --from 14 --to 18
  holo track add NAME --instrument synth:"Warm Pad"|pack/name|sample:RECORDING [--performance on|off]
  holo track duplicate T [--empty] [--name "Violins II"]   a copy right under it: the same instrument,
                                      effects, sends and settings, with its parts (--empty: without)
  holo track set T [--volume -6] [--pan -0.3] [--mute on|off] [--solo on|off] [--instrument …] [--arm on|off]
                   [--inactive on|off]   (inactive: kept, but not played, loaded or recorded)
                   [--performance on|off]   a pack's strings (and what else its pack measured) played as
                                      phrases, each note into the next, with dynamics; new bowed strings
                                      start on it (off: a note at a time, and slurs aren't heard)
                   [--comment "Recorded with an SM-57"]   its comments, all of them ("" clears them)
                   [--warmth after|before|off]   where it takes Console Warmth (after its plugins unless set)
  holo synth T [knob=value…]           a synth's own knobs (most built-in synths have six): shown, or set
                                      e.g. holo synth Bass cutoff=500 glide=0.12 drive=0.7
                                      the six-operator FM synth's sounds and Prism's are whole patches too:
                                      holo synth Keys op2:ratio=3.5 "mod:2>1=4" · holo synth Keys --guide lists every key
  holo sampler T                       a Sampler track's settings and slices (one of the song's recordings, played from the keys)
  holo sampler make NAME --file REC | --region R     a new Sampler track (--track T: an existing track becomes one)
  holo sampler set T knob=value…       e.g. holo sampler set Loop mode=Slices tune=-2 filter=Low-pass cutoff=1200
  holo sampler slice T hits [--sensitivity 60] | even 8 | at 0.5 1.02 1.5 | clear
  holo kit T [knob=value…]             any sampled instrument's knobs: each microphone's level (dB), tune, decay
                                      e.g. holo kit Drums mic:room=-6 mic:overheads=2 tune=-1 decay=70 · holo kit Cello decay=40
  holo fx add T|bus-name|master TYPE [param=value…]     e.g. holo fx add Keys harmonizer key=9 scale=6 voice1=2
         [--preset "NAME"] [--sidechain TRACK|BUS]     e.g. holo fx add Bass compressor --sidechain Kick ratio=6
  holo fx set T TYPE|ID param=value…
  holo fx remove T TYPE|ID
  holo fx show T                       a chain, in order, with every value, preset and side chain
  holo fx preset T TYPE|ID NAME        one of the plugin's presets (holo plugins --type TYPE lists them)
  holo fx sidechain T TYPE|ID SOURCE|none   the track or bus a plugin listens to in place of its own sound
                                      (a compressor ducks to it, a gate opens to it; heard before its fader)
  holo fx bypass T TYPE|ID on|off
  holo fx to-notes T [TYPE|ID] [--from 9 --to 17]   (or --track T --plugin P) what a MIDI effect plays (a drummer,
                                       an arpeggio…) written as notes over the cycle or the regions, the effect bypassed
  holo fx copy T TYPE|ID --to T2 [--over X|all] [--index N] [--automation]   a plugin onto another track or bus
  holo fx copy T --chain [audio|midi] --to T2 [--over all]   a whole chain (--over all: in place of its own)
  holo fx move T TYPE|ID --before X | --after X | --index N
  holo fx add T "plugin:NAME"          an installed plugin (holo plugins and holo instruments list them; holo
                                       track add NAME --instrument "plugin:NAME" plays one), played by HO[LO] Engine
  holo fx params T instrument|NAME|ID [--search WORDS]   an installed plugin's parameters by name, its own text
  holo fx set T instrument|NAME|ID "Cutoff=0.4"…        set them by name, 0 to 1
  holo fx sound T instrument|NAME|ID list | save NAME | use NAME   its sounds kept under names, for any song
  holo fx window T instrument|NAME|ID look|open|close|click|scroll|type|key [--x N --y N] [--text T]
                 [--amount N] [--clicks 2] [--out picture.jpg]   its own window, seen and worked as a hand would
  holo automate --track T PARAM 9=-12 13=-3 17=-12 [--smooth]   a lane through those points (bar=value);
                                      --smooth eases between them instead of straight lines
         PARAM: volume (dB) | pan (-1..1) | mute (0/1) | distance (0 near..1 far, on a stage) | send:BUS (dB)
                | dynamics (0..100 %, how hard a track on the Performance player is played, always eased)
                | TYPE.PARAM (reverb.mix, eq.b2Gain…)
  holo automate --track T PARAM clear|off|read
  holo automate --track T [PARAM] --mode off|read|touch|latch|write   a lane's mode, or every lane's on T
                                      without PARAM (touch, latch and write play as read; a hand on the
                                      control records over the lane as the song plays in the studio)
  holo automate --track T PARAM 9=-12 … [--thin] [--replace] [--mode M]   --thin keeps only the points
                                      that hold the shape; --replace writes over their stretch only
  holo tempo BPM | holo key "A lydian" | holo marker 9 "Chorus"
  holo tempo BPM --at BAR [--text "Allegro"] [--mark]    a tempo change there (words over it, its ♩ = mark shown)
  holo tempo BPM --from BAR --at BAR [--text "rit."]    a gradual change (rit., accel.), arriving at BPM at --at
  holo tempo --at BAR --remove                         recordings keep their time in seconds (--recordings move:
                                      with the bars, as holo tempo BPM alone does); notes keep their bars
  holo meter 3/4 [--at BAR] [--groups 2+2+3] | holo meter --at BAR --remove    a time signature (on a bar line)
  holo preset list [--kind effect|sound|chain|track]   your own presets, kept on the host (every song, every device)
  holo preset save T TYPE|ID "Name" | holo preset save T --chain [audio|midi] "Name"   a plugin's or a chain's
  holo preset rename "Name" "New name" [--kind K] | holo preset delete "Name" [--kind K]
  holo sound save --track T "Name" [--instrument-only]   a track as a sound of yours (the Library's Your sounds)
  holo presets export FILE.json | holo presets import FILE.json   to another HO[LO] (a name taken gets " 2")
  holo transpose +2 | holo transpose --to "D major" [--up|--down] [--no-notes] [--no-key] [--no-chords]
           [--no-effects] [--lines] [--flat]   the whole song: pitched notes (drums stay), the key and its
                                      changes, chord symbols and keyed MIDI effects, as one undo step;
                                      --lines also shifts recordings read as one line; --flat spells a
                                      key at six flats (Gb, not F#)
  holo marker 9 --rename "Verse 2" | holo marker 9 --remove | holo marker "Chorus" --remove
  holo finish --lufs -16 --ceiling -1 [--glue on|off] [--lowcut 28] [--tilt 0] | holo finish off
                                      master every bounce and render: loudness, a true-peak ceiling, glue
  holo warmth [-5…5] [--tone -3…3] | holo warmth off | holo warmth on
                                      Console Warmth, analog color on every track: -1…-5 tape, 1…5 valves,
                                      0 none; tone darker or brighter harmonics (shown with nothing)
  holo warmth tracks|stereo-out after|before|off
                                      where every track takes it (after its plugins unless set), or
                                      Stereo Out (off unless set; before its plugins, ahead of a limiter,
                                      is the usual place)
  holo looping 1 57 [--tail 4] | holo looping off
                                      the song is a loop (a game's, an app's or a website's music): renders play
                                      it as it loops forever, its end ringing into its start, then its first
                                      --tail seconds again
  holo ops FILE.json|-                raw operations (see docs/session-format.md)

In the studio, live
  holo play [--from 9] | holo stop | holo loop 9 17 | holo loop off | holo locate 9
  holo loop --play-from top|playhead  where Play starts while the cycle is on, in the open studio: its top
                                      every time (the default: Record too; drawn teal) or the
                                      playhead (drawn yellow)
  holo audition [--track T] [--bpm 90] [--unit 1/8] "NOTES"   play notes now (not recorded)
  holo listen [--seconds 8]           what you play in the next few seconds, as notes
  holo monitor off|mono|side|phone|laptop|earbuds|car   hear the mix as one speaker, its side, or a rough
                                      stand-in for a device (after the master; never in a bounce)
  holo monitor reference [TRACK|off] | ab | streaming on|off   a reference track in place of the mix, at its
                                      loudness (A/B), or both as Spotify plays them (−14 LUFS)
  holo open SONG_ID | holo new "Title"

Files and creations
  holo bounce [--format wav|flac]     render the song (or the cycle) to a 24-bit WAV or FLAC, kept with the song
                                      on the host (as the studio's Settings › Audio › Bounce as says, unless told)
  holo stems [--whole] [--by stacks] [--format wav|flac] [--out FILE.zip]
                                      the song's stems: a 24-bit WAV (or FLAC) for each track the mix is made of,
                                      in one ZIP the host makes and keeps with the song's bounces (the cycle when
                                      it's on, unless --whole; --out saves the ZIP here too; --by stacks: a file for
                                      each stack, its tracks together, and each track in none). No studio need be open
  holo import-song FILE.holo | holo export-song [FILE.holo]   the song as one file, its recordings and what it
                                      plays of your own packs with it: to open on another computer (an import is
                                      always a new song; HO[LO]'s packs it plays are installed there as ever)
  holo import-midi FILE.mid [--instruments fit|stand-in] | holo export-midi [FILE.mid]
  holo import-score FILE.musicxml|.mxl | holo export-score [FILE.musicxml]   scores, for and from notation programs
  holo audio FILE.wav|.flac [--track T] [--at 9] [--name N]   a recording or stem on an audio track
                                      (a new audio track unless --track names one)
  holo creations                      creations and their pieces (those on linked computers too)
  holo pull CREATION PIECE [--id ID]  bring a piece in from its creation (and open it); --id says which, when
                                      several linked computers offer creations of that name
  holo send                           send the open song back to its creation
  holo bin SONG --confirm [--from-experience]
                                      move a song to the bin (its recordings go); --from-experience takes an
                                      experience's song's piece out of it too, as Send writes it there (not when
                                      it changed there since the song had it: then the song stays)
  holo render [--no-wait]             the creation renders the song itself (edits and all): its own sound
                                      comes back as a soloed audio track ${renderNeeds(installKind())}
  holo runner [--creations DIR]       run creations' renderers for the studio (keep it running on the host)
  holo link URL [--creation DIR]… [--here]
                                      link an experience's music folder here (the current folder, or each DIR)
                                      to the HO[LO] at URL on another computer: its songs open there, Send writes
                                      them here (committed in a private one's .holo/), Hear it as renders here. The
                                      first time, a device allowed there approves it (Settings › Other devices).
                                      It adds to what's shared there already, and stays connected in the background,
                                      again after a restart. --here: only while this window is open
  holo link on | off                  the background connection, started when you sign in, or not
  holo link status                    the links this computer holds, and how each experience stands
  holo unlink [URL] [--creation DIR]  this computer unlinked from the studio, or one experience shared no more
  holo links                          the computers linked to the studio, their experiences, connected or not, and
                                      their last Send (approving and unlinking are an allowed device's, in Settings)
  holo host status|start|stop|restart|logs
                                      HO[LO] installed on this computer by its installer (holo host help)
  holo tailnet on|off|status          HO[LO] on your tailnet for your other devices, over HTTPS (Tailscale)
  holo pair                           a code (and a link) that pairs a phone or computer with the agent in
                                      Settings › Agent: run it on the computer HO[LO] runs on
  holo agent [key set|remove HARNESS | uses HARNESS plan|key]
                                      the agent's API keys, kept on this computer, and what each harness's
                                      requests are billed to (its plan or its key): holo agent help
  holo mcp [--creation DIR [--all-songs]] [--song ID] [--tools all|compose|mix|score|creation] [--read-only]
                                      HO[LO]'s tools for Codex, Claude Code, Cursor, Antigravity or any MCP
                                      app, over stdio (the app starts it): the agent's tools and songs_list,
                                      song_use, song_open, song_new and stems. --creation: only that
                                      experience's songs, and files only in its folder, with its own tools
                                      (piece_new, piece_send, piece_pull, creation_build…) working in it here;
                                      --tools a group, for an app that takes only so many
  holo mcp --print-config claude|codex|cursor|antigravity|desktop [--creation .] [--shared]
                                      what to add to that app, in its private scope (--shared: a project file
                                      that names no address); HO[LO] writes no app's config itself
  holo speech [install|remove|key set|remove SERVICE|use ENGINE|words FILE]
                                      speech to text for the agent's voice requests: HO[LO]'s own engine set
                                      up here (about 700 MB) or removed, a key for OpenAI or ElevenLabs, which
                                      one writes words out, or a recording's words: holo speech help
  holo voice FILE [--via ENGINE] [--out DIR] [--json]
                                      a voice request's take split into its words (with [melody 1]… where
                                      each was sung) and its melodies, kept with --out for holo import --as notes
  holo voice --record [--seconds N] [the same]
                                      the take recorded in the open studio first (its bar records until Stop
                                      there, or N seconds), then split here
  holo render-audio [--session FILE] [--out FILE.wav] [--rate 44100] [--format float|24|flac] [--from 9 --to 17]
                    [--no-finish] [--no-loop] [--all-samples] [--stems [--by stacks] --out DIR|FILE.zip]
                                      the song rendered headless by HO[LO]'s engine, exactly as the studio
                                      bounces it (the open song, --song ID, or a session file): a 32-bit float
                                      WAV, a 24-bit one (24), or a 24-bit FLAC of the same samples (flac);
                                      --all-samples loads every sample of its instruments, not only those it can
                                      sound (the same file, slower); --stems renders a 24-bit WAV (or FLAC) for
                                      each track instead (without the song's finish), into a folder or a ZIP

Experiences (a new project whose music is made here and built by the project itself)
  holo init [--private] [DIR] [--name N] [--title T] [--out assets/music] [--format wav24|wav|flac24] [--ref REF]
            [--for-studio URL] [--remote URL] [--author "Name <email>"] [--no-lfs] [--no-trace]
                                      set a project up with its music private: its songs, recordings and
                                      HO[LO]'s engine (this release's; in a checkout, as commit REF has it,
                                      HEAD by default) in .holo/, which the project's git ignores and which is
                                      a repository of its own (HO[LO] commits to it; --remote is where it
                                      pushes); the project gets only the built music, its cues and a README
                                      in --out. --no-trace keeps even the ignore line out of the project
                                      (.git/info/exclude). --for-studio pins the engine the HO[LO] at URL
                                      plays, for a project whose music is made in that studio from another
                                      computer
  holo init --public [DIR] [--name N] [--title T] [--sessions S] [--out music/build] [--format wav|wav24|flac24]
                                      its music kept in the project's own repository: its holo.creation.json,
                                      music/sessions, music/holo (the engine) and npm run music
  holo build [PIECE…] [--force] [--jobs N] [--any-node]
                                      build the project's songs with its own pinned engine, several at once
                                      (as many as suit this computer, or N)
  holo experience check|log|push|pull|restore|rename|remove|clone|private
                                      a private project's music and its history (holo experience help)
  holo new "Title" --for EXPERIENCE [--piece P] [--id ID]
                                      a song for an experience: written into it, and open in the studio
  holo send --to EXPERIENCE [--piece P] [--id ID] [--force]
                                      the open song into an experience (it belongs to it from then on); the
                                      packs it plays are pinned there, those no song plays let go
  holo update-engine [DIR] [--ref REF | --for-studio URL] [--older] [--jobs N]
                                      pin this HO[LO]'s engine (in a checkout, as commit REF has it; or the
                                      one the studio at URL plays) and the packs the songs play, rebuild
                                      every song, several at once (or N), say how far each moved; --older
                                      to go back to an older engine on purpose

${TOOL_HELP}

Every change is one undo step in the studio, labeled "${AUTHOR}: …". --song ID picks a song other than the open one.
Note names are scientific (middle C = C4 = MIDI 60) unless --names c3 (middle C = C3).`;

async function main(): Promise<void> {
  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return;

    case 'status': {
      const l = await live();
      const health = await call<{ version: string }>('/api/health');
      console.log(`HO[LO] Desk ${health.version} at ${BASE}`);
      if (!l.editor || !l.state) {
        console.log('No studio is open in a browser. Changes go straight to the saved song.');
        return;
      }
      const s = l.state;
      console.log(`Open: "${s.title}" [${s.project}] on ${s.device}`);
      console.log(
        `  ${s.playing ? (s.recording ? 'recording' : 'playing') : 'stopped'} at ${s.position.trim()} · ${s.bpm} bpm · cycle ${s.cycle.on ? 'on' : 'off'}${s.cycle.from === 'top' ? ' (Play starts at its top)' : s.cycle.from === 'playhead' ? ' (Play starts at the playhead)' : ''}`,
      );
      console.log(
        `  selected track: ${s.selection.track ?? 'none'}; ${s.selection.regions.length} region(s), ${s.selection.notes} note(s) selected`,
      );
      console.log(
        `  the studio names middle C ${s.middleC}${s.middleC === 'C3' ? ': add --names c3 to match it' : ''}`,
      );
      console.log(
        `  MIDI in: ${s.midiPorts.length ? s.midiPorts.join(', ') : 'none'} · output latency ${s.latencyMs ?? '?'} ms`,
      );
      const others = l.peers.filter((p) => p.role !== 'editor').map((p) => `${p.name} (${p.role})`);
      if (others.length) console.log(`  also connected: ${others.join(', ')}`);
      return;
    }

    case 'songs': {
      const rows =
        await call<{ id: string; title: string; modified: string; creation: string | null; piece: string | null }[]>(
          '/api/projects',
        );
      for (const r of rows)
        console.log(`${r.id}  ${r.title}${r.creation ? `  (${r.creation}/${r.piece})` : ''}  ${r.modified}`);
      return;
    }

    case 'bin': {
      // a song by its id only (never "the open one" or "the latest" by default): its recordings go with it
      const [id] = words;
      if (!id) throw new Error('holo bin SONG --confirm [--from-experience]   (holo songs lists them)');
      const p = await call<Project>(`/api/projects/${id}`);
      if (!has('confirm')) throw new Error(`This moves "${p.title}" to the bin, and its recordings go: add --confirm`);
      const withPiece = has('from-experience');
      if (withPiece && !p.origin)
        throw new Error(`"${p.title}" didn't come from a creation: it has no piece to take out`);
      const r = await call<{
        removed?: { removed?: boolean; commit?: string; on?: string; waiting?: boolean; note?: string };
      }>(`/api/projects/${id}${withPiece ? '?piece=remove' : ''}`, { method: 'DELETE' });
      console.log(`Moved "${p.title}" to the bin.`);
      const o = p.origin;
      if (o && r.removed) {
        const x = r.removed;
        console.log(
          x.waiting
            ? (x.note ?? `${o.piece} is taken out of ${o.creation} once its runner or link is connected.`)
            : x.removed === false
              ? `${o.piece} wasn't in ${o.creation} any more.`
              : `Removed ${o.piece} from ${o.creation}${x.on ? ` on ${x.on}` : ''}${x.commit ? ` (${x.commit.slice(0, 7)} in its music's history)` : ''}.`,
        );
      } else if (o)
        console.log(
          `Its piece ${o.piece} stays in ${o.creation} (holo experience remove ${o.piece} --confirm takes it out there).`,
        );
      return;
    }

    case 'score':
      await scoreCommand({ words, flag, song, ops, call });
      return;

    case 'scan':
      await scanCommand({ words, flag, call, base: BASE, songId });
      return;

    case 'show': {
      const id = await songId();
      const q = new URLSearchParams();
      if (flag('track')) q.set('track', flag('track') as string);
      if (flag('from')) q.set('from', flag('from') as string);
      if (flag('to')) q.set('to', flag('to') as string);
      q.set('middleC', names());
      console.log(await call<string>(`/api/projects/${id}/describe?${q}`));
      return;
    }

    case 'instruments': {
      console.log(`Built-in: ${SYNTH_PRESETS.map((p) => `synth:"${p}"`).join(', ')}`);
      const packs =
        await call<
          {
            id: string;
            name: string;
            instruments: { name: string; title: string; category: string; performance?: string }[];
          }[]
        >('/api/packs');
      for (const p of packs) {
        console.log(`\n${p.name} (${p.id})`);
        // (Performance: it can be played as phrases, holo track set T --performance on)
        for (const i of p.instruments)
          console.log(
            `  ${p.id}/${i.name}  ${i.title}  [${i.category}]${i.performance === 'sus' ? '  (Performance)' : ''}`,
          );
      }
      // installed plugin instruments, on the computers an open studio reaches (their HO[LO] Engines)
      const installed = await call<{
        hosts: { host: { name: string }; plugins: { name: string; vendor: string; format: string }[] }[];
      }>('/api/plugins/installed?kind=instrument').catch(() => ({ hosts: [] }));
      for (const h of installed.hosts) {
        if (!h.plugins.length) continue;
        console.log(
          `\nInstalled plugins on ${h.host.name} (--instrument "plugin:NAME", or "plugin:NAME@${h.host.name}")`,
        );
        for (const p of [...h.plugins].sort((a, b) => a.name.localeCompare(b.name)))
          console.log(`  plugin:${p.name}  ${[p.vendor, p.format.toUpperCase()].filter(Boolean).join(' · ')}`);
      }
      return;
    }

    case 'plugins': {
      const { toolCommand } = await import('./tool-commands.ts');
      await toolCommand({ command, words, flags, base: BASE, author: AUTHOR, middleC: names(), songId });
      return;
    }

    case 'write': {
      const project = await song();
      const text = words.join(' ');
      if (!text) throw new Error('Give the notes, e.g. holo write --track Keys --at 9 "C4:2 E4:2 G4:4"');
      const start = position(project, flag('at'), 0);
      let notes = parseNotation(text, {
        unit: unitTicks(),
        start,
        velocity: Number(flag('velocity') ?? 90),
        middleC: names(),
        ...(flag('gate') ? { gate: Number(flag('gate')) } : {}),
      });
      const track = trackOf(project, flag('track'));
      // notes after a [pizz] marker go on the track's own articulation of that kind (its list takes it)
      let arts = track.articulations;
      if (notes.some((n) => n.art) || (has('replace') && track.articulations.length)) {
        const on = notesOnArticulations(track, trackOffers(track, await call<PackInstruments[]>('/api/packs')), notes);
        if (typeof on === 'string') throw new Error(on);
        notes = on.notes;
        arts = [...on.list];
      }
      const { ops: written } = writeOps(project, track.name, start, notes, has('replace'));
      const list = [...articulationListOp(project, track, arts, written), ...written];
      await ops(
        project,
        list,
        `${notes.length} note${notes.length === 1 ? '' : 's'} on ${track.name} at ${formatBarBeat(project.meter, start)}`,
      );
      return;
    }

    case 'clear': {
      const project = await song();
      const track = trackOf(project, flag('track'));
      const from = position(project, flag('from'), 0);
      const to = position(project, flag('to'), Number.POSITIVE_INFINITY);
      const list: Op[] = [];
      let n = 0;
      for (const r of track.regions) {
        const kept = r.notes.filter((x) => r.start + x.t < from || r.start + x.t >= to);
        if (kept.length !== r.notes.length) {
          n += r.notes.length - kept.length;
          list.push({ op: 'setNotes', track: track.id, region: r.id, notes: kept });
        }
      }
      if (!list.length) {
        console.log('Nothing there to clear.');
        return;
      }
      await ops(project, list, `Cleared ${n} notes on ${track.name}`);
      return;
    }

    case 'track': {
      const project = await song();
      const sub = words.shift();
      // an installed plugin as its instrument: found where an open studio reaches it (the agent's tools)
      const plugin = /^plugin:/i.test(flag('instrument') ?? '');
      const pluginTool = async (what: 'add' | 'set', name: string) => {
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({
          command: 'track',
          words: [what, name],
          flags: new Map([['instrument', flag('instrument') as string]]),
          base: BASE,
          author: AUTHOR,
          middleC: names(),
          songId,
        });
      };
      if (sub === 'add' && plugin) {
        await pluginTool('add', words.join(' ') || 'New Track');
        return;
      }
      if (sub === 'duplicate') {
        // the agent's own track_add copy_of: the same copy the studio's Duplicate makes
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({
          command,
          words: [sub, ...words],
          flags,
          base: BASE,
          author: AUTHOR,
          middleC: names(),
          songId,
        });
        return;
      }
      if (sub === 'add') {
        const name = words.join(' ') || 'New Track';
        const given = parseInstrument(flag('instrument') ?? 'synth:Soft Keys', project);
        const packs = given.type === 'sampler' ? await call<PackInstruments[]>('/api/packs') : [];
        const instrument = onPlayer(given, null, packs, performanceFlag());
        const hints =
          given.type === 'sampler' ? packLookup(packs as unknown as Parameters<typeof packLookup>[0]) : undefined;
        const color = newTrackColor(project.tracks, { kind: 'instrument', instrument, name }, hints);
        const t = newTrack(name, instrument, color);
        const reverb = project.buses[0];
        if (reverb) t.channel.sends.push({ bus: reverb.id, level: -18, pre: false });
        await ops(project, [{ op: 'addTrack', track: t }], `New track ${name}`);
        return;
      }
      if (sub === 'set') {
        const ref = words.join(' ') || flag('track');
        if (
          /^(stereo out|master)$/i.test(ref?.trim() ?? '') &&
          flag('warmth') !== undefined &&
          !project.tracks.some((t) => t.name.toLowerCase() === ref?.trim().toLowerCase())
        )
          throw new Error(
            "Stereo Out isn't a track: holo warmth stereo-out after|before|off says where it takes Console Warmth",
          );
        const t = trackOf(project, ref);
        const list: Op[] = [];
        const ch: Record<string, unknown> = {};
        if (flag('volume')) ch.volume = Number(flag('volume'));
        if (flag('pan')) ch.pan = Number(flag('pan'));
        if (flag('mute')) ch.mute = flag('mute') !== 'off';
        if (flag('solo')) ch.solo = flag('solo') !== 'off';
        if (Object.keys(ch).length) list.push({ op: 'updateChannel', target: t.id, patch: ch });
        const tp: Record<string, unknown> = {};
        const performance = performanceFlag();
        if (flag('instrument') && !plugin) {
          const given = parseInstrument(flag('instrument') as string, project);
          const packs = given.type === 'sampler' ? await call<PackInstruments[]>('/api/packs') : [];
          tp.instrument = onPlayer(given, t.instrument, packs, performance);
        } else if (performance !== undefined) {
          if (performance === onPerformance(t))
            throw new Error(`${t.name} is ${performance ? 'on' : 'off'} the Performance player already`);
          const change = performanceSwitch(t, performance, await call<PackInstruments[]>('/api/packs'));
          if ('reason' in change) throw new Error(change.reason);
          Object.assign(tp, change.patch);
        }
        if (flag('arm')) tp.armed = flag('arm') !== 'off';
        if (flag('name')) tp.name = flag('name');
        const icon = flag('icon');
        if (icon) {
          if (icon !== 'auto' && !isTrackIcon(icon))
            throw new Error(`No icon "${icon}": auto (its instrument's), ${TRACK_ICONS.join(', ')}`);
          // ("" takes a chosen icon off: the track shows its instrument's again)
          tp.icon = icon === 'auto' ? '' : icon;
        }
        if (flag('color')) {
          // (the # may be left out: a shell takes an unquoted #… for a comment)
          const color = asTrackColor(flag('color'));
          if (!color) throw new Error('A color is rrggbb, e.g. --color 5cb8ff');
          tp.color = color;
        }
        if (flag('inactive')) {
          // switched off: kept and editable, but nothing plays, loads or records for it
          const off = flag('inactive') !== 'off';
          if (off && tp.armed)
            throw new Error(`${t.name} can't be armed and inactive: an inactive track records nothing`);
          tp.inactive = off;
          if (off) {
            tp.armed = false;
            if (t.audioInput?.monitor) tp.audioInput = { ...t.audioInput, monitor: false };
          }
        }
        const warmth = flag('warmth');
        if (warmth !== undefined) {
          if (warmth !== 'after' && warmth !== 'before' && warmth !== 'off')
            throw new Error('--warmth after (its plugins), before (them) or off');
          ch.warmth = warmth;
          if (!list.some((o) => o.op === 'updateChannel')) list.push({ op: 'updateChannel', target: t.id, patch: ch });
        }
        if (has('comment')) {
          // its comments, all of them: plain words kept with it, never heard ("" clears them)
          const text = (flag('comment') ?? '').replace(/\s+$/, '');
          if (text.length > COMMENT_MAX) throw new Error(`Comments are at most ${COMMENT_MAX} characters`);
          tp.comment = text;
        }
        if (Object.keys(tp).length) list.push({ op: 'updateTrack', track: t.id, patch: tp });
        // (an installed plugin: the rest set first, then it)
        if (plugin && !list.length) {
          await pluginTool('set', t.name);
          return;
        }
        if (!list.length)
          throw new Error(
            'Nothing to set: --volume, --pan, --mute, --solo, --instrument, --performance, --arm, --name, --icon, --color, --inactive, --comment, --warmth',
          );
        // (switched off, it's disarmed too: the label says what was asked)
        const said = Object.keys({ ...ch, ...tp }).flatMap((k) =>
          k === 'inactive'
            ? [tp.inactive ? 'made inactive' : 'made active']
            : k === 'comment'
              ? [tp.comment ? 'comments' : 'comments cleared']
              : (k === 'armed' && !flag('arm')) || k === 'audioInput' || k === 'articulations'
                ? []
                : k === 'instrument' && !flag('instrument')
                  ? [`${performance ? 'on' : 'off'} the Performance player`]
                  : [k],
        );
        await ops(project, list, `${t.name}: ${said.join(', ')}`);
        if (plugin) await pluginTool('set', (tp.name as string | undefined) ?? t.name);
        return;
      }
      throw new Error('holo track add NAME --instrument … | holo track set NAME --volume …');
    }

    case 'kit': {
      // a sampled instrument's own knobs (a kit's, a piano's…): each microphone's level, tune, decay
      const project = await song();
      const track = trackOf(project, words.shift() ?? '');
      const inst = track.instrument;
      if (inst.type === 'sample')
        throw new Error(
          `${track.name} is a Sampler: holo sampler ${track.name} shows its settings (holo sampler set, holo sampler slice)`,
        );
      if (inst.type !== 'sampler') throw new Error(`${track.name} plays no sample-pack instrument`);
      const m = await call<{
        pads?: KitPad[];
        pitched?: boolean;
        mics?: SampleMic[];
        velocityRange?: number;
        oneShot?: boolean;
        synth?: string;
      }>(`/api/packs/${encodeURIComponent(inst.pack)}/instruments/${encodeURIComponent(inst.name)}`);
      if (m.synth)
        throw new Error(
          `${inst.pack}/${inst.name} plays through Prism: holo synth ${track.name.includes(' ') ? `"${track.name}"` : track.name} sets its macros and patch (it takes no tune or decay)`,
        );
      const defs = samplerKnobs(m.mics);
      const kit = { velocityRange: m.velocityRange ?? 0, oneShot: m.oneShot !== false };
      const pads = m.pads ?? [];
      if (!words.length) {
        console.log(`${track.name}: ${inst.pack}/${inst.name}`);
        for (const d of defs)
          console.log(
            `  ${d.id.padEnd(18)} ${String(samplerKnobValue(defs, inst.params, d.id)).padEnd(8)} ${d.min}..${d.max} ${d.unit ?? ''}${d.offAtMin ? ` (${d.min}: off)` : ''}  ${d.name}`,
          );
        if (pads.length) {
          for (const line of padLines(kit, pads, inst.params)) console.log(line);
          console.log(
            '  each pad: pad:KEY:level, tune, pan, drive, character, output, curve, range, intensity, pitchEnv, pitchDecay, filter, cutoff, resonance, filterVelocity, play',
          );
        }
        return;
      }
      const params = parseParams(words);
      const all = [...defs, ...kitPadKnobs(kit, pads)];
      for (const [k, v] of Object.entries(params)) {
        const d = all.find((x) => x.id === k);
        if (!d)
          throw new Error(
            `${inst.pack}/${inst.name} has no "${k}": ${defs.map((x) => x.id).join(', ')}${pads.length ? ', pad:KEY:ID' : ''}`,
          );
        if (v < d.min || v > d.max) throw new Error(`${k} goes from ${d.min} to ${d.max}`);
      }
      await ops(
        project,
        [
          {
            op: 'updateTrack',
            track: track.id,
            patch: { instrument: { ...inst, params: { ...inst.params, ...params } } },
          },
        ],
        `${track.name}'s ${pads.length || m.pitched === false ? 'kit' : inst.name}: ${words.join(' ')}`,
      );
      return;
    }

    case 'synth': {
      // a synth's own knobs (Fat, Ethereal): shown, or set
      if (flags.has('guide')) {
        // (every key of a whole patch, as the agent's synth_set gives it)
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({ command, words, flags, base: BASE, author: AUTHOR, middleC: names(), songId });
        return;
      }
      const project = await song();
      const track = trackOf(project, words.shift() ?? '');
      const inst = track.instrument;
      if (inst.type === 'sampler') {
        // (a pack instrument played through Prism: its macros and patch are the agent's synth_set's)
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({
          command,
          words: [track.id, ...words],
          flags,
          base: BASE,
          author: AUTHOR,
          middleC: names(),
          songId,
        });
        return;
      }
      const defs = inst.type === 'synth' ? SYNTH_MACROS[inst.preset] : undefined;
      if (inst.type !== 'synth' || !defs)
        throw new Error(
          `${track.name} plays no synth with knobs (they are ${Object.keys(SYNTH_MACROS)
            .map((p) => `synth:"${p}"`)
            .join(', ')})`,
        );
      if (!words.length) {
        const now = macroValues(inst.preset, inst.params);
        console.log(`${track.name}: ${inst.preset}`);
        for (const d of defs)
          console.log(
            `  ${d.id.padEnd(11)} ${String(now[d.id]).padEnd(8)} ${d.min}..${d.max}${d.unit ? ` ${d.unit}` : ''}`,
          );
        return;
      }
      const params = parseParams(words);
      for (const [k, v] of Object.entries(params)) {
        // a knob, or (the six-operator FM synth's sounds and Prism's) any key of the whole patch
        const d = synthParam(inst.preset, k);
        if (!d)
          throw new Error(
            `${inst.preset} has no "${k}": ${defs.map((x) => x.id).join(', ')}${FM6_SOUNDS.includes(inst.preset) || PRISM_SOUNDS.includes(inst.preset) ? " (and its patch's keys: holo synth T --guide)" : ''}`,
          );
        if (v < d.min || v > d.max) throw new Error(`${k} goes from ${d.min} to ${d.max}`);
      }
      await ops(
        project,
        [
          {
            op: 'updateTrack',
            track: track.id,
            patch: { instrument: { ...inst, params: { ...inst.params, ...params } } },
          },
        ],
        `${track.name}'s ${inst.preset}: ${words.join(' ')}`,
      );
      return;
    }

    case 'fx': {
      // (a chain shown, a preset, a side chain, a plugin moved or bypassed: the agent's fx tool does those)
      // (and installed plugins: added, their parameters by name, their windows)
      if (
        [
          'show',
          'preset',
          'sidechain',
          'bypass',
          'move',
          'copy',
          'hits',
          'to-notes',
          'params',
          'window',
          'sound',
        ].includes(words[0] ?? '') ||
        (words[0] === 'add' && (flags.has('preset') || flags.has('sidechain') || /^plugin:/i.test(words[2] ?? ''))) ||
        (words[0] === 'set' && /^(instrument|plugin:.*)$/i.test(words[2] ?? ''))
      ) {
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({ command, words, flags, base: BASE, author: AUTHOR, middleC: names(), songId });
        return;
      }
      const project = await song();
      const sub = words.shift();
      const targetRef = words.shift() ?? '';
      const target =
        targetRef === 'master'
          ? 'master'
          : (project.buses.find((b) => b.id === targetRef || b.name.toLowerCase() === targetRef.toLowerCase())?.id ??
            trackOf(project, targetRef).id);
      const owner =
        target === 'master'
          ? project.master.inserts
          : (project.buses.find((b) => b.id === target)?.channel.inserts ?? [
              ...(project.tracks.find((t) => t.id === target)?.midiFx ?? []),
              ...(project.tracks.find((t) => t.id === target)?.channel.inserts ?? []),
            ]);
      if (sub === 'add') {
        const type = words.shift() ?? '';
        const def = pluginDef(type);
        if (!def && /^(console[\s_-]*)?warmth$/i.test(type))
          throw new Error(
            'Console Warmth isn\'t a plugin: holo warmth -2 switches it on (every track takes it after its plugins), holo warmth stereo-out before puts it on Stereo Out, holo track set T --warmth before|after|off says where a track takes it. The plugin "tape" is Tape Warmth, a plugin of its own.',
          );
        if (!def) throw new Error(`No plugin "${type}": ${PLUGINS.map((p) => p.type).join(', ')}`);
        const plugin = newPlugin(type, parseParams(words));
        const slot = def.kind === 'midi' ? 'midiFx' : 'inserts';
        if (slot === 'midiFx' && (target === 'master' || project.buses.some((b) => b.id === target))) {
          throw new Error('MIDI effects go on tracks');
        }
        await ops(project, [{ op: 'addPlugin', target, slot, plugin }], `${def.name} on ${targetRef}`);
        return;
      }
      const ref = words.shift() ?? '';
      const plugin = owner.find((p) => p.id === ref) ?? owner.find((p) => p.type === ref);
      if (sub === 'set' && plugin?.type === 'hosted') {
        // (an installed plugin's parameters, by name: the agent's fx tool)
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({
          command,
          words: ['set', targetRef, ref, ...words],
          flags,
          base: BASE,
          author: AUTHOR,
          middleC: names(),
          songId,
        });
        return;
      }
      if (!plugin)
        throw new Error(
          `No "${ref}" on ${targetRef}. It has: ${owner.map((p) => `${p.type} (${p.id})`).join(', ') || 'nothing'}`,
        );
      if (sub === 'set') {
        const params = parseParams(words);
        const def = pluginDef(plugin.type);
        for (const k of Object.keys(params)) {
          if (def && !def.params.some((p) => p.id === k))
            throw new Error(`${def.name} has no "${k}": ${def.params.map((p) => p.id).join(', ')}`);
        }
        await ops(
          project,
          [{ op: 'updatePlugin', target, plugin: plugin.id, patch: { params } }],
          `${def?.name ?? plugin.type} on ${targetRef}: ${words.join(' ')}`,
        );
        return;
      }
      if (sub === 'remove') {
        await ops(
          project,
          [{ op: 'removePlugin', target, plugin: plugin.id }],
          `Removed ${plugin.type} from ${targetRef}`,
        );
        return;
      }
      throw new Error('holo fx add|set|remove …');
    }

    case 'automate': {
      const project = await song();
      const ref = flag('track') ?? flag('bus');
      const target =
        ref === 'master' || flag('master') !== undefined
          ? { id: 'master', channel: project.master, name: 'Stereo Out', track: undefined }
          : (() => {
              const bus = project.buses.find((b) => b.name.toLowerCase() === (ref ?? '').toLowerCase() || b.id === ref);
              if (bus) return { id: bus.id, channel: bus.channel, name: bus.name, track: undefined };
              const t = trackOf(project, ref);
              return { id: t.id, channel: t.channel, name: t.name, track: t };
            })();
      const lanes = target.track ? trackLanes(target.track) : (target.channel.automation ?? []);
      const modeFlag = flag('mode');
      const mode = modeFlag === undefined ? undefined : (modeFlag as AutomationMode);
      if (mode !== undefined && !AUTOMATION_MODES.includes(mode))
        throw new Error(`--mode is ${AUTOMATION_MODES.join(', ')}`);
      // a mode alone, with no PARAM: every lane on it
      if (mode && !words.length) {
        if (!lanes.length)
          throw new Error(`${target.name} has no automation lanes yet: a mode goes on its lanes (draw one first)`);
        await ops(
          project,
          lanes.map((l) => ({ op: 'setAutomation', target: target.id, param: l.param, points: l.points, mode })),
          `${target.name}: automation to ${automationModeName(mode)}`,
        );
        return;
      }
      const spec = words.shift() ?? '';
      let param = spec;
      if (spec.startsWith('send:')) {
        const bus = project.buses.find(
          (b) => b.name.toLowerCase() === spec.slice(5).toLowerCase() || b.id === spec.slice(5),
        );
        if (!bus) throw new Error(`No bus "${spec.slice(5)}": ${project.buses.map((b) => b.name).join(', ')}`);
        param = `send:${bus.id}`;
      } else if (spec.includes('.')) {
        const [type, id] = spec.split('.');
        const plugin = target.channel.inserts.find((p) => p.type === type);
        if (!plugin)
          throw new Error(`${target.name} has no ${type}: add it first (holo fx add ${target.name} ${type})`);
        param = `fx:${plugin.id}:${id}`;
      } else if (spec === 'distance') {
        if (!target.channel.stage)
          throw new Error(`${target.name} isn't on a stage (the mixer's Stage slot puts it on one)`);
      } else if (spec === DYNAMICS) {
        if (!hasDynamics(target.track))
          throw new Error(
            `${target.name} has no dynamics to move: it isn't on the Performance player (holo track set ${target.name.includes(' ') ? `"${target.name}"` : target.name} --performance on, where its pack can)`,
          );
        if (!playsDynamics(target.track, await call<PackInstruments[]>('/api/packs')))
          throw new Error(`${target.name}'s instrument doesn't sustain: each note is as hard as its velocity`);
      } else if (!['volume', 'pan', 'mute'].includes(spec)) {
        throw new Error('PARAM is volume, pan, mute, distance, dynamics, send:BUS or TYPE.PARAM (e.g. reverb.mix)');
      }
      const lane = lanes.find((a) => a.param === param);
      const first = words[0];
      if (first === 'clear' || first === 'off' || first === 'read' || (mode && !first)) {
        if (mode && !lane) throw new Error(`${target.name} has no ${spec} automation`);
        const set = first === 'off' || first === 'read' ? first : (mode ?? 'read');
        await ops(
          project,
          [
            {
              op: 'setAutomation',
              target: target.id,
              param,
              points: first === 'clear' ? [] : (lane?.points ?? []),
              mode: set,
            },
          ],
          `${target.name}: ${spec} automation ${first === 'clear' || first === 'off' || first === 'read' ? first : `to ${automationModeName(set)}`}`,
        );
        return;
      }
      const typed = words.map((w): [number, number] => {
        const m = /^([\d.]+|t:\d+)=(-?[\d.]+)$/.exec(w);
        if (!m) throw new Error(`"${w}": points are position=value, e.g. 9=-12 or 9.3=0.5`);
        return [position(project, m[1] as string), Number(m[2])];
      });
      if (!typed.length) throw new Error('Give the points: holo automate --track Strings volume 9=-20 13=-6');
      const known = automationTargets(project, target.channel).find((t) => t.param === param);
      // (percent, said as the agent's tool says it; the others go in as they always have)
      const given = known?.percent ? keptPoints(known, typed) : typed;
      const pass = has('thin') && known ? thinPoints(given, laneTolerance(target.channel, known)) : given;
      const points = has('replace')
        ? spliceLane(
            lane,
            known?.value ?? 0,
            { points: pass.slice().sort((a, b) => a[0] - b[0]) },
            known?.stepped ?? false,
          )
        : pass;
      const curve = flag('smooth') !== undefined ? 'smooth' : flag('linear') !== undefined ? 'linear' : undefined;
      const extra = [
        ...(pass.length !== given.length ? [`thinned from ${given.length}`] : []),
        ...(has('replace') ? ['over that stretch'] : []),
        ...(curve ? [curve] : []),
        ...(mode && mode !== 'read' ? [mode] : []),
      ];
      await ops(
        project,
        [
          {
            op: 'setAutomation',
            target: target.id,
            param,
            points,
            ...(curve ? { curve } : {}),
            ...(mode ? { mode } : {}),
          },
        ],
        `${target.name}: ${spec} automation (${pass.length} points${extra.map((x) => `, ${x}`).join('')})`,
      );
      return;
    }

    case 'finish': {
      const project = await song();
      if (words[0] === 'off') {
        await ops(project, [{ op: 'setProject', patch: { finish: null } }], 'No finish');
        return;
      }
      const was = project.finish;
      const number = (name: string, fallback: number) => {
        const v = flag(name);
        if (v === undefined) return fallback;
        const n = Number(v);
        if (!Number.isFinite(n)) throw new Error(`--${name} takes a number`);
        return n;
      };
      const glue = flag('glue');
      const next = {
        lufs: number('lufs', was?.lufs ?? -16),
        ceiling: number('ceiling', was?.ceiling ?? -1),
        glue: glue === undefined ? (was?.glue ?? true) : glue !== 'off',
        lowcut: number('lowcut', was?.lowcut ?? 28),
        tilt: number('tilt', was?.tilt ?? 0),
      };
      await ops(
        project,
        [{ op: 'setProject', patch: { finish: next } }],
        `Finish: ${next.lufs} LUFS, ceiling ${next.ceiling} dBTP${next.glue ? ', glue' : ''}`,
      );
      return;
    }

    case 'looping': {
      const project = await song();
      if (words[0] === 'off') {
        await ops(project, [{ op: 'setProject', patch: { loop: null } }], 'Not a loop');
        return;
      }
      if (words.length < 2) throw new Error('holo looping 1 57 [--tail 4]: where the loop starts and ends (bars)');
      const start = position(project, words[0]);
      const end = position(project, words[1]);
      if (!(end > start)) throw new Error('The loop ends after it starts');
      const tail = Number(flag('tail') ?? project.loop?.tail ?? 0);
      await ops(
        project,
        [{ op: 'setProject', patch: { loop: { start, end, tail } } }],
        `A loop: bars ${words[0]} to ${words[1]}, tail ${tail} s`,
      );
      return;
    }

    case 'tempo': {
      const project = await song();
      const usage =
        'holo tempo 96 [--at BAR] [--from BAR] [--text "rit."] [--mark] [--recordings keep|move] | holo tempo --at BAR --remove';
      const said = words[0];
      const bpm = said === undefined ? undefined : Number(said);
      if (bpm !== undefined && !(bpm >= BPM_MIN && bpm <= BPM_MAX))
        throw new Error(`A tempo of ${BPM_MIN} to ${BPM_MAX}: ${usage}`);
      const atText = flag('at');
      const fromText = flag('from');
      const text = has('text') ? (flag('text') ?? '') : undefined;
      const mm = has('mark') ? true : has('no-mark') ? false : undefined;
      if (atText === undefined && fromText === undefined && text === undefined && mm === undefined) {
        // as it always was: the song's first tempo (its words and mark kept), the recordings moving with the bars
        if (bpm === undefined || has('remove')) throw new Error(usage);
        await ops(project, tempoOps(project, withTempoAt(project, 0, { bpm })), `Tempo ${bpm}`);
        return;
      }
      const tick = position(project, atText, 0);
      const where = tick > 0 ? ` at ${formatBarBeat(project.meter, tick)}` : '';
      const follow = flag('recordings') === 'move' ? 'move' : 'keep';
      if (has('recordings') && !['keep', 'move'].includes(flag('recordings') ?? ''))
        throw new Error('--recordings keep (they keep their time, the default) or move (with the bars)');
      let written: TempoPoint[];
      let label: string;
      if (has('remove')) {
        if (tick === 0) throw new Error("The song's first tempo can't be taken away: set it instead");
        if (!writtenTempo(project.tempo).some((p) => p.tick === tick))
          throw new Error(`No tempo change at ${formatBarBeat(project.meter, tick)}`);
        written = withoutTempoAt(project, tick);
        label = `No tempo change${where}`;
      } else if (fromText !== undefined) {
        // a gradual change from --from, arriving at BPM at --at
        if (bpm === undefined || atText === undefined)
          throw new Error('holo tempo 72 --from 31 --at 33 [--text "rit."]');
        const from = position(project, fromText);
        if (from >= tick) throw new Error('--from is where the change starts: before --at, where it arrives');
        const between = { tempo: project.tempo.filter((p) => p.gen || p.tick <= from || p.tick >= tick) };
        const start = withTempoAt(between, from, {
          ramp: { end: tick, to: bpm },
          ...(text !== undefined ? { text } : {}),
        });
        written = withTempoAt({ tempo: start }, tick, { bpm, ...(mm !== undefined ? { mm } : {}) });
        const was = start.find((p) => p.tick === from)?.bpm ?? bpm;
        label = `${text?.trim() || (bpm < was ? 'rit.' : 'accel.')} from ${formatBarBeat(project.meter, from)} to ${formatBarBeat(project.meter, tick)}, ${was} → ${bpm}`;
      } else {
        written = withTempoAt(project, tick, {
          ...(bpm !== undefined ? { bpm } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(mm !== undefined ? { mm } : {}),
        });
        const point = written.find((p) => p.tick === tick);
        label = `Tempo ${point?.bpm ?? bpm}${point?.text ? ` "${point.text}"` : ''}${point?.mm ? ', its metronome mark shown,' : ''}${where}`;
      }
      await ops(project, tempoOps(project, written, { recordings: follow }), label);
      return;
    }

    case 'meter': {
      const project = await song();
      const usage = 'holo meter 3/4 [--at BAR] [--groups 2+2+3] | holo meter --at BAR --remove';
      const atText = flag('at');
      const tick = position(project, atText, 0);
      const where = tick > 0 ? ` at ${formatBarBeat(project.meter, tick)}` : '';
      if (has('remove')) {
        if (tick === 0) throw new Error("The song's first time signature can't be taken away: set another instead");
        if (!project.meter.some((m) => m.tick === tick))
          throw new Error(`No time signature change at ${formatBarBeat(project.meter, tick)}`);
        await ops(project, meterOps(withoutMeterAt(project, tick)), `No time signature change${where}`);
        return;
      }
      if (!words[0]) throw new Error(usage);
      const groups = flag('groups');
      const m = parseMeter(groups ? `${words.join(' ')} ${groups}` : words.join(' '));
      await ops(project, meterOps(withMeterAt(project, tick, m)), `Time signature ${meterText(m)}${where}`);
      return;
    }

    case 'warmth': {
      // Console Warmth: shown with nothing; a drive (and --tone); off and on keep the settings
      const project = await song();
      const w = project.warmth;
      const first = words[0];
      if (first === undefined && !has('tone')) {
        console.log(`Console Warmth: ${warmthText(w)}${w?.off ? ` (set to ${warmthText({ ...w, off: false })})` : ''}`);
        const places = [
          ...project.tracks.map((t) => [t.name, warmthPlace(t.channel, 'track')] as const),
          ...project.buses.map((b) => [`${b.name} (bus)`, warmthPlace(b.channel, 'bus')] as const),
        ].filter(([, p], i) => (i < project.tracks.length ? p !== 'after' : p !== 'off'));
        const master = warmthPlace(project.master, 'master');
        if (master !== 'off') places.push(['Stereo Out', master]);
        for (const [name, p] of places) console.log(`  ${name}: ${p === 'off' ? 'off' : `${p} its plugins`}`);
        return;
      }
      if (first === 'stereo-out' || first === 'master') {
        // where Stereo Out takes it (its own Warmth row): off unless it says otherwise
        const place = words[1];
        if (place !== 'after' && place !== 'before' && place !== 'off')
          throw new Error('holo warmth stereo-out after|before|off: where Stereo Out takes Console Warmth');
        if (warmthPlace(project.master, 'master') === place) {
          console.log(
            `Stereo Out takes Console Warmth ${place === 'off' ? 'nowhere' : `${place} its plugins`} already`,
          );
          return;
        }
        await ops(
          project,
          [{ op: 'updateChannel', target: 'master', patch: { warmth: place } }],
          `Console Warmth: Stereo Out ${place === 'off' ? 'off' : `${place} its plugins`}`,
        );
        return;
      }
      if (first === 'off' || first === 'on') {
        // (its power button: off keeps the drive and tone; on the first time starts where the button does)
        if (!w && first === 'off')
          throw new Error('Console Warmth has never been on in this song: nothing to switch off');
        const next: Warmth = w
          ? { drive: w.drive, tone: w.tone, ...(first === 'off' ? { off: true } : {}) }
          : WARMTH_START;
        await ops(project, [{ op: 'setProject', patch: { warmth: next } }], `Console Warmth ${first}`);
        return;
      }
      if (first === 'tracks') {
        // where every track takes it at once (its window's every-track switch; buses keep theirs)
        const place = words[1];
        if (place !== 'after' && place !== 'before' && place !== 'off')
          throw new Error('holo warmth tracks after|before|off: where every track takes Console Warmth');
        const changes: Op[] = project.tracks
          .filter((t) => warmthPlace(t.channel, 'track') !== place)
          .map((t) => ({ op: 'updateChannel', target: t.id, patch: { warmth: place } }));
        if (!changes.length) {
          console.log(
            `Every track takes Console Warmth ${place === 'off' ? 'nowhere' : `${place} its plugins`} already`,
          );
          return;
        }
        await ops(project, changes, `Console Warmth: every track ${place === 'off' ? 'off' : `${place} its plugins`}`);
        return;
      }
      const drive = first === undefined ? (w?.drive ?? WARMTH_START.drive) : Number(first);
      const tone = has('tone') ? Number(flag('tone')) : (w?.tone ?? 0);
      if (!Number.isInteger(drive) || Math.abs(drive) > WARMTH_DRIVE_MAX)
        throw new Error('holo warmth -2: a drive from -5 (tape) through 0 (none) to 5 (valves)');
      if (!Number.isInteger(tone) || Math.abs(tone) > WARMTH_TONE_MAX)
        throw new Error('--tone from -3 (darker) to 3 (brighter)');
      const next: Warmth = { drive, tone };
      await ops(project, [{ op: 'setProject', patch: { warmth: next } }], `Console Warmth ${warmthText(next)}`);
      return;
    }

    case 'key': {
      const project = await song();
      await ops(project, [{ op: 'setProject', patch: { key: words.join(' ') || null } }], `Key ${words.join(' ')}`);
      return;
    }

    case 'transpose': {
      // the whole song, as the agent's song_set transpose and the studio's Transpose song… move it
      const { toolCommand } = await import('./tool-commands.ts');
      await toolCommand({ command, words, flags, base: BASE, author: AUTHOR, middleC: names(), songId });
      return;
    }

    case 'preset': {
      // your own presets, kept on the host: listed, saved from a plugin or a chain, renamed, deleted
      const { presetsCommand } = await import('./presets-cli.ts');
      const usage =
        'holo preset list [--kind effect|sound|chain|track] | holo preset save T TYPE|ID "Name" | holo preset save T --chain [audio|midi] "Name" | holo preset rename "Name" "New name" [--kind K] | holo preset delete "Name" [--kind K]';
      const action = words.shift();
      const kind = flag('kind') as PresetKind | undefined;
      if (action === 'list')
        console.log((await presetsCommand(call, null, { action, ...(kind ? { kind } : {}) })).text);
      else if (action === 'save') {
        const track = words.shift();
        const chain = flags.has('chain') ? ((flag('chain') || 'audio') as 'audio' | 'midi') : undefined;
        const plugin = chain ? undefined : words.shift();
        const name = words.join(' ').trim();
        if (!track || (!chain && !plugin) || !name) throw new Error(usage);
        const r = await presetsCommand(call, await song(), {
          action,
          track,
          name,
          ...(chain ? { chain, kind: 'chain' as const } : { plugin, kind: 'effect' as const }),
        });
        console.log(r.text);
      } else if (action === 'rename') {
        const [name, to] = words;
        if (!name || !to) throw new Error(usage);
        console.log((await presetsCommand(call, null, { action, name, to, ...(kind ? { kind } : {}) })).text);
      } else if (action === 'delete') {
        const name = words.join(' ').trim();
        if (!name) throw new Error(usage);
        console.log((await presetsCommand(call, null, { action, name, ...(kind ? { kind } : {}) })).text);
      } else throw new Error(usage);
      return;
    }

    case 'sound': {
      // a track as a sound of yours (its instrument, effects, room, level and pan), or its instrument alone
      const { presetsCommand } = await import('./presets-cli.ts');
      const usage = 'holo sound save --track T "Name" [--instrument-only]   (its instrument alone, no effects or room)';
      if (words.shift() !== 'save') throw new Error(usage);
      const track = flag('track');
      const name = words.join(' ').trim();
      if (!track || !name) throw new Error(usage);
      const kind = flags.has('instrument-only') ? ('sound' as const) : ('track' as const);
      console.log((await presetsCommand(call, await song(), { action: 'save', kind, track, name })).text);
      return;
    }

    case 'presets': {
      // your presets to a file and back: to move them to another HO[LO]
      const { presetsCommand } = await import('./presets-cli.ts');
      const usage = 'holo presets export FILE.json | holo presets import FILE.json';
      const action = words.shift();
      const file = words.join(' ').trim();
      if (!file || (action !== 'export' && action !== 'import')) throw new Error(usage);
      if (action === 'export') {
        const r = await presetsCommand(call, null, { action });
        writeFileSync(file, `${JSON.stringify(r.presets ?? [], null, 2)}\n`);
        console.log(`${r.text} Written to ${file}.`);
      } else {
        const presets = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        console.log((await presetsCommand(call, null, { action, presets })).text);
      }
      return;
    }

    case 'marker': {
      const project = await song();
      // --remove takes away the marker at BAR, or the one named; --rename gives the one at BAR a new name
      if (has('remove') || has('rename')) {
        const first = words[0];
        const there = first && /^\d/.test(first) ? position(project, first) : undefined;
        const named = (there !== undefined ? words.slice(1) : words).join(' ').trim().toLowerCase();
        const found = project.markers.filter(
          (m) => (there !== undefined && m.tick === there) || (named && m.name.toLowerCase() === named),
        );
        if (!found.length)
          throw new Error(
            `No such marker. The markers: ${project.markers.map((m) => `"${m.name}" at ${formatBarBeat(project.meter, m.tick)}`).join(', ') || 'none'}`,
          );
        if (has('remove')) {
          const markers = project.markers.filter((m) => !found.includes(m));
          await ops(project, [{ op: 'setProject', patch: { markers } }], `Removed marker "${found[0]?.name}"`);
          return;
        }
        const name = (flag('rename') ?? '').trim();
        if (!name) throw new Error('holo marker BAR --rename "New name"');
        const markers = project.markers.map((m) => (m === found[0] ? { ...m, name } : m));
        await ops(project, [{ op: 'setProject', patch: { markers } }], `Marker "${name}"`);
        return;
      }
      const at = position(project, words.shift());
      const name = words.join(' ') || 'Marker';
      const markers = [...project.markers, { id: `mrk_${Date.now().toString(36)}`, tick: at, name }].sort(
        (a, b) => a.tick - b.tick,
      );
      await ops(project, [{ op: 'setProject', patch: { markers } }], `Marker "${name}"`);
      return;
    }

    case 'ops': {
      const project = await song();
      const src = words[0] === '-' || !words[0] ? readFileSync(0, 'utf8') : readFileSync(words[0], 'utf8');
      const list = JSON.parse(src) as Op[];
      await ops(
        project,
        Array.isArray(list) ? list : [list],
        flag('label') ?? `${Array.isArray(list) ? list.length : 1} change(s)`,
      );
      return;
    }

    case 'play':
    case 'stop':
    case 'locate': {
      const project = await song();
      const at = flag('from') ?? (command === 'locate' ? words[0] : undefined);
      await call('/api/live/transport', {
        method: 'POST',
        body: JSON.stringify({ action: command, ...(at ? { at: position(project, at) } : {}) }),
      });
      console.log(
        command === 'stop' ? 'Stopped' : at ? `${command === 'play' ? 'Playing from' : 'At'} ${at}` : 'Playing',
      );
      return;
    }

    case 'monitor': {
      // Listen in the open studio: the mix as one speaker, its side, or a stand-in for a device; a
      // reference in its place (A/B); at streaming level
      const word = words[0] ?? '';
      if (word === 'reference' || word === 'ab') {
        const what = word === 'ab' ? 'toggle' : words.slice(1).join(' ').trim() || 'toggle';
        const r = await call<{ reference?: string | null }>('/api/live/monitor', {
          method: 'POST',
          body: JSON.stringify({ reference: what }),
        });
        console.log(r.reference ? 'Listening to the reference, at the mix’s loudness (B)' : 'Listening to the mix (A)');
        return;
      }
      if (word === 'streaming') {
        const on = words[1] !== 'off';
        await call('/api/live/monitor', { method: 'POST', body: JSON.stringify({ streaming: on }) });
        console.log(on ? 'At streaming level: as Spotify plays it (−14 LUFS)' : 'At the mix’s own level');
        return;
      }
      if (!(MONITOR_MODES as readonly string[]).includes(word))
        throw new Error(
          `holo monitor ${MONITOR_MODES.join('|')} | reference [TRACK|off] | ab | streaming on|off: how the open studio plays the mix to you (holo help)`,
        );
      await call('/api/live/monitor', { method: 'POST', body: JSON.stringify({ mode: word }) });
      console.log(
        word === 'off' ? 'Listening to the mix as it is' : `Listening as ${MONITOR_NAMES[word as MonitorMode]}`,
      );
      return;
    }

    case 'loop': {
      const project = await song();
      // where Play starts while it's on: the open studio's own setting (its device's), not the song's
      const playFrom = flag('play-from');
      if (playFrom !== undefined) {
        if (playFrom !== 'top' && playFrom !== 'playhead')
          throw new Error('holo loop --play-from top|playhead: where Play starts while the cycle is on');
        await call('/api/live/transport', {
          method: 'POST',
          body: JSON.stringify({ action: 'cycleFrom', from: playFrom }),
        });
        console.log(playFrom === 'top' ? 'Play starts at the top of the cycle' : 'Play starts at the playhead');
        if (!words.length) return;
      }
      if (words[0] === 'off') {
        await ops(project, [{ op: 'setProject', patch: { cycle: { ...project.cycle, on: false } } }], 'Cycle off');
        return;
      }
      const start = position(project, words[0]);
      const end = position(project, words[1], start + ticksPerBar(meterAt(project.meter, start)) * 4);
      await ops(
        project,
        [{ op: 'setProject', patch: { cycle: { on: true, start, end } } }],
        `Cycle ${words[0]} to ${words[1] ?? '+4 bars'}`,
      );
      return;
    }

    case 'audition': {
      const bpm = Number(flag('bpm') ?? (await live()).state?.bpm ?? 120);
      const msPerTick = 60000 / bpm / PPQ;
      const notes = parseNotation(words.join(' '), {
        unit: unitTicks(),
        velocity: Number(flag('velocity') ?? 90),
        middleC: names(),
      });
      const events: number[][] = [];
      for (const n of notes) {
        const p = Math.round(n.p);
        events.push([Math.round(n.t * msPerTick), 0x90, p, Math.round(n.v)]);
        events.push([Math.round((n.t + n.d) * msPerTick) - 5, 0x80, p, 0]);
      }
      await call('/api/live/midi', { method: 'POST', body: JSON.stringify({ events, track: flag('track') ?? null }) });
      console.log(`Playing ${notes.length} note(s) in the studio`);
      return;
    }

    case 'listen': {
      const seconds = Number(flag('seconds') ?? 8);
      console.log(`Listening for ${seconds} s…`);
      const project = await song().catch(() => null);
      const r = await call<{
        notes: {
          tick: number | null;
          time: number;
          pitch: number;
          velocity: number;
          length: number | null;
          port: string;
        }[];
      }>(`/api/live/listen?seconds=${seconds}`);
      if (!r.notes.length) {
        console.log('Nothing was played.');
        return;
      }
      for (const n of r.notes) {
        const where =
          n.tick !== null && project
            ? `at ${formatBarBeat(project.meter, n.tick, true)}`
            : `at ${(n.time / 1000).toFixed(2)} s`;
        console.log(
          `${noteName(n.pitch, names())} (${n.pitch}) vel ${n.velocity} ${where}, ${n.length !== null ? `${n.length} ms` : 'still held'} [${n.port}]`,
        );
      }
      if (has('analyze')) {
        // heard as music, as the agent's analyze_played hears it
        const { analyzeNotes } = await import('./tool-commands.ts');
        console.log(await analyzeNotes({ base: BASE, author: AUTHOR, middleC: names(), songId }, r.notes));
      }
      return;
    }

    case 'bounce': {
      // (as the studio bounces, Settings › Audio › Bounce as, unless told)
      const format = flag('format');
      if (format !== undefined && format !== 'wav' && format !== 'flac') throw new Error('--format is wav or flac');
      console.log('Bouncing in the studio…');
      const r = await call<{
        ok: boolean;
        error?: string;
        path?: string;
        url?: string;
        seconds?: number;
        warnings?: string[];
      }>('/api/live/bounce', { method: 'POST', ...(format ? { body: JSON.stringify({ format }) } : {}) });
      if (!r.ok) throw new Error(r.error ?? 'The bounce failed');
      console.log(`Bounced ${r.seconds ? `${r.seconds.toFixed(1)} s` : ''} to ${r.path} on the host (${BASE}${r.url})`);
      // (tracks of installed plugins it couldn't have rendered, plugins left out)
      for (const w of r.warnings ?? []) console.log(`  but: ${w}`);
      return;
    }

    case 'stems': {
      const { hostStems } = await import('./stems.ts');
      const out = flag('out');
      const format = flag('format');
      if (format !== undefined && format !== 'wav' && format !== 'flac') throw new Error('--format is wav or flac');
      await hostStems({
        base: BASE,
        call,
        project: await song(),
        whole: has('whole'),
        ...(flag('by') === 'stacks' ? { by: 'stacks' as const } : {}),
        ...(format === 'flac' ? { format: 'flac' as const } : {}),
        ...(out !== undefined ? { out } : {}),
        log: console.log,
        progress: (text) => process.stderr.write(text ? `\r${text.padEnd(60)}` : `\r${''.padEnd(60)}\r`),
      });
      return;
    }

    case 'open': {
      await call('/api/live/open', { method: 'POST', body: JSON.stringify({ project: words[0] }) });
      console.log(`Opened ${words[0]}`);
      return;
    }

    case 'new': {
      if (flag('for')) {
        const r = await call<{ project: Project; path?: string; waiting?: boolean; note?: string }>(
          `/api/creations/${flag('for')}/songs`,
          {
            method: 'POST',
            body: JSON.stringify({
              title: words.join(' ') || 'Untitled',
              ...(flag('piece') ? { piece: flag('piece') } : {}),
              ...(flag('id') ? { id: flag('id') } : {}),
            }),
          },
        );
        console.log(
          `Made "${r.project.title}" [${r.project.id}] for ${flag('for')}: ${r.waiting ? (r.note ?? 'waiting for its runner to write it') : r.path}`,
        );
        await call('/api/live/open', { method: 'POST', body: JSON.stringify({ project: r.project.id }) }).catch(
          () => undefined,
        );
        return;
      }
      const project = await call<Project>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ title: words.join(' ') || 'Untitled' }),
      });
      console.log(`Made "${project.title}" [${project.id}]`);
      await call('/api/live/open', { method: 'POST', body: JSON.stringify({ project: project.id }) }).catch(
        () => undefined,
      );
      return;
    }

    case 'audio': {
      const file = resolve(words[0] ?? '');
      if (!existsSync(file) || !/\.(wav|flac)$/i.test(file)) {
        throw new Error('holo audio FILE.wav|FILE.flac (other formats: drop them on the studio)');
      }
      const project = await song();
      const base = file.replace(/.*\//, '');
      const res = await fetch(`${BASE}/api/projects/${project.id}/files?name=${encodeURIComponent(base)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-holo-audio' },
        body: readFileSync(file),
      });
      const up = (await res.json()) as {
        id?: string;
        seconds?: number;
        rate?: number;
        channels?: number;
        error?: string;
      };
      if (!res.ok || !up.id) throw new Error(up.error ?? `Upload failed (${res.status})`);
      if (!up.seconds || !up.rate || !up.channels) throw new Error(`${base}: couldn't read its length`);
      const name = flag('name') ?? base.replace(/\.[^.]+$/, '');
      const list: Op[] = [
        { op: 'addFile', file: { id: up.id, name: base, seconds: up.seconds, rate: up.rate, channels: up.channels } },
      ];
      let target = flag('track') ? trackOf(project, flag('track')) : null;
      if (target && target.kind !== 'audio')
        throw new Error(`"${target.name}" is an instrument track, not an audio track`);
      if (!target) {
        target = newAudioTrack(
          name,
          newTrackColor(project.tracks, { kind: 'audio', instrument: { type: 'none' }, name }),
        );
        list.push({ op: 'addTrack', track: target });
      }
      const at = position(project, flag('at'));
      const end = Math.round(secondsToTick(project.tempo, tickToSeconds(project.tempo, at) + up.seconds));
      const region = newRegion(at, Math.max(1, end - at), name);
      region.audio = { file: up.id, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
      list.push({ op: 'addRegion', track: target.id, region });
      await ops(project, list, `Audio ${name}`);
      console.log(`${name}: ${up.seconds.toFixed(2)} s on ${target.name} at ${formatBarBeat(project.meter, at)}`);
      // --match: the song set to its tempo and key, its bars lined up (holo match)
      if (has('match')) {
        const { toolCommand } = await import('./tool-commands.ts');
        await toolCommand({
          command: 'match',
          words: [region.id],
          flags: new Map([...flags].filter(([k]) => ['song', 'names'].includes(k))),
          base: BASE,
          author: AUTHOR,
          middleC: names(),
          songId: async () => project.id,
        });
      }
      return;
    }

    case 'render-audio': {
      const { renderSession, encodeWav } = await import('@holo/engine');
      // float (32-bit float WAV), 24 (24-bit WAV) or flac (24-bit FLAC: the same samples as 24)
      const format = flag('format');
      if (format !== undefined && format !== 'float' && format !== '24' && format !== 'flac')
        throw new Error('--format is float, 24 or flac');
      const { encodeFlac } = await import('@holo/music/flac-encode');
      const { dataFolderSource } = await import('@holo/engine/node');
      const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
      const dataDir = resolve(repo, process.env.HOLO_DATA_DIR ?? './data');
      const sessionFile = flag('session');
      // (a ramp or a fermata written without its steps played as written, as the studio plays it)
      const project = withTempoUpToDate(
        sessionFile ? parseProject(JSON.parse(readFileSync(resolve(String(sessionFile)), 'utf8'))) : await song(),
      );
      const rate = Number(flag('rate') ?? project.sampleRate ?? 48000);
      const range = {
        from: flag('from') ? position(project, String(flag('from'))) : undefined,
        to: flag('to') ? position(project, String(flag('to'))) : undefined,
      };
      const started = Date.now();
      if (has('stems')) {
        // a file for each track the mix is made of (never with the song's finish): a folder of them, or a ZIP
        const { renderStems } = await import('./stems.ts');
        const to = flag('out');
        if (!to) throw new Error('Say where the stems go: --out DIR, or --out FILE.zip');
        await renderStems({
          project,
          out: to,
          ...(flag('by') === 'stacks' ? { by: 'stacks' as const } : {}),
          ...(format === 'flac' ? { format: 'flac' as const } : {}),
          ...(range.from !== undefined ? { from: range.from } : {}),
          ...(range.to !== undefined ? { to: range.to } : {}),
          log: console.log,
          render: async (stem, name, stretch) => {
            const made = await renderSession(stem, dataFolderSource(dataDir, project.id), {
              sampleRate: rate,
              ...stretch,
              tail: Number(flag('tail') ?? 4),
              finish: false,
              ...(flag('no-loop') !== undefined ? { loop: false } : {}),
              ...(flag('all-samples') !== undefined ? { samples: 'all' as const } : {}),
              onProgress: (text) => process.stderr.write(`\r${`${name}: ${text}`.padEnd(60)}`),
            });
            process.stderr.write('\n');
            if (made.errors.length) throw new Error(`The engine stopped: ${made.errors[0]}`);
            if (format === 'flac') return encodeFlac(made.channels, rate, { tags: { title: name } });
            return encodeWav(made.channels, rate, format === 'float' ? 'float32' : 'pcm24');
          },
        });
        console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
        return;
      }
      const out = await renderSession(project, dataFolderSource(dataDir, project.id), {
        sampleRate: rate,
        ...range,
        tail: Number(flag('tail') ?? 4),
        ...(flag('no-finish') !== undefined ? { finish: false } : {}),
        ...(flag('no-loop') !== undefined ? { loop: false } : {}),
        ...(flag('all-samples') !== undefined ? { samples: 'all' as const } : {}),
        onProgress: (text) => process.stderr.write(`\r${text.padEnd(40)}`),
      });
      process.stderr.write('\n');
      if (out.errors.length) throw new Error(`The engine stopped: ${out.errors[0]}`);
      const file = resolve(
        String(
          flag('out') ??
            `${project.title.replace(/[^\w\- ]+/g, '').trim() || 'song'}.${format === 'flac' ? 'flac' : 'wav'}`,
        ),
      );
      writeFileSync(
        file,
        format === 'flac'
          ? encodeFlac(out.channels, rate, { tags: { title: project.title } })
          : encodeWav(out.channels, rate, format === '24' ? 'pcm24' : 'float32'),
      );
      const seconds = (out.channels[0]?.length ?? 0) / rate;
      console.log(
        `Rendered ${seconds.toFixed(1)} s at ${rate} Hz in ${((Date.now() - started) / 1000).toFixed(1)} s: ${file}`,
      );
      return;
    }

    case 'init':
    case 'update-engine': {
      const { init, stopUpdating, updateEngine } = await import('./experience.ts');
      const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
      const dir = words[0] ?? '.';
      let ref = flag('ref');
      // the engine a studio plays: so an experience made in that studio from another computer is never newer than it
      const studioUrl = flag('for-studio');
      if (studioUrl !== undefined) {
        if (ref) throw new Error('--ref or --for-studio, not both');
        if (!studioUrl) throw new Error('--for-studio URL: the address of the HO[LO] the music is made in');
        const { studioRef } = await import('./experience.ts');
        const at = await studioRef(repo, studioUrl);
        console.log(`Pinning the engine HO[LO] ${at.version} plays at ${studioUrl} (${at.label}).`);
        ref = at.ref ?? undefined;
      }
      if (command === 'update-engine') {
        const { jobsAsked } = await import('@holo/music');
        const jobs = jobsAsked(has('jobs') ? (flag('jobs') ?? true) : undefined);
        // (its renders stop with it)
        const { stopOnSignal } = await import('./stop-on-signal.ts');
        stopOnSignal(stopUpdating);
        await updateEngine(
          repo,
          dir,
          { ...(ref ? { ref } : {}), ...(has('older') ? { older: true } : {}), ...(jobs ? { jobs } : {}) },
          console.log,
        );
      } else {
        const opts: Record<string, string | boolean> = {};
        for (const k of ['name', 'title', 'sessions', 'out', 'format', 'remote', 'author'] as const) {
          const v = flag(k);
          if (v) opts[k] = v;
        }
        if (ref) opts.ref = ref;
        if (has('public')) opts.public = true;
        if (has('private')) opts.private = true;
        if (has('no-lfs')) opts.noLfs = true;
        if (has('no-trace')) opts.noTrace = true;
        await init(repo, dir, opts, console.log);
      }
      return;
    }

    case 'build': {
      // the project's songs, built by its own pinned engine (as npm run music does)
      const { findRoot, readManifest } = await import('@holo/music');
      const root = findRoot(flag('root') ?? '.');
      const m = readManifest(root);
      if (!m.engine) throw new Error(`${root} pins no engine: \`holo init\` sets it up`);
      // (a pin older than what the project asks of its build would leave it out without a word)
      const { pinReads, unmade, unmadeLine } = await import('./pin-reads.ts');
      const missing = unmade(m.build, pinReads(join(root, m.engine.file)));
      if (missing.length) throw new Error(unmadeLine(m.title, missing));
      const args = [join(root, m.engine.file), 'build', ...words, '--root', root];
      if (has('force')) args.push('--force');
      if (has('any-node')) args.push('--any-node');
      if (has('jobs')) args.push(`--jobs=${flag('jobs') ?? ''}`);
      const { execFileSync } = await import('node:child_process');
      try {
        execFileSync(process.execPath, args, { stdio: 'inherit' });
      } catch {
        process.exitCode = 1;
      }
      return;
    }

    case 'experience': {
      const { experienceCommand } = await import('./private-music.ts');
      const { makePrivate } = await import('./experience.ts');
      const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
      const [sub, ...rest] = words;
      process.exitCode = await experienceCommand(sub, rest, flag, has, console.log, {
        makePrivate: (dir, o) => makePrivate(repo, dir, o, console.log),
      });
      return;
    }

    case 'host': {
      // an installed copy of HO[LO] on this computer (its supervisor, logs, start and stop)
      const { hostCommand } = await import('@holo/host/cli');
      process.exitCode = await hostCommand(argv);
      return;
    }

    case 'tailnet': {
      // HO[LO] on your tailnet, for your other devices (Tailscale Serve)
      const { tailnetCommand } = await import('@holo/host/tailnet-cli');
      process.exitCode = await tailnetCommand(argv, process.env, installKind() === 'installer' ? 'holo.env' : '.env');
      return;
    }

    case 'runner': {
      const { runner } = await import('./runner.ts');
      const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
      // HOLO_CREATIONS_DIR left empty: where Docker mounts the creations (deploy/compose.yml) when HO[LO]
      // runs in Docker (HOLO_IMAGE), the folder beside this checkout otherwise
      const fallback = process.env.HOLO_IMAGE ? 'data/creations' : '..';
      const dir = resolve(repo, String(flag('creations') ?? (process.env.HOLO_CREATIONS_DIR || fallback)));
      await runner(BASE, dir);
      return;
    }

    case 'link':
    case 'unlink': {
      const { linkCommand } = await import('./link-command.ts');
      // (each --creation, as many as are given)
      const roots = argv.flatMap((a, i) =>
        a === '--creation' ? [argv[i + 1] ?? ''] : a.startsWith('--creation=') ? [a.slice('--creation='.length)] : [],
      );
      if (roots.some((r) => !r || r.startsWith('--'))) throw new Error('--creation DIR: an experience’s folder');
      const at = flag('file');
      process.exitCode = await linkCommand(command, words, roots, {
        here: has('here'),
        ...(at ? { file: resolve(at) } : {}),
      });
      return;
    }

    case 'links': {
      const { shareLine } = await import('./link.ts');
      const r = await call<{
        links: {
          name: string;
          connected: boolean;
          creations: { title: string; id: string; state?: ShareState; waiting?: number }[];
          lastSend: { piece: string; creation: string; at: number; commit: string | null } | null;
        }[];
      }>('/api/links');
      if (!r.links.length)
        console.log(
          'No computer is linked here. On the computer with an experience’s folder: holo link URL --creation DIR',
        );
      for (const l of r.links) {
        console.log(`${l.name}: ${l.connected ? 'connected' : 'not connected'}`);
        for (const c of l.creations) console.log(`  ${c.title} (${c.id}): ${shareLine(c, l.connected)}`);
        if (l.lastSend)
          console.log(
            `  last Send: ${l.lastSend.piece} into ${l.lastSend.creation}, ${new Date(l.lastSend.at).toLocaleString()}`,
          );
      }
      return;
    }

    case 'pair': {
      const { pair } = await import('./pair.ts');
      await pair(BASE, resolve(dirname(fileURLToPath(import.meta.url)), '../../..'));
      return;
    }

    case 'agent': {
      // the in-app agent's API keys and plans, on the computer its runner runs on
      const { agentCommand } = await import('./agent-cli.ts');
      process.exitCode = await agentCommand(argv, {
        base: BASE,
        repo: resolve(dirname(fileURLToPath(import.meta.url)), '../../..'),
      });
      return;
    }

    case 'mcp': {
      // HO[LO]'s tools for any MCP app, over stdio (mcp.ts); or what to add to one (--print-config)
      const { mcpCommand } = await import('./mcp.ts');
      await mcpCommand({ flags, words, middleC: names() });
      return;
    }

    case 'speech': {
      // speech to text on this computer (the runner's): set up, removed, or a recording's words
      const { speechCommand } = await import('./speech-cli.ts');
      const stop = new AbortController();
      const done = () => stop.abort();
      process.once('SIGINT', done);
      try {
        process.exitCode = await speechCommand(argv, {
          signal: stop.signal,
          base: BASE,
          repo: resolve(dirname(fileURLToPath(import.meta.url)), '../../..'),
          ...(process.stdout.isTTY ? { progress: (line: string) => process.stdout.write(`\r\x1b[2K${line}`) } : {}),
        });
      } finally {
        process.off('SIGINT', done);
        if (process.stdout.isTTY) process.stdout.write('\r\x1b[2K');
      }
      return;
    }

    case 'voice': {
      // a voice request's take split into its words and its melodies, here
      const { voiceCommand } = await import('./voice-cli.ts');
      process.exitCode = await voiceCommand(argv, {
        // --record: the open studio records the take, and it comes here as a WAV
        record: async (seconds) => {
          let res: Response;
          try {
            res = await fetch(`${BASE}/api/live/voice`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(seconds ? { seconds } : {}),
            });
          } catch {
            throw new Error(`HO[LO] isn't answering at ${BASE}. ${startHolo(installKind())}`);
          }
          if (!res.ok) {
            const said = (await res.json().catch(() => null)) as { error?: string } | null;
            throw new Error(said?.error ?? `The studio didn’t record (${res.status})`);
          }
          return new Uint8Array(await res.arrayBuffer());
        },
      });
      return;
    }

    case 'render': {
      const project = await song();
      const r = await call<{ ok: boolean; id: string; already?: boolean }>(`/api/projects/${project.id}/render`, {
        method: 'POST',
      });
      console.log(r.already ? 'Already rendering; following it…' : `Rendering "${project.title}" in its creation…`);
      if (flag('no-wait')) return;
      let last = '';
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 2000));
        const job = await call<{ state: string; lines: string[]; error: string | null; started: number }>(
          `/api/renders/${r.id}`,
        );
        // the job keeps its last dozen lines: print the ones after what was printed
        const from = last ? job.lines.lastIndexOf(last) + 1 : 0;
        for (const line of job.lines.slice(from)) console.log(`  ${line}`);
        last = job.lines[job.lines.length - 1] ?? last;
        if (job.state === 'done') {
          console.log(
            `Done in ${Math.round((Date.now() - job.started) / 1000)} s: the creation's render is on its own track, soloed.`,
          );
          return;
        }
        if (job.state === 'failed') throw new Error(job.error ?? 'The render failed');
      }
    }

    case 'import-midi': {
      const file = resolve(words[0] ?? '');
      if (!existsSync(file)) throw new Error('holo import-midi FILE.mid [--instruments fit|stand-in]');
      const how = flag('instruments');
      if (how && how !== 'fit' && how !== 'stand-in') throw new Error('--instruments fit (the default) or stand-in');
      const res = await fetch(
        `${BASE}/api/import/midi?title=${encodeURIComponent(file.replace(/.*\//, '').replace(/\.midi?$/i, ''))}&said=1${how ? `&instruments=${how}` : ''}`,
        {
          method: 'POST',
          headers: { 'content-type': 'audio/midi' },
          body: readFileSync(file),
        },
      );
      // (a HO[LO] from before said nothing of the instruments: its answer is the song alone)
      const got = (await res.json()) as Project | { project: Project; instruments: string[]; fuller: string | null };
      const p = 'project' in got ? got.project : got;
      console.log(`Imported "${p.title}" [${p.id}]`);
      if ('project' in got) {
        if (got.instruments.length) console.log(`Instruments: ${got.instruments.join(', ')}`);
        if (got.fuller) console.log(got.fuller);
      }
      return;
    }

    case 'import-score': {
      const file = resolve(words[0] ?? '');
      if (!existsSync(file)) throw new Error('holo import-score FILE.musicxml|.mxl [--instruments fit|stand-in]');
      const how = flag('instruments');
      if (how && how !== 'fit' && how !== 'stand-in') throw new Error('--instruments fit (the default) or stand-in');
      const res = await fetch(
        `${BASE}/api/import/score?title=${encodeURIComponent(file.replace(/.*\//, '').replace(/\.(musicxml|xml|mxl)$/i, ''))}${how ? `&instruments=${how}` : ''}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/vnd.recordare.musicxml+xml' },
          body: readFileSync(file),
        },
      );
      const body = (await res.json()) as Project & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `${res.status}`);
      console.log(
        `Imported "${body.title}" [${body.id}]: ${body.tracks.length} part${body.tracks.length === 1 ? '' : 's'}`,
      );
      return;
    }

    case 'export-score': {
      const id = await songId();
      const res = await fetch(`${BASE}/api/projects/${id}/musicxml`);
      if (!res.ok) throw new Error(await res.text());
      const out = words[0] ?? `${id}.musicxml`;
      writeFileSync(out, await res.text());
      console.log(`Wrote ${out}`);
      return;
    }

    case 'import-song': {
      const file = resolve(words[0] ?? '');
      if (!existsSync(file) || !/\.holo$/i.test(file)) throw new Error('holo import-song FILE.holo');
      // said before it's sent: the host would stop taking it part-way
      const tooBig = songFileSizeProblem(statSync(file).size);
      if (tooBig) throw new Error(tooBig);
      // (streamed: a song's recordings can be big)
      const res = await fetch(`${BASE}/api/import/song`, {
        method: 'POST',
        headers: { 'content-type': 'application/zip' },
        body: Readable.toWeb(createReadStream(file)) as ReadableStream,
        duplex: 'half',
      } as RequestInit);
      const body = (await res.json()) as Project & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `${res.status}`);
      const files = body.files?.length ?? 0;
      // the packs of your own it brought (installed here, or found here already)
      const packs = Number(res.headers.get('holo-own-packs')) || 0;
      console.log(
        `Imported "${body.title}" [${body.id}]: ${body.tracks.length} track${body.tracks.length === 1 ? '' : 's'}, ${files} audio file${files === 1 ? '' : 's'}${packs ? `, ${ownPacksText(packs)}` : ''}`,
      );
      return;
    }

    case 'export-song': {
      const id = await songId();
      const res = await fetch(`${BASE}/api/projects/${id}/song`);
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw new Error(
          ((): string => {
            try {
              return (JSON.parse(text) as { error?: string }).error ?? text;
            } catch {
              return text;
            }
          })(),
        );
      }
      const out = words[0] ?? `${id}.holo`;
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(out));
      console.log(`Wrote ${out}`);
      return;
    }

    case 'export-midi': {
      const id = await songId();
      const res = await fetch(`${BASE}/api/projects/${id}/midi`);
      if (!res.ok) throw new Error(await res.text());
      const out = words[0] ?? `${id}.mid`;
      writeFileSync(out, Buffer.from(await res.arrayBuffer()));
      console.log(`Wrote ${out}`);
      return;
    }

    case 'creations': {
      const list =
        await call<
          {
            id?: string;
            name: string;
            title: string;
            exportHelp: string | null;
            /** On a linked computer: its name, and whether it's connected. */
            on?: string;
            connected?: boolean;
            state?: ShareState;
            engine: { label: string; date: string | null; node: string; relation: string; studio: string } | null;
            pieces: { piece: string; title: string; edited: number; project: string | null }[];
          }[]
        >('/api/creations');
      const { shareLine } = await import('./link.ts');
      if (!list.length)
        console.log('No creations found. Set HOLO_CREATIONS_DIR and give each creation a holo.creation.json.');
      for (const c of list) {
        const on = c.on ? `, on ${c.on}${c.connected ? '' : ` (${shareLine(c, false)})`}` : '';
        // (the id, when two creations share a name: --id picks one)
        const twin = c.id && list.some((o) => o !== c && o.name === c.name) ? `, id ${c.id}` : '';
        console.log(`${c.title} (${c.name}${on}${twin})`);
        if (c.engine) {
          const e = c.engine;
          const how =
            e.relation === 'same'
              ? "the studio's"
              : e.relation === 'older'
                ? `older than the studio's ${e.studio}: holo update-engine moves it`
                : e.relation === 'newer'
                  ? `newer than the studio's ${e.studio}: ${newerStudio(installKind())}`
                  : `not the studio's ${e.studio}`;
          console.log(`  builds its songs with engine ${e.label}, Node.js ${e.node} (${how})`);
        }
        if (c.exportHelp) console.log(`  to bring a piece in: ${c.exportHelp}`);
        for (const p of c.pieces)
          console.log(
            `  ${p.piece}: ${p.title}${p.edited ? `, ${p.edited} edited track(s)` : ''}${p.project ? ` [open as ${p.project}]` : ''}`,
          );
      }
      return;
    }

    case 'pull': {
      const [creation, piece] = words;
      if (!creation || !piece) throw new Error('holo pull CREATION PIECE');
      const p = await call<Project>(`/api/creations/${creation}/pieces/${piece}/open`, {
        method: 'POST',
        body: JSON.stringify({ mode: has('new') ? 'new' : 'replace', ...(flag('id') ? { id: flag('id') } : {}) }),
      });
      console.log(`"${p.title}" [${p.id}] from ${creation}/${piece}`);
      // (open in the studio already: it took the creation's copy as one undo step, which opening it again
      // would lose with the rest of its history)
      if ((await live().catch(() => null))?.state?.project !== p.id)
        await call('/api/live/open', { method: 'POST', body: JSON.stringify({ project: p.id }) }).catch(
          () => undefined,
        );
      return;
    }

    case 'send': {
      const id = await songId();
      const to = flag('to');
      const body = {
        ...(to
          ? {
              creation: to,
              ...(flag('piece') ? { piece: flag('piece') } : {}),
              ...(flag('id') ? { creationId: flag('id') } : {}),
            }
          : {}),
        // over the creation's own newer copy, chosen
        ...(has('force') ? { force: true } : {}),
      };
      const r = await call<{ path?: string; edited?: string[]; note?: string; waiting?: boolean; on?: string }>(
        `/api/projects/${id}/send`,
        { method: 'POST', ...(Object.keys(body).length ? { body: JSON.stringify(body) } : {}) },
      );
      // a private creation's runner writes it: none connected yet, or still at it
      if (r.waiting) {
        console.log(r.note ?? 'Waiting for the runner on its computer to write it.');
        return;
      }
      console.log(
        `Sent to ${r.path}${r.on ? ` on ${r.on}` : ''}${r.edited?.length ? `; edited tracks: ${r.edited.join(', ')}` : ''}`,
      );
      if (r.note) console.log(r.note);
      return;
    }

    // what the in-app agent's tools do: each runs the agent's own tool (tool-commands.ts)
    case 'sampler':
    case 'regions':
    case 'articulations':
    case 'shape':
    case 'notes':
    case 'timeline':
    case 'match':
    case 'measure':
    case 'played':
    case 'capture':
    case 'chords':
    case 'steps':
    case 'stack':
    case 'freeze':
    case 'details':
    case 'import':
    case 'packs':
    case 'tool': {
      const { toolCommand } = await import('./tool-commands.ts');
      await toolCommand({ command, words, flags, base: BASE, author: AUTHOR, middleC: names(), songId });
      return;
    }

    default:
      throw new Error(`Unknown command "${command}". holo help lists them.`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
