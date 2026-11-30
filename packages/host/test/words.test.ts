import { describe, expect, it } from 'vitest';
import { installKind } from '../src/install-kind.ts';
import type { Install } from '../src/words.ts';
import * as words from '../src/words.ts';

// What a checkout and the Docker image said before installed copies existed, word for word: they
// must keep saying it.
const BEFORE: Record<string, string> = {
  startRunner:
    'start it on the computer HO[LO] runs on (pnpm runner; on Linux, pnpm run runner-service on keeps it running)',
  runnerGone: 'The runner disconnected: start it again with pnpm runner',
  noCreationRunner: 'No creation runner is running. Start one on the computer that has the creation: pnpm runner',
  renderNeeds: '(needs `pnpm runner` on the host)',
  pairCommand: 'pnpm holo pair',
  httpsWhere: 'on your tailnet (pnpm tailnet on) or your local network (pnpm lan on).',
  otherDevices: 'Another device reaches HO[LO] once pnpm tailnet on (a tailnet) or pnpm lan on (your network) is on:',
  newerStudio: 'rebuild the studio (pnpm up)',
  omrOff: 'The recognition engines are turned off where HO[LO] runs (pnpm omr on turns them on).',
  omrOffShort: 'The recognition engines are turned off (pnpm omr on)',
  omrQuiet: 'The recognition engines aren’t answering. If that lasts, pnpm omr on, where HO[LO] runs, starts them.',
  netMidiLocal: 'Only the host can reach it now: run pnpm netmidi on (your tailnet) or pnpm netmidi lan there.',
  startHolo: 'Start it (pnpm dev, or pnpm up for Docker) or set HOLO_URL.',
  startHoloServe: 'Start it (pnpm start, or pnpm run update for Docker) or set HOLO_URL.',
  notSeen:
    'Installed in ~/.local/bin, which the runner doesn’t see: run `pnpm run runner-service on` again on the host',
};

const all = (k: Install): Record<string, string> => ({
  startRunner: words.startRunner(k),
  runnerGone: words.runnerGone(k),
  noCreationRunner: words.noCreationRunner(k),
  renderNeeds: words.renderNeeds(k),
  pairCommand: words.pairCommand(k),
  httpsWhere: words.httpsWhere(k),
  otherDevices: words.otherDevices(k),
  newerStudio: words.newerStudio(k),
  omrOff: words.omrOff(k),
  omrOffShort: words.omrOff(k, true),
  omrQuiet: words.omrQuiet(k),
  netMidiLocal: words.netMidiLocal(k),
  startHolo: words.startHolo(k),
  startHoloServe: words.startHolo(k, true),
  notSeen: words.notSeen(k),
});

describe('what HO[LO] tells people to run, by how it was installed', () => {
  it('says exactly what it always did in a checkout and in Docker', () => {
    expect(all('checkout')).toEqual(BEFORE);
    expect(all('docker')).toEqual(BEFORE);
  });

  it('never says pnpm in an installed copy, and says something different everywhere', () => {
    const installed = all('installer');
    for (const [key, text] of Object.entries(installed)) {
      expect(text, key).not.toMatch(/pnpm/);
      expect(text, key).not.toBe(BEFORE[key]);
    }
    expect(installed.pairCommand).toBe('holo pair');
  });
});

describe('how HO[LO] was installed where it runs', () => {
  it('is the installer’s copy only when its settings say so', () => {
    expect(installKind({ HOLO_INSTALL: 'installer' }, false)).toBe('installer');
    expect(installKind({ HOLO_INSTALL: 'installer' }, true)).toBe('installer');
    expect(installKind({}, true)).toBe('docker');
    expect(installKind({}, false)).toBe('checkout');
    expect(installKind({ HOLO_INSTALL: 'something else' }, false)).toBe('checkout');
  });
});
