/**
 * The mix: plugins on tracks, buses and the master, automation lanes, the master's finish, and the
 * list of the stock plugins with their parameters.
 */
import {
  type AutomationLane,
  type AutomationMode,
  automationModeName,
  automationTargets,
  type Channel,
  DYNAMICS,
  feedsBack,
  formatParam,
  hasDynamics,
  type KeyPoint,
  keysOf,
  keyTonic,
  keyText as keyWords,
  newPlugin,
  type Op,
  PLUGINS,
  type Plugin,
  type PluginDef,
  PRECISION_BANDS,
  type Project,
  playsDynamics,
  pluginDef,
  presetNamed,
  presetParams,
  SCALES,
  sidechainOf,
  tickToBarBeat,
  trackLanes,
  warmthHeard,
  warmthPlace,
  warmthText,
} from '@holo/session';
import type { Args } from '../args.ts';
import { keptPoints, laneRange, laneTolerance, spliceLane, spokenValue, thinPoints } from '../edits/automation.ts';
import { type CopiedPlugins, copyPlugins, pasteOps } from '../edits/copy.ts';
import { drumHitsTrack } from '../edits/drum-hits.ts';
import { toNotesOps, toNotesRefusal, toNotesSpan } from '../edits/midi-to-notes.ts';
import { type ChainData, chainPlugins, type EffectData, type Preset, presetByName } from '../edits/presets.ts';
import {
  barsText,
  bool,
  type ChannelRef,
  change,
  channelRef,
  knobValues,
  need,
  num,
  obj,
  plural,
  position,
  str,
  type Tool,
  type ToolContext,
  ToolError,
  type ToolResult,
} from './common.ts';
import {
  aboutInstalled,
  asInsert,
  hostedIn,
  hostedText,
  installedLines,
  installedRef,
  isInstalledRef,
  setParams,
  showParams,
  soundAction,
  windowAction,
} from './installed.ts';
import { posText } from './regions.ts';

const paramLine = (p: PluginDef['params'][number]): string =>
  p.options
    ? `${p.id} (${p.options.map((o, i) => `${i}=${o}`).join(' ')}; default ${p.default})`
    : `${p.id} ${p.min}..${p.max}${p.unit ? ` ${p.unit}` : ''} (default ${p.default})`;

/** The installed packs' impulse responses, as "pack/name" with their titles and lengths. */
async function impulsesHere(ctx: ToolContext): Promise<{ key: string; title: string; seconds: number | null }[]> {
  return (await ctx.api.packs()).flatMap((p) =>
    (p.impulses ?? []).map((i) => ({ key: `${p.id}/${i.name}`, title: i.title ?? i.name, seconds: i.seconds ?? null })),
  );
}

/**
 * A Convolution Reverb's or Shimmer's impulse responses as given ("ir", "ir1"…), checked against the
 * installed packs' (a name that isn't one would play nothing); with one, Space goes to "From a file"
 * as its picker puts it (`place`: not when it's there already), unless the params say where it is.
 * The params, so changed.
 */
async function withImpulses(
  ctx: ToolContext,
  def: PluginDef,
  text: Record<string, string>,
  params: Record<string, number>,
  place = true,
): Promise<Record<string, number>> {
  const given = Object.entries(text).filter(([k, v]) => /^ir\d*$/.test(k) && v);
  if (!given.length || (def.type !== 'space' && def.type !== 'shimmer')) return params;
  const here = (await impulsesHere(ctx)).map((i) => i.key);
  for (const [k, v] of given)
    if (!here.includes(v))
      throw new ToolError(
        `No impulse response "${v}" for "${k}": ${here.length ? here.join(', ') : 'no installed pack has one'}`,
      );
  const space = def.params.find((p) => p.id === 'space');
  const file = space?.options?.indexOf('From a file') ?? -1;
  return place && file >= 0 && params.space === undefined ? { ...params, space: file } : params;
}

/** Parameters only a plugin's window reads (what its display shows, what its analyzer hears): no sound. */
const WINDOW_ONLY: Record<string, ReadonlySet<string>> = { precisioneq: new Set(['display', 'analyzer']) };

/** The plugins that can take a side chain, by name, as the plugins tool marks them. */
const SIDECHAIN_NAMES = PLUGINS.filter((p) => p.sidechain)
  .map((p) => p.name)
  .join(', ');

export const plugins: Tool = {
  name: 'plugins',
  kind: 'see',
  summary:
    'The stock plugins: each type, what it does, and whether it\'s an audio effect (on a track, a bus or the master) or a MIDI effect (before a track\'s instrument: arpeggiator, harmonizer, chord trigger, note repeat…). Those marked "side chain" can listen to another track or bus in place of their own sound (fx\'s "sidechain"); those marked "readings" also show what they hear in their window (a tuner, an analyzer, a compressor\'s gain reduction, an EQ\'s curve), which you can\'t see from here: measure hears what any plugin does (only the Tuner and the Analyzer change no sound). With "type" it lists that plugin\'s parameters, ranges, units and defaults (choices are numbered options), and its presets\' settings (fx\'s "preset" applies one by name). Without it, the installed effects on the computers open studios reach are listed too ("plugin:NAME" for fx add). "installed" shows one installed plugin (instrument or effect): the computers that have it, its kept sounds and its profile; with "profile" it writes that profile first: names for its macros (parameters by their place) and its outputs, whether it renders in real time only, notes. Profiles are kept by HO[LO], never shipped: write one when you learn what a plugin\'s parameters do.',
  args: [
    { name: 'type', type: 'string', describe: 'A plugin type, e.g. "compressor" or "harmonizer"', maxLength: 40 },
    {
      name: 'installed',
      type: 'string',
      describe: 'An installed plugin ("plugin:NAME"): who it is, where, its kept sounds and its profile',
      maxLength: 160,
    },
    {
      name: 'profile',
      type: 'object',
      describe:
        'With installed: its profile, written: {"macros": {"0": "Brightness"}, "outputs": {"1": "Snare"}, "realtime": true, "notes": "…"}',
    },
  ],
  async run(ctx, args) {
    const asked = str(args, 'installed')?.trim();
    if (asked) return aboutInstalled(ctx, asked, obj(args, 'profile'));
    const type = str(args, 'type')?.trim();
    if (type) {
      const def = pluginDef(type) ?? PLUGINS.find((p) => p.name.toLowerCase() === type.toLowerCase());
      if (!def) throw new ToolError(`No plugin "${type}": ${PLUGINS.map((p) => p.type).join(', ')}`);
      // (a Convolution Reverb's or Shimmer's files: what its "From a file" picker lists)
      const files =
        def.type === 'space' || def.type === 'shimmer' ? await impulsesHere(ctx).catch(() => undefined) : null;
      const mine = (await ctx.api.presets().catch((): Preset[] => [])).filter(
        (x) => x.kind === 'effect' && x.type === def.type,
      );
      return {
        text: [
          `${def.type} (${def.name}, ${def.kind === 'midi' ? 'MIDI effect' : `audio effect, ${def.category}`}${def.sidechain ? ', side chain' : ''}${def.scope ? ', readings' : ''}): ${def.description}`,
          ...(TEXT_SETTINGS[def.type] ? [`  settings: ${TEXT_SETTINGS[def.type]}`] : []),
          ...(files === undefined
            ? ["  impulse responses: the packs tool lists them (HO[LO] wasn't reached here)"]
            : []),
          ...(files
            ? [
                files.length
                  ? `  impulse responses installed (settings "ir"): ${files.map((f) => `${f.key} "${f.title}"${f.seconds ? ` ${f.seconds.toFixed(1)} s` : ''}`).join(', ')}`
                  : '  impulse responses installed: none (a pack can bring some)',
              ]
            : []),
          ...def.params.map(
            (p) =>
              `  ${paramLine(p)}  ${p.name}${WINDOW_ONLY[def.type]?.has(p.id) ? " (its window's: it changes no sound)" : p.hidden ? ' (not on its face: for an exact sound)' : ''}`,
          ),
          // (a preset is its settings: what it leaves out stays at the default)
          ...(def.presets ?? []).map(
            (pr) =>
              `  preset "${pr.name}": ${Object.entries(pr.params)
                .map(([k, v]) => `${k}=${v}`)
                .join(', ')}`,
          ),
          // (the user's own, saved in the studio or with holo preset save: fx "preset" takes them by name too)
          ...mine.map(
            (pr) =>
              `  preset "${pr.name}" (yours): ${Object.entries((pr.data as EffectData).params)
                .map(([k, v]) => `${k}=${v}`)
                .join(', ')}`,
          ),
        ].join('\n'),
      };
    }
    const installed = await installedLines(ctx.api, undefined, 'effect');
    const yours = await ctx.api.presets().catch((): Preset[] => []);
    const chains = yours.filter((x) => x.kind === 'chain');
    const effects = yours.filter((x) => x.kind === 'effect');
    return {
      text: [
        ...PLUGINS.map(
          (p) =>
            `${p.type} (${p.name}, ${p.kind === 'midi' ? 'MIDI' : `audio, ${p.category}`}${p.sidechain ? ', side chain' : ''}${p.scope ? ', readings' : ''}): ${p.description} Params: ${p.params.map((x) => x.id).join(', ')}${p.presets?.length ? `. Presets: ${p.presets.map((x) => x.name).join(', ')}` : ''}`,
        ),
        ...installed,
        ...(effects.length
          ? [`The user's own presets (fx "preset" by name): ${effects.map((x) => `${x.name} (${x.type})`).join(', ')}`]
          : []),
        ...(chains.length
          ? [
              `The user's own chains (fx add "plugin": "chain:NAME"): ${chains.map((x) => `${x.name} (${(x.data as ChainData).plugins.map((p) => p.type).join(' → ')})`).join(', ')}`,
            ]
          : []),
      ].join('\n'),
    };
  },
};

