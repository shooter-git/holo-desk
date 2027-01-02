/**
 * What the agent's page says a song's conversation runs with, and what its chooser offers: one place
 * for the words and the rules, tried on its own in a test.
 *
 *  - The header's line: the harness, its model and effort, and what's left of the account's usage for
 *    that model ("Codex · Gpt-6.1-sol · high · 63% left"), with "This song:" before it when the song has
 *    its own choice. What's left is the tightest limit the model counts against; nothing is said where
 *    nothing is known (a harness that doesn't report it, a limit that has started again since it was
 *    read).
 *  - The chooser ("Continue this conversation with"): the harnesses that are ready as buttons, each with
 *    the model and effort it would run with filled in (the user picks; nothing is judged comparable),
 *    "As in Settings" for following Settings › Agent again, and in a line why the others aren't offered.
 *  - The line where a conversation changed hands ("Continued with Codex, Gpt-6.1-sol at high").
 */
import { groupFor, type LimitGroup, type LimitWindow, usedUp } from '@holo/agent/limits';
import {
  type AgentSettings,
  type AgentState,
  type Auth,
  type Choice,
  type Exchange,
  HARNESS_NAME,
  type HarnessId,
  type HarnessInfo,
} from '../app/agent.ts';
import { keySpendText, takesKey, usesOf } from './harness-keys.ts';
import { effortsFor, inUse, modelSaid, runsWith, runsWithText, shown, toChoose } from './harness-row.ts';
import { type Clock, meter, startsAgain } from './harness-usage.ts';

type Told = Pick<AgentState, 'settings' | 'thread' | 'harness'>;

/** What a song's conversation runs with now: its own choice, or what Settings › Agent says. */
export interface RunsNow {
  id: HarnessId;
  /** The harness as the host reports it; null when no runner has it now. */
  info: HarnessInfo | null;
  /** The model and effort given it (each empty: the harness's own). */
  model: string;
  effort: string;
  /** Its plan or its API key, as the host picks it. */
  auth: Auth;
  /** The song's own choice, not Settings'. */
  own: boolean;
}

/**
 * The harness Settings › Agent runs with, as the host decides it for a request: the one named there
 * (`info` null when no runner has it now: a request is refused, it isn't run with another), or, with
 * none named, the one the host picks. Null when there's none.
 */
function hostRuns(s: AgentSettings): { id: HarnessId; info: HarnessInfo | null } | null {
  if (s.harness) return { id: s.harness, info: s.harnesses.find((h) => h.id === s.harness && h.found) ?? null };
  const info = inUse(s.harnesses, null);
  return info ? { id: info.id, info } : null;
}

/** Null until the host's settings are known, and when the host has no harness to run with. */
export function runsNow(a: Told, project: string | null): RunsNow | null {
  if (!a.settings || !project) return null;
  const own = a.thread?.project === project ? a.thread.choice : null;
  if (own) {
    const info = a.settings.harnesses.find((h) => h.id === own.harness && h.found) ?? null;
    const auth = own.auth ?? (info ? usesOf(info, a.settings.auths)?.auth : undefined) ?? 'plan';
    return { id: own.harness, info, model: own.model, effort: own.effort, auth, own: true };
  }
  const host = hostRuns(a.settings);
  if (!host) return null;
  const auth = (host.info ? usesOf(host.info, a.settings.auths)?.auth : undefined) ?? 'plan';
  return { ...host, model: a.settings.model, effort: a.settings.effort, auth, own: false };
}

/**
 * What Settings › Agent says of the open song's own choice, which its conversation runs with instead of
 * what's picked there ("Antigravity on its API key, Gemini 4 Neon at high effort"); null when it has
 * none (it follows Settings).
 */
export function ownChoiceText(r: RunsNow | null): string | null {
  if (!r?.own) return null;
  if (!r.info) return `${HARNESS_NAME[r.id]}, which isn’t on the host now`;
  return `${r.info.name} on its ${r.auth === 'key' ? 'API key' : 'plan'}, ${runsWithText(r.info, r.model, r.effort)}`;
}

/** What's left of an account's usage for a model, as the header's line and the chooser say it. */
export interface Left {
  /** Plenty, a fifth or less, or none. */
  level: 'ok' | 'low' | 'out';
  /** "63% left", "5-hour: 8% left", "Used up, resets in 2 h 10 min". */
  text: string;
  /** After the harness's name: "has 63% left this week", "is used up, resets in 2 h 10 min", "has used up this model’s limit". */
  say: string;
}

