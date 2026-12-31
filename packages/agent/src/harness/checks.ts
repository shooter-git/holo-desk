/**
 * What HO[LO]'s own daily check found of each harness's versions (docs/agent-harnesses.md, "Checked before
 * users update"): .github/workflows/harness-check.yml tries each new one with the adapters of the released
 * HO[LO], and keeps what it found in one public file. Only versions and yes or no: no words to show.
 */
import { readFileSync } from 'node:fs';
import { HARNESS_IDS, type HarnessId } from './types.ts';

/** The file, on a pre-release of its own (it says nothing of a HO[LO] release, and never is the latest one). */
export const CHECKS_URL =
  'https://github.com/shooter-git/holo-desk/releases/download/harness-checks/harness-checks.json';

/** By HO[LO]'s version: whether the harness's version worked with it. */
export type VersionChecks = Record<string, boolean>;
/** By harness, by its version. */
export type HarnessChecks = Partial<Record<HarnessId, Record<string, VersionChecks>>>;

const FORMAT = 1;
/** The most it's read at: a few versions of each harness are kept, so it never comes near. */
const BYTES_MOST = 200_000;
const VERSION = /^\d[\w.-]{0,79}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Read the file: what isn't as it should be is left out; null when it isn't one this HO[LO] reads. */
export function parseChecks(text: string): HarnessChecks | null {
  if (text.length > BYTES_MOST) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw) || raw.format !== FORMAT || !isObject(raw.checks)) return null;
  const checks: HarnessChecks = {};
  for (const id of HARNESS_IDS) {
    const versions = raw.checks[id];
    if (!isObject(versions)) continue;
    const kept: Record<string, VersionChecks> = {};
    for (const [version, by] of Object.entries(versions)) {
      if (!VERSION.test(version) || !isObject(by)) continue;
      const known = Object.entries(by).filter(
        (e): e is [string, boolean] => VERSION.test(e[0]) && typeof e[1] === 'boolean',
      );
      if (known.length) kept[version] = Object.fromEntries(known);
    }
    checks[id] = kept;
  }
  return checks;
}

/** This HO[LO]'s own version. */
export function holoVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '';
  } catch {
    return '';
  }
}

const numbers = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
const compare = (a: string, b: string) => {
  const [x, y] = [numbers(a), numbers(b)];
  return (x[0] ?? 0) - (y[0] ?? 0) || (x[1] ?? 0) - (y[1] ?? 0) || (x[2] ?? 0) - (y[2] ?? 0);
};

/**
 * Whether a harness's version works with this HO[LO] (`holo`), from what was found of it:
 * - `yes`;
 * - `wait`: it doesn't, nor with any newer HO[LO] so far;
 * - `holo`: it doesn't, and does with a newer HO[LO];
 * - `untried`: it can't be told. It was never tried, or only failed with an older HO[LO] than this one.
 * Every version is tried the day it's out, with the HO[LO] released then. So one that was first tried with a
 * newer HO[LO] than this and works there isn't known to need it: it's taken to work.
 */
export function worksWith(found: VersionChecks | undefined, holo: string): 'yes' | 'wait' | 'holo' | 'untried' {
  const tried = Object.entries(found ?? {}).sort(([a], [b]) => compare(a, b));
  const until = tried.filter(([v]) => compare(v, holo) <= 0).at(-1);
  const later = tried.filter(([v]) => compare(v, holo) > 0);
  const nearest = until ?? later[0];
  if (!nearest) return 'untried';
  const [version, works] = nearest;
  if (works) return 'yes';
  if (later.some(([, w]) => w)) return 'holo';
  return compare(version, holo) < 0 ? 'untried' : 'wait';
}

/** Write it. */
export const formatChecks = (checks: HarnessChecks, at: Date): string =>
  `${JSON.stringify({ format: FORMAT, at: at.toISOString(), checks }, null, 1)}\n`;
