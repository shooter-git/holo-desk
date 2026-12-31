/**
 * What HO[LO]'s own daily check found of each harness's versions (docs/agent-harnesses.md, "Checked before
 * users update"): .github/workflows/harness-check.yml tries each new one with the adapters of the released
 * HO[LO], and keeps what it found in one public file. Only versions and yes or no: no words to show.
 */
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

/** Write it. */
export const formatChecks = (checks: HarnessChecks, at: Date): string =>
  `${JSON.stringify({ format: FORMAT, at: at.toISOString(), checks }, null, 1)}\n`;