const WEEK = 10080;
const outNow = (w: LimitWindow, now: number) => w.used >= 1 && (w.resets === undefined || w.resets > now);
const fresh = (w: LimitWindow, now: number) => w.resets === undefined || w.resets > now;

/** The limits a model counts against: those every model shares, and its own group's. */
function countedFor(groups: readonly LimitGroup[], named: string | null): LimitGroup[] {
  const own = groupFor(groups, named);
  return [...new Set([...groups.filter((g) => !g.models?.length), ...(own ? [own] : [])])];
}

/** The window of those with the least left, of the ones that haven't started again since they were read. */
function tightestOf(groups: readonly LimitGroup[], named: string | null, now: number): LimitWindow | null {
  return countedFor(groups, named)
    .flatMap((g) => g.windows)
    .filter((w) => fresh(w, now))
    .reduce<LimitWindow | null>((t, w) => (!t || w.used > t.used ? w : t), null);
}

/**
 * What's left for a model, from limits as they were last read: the tightest window of the limits it
 * counts against (those every model shares, and its own group's). `models`: the model chosen, then the
 * one a run uses (what an alias stood for, or the harness's default). Null when it can't be told which
 * limits it counts against, or every one of them has started again since it was read: never guessed.
 */
export function leftOf(
  groups: readonly LimitGroup[],
  models: readonly (string | null | undefined)[],
  c: Clock,
): Left | null {
  const named = models.find((m) => m && groupFor(groups, m)) ?? null;
  if (!countedFor(groups, named).length) return null;
  const out = usedUp(groups, named, c.now);
  if (out) {
    const when = out.resets === undefined ? '' : `, resets ${startsAgain(out.resets, c)}`;
    // (a limit of this model's alone: the harness still runs with another)
    const all = !!usedUp(groups, null, c.now) || groups.length === 1;
    return {
      level: 'out',
      text: `Used up${when}`,
      say: `${all ? 'is used up' : 'has used up this model’s limit'}${when}`,
    };
  }
  const tightest = tightestOf(groups, named, c.now);
  if (!tightest) return null;
  const m = meter(tightest, 'left', c);
  if (m.level === 'stale') return null;
  const left = m.text.charAt(0).toLowerCase() + m.text.slice(1);
  const week = tightest.minutes === WEEK;
  return {
    level: m.level,
    text: week ? m.text : `${m.label}: ${m.text}`,
    say: week ? `has ${left} this week` : `has ${left} of its ${m.label.toLowerCase()} limit`,
  };
}

/** A signed-in harness's limits as last read (none for one that's signed out, or doesn't report them). */
const groupsOf = (h: HarnessInfo): readonly LimitGroup[] => (h.signedIn === false ? [] : (h.limits?.groups ?? []));

const HOUR = 3_600_000;

/** How long ago limits were read, once that's an hour or more: "3 h ago", "2 days ago". */
function readAgo(at: number | undefined, now: number): string | null {
  const age = at === undefined ? 0 : now - at;
  if (age < HOUR) return null;
  return age < 48 * HOUR ? `${Math.round(age / HOUR)} h ago` : `${Math.round(age / (24 * HOUR))} days ago`;
}

/**
 * What's left for a harness run with this model and effort. A share read an hour ago or more says so
 * (the account may have been used since, here or elsewhere, and a harness is asked only now and then).
 */
function leftFor(h: HarnessInfo, model: string, effort: string, c: Clock): Left | null {
  const left = leftOf(groupsOf(h), [model, runsWith(h, model, effort).model], c);
  const ago = left && left.level !== 'out' ? readAgo(h.limits?.at, c.now) : null;
  return left && ago ? { ...left, text: `${left.text}, read ${ago}`, say: `${left.say} (read ${ago})` } : left;
}

/** The model and effort a run uses, in the menus' own names: what's chosen, else the harness's default when it says. */
function named(h: HarnessInfo | null, model: string, effort: string): { model: string; effort: string } {
  if (!h) return { model: model ? modelSaid(model) : '', effort };
  const r = runsWith(h, model, effort);
  // (an alias keeps its own name: "Opus", not what it last stood for)
  const name = r.defaultModel ? (r.model ?? '') : model;
  return { model: name ? modelSaid(name) : '', effort: r.effort ?? '' };
}

