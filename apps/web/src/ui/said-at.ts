/**
 * When a message was sent, as its bubble says it, in the device's own way of writing times: "2:14 PM"
 * today, "Mon 2:14 PM" within the week, "Jan 2, 2:14 PM" before that, with its year when that's another.
 */
import type { Clock } from './harness-usage.ts';

const DAY = 86_400_000;

export function saidAt(at: number, c: Clock): string {
  const zone = c.timeZone ? { timeZone: c.timeZone } : {};
  const say = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(c.locale, { ...o, ...zone }).format(at);
  const day = (t: number) =>
    new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...zone }).format(t);
  const time = say({ hour: 'numeric', minute: '2-digit' });
  if (day(at) === day(c.now)) return time;
  // (not a week to the minute: then its day's name would be today's)
  if (at < c.now && c.now - at < 6 * DAY) return `${say({ weekday: 'short' })} ${time}`;
  const other = day(at).slice(0, 4) !== day(c.now).slice(0, 4);
  return `${say({ month: 'short', day: 'numeric', ...(other ? { year: 'numeric' } : {}) })}, ${time}`;
}

/**
 * The same in a word, for a line that has no room for more: "2:14 PM" today, "Yesterday", "Mon" within
 * the week, "Jan 2" before that, with its year when that's another.
 */
export function saidDay(at: number, c: Clock): string {
  const zone = c.timeZone ? { timeZone: c.timeZone } : {};
  const say = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(c.locale, { ...o, ...zone }).format(at);
  const day = (t: number) =>
    new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...zone }).format(t);
  if (day(at) === day(c.now)) return say({ hour: 'numeric', minute: '2-digit' });
  if (day(at) === day(c.now - DAY)) return 'Yesterday';
  if (at < c.now && c.now - at < 6 * DAY) return say({ weekday: 'short' });
  const other = day(at).slice(0, 4) !== day(c.now).slice(0, 4);
  return say({ month: 'short', day: 'numeric', ...(other ? { year: 'numeric' } : {}) });
}

/** The whole of it, for its title. */
export const saidAtFull = (at: number, c: Clock): string =>
  new Intl.DateTimeFormat(c.locale, {
    dateStyle: 'full',
    timeStyle: 'short',
    ...(c.timeZone ? { timeZone: c.timeZone } : {}),
  }).format(at);