/**
 * A plugin's settings that aren't numbers, by type: what each is, as the model is told. (Every plugin
 * that can take a side chain has "sidechain" too, set with fx's own "sidechain".)
 */
const TEXT_SETTINGS: Record<string, string> = {
  space:
    '"ir": an impulse response file, "pack/name" (plugins with this type lists the installed ones; Space goes to "From a file" with it)',
  shimmer:
    '"ir": an impulse response file, "pack/name" (plugins with this type lists them); "ir1", "ir2"…: later generations\' own',
  envreverb:
    '"combs": its own comb lengths, up to seven, in frames at 48 kHz, comma separated; "allpass": its own eight allpass lengths, the left side\'s four then the right\'s, in ms at a Spread of 100% ("" for its own)',
  replacer: '"kit": the kit it plays, "pack/Instrument name" or "synth:Analog Machine" (none: the Drum Synth)',
  wow: '"curve": one of the song\'s audio files (aud_…) to follow as its drift instead of making its own',
  tape: '"center": "left,right", a fixed center taken off its saturated sound',
  charcomp:
    '"curve" (Table circuit): its own gain curve, a gain in dB at each decibel of level, comma separated, the last at Curve Top over the threshold (2 to 101 points; none: Ratio and Knee)',
};

/** The name of the track or bus a plugin listens to, if it has a side chain set. */
function sidechainName(project: Project, p: Plugin): string | undefined {
  const id = sidechainOf(p);
  if (!id) return undefined;
  const track = project.tracks.find((t) => t.id === id);
  if (track) return track.inactive ? `${track.name} (inactive: it plays nothing)` : track.name;
  return project.buses.find((b) => b.id === id)?.name ?? `${id} (not in the song)`;
}

/** A Precision EQ's bands whose shape is Off (their other values change nothing). */
function precisionOff(p: Plugin): Set<number> {
  const off = new Set<number>();
  for (let b = 1; b <= PRECISION_BANDS; b++) if (Math.round(p.params[`t${b}`] ?? 0) === 0) off.add(b);
  return off;
}

const pluginText = (p: Plugin, project?: Project): string => {
  if (p.type === 'hosted') return hostedText(p);
  const def = pluginDef(p.type);
  // (a Precision EQ's 24 bands: those switched off are said in a word, not ten values each)
  const off = p.type === 'precisioneq' ? precisionOff(p) : new Set<number>();
  const values = def
    ? def.params
        // (an exact sound's values only where a song gives them)
        .filter((d) => !d.hidden || (p.params[d.id] ?? d.default) !== d.default)
        .filter((d) => !off.has(Number(/^[tfgqswdhex](\d+)$/.exec(d.id)?.[1] ?? 0)))
        .map((d) => `${d.id}=${formatParam(d, p.params[d.id] ?? d.default)}`)
        .join(', ')
    : Object.entries(p.params)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');
  const preset = def?.presets?.length ? presetNamed(p.type, p.params) : undefined;
  const key = project ? sidechainName(project, p) : undefined;
  const own = Object.entries(p.settings ?? {}).filter(([k, v]) => k !== 'sidechain' && v);
  const extras = [
    ...(off.size
      ? [`${off.size === PRECISION_BANDS ? 'every band' : `${off.size} of its ${PRECISION_BANDS} bands`} off`]
      : []),
    ...(preset ? [`preset "${preset}"`] : []),
    ...(key ? [`side chain: ${key}`] : []),
    ...own.map(([k, v]) => `${k}: ${v}`),
  ];
  return `${def?.name ?? p.type} [${p.type}, ${p.id}]${p.bypass ? ' (bypassed)' : ''}: ${values}${extras.length ? ` (${extras.join('; ')})` : ''}`;
};

/** A side chain's source from the model's words: a track or bus by name or id (not the plugin's own strip), or none. */
function sidechainRef(project: Project, target: ChannelRef, text: string): { id: string; name: string } {
  const want = text.trim();
  if (!want || /^(none|off|no|itself|self)$/i.test(want)) return { id: '', name: '' };
  const lower = want.toLowerCase();
  const all = [
    ...project.tracks.map((t) => ({ id: t.id, name: t.name })),
    ...project.buses.map((b) => ({ id: b.id, name: b.name })),
  ];
  const found =
    all.find((x) => x.id === want) ??
    all.find((x) => x.name.toLowerCase() === lower) ??
    all.find((x) => x.name.toLowerCase().startsWith(lower));
  if (!found) throw new ToolError(`No track or bus "${want}" to listen to: ${all.map((x) => x.name).join(', ')}`);
  if (found.id === target.id)
    throw new ToolError(`${target.name} can't be its own side chain ("none" is its own sound)`);
  return found;
}

/** Which text settings a plugin type has (a Shimmer's later generations: ir1, ir2…). */
const TEXT_KEYS: Record<string, RegExp> = {
  space: /^ir$/,
  shimmer: /^ir\d*$/,
  replacer: /^kit$/,
  wow: /^curve$/,
  tape: /^center$/,
  charcomp: /^curve$/,
  envreverb: /^(combs|allpass)$/,
};

/** The text settings given for a plugin, checked: only the ones its type has. */
function textSettings(def: PluginDef, given: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(given ?? {})) {
    if (k === 'sidechain') throw new ToolError('Set a side chain with "sidechain" (a track or bus name, or "none")');
    const known = TEXT_SETTINGS[def.type];
    if (!TEXT_KEYS[def.type]?.test(k))
      throw new ToolError(
        known ? `${def.name}'s settings: ${known}` : `${def.name} has no settings besides its params`,
      );
    if (typeof v !== 'string') throw new ToolError(`"${k}" takes text`);
    out[k] = v.trim();
    // (the Envelope Reverb reads lengths it can use and falls back to its own: say so rather than fall back)
    if (def.type === 'envreverb' && out[k]) {
      const n = out[k].split(k === 'combs' ? ',' : /[,/ ]+/).map(Number);
      if (k === 'combs' && (n.length > 7 || n.some((x) => !Number.isFinite(x) || x < 1)))
        throw new ToolError('"combs" is up to seven lengths in frames at 48 kHz, each at least 1, comma separated');
      if (k === 'allpass' && (n.length !== 8 || n.some((x) => !Number.isFinite(x) || x <= 0)))
        throw new ToolError(
          '"allpass" is eight lengths in ms, the left side\'s four then the right\'s, comma separated',
        );
    }
  }
  return out;
}