/** The header's line: what the conversation runs with, then what's left (in the warning colour when `warn`). */
export interface RunsLine {
  text: string;
  usage: { text: string; warn: boolean } | null;
}

/**
 * `last`: the conversation's newest exchange. When it's one this harness and model refused for being
 * out of usage (till a time still ahead, or with no time said), the line says so whatever limits were
 * last read (a harness that reports none, or ones read before it ran out): it's the harness's own
 * word, and what the reply under it says. A harness no runner has now is said to be gone.
 */
export function runsLine(
  r: RunsNow,
  c: Clock,
  last: (Pick<Exchange, 'failed' | 'harness' | 'model' | 'stop'> & Partial<Pick<Exchange, 'auth'>>) | null = null,
  spend: NonNullable<AgentSettings['usage']>['keys'] = undefined,
): RunsLine {
  const said = named(r.info, r.model, r.effort);
  const parts = [r.info?.name ?? HARNESS_NAME[r.id], r.auth === 'key' ? 'API key' : '', said.model, said.effort].filter(
    Boolean,
  );
  if (r.auth === 'key') {
    // on its key: what it spent this month, or that the key is out of credit (or refused) as it last said
    const stop = last?.failed && last.harness === r.id && last.auth === 'key' ? last.stop : null;
    const usage = !r.info
      ? { text: 'not on the host now', warn: true }
      : stop?.why === 'usage'
        ? { text: stop.resets && stop.resets > c.now ? 'Spending limit reached' : 'Out of credit', warn: true }
        : stop?.why === 'bad-key'
          ? { text: 'Key refused', warn: true }
          : (() => {
              const short = keySpendText(r.info, spend).short;
              return short ? { text: short, warn: false } : null;
            })();
    return { text: `${r.own ? 'This song: ' : ''}${parts.join(' · ')}`, usage };
  }
  const left = r.info ? leftFor(r.info, r.model, r.effort, c) : null;
  const stop = last?.failed && last.harness === r.id && last.model === r.model ? last.stop : null;
  const refused = stop?.why === 'usage' && (stop.resets === undefined || stop.resets > c.now) ? stop : null;
  const usage = !r.info
    ? { text: 'not on the host now', warn: true }
    : refused && left?.level !== 'out'
      ? {
          text: `Used up${refused.resets === undefined ? '' : `, resets ${startsAgain(refused.resets, c)}`}`,
          warn: true,
        }
      : left
        ? { text: left.text, warn: left.level !== 'ok' }
        : null;
  return { text: `${r.own ? 'This song: ' : ''}${parts.join(' · ')}`, usage };
}

/** How much is left, as its figure is coloured: four fifths or more, half or more, under half, a fifth or less. */
export type UsageLevel = 'full' | 'good' | 'half' | 'low';

/**
 * What the field's picker says: a button as wide as the room between the field's others, with the model and
 * effort and, where it fits, what's left (ui/AgentRuns.tsx), which its border says too.
 */
export interface RunsPick {
  /** "Opus · Medium", "Opus · Medium · API" on its key; the harness's name where its model isn't known. */
  label: string;
  /** The model alone: it gives way where there's no room for all of it. */
  short: string;
  /** What's left ("63% left", and "63%" for less room), or what its key has spent; null where it isn't known, or `stop` says it. */
  usage: { text: string; short: string; level: UsageLevel | null } | null;
  /** Its border: plain (half or more left, or nothing known: a key, a harness that doesn't say), under half, a fifth or less. */
  tone: 'plain' | 'half' | 'low';
  /** Why it can't run now, in a word or two ("Used up", "Out of credit"); null when it can. */
  stop: string | null;
  /** All of it in words, as the header's line says it: the button's title, so the border is never the only sign. */
  title: string;
}

