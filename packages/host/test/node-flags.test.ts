import { afterEach, describe, expect, it } from 'vitest';
import { loaderFlags } from '../src/node-flags.ts';

const KEY = Symbol.for('holo.loader');
const global = globalThis as Record<symbol, unknown>;
afterEach(() => {
  delete global[KEY];
});

describe('the flags a Node child of HO[LO] is started with', () => {
  it('are none without the loader (a checkout, the Docker image), whatever else this process was started with', () => {
    expect(loaderFlags()).toEqual([]);
  });

  it('are the loader, by the absolute path it recorded, once it has run', () => {
    global[KEY] = 'C:\\Users\\Jane\\AppData\\Local\\HOLO\\versions\\1.0.0\\packages\\host\\src\\loader.cjs';
    expect(loaderFlags()).toEqual([
      '--require',
      'C:\\Users\\Jane\\AppData\\Local\\HOLO\\versions\\1.0.0\\packages\\host\\src\\loader.cjs',
    ]);
  });
});
