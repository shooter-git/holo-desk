/**
 * Tracks and what plays them: a new track, a track's settings, a synth's or a kit's own knobs, and
 * the list of what can play (the built-in synths and the installed packs' instruments).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  asTrackColor,
  type Bus,
  busPath,
  type Channel,
  type ChannelPatch,
  COMMENT_MAX,
  canPerform,
  chosenInstrument,
  FM6_SOUNDS,
  frozenState,
  type Instrument,
  joinColorOps,
  type KitPad,
  kitPadKnobs,
  macroValues,
  newTrack,
  newTrackColor,
  type Op,
  onPerformance,
  type PackSound,
  PRISM_MACRO_IDS,
  PRISM_SOUNDS,
  type Project,
  packLookup,
  padLines,
  performanceSwitch,
  prismKey,
  type Stage,
  SYNTH_FAMILIES,
  SYNTH_MACROS,
  SYNTH_NOTES,
  SYNTH_PRESETS,
  samplerKnobs,
  samplerKnobValue,
  shownBuses,
  soundInstrument,
  soundTrack,
  synthParam,
  TRACK_ICONS,
  type TrackPatch,
} from '@holo/session';
import type { JobApi, PackSummary } from '../api.ts';
import type { Args } from '../args.ts';
import { duplicateTracks } from '../edits/copy.ts';
import { type Preset, presetByName, yourSoundTrack } from '../edits/presets.ts';
import {
  bool,
  change,
  knobValues,
  need,
  num,
  obj,
  packHints,
  plural,
  str,
  type Tool,
  type ToolContext,
  ToolError,
  type ToolResult,
  trackRef,
} from './common.ts';
import { freezeTracks, unfreezeTracks } from './freeze.ts';
import { asInstrument, installedLines, installedRef, isInstalledRef } from './installed.ts';
import { SAMPLER_INSTRUMENT, SAMPLER_SETTINGS, sampleInstrumentRef, samplerSet } from './sampler.ts';
import { joinOps, leaveOps, stackRef } from './stacks.ts';

/**
 * An instrument as the model names it: "synth:Warm Pad" or a preset's bare name, or "pack/name" for
 * an installed pack's instrument. A pack that isn't installed is refused here, with what to do.
 */
export async function instrumentRef(api: JobApi, spec: string): Promise<Instrument> {
  const text = spec.trim();
  // an installed plugin (a real one, on a computer an open studio reaches), played by HO[LO] Engine there
  if (isInstalledRef(text)) return asInstrument(await installedRef(api, text, 'instrument'));
  // a Sampler: one of the song's own recordings (or an audio region's stretch of one), from the keys
  const own = /^sample:\s*(.+)$/i.exec(text);
  if (own) return sampleInstrumentRef(await api.song(), (own[1] as string).replace(/^"(.*)"$/, '$1'));
  const bare = text.replace(/^synth:\s*/i, '').replace(/^"(.*)"$/, '$1');
  const preset = SYNTH_PRESETS.find((p) => p.toLowerCase() === bare.toLowerCase());
  if (preset) return { type: 'synth', preset };
  if (/^synth:/i.test(text))
    throw new ToolError(`No built-in synth "${bare}": the instruments tool lists them (e.g. synth:Soft Keys)`);
  const [pack, name, extra] = text.split('/');
  if (!pack || !name || extra !== undefined)
    throw new ToolError(
      `"${text}" isn't an instrument: use a built-in synth ("synth:Warm Pad"), an installed pack's "pack/name" (the instruments tool lists both), or "sample:RECORDING" for one of the song's recordings played from the keys`,
    );
  const packs = await api.packs();
  const found = packs.find((p) => p.id === pack);
  if (!found)
    throw new ToolError(
      `The pack "${pack}" isn't installed. Installed: ${packs.map((p) => p.id).join(', ') || 'none'}. To install one, ask_permission {kind: "install-pack"}.`,
    );
  const inst =
    found.instruments.find((i) => i.name === name) ??
    found.instruments.find((i) => i.name.toLowerCase() === name.toLowerCase());
  if (!inst)
    throw new ToolError(`${pack} has no instrument "${name}": ${found.instruments.map((i) => i.name).join(', ')}`);
  return { type: 'sampler', pack, name: inst.name };
}

/** A palette's ready-made sound by "pack/Sound name". */
function soundRef(packs: PackSummary[], spec: string): PackSound {
  const at = spec.indexOf('/');
  const pack = packs.find((p) => p.id === spec.slice(0, at));
  const name = spec.slice(at + 1).toLowerCase();
  const sound = pack?.sounds?.find((s) => s.name.toLowerCase() === name);
  if (!pack || !sound)
    throw new ToolError(`No sound "${spec}": the packs tool lists each palette's sounds as pack/Sound name`);
  return sound as unknown as PackSound;
}

const describeInstrument = (i: Instrument): string =>
  i.type === 'synth'
    ? `synth:${i.preset}`
    : i.type === 'sampler' || i.type === 'performance'
      ? `${i.pack}/${i.name}${i.type === 'performance' ? ' (on the Performance player)' : ''}`
      : i.type === 'sample'
        ? 'a Sampler'
        : i.type === 'plugin'
          ? `plugin:${i.plugin.name} (installed, on ${i.hostName || 'another computer'})`
          : i.type;

/** An instrument as a track takes it, on the Performance player where it starts there or `on` says so; refused where it can't be. */
async function onPlayer(api: JobApi, next: Instrument, current: Instrument | null, on?: boolean): Promise<Instrument> {
  if (next.type !== 'sampler' && next.type !== 'performance') {
    if (on)
      throw new ToolError(`Only a pack's instrument has a Performance player: ${describeInstrument(next)} has none`);
    return next;
  }
  const packs = await api.packs();
  if (on && !canPerform(next, packs))
    throw new ToolError(`${next.pack}/${next.name} has no Performance data in its pack: it plays a note at a time`);
  return chosenInstrument(next, current, packs, on);
}

