import { describe, expect, it } from 'vitest';
import { formatChecks, parseChecks } from '../src/harness/checks.ts';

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
