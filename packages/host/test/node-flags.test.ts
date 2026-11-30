import { describe, expect, it } from 'vitest';
import { preloadFlags } from '../src/node-flags.ts';

describe('the preload flags passed on to child processes', () => {
  it('keeps --require and --import, in both spellings, with their values', () => {
    expect(preloadFlags(['--require', '/h/loader.cjs', '--disable-warning=ExperimentalWarning'])).toEqual([
      '--require',
      '/h/loader.cjs',
    ]);
    expect(preloadFlags(['-r', 'C:\\Users\\Jane\\HOLO\\loader.cjs'])).toEqual([
      '-r',
      'C:\\Users\\Jane\\HOLO\\loader.cjs',
    ]);
    expect(preloadFlags(['--require=/h/a.cjs', '--import=file:///h/b.mjs', '--import', 'x'])).toEqual([
      '--require=/h/a.cjs',
      '--import=file:///h/b.mjs',
      '--import',
      'x',
    ]);
  });

  it('leaves everything else behind', () => {
    // a checkout's `pnpm dev`: nothing to pass on, so its children start exactly as before
    expect(
      preloadFlags(['--env-file-if-exists=../../.env', '--disable-warning=ExperimentalWarning', '--watch']),
    ).toEqual([]);
    expect(preloadFlags([])).toEqual([]);
    // a flag without its value isn't one
    expect(preloadFlags(['--require'])).toEqual([]);
  });
});