export function runsPick(
  r: RunsNow,
  c: Clock,
  last: Parameters<typeof runsLine>[2] = null,
  spend: Parameters<typeof runsLine>[3] = undefined,
): RunsPick {
  const line = runsLine(r, c, last, spend);
  const said = apart(r.info, r.model) ?? named(r.info, r.model, r.effort);
  const short = said.model || r.info?.name || HARNESS_NAME[r.id];
  const label = [short, said.effort && shown(said.effort), r.auth === 'key' ? 'API' : ''].filter(Boolean).join(' · ');
  const left = r.auth === 'plan' && r.info ? leftFor(r.info, r.model, r.effort, c) : null;
  const warn = line.usage?.warn ?? false;
  // (a warning that isn't a share running low is one that stops it)
  const stops = warn && !(left?.level === 'low' && line.usage?.text === left.text);
  // (how long ago it was read is the title's to say)
  const usage = stops ? '' : (line.usage?.text.replace(/, read .*$/, '') ?? '');
  const share = left && r.info ? percentLeft(r.info, r.model, r.effort, c) : null;
  const level = share === null ? null : warn ? 'low' : share < 50 ? 'half' : share < 80 ? 'good' : 'full';
  return {
    label,
    short,
    // (a key's spending has no limit to be a share of, so no colour)
    usage: usage ? { text: usage, short: usage.replace(/ (left|this month)$/, ''), level } : null,
    tone: warn ? 'low' : level === 'half' ? 'half' : 'plain',
    stop: stops && line.usage ? shown(line.usage.text.split(',')[0] ?? '') : null,
    title: [line.text, line.usage?.text].filter(Boolean).join(' · '),
  };
}

/**
 * A model whose name carries its effort (Cursor's "claude-opus-9-1-medium-fast"), taken apart as the picker
 * says it: "Opus 9.1 Fast", at medium. Null for one that doesn't.
 */
function apart(h: HarnessInfo | null, model: string): { model: string; effort: string } | null {
  if (!h || !runsWith(h, model, '').effortInModel) return null;
  const m = /^(.+)-(low|medium|high|xhigh|max)(-fast)?$/.exec(model);
  return m?.[1] && m[2] ? { model: `${modelSaid(m[1])}${m[3] ? ' Fast' : ''}`, effort: m[2] } : null;
}

/** A model as the picker's menu lists it: one whose name carries its effort taken apart ("Opus 9.1 Fast · Medium"). */
export function modelListed(h: HarnessInfo, m: { value: string; label: string }): string {
  const said = m.value ? apart(h, m.value) : null;
  return said ? `${said.model} · ${shown(said.effort)}` : m.label;
}

/** A name's words, whatever they're parted by: "Opus 9.1" and "claude-opus-9-1" both have opus, 9 and 1. */
const wordsOf = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** The models what's typed finds: each of its words begins one of theirs, in the order typed. */
export function findModels<T extends { value: string; label: string }>(models: readonly T[], typed: string): T[] {
  const want = wordsOf(typed);
  const has = (name: string) => {
    let i = 0;
    for (const w of wordsOf(name)) if (i < want.length && w.startsWith(want[i] as string)) i++;
    return i === want.length;
  };
  return models.filter((m) => has(m.value) || has(m.label));
}

/** What's left of the tightest limit, as the percentage is said (49.6% is said as 50%); null where it isn't known. */
function percentLeft(h: HarnessInfo, model: string, effort: string, c: Clock): number | null {
  const groups = groupsOf(h);
  const name = [model, runsWith(h, model, effort).model].find((m) => m && groupFor(groups, m)) ?? null;
  const w = tightestOf(groups, name, c.now);
  return w ? Math.round((1 - w.used) * 100) : null;
}

/** What's left for a harness, beside its name in the picker's menu ("71% left"); null when it isn't known. */
export function leftBeside(o: Offer, c: Clock): string | null {
  return o.auth === 'key' ? 'API key' : (leftFor(o.h, o.model, o.effort, c)?.text ?? null);
}

/**
 * Where a conversation changed hands: the line before a turn that ran with another harness, or another
 * model, than the turn before it. Null between two that ran with the same (or when either isn't known).
 */
export function movedLine(
  before: Pick<Exchange, 'harness' | 'model'> & Partial<Pick<Exchange, 'auth'>>,
  ex: Pick<Exchange, 'harness' | 'model' | 'effort'> & Partial<Pick<Exchange, 'auth'>>,
): string | null {
  if (!before.harness || !ex.harness) return null;
  const was = before.auth ?? 'plan';
  const now = ex.auth ?? 'plan';
  if (before.harness === ex.harness && before.model === ex.model && was === now) return null;
  const model = ex.model ? `, ${modelSaid(ex.model)}` : '';
  // (its plan or its key, said where it's the key, or where the key was what ran before)
  const on = now === 'key' ? ' on its API key' : was === 'key' ? ' on its plan' : '';
  return `Continued with ${HARNESS_NAME[ex.harness]}${on}${model}${ex.effort ? ` at ${ex.effort}` : ''}`;
}