/**
 * A plugin in a chain: by its id (fx_…), its type or its name ("eq", "Channel EQ"), the first of
 * them; "eq#2" is the second of them.
 */
/**
 * fx copy: a plugin, or a whole chain, copied onto a track or bus (or the same one), as the studio's
 * Copy and Paste make it (edits/copy.ts): new ids, the same params, bypass and settings, its
 * automation on request; added at "index" (else after the rest), over a plugin, or over the chain.
 */
async function copyAction(
  ctx: ToolContext,
  project: Project,
  target: ChannelRef,
  midi: readonly Plugin[],
  inserts: readonly Plugin[],
  args: Args,
): Promise<ToolResult> {
  const whole = str(args, 'copy_chain') as 'audio' | 'midi' | undefined;
  const ref = str(args, 'plugin')?.trim();
  if (!whole && !ref)
    throw new ToolError('Say the "plugin" to copy, or "copy_chain": "audio" or "midi" for a whole chain');
  const into = channelRef(project, need(args, 'into'));
  let copied: CopiedPlugins;
  try {
    if (whole) copied = copyPlugins(project, target.id, null, whole === 'midi' ? 'midiFx' : 'inserts');
    else {
      const p = pluginRef([...midi, ...inserts], ref as string);
      if (!p)
        throw new ToolError(
          `No "${ref}" on ${target.name}. It has: ${[...midi, ...inserts].map((x) => pluginLabel([...midi, ...inserts], x)).join(', ') || 'nothing'}`,
        );
      copied = copyPlugins(project, target.id, [p.id]);
    }
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(err instanceof Error ? err.message : String(err));
  }
  const overRef = str(args, 'over')?.trim();
  const theirs = copied.slot === 'midiFx' ? (into.track?.midiFx ?? []) : into.channel.inserts;
  let over: Plugin | undefined;
  if (overRef && overRef.toLowerCase() !== 'all') {
    over = pluginRef(theirs, overRef);
    if (!over) throw new ToolError(`No "${overRef}" on ${into.name} to copy over`);
  }
  const index = num(args, 'index');
  let pasted: ReturnType<typeof pasteOps>;
  try {
    pasted = pasteOps(project, copied, into.id, {
      mode: overRef?.toLowerCase() === 'all' ? 'replace' : over ? 'over' : 'add',
      ...(over ? { over: over.id } : {}),
      ...(index !== undefined ? { index: index - 1 } : {}),
      automation: bool(args, 'automation') === true,
    });
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err));
  }
  const names = copied.plugins.map((p) => pluginDef(p.type)?.name ?? p.type);
  const what = copied.chain
    ? `${target.name}'s ${copied.slot === 'midiFx' ? 'MIDI effects' : 'chain'} (${names.join(', ')})`
    : names[0];
  const where =
    overRef?.toLowerCase() === 'all'
      ? ` in place of its chain`
      : over
        ? ` over its ${pluginDef(over.type)?.name ?? over.type}`
        : '';
  const label = `Copied ${what} ${copied.chain ? '' : `from ${target.name} `}to ${into.name}${where}`.replace(
    /\s+/g,
    ' ',
  );
  await change(ctx, project, pasted.ops, label);
  return {
    text: `${label}.${pasted.notes.length ? ` ${pasted.notes.join('; ')}.` : ''}\n${pasted.plugins.map((p) => `  ${pluginText(p, project)}`).join('\n')}`,
    progress: label,
  };
}

export function pluginRef(chain: readonly Plugin[], ref: string): Plugin | undefined {
  const text = ref.trim();
  const byId = chain.find((p) => p.id === text);
  if (byId) return byId;
  const m = /^(.*?)\s*#\s*(\d+)$/.exec(text);
  const kind = (m ? (m[1] as string) : text).trim().toLowerCase();
  const same = chain.filter(
    (p) =>
      p.type.toLowerCase() === kind ||
      pluginDef(p.type)?.name.toLowerCase() === kind ||
      (p.type === 'hosted' && p.hosted?.plugin.name.toLowerCase() === kind.replace(/^plugin:\s*/, '')),
  );
  return same[(m ? Number(m[2]) : 1) - 1];
}

/** How a plugin is named back to the model: its type, and "#2" when it isn't the first of its type there. */
function pluginLabel(chain: readonly Plugin[], p: Plugin): string {
  const same = chain.filter((x) => x.type === p.type);
  const k = same.indexOf(p) + 1;
  return k > 1 ? `${p.type}#${k}` : p.type;
}

const NO_KEY = { key: undefined, scale: undefined } as const;

/** The song's key as a plugin's key (0 C … 11 B) and scale (an index in SCALES), from a key point. */
function keyValues(project: Project, k: KeyPoint | undefined): { key?: number; scale?: number } {
  if (!k) return NO_KEY;
  const tonic = keyTonic(k);
  const letter = 'C D EF G A B'.indexOf(tonic[0] as string);
  let pc = letter;
  for (const a of tonic.slice(1)) pc += a === '#' ? 1 : -1;
  const named: Record<string, string> = {
    major: 'Major',
    minor: 'Natural minor',
    dorian: 'Dorian',
    phrygian: 'Phrygian',
    lydian: 'Lydian',
    mixolydian: 'Mixolydian',
    locrian: 'Locrian',
  };
  let scale = named[k.mode] ?? 'Major';
  // the song's own words say which minor, at the start
  if (k.mode === 'minor' && k.tick === 0 && /harmonic/i.test(project.key ?? '')) scale = 'Harmonic minor';
  if (k.mode === 'minor' && k.tick === 0 && /melodic/i.test(project.key ?? '')) scale = 'Melodic minor';
  return { key: ((pc % 12) + 12) % 12, scale: SCALES.findIndex((s) => s.name === scale) };
}

/**
 * fx "hits": a Drum Replacer's Hits to MIDI. The host hears the hits in the track's recordings as the
 * studio's button would; the new track (its piece's notes, playing its kit, under the track) is made
 * as the button makes it (@holo/agent/edits), one step to undo.
 */
async function hitsToMidi(ctx: ToolContext, project: Project, target: ChannelRef, ref: string): Promise<ToolResult> {
  const track = target.track;
  if (track?.kind !== 'audio')
    throw new ToolError(`Hits to MIDI is a Drum Replacer's on an audio track: ${target.name} isn't one`);
  const plugin = pluginRef(track.channel.inserts, ref);
  if (plugin?.type !== 'replacer')
    throw new ToolError(`${track.name} has no Drum Replacer "${ref}": fx show lists its plugins`);
  if (!track.regions.some((r) => r.audio && !r.muted)) throw new ToolError(`${track.name} has no recording playing`);
  const heard = await ctx.api.drumHits(track.id, plugin.id);
  const made = drumHitsTrack(
    project.tracks,
    track,
    plugin,
    heard.hits.map(([tick, velocity]) => ({ tick, velocity })),
    heard.kit,
  );
  if (!made)
    return {
      text: `No hits heard on ${track.name}: lower the Drum Replacer's threshold or raise its sensitivity, then try again.`,
    };
  const label = `Hits to MIDI: ${made.track.name}`;
  await change(ctx, project, [{ op: 'addTrack', track: made.track, index: made.index }], label);
  const n = heard.hits.length;
  return {
    text: `${n} hit${n === 1 ? '' : 's'} on a new track, ${made.track.name}, under ${track.name}.`,
    progress: label,
  };
}

/** Console Warmth asked for as a plugin: it's the song's, put on the strips by where each takes it. */
const CONSOLE_WARMTH = /^(console[\s_-]*)?warmth$/i;
const WARMTH_NOT_A_PLUGIN =
  'Console Warmth isn\'t a plugin: song_set "warmth" switches it on (every track takes it after its plugins), "warmth_stereo_out" puts it on Stereo Out (before or after its plugins), and track_set "warmth" says where a track or bus takes it. The plugin "tape" is Tape Warmth, a plugin of its own.';

