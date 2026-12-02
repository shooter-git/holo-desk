/**
 * A harness's API key in Settings › Agent, beside its plan: whether it takes one, which of the two it uses
 * ("Uses: Its plan | API key"), where its provider makes keys and says what they've spent, and what the
 * requests on it spent through HO[LO] this month. Tried on its own in a test (harness-keys.test.ts).
 *
 * The key itself never comes back to the studio: the host says only its last four characters.
 */
import type { AgentSettings, Auth, HarnessId, HarnessInfo, KeySpend } from '../app/agent.ts';
import { tokenCount } from './harness-usage.ts';

type KeyHarness = Exclude<HarnessId, 'cursor'>;

/** Whether a harness takes an API key: Cursor's own key is only another sign-in to its plan. */
export const takesKey = (h: Pick<HarnessInfo, 'id'>): h is Pick<HarnessInfo, 'id'> & { id: KeyHarness } =>
  h.id !== 'cursor';

/** Whose key each takes, where one is made, and where what it spent is said. */
export const KEY_PROVIDERS: Readonly<
  Record<
    KeyHarness,
    { provider: string; keyName: string; keys: string; keysName: string; usage: string; usageName: string }
  >
> = {
  claude: {
    provider: 'Anthropic',
    keyName: 'Anthropic',
    keys: 'https://console.anthropic.com/settings/keys',
    keysName: 'the Claude Console',
    usage: 'https://console.anthropic.com/usage',
    usageName: 'the Claude Console',
  },
  codex: {
    provider: 'OpenAI',
    keyName: 'OpenAI',
    keys: 'https://platform.openai.com/api-keys',
    keysName: 'platform.openai.com',
    usage: 'https://platform.openai.com/usage',
    usageName: 'OpenAI’s usage page',
  },
  antigravity: {
    provider: 'Google',
    keyName: 'Gemini',
    keys: 'https://aistudio.google.com/app/apikey',
    keysName: 'Google AI Studio',
    usage: 'https://aistudio.google.com/usage',
    usageName: 'Google AI Studio',
  },
};

/** "an Anthropic API key", "a Google API key". */
export const aKey = (provider: string) => `${/^[AEIOU]/.test(provider) ? 'an' : 'a'} ${provider} API key`;

export interface Uses {
  /** Its plan can be had: it's signed in (or not known to be signed out). */
  plan: boolean;
  /** A key is kept for it on the host. */
  key: boolean;
  /** What its requests are billed to now: Settings' choice where that can be had, else the one that can. */
  auth: Auth;
}

/**
 * Its plan and its key, for a harness that takes keys and is installed (null otherwise): which can be had,
 * and which a request uses now, as the host picks it: Settings' choice, whether or not it can be had (it's
 * refused then, never swapped: a plan's lapsed sign-in doesn't spend a key nobody chose); with nothing
 * chosen, the plan where it's signed in, else the key.
 */
export function usesOf(h: HarnessInfo, auths: AgentSettings['auths']): Uses | null {
  if (!h.found || !takesKey(h)) return null;
  const plan = h.signedIn !== false;
  const key = !!h.key;
  const set = auths?.[h.id];
  const auth: Auth = set ?? (plan ? 'plan' : key ? 'key' : 'plan');
  return { plan, key, auth };
}

/** A month's day as the providers' months go, in UTC ("1 Dec"). */
const day = (at: number) =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(/\.$/, '');

/** Dollars, to the cent (a tenth of a cent shows as "under $0.01"). */
export function dollars(n: number): string {
  if (n > 0 && n < 0.005) return 'under $0.01';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * What the requests on a harness's key spent through HO[LO] since the month began, in a few words: its
 * cost where the harness says one (Claude Code), else its tokens; and the same, short, for a folded line.
 */
export function keySpendText(
  h: Pick<HarnessInfo, 'id'>,
  spend: { since: number; rows: readonly KeySpend[] } | undefined,
): { line: string; short: string | null } {
  const since = spend ? day(spend.since) : null;
  const mine = spend?.rows.find((r) => r.harness === h.id);
  if (!mine?.requests)
    return { line: since ? `Nothing through HO[LO] since ${since}` : 'Nothing through HO[LO] this month', short: null };
  if (mine.cost !== undefined)
    return { line: `${dollars(mine.cost)} through HO[LO] since ${since}`, short: `${dollars(mine.cost)} this month` };
  const tokens = `${tokenCount(mine.input + mine.cached)} tokens in, ${tokenCount(mine.output)} out`;
  return {
    line: `${tokens} through HO[LO] since ${since}`,
    short: `${tokenCount(mine.input + mine.cached + mine.output)} tokens this month`,
  };
}

/**
 * Whether a key may be added from this page: one that came over https, or from the computer itself (the
 * browser's own word, `isSecureContext`). The host refuses one sent another way: it could be read on it.
 */
export function canAddKeyHere(w: { isSecureContext?: boolean } = globalThis as { isSecureContext?: boolean }): boolean {
  return w.isSecureContext === true;
}