// ---- the chooser ----

/** A harness the chooser offers, with what it would run with filled in. */
export interface Offer {
  h: HarnessInfo;
  model: string;
  effort: string;
  /** Its plan or its API key, as picked ahead (the other half than one that just failed, where it can). */
  auth: Auth;
  /** Which of the two can carry the request on: its plan (signed in, not used up), its key (kept, not the one that failed). */
  can: { plan: boolean; key: boolean };
}

export interface Offers {
  ready: Offer[];
  /**
   * Following Settings › Agent again, and what that is ("Claude Code, Opus at high effort"). Under a
   * failed request, only when what it says can carry it on.
   */
  settings: { id: HarnessId; text: string } | null;
  /** Why the others aren't offered, each a clause: "Cursor is signed out". */
  notes: string[];
  /** What's picked as it opens; null when nothing can be picked ahead. */
  selected: HarnessId | 'settings' | null;
  /** The song has its own choice now. */
  own: boolean;
}

/** The failed exchange the chooser carries on, as far as the offers go. */
type Failed = Pick<Exchange, 'failed' | 'harness' | 'stop'> & Partial<Pick<Exchange, 'model' | 'auth'>>;

/**
 * Out of usage whichever model it's run with: a limit every model shares is used up, or (when every
 * limit is by model, and each model the harness lists counts against one of them) each of them is.
 * `resets`: when it starts again, when the vendor says. Null where that can't be told.
 */
function outForAll(h: HarnessInfo, groups: readonly LimitGroup[], now: number): { resets?: number } | null {
  const shared = usedUp(groups, null, now);
  if (shared) return shared;
  if (!groups.length || groups.some((g) => !g.models?.length)) return null;
  if (!groups.every((g) => g.windows.some((w) => outNow(w, now)))) return null;
  // (a model of its own in none of the groups: which limit it counts against isn't known)
  if (!h.models?.length || !h.models.every((m) => groupFor(groups, m))) return null;
  // (the first of them to start again: from then some model runs)
  const resets = groups.map((g) => {
    const all = g.windows.filter((w) => outNow(w, now)).map((w) => w.resets);
    return all.every((r): r is number => r !== undefined) ? Math.max(...all) : undefined;
  });
  return resets.every((r): r is number => r !== undefined) ? { resets: Math.min(...resets) } : {};
}

/**
 * A model of the harness's whose limits aren't the ones the model that ran out counts against, and
 * aren't used up: the first it lists. Null when its limits don't go by model, or it can't be told
 * which the one that ran out counts against.
 */
function otherModel(h: HarnessInfo, groups: readonly LimitGroup[], ranOut: string, now: number): string | null {
  const own = groupFor(groups, ranOut) ?? groupFor(groups, runsWith(h, ranOut, '').model);
  if (!own?.models?.length) return null;
  const runs = (g: LimitGroup | null) => !!g && g !== own && !g.windows.some((w) => outNow(w, now));
  return (h.models ?? []).find((m) => runs(groupFor(groups, m))) ?? null;
}

/** What a harness would run with on this song, filled in: the song's own, what it last ran with here, Settings', its default. */
function prefill(a: Told, project: string, h: HarnessInfo): { model: string; effort: string } {
  const thread = a.thread?.project === project ? a.thread : null;
  const last = thread?.turns.findLast((t) => t.harness === h.id);
  const host = a.settings && hostRuns(a.settings)?.id === h.id ? a.settings : null;
  const from = (thread?.choice?.harness === h.id ? thread.choice : null) ??
    (last ? { model: last.model ?? '', effort: last.effort ?? '' } : null) ??
    host ?? { model: '', effort: '' };
  // (only what the harness still offers: the rest is its default, or left to choose)
  const model = from.model && h.models?.length && !h.models.includes(from.model) ? '' : from.model;
  const efforts = effortsFor(h, model);
  const effort = from.effort && efforts && !efforts.includes(from.effort) ? '' : from.effort;
  return { model, effort };
}

