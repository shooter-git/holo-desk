import { describe, expect, it } from 'vitest';
import { saidAt, saidAtFull, saidDay } from '../src/ui/said-at.ts';

// (a Wednesday, 15:00)
const now = Date.UTC(2099, 0, 7, 15, 0);
const c = { now, locale: 'en-US', timeZone: 'UTC' };
// (newer browsers put a narrow space before AM and PM)
const plain = (s: string) => s.replace(/ /g, ' ');

describe('when a message was sent', () => {
  it('is its time today, its day within the week, its date before that', () => {
    expect(plain(saidAt(Date.UTC(2099, 0, 7, 14, 14), c))).toBe('2:14 PM');
    expect(plain(saidAt(Date.UTC(2099, 0, 6, 23, 59), c))).toBe('Tue 11:59 PM');
    expect(plain(saidAt(Date.UTC(2099, 0, 1, 16, 0), c))).toBe('Thu 4:00 PM');
    expect(plain(saidAt(Date.UTC(2099, 0, 1, 9, 5), c))).toBe('Jan 1, 9:05 AM');
    expect(plain(saidAt(Date.UTC(2098, 11, 24, 9, 5), c))).toBe('Dec 24, 2098, 9:05 AM');
  });
  it('is a word on a folded line', () => {
    expect(plain(saidDay(Date.UTC(2099, 0, 7, 14, 14), c))).toBe('2:14 PM');
    expect(saidDay(Date.UTC(2099, 0, 6, 0, 1), c)).toBe('Yesterday');
    expect(saidDay(Date.UTC(2099, 0, 5, 23, 59), c)).toBe('Mon');
    expect(saidDay(Date.UTC(2099, 0, 1, 9, 5), c)).toBe('Jan 1');
    expect(saidDay(Date.UTC(2098, 11, 24, 9, 5), c)).toBe('Dec 24, 2098');
  });
  it('is written the device’s way, and in full in its title', () => {
    expect(saidAt(Date.UTC(2099, 0, 7, 14, 14), { ...c, locale: 'en-GB' })).toBe('14:14');
    expect(plain(saidAtFull(Date.UTC(2099, 0, 7, 14, 14), c))).toBe('Wednesday, January 7, 2099 at 2:14 PM');
  });
});
