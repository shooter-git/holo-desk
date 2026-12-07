import { newBus, newProject, newTrack, type Project, type Track } from '@holo/session';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActionsModule from '../src/app/actions.ts';
import type * as StacksModule from '../src/app/stack-actions.ts';
import type * as StoreModule from '../src/app/store.ts';
import type * as SelectionModule from '../src/app/track-selection.ts';

/** A browser's storage, as far as the studio uses it. */
class Storage {
  items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

let S: typeof StoreModule;
let A: typeof ActionsModule;
let K: typeof StacksModule;
let T: typeof SelectionModule;

beforeAll(async () => {
  vi.stubGlobal('localStorage', new Storage());
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('document', {
    addEventListener() {},
    removeEventListener() {},
    documentElement: { style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} } },
    visibilityState: 'visible',
    hidden: false,
  });
  S = await import('../src/app/store.ts');
  A = await import('../src/app/actions.ts');
  K = await import('../src/app/stack-actions.ts');
  T = await import('../src/app/track-selection.ts');
});

const synth = (name: string, preset: string): Track => ({
  ...newTrack(name, { type: 'synth', preset }),
  id: `trk_${name.toLowerCase()}`,
});

/** Kick, Snare, Bass, Keys and Pad; a bus "Drums Bus". */
function song(): Project {
  const p = newProject('Selection');
  p.tracks = [
    synth('Kick', 'Drum Synth'),
    synth('Snare', 'Punch Machine'),
    synth('Bass', 'Analog Bass'),
    synth('Keys', 'Soft Keys'),
    synth('Pad', 'Warm Pad'),
  ];
  p.buses = [{ ...newBus('Drums Bus'), id: 'bus_drums' }];
  return p;
}

const names = () =>
  S.store
    .get()
    .project?.tracks.map((t) => (t.stack ? `${t.name}*` : t.name))
    .join(' ');
const track = (name: string) => S.store.get().project?.tracks.find((t) => t.name === name) as Track;

beforeEach(() => {
  S.store.set({ project: song(), selectedTrack: null, moreTracks: [], picking: false, foldedStacks: [] });
});

describe('several tracks selected', () => {
  it('adds and takes out with Ctrl, the one added the selected one; the last stays', () => {
    A.selectTrack('trk_kick');
    T.toggleTrack('trk_bass');
    expect(S.store.get().selectedTrack).toBe('trk_bass');
    expect(T.selectedTracks()).toEqual(['trk_kick', 'trk_bass']);
    T.toggleTrack('trk_bass');
    expect(S.store.get().selectedTrack).toBe('trk_kick');
    expect(T.selectedTracks()).toEqual(['trk_kick']);
    T.toggleTrack('trk_kick');
    expect(T.selectedTracks()).toEqual(['trk_kick']);
  });

  it('selects a run with Shift, in the order shown', () => {
    A.selectTrack('trk_keys');
    T.selectTrackRange('trk_snare');
    expect(T.selectedTracks()).toEqual(['trk_snare', 'trk_bass', 'trk_keys']);
    expect(S.store.get().selectedTrack).toBe('trk_snare');
  });

  it('ends when another track is selected any other way, or with Escape-like selectOne', () => {
    A.selectTrack('trk_kick');
    T.toggleTrack('trk_snare');
    // (a region of another track clicked in the lanes sets the selected track itself)
    S.store.set({ selectedTrack: 'trk_pad' });
    expect(T.selectedTracks()).toEqual(['trk_pad']);
    T.toggleTrack('trk_keys');
    // the same track selected again keeps them (a region of it clicked)
    S.store.set({ selectedTrack: 'trk_keys' });
    expect(T.selectedTracks()).toEqual(['trk_keys', 'trk_pad']);
    T.selectOne();
    expect(T.selectedTracks()).toEqual(['trk_keys']);
  });

  it('picks with taps after "Select more", and a tap on the last one ends it', () => {
    A.selectTrack('trk_kick');
    T.startPicking();
    expect(S.store.get().picking).toBe(true);
    T.toggleTrack('trk_kick');
    expect(S.store.get().picking).toBe(false);
  });

  it("gives a track's menu the selection only when the track is one of several", () => {
    A.selectTrack('trk_kick');
    T.toggleTrack('trk_snare');
    expect(T.tracksFor('trk_kick')).toEqual(['trk_kick', 'trk_snare']);
    expect(T.tracksFor('trk_pad')).toEqual(['trk_pad']);
  });
});

describe('stacks of several tracks', () => {
  it('makes one of them all in one step (Ctrl Shift D), coloured by what they hold', () => {
    A.selectTrack('trk_kick');
    T.toggleTrack('trk_snare');
    T.toggleTrack('trk_keys');
    const steps = S.store.get().undo.length;
    K.stackSelected();
    expect(S.store.get().undo.length).toBe(steps + 1);
    expect(names()).toBe('Kick* Snare* Keys* Bass Pad');
    // two drum machines and the keys: the drums' red
    expect(S.store.get().project?.stacks?.[0]?.color).toBe('#e5534b');
    expect(T.selectedTracks()).toEqual(['trk_keys']);
  });

  it('puts them all in a stack, through its bus, and takes them all out again', () => {
    const id = K.makeStack(['trk_kick']) as string;
    K.mixStackThroughBus(id, true);
    K.joinStack(['trk_snare', 'trk_pad'], id);
    expect(names()).toBe('Kick* Snare* Pad* Bass Keys');
    const bus = S.store.get().project?.stacks?.[0]?.bus;
    expect([track('Snare').channel.output, track('Pad').channel.output]).toEqual([bus, bus]);
    K.leaveStacks(['trk_snare', 'trk_pad']);
    expect(names()).toBe('Kick* Snare Pad Bass Keys');
    expect([track('Snare').channel.output, track('Pad').channel.output]).toEqual(['master', 'master']);
  });

  it('moves a track from one stack to another in one step, out of the first bus', () => {
    const drums = K.makeStack(['trk_kick', 'trk_snare']) as string;
    K.mixStackThroughBus(drums, true);
    const keys = K.makeStack(['trk_keys']) as string;
    const steps = S.store.get().undo.length;
    K.addToStack('trk_snare', keys);
    expect(S.store.get().undo.length).toBe(steps + 1);
    expect(track('Snare').stack).toBe(keys);
    // the new stack has no bus: it plays to Stereo Out, not through the drums' bus
    expect(track('Snare').channel.output).toBe('master');
  });
});