export const fx: Tool = {
  name: 'fx',
  kind: 'change',
  summary:
    'Plugins on a track, a bus or the master ("target": a track or bus name, or "master"). action "show" lists what\'s there, in order, with every value, its preset if it is one, its side chain and its other settings; "add" puts a plugin of "plugin" type on it (audio effects in its inserts, MIDI effects before a track\'s instrument) with optional "preset" (a stock one, or one of the user\'s own, which the plugins tool lists as theirs), "params" (over the preset\'s), or "plugin": "chain:NAME" adds one of the user\'s saved chains, its plugins in order; "sidechain", "settings" and "index" (1 first); a plugin with a key and scale (Harmonizer, Scale Quantizer, Chord Trigger, Pitch Correction) takes the song\'s key unless "params" say otherwise; "set" changes a plugin\'s "params", "preset", "sidechain", "settings" or "bypass"; "move" puts it at "index", or "before" or "after" another; "remove" takes it off; "copy" copies "plugin" (or a whole chain: "copy_chain" "audio" or "midi") onto "into", another track or bus or the same one, with a new id and the same params, bypass and settings, added at "index" (else after the rest), "over" a plugin there or "over": "all" in place of its chain, its automation too with "automation": true (a side chain from the track it goes onto is cleared, and said). "hits" (a Drum Replacer on an audio track, as "plugin") is its Hits to MIDI: the hits it hears in the track\'s recordings, found on the host, become its piece\'s notes on a new track under it that plays its kit. "to_notes" (a MIDI effect on a track: the Session Drummer, an Arpeggiator, Note Repeat, Chord Trigger, Harmonizer, Scale Quantizer, Velocity) writes what it plays as notes, over the cycle while it\'s on, else the track\'s regions (or "from" to "to"), in place of the notes there, and bypasses it: the drummer\'s hits on its kit\'s keys, an arpeggio\'s every step. "plugin" is a type ("reverb", the first one there), "eq#2" (the second), or a plugin id from show; params are numbers by parameter id (a choice may be given by its option name). "sidechain" is the track or bus a plugin listens to in place of its own sound, or "none" (these can: ' +
    SIDECHAIN_NAMES +
    '; a compressor ducks to it, a Multiband Compressor\'s bands each hear their own band of it, a gate opens to it, an Auto Filter\'s envelope follows it, an EQ\'s dynamic bands hear it, a Vocoder speaks with it): the other track is heard before its fader, so it still works muted or turned down. Examples: {"action": "add", "target": "Keys", "plugin": "harmonizer", "params": {"voice1": 2}}; {"action": "add", "target": "Bass", "plugin": "compressor", "sidechain": "Kick", "params": {"threshold": -30, "ratio": 6, "attack": 2, "release": 120}}; {"action": "set", "target": "Vocal", "plugin": "deesser", "preset": "Female Vocal"}; {"action": "move", "target": "Vocal", "plugin": "reverb", "before": "delay"}; {"action": "set", "target": "master", "plugin": "limiter", "params": {"ceiling": -1}}. Installed plugins (real VST3, CLAP, Audio Unit or LV2 ones on a computer an open studio reaches, played by HO[LO] Engine there; plugins and instruments list them): "add" one as "plugin:NAME"; "plugin": "instrument" is a track\'s plugin instrument, else its name or id; "params" lists its parameters by name with its own value text ("search" narrows); "set" with "params" by name sets them, 0 to 1; "window" sees and works its own window, as a hand would: "look" gives a picture of it, "click" or "scroll" at "x", "y" in that picture\'s pixels, "type" "text", "key" a key, "open" or "close" it on its computer\'s screen; after a click or typing it looks again. That\'s how a sound is chosen in its own browser (e.g. {"action": "window", "target": "Strings", "plugin": "instrument", "window": "click", "x": 120, "y": 340}). What changes in it is kept with the song, one step you can undo.',
  args: [
    {
      name: 'action',
      type: 'enum',
      values: ['show', 'add', 'set', 'move', 'remove', 'copy', 'hits', 'to_notes', 'params', 'window', 'sound'],
      describe: 'What to do',
      required: true,
    },
    { name: 'target', type: 'string', describe: 'A track or bus name (or id), or "master"', required: true },
    { name: 'plugin', type: 'string', describe: 'A plugin type ("compressor"), "eq#2", or a plugin id (fx_…)' },
    { name: 'params', type: 'object', describe: 'Parameter values by id, e.g. {"mix": 30, "decay": 2.5}' },
    {
      name: 'preset',
      type: 'string',
      describe: "One of the plugin's presets by name, a stock one or one of the user's own (plugins lists them)",
      maxLength: 60,
    },
    {
      name: 'sidechain',
      type: 'string',
      describe: 'The track or bus it listens to in place of its own sound, by name or id; "none" for its own',
      maxLength: 80,
    },
    {
      name: 'settings',
      type: 'object',
      describe:
        'Settings that are text, where the plugin has them, e.g. {"ir": "my-halls/concert"} or {"kit": "drums/Studio Kit"}',
    },
    { name: 'bypass', type: 'boolean', describe: 'With set: bypass the plugin (true) or turn it back on (false)' },
    { name: 'index', type: 'integer', describe: 'With add or move: its place in the chain, 1 first', min: 1 },
    { name: 'before', type: 'string', describe: 'With move: the plugin it goes before' },
    { name: 'after', type: 'string', describe: 'With move: the plugin it goes after' },
    {
      name: 'from',
      type: 'string',
      describe: 'With to_notes: where to start (a position); the cycle or the regions’ span when left out',
    },
    { name: 'to', type: 'string', describe: 'With to_notes: where to stop, not included' },
    {
      name: 'window',
      type: 'enum',
      values: ['look', 'open', 'close', 'click', 'scroll', 'type', 'key'],
      describe:
        "With window: an installed plugin's own window: look at it, open or close it, or click, scroll, type or press a key in it",
    },
    {
      name: 'x',
      type: 'number',
      describe: 'With window click or scroll: across, in the pixels of its picture',
      min: 0,
    },
    { name: 'y', type: 'number', describe: 'With window click or scroll: down, in the pixels of its picture', min: 0 },
    { name: 'clicks', type: 'integer', describe: 'With window click: 2 for a double click', min: 1, max: 2 },
    {
      name: 'amount',
      type: 'integer',
      describe: 'With window scroll: steps, positive down the list',
      min: -20,
      max: 20,
    },
    {
      name: 'text',
      type: 'string',
      describe:
        'With window type: the text; with window key: a key by its browser name ("Enter", "Escape", "ArrowDown", "PageUp", "a")',
      maxLength: 200,
    },
    {
      name: 'search',
      type: 'string',
      describe: "With params: words in an installed plugin's parameter names",
      maxLength: 60,
    },
    {
      name: 'sound',
      type: 'enum',
      values: ['list', 'save', 'use'],
      describe: "With sound: an installed plugin's named sounds: list them, keep the one it has now (save), or use one",
    },
    { name: 'name', type: 'string', describe: 'With sound save or use: the sound’s name', maxLength: 80 },
    {
      name: 'into',
      type: 'string',
      describe: 'With copy: the track or bus (or "master") the copy goes onto (another one, or the same)',
    },
    {
      name: 'copy_chain',
      type: 'enum',
      values: ['audio', 'midi'],
      describe: 'With copy: the target’s whole chain of audio effects or MIDI effects, in place of one plugin',
    },
    {
      name: 'over',
      type: 'string',
      describe: 'With copy: a plugin on "into" the copy replaces, or "all" for its whole chain (else it is added)',
    },
    { name: 'automation', type: 'boolean', describe: 'With copy: its automation too (onto the copy)' },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const target = channelRef(project, str(args, 'target'));
    const action = str(args, 'action');
    const midi = target.track?.midiFx ?? [];
    const inserts = target.channel.inserts;
    const chain = [...midi, ...inserts];
    if (action === 'show') {
      // (Console Warmth where the strip takes it, in its place in the chain: not a plugin, but heard there)
      const heard = warmthHeard(project);
      const place = heard ? warmthPlace(target.channel, target.kind) : 'off';
      const warm =
        place === 'off'
          ? []
          : [
              `  Console Warmth, ${warmthText(heard ?? undefined)}, ${place} its plugins (the song's, not a plugin: ${target.kind === 'master' ? 'song_set "warmth_stereo_out"' : 'track_set "warmth"'} moves it)`,
            ];
      if (!chain.length && !warm.length) return { text: `${target.name} has no plugins.` };
      return {
        text: [
          `${target.name}:`,
          ...midi.map((p, i) => `  MIDI ${i + 1}. ${pluginText(p, project)}`),
          ...(place === 'before' ? warm : []),
          ...inserts.map((p, i) => `  ${i + 1}. ${pluginText(p, project)}`),
          ...(place === 'after' ? warm : []),
        ].join('\n'),
      };
    }
    if (action === 'copy') return copyAction(ctx, project, target, midi, inserts, args);
    const ref = need(args, 'plugin');
    if (action === 'hits') return hitsToMidi(ctx, project, target, ref);
    // an installed plugin: its parameters, its window, or one set (by name: the plugin's own)
    if (action === 'params' || action === 'window' || action === 'sound') {
      const h = hostedIn(project, target.id, chain, ref);
      if (action === 'sound') return soundAction(ctx, project, target.id, h, args);
      return action === 'params'
        ? showParams(ctx, h.key, h.name, str(args, 'search'), h.hosted.plugin)
        : windowAction(ctx, h.key, h.name, args);
    }
    if (action === 'set' && (/^instrument$/i.test(ref) || pluginRef(chain, ref)?.type === 'hosted')) {
      const h = hostedIn(project, target.id, chain, ref);
      const bypassed = bool(args, 'bypass');
      if (bypassed !== undefined && !/^instrument$/i.test(ref)) {
        const label = `${h.name} on ${target.name}: ${bypassed ? 'bypassed' : 'on'}`;
        await change(
          ctx,
          project,
          [{ op: 'updatePlugin', target: target.id, plugin: h.key, patch: { bypass: bypassed } }],
          label,
        );
        if (!Object.keys(obj(args, 'params') ?? {}).length) return { text: `${label}.`, progress: label };
      }
      const named = obj(args, 'params') ?? {};
      if (!Object.keys(named).length) throw new ToolError('Say "params" by name (fx params lists them), or "bypass"');
      return setParams(ctx, h.key, h.name, named);
    }
    const given = obj(args, 'params') ?? {};
    const presetName = str(args, 'preset')?.trim();
    const keyText = str(args, 'sidechain');
    // (the user's own presets, kept on the host: used by name like the stock ones, which come first)
    const yours = presetName || /^chain:/i.test(ref) ? await ctx.api.presets().catch((): Preset[] => []) : [];
    const mineFor = (def: PluginDef): Preset | undefined =>
      presetName && !def.presets?.some((x) => x.name.toLowerCase() === presetName.toLowerCase())
        ? presetByName(yours, 'effect', presetName, def.type)
        : undefined;
    /** A preset's settings for a plugin type, by its name (any case): a stock one, or one of yours. */
    const presetOf = (def: PluginDef, current: Record<string, number>): Record<string, number> => {
      if (!presetName) return {};
      const found = def.presets?.find((x) => x.name.toLowerCase() === presetName.toLowerCase());
      const mine = mineFor(def);
      if (mine) return { ...(mine.data as EffectData).params };
      if (!found) {
        const own = yours.filter((x) => x.kind === 'effect' && x.type === def.type).map((x) => x.name);
        throw new ToolError(
          def.presets?.length || own.length
            ? `${def.name} has no preset "${presetName}": ${[...(def.presets ?? []).map((x) => x.name), ...own.map((n) => `${n} (yours)`)].join(', ')}`
            : `${def.name} has no presets`,
        );
      }
      return presetParams(def.type, found.name, current) ?? {};
    };
    /** Words settings from one of your presets (an impulse response's file), under what's asked. */
    const mineSettings = (def: PluginDef): Record<string, string> => ({
      ...((mineFor(def)?.data as EffectData | undefined)?.settings ?? {}),
    });
    /** The side chain asked for, for a plugin that can take one. */
    const keyOf = (def: PluginDef): { id: string; name: string } | null => {
      if (keyText === undefined) return null;
      if (!def.sidechain)
        throw new ToolError(
          `${def.name} can't take a side chain. These can: ${PLUGINS.filter((x) => x.sidechain)
            .map((x) => x.type)
            .join(', ')}`,
        );
      return sidechainRef(project, target, keyText);
    };
    if (action === 'add' && isInstalledRef(ref)) {
      const found = await installedRef(ctx.api, ref, 'effect');
      const slot = found.plugin.kind === 'midi' ? 'midiFx' : 'inserts';
      if (slot === 'midiFx' && target.kind !== 'track') throw new ToolError('MIDI effects go on tracks');
      const plugin = asInsert(found);
      const index = num(args, 'index');
      const label = `${found.plugin.name} on ${target.name}`;
      await change(
        ctx,
        project,
        [{ op: 'addPlugin', target: target.id, slot, plugin, ...(index !== undefined ? { index: index - 1 } : {}) }],
        label,
      );
      return {
        text: `${label}, played by HO[LO] Engine on ${found.host.name} (${plugin.id}); it starts on its own default sound: fx "params" and "window" reach it.`,
        progress: label,
      };
    }
    if (action === 'add' && /^chain:/i.test(ref)) {
      // one of your chains, its plugins in order, after what's there (or at "index")
      const name = ref.replace(/^chain:/i, '').trim();
      const chainPreset = presetByName(yours, 'chain', name);
      if (!chainPreset) {
        const own = yours.filter((x) => x.kind === 'chain').map((x) => x.name);
        throw new ToolError(`You have no chain "${name}"${own.length ? `: ${own.join(', ')}` : ''}`);
      }
      const slot = chainPreset.type === 'midiFx' ? 'midiFx' : 'inserts';
      if (slot === 'midiFx' && target.kind !== 'track') throw new ToolError('MIDI effects go on tracks');
      const plugins = chainPlugins(chainPreset, newPlugin);
      const index = num(args, 'index');
      const ops: Op[] = plugins.map((plugin, i) => ({
        op: 'addPlugin',
        target: target.id,
        slot,
        plugin,
        ...(index !== undefined ? { index: index - 1 + i } : {}),
      }));
      const label = `Your chain ${chainPreset.name} on ${target.name}`;
      await change(ctx, project, ops, label);
      return {
        text: `${label}: ${plugins.map((p) => pluginDef(p.type)?.name ?? p.type).join(' → ')}.\n${plugins.map((p) => `  ${pluginText(p, project)}`).join('\n')}`,
        progress: label,
      };
    }
    if (action === 'add') {
      const def = pluginDef(ref) ?? PLUGINS.find((p) => p.name.toLowerCase() === ref.toLowerCase());
      if (!def && CONSOLE_WARMTH.test(ref)) throw new ToolError(WARMTH_NOT_A_PLUGIN);
      if (!def) throw new ToolError(`No plugin type "${ref}": ${PLUGINS.map((p) => p.type).join(', ')}`);
      const slot = def.kind === 'midi' ? 'midiFx' : 'inserts';
      if (slot === 'midiFx' && target.kind !== 'track') throw new ToolError('MIDI effects go on tracks');
      const key = keyOf(def);
      const text = { ...mineSettings(def), ...textSettings(def, obj(args, 'settings')) };
      const values = await withImpulses(ctx, def, text, {
        ...presetOf(def, {}),
        ...knobValues(given, def.params, def.name),
      });
      // a plugin that plays in a key plays in the song's, unless told otherwise
      const keys = keysOf(project);
      const hasKey = def.params.some((p) => p.id === 'key');
      const hasScale = def.params.some((p) => p.id === 'scale');
      const fromSong = keyValues(project, keys[0]);
      const filled: string[] = [];
      if (hasKey && values.key === undefined && fromSong.key !== undefined) {
        values.key = fromSong.key;
        filled.push('key');
      }
      if (hasScale && values.scale === undefined && fromSong.scale !== undefined && fromSong.scale >= 0) {
        values.scale = fromSong.scale;
        filled.push('scale');
      }
      const plugin: Plugin = newPlugin(def.type, values);
      if (key?.id || Object.keys(text).length) plugin.settings = { ...text, ...(key?.id ? { sidechain: key.id } : {}) };
      const index = num(args, 'index');
      const label = `${def.name} on ${target.name}`;
      const ops: Op[] = [
        { op: 'addPlugin', target: target.id, slot, plugin, ...(index !== undefined ? { index: index - 1 } : {}) },
      ];
      const notes: string[] = [];
      if (key?.id) notes.push(`listening to ${key.name}`);
      if (filled.length && keys[0]) notes.push(`in the song's key, ${keyWords(keys[0])}`);
      if (filled.length && keys.length > 1) {
        if (slot === 'inserts') {
          // the key changes through the song: automation follows them
          for (const id of filled as ('key' | 'scale')[]) {
            const points = keys.map((k): [number, number] => [k.tick, keyValues(project, k)[id] ?? 0]);
            if (points.some((p) => p[1] !== points[0]?.[1]))
              ops.push({
                op: 'setAutomation',
                target: target.id,
                param: `fx:${plugin.id}:${id}`,
                points,
                mode: 'read',
              });
          }
          if (ops.length > 1) notes.push('its automation follows the key changes');
        } else
          notes.push(
            `it stays in ${keyWords(keys[0] as KeyPoint)} where the song changes key (a MIDI effect has no automation)`,
          );
      }
      await change(ctx, project, ops, label);
      return {
        text: `${label}${notes.length ? `, ${notes.join('; ')}` : ''}: ${pluginText(plugin, project)}.`,
        progress: label,
      };
    }
    const plugin = pluginRef(chain, ref);
    if (!plugin)
      throw new ToolError(
        `No "${ref}" on ${target.name}. It has: ${chain.map((p) => `${pluginLabel(chain, p)} (${p.id})`).join(', ') || 'nothing'}`,
      );
    const def = pluginDef(plugin.type);
    if (action === 'to_notes') {
      const track = target.track;
      if (!track || !midi.includes(plugin)) throw new ToolError('to_notes is for a MIDI effect on a track');
      const refusal = toNotesRefusal(track, plugin);
      if (refusal) throw new ToolError(refusal);
      const fromText = str(args, 'from');
      const toText = str(args, 'to');
      const span =
        fromText || toText
          ? {
              from: fromText ? position(project, fromText, 'start') : 0,
              to: toText ? position(project, toText, 'end') : (toNotesSpan(project, track)?.to ?? 0),
            }
          : toNotesSpan(project, track);
      if (!span || span.to <= span.from)
        throw new ToolError(`${track.name} has no regions to play over: say "from" and "to" (positions)`);
      const { ops, notes } = toNotesOps(project, track, plugin, span);
      const label = `${def?.name ?? plugin.type} into notes on ${track.name}, ${barsText(project, span.from, span.to)}: ${plural(notes, 'note')}`;
      await change(ctx, project, ops, label);
      return { text: `${label}; the effect is bypassed (Undo brings it back).`, progress: label };
    }
    if (action === 'remove') {
      const label = `Removed ${def?.name ?? plugin.type} from ${target.name}`;
      await change(ctx, project, [{ op: 'removePlugin', target: target.id, plugin: plugin.id }], label);
      return { text: `${label}.`, progress: label };
    }
    if (action === 'move') {
      const list = midi.includes(plugin) ? midi : inserts;
      const rest = list.filter((p) => p !== plugin);
      const beforeText = str(args, 'before');
      const afterText = str(args, 'after');
      const index = num(args, 'index');
      let to: number;
      if (beforeText || afterText) {
        const other = pluginRef(list, (beforeText ?? afterText) as string);
        if (!other || other === plugin)
          throw new ToolError(
            `No other "${beforeText ?? afterText}" in ${list === midi ? 'the MIDI effects' : 'the inserts'} of ${target.name}: ${list.map((p) => pluginLabel(list, p)).join(', ')}`,
          );
        to = rest.indexOf(other) + (beforeText ? 0 : 1);
      } else if (index !== undefined) to = Math.min(index - 1, rest.length);
      else throw new ToolError('Say where it goes: "index" (1 first), "before" or "after" another plugin');
      if (to === list.indexOf(plugin)) return { text: `${def?.name ?? plugin.type} is there already.` };
      const order = [...rest];
      order.splice(to, 0, plugin);
      const label = `Moved ${def?.name ?? plugin.type} on ${target.name} to place ${to + 1}`;
      await change(ctx, project, [{ op: 'movePlugin', target: target.id, plugin: plugin.id, index: to }], label);
      return {
        text: `${label}: ${order.map((p) => pluginDef(p.type)?.name ?? p.type).join(' → ')}.`,
        progress: label,
      };
    }
    const bypass = bool(args, 'bypass');
    const key = def ? keyOf(def) : null;
    const text = def ? { ...mineSettings(def), ...textSettings(def, obj(args, 'settings')) } : {};
    const asked = def ? { ...presetOf(def, plugin.params), ...knobValues(given, def.params, def.name) } : {};
    // (a response given to one playing a file already leaves its Space where it is)
    const fileAt = def?.params.find((p) => p.id === 'space')?.options?.indexOf('From a file') ?? -1;
    const playsFile = fileAt >= 0 && Math.round(plugin.params.space ?? -1) === fileAt;
    const params = def ? await withImpulses(ctx, def, text, asked, !playsFile) : asked;
    const settings = { ...text, ...(key ? { sidechain: key.id } : {}) };
    if (!Object.keys(params).length && bypass === undefined && !Object.keys(settings).length)
      throw new ToolError('Say "params", "preset", "sidechain", "settings" or "bypass" to set');
    const op: Op = {
      op: 'updatePlugin',
      target: target.id,
      plugin: plugin.id,
      patch: {
        ...(Object.keys(params).length ? { params } : {}),
        ...(bypass !== undefined ? { bypass } : {}),
        ...(Object.keys(settings).length ? { settings } : {}),
      },
    };
    const said = [
      ...(presetName ? [`preset "${presetName}"`] : []),
      ...Object.entries(presetName ? knobValues(given, def?.params ?? [], def?.name ?? plugin.type) : params).map(
        ([k, v]) => `${k}=${v}`,
      ),
      ...(key ? [key.id ? `side chain from ${key.name}` : 'no side chain'] : []),
      ...Object.entries(text).map(([k, v]) => `${k}: ${v}`),
      ...(bypass !== undefined ? [bypass ? 'bypassed' : 'on'] : []),
    ];
    const label = `${def?.name ?? plugin.type} on ${target.name}: ${said.join(' ')}`;
    await change(ctx, project, [op], label);
    return { text: `${label}.`, progress: label };
  },
};

