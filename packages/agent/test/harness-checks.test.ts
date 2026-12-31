import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checksReader } from '../src/harness/adapter.ts';
import {
  CHECKS_URL,
  formatChecks,
  type HarnessChecks,
  holoVersion,
  parseChecks,
  worksWith,
} from '../src/harness/checks.ts';

describe('the public record of what works with HO[LO]', () => {
  it('reads what it writes', () => {
    const checks = { codex: { '0.180.0': { '0.39.2': false, '0.39.3': true } }, cursor: {} };
    expect(parseChecks(formatChecks(checks, new Date(0)))).toEqual(checks);
  });

  it('leaves out what isn’t as it should be', () => {
    const raw = {
      format: 1,
      checks: {
        codex: { '0.180.0': { '0.39.3': 'yes', '0.39.2': false }, '<b>': { '0.39.3': true }, '0.181.0': [] },
        claude: 'none',
        another: { '1.0.0': { '0.39.3': true } },
      },
    };
    expect(parseChecks(JSON.stringify(raw))).toEqual({ codex: { '0.180.0': { '0.39.2': false } } });
  });

  it('is nothing when it can’t be read: another format, a page, too much', () => {
    for (const text of ['', '<html>', '[]', '{}', '{"format":2,"checks":{}}', '{"format":1}'])
      expect(parseChecks(text), text).toBeNull();
    expect(parseChecks(formatChecks({}, new Date(0)) + ' '.repeat(200_000))).toBeNull();
  });
});

describe('whether a harness’s version works with this HO[LO]', () => {
  it('goes by what was found with this HO[LO], or the nearest before it', () => {
    for (const [found, holo, works] of [
      // what stopped every request on Codex 0.178 and later, until HO[LO] 0.39.3
      [{ '0.39.2': false, '0.39.3': true }, '0.39.2', 'holo'],
      [{ '0.39.2': false, '0.39.3': true }, '0.39.3', 'yes'],
      [{ '0.39.2': false, '0.39.3': true }, '0.40.0', 'yes'],
      [{ '0.39.2': false, '0.39.3': true }, '0.38.0', 'holo'],
      // no HO[LO] works with it yet
      [{ '0.40.0': false }, '0.40.0', 'wait'],
      [{ '0.40.0': false }, '0.39.3', 'wait'],
      // a newer HO[LO] than it failed with: perhaps the one that fixed it, and not tried yet
      [{ '0.40.0': false }, '0.40.1', 'untried'],
      // out after this HO[LO] was the newest, and never known to fail
      [{ '0.41.0': true }, '0.40.0', 'yes'],
      // one that broke with a newer HO[LO] works with this one
      [{ '0.40.0': true, '0.41.0': false }, '0.40.0', 'yes'],
      [{ '0.40.0': true, '0.41.0': false }, '0.41.0', 'wait'],
      // by number, not by letter
      [{ '0.9.0': false, '0.10.0': true }, '0.10.1', 'yes'],
      [{}, '0.40.0', 'untried'],
      [undefined, '0.40.0', 'untried'],
    ] as const)
      expect(worksWith(found, holo), `${JSON.stringify(found)} with ${holo}`).toBe(works);
  });

  it('knows its own version', () => {
    expect(holoVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('reading the record', () => {
  let root = '';
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const one: HarnessChecks = { codex: { '0.180.0': { '0.39.3': true } } };
  const two: HarnessChecks = { codex: { '0.181.0': { '0.39.3': false } } };

  it('asks once for every harness, then once an hour, or when it’s asked afresh', async () => {
    root = mkdtempSync(join(tmpdir(), 'holo-checks-'));
    let t = 1_000_000;
    let says = one;
    const asked: string[] = [];
    const read = checksReader({
      root,
      now: () => t,
      fetchText: async (url) => {
        asked.push(url);
        return formatChecks(says, new Date(0));
      },
    });
    expect(await Promise.all([read(), read(), read(), read()])).toEqual([one, one, one, one]);
    says = two;
    t += 59 * 60_000;
    expect(await read()).toEqual(one);
    expect(asked).toEqual([CHECKS_URL]);
    expect(await read(true)).toEqual(two);
    t += 61 * 60_000;
    await read();
    expect(asked).toHaveLength(3);
  });

  it('keeps to what it last read when it can’t ask, for two weeks, and doesn’t keep trying', async () => {
    root = mkdtempSync(join(tmpdir(), 'holo-checks-'));
    let t = 1_000_000;
    let asked = 0;
    let page = formatChecks(one, new Date(0));
    const read = checksReader({
      root,
      now: () => t,
      fetchText: async () => {
        asked++;
        if (!page) throw new Error('offline');
        return page;
      },
    });
    await read();
    // offline, then a page that isn't the record
    for (const bad of ['', '<html>Not Found</html>']) {
      page = bad;
      t += 2 * 3_600_000;
      expect(await read()).toEqual(one);
      expect(await read()).toEqual(one);
    }
    expect(asked).toBe(3);
    t += 15 * 24 * 3_600_000;
    expect(await read()).toBeNull();
  });

  it('is nothing on a computer that never could', async () => {
    root = mkdtempSync(join(tmpdir(), 'holo-checks-'));
    const read = checksReader({ root, fetchText: () => Promise.reject(new Error('offline')) });
    expect(await read()).toBeNull();
  });
});
