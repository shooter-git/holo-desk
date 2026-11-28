/** What's typed to the agent, and a request on its way, kept on the device across a reload. */
import { describe, expect, it } from 'vitest';
import {
  forgetWords,
  heard,
  keepSending,
  keepTyped,
  lostNote,
  neverArrived,
  type Sending,
  typedOn,
  unanswered,
  wordsBack,
} from '../src/app/kept-words.ts';

function shelf() {
  const kept = new Map<string, string>();
  return {
    kept,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
}

const DAY = 24 * 60 * 60 * 1000;

describe('what’s typed', () => {
  it('is kept by song as it’s typed, and let go once the field is empty', () => {
    const s = shelf();
    expect(typedOn('prj_a', s)).toBe('');
    keepTyped('prj_a', 'make the bass', s);
    keepTyped('prj_a', 'make the bass warmer', s);
    keepTyped('prj_b', 'add strings', s);
    expect([typedOn('prj_a', s), typedOn('prj_b', s)]).toEqual(['make the bass warmer', 'add strings']);
    keepTyped('prj_a', '', s);
    expect([typedOn('prj_a', s), typedOn('prj_b', s)]).toEqual(['', 'add strings']);
    // nothing left to keep: nothing left in storage
    keepTyped('prj_b', '   ', s);
    expect(s.kept.size).toBe(0);
  });

  it('keeps the last twenty songs’, a week at most, and reads nothing from what isn’t its own', () => {
    const s = shelf();
    for (let i = 0; i < 25; i++) keepTyped(`prj_${i}`, `words ${i}`, s, 1000 + i);
    expect([typedOn('prj_24', s, 2000), typedOn('prj_5', s, 2000), typedOn('prj_4', s, 2000)]).toEqual([
      'words 24',
      'words 5',
      '',
    ]);
    expect(typedOn('prj_24', s, 1024 + 8 * DAY)).toBe('');
    s.setItem('holo:agent-words', '["not", "its", "shape"]');
    expect(typedOn('prj_24', s)).toBe('');
    s.setItem('holo:agent-words', '{"typed":[{"project":"prj_a","text":7,"at":1}]}');
    expect(typedOn('prj_a', s, 2)).toBe('');
    expect(typedOn('prj_a', null)).toBe('');
    // (no storage: nothing is kept, and nothing throws)
    keepTyped('prj_a', 'words', null);
  });

  it('doesn’t keep words too long for a browser’s storage, and lets go of what it had', () => {
    const s = shelf();
    keepTyped('prj_a', 'short', s);
    keepTyped('prj_a', 'x'.repeat(200_001), s);
    expect(typedOn('prj_a', s)).toBe('');
  });

  it('isn’t kept where storage refuses', () => {
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => undefined,
    };
    expect(() => keepTyped('prj_a', 'words', full)).not.toThrow();
    expect(keepSending({ project: 'prj_a', text: 'words', at: 1 }, full)).not.toBeNull();
  });
});