/**
 * A lane's param from the model's words: volume, pan, mute, distance, send:BUS, a plugin's parameter
 * as TYPE.PARAM (the first of that type), TYPE#2.PARAM (the second), PLUGIN_ID.PARAM, or the lane's
 * own name (fx:ID:PARAM).
 */
function laneParam(project: Project, target: ChannelRef, spec: string): string {
  if (/^send:/i.test(spec)) {
    const name = spec.slice(5).trim();
    const bus = project.buses.find((b) => b.name.toLowerCase() === name.toLowerCase() || b.id === name);
    if (!bus) throw new ToolError(`No bus "${name}": ${project.buses.map((b) => b.name).join(', ') || 'none'}`);
    return `send:${bus.id}`;
  }
  if (['volume', 'pan', 'mute'].includes(spec)) return spec;
  if (/^dynamics$/i.test(spec)) {
    if (!hasDynamics(target.track))
      throw new ToolError(
        target.track
          ? `${target.name} has no dynamics to move: it isn't on the Performance player (track_set "performance": true puts it on, where its pack can)`
          : `${target.name} has no dynamics: they're a Performance track's`,
      );
    return DYNAMICS;
  }
  if (spec === 'distance') {
    if (!target.channel.stage)
      throw new ToolError(`${target.name} isn't on a stage (track_set's "stage" puts it on one)`);
    return spec;
  }
  const inserts = target.channel.inserts;
  const raw = /^fx:([^:]+):([^:]+)$/.exec(spec);
  const dot = spec.lastIndexOf('.');
  if (!raw && dot <= 0)
    throw new ToolError(
      '"param" is volume, pan, mute, distance, dynamics, send:BUS, or a plugin\'s TYPE.PARAM (e.g. reverb.mix, eq#2.hsGain, fx_….mix)',
    );
  const ref = raw ? (raw[1] as string) : spec.slice(0, dot);
  const id = raw ? (raw[2] as string) : spec.slice(dot + 1);
  const plugin = pluginRef(inserts, ref);
  if (!plugin) {
    if (target.track && pluginRef(target.track.midiFx, ref))
      throw new ToolError(`${ref} is a MIDI effect: MIDI effects' settings can't be automated, only audio effects'`);
    throw new ToolError(
      `${target.name} has no ${ref}: add it first (fx add). Its effects: ${inserts.map((p) => pluginLabel(inserts, p)).join(', ') || 'none'}`,
    );
  }
  const def = pluginDef(plugin.type);
  const param =
    def?.params.find((p) => p.id === id) ?? def?.params.find((p) => p.name.toLowerCase() === id.toLowerCase());
  if (def && !param) throw new ToolError(`${def.name} has no "${id}": ${def.params.map((p) => p.id).join(', ')}`);
  if (param?.hidden)
    throw new ToolError(`${def?.name}'s ${param.id} is an exact sound's value: set it with fx, it has no lane`);
  return `fx:${plugin.id}:${param?.id ?? id}`;
}

