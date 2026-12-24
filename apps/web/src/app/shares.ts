/**
 * How an experience on another computer stands, in words: whether its computer is connected, away, or
 * linked and not sharing it, and what that means for its songs. Songs and Settings › Other devices say
 * the same ones.
 */

/** As the host says it (links.ts there); `unlinked`: its computer was unlinked, or was never known. */
export type ShareState = 'connected' | 'offline' | 'stopped' | 'missing' | 'left' | 'unlinked';

export interface Share {
  state: ShareState;
  /** The experience's title. */
  title: string;
  /** Its computer's name, when it's known. */
  on: string | null;
  /** When its computer was last here (ms). */
  seen?: number | null;
  /** Songs waiting to be sent into it. */
  waiting?: number;
}

export interface ShareWords {
  /** Beside its name, when all there is room for is a word or two. */
  short: string;
  /** What's happening. */
  line: string;
  /** What it means for the songs here, unless everything's as it should be. */
  means: string;
  /** Songs waiting to go in ('' for none). */
  waiting: string;
  /** The same in two words, where the computer is named already. */
  waits: string;
  /** What makes it connected again: a button here, or something to do on its computer (null: nothing to do). */
  fix: 'share' | 'steps' | null;
}

export function shareWords(s: Share, when: (ms: number) => string): ShareWords {
  const { on, title } = s;
  const n = s.waiting ?? 0;
  const waits = n ? `${n === 1 ? '1 song' : `${n} songs`} waiting` : '';
  const waiting = n ? `${n === 1 ? '1 song is' : `${n} songs are`} waiting to go ${on ? `to ${on}` : 'in'}.` : '';
  const safe = 'Its songs are safe here';
  switch (s.state) {
    case 'connected':
      return { short: on ? `on ${on}` : '', line: `Connected to ${on}`, means: '', waiting, waits, fix: null };
    case 'offline':
      return {
        short: 'offline',
        line: `${on} is offline${s.seen ? `, last here ${when(s.seen)}` : ''}`,
        means: 'Keep working: what you send goes in when it’s back.',
        waiting,
        waits,
        fix: 'steps',
      };
    case 'stopped':
      return {
        short: 'not shared',
        line: `Sharing from ${on} is stopped`,
        means: `${safe}, and what you send waits until it’s shared again.`,
        waiting,
        waits,
        fix: 'share',
      };
    case 'left':
      return {
        short: 'not shared',
        line: `Not shared from ${on} right now`,
        means: `${safe}, and what you send waits until it’s shared again.`,
        waiting,
        waits,
        fix: 'steps',
      };
    case 'missing':
      return {
        short: 'folder not found',
        line: `${on} can’t find the ${title} folder`,
        means: `${safe}, and what you send waits until the folder is back.`,
        waiting,
        waits,
        fix: 'steps',
      };
    case 'unlinked':
      return {
        short: 'not connected',
        line: on ? `${on} isn’t linked here any more` : 'Not connected to its computer right now',
        means: `${safe}. Link its computer again to send to it.`,
        waiting,
        waits,
        fix: 'steps',
      };
  }
}

/** What to do on its computer, and the line to run there. */
export function shareSteps(s: Share, studio: string): { steps: string[]; run: string } {
  const there = s.on ? `On ${s.on}` : `On the computer with ${s.title}’s music`;
  const run = `holo link ${studio}`;
  switch (s.state) {
    case 'offline':
      return {
        steps: [
          `Turn ${s.on} on, sign in, and check that it’s on your network: it connects by itself.`,
          'Still offline after a minute? Run this there, in any folder:',
        ],
        run,
      };
    case 'missing':
      return {
        steps: [
          'Put the folder back where it was: it connects by itself.',
          `Moved it on purpose? ${there}, open a terminal in its new place and run:`,
        ],
        run,
      };
    default:
      return { steps: [`${there}, open a terminal in the ${s.title} folder and run:`], run };
  }
}