/**
 * What the chooser offers for a song. `failed`: the exchange it would carry on, when it's opened under
 * one that failed; the harness that failed isn't offered while what stopped it still holds (signed out,
 * gone, or out of usage till a time still ahead, with every model).
 */
export function offers(a: Told, project: string, failed: Failed | null, c: Clock): Offers {
  const listed = a.settings?.harnesses ?? [];
  const thread = a.thread?.project === project ? a.thread : null;
  const stopped = failed?.failed ? failed : null;
  // why the harness that failed can't carry the request on, while that still holds: a limit that has
  // started again, a harness signed in or installed again since, is as any other
  const was = stopped ? listed.find((h) => h.id === stopped.harness && h.found) : undefined;
  const stop = stopped?.stop ?? null;
  const failedOn: Auth = stopped?.auth ?? 'plan';
  const holds =
    stop?.why === 'usage'
      ? stop.resets === undefined || stop.resets > c.now
      : stop?.why === 'signed-out'
        ? was?.signedIn !== true
        : stop?.why === 'not-installed'
          ? !was
          : stop?.why === 'bad-key';
  const forGood =
    stopped && stop && holds
      ? { id: stopped.harness, why: stop.why, auth: failedOn, ...(stop.resets ? { resets: stop.resets } : {}) }
      : null;
  const ready: Offer[] = [];
  const notes: string[] = [];
  for (const h of listed) {
    if (!h.found) continue;
    const failedHere = forGood?.id === h.id ? forGood : null;
    if (failedHere?.why === 'not-installed') continue;
    if (!h.sealed) continue;
    const under = a.harness[h.id];
    if (under?.state === 'running' && under.kind !== 'refresh') {
      if (under.kind === 'update') notes.push(`${h.name} is being updated`);
      continue;
    }
    // its plan: signed in, and not used up (the plan that failed out of usage: offered only where its
    // limits go by model and show another model's still running, with that model filled in)
    const groups = groupsOf(h);
    let plan = h.signedIn !== false && !(failedHere?.why === 'signed-out' && failedHere.auth === 'plan');
    let planModel: string | null = null;
    let planOut: { resets?: number } | null = null;
    if (plan) {
      const out = outForAll(h, groups, c.now);
      if (failedHere?.why === 'usage' && failedHere.auth === 'plan') {
        planModel = out ? null : otherModel(h, groups, stopped?.model ?? '', c.now);
        if (!planModel) plan = false;
      } else if (out) {
        plan = false;
        planOut = out;
      }
    }
    // its key: kept for it, and not the one that just ran out of credit or was refused
    const keyFailed = failedHere?.auth === 'key' && (failedHere.why === 'usage' || failedHere.why === 'bad-key');
    const key = takesKey(h) && !!h.key && !keyFailed;
    if (keyFailed && plan)
      notes.push(
        `${h.name}’s API key ${
          failedHere?.why === 'bad-key'
            ? 'was refused'
            : failedHere?.resets && failedHere.resets > c.now
              ? 'has reached its spending limit'
              : 'is out of credit'
        }`,
      );
    if (!plan && !key) {
      // (the reply already says so of the one that failed)
      if (failedHere?.why === 'signed-out' || (failedHere && failedHere.why !== 'usage')) continue;
      if (planOut)
        notes.push(
          `${h.name} is used up${planOut.resets === undefined ? '' : `, resets ${startsAgain(planOut.resets, c)}`}`,
        );
      else if (h.signedIn === false && !failedHere) notes.push(`${h.name} is signed out`);
      continue;
    }
    // what it's picked to run on: under a failure, the other half than the one that failed; else the
    // song's choice, or Settings' (each where it can be had)
    const wanted: Auth = failedHere
      ? failedHere.auth === 'key'
        ? 'plan'
        : 'key'
      : ((thread?.choice?.harness === h.id ? thread.choice.auth : undefined) ??
        usesOf(h, a.settings?.auths)?.auth ??
        'plan');
    const auth: Auth = wanted === 'key' ? (key ? 'key' : 'plan') : plan ? 'plan' : 'key';
    const pre = prefill(a, project, h);
    ready.push({
      h,
      ...(auth === 'plan' && planModel ? { model: planModel, effort: '' } : pre),
      auth,
      can: { plan, key },
    });
  }
  // following Settings again: always there to go back to; to carry a failed request on, only when
  // what it says can run it (not the harness that just ran out, or one that isn't ready)
  const host = a.settings ? hostRuns(a.settings) : null;
  const runsIt = !!host && host.id !== forGood?.id && ready.some((o) => o.h.id === host.id);
  const follows = host && a.settings && (stopped ? runsIt : true) ? host : null;
  const settings =
    follows && a.settings
      ? {
          id: follows.id,
          text: follows.info
            ? `${follows.info.name}, ${runsWithText(follows.info, a.settings.model, a.settings.effort)}`
            : `${HARNESS_NAME[follows.id]}, which isn’t on the host now`,
        }
      : null;
  const own = thread?.choice ?? null;
  let selected: Offers['selected'] = null;
  if (stopped) {
    // another harness that's ready; else what Settings says; else the one that ran out, with another
    // model
    selected =
      // the same harness on the other half (its plan for a key out of credit, its key for a plan used up)
      ready.find((o) => o.h.id === stopped.harness && o.auth !== failedOn)?.h.id ??
      ready.find((o) => o.h.id !== stopped.harness)?.h.id ??
      (settings ? 'settings' : null) ??
      ready.find((o) => o.h.id === stopped.harness)?.h.id ??
      null;
  } else if (own) selected = ready.some((o) => o.h.id === own.harness) ? own.harness : null;
  else selected = settings ? 'settings' : null;
  return { ready, settings, notes, selected, own: !!own };
}