/**
 * An installed plugin's parameter as a lane: "instrument.NAME" for a track's plugin instrument
 * (inst:INDEX), or "PLUGIN.NAME" for an installed insert (fx:ID:INDEX), the name found among the
 * plugin's own (asked of it); null when the spec isn't one of those.
 */
async function hostedLane(
  ctx: ToolContext,
  project: Project,
  target: ChannelRef,
  spec: string,
): Promise<{ param: string; name: Op | null } | null> {
  const dot = spec.indexOf('.');
  if (dot <= 0) return null;
  const ref = spec.slice(0, dot);
  const name = spec.slice(dot + 1).trim();
  const isInstrument = /^instrument$/i.test(ref);
  const plugin = isInstrument ? null : pluginRef(target.channel.inserts, ref);
  if (!isInstrument && plugin?.type !== 'hosted') return null;
  const h = hostedIn(project, target.id, target.channel.inserts, isInstrument ? 'instrument' : (plugin as Plugin).id);
  const r = await ctx.api.pluginCommand({ key: h.key, op: 'params' });
  const params = (r.result?.params ?? []) as { index: number; name: string }[];
  const found =
    params.find((p) => p.name === name) ??
    params.find((p) => p.name.toLowerCase() === name.toLowerCase()) ??
    (/^\d+$/.test(name) ? params.find((p) => p.index === Number(name)) : undefined);
  if (!found) throw new ToolError(`${h.name} has no parameter "${name}" (fx params lists them)`);
  const index = String(found.index);
  if (isInstrument) {
    const t = project.tracks.find((x) => x.id === target.id);
    const inst = t?.instrument.type === 'plugin' ? t.instrument : null;
    return {
      param: `inst:${index}`,
      name:
        inst && !inst.params?.[index]
          ? {
              op: 'updateTrack',
              track: target.id,
              patch: { instrument: { ...inst, params: { ...inst.params, [index]: found.name } } },
            }
          : null,
    };
  }
  const hp = (plugin as Plugin).hosted;
  return {
    param: `fx:${h.key}:${index}`,
    name:
      hp && !hp.params?.[index]
        ? {
            op: 'updatePlugin',
            target: target.id,
            plugin: h.key,
            patch: { hosted: { ...hp, params: { ...hp.params, [index]: found.name } } },
          }
        : null,
  };
}

