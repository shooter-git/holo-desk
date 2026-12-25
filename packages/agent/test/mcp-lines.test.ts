/** How serveStdio reads its messages: a line each, ended by "\n" alone, however the bytes come. */
import { PassThrough } from 'node:stream';
import { newProject } from '@holo/session';
import { describe, expect, it } from 'vitest';
import { fakeJobApi } from '../src/api.ts';
import { serveStdio } from '../src/mcp.ts';
import { newMemory, type Tool } from '../src/tools/common.ts';

/** A tool that says back what it was given. */
const echo: Tool = {
  name: 'echo',
  kind: 'see',
  summary: 'Say it back.',
  args: [{ name: 'text', type: 'string', describe: 'What to say' }],
  run: async (_ctx, args) => ({ text: String(args.text) }),
};

const call = (id: number, text: string) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'echo', arguments: { text } } });

interface Answer {
  id: number | null;
  result?: { content: { text: string }[] };
  error?: { code: number };
}

/** What the server answers to these pieces of input, a chunk each, until its input has ended. */
async function answers(chunks: (string | Buffer)[]): Promise<Answer[]> {
  const input = new PassThrough();
  let out = '';
  const served = serveStdio({
    tools: [echo],
    ctx: { api: fakeJobApi(newProject('Lines')), middleC: 'C4', memory: newMemory() },
    input,
    write: (text) => {
      out += text;
    },
  });
  for (const chunk of chunks) {
    input.write(chunk);
    await new Promise((ok) => setImmediate(ok));
  }
  input.end();
  await served;
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Answer);
}

/** Each answer's id and the text it said back. */
const said = (list: Answer[]) => list.map((a) => [a.id, a.result?.content[0]?.text]);

describe('the messages serveStdio reads', () => {
  it('are whole with U+2028, U+2029 or U+0085 in them, which JSON holds as they are', async () => {
    for (const c of ['\u2028', '\u2029', '\u0085']) {
      const text = `Verse one${c}Verse two`;
      // (raw in the message, not escaped: that's what a client sends)
      expect(call(7, text)).toContain(c);
      expect(said(await answers([`${call(7, text)}\n`, `${call(8, 'after')}\n`]))).toEqual([
        [7, text],
        [8, 'after'],
      ]);
    }
  });

  it('are whole when a character comes split over two chunks', async () => {
    const text = 'Señor 𝄞 —\u2028よ';
    const bytes = Buffer.from(`${call(1, text)}\n`);
    // a byte at a time
    expect(said(await answers([...bytes].map((b) => Buffer.from([b]))))).toEqual([[1, text]]);
  });

  it('end at "\\n" and "\\r\\n", several to a chunk or one over several, with blank lines ignored', async () => {
    const [a, b, c] = [call(1, 'a'), call(2, 'b'), call(3, 'c')];
    const all = [
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ];
    expect(said(await answers([`${a}\n${b}\n${c}\n`]))).toEqual(all);
    expect(said(await answers([`${a}\r\n${b}\r`, `\n${c}\r\n`]))).toEqual(all);
    expect(said(await answers([`\n\r\n  \n${a}\n\n${b.slice(0, 20)}`, b.slice(20), `\n${c}\n\n`]))).toEqual(all);
  });

  it('count without an ending when the input ends there', async () => {
    expect(said(await answers([`${call(1, 'a')}\n${call(2, 'last')}`]))).toEqual([
      [1, 'a'],
      [2, 'last'],
    ]);
    expect(said(await answers([`${call(1, 'last')}\r`]))).toEqual([[1, 'last']]);
    expect(await answers([])).toEqual([]);
  });

  it('may be several MB long', async () => {
    const text = 'la '.repeat(2_000_000);
    const message = `${call(1, text)}\n`;
    const chunks: string[] = [];
    for (let i = 0; i < message.length; i += 65_536) chunks.push(message.slice(i, i + 65_536));
    const [first, ...rest] = await answers([...chunks, `${call(2, 'after')}\n`]);
    expect(first?.id).toBe(1);
    expect(first?.result?.content[0]?.text === text).toBe(true);
    expect(said(rest)).toEqual([[2, 'after']]);
  });

  it('that aren’t JSON are answered as such, and the next is read', async () => {
    const list = await answers(['{nope\n', `${call(2, 'after')}\n`]);
    expect(list[0]).toMatchObject({ id: null, error: { code: -32700 } });
    expect(said(list.slice(1))).toEqual([[2, 'after']]);
  });
});
