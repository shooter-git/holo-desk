/**
 * Freezing a track (@holo/session's freeze.ts): the song its render is made from. The track alone,
 * through its instrument, MIDI effects and insert plugins with their automation, and nothing after
 * them: its fader at 0 dB, centred, no sends or stage seat, straight to a master with nothing on it.
 * What it plays from is the song as it's heard (its repeats played out), so the render lines up with
 * the song as it plays, frame for frame; and the tracks its plugins listen to (side chains) play too,
 * unheard, so they hear what they hear in the mix.
 *
 * Played back through the same mixer settings (performed's frozen tracks), that render is the track
 * as the mix plays it, to the number.
 */
import {
  type Bus,
  type Channel,
  freezeRefusal,
  frozenState,
  keySources,
  newChannel,
  type PlaysHosted,
  type Project,
  performed,
  playedEnd,
  type Track,
  thawed,
} from '@holo/session';

/** How long a render goes on past the song's end, at most (seconds): its plugins' tails, a long reverb's. */
export const FREEZE_TAIL = 30;

export interface FreezeRender {
  /** The song to render: from its start (frame 0 is the song's), to `to`, and a tail. */
  song: Project;
  /** Where the music ends (ticks; the song has no repeats left to play out). */
  to: number;
  /** Seconds past it, at most. */
  tail: number;
  /**
   * Its installed plugin's other outputs, each into a bus of its own: each pair and the bus it goes to,
   * whose sound before its fader is that output's render (the render's `taps`). The bus is muted in the
   * copy, so the mix is the track's own output alone.
   */
  outputs?: { pair: number; bus: string }[];
}

/** The master as nothing: no plugins, no fader, no automation. */
const plainMaster = (c: Channel): Channel => ({
  ...c,
  volume: 0,
  pan: 0,
  mute: false,
  solo: false,
  inserts: [],
  sends: [],
  automation: [],
});

/** The track as its render plays it: through its plugins, and nothing after them. */
function alone(t: Track): Track {
  const { stage: _stage, ...c } = t.channel;
  // (its stack's level is a fader too, and plays live over the render)
  const { stack: _stack, ...rest } = t;
  return {
    ...rest,
    channel: {
      ...c,
      volume: 0,
      pan: 0,
      mute: false,
      solo: false,
      sends: [],
      output: 'master',
      automation: (c.automation ?? []).filter((lane) => lane.param.startsWith('fx:')),
    },
  };
}

/**
 * A track a plugin listens to, played for that alone: everything before its fader as in the mix
 * (what a side chain hears), muted, with no sends or stage seat.
 */
function unheard(t: Track): Track {
  const { stage: _stage, ...c } = t.channel;
  return { ...t, channel: { ...c, mute: true, solo: false, sends: [], output: 'master' } };
}

/**
 * The song a track's render is made from (throws, saying why, when it can't be frozen:
 * freezeRefusal; `plays`, the installed plugins the renderer loads, HO[LO] Engine's). The other frozen tracks play as they do in the mix (a frozen track this one listens
 * to plays its render, as the mix has it); every track nothing listens to is switched off.
 */
export function freezeCopy(written: Project, trackId: string, plays?: PlaysHosted): FreezeRender {
  const why = freezeRefusal(written, trackId, plays);
  if (why) throw new Error(why);
  // (installed plugins play where the renderer can load them: HO[LO] Engine's, `plays`)
  const heard = performed(thawed(written, [trackId]), plays);
  const sources = new Set(keySources(heard, trackId));
  // (nor Console Warmth: the console's, not the track's; a frozen track takes it as it plays its render)
  const { finish: _finish, loop: _loop, warmth: _warmth, ...rest } = heard;
  // (its plugin's other outputs: each into a bus of its own, nothing on it, muted, its sound taken before
  // its fader)
  const inst = heard.tracks.find((t) => t.id === trackId)?.instrument;
  const outputs = inst?.type === 'plugin' ? (inst.outputs ?? []).map((o) => ({ pair: o.pair, bus: o.bus })) : [];
  const buses: Bus[] = outputs.map((o) => ({
    id: o.bus,
    name: `Output ${o.pair + 1}`,
    color: '#7c8a99',
    channel: { ...newChannel(), mute: true },
  }));
  const song: Project = {
    ...rest,
    buses,
    master: plainMaster(heard.master),
    tracks: heard.tracks.map((t) =>
      t.id === trackId ? alone(t) : sources.has(t.id) ? unheard(t) : { ...t, inactive: true },
    ),
  };
  return { song, to: playedEnd(written), tail: FREEZE_TAIL, ...(outputs.length ? { outputs } : {}) };
}

/**
 * Silence, in a render of installed plugins: under the smallest step of a 24-bit recording (about
 * -144 dB), the most a bounce keeps. Some plugins never quite reach zero once their notes are let go
 * of (a noise floor of their own, far under it, for good: one at -160 dB ran a freeze on to its 30 s
 * tail); HO[LO]'s own renders do, and are trimmed of exact zeros only.
 */
export const PLUGIN_SILENCE = 2 ** -24;

/**
 * A render's channels with the silence at their end taken off: exact zeros (what's left is the render
 * to the number), or what's under `floor` (PLUGIN_SILENCE, for a render of installed plugins).
 */
export function trimSilence(channels: readonly Float32Array[], floor = 0): Float32Array[] {
  let end = 0;
  for (const c of channels)
    for (let i = c.length - 1; i >= end; i--)
      if (Math.abs(c[i] as number) > floor) {
        end = i + 1;
        break;
      }
  return channels.map((c) => c.slice(0, Math.max(1, end)));
}

// ---- what a change takes out of date ----

const list = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/**
 * The tracks a change takes out of date: frozen and playing their renders before it, still frozen after
 * it but playing live, edited (an unfreeze is asked for, so it isn't one).
 */
export function outOfDateBy(before: Project, after: Project): Track[] {
  if (!before.tracks.some((t) => t.frozen)) return [];
  return after.tracks.filter(
    (t) => t.frozen && frozenState(before, t.id) === 'fresh' && frozenState(after, t.id) !== 'fresh',
  );
}

/**
 * What a change that took frozen tracks out of date says: they play live now, and how to freeze them
 * again once the edits are done (`how`: the call that does it, a tool's or a command's).
 */
export function outOfDateLine(tracks: readonly Track[], how: (names: string, many: boolean) => string): string {
  const names = list(tracks.map((t) => t.name));
  const many = tracks.length > 1;
  return `${names} ${many ? 'were' : 'was'} frozen and now ${many ? 'play' : 'plays'} live, out of date: once you're done editing ${many ? 'them' : 'it'}, freeze ${many ? 'them' : 'it'} again (${how(names, many)}), so the song stays light to play. Not between edits: each freeze is a render.`;
}