/**
 * The chooser as it opens on a song whose newest exchange is `failed` (null: none that failed, or not
 * asked from this device). It carries that request on while there's something to carry it on with;
 * where there isn't (its only harness ran out), it's the chooser for the song's next requests, so
 * what the song runs with can still be changed.
 */
export function chooserFor(a: Told, project: string, failed: Failed | null, c: Clock): { o: Offers; carries: boolean } {
  const under = failed?.failed ? offers(a, project, failed, c) : null;
  return under && (under.ready.length || under.settings)
    ? { o: under, carries: true }
    : { o: offers(a, project, null, c), carries: false };
}

/**
 * Whether a failed reply offers "Continue with…": another harness is ready to take it, or the one that
 * ran out still has a model to run with. (What a song runs with can be chosen from the header's line at
 * any time; this is only what's worth offering under a failure.)
 */
export function canMove(o: Offers, failed: Failed): boolean {
  if (!failed.failed) return false;
  if (o.ready.some((r) => r.h.id !== failed.harness)) return true;
  // the same harness: on its other half, or (out of usage) another model
  const why = failed.stop?.why;
  return (
    (why === 'usage' || why === 'bad-key' || why === 'signed-out') && o.ready.some((r) => r.h.id === failed.harness)
  );
}

/** What's left to pick before Continue: a harness, or what one with no defaults needs chosen. Null: nothing. */
export function toPick(picked: Offer | 'settings' | null): string | null {
  if (!picked) return 'Pick a harness';
  if (picked === 'settings') return null;
  const missing = toChoose(picked.h, picked.model, picked.effort);
  return missing ? `Choose ${missing} first` : null;
}

/** The line under the chooser's menus: what's left for what's picked, then why the others aren't offered. */
export function chooserNote(
  picked: Offer | null,
  notes: readonly string[],
  c: Clock,
  spend: NonNullable<AgentSettings['usage']>['keys'] = undefined,
): { text: string; warn: boolean } | null {
  // on its key: what it spent through HO[LO] this month (a key has no limits here); on its plan, what's left
  if (picked?.auth === 'key') {
    const parts = [`${picked.h.name} on its API key: ${keySpendText(picked.h, spend).line}`, ...notes];
    return { text: `${parts.join('. ')}.`, warn: false };
  }
  const left = picked ? leftFor(picked.h, picked.model, picked.effort, c) : null;
  const parts = [...(left && picked ? [`${picked.h.name} ${left.say}`] : []), ...notes];
  return parts.length ? { text: `${parts.join('. ')}.`, warn: left?.level === 'out' } : null;
}

/** The choice a pick stands for: a harness with its model and effort, or null for Settings › Agent's again. */
export function choiceOf(picked: Offer | 'settings'): Choice | null {
  if (picked === 'settings') return null;
  const choice: Choice = { harness: picked.h.id, model: picked.model, effort: picked.effort };
  return takesKey(picked.h) ? { ...choice, auth: picked.auth } : choice;
}
