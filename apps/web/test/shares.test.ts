import { describe, expect, it } from 'vitest';
import type { Creation, ProjectRow } from '../src/app/api.ts';
import { type Share, type ShareState, shareSteps, shareWords } from '../src/app/shares.ts';
import { groupSongs, shareOf } from '../src/app/songs.ts';
import { waitingText } from '../src/ui/Songs.tsx';

const share = (state: ShareState, over: Partial<Share> = {}): Share => ({
  state,
  title: 'Moon Garden',
  on: 'laptop',
  ...over,
});
const words = (state: ShareState, over: Partial<Share> = {}) => shareWords(share(state, over), () => 'Tuesday');

describe('how an experience on another computer stands, in words', () => {
  it('says what is happening and that the songs are safe, never a setting’s name', () => {
    expect(words('connected')).toMatchObject({ line: 'Connected to laptop', means: '', fix: null });
    expect(words('offline', { seen: 1 }).line).toBe('laptop is offline, last here Tuesday');
    expect(words('missing').line).toBe('laptop can’t find the Moon Garden folder');
    for (const s of ['stopped', 'left', 'missing', 'unlinked'] as const)
      expect(words(s).means).toMatch(/^Its songs are safe here/);
    expect(words('unlinked', { on: null }).line).toBe('Not connected to its computer right now');
  });

  it('offers Share again only for one stopped here, and steps for the rest', () => {
    expect(words('stopped').fix).toBe('share');
    for (const s of ['offline', 'left', 'missing', 'unlinked'] as const) {
      expect(words(s).fix).toBe('steps');
      expect(shareSteps(share(s), 'http://studio').run).toBe('holo link http://studio');
    }
    expect(shareSteps(share('missing'), '').steps[0]).toMatch(/connects by itself/);
  });

  it('counts the songs waiting to go there', () => {
    expect(words('offline', { waiting: 1 }).waiting).toBe('1 song is waiting to go to laptop.');
    expect(words('left', { waiting: 3 }).waiting).toBe('3 songs are waiting to go to laptop.');
    expect(words('offline').waiting).toBe('');
    expect(waitingText({ waitingFor: 'laptop' })).toBe('waiting for laptop');
    expect(waitingText({ waitingFor: '' })).toBe('waiting for the runner');
    expect(waitingText({})).toBe('');
  });

  it('knows an experience whose computer was unlinked by its title, and one on HO[LO]’s own disk has nothing to say', () => {
    const row = (id: string, creation: string, creationId: string, waitingFor?: string) =>
      ({
        id,
        title: id,
        creation,
        creationId,
        modified: '2026-01-01',
        ...(waitingFor ? { waitingFor } : {}),
      }) as ProjectRow;
    const here = { id: 'exp_here', name: 'here', title: 'Here', pieces: [] } as unknown as Creation;
    const there = { ...here, id: 'exp_there', name: 'there', title: 'There', on: 'laptop', state: 'left' } as Creation;
    const groups = groupSongs(
      [row('a', 'moon-garden', 'exp_moon'), row('b', 'there', 'exp_there', 'laptop'), row('c', 'here', 'exp_here')],
      [here, there],
      [{ id: 'exp_moon', title: 'Moon Garden', computer: 'old-laptop' }],
    );
    const of = (title: string) => {
      const g = groups.find((x) => x.title === title);
      return g && shareOf(g);
    };
    expect(of('Moon Garden')).toMatchObject({ state: 'unlinked', on: 'old-laptop' });
    expect(of('There')).toMatchObject({ state: 'left', on: 'laptop', waiting: 1 });
    expect(of('Here')).toBeNull();
    expect(of('Your songs')).toBeNull();
  });
});