/** A lane's param in the model's words, the way back. */
function paramWords(project: Project, channel: Channel, param: string): string {
  if (param.startsWith('send:')) {
    const bus = project.buses.find((b) => b.id === param.slice(5));
    return bus ? `send:${bus.name}` : param;
  }
  const fxParam = /^fx:([^:]+):([^:]+)$/.exec(param);
  if (!fxParam) return param;
  const plugin = channel.inserts.find((p) => p.id === fxParam[1]);
  return plugin ? `${pluginLabel(channel.inserts, plugin)}.${fxParam[2]}` : param;
}

const MODE_WORDS =
  'off (kept, not played), read (played), and touch, latch or write (played as read; a hand on the control records over the lane as the song plays in the studio: touch while held, gliding back when let go; latch on to Stop; write every control from Play to Stop)';

export const automate: Tool = {
  name: 'automate',
  kind: 'change',
  summary: `Automation on a track, a bus or the master ("target"; "master" for the master): how a setting moves through the song. action "list" gives every setting there that can move (with its range, its value now, and its lane if it has one); "show" a lane's points; "set" (the default) writes "points", position=value pairs, e.g. "9=-24 13=-6 17.3=-6 21=-30" (between them the value moves in a line; "smooth" eases it), in place of the lane; "replace" writes them over the lane between the first and the last only, joining what's on either side; "thin" keeps only the points that hold the shape (0.1 dB, half a percent of a knob's travel, steps exact); "clear" removes the lane. "mode" is a lane's: ${MODE_WORDS}; given alone it sets the lane's mode, or every lane's on the target when "param" is left out ("off" and "read" as actions do the same). "param" is volume (dB), pan (-1..1), mute (0/1), distance (0 near … 1 far, for a channel on a stage), dynamics (percent, 0 the softest … 100 the hardest, on a track on the Performance player: how hard it's played, each note on the recording that fits as well as at that level, always eased between points; swells and phrases go here rather than in volume), send:BUS (dB, e.g. send:Reverb), or an audio effect's parameter: TYPE.PARAM for the first of that type (reverb.mix), TYPE#2.PARAM for the second (eq#2.hsGain), or PLUGIN_ID.PARAM; an installed plugin's by its own parameter's name, 0 to 1: instrument.NAME for a track's plugin instrument, PLUGIN.NAME for an installed effect (fx params lists them).`,
  args: [
    { name: 'target', type: 'string', describe: 'A track or bus name (or id), or "master"', required: true },
    {
      name: 'param',
      type: 'string',
      describe: 'volume, pan, mute, distance, dynamics, send:BUS, TYPE.PARAM, TYPE#2.PARAM or fx_ID.PARAM',
    },
    { name: 'points', type: 'string', describe: 'position=value pairs, e.g. "9=-24 13=-6 17=-6"', maxLength: 4000 },
    { name: 'smooth', type: 'boolean', describe: 'Ease between the points instead of straight lines' },
    {
      name: 'thin',
      type: 'boolean',
      describe: "Keep only the points that hold the shape within the setting's tolerance",
    },
    {
      name: 'mode',
      type: 'enum',
      values: ['off', 'read', 'touch', 'latch', 'write'],
      describe: 'The lane\'s mode (alone: every lane on the target when "param" is left out)',
    },
    {
      name: 'action',
      type: 'enum',
      values: ['set', 'replace', 'list', 'show', 'clear', 'off', 'read'],
      describe: 'set (the default) writes the points in place of the lane; replace over their stretch only',
      default: 'set',
    },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const target = channelRef(project, str(args, 'target'));
    const action = str(args, 'action') ?? 'set';
    // (a Performance track's dynamics only where its instrument sustains: they'd move nothing else)
    const moves = !hasDynamics(target.track) || playsDynamics(target.track, await ctx.api.packs());
    const targets = automationTargets(project, target.channel).filter((t) => t.param !== DYNAMICS || moves);
    const lanes = target.track ? trackLanes(target.track) : (target.channel.automation ?? []);
    const given = str(args, 'mode') as AutomationMode | undefined;
    const modeOf = (lane: AutomationLane) => (lane.mode === 'read' ? '' : `, ${lane.mode}`);
    if (action === 'list') {
      const lines = targets.map((t) => {
        const lane = lanes.find((a) => a.param === t.param);
        const { min, max } = laneRange(t);
        const range = t.stepped && min === 0 && max === 1 ? '0/1' : `${min}..${max}${t.unit ? ` ${t.unit}` : ''}`;
        const fxId = /^fx:([^:]+):/.exec(t.param)?.[1];
        return `  ${paramWords(project, target.channel, t.param)} (${t.name}${fxId ? `, ${fxId}` : ''}): ${range}${t.stepped && t.param !== 'mute' ? ', in steps' : ''}, ${t.param === DYNAMICS ? (lane ? 'drawn' : 'each note as hard as its velocity') : `now ${spokenValue(t, t.value)}`}${lane ? `; lane: ${plural(lane.points.length, 'point')}${modeOf(lane)}${lane.curve === 'smooth' ? ', smooth' : ''}` : ''}`;
      });
      // A send's lane is listed only once the send is there: the buses it could send to besides are
      // named, so a channel with no sends yet (a stack's bus) doesn't read as one that can't send
      const sending = new Set(target.channel.sends.map((s) => s.bus));
      const could =
        target.kind === 'master'
          ? []
          : project.buses.filter((b) => !sending.has(b.id) && !feedsBack(project.buses, target.id, b.id));
      if (could.length)
        lines.push(
          `  and sends it doesn't have yet: ${could.map((b) => `send:${b.name}`).join(', ')} (track_set's "sends" adds one; its level can then move here)`,
        );
      return { text: [`${target.name}: what can be automated`, ...lines].join('\n') };
    }
    // a mode alone, for every lane on the target
    const asMode: AutomationMode | undefined =
      action === 'off' || action === 'read' ? action : action === 'set' && !str(args, 'points') ? given : undefined;
    if (asMode && str(args, 'param') === undefined) {
      if (!lanes.length)
        throw new ToolError(
          `${target.name} has no automation lanes yet: a mode goes on its lanes (draw one, or record one in the studio)`,
        );
      const label = `${target.name}: automation ${asMode === 'off' ? 'off' : `to ${automationModeName(asMode)}`}`;
      await change(
        ctx,
        project,
        lanes.map((lane) => ({
          op: 'setAutomation',
          target: target.id,
          param: lane.param,
          points: lane.points,
          mode: asMode,
        })),
        label,
      );
      return { text: `${label} (${plural(lanes.length, 'lane')}).`, progress: label };
    }
    const spec = need(args, 'param');
    // (an installed plugin's parameter by name: its lane is by its place in the plugin's list)
    const hostedAt = await hostedLane(ctx, project, target, spec);
    const param = hostedAt?.param ?? laneParam(project, target, spec);
    if (param === DYNAMICS && !moves)
      throw new ToolError(
        `${target.name}'s instrument doesn't sustain: each note is as hard as its velocity, and dynamics would move nothing`,
      );
    const known = targets.find((t) => t.param === param);
    const name = known?.name ?? spec;
    const lane = lanes.find((a) => a.param === param);
    if (action === 'show') {
      if (!lane) return { text: `${target.name} has no ${name} automation.` };
      return {
        text: `${target.name}: ${name} (${paramWords(project, target.channel, param)}), ${lane.mode}${lane.curve === 'smooth' ? ', smooth' : ''}: ${lane.points
          .map(([t, v]) => `${posText(project, t)}=${spokenValue(known, v)}`)
          .join(' ')}`,
      };
    }
    if (action === 'clear' || asMode) {
      if (!lane) throw new ToolError(`${target.name} has no ${spec} automation`);
      const mode = asMode ?? lane.mode;
      const label = `${target.name}: ${name} automation ${action === 'clear' ? 'removed' : mode === 'off' || mode === 'read' ? mode : `to ${automationModeName(mode)}`}`;
      await change(
        ctx,
        project,
        [{ op: 'setAutomation', target: target.id, param, points: action === 'clear' ? [] : lane.points, mode }],
        label,
      );
      return { text: `${label}.`, progress: label };
    }
    const words = (str(args, 'points') ?? '')
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
    if (!words.length) throw new ToolError('Give the points, e.g. "9=-24 13=-6 17=-6"');
    const typed = words.map((w): [number, number] => {
      const m = /^([\d.]+|t:\d+)=(-?[\d.]+)$/.exec(w);
      if (!m) throw new ToolError(`"${w}": points are position=value, e.g. 9=-12 or 9.3=0.5`);
      return [position(project, m[1] as string), Number(m[2])];
    });
    let given_: [number, number][];
    try {
      given_ = keptPoints(known, typed);
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : String(err));
    }
    const pass =
      bool(args, 'thin') && known
        ? thinPoints(given_, laneTolerance(target.channel, known))
        : given_.slice().sort((a, b) => a[0] - b[0]);
    const points =
      action === 'replace' ? spliceLane(lane, known?.value ?? 0, { points: pass }, known?.stepped ?? false) : pass;
    const smooth = bool(args, 'smooth');
    const curve = smooth === undefined ? undefined : smooth ? 'smooth' : 'linear';
    const first = tickToBarBeat(project.meter, (pass[0] as [number, number])[0]).bar;
    const last = tickToBarBeat(project.meter, (pass[pass.length - 1] as [number, number])[0]).bar;
    // (a lane that records keeps its mode; an off one is turned on, as before)
    const mode: AutomationMode = given ?? (lane && lane.mode !== 'off' ? lane.mode : 'read');
    const thinned = pass.length !== given_.length ? `, thinned from ${given_.length}` : '';
    const label = `${target.name}: ${name} automation, bars ${first}–${last} (${plural(pass.length, 'point')}${thinned}${action === 'replace' ? ', over that stretch' : ''}${curve === 'smooth' ? ', smooth' : ''}${mode === 'read' ? '' : `, ${mode}`})`;
    await change(
      ctx,
      project,
      [
        // (an installed plugin's parameter: named in the song, so its lane is listed with its name)
        ...(hostedAt?.name ? [hostedAt.name] : []),
        { op: 'setAutomation', target: target.id, param, points, mode, ...(curve ? { curve } : {}) },
      ],
      label,
    );
    return { text: `${label}.`, progress: label };
  },
};

