/**
 * A harness's API key beside its plan in Settings › Agent: which it uses, what's said of the key (never
 * the key: the host says its last four characters), what it spent this month, and where a key may be added.
 */
import { describe, expect, it } from 'vitest';
import type { HarnessInfo } from '../src/app/agent.ts';
import { aKey, canAddKeyHere, dollars, keySpendText, takesKey, usesOf } from '../src/ui/harness-keys.ts';
import { harnessRow, rowStates } from '../src/ui/harness-row.ts';
import { brief } from '../src/ui/harness-usage.ts';

const claude = (more: Partial<HarnessInfo> = {}): HarnessInfo => ({
  id: 'claude',
  name: 'Claude Code',
  found: true,
  sealed: true,
  signedIn: true,
  version: '2.1.322',
  ...more,
});
const MONTH = Date.UTC(2026, 11, 1, 12);

describe('a harness’s API key in Settings › Agent', () => {
  it('is taken by every harness but Cursor', () => {
    expect(takesKey({ id: 'claude' })).toBe(true);
    expect(takesKey({ id: 'antigravity' })).toBe(true);
    expect(takesKey({ id: 'cursor' })).toBe(false);
    expect(aKey('Anthropic')).toBe('an Anthropic API key');
    expect(aKey('Gemini')).toBe('a Gemini API key');
  });

  it('uses Settings’ choice, never swapped for the other; with none, the plan where signed in, else the key', () => {
    const keyed = claude({ key: { ends: 'Qx4F' } });
    expect(usesOf(keyed, {})).toEqual({ plan: true, key: true, auth: 'plan' });
    expect(usesOf(keyed, { claude: 'key' })).toEqual({ plan: true, key: true, auth: 'key' });
    // the plan chosen and signed out: still the plan (a request is refused, saying to use the key)
    expect(usesOf(claude({ signedIn: false, key: { ends: 'Qx4F' } }), { claude: 'plan' })).toEqual({
      plan: false,
      key: true,
      auth: 'plan',
    });
    // nothing chosen, signed out with a key: the key
    expect(usesOf(claude({ signedIn: false, key: { ends: 'Qx4F' } }), {})?.auth).toBe('key');
    // nothing to say for Cursor, or one not installed
    expect(usesOf({ ...claude(), id: 'cursor', name: 'Cursor' }, {})).toBeNull();
    expect(usesOf(claude({ found: false }), {})).toBeNull();
  });

  it('makes a harness that’s signed out but has a key one that can be picked, and says so', () => {
    const keyOnly = claude({ signedIn: false, key: { ends: 'Qx4F' } });
    const v = harnessRow(keyOnly, undefined, false);
    expect(v.use).toBe('use');
    expect(rowStates(v).map((s) => s.text)).toEqual(['2.1.322', 'Signed out', 'API key']);
    expect(rowStates(harnessRow(claude({ key: { ends: 'Qx4F' } }), undefined, false)).map((s) => s.text)).toEqual([
      '2.1.322',
      'Signed in',
      'Plan and API key',
    ]);
    // signed out with no key: not yet
    expect(harnessRow(claude({ signedIn: false }), undefined, false).use).toBeNull();
    // folded, on its key: that, and what it spent
    expect(brief(v, null, { spent: '$41.20 this month' })).toEqual({ text: 'API key · $41.20 this month' });
    expect(brief(v, null, { spent: null })).toEqual({ text: 'API key' });
    expect(brief(v, null)).toEqual({ text: 'Signed out' });
  });

  it('says what requests on the key spent through HO[LO] this month: dollars where said, else tokens', () => {
    const rows = [
      { harness: 'claude' as const, requests: 3, input: 100, cached: 900, output: 50, cost: 41.2 },
      { harness: 'codex' as const, requests: 2, input: 1_000_000, cached: 200_000, output: 40_000 },
    ];
    expect(keySpendText({ id: 'claude' }, { since: MONTH, rows })).toEqual({
      line: '$41.20 through HO[LO] since 1 Dec',
      short: '$41.20 this month',
    });
    expect(keySpendText({ id: 'codex' }, { since: MONTH, rows })).toEqual({
      line: '1.2M tokens in, 40k out through HO[LO] since 1 Dec',
      short: '1.2M tokens this month',
    });
    expect(keySpendText({ id: 'antigravity' }, { since: MONTH, rows })).toEqual({
      line: 'Nothing through HO[LO] since 1 Dec',
      short: null,
    });
    expect(dollars(0.001)).toBe('under $0.01');
    expect(dollars(1234.5)).toBe('$1,234.50');
  });

  it('may be added only from a page the browser counts as secure (https, or the host’s own computer)', () => {
    expect(canAddKeyHere({ isSecureContext: true })).toBe(true);
    expect(canAddKeyHere({ isSecureContext: false })).toBe(false);
    expect(canAddKeyHere({})).toBe(false);
  });
});
