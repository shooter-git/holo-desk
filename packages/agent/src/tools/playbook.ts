/**
 * The Mixing playbook (Settings › Agent, off unless turned on): the same tools, three of them with more to
 * them. `measure` also checks a whole mix (`check`), maps who plays where (`parts`) and opens its guide with
 * the playbook; `version` can put the song back before the next one; `finish` waits while a mix this request
 * worked on is left damaged by it. With it off, the tools are exactly `TOOLS`. A terminal and other apps
 * (`holo measure`, `holo mcp`) have the same `check`, `parts` and playbook (`measureMore`), where nothing is
 * read or held unless it's asked for.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tickToBarBeat } from '@holo/session';
import { backOps, stillOff } from './back.ts';
import { checkText, newCheckMemory, signOff } from './check.ts';
import { change, channelRef, position, str, type Tool, ToolError, trackRef } from './common.ts';
import { finish, finishRefused, version } from './conversation.ts';
import { TOOLS } from './index.ts';
import { measure, pendingText } from './measure.ts';
import { onSong } from './other-songs.ts';
import { partsText } from './parts.ts';

const WORDS =
  ' And "check" (the whole mix looked over, or bars "from" to "to" of it: distortion at its worst moment, peaks, phasing, phrases cut short, whether a bounce matches what is heard, where the lead stands, which parts share a range, width and reverb; "track": the lead\'s track or bus; "against" or "attachment": a reference they chose, compared loud part with loud part and section with section; a few minutes for a whole song), "parts" (who plays in each section, doubles, what the faders already do; at once), "guide" with "topic": "playbook" (a whole mix or master, step by step).';

function playbook(): string | null {
  try {
    return readFileSync(fileURLToPath(new URL('../../guides/playbook.md', import.meta.url)), 'utf8');
  } catch {
    return null;
  }
}

const MORE: Readonly<Record<string, readonly string[]>> = { what: ['check', 'parts'], topic: ['playbook'] };

/** `measure` with the whole mix's check, the map of its parts and the playbook among its guide's topics. */
export const measureMore: Tool = {
  ...measure,
  summary: `${measure.summary}${WORDS}`,
  args: measure.args.map((a) => (MORE[a.name] ? { ...a, values: [...(a.values ?? []), ...(MORE[a.name] ?? [])] } : a)),
  async run(own, args) {
    const what = str(args, 'what');
    if (what === 'guide' && str(args, 'topic') === 'playbook') {
      const text = playbook();
      return text
        ? { text: `${text}\nThe guide's topics say more on each tool; where one differs from this, this holds.` }
        : measure.run(own, { what });
    }
    if (what !== 'check' && what !== 'parts') return measure.run(own, args);
    const ctx = await onSong(own, args);
    const song = await ctx.api.song();
    if (what === 'parts') return { text: partsText(song) };
    const track = str(args, 'track');
    const against = str(args, 'against');
    const attachment = str(args, 'attachment');
    if (attachment && against)
      throw new ToolError('Check against one reference: an attached recording ("attachment") or a track ("against")');
    const [from, to] = [str(args, 'from'), str(args, 'to')];
    const a = from ? position(song, from, '"from"') : undefined;
    const b = to ? position(song, to, '"to"') : undefined;
    if (a !== undefined && b !== undefined && b <= a) throw new ToolError('"to" must come after "from"');
    const answer = await ctx.api.measure({
      what: 'check',
      ...(a !== undefined ? { from: a } : {}),
      ...(b !== undefined ? { to: b } : {}),
      ...(track ? { track: channelRef(song, track).id } : {}),
      ...(attachment ? { attachment } : against ? { against: trackRef(song, against).id } : {}),
    });
    if (!answer.done)
      return { text: pendingText(answer, a === undefined && b === undefined ? 'the whole mix' : 'the mix there') };
    const c = answer.result;
    if (c.kind !== 'check') throw new ToolError('The check came back as something else: try it again');
    // (another song's check is only read: it's no part of this request's work)
    if (ctx !== own) return { text: checkText(c, song, newCheckMemory()) };
    if (own.memory.mix?.song !== song.id) own.memory.mix = newCheckMemory(song.id);
    const m = own.memory.mix;
    if (c.whole) {
      m.start ??= c;
      m.last = c;
      m.changed = false;
      m.checks++;
    }
    const text = checkText(c, song, m, own.memory.first?.id === song.id ? own.memory.first : song);
    if (c.whole || b === undefined || c.to >= b) return { text };
    const end = tickToBarBeat(song.meter, c.to).bar;
    return {
      text: `${text}\nThat is a minute's worth, up to bar ${end}: check from there to see the rest of what you asked for.`,
    };
  },
};

/** The agent's own, with the playbook on: its guide opens with it. */
const tunedMeasure: Tool = {
  ...measureMore,
  run: (ctx, args) =>
    measureMore.run(ctx, str(args, 'what') === 'guide' && !str(args, 'topic') ? { ...args, topic: 'playbook' } : args),
};

const tunedVersion: Tool = {
  ...version,
  summary: `${version.summary} With "back", the song is then put back exactly as it was before this request (faders, plugins, sends, automation), so the next one starts clean.`,
  args: [
    ...version.args,
    { name: 'back', type: 'boolean', describe: 'Once it is kept, put the song back as it was before this request' },
  ],
  async run(ctx, args) {
    const { back, ...rest } = args;
    const kept = await version.run(ctx, rest);
    const first = ctx.memory.first;
    if (back !== true || !first) return kept;
    const now = await ctx.api.song();
    if (now.id !== first.id) return kept;
    const ops = backOps(now, first);
    const off = stillOff(now, first, ops);
    if (ops.length) await change(ctx, now, ops, 'Back to the start');
    return {
      text: `Kept the song as it was as "${str(args, 'name')}", then put it back as it was before this request${off.length ? `, but for ${off.join(', ')}: look at those` : ''}. Make the next version from here, or finish with a view that plays and keeps them.`,
    };
  },
};

const tunedFinish: Tool = {
  ...finish,
  async run(ctx, args) {
    const m = ctx.memory.mix;
    const held = m ? signOff(m) : null;
    if (m && held) {
      m.held++;
      throw new ToolError(finishRefused(held));
    }
    return finish.run(ctx, args);
  },
};

const TUNED = new Map([tunedMeasure, tunedVersion, tunedFinish].map((t) => [t.name, t]));
const WITH_PLAYBOOK: readonly Tool[] = TOOLS.map((t) => TUNED.get(t.name) ?? t);

/** The agent's tools, as Settings › Agent has the Mixing playbook: off, exactly `TOOLS`. */
export const toolsFor = (on: boolean): readonly Tool[] => (on ? WITH_PLAYBOOK : TOOLS);