describe('a request on its way', () => {
  it('is kept until the host answers', () => {
    const s = shelf();
    const first = keepSending({ project: 'prj_a', text: 'add a bass', at: 5000 }, s, 100);
    const second = keepSending({ project: 'prj_a', text: 'and strings', at: 6000, files: 2 }, s, 200);
    keepSending({ project: 'prj_b', text: 'elsewhere', at: 7000 }, s, 300);
    expect(first).not.toBe(second);
    // oldest first, the song's own
    expect(unanswered('prj_a', s, 400).map((r) => [r.text, r.at, r.files])).toEqual([
      ['add a bass', 5000, 0],
      ['and strings', 6000, 2],
    ]);
    heard(first, s, 400);
    expect(unanswered('prj_a', s, 400).map((r) => r.text)).toEqual(['and strings']);
    heard(second, s, 400);
    heard(second, s, 400);
    heard(null, s, 400);
    expect(unanswered('prj_a', s, 400)).toEqual([]);
    expect(unanswered('prj_b', s, 400).map((r) => r.text)).toEqual(['elsewhere']);
  });

  it('is forgotten after a week, with its song’s when asked, and all of them when the device leaves', () => {
    const s = shelf();
    keepSending({ project: 'prj_a', text: 'old', at: 1 }, s, 1000);
    expect(unanswered('prj_a', s, 1000 + 8 * DAY)).toEqual([]);
    keepSending({ project: 'prj_a', text: 'one', at: 1 }, s, 2000);
    keepSending({ project: 'prj_b', text: 'two', at: 1 }, s, 2000);
    keepTyped('prj_a', 'typing', s, 2000);
    keepTyped('prj_b', 'typing too', s, 2000);
    forgetWords('prj_a', s, 2000);
    expect([unanswered('prj_a', s, 2000).length, typedOn('prj_a', s, 2000)]).toEqual([0, '']);
    expect([unanswered('prj_b', s, 2000).length, typedOn('prj_b', s, 2000)]).toEqual([1, 'typing too']);
    forgetWords(null, s, 2000);
    expect(s.kept.size).toBe(0);
  });

  it('keeps ten at most, and none with no storage', () => {
    const s = shelf();
    for (let i = 0; i < 12; i++) keepSending({ project: 'prj_a', text: `request ${i}`, at: i }, s, 100 + i);
    expect(unanswered('prj_a', s, 200).map((r) => r.text)).toEqual(
      Array.from({ length: 10 }, (_, i) => `request ${i + 2}`),
    );
    expect(keepSending({ project: 'prj_a', text: 'words', at: 1 }, null)).toBeNull();
  });
});

describe('the requests that never arrived', () => {
  const lost = (text: string, at: number, files = 0): Sending => ({
    id: `${text}-${at}`,
    project: 'prj_a',
    text,
    at,
    kept: at,
    files,
  });

  it('are those the song’s conversation doesn’t have', () => {
    const waiting = [lost('add a bass', 100_000), lost('and strings', 200_000)];
    // the host started the first (a little later, on its own clock); the second never reached it
    expect(neverArrived(waiting, [{ text: 'add a bass', at: 100_400 }]).map((s) => s.text)).toEqual(['and strings']);
    expect(neverArrived(waiting, [])).toEqual(waiting);
    expect(
      neverArrived(waiting, [
        { text: 'and strings', at: 230_000 },
        { text: 'add a bass', at: 100_000 },
      ]),
    ).toEqual([]);
  });

  it('aren’t taken for the same words said before', () => {
    // "again" was said an hour ago; this "again" never arrived
    expect(neverArrived([lost('again', 4_000_000)], [{ text: 'again', at: 400_000 }]).length).toBe(1);
    // the device's reckoning of the host's clock may be a little out
    expect(neverArrived([lost('again', 4_000_000)], [{ text: 'again', at: 3_970_000 }]).length).toBe(0);
  });

  it('are counted one for one: the same words sent twice, and one of them lost', () => {
    const twice = [lost('again', 100_000), lost('again', 105_000)];
    expect(neverArrived(twice, [{ text: 'again', at: 100_200 }]).length).toBe(1);
    expect(
      neverArrived(twice, [
        { text: 'again', at: 100_200 },
        { text: 'again', at: 105_300 },
      ]).length,
    ).toBe(0);
  });

  it('go back in the field before what was being typed: on one line in the bar, apart in the page', () => {
    const waiting = [lost('add a bass', 1), lost('and strings', 2)];
    expect(wordsBack(waiting, 'then a', true)).toBe('add a bass and strings then a');
    expect(wordsBack(waiting, 'then a', false)).toBe('add a bass\n\nand strings\n\nthen a');
    expect(wordsBack(waiting.slice(0, 1), '', false)).toBe('add a bass');
    expect(wordsBack([], 'only typed', true)).toBe('only typed');
  });

  it('are said under the field, with their files to add again', () => {
    expect(lostNote([])).toBe('');
    expect(lostNote([lost('a', 1)])).toBe('This request wasn’t sent before the page reloaded.');
    expect(lostNote([lost('a', 1), lost('b', 2)])).toBe('These requests weren’t sent before the page reloaded.');
    expect(lostNote([lost('a', 1, 2)])).toBe(
      'This request wasn’t sent before the page reloaded. The files that went with it need adding again.',
    );
  });
});
