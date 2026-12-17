/** What Settings › Audio says of HO[LO] Engine keeping itself up to date (engine-update.ts). */
import { describe, expect, it } from 'vitest';
import { engineUpdateWords } from '../src/ui/engine-update.ts';

describe('HO[LO] Engine’s updates, in Settings › Audio', () => {
  it('says what’s ready, with a Restart, and nothing while it’s up to date', () => {
    expect(engineUpdateWords(null)).toBeNull();
    expect(engineUpdateWords({ state: 'current' })).toBeNull();
    expect(engineUpdateWords({ state: 'checking' })).toBeNull();
    expect(engineUpdateWords({ state: 'ready', version: '0.24.0', waiting: 'a studio is playing through it' })).toEqual(
      {
        text: 'HO[LO] Engine 0.24.0 is downloaded and checked. It’s put in place when no studio is using HO[LO] Engine, or now (the sound stops for a few seconds):',
        restart: true,
        warn: false,
      },
    );
    expect(
      engineUpdateWords({ state: 'ready', version: '0.24.0', addons: [{ name: 'VST2', version: '0.1.2' }] })?.text,
    ).toMatch(
      /^HO\[LO\] Engine 0\.24\.0 and the VST2 add-on 0\.1\.2 are downloaded and checked\. They’re put in place /,
    );
    expect(engineUpdateWords({ state: 'ready', addons: [{ name: 'VST2', version: '0.1.2' }] })?.text).toMatch(
      /^The VST2 add-on 0\.1\.2 is downloaded/,
    );
  });

  it('warns when it can’t update itself, or couldn’t', () => {
    expect(engineUpdateWords({ state: 'cannot', error: '/opt/holo isn’t writable' })).toMatchObject({
      warn: true,
      restart: false,
    });
    expect(engineUpdateWords({ state: 'failed', version: '0.24.0', error: 'no network' })?.text).toBe(
      'HO[LO] Engine couldn’t update itself: no network. It tries again later.',
    );
    expect(engineUpdateWords({ state: 'downloading', version: '0.24.0' })?.text).toBe(
      'Downloading HO[LO] Engine 0.24.0…',
    );
  });
});