/** track_add's copy_of: a track duplicated, as the studio's Duplicate makes it (edits/copy.ts). */
async function duplicateTool(ctx: ToolContext, project: Project, args: Args): Promise<ToolResult> {
  const others = ['instrument', 'sound', 'volume', 'pan', 'stack'].filter(
    (k) => args[k] !== undefined && !(k === 'instrument' && args[k] === 'synth:Soft Keys'),
  );
  if (others.length)
    throw new ToolError(
      `A copy has its original's ${others.join(', ')}: change ${others.length === 1 ? 'it' : 'them'} with track_set after`,
    );
  const from = trackRef(project, str(args, 'copy_of'));
  const parts = args.with_parts !== false;
  let copy: ReturnType<typeof duplicateTracks>;
  try {
    copy = duplicateTracks(project, [from.id], { parts });
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err));
  }
  const wanted = str(args, 'name')?.trim();
  const added = copy.ops.find((o) => o.op === 'addTrack');
  if (wanted && added?.op === 'addTrack') added.track.name = wanted;
  const name = added?.op === 'addTrack' ? added.track.name : (copy.made[0]?.name ?? '');
  const label = `Duplicated ${from.name} as ${name}${parts ? '' : ' (without its parts)'}`;
  await change(ctx, project, copy.ops, label);
  const what = parts ? `${plural(from.regions.length, 'region')} with it` : 'its sound alone, its lanes empty';
  return {
    text: `${label}: right under it, the same instrument, effects, sends and settings, ${what}.${copy.notes.length ? ` ${copy.notes.join('; ')}.` : ''}`,
    progress: label,
  };
}

