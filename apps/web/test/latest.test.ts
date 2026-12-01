import { describe, expect, it } from 'vitest';
import { Latest } from '../src/audio/latest.ts';

describe('the latest job for a key (a space made from a pack)', () => {
  it('is the one asked for last: an older one coming back after is dropped', () => {
    const jobs = new Latest();
    const first = jobs.next('file:mine-x/Hall@48000');
    const second = jobs.next('file:mine-x/Hall@48000');
    expect(jobs.is('file:mine-x/Hall@48000', first)).toBe(false);
    expect(jobs.is('file:mine-x/Hall@48000', second)).toBe(true);
  });

  it('is none once the key is let go of (its pack another install): the one asked for again is', () => {
    const jobs = new Latest();
    const old = jobs.next('file:mine-x/Hall@48000');
    jobs.forget('file:mine-x/Hall@48000');
    expect(jobs.is('file:mine-x/Hall@48000', old)).toBe(false);
    const again = jobs.next('file:mine-x/Hall@48000');
    expect(jobs.is('file:mine-x/Hall@48000', again)).toBe(true);
    expect(jobs.is('file:mine-x/Hall@48000', old)).toBe(false);
  });
});
