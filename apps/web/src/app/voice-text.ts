/**
 * The words around a request spoken into the bar's mic (app/voice.ts): why the microphone can't be had,
 * how long things are, the words put in where the caret was, a melody's `[melody k]` taken out with its
 * file, a take's words taken out to record it again, and what a melody's chip says.
 */
import type { VoiceMelody } from './voice.ts';

/** Why the microphone can't be had, said plainly; `secure`: the page may ask for it at all. */
export function micError(err: unknown, secure = true): string {
  if (!secure) return 'The microphone needs HO[LO] opened over https (Tailscale gives it that) or on its own computer';
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Allow the microphone for this site in the browser’s settings, then try again';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found';
  if (name === 'NotReadableError') return 'The microphone couldn’t be opened: another app may be using it';
  const message = err instanceof Error ? err.message : String(err);
  return `The microphone couldn’t be opened (${message})`;
}

/** A length as the strip and the chips say it: 0:07, 1:52. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Words put in where the caret is, a space either side where they'd run into what's there: the new text,
 * and where the caret goes (after them).
 */
export function withWords(text: string, caret: number, words: string): { text: string; caret: number } {
  const said = words.trim();
  if (!said) return { text, caret };
  const at = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  return { text: `${before}${lead}${said}${tail}${after}`, caret: at + lead.length + said.length };
}

/** The text with a melody's `[melody k]` taken out (its file taken off), the spaces around it tidied. */
export function withoutMelody(text: string, index: number): string {
  return text
    .replace(new RegExp(`\\s*\\[melody ${index}\\]`, 'g'), '')
    .replace(/ {2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .trim();
}

/**
 * The text with a take's words taken out (Record again): where they're still as they were put in, they go
 * with a space beside them; where they've been changed since, only the take's `[melody k]`s go, and what
 * was typed over them stays.
 */
export function withoutWords(text: string, said: string, melodies: readonly number[]): string {
  const words = said.trim();
  const at = words ? text.indexOf(words) : -1;
  if (at >= 0) {
    const before = text.slice(0, at);
    const after = text.slice(at + words.length);
    // (the space put in beside them goes too)
    return (
      before.endsWith(' ') && (after === '' || after.startsWith(' '))
        ? before.slice(0, -1) + after
        : before + (before === '' ? after.replace(/^ /, '') : after)
    ).trimEnd();
  }
  return melodies.reduce((t, k) => withoutMelody(t, k), text);
}

/** A file's length, to the nearest second: 0:04 for 3.9 s (a clock running says 0:03 then). */
export const lengthOf = (seconds: number) => clock(Math.round(seconds) * 1000);

/** What a melody's chip says: "Melody 1 · 0:04" (how long it is). */
export const melodyChipName = (m: Pick<VoiceMelody, 'index' | 'start' | 'end'>) =>
  `Melody ${m.index} · ${lengthOf(m.end - m.start)}`;
