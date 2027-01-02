/**
 * `holo measure guide` reads no song: it answers with HO[LO] not running, a topic as a word or as
 * --topic, the agent's own words turned into the terminal's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolCommand } from '../src/tool-commands.ts';

const run = async (words: string[], flags: [string, string | true][] = []) => {
  const out: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((s: string) => {
    out.push(s);
  });
  const songId = vi.fn(async (): Promise<string> => {
    throw new Error('asked HO[LO] for the song');
  });
  await toolCommand({
    command: 'measure',
    words,
    flags: new Map(flags),
    base: 'http://127.0.0.1:1',
    author: 'test',
    middleC: 'C4',
    songId,
  });
  log.mockRestore();
  return { text: out.join('\n'), songId };
};

describe('holo measure guide', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says the guide without asking HO[LO] for anything', async () => {
    const { text, songId } = await run(['guide']);
    expect(text).toContain('A mixing pass, in order');
    expect(text).toContain('holo finish');
    expect(songId).not.toHaveBeenCalled();
  });

  it('takes a topic as a word or as --topic, and refuses one it has not', async () => {
    expect((await run(['guide', 'low-end'])).text).toContain('Mixing and mastering: low-end.');
    expect((await run(['guide'], [['topic', 'vocals']])).text).toContain('Mixing and mastering: vocals.');
    expect(JSON.parse((await run(['guide', 'eq'], [['json', true]])).text).text).toContain('Cut before boosting');
    await expect(run(['guide', 'loud'])).rejects.toThrow(/--topic must be one of/);
  });

  it('has the Mixing playbook as a topic, and opens as it always did without one', async () => {
    expect((await run(['guide', 'playbook'])).text).toContain('# The Mixing playbook');
    expect((await run(['guide'])).text).not.toContain('The Mixing playbook');
  });
});