export const finishMaster: Tool = {
  name: 'finish_master',
  kind: 'change',
  summary:
    'How bounces and renders are mastered (the live mix plays without it): integrated loudness ("lufs", e.g. -16 for streaming, -14 louder), a true-peak "ceiling" (dBTP, e.g. -1), "glue" compression on the loud parts, a "lowcut" (Hz) and a high-shelf "tilt" at 9 kHz (dB). Values left out keep what\'s set (or the defaults -16, -1, glue on, 28 Hz, 0 dB). {"off": true} removes the finish.',
  args: [
    { name: 'lufs', type: 'number', describe: 'Loudness target in LUFS, e.g. -16', min: -40, max: -5 },
    { name: 'ceiling', type: 'number', describe: 'True-peak ceiling in dBTP, e.g. -1', min: -12, max: 0 },
    { name: 'glue', type: 'boolean', describe: 'Glue compression (about 2 dB at 1.8:1) on the loud parts' },
    { name: 'lowcut', type: 'number', describe: 'Low cut in Hz', min: 10, max: 200 },
    { name: 'tilt', type: 'number', describe: 'High shelf at 9 kHz, in dB', min: -6, max: 6 },
    { name: 'off', type: 'boolean', describe: 'No finish', default: false },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    if (bool(args, 'off')) {
      await change(ctx, project, [{ op: 'setProject', patch: { finish: null } }], 'No finish');
      return { text: 'Bounces and renders are no longer finished.', progress: 'No finish' };
    }
    const was = project.finish;
    const next = {
      lufs: num(args, 'lufs') ?? was?.lufs ?? -16,
      ceiling: num(args, 'ceiling') ?? was?.ceiling ?? -1,
      glue: bool(args, 'glue') ?? was?.glue ?? true,
      lowcut: num(args, 'lowcut') ?? was?.lowcut ?? 28,
      tilt: num(args, 'tilt') ?? was?.tilt ?? 0,
    };
    const label = `Finish: ${next.lufs} LUFS, ceiling ${next.ceiling} dBTP${next.glue ? ', glue' : ''}`;
    await change(ctx, project, [{ op: 'setProject', patch: { finish: next } }], label);
    return { text: `${label}, low cut ${next.lowcut} Hz, tilt ${next.tilt} dB.`, progress: label };
  },
};

export const mixTools: Tool[] = [plugins, fx, automate, finishMaster];
