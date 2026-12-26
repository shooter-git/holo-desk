/** How a plugin helper's answers are read, with a stand-in that speaks its JSON lines (no plugin, nothing built). */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { Helper } from '../src/plugins/helper.ts';

const work = mkdtempSync(join(tmpdir(), 'holo-helper-lines-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Says it's ready, then answers each message with its own text, a few bytes at a time or all at once. */
const script = join(work, 'helper.mjs');
writeFileSync(
  script,
  `process.stdout.write('{"ev":"ready"}\\r\\n');
let parts = [];
process.stdin.on('data', (chunk) => {
  parts.push(chunk);
  if (!chunk.includes(10)) return;
  let rest = Buffer.concat(parts);
  for (let i = rest.indexOf(10); i >= 0; i = rest.indexOf(10)) {
    const { id, op, text } = JSON.parse(rest.subarray(0, i).toString());
    rest = rest.subarray(i + 1);
    if (op === 'quit') process.exit(0);
    const out = Buffer.from(JSON.stringify({ id, text }) + '\\n' + JSON.stringify({ ev: 'param', text }) + '\\n');
    const size = op === 'slowly' ? 5 : out.length;
    for (let at = 0; at < out.length; at += size) process.stdout.write(out.subarray(at, at + size));
  }
  parts = [rest];
});
`,
);

it('reads an answer whole when a plugin’s words hold a line separator, or are several MB long', async () => {
  const log: string[] = [];
  const h = await Helper.start({ exe: process.execPath, args: [script], slots: 1, log: (l) => log.push(l) });
  try {
    const events: unknown[] = [];
    h.on('event', (e) => events.push(e));
    const texts = ['Dry\u2028Wet', 'Dry\u2029Wet', 'plain', 'Größe\u2028♯'];
    for (const text of texts) {
      expect((await h.call('text', { text }, 10_000)).text).toBe(text);
      expect((await h.call('slowly', { text }, 10_000)).text).toBe(text);
    }
    const state = 'QUJD'.repeat(1_000_000);
    expect((await h.call('text', { text: state }, 45_000)).text === state).toBe(true);
    // (the events said between the answers came whole too)
    expect(events.slice(0, 8)).toEqual(texts.flatMap((text) => [text, text]).map((text) => ({ ev: 'param', text })));
    expect(log).toEqual([]);
  } finally {
    await h.quit();
  }
}, 60_000);