export const trackAdd: Tool = {
  name: 'track_add',
  kind: 'change',
  summary: `Add an instrument track. "instrument" is a built-in synth ("synth:Soft Keys", "synth:Warm Pad", "synth:Fat Mono") or an installed pack's instrument ("vsco2/violins_pizz") or an installed plugin instrument on a computer an open studio reaches ("plugin:NAME", or "plugin:NAME@COMPUTER"; it starts on its own default sound: fx "params" and "window" choose one); ${SAMPLER_INSTRUMENT}; "sound" is instead a palette's ready-made sound ("pack/Sound name", with its effects, room and level). The instruments and packs tools list them. A new track sends a little to the song's first reverb bus. Bowed strings start on the Performance player ("performance"), so their lines are phrased. "stack" puts it in a track stack (and, when the stack has a bus, plays it through that bus: the reply says so). Example: {"name": "Counter-melody", "instrument": "synth:Soft Keys"}.`,
  args: [
    {
      name: 'name',
      type: 'string',
      describe: 'The track\'s name (with copy_of: the copy\'s, else the next free number, "Violins 2")',
      maxLength: 60,
    },
    {
      name: 'copy_of',
      type: 'string',
      describe:
        'Duplicate this track (name or id) instead: the same instrument, effects, sends and settings, right under it',
      maxLength: 80,
    },
    {
      name: 'with_parts',
      type: 'boolean',
      describe: 'With copy_of: its regions too (true, the default), or its sound alone with empty lanes',
    },
    {
      name: 'instrument',
      type: 'string',
      describe: 'synth:PRESET, pack/name, plugin:NAME (installed) or sample:RECORDING',
      default: 'synth:Soft Keys',
    },
    {
      name: 'sound',
      type: 'string',
      describe:
        'A palette\'s sound, pack/Sound name, or one of the user\'s own, "Your sounds/NAME" (instead of instrument)',
    },
    {
      name: 'performance',
      type: 'boolean',
      describe:
        'The Performance player: notes joined into phrases, as players do (bowed strings start on it; others that can be, off it)',
    },
    { name: 'volume', type: 'number', describe: 'Fader in dB (0 is unity)', min: -60, max: 12 },
    { name: 'pan', type: 'number', describe: '-1 (left) to 1 (right)', min: -1, max: 1 },
    { name: 'stack', type: 'string', describe: 'A track stack to put it in, by name or id', maxLength: 80 },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    if (str(args, 'copy_of')?.trim()) return duplicateTool(ctx, project, args);
    const name = need(args, 'name');
    const into = str(args, 'stack')?.trim() ? stackRef(project, str(args, 'stack')) : null;
    let ops: Op[];
    let what: string;
    const soundSpec = str(args, 'sound');
    const yourSound = soundSpec?.match(/^your sounds\s*\/\s*(.+)$/i)?.[1]?.trim();
    if (yourSound) {
      // one of the user's own sounds (a track or an instrument they saved), as a palette's sound is added
      const presets = await ctx.api.presets();
      const found = presetByName(presets, ['track', 'sound'], yourSound);
      if (!found) {
        const own = presets.filter((x) => x.kind === 'track' || x.kind === 'sound').map((x) => x.name);
        throw new ToolError(`You have no sound "${yourSound}"${own.length ? `: ${own.join(', ')}` : ''}`);
      }
      let made: ReturnType<typeof yourSoundTrack>;
      try {
        made = yourSoundTrack(project, found, { name });
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      ops = made.ops;
      what = `your sound ${found.name}`;
    } else if (soundSpec) {
      const packs = await ctx.api.packs();
      const sound = soundRef(packs, soundSpec);
      const instrument = soundInstrument(sound);
      const color = newTrackColor(project.tracks, { kind: 'instrument', instrument, name }, packLookup(packs));
      let made: ReturnType<typeof soundTrack>;
      try {
        made = soundTrack(project, sound, { color });
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
      made.track.name = name;
      ops = made.ops;
      what = `the sound ${soundSpec}`;
    } else {
      const instrument = await onPlayer(
        ctx.api,
        await instrumentRef(ctx.api, str(args, 'instrument') ?? 'synth:Soft Keys'),
        null,
        bool(args, 'performance'),
      );
      const color = newTrackColor(
        project.tracks,
        { kind: 'instrument', instrument, name },
        await packHints(ctx.api, instrument),
      );
      const track = newTrack(name, instrument, color);
      const reverb = project.buses[0];
      if (reverb) track.channel.sends.push({ bus: reverb.id, level: -18, pre: false });
      ops = [{ op: 'addTrack', track }];
      what = describeInstrument(instrument);
    }
    const added = ops.find((o) => o.op === 'addTrack');
    if (added?.op === 'addTrack') {
      const v = num(args, 'volume');
      const p = num(args, 'pan');
      if (v !== undefined) added.track.channel.volume = v;
      if (p !== undefined) added.track.channel.pan = p;
      if (into) {
        // in the stack, after its tracks; through its bus, when it has one (said in the reply)
        added.track.stack = into.id;
        if (into.bus) added.track.channel.output = into.bus;
        // (a shade of the stack's colour, where it has one)
        const shaded = joinColorOps(
          { tracks: [...project.tracks, added.track], stacks: project.stacks ?? [] },
          into.id,
          added.track.id,
        )[0];
        if (shaded?.op === 'updateTrack' && shaded.patch.color) added.track.color = shaded.patch.color;
      }
    }
    const same = project.tracks.some((t) => t.name.toLowerCase() === name.toLowerCase());
    const label = `New track ${name} (${what})${into ? `, in the stack "${into.name}"` : ''}`;
    await change(ctx, project, ops, label);
    const through = into?.bus
      ? ` It plays through the stack's bus, ${project.buses.find((b) => b.id === into.bus)?.name ?? into.bus}.`
      : '';
    return {
      text: `${label}.${through}${same ? ` Another track is also called "${name}": refer to this one by its id from song_show.` : ''}`,
      progress: label,
    };
  },
};

export const trackSet: Tool = {
  name: 'track_set',
  kind: 'change',
  summary:
    'Change a track: its name, its icon ("auto": the one its instrument suggests) and color (#rrggbb), fader (volume in dB, 0 is unity), pan (-1 left … 1 right), mute, solo, record arm, instrument ("synth:PRESET", "pack/name" or "sample:RECORDING"), whether it\'s on the Performance player ("performance": a pack\'s strings, and other instruments its pack measured for it, played as phrases: each note runs into the next where they touch, long ones are re-bowed, and each is on the recording that fits how hard it\'s played, which automate\'s "dynamics" moves; off it, notes are played one at a time, like keys, and slurs aren\'t heard. Articulations are another thing, which stroke is played, and work on both), its place in the track list (1 is the top), its sends to buses ([{"bus": "Reverb", "level": -12}], in dB; -144 or less is off; "pre": true takes a send before the fader, pan and mute, false after them, as a new one is), its output ("Stereo Out" or a bus), the track stack it\'s in ("stack": a stack\'s name, or "none" to take it out; into a stack with a bus it plays through that bus, and out of one back to Stereo Out, which the reply says), or whether it\'s inactive (switched off: kept and still editable, but not played, loaded or recorded, which frees its CPU and memory; it\'s disarmed too). "comment" replaces its comments: plain words people keep with it (the microphone, the room, the take), never heard; song_show shows them, and "" clears them. "freeze": true renders it on the host, through its instrument and effects, and it plays that render (light to play, as on a phone; its fader, pan, sends and mute stay live): editing a frozen track plays it live again, out of date, until it\'s frozen again, so freeze again once you\'re done editing, not between edits; "freeze": false plays it live. Where it takes Console Warmth (song_set "warmth"): "warmth" "after" its plugins (every track does unless it says otherwise), "before" them, or "off". Its "stage" (the mixer\'s Stage slot: a near and a far seat, each sending to its own rooms, and a distance between them that automate\'s "distance" can move): {"distance": 0–1, "near"/"far": {"depth": 0–1, "sends": [{"bus", "level" -60…6 dB, or "off"}]}}, put on one if it wasn\'t; {"off": true} takes it off; song_show lists the stages. A bus (a reverb\'s, a stack\'s) is set the same way, by its name: its fader, pan, mute, sends, output, warmth (a bus takes none unless it says so), stage, name and color. A bus can\'t send or play into one that plays back into it. Example: {"track": "Strings", "volume": -4, "pan": -0.3}.',
  args: [
    {
      name: 'track',
      type: 'string',
      describe: 'The track: its name (or the start of it) or id; or a bus, by its name or id',
      required: true,
    },
    { name: 'name', type: 'string', describe: 'A new name', maxLength: 60 },
    { name: 'icon', type: 'enum', values: ['auto', ...TRACK_ICONS], describe: 'Its icon in the track list' },
    { name: 'color', type: 'string', describe: 'Its color, as #rrggbb', maxLength: 9 },
    { name: 'volume', type: 'number', describe: 'Fader in dB', min: -144, max: 12 },
    { name: 'pan', type: 'number', describe: '-1 (left) to 1 (right)', min: -1, max: 1 },
    { name: 'mute', type: 'boolean', describe: 'Mute it' },
    { name: 'solo', type: 'boolean', describe: 'Solo it' },
    { name: 'armed', type: 'boolean', describe: 'Arm it to record live MIDI' },
    {
      name: 'instrument',
      type: 'string',
      describe: 'synth:PRESET, pack/name, plugin:NAME (installed) or sample:RECORDING',
    },
    {
      name: 'performance',
      type: 'boolean',
      describe:
        'true puts it on the Performance player (its notes, articulations and settings stay), false takes it off',
    },
    {
      name: 'index',
      type: 'integer',
      describe: "Its place in the track list, 1 at the top (a bus's: in the mixer's buses)",
      min: 1,
    },
    // (a list, not an object keyed by bus name: a bus is often named in two words, and a model whose
    // harness can't send an argument's key with a space in it has its whole reply refused, see
    // docs/agent-harnesses.md, "A refused conversation")
    {
      name: 'sends',
      type: 'array',
      items: 'object',
      pairs: ['bus', 'level'],
      describe:
        'Send levels, each a bus (its name) and a level in dB, e.g. [{"bus": "Reverb", "level": -12}]; "pre": true before the fader',
      maxLength: 32,
    },
    { name: 'output', type: 'string', describe: 'Where it plays: "Stereo Out" or a bus', maxLength: 80 },
    {
      name: 'warmth',
      type: 'enum',
      values: ['after', 'before', 'off'],
      describe: 'Where it takes Console Warmth: after its plugins, before them, or not at all',
    },
    {
      name: 'stage',
      type: 'object',
      describe:
        'Its stage: {"distance": 0.4, "near": {"depth": 0.1, "sends": [{"bus": "Room", "level": -10}]}, "far": {"depth": 0.8}}; {"off": true} takes it off',
    },
    {
      name: 'inactive',
      type: 'boolean',
      describe: 'true switches it off (kept, not heard or loaded); false turns it on again',
    },
    {
      name: 'stack',
      type: 'string',
      describe: 'A track stack to put it in, by name or id; "none" takes it out',
      maxLength: 80,
    },
    {
      name: 'freeze',
      type: 'boolean',
      describe: 'true freezes it (rendered on the host; frozen again when out of date), false unfreezes it',
    },
    { name: 'comment', type: 'string', describe: 'Its comments, all of them; "" clears them', maxLength: COMMENT_MAX },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const bus = busNamed(project, str(args, 'track'));
    if (bus) return setBus(ctx, project, bus, args);
    const ref = str(args, 'track')?.trim() ?? '';
    if (/^(stereo out|master)$/i.test(ref) && !project.tracks.some((t) => t.name.toLowerCase() === ref.toLowerCase()))
      throw new ToolError(
        'Stereo Out isn\'t a track: song_set "warmth_stereo_out" says where it takes Console Warmth, and fx (target "master") changes its plugins',
      );
    const track = trackRef(project, str(args, 'track'));
    const freeze = bool(args, 'freeze');
    const ops: Op[] = [];
    const done: string[] = [];
    const ch = channelPatch(project, track.id, track.channel, args, done);
    if (Object.keys(ch).length) ops.push({ op: 'updateChannel', target: track.id, patch: ch });
    const tp: TrackPatch = {};
    const name = str(args, 'name')?.trim();
    if (name) {
      tp.name = name;
      done.push(`renamed ${name}`);
    }
    const icon = str(args, 'icon');
    if (icon) {
      // ("" takes a chosen icon off: the track shows its instrument's again)
      tp.icon = icon === 'auto' ? '' : icon;
      done.push(icon === 'auto' ? "its instrument's icon" : `icon ${icon}`);
    }
    const colorText = str(args, 'color')?.trim();
    if (colorText) {
      const color = asTrackColor(colorText);
      if (!color) throw new ToolError('A color is #rrggbb, e.g. "#5cb8ff"');
      tp.color = color;
      done.push(`color ${color}`);
    }
    const armed = bool(args, 'armed');
    const inactive = bool(args, 'inactive');
    if (armed && (inactive ?? track.inactive))
      throw new ToolError(`${track.name} is inactive: it records nothing (turn it on with "inactive": false)`);
    if (armed && freeze !== false && frozenState(project, track.id) === 'fresh')
      throw new ToolError(
        `${track.name} is frozen: it plays its render and records nothing (unfreeze it with "freeze": false)`,
      );
    if (armed !== undefined) {
      tp.armed = armed;
      done.push(armed ? 'armed' : 'disarmed');
    }
    if (inactive !== undefined && inactive !== !!track.inactive) {
      tp.inactive = inactive;
      done.push(inactive ? 'made inactive' : 'made active');
      if (inactive) {
        tp.armed = false;
        if (track.audioInput?.monitor) tp.audioInput = { ...track.audioInput, monitor: false };
      }
    }
    const comment = str(args, 'comment')?.replace(/\s+$/, '');
    if (comment !== undefined && comment.trim() !== (track.comment ?? '').trim()) {
      tp.comment = comment;
      done.push(comment.trim() ? 'comments set' : 'comments cleared');
    }
    const spec = str(args, 'instrument');
    const performance = bool(args, 'performance');
    if (spec) {
      if (track.kind === 'audio') throw new ToolError(`${track.name} is an audio track: it has no instrument`);
      tp.instrument = await onPlayer(ctx.api, await instrumentRef(ctx.api, spec), track.instrument, performance);
      done.push(`instrument ${describeInstrument(tp.instrument)}`);
    } else if (performance !== undefined) {
      if (performance === onPerformance(track))
        throw new ToolError(`${track.name} is ${performance ? 'on' : 'off'} the Performance player already`);
      const change = performanceSwitch(track, performance, await ctx.api.packs());
      if ('reason' in change) throw new ToolError(change.reason);
      Object.assign(tp, change.patch);
      done.push(performance ? 'on the Performance player' : 'off the Performance player');
    }
    if (Object.keys(tp).length) ops.push({ op: 'updateTrack', track: track.id, patch: tp });
    const stackText = str(args, 'stack')?.trim();
    if (stackText) {
      const was = project.stacks?.find((s) => s.id === track.stack);
      if (/^(none|out|off)$/i.test(stackText)) {
        if (!was) throw new ToolError(`${track.name} isn't in a stack`);
        const step = leaveOps(project, was, track, true);
        ops.push(...step.ops);
        done.push(`out of the stack "${was.name}"${step.routed ? ' (now to Stereo Out)' : ''}`);
      } else {
        const into = stackRef(project, stackText);
        if (was?.id === into.id) throw new ToolError(`${track.name} is in "${into.name}" already`);
        const step = joinOps(project, into, track, true);
        ops.push(...step.ops);
        const bus = project.buses.find((b) => b.id === into.bus)?.name ?? into.bus;
        done.push(`into the stack "${into.name}"${step.routed ? ` (now through its bus, ${bus})` : ''}`);
      }
    }
    const index = num(args, 'index');
    if (index !== undefined) {
      ops.push({ op: 'moveTrack', track: track.id, index: Math.min(project.tracks.length, index) - 1 });
      done.push(`moved to place ${index}`);
    }
    if (!ops.length && freeze === undefined)
      throw new ToolError(
        inactive !== undefined
          ? `${track.name} is ${track.inactive ? 'inactive' : 'active'} already`
          : comment !== undefined
            ? `${track.name} has ${comment.trim() ? 'those comments' : 'no comments'} already`
            : 'Say what to change: name, icon, color, volume, pan, mute, solo, armed, instrument, performance, index, sends, output, warmth, stage, stack, inactive, freeze or comment',
      );
    const label = `${track.name}: ${done.join(', ')}`;
    const lines: string[] = [];
    if (ops.length) {
      await change(ctx, project, ops, label);
      lines.push(`${label}.`);
    }
    // (frozen after the rest: what it renders is the track as changed)
    if (freeze !== undefined) {
      const now = ops.length ? await ctx.api.song() : project;
      const t = trackRef(now, track.id);
      lines.push(freeze ? await freezeTracks(ctx, now, [t]) : await unfreezeTracks(ctx, now, [t]));
    }
    return {
      text: lines.join('\n'),
      progress: ops.length ? label : `${track.name}: ${freeze ? 'frozen' : 'unfrozen'}`,
    };
  },
};

/** What `track_set` changes on a bus; the rest of its arguments are a track's. */
const BUS_ARGS = new Set([
  'track',
  'volume',
  'pan',
  'mute',
  'sends',
  'output',
  'warmth',
  'stage',
  'name',
  'color',
  'index',
]);

/** The bus `track_set` names: by its id or whole name, when no track has that id or name. */
function busNamed(project: Project, ref: string | undefined): Bus | undefined {
  const text = ref?.trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();
  if (project.tracks.some((t) => t.id === text || t.name.toLowerCase() === lower)) return undefined;
  return project.buses.find((b) => b.id === text || b.name.toLowerCase() === lower);
}

/** A bus by its id or name, or the reason there's none. */
function busRef(project: Project, text: string): Bus {
  const lower = text.toLowerCase();
  const bus = project.buses.find((b) => b.id === text || b.name.toLowerCase() === lower);
  if (!bus) throw new ToolError(`No bus "${text}": ${project.buses.map((b) => `"${b.name}"`).join(', ') || 'none'}`);
  return bus;
}

/** Why `from` can't play into `to`, when it would play back into itself; null when it can. */
function loopFrom(project: Project, from: string, name: string, to: Bus): string | null {
  if (to.id === from) return `${name} can't play into itself`;
  const back = busPath(project.buses, to.id, from);
  if (!back) return null;
  const names = [name, ...back.map((id) => project.buses.find((b) => b.id === id)?.name ?? id)];
  return `${to.name} plays back into ${name} (${names.join(' → ')}): a bus can't play into one that plays back into it`;
}

/** A channel's fader, pan, mute, solo, sends and output from `track_set`'s arguments, what it did said in `done`. */
function channelPatch(project: Project, id: string, channel: Channel, args: Args, done: string[]): ChannelPatch {
  const name = project.tracks.find((t) => t.id === id)?.name ?? project.buses.find((b) => b.id === id)?.name ?? id;
  const ch: ChannelPatch = {};
  const volume = num(args, 'volume');
  const pan = num(args, 'pan');
  const mute = bool(args, 'mute');
  const solo = bool(args, 'solo');
  if (volume !== undefined) {
    ch.volume = volume;
    done.push(`volume ${volume} dB`);
  }
  if (pan !== undefined) {
    ch.pan = pan;
    done.push(`pan ${pan}`);
  }
  if (mute !== undefined) {
    ch.mute = mute;
    done.push(mute ? 'muted' : 'unmuted');
  }
  if (solo !== undefined) {
    ch.solo = solo;
    done.push(solo ? 'solo' : 'solo off');
  }
  const warmth = str(args, 'warmth');
  if (warmth !== undefined) {
    if (warmth !== 'after' && warmth !== 'before' && warmth !== 'off')
      throw new ToolError('"warmth" is "after" (its plugins), "before" (them) or "off"');
    ch.warmth = warmth;
    done.push(warmth === 'off' ? 'no Console Warmth' : `Console Warmth ${warmth} its plugins`);
  }
  const sends = Array.isArray(args.sends) ? (args.sends as Record<string, unknown>[]) : null;
  if (sends?.length) {
    const next = channel.sends.slice();
    for (const send of sends) {
      const busName = typeof send.bus === 'string' ? send.bus.trim() : '';
      const level = send.level;
      if (!busName || level === undefined)
        throw new ToolError('Each send is a bus and a level: {"bus": "Reverb", "level": -12}');
      const bus = busRef(project, busName);
      const db = Number(level);
      if (!Number.isFinite(db) || db > 12) throw new ToolError(`A send level is dB, at most 12 (got ${level})`);
      const pre = send.pre === 'true' ? true : send.pre === 'false' ? false : send.pre;
      if (pre !== undefined && typeof pre !== 'boolean')
        throw new ToolError(`A send's "pre" is true (before the fader, pan and mute) or false (after them)`);
      const loop = loopFrom(project, id, name, bus);
      if (loop) throw new ToolError(loop);
      const i = next.findIndex((s) => s.bus === bus.id);
      const was = next[i];
      if (was) next[i] = { ...was, level: db, ...(pre === undefined ? {} : { pre }) };
      else next.push({ bus: bus.id, level: db, pre: pre ?? false });
      const now = (pre ?? was?.pre) ? ' pre-fader' : '';
      done.push(`send to ${bus.name} ${db} dB${now}`);
    }
    ch.sends = next;
  }
  const output = str(args, 'output')?.trim();
  if (output) {
    if (/^(stereo out|master|main)$/i.test(output)) {
      if (channel.output !== 'master') {
        ch.output = 'master';
        done.push('to Stereo Out');
      }
    } else {
      const bus = busRef(project, output);
      const loop = loopFrom(project, id, name, bus);
      if (loop) throw new ToolError(loop);
      if (channel.output !== bus.id) {
        ch.output = bus.id;
        done.push(`to ${bus.name}`);
      }
    }
  }
  const stage = obj(args, 'stage');
  if (stage) ch.stage = stagePatch(project, id, name, channel.stage, stage, done);
  return ch;
}

/** A new stage, as the mixer's Stage slot makes one: at the near seat, close (a little room) and far back (the hall). */
const NEW_STAGE: Stage = { distance: 0, near: { depth: 0.12, sends: [] }, far: { depth: 0.85, sends: [] } };

/** A number from the model in [min, max], or the reason it isn't. */
function inRange(raw: unknown, min: number, max: number, what: string): number {
  const v = typeof raw === 'string' && /^\s*-?[\d.]+\s*$/.test(raw) ? Number(raw) : raw;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
    throw new ToolError(`${what} goes from ${min} to ${max} (got ${String(raw)})`);
  return v;
}

/**
 * A channel's stage from `track_set`'s "stage", as the mixer's Stage slot and its window set it:
 * {"off": true} takes it off; otherwise it's put on one (if it wasn't) and its distance, each seat's
 * depth and each seat's rooms (sends to buses, upserted; "off" takes one away) change as given.
 */
function stagePatch(
  project: Project,
  id: string,
  name: string,
  now: Stage | undefined,
  given: Record<string, unknown>,
  done: string[],
): Stage | null {
  const unknown = Object.keys(given).filter((k) => !['off', 'distance', 'near', 'far'].includes(k));
  if (unknown.length)
    throw new ToolError(
      `A stage has "distance", "near" and "far" ({"off": true} takes it off), not ${unknown.map((k) => `"${k}"`).join(', ')}`,
    );
  if (given.off === true || given.off === 'true') {
    if (!now) throw new ToolError(`${name} isn't on a stage`);
    done.push('off its stage');
    return null;
  }
  if (!now) done.push('on a stage');
  const next: Stage = structuredClone(now ?? NEW_STAGE);
  if (given.distance !== undefined) {
    next.distance =
      Math.round(inRange(given.distance, 0, 1, '"distance" (0 the near seat, 1 the far one)') * 1000) / 1000;
    done.push(`distance ${Math.round(next.distance * 100)}%`);
  }
  for (const which of ['near', 'far'] as const) {
    const raw = given[which];
    if (raw === undefined) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new ToolError(`"${which}" is a seat: {"depth": 0.3, "sends": [{"bus": "Room", "level": -10}]}`);
    const seat = raw as Record<string, unknown>;
    const extra = Object.keys(seat).filter((k) => k !== 'depth' && k !== 'sends');
    if (extra.length)
      throw new ToolError(`A seat has "depth" and "sends", not ${extra.map((k) => `"${k}"`).join(', ')}`);
    const put = next[which];
    if (seat.depth !== undefined) {
      put.depth =
        Math.round(inRange(seat.depth, 0, 1, `The ${which} seat's "depth" (0 close, 1 far back)`) * 1000) / 1000;
      done.push(`${which} seat ${Math.round(put.depth * 100)}% back`);
    }
    if (seat.sends !== undefined) {
      if (!Array.isArray(seat.sends))
        throw new ToolError(`A seat's "sends" are a list: [{"bus": "Room", "level": -10}]`);
      for (const send of seat.sends as Record<string, unknown>[]) {
        const busName = typeof send?.bus === 'string' ? send.bus.trim() : '';
        if (!busName || send.level === undefined)
          throw new ToolError('Each of a seat\'s sends is a bus and a level: {"bus": "Room", "level": -10}');
        const bus = busRef(project, busName);
        const loop = loopFrom(project, id, name, bus);
        if (loop) throw new ToolError(loop);
        if (send.level === 'off' || (typeof send.level === 'number' && send.level <= -144)) {
          put.sends = put.sends.filter((x) => x.bus !== bus.id);
          done.push(`no ${which}-seat send to ${bus.name}`);
          continue;
        }
        const level = Math.round(inRange(send.level, -60, 6, `A seat's send level ("off" takes it away)`) * 10) / 10;
        const i = put.sends.findIndex((x) => x.bus === bus.id);
        if (i >= 0) put.sends[i] = { bus: bus.id, level };
        else put.sends.push({ bus: bus.id, level });
        done.push(`${which}-seat send to ${bus.name} ${level} dB`);
      }
    }
  }
  return next;
}

/** `track_set` on a bus: its fader, pan, mute, sends and output, and its own name and color. */
async function setBus(ctx: ToolContext, project: Project, bus: Bus, args: Args): Promise<ToolResult> {
  const others = Object.keys(args).filter((k) => args[k] !== undefined && !BUS_ARGS.has(k));
  if (others.length)
    throw new ToolError(
      `${bus.name} is a bus: track_set changes a bus's volume, pan, mute, sends, output, warmth, stage, name, color and index (its place in the mixer), not ${others.map((k) => `"${k}"`).join(', ')}`,
    );
  const done: string[] = [];
  const ops: Op[] = [];
  const ch = channelPatch(project, bus.id, bus.channel, args, done);
  if (Object.keys(ch).length) ops.push({ op: 'updateChannel', target: bus.id, patch: ch });
  const patch: { name?: string; color?: string } = {};
  const name = str(args, 'name')?.trim();
  if (name && name !== bus.name) {
    patch.name = name;
    done.push(`renamed ${name}`);
  }
  const colorText = str(args, 'color')?.trim();
  if (colorText) {
    const color = asTrackColor(colorText);
    if (!color) throw new ToolError('A color is #rrggbb, e.g. "#5cb8ff"');
    patch.color = color;
    done.push(`color ${color}`);
  }
  if (Object.keys(patch).length) ops.push({ op: 'updateBus', bus: bus.id, patch });
  // its place among the buses as the mixer shows them (only where it's shown: nothing heard changes)
  const index = num(args, 'index');
  if (index !== undefined) {
    const shown = shownBuses(project);
    const place = Math.max(1, Math.min(shown.length, Math.round(index)));
    if (shown[place - 1]?.id !== bus.id) {
      ops.push({ op: 'moveBus', bus: bus.id, index: place - 1 });
      done.push(`moved to place ${place} of the buses`);
    } else if (!ops.length) throw new ToolError(`${bus.name} is the bus at place ${place} already`);
  }
  if (!ops.length)
    throw new ToolError(
      `Say what to change on the bus ${bus.name}: volume, pan, mute, sends, output, warmth, stage, name, color or index`,
    );
  const label = `${bus.name}: ${done.join(', ')}`;
  await change(ctx, project, ops, label);
  return { text: `${label}.`, progress: label };
}

function knobLines(
  defs: { id: string; name: string; min: number; max: number; unit?: string; options?: string[] }[],
  value: (id: string) => number,
): string[] {
  return defs.map((d) => {
    const range = d.options
      ? d.options.map((o, i) => `${i}=${o}`).join(' ')
      : `${d.min}..${d.max}${d.unit ? ` ${d.unit}` : ''}`;
    return `  ${d.id}: ${Math.round(value(d.id) * 1000) / 1000} (${range}) ${d.name}`;
  });
}

/** The synths whose sounds are whole patches, and the file whose opening comment is each one's patch format. */
const PATCH_FORMATS = { fm6: '../../../session/src/fm6.ts', prism: '../../../session/src/prism.ts' } as const;

/** Which whole-patch synth a preset is a sound of, if any. */
const patchKind = (preset: string): keyof typeof PATCH_FORMATS | null =>
  FM6_SOUNDS.includes(preset) ? 'fm6' : PRISM_SOUNDS.includes(preset) ? 'prism' : null;

/** A whole-patch synth's keys, as its format is written down: the comment its session file opens with. */
function patchGuide(kind: keyof typeof PATCH_FORMATS): string {
  try {
    const source = readFileSync(fileURLToPath(new URL(PATCH_FORMATS[kind], import.meta.url)), 'utf8');
    const end = source.indexOf('*/');
    return source
      .slice(0, end)
      .split('\n')
      .map((line) => line.replace(/^\/\*\*?/, '').replace(/^ \* ?/, ''))
      .join('\n')
      .trim();
  } catch {
    return "Its patch format is written at the top of packages/session/src/fm6.ts and prism.ts in HO[LO]'s source.";
  }
}

/** A pack instrument played through Prism: its window's macros (each 0–1, 0.5 where the sound leaves it). */
const PACK_MACROS = PRISM_MACRO_IDS.map((id, i) => ({ id, name: `Macro ${i + 1}`, min: 0, max: 1, default: 0.5 }));

/** A knob's value as the model gives it: a number, or a number written as text. */
const numberOf = (raw: unknown): number =>
  typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*-?[\d.]+\s*$/.test(raw) ? Number(raw) : Number.NaN;

/**
 * synth_set on a pack instrument that plays through Prism (its manifest names the synth, and its own
 * patch is the pack's): its macros and any key of its patch, set over the sound's own as its window
 * sets them (in range, to five places). Null when the instrument isn't one.
 */
async function packPatchSet(
  ctx: Parameters<Tool['run']>[0],
  project: Project,
  track: Project['tracks'][number],
  inst: Extract<Instrument, { type: 'sampler' }>,
  args: Args,
): Promise<{ text: string; progress?: string } | null> {
  const m = await ctx.api.instrument(inst.pack, inst.name);
  if (!m.synth) return null;
  const title = `${inst.pack}/${inst.name}`;
  if (bool(args, 'guide')) return { text: patchGuide('prism') };
  const knobs = obj(args, 'knobs');
  const own = inst.params ?? {};
  if (!knobs || !Object.keys(knobs).length) {
    const keys = Object.entries(own).filter(([k]) => !PRISM_MACRO_IDS.includes(k));
    return {
      text: [
        `${track.name}: ${title}, a sound of its own played through Prism`,
        ...knobLines(PACK_MACROS, (id) => own[id] ?? 0.5),
        keys.length
          ? `Patch keys set here (over the sound's own): ${keys.map(([k, v]) => `${k}=${v}`).join(' ')}`
          : "Its patch is the sound's own: no key is set over it.",
        'Its patch takes any Prism key: {"guide": true} lists every key and its range.',
      ].join('\n'),
    };
  }
  const params: Record<string, number> = {};
  for (const [k, raw] of Object.entries(knobs)) {
    const macro = PACK_MACROS.find((d) => d.id === k || d.name.toLowerCase() === k.toLowerCase());
    const range = macro ?? prismKey(k);
    if (!range)
      throw new ToolError(
        `${title} has no "${k}": its macros are ${PACK_MACROS.map((d) => d.id).join(', ')} ("Macro 1"…), and {"guide": true} lists its patch's keys`,
      );
    const v = numberOf(raw);
    if (!Number.isFinite(v) || v < range.min || v > range.max)
      throw new ToolError(`${k} goes from ${range.min} to ${range.max} (got ${String(raw)})`);
    params[macro?.id ?? k] = Math.round(v * 1e5) / 1e5;
  }
  const said = Object.entries(params).map(([k, v]) => `${k}=${v}`);
  const label = `${track.name}'s ${inst.name}: ${said.length > 8 ? `${said.slice(0, 8).join(' ')} and ${said.length - 8} more` : said.join(' ')}`;
  await change(
    ctx,
    project,
    [{ op: 'updateTrack', track: track.id, patch: { instrument: { ...inst, params: { ...inst.params, ...params } } } }],
    label,
  );
  return { text: `${label}.`, progress: label };
}

export const synthSet: Tool = {
  name: 'synth_set',
  kind: 'change',
  summary: `A built-in synth's own settings on a track: without "knobs" it lists its knobs with their values and ranges; with "knobs" ({"cutoff": 500, "glide": 0.12}) it sets them. Synths with knobs: ${Object.keys(SYNTH_MACROS).join(', ')}. A stepped knob takes its option's number. The six-operator FM synth's sounds (${FM6_SOUNDS.join(', ')}) and Prism's (${PRISM_SOUNDS.join(', ')}) are whole patches as well: "knobs" may also carry any key of the patch ({"op2:ratio": 3.5, "mod:2>1": 4, "env1:t1": 0.4} for the FM synth; a source, a filter, an LFO, a link for Prism), and {"guide": true} gives every key with its range. {"patch:blank": 1} starts a patch from nothing. A pack instrument that plays through Prism (kit_set says so) is set here too: its macros m1…m6 (0–1) and any Prism key, over its own patch. To change the preset itself, use track_set's instrument.`,
  args: [
    { name: 'track', type: 'string', describe: 'The track: its name (or the start of it) or id', required: true },
    {
      name: 'knobs',
      type: 'object',
      describe: 'Values by id, e.g. {"cutoff": 450, "drive": 0.7} or {"op1:level": 0.8}',
    },
    { name: 'guide', type: 'boolean', describe: 'For the FM synth and Prism: every key of a patch, with its range' },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const track = trackRef(project, str(args, 'track'));
    const inst = track.instrument;
    if (inst.type === 'sampler') {
      const done = await packPatchSet(ctx, project, track, inst, args);
      if (done) return done;
      throw new ToolError(
        `${track.name} plays ${describeInstrument(inst)}, a sampled instrument: kit_set has its microphones, tune and decay`,
      );
    }
    const defs = inst.type === 'synth' ? SYNTH_MACROS[inst.preset] : undefined;
    if (inst.type !== 'synth' || !defs)
      throw new ToolError(
        `${track.name} plays ${describeInstrument(inst)}, which has no knobs here. Synths with knobs: ${Object.keys(SYNTH_MACROS).join(', ')}`,
      );
    const whole = patchKind(inst.preset);
    if (bool(args, 'guide')) {
      if (!whole) throw new ToolError(`${inst.preset} has only its knobs: ${defs.map((d) => d.id).join(', ')}`);
      return { text: patchGuide(whole) };
    }
    const knobs = obj(args, 'knobs');
    if (!knobs || !Object.keys(knobs).length) {
      const now = macroValues(inst.preset, inst.params);
      const own = Object.entries(inst.params ?? {}).filter(([k]) => !defs.some((d) => d.id === k));
      return {
        text: [
          `${track.name}: synth:${inst.preset}`,
          ...knobLines(defs, (id) => now[id] ?? 0),
          ...(whole
            ? [
                own.length
                  ? `Patch keys set here (over the preset's): ${own.map(([k, v]) => `${k}=${v}`).join(' ')}`
                  : "Its patch is the preset's own: no key is set over it.",
                'It is a whole patch too: {"guide": true} lists every key and its range.',
              ]
            : []),
        ].join('\n'),
      };
    }
    // its knobs by id or name (a choice by its option's name), and any key of its patch
    const isKnob = (k: string) => defs.some((d) => d.id === k || d.name.toLowerCase() === k.toLowerCase());
    const params = knobValues(Object.fromEntries(Object.entries(knobs).filter(([k]) => isKnob(k))), defs, inst.preset);
    for (const [k, raw] of Object.entries(knobs)) {
      if (isKnob(k)) continue;
      const key = whole ? synthParam(inst.preset, k) : null;
      if (!key)
        throw new ToolError(
          whole
            ? `${inst.preset} has no "${k}": its knobs are ${defs.map((d) => d.id).join(', ')}, and {"guide": true} lists its patch's keys`
            : `${inst.preset} has no "${k}": ${defs.map((d) => d.id).join(', ')}`,
        );
      const v = numberOf(raw);
      if (!Number.isFinite(v) || v < key.min || v > key.max)
        throw new ToolError(`${k} goes from ${key.min} to ${key.max} (got ${String(raw)})`);
      params[k] = v;
    }
    const said = Object.entries(params).map(([k, v]) => `${k}=${v}`);
    const label = `${track.name}'s ${inst.preset}: ${said.length > 8 ? `${said.slice(0, 8).join(' ')} and ${said.length - 8} more` : said.join(' ')}`;
    await change(
      ctx,
      project,
      [
        {
          op: 'updateTrack',
          track: track.id,
          patch: { instrument: { ...inst, params: { ...inst.params, ...params } } },
        },
      ],
      label,
    );
    return { text: `${label}.`, progress: label };
  },
};

export const kitSet: Tool = {
  name: 'kit_set',
  kind: 'change',
  summary:
    'A sampled instrument\'s own knobs on a track (a kit, a piano, a cello, any pack instrument but one that plays through Prism, which synth_set sets): each microphone it was recorded with at its level ("mic:room", "mic:overheads", in dB; -60 is off), "tune" (semitones) and "decay" (% of each note\'s or hit\'s ring kept); and a kit\'s pads\' own, "pad:KEY:ID": level (dB), tune (semitones), pan (-1 to 1), drive (saturator, 0-100 %), character (0 soft, 1 hard), output (dB), curve (velocity: 0 dB, 1 cubic, 2 linear), range (dB, for dB), intensity (%, for cubic and linear), pitchEnv (semitones), pitchDecay (s), filter (0 off, 1 low-pass, 2 high-pass), cutoff (Hz), resonance (%), filterVelocity (%), play (0 one-shot, 1 gated). Without "knobs" it lists them (and the pads that sound their own way); with "knobs" ({"mic:room": -6, "decay": 70, "pad:38:drive": 40}) it sets them. ' +
    SAMPLER_SETTINGS,
  args: [
    { name: 'track', type: 'string', describe: 'The track: its name (or the start of it) or id', required: true },
    { name: 'knobs', type: 'object', describe: 'Knob values by id, e.g. {"mic:room": -6, "decay": 70}' },
    {
      name: 'slice',
      type: 'object',
      describe: 'A Sampler: cut its recording, e.g. {"how": "hits"} or {"how": "even", "count": 8}',
    },
  ],
  async run(ctx, args) {
    const project = await ctx.api.song();
    const track = trackRef(project, str(args, 'track'));
    const inst = track.instrument;
    if (inst.type === 'sample') return samplerSet(ctx, project, track, inst, obj(args, 'knobs'), obj(args, 'slice'));
    if (inst.type !== 'sampler')
      throw new ToolError(`${track.name} plays no sample-pack instrument and isn't a Sampler`);
    const m = await ctx.api.instrument(inst.pack, inst.name);
    if (m.synth)
      throw new ToolError(
        `${inst.pack}/${inst.name} plays through Prism: synth_set sets its macros and patch (it takes no tune or decay)`,
      );
    const defs = samplerKnobs(m.mics);
    const kit = { velocityRange: Number(m.velocityRange ?? 0), oneShot: m.oneShot !== false };
    const pads = (m.pads ?? []) as KitPad[];
    const knobs = obj(args, 'knobs');
    if (!knobs || !Object.keys(knobs).length) {
      const own = padLines(kit, pads, inst.params);
      return {
        text: [
          `${track.name}: ${inst.pack}/${inst.name}`,
          ...knobLines(defs, (id) => samplerKnobValue(defs, inst.params, id)),
          ...(pads.length
            ? [
                own.length ? 'Pads with their own sound:' : 'Every pad plays as the kit does.',
                ...own,
                `Pads: ${pads.map((p) => `${p.key} ${p.name}`).join(', ')}`,
              ]
            : []),
        ].join('\n'),
      };
    }
    const params = knobValues(knobs, [...defs, ...kitPadKnobs(kit, pads)], `${inst.pack}/${inst.name}`);
    const label = `${track.name}'s ${pads.length || m.pitched === false ? 'kit' : inst.name}: ${Object.entries(params)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}`;
    await change(
      ctx,
      project,
      [
        {
          op: 'updateTrack',
          track: track.id,
          patch: { instrument: { ...inst, params: { ...inst.params, ...params } } },
        },
      ],
      label,
    );
    return { text: `${label}.`, progress: label };
  },
};

/** The most instrument lines listed at once. */
const LIST_MAX = 250;

export const instruments: Tool = {
  name: 'instruments',
  kind: 'see',
  summary:
    'What can play a track: the built-in synths by family (as "synth:NAME"), the user\'s own sounds ("Your sounds/NAME" for track_add\'s "sound"), every installed pack\'s instruments (as "pack/name", with title and category; "(Performance)": it can be played as phrases, track_set "performance"), and the installed plugin instruments (VST3, CLAP, Audio Unit, LV2) on the computers open studios reach, as "plugin:NAME" (played by HO[LO] Engine there; fx "params" and "window" reach their parameters and their own windows, where a sound is chosen in the plugin\'s browser). "search" narrows the list by words in names, titles, categories and descriptions (e.g. "cello", "pad", "drum"), and shows what each synth sounds like.',
  args: [
    { name: 'search', type: 'string', describe: 'Words to look for, e.g. "strings" or "pizzicato"', maxLength: 60 },
  ],
  async run(ctx, args) {
    const query = str(args, 'search')?.trim().toLowerCase();
    const fits = (...texts: (string | undefined)[]) =>
      !query || query.split(/\s+/).every((w) => texts.some((t) => t?.toLowerCase().includes(w)));
    const lines: string[] = ['Built-in synths (instrument "synth:NAME"):'];
    for (const family of SYNTH_FAMILIES) {
      const presets = family.presets.filter((p) => fits(p, family.name, SYNTH_NOTES[p]));
      if (!presets.length) continue;
      if (query)
        for (const p of presets) lines.push(`  synth:${p} [${family.name}]: ${SYNTH_NOTES[p] ?? ''}`.trimEnd());
      else lines.push(`  ${family.name}: ${presets.join(', ')}`);
    }
    const packs = await ctx.api.packs();
    let listed = 0;
    let more = 0;
    lines.push('Installed packs (instrument "pack/name"):');
    for (const p of packs) {
      const items = p.instruments.filter((i) => fits(i.name, i.title, i.category, p.name, p.id));
      if (!items.length) continue;
      lines.push(`  ${p.name} (${p.id})`);
      for (const i of items) {
        if (listed >= LIST_MAX) {
          more++;
          continue;
        }
        listed++;
        lines.push(
          `    ${p.id}/${i.name}  ${i.title} [${i.category}]${i.kit ? ' (kit: kit_set)' : ''}${i.performance === 'sus' ? ' (Performance)' : ''}`,
        );
      }
    }
    if (!packs.length) lines.push('  none');
    if (more) lines.push(`  … ${plural(more, 'more')}: narrow it with "search"`);
    lines.push(...(await installedLines(ctx.api, query, 'instrument', LIST_MAX)));
    // the user's own sounds: a track's (its effects and room too) or an instrument's, saved in the studio
    const yours = (await ctx.api.presets().catch((): Preset[] => [])).filter(
      (x) => (x.kind === 'track' || x.kind === 'sound') && fits(x.name, x.type),
    );
    if (yours.length) {
      lines.push('Your sounds (track_add "sound": "Your sounds/NAME"):');
      for (const x of yours)
        lines.push(`  Your sounds/${x.name} [${x.kind === 'track' ? `${x.type}, with its effects and room` : x.type}]`);
    }
    if (query && lines.length <= 2 + (packs.length ? 0 : 1)) lines.push(`Nothing matches "${query}".`);
    return { text: lines.join('\n') };
  },
};

export const trackTools: Tool[] = [trackAdd, trackSet, synthSet, kitSet, instruments];
