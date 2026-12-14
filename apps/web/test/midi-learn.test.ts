/**
 * MIDI learn: the arithmetic of a mapped message (faders, pans, a log knob, steps and choices,
 * pickup, encoders), and a controller moving the studio's controls: a song's mapping and the
 * studio's, learned from the next message, a button's toggle and momentary press, 14-bit pairs, and a
 * mapped message used up unless it's also to be played.
 */
import {
  type MidiMapping,
  newPlugin,
  newProject,
  newTrack,
  type ParamDef,
  type Project,
  parseProject,
  pluginDef,
} from '@holo/session';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RecordModule from '../src/app/auto-record.ts';
import type * as LearnModule from '../src/app/midi-learn.ts';
import { listens, picksUp, placeOf, readMessage, stepsOf, unitOf, valueAt } from '../src/app/midi-map-math.ts';
import type * as StoreModule from '../src/app/store.ts';
import type * as EngineModule from '../src/audio/engine.ts';
import type * as MidiModule from '../src/audio/midi.ts';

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

const def = (type: string, id: string): ParamDef => {
  const d = pluginDef(type)?.params.find((p) => p.id === id);
  if (!d) throw new Error(`no ${type}.${id}`);
  return d;
};

describe('a mapped message’s arithmetic', () => {
  it('moves a fader on the fader law: the top is +6 dB, the bottom off, 0 dB about 84% up', () => {
    expect(valueAt({ kind: 'fader' }, placeOf({}, 127, 127))).toBe(6);
    expect(valueAt({ kind: 'fader' }, placeOf({}, 0, 127))).toBe(-144);
    expect(valueAt({ kind: 'fader' }, 0.8409)).toBe(0);
    expect(unitOf({ kind: 'fader' }, 0)).toBeCloseTo(0.8409, 3);
    // a send never goes below its lane's floor
    expect(valueAt({ kind: 'fader', floor: -60 }, 0.05)).toBe(-60);
  });

  it('moves a pan from left to right, its middle the middle', () => {
    expect(valueAt({ kind: 'pan' }, 0)).toBe(-1);
    expect(valueAt({ kind: 'pan' }, 1)).toBe(1);
    expect(valueAt({ kind: 'pan' }, placeOf({}, 64, 127))).toBe(0);
  });

  it('moves a frequency along its knob (log), a stepped setting by its steps, a choice to one of its names', () => {
    const freq = def('eq', 'b2Freq');
    expect(freq.scale).toBe('log');
    expect(valueAt({ kind: 'param', def: freq }, 0.5)).toBeCloseTo(Math.sqrt(freq.min * freq.max), 0);
    const mode = def('gain', 'mode');
    expect(mode.options?.length).toBeGreaterThan(2);
    for (const raw of [0, 30, 64, 100, 127]) {
      const v = valueAt({ kind: 'param', def: mode }, placeOf({}, raw, 127));
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(mode.min);
      expect(v).toBeLessThanOrEqual(mode.max);
    }
  });

  it('keeps to a stretch of the travel, and turns round', () => {
    expect(placeOf({ min: 0.25, max: 0.75 }, 0, 127)).toBe(0.25);
    expect(placeOf({ min: 0.25, max: 0.75 }, 127, 127)).toBe(0.75);
    expect(placeOf({ invert: true }, 127, 127)).toBe(0);
    expect(placeOf({ invert: true, min: 0.2 }, 0, 127)).toBe(1);
    // 14 bits
    expect(placeOf({}, 8192, 16383)).toBeCloseTo(0.5, 3);
  });

  it('picks a setting up only once the knob has come to it or passed it', () => {
    // the setting at 0.5: a knob coming up from below takes it once it gets there
    expect(picksUp(0.5, null, 0.2)).toBe(false);
    expect(picksUp(0.5, 0.2, 0.3)).toBe(false);
    expect(picksUp(0.5, 0.45, 0.55)).toBe(true);
    // or from above
    expect(picksUp(0.5, 0.8, 0.49)).toBe(true);
    // or right where it is
    expect(picksUp(0.5, null, 0.5)).toBe(true);
  });

  it("reads an endless encoder's steps", () => {
    expect(stepsOf('twos', 1)).toBe(1);
    expect(stepsOf('twos', 3)).toBe(3);
    expect(stepsOf('twos', 127)).toBe(-1);
    expect(stepsOf('twos', 125)).toBe(-3);
    expect(stepsOf('offset', 65)).toBe(1);
    expect(stepsOf('offset', 63)).toBe(-1);
  });

  it('reads the messages a control sends, and listens to its own (a 14-bit pair’s fine half too)', () => {
    expect(readMessage(0xb1, 21, 90)).toEqual({ message: 'cc', channel: 2, number: 21, value: 90 });
    expect(readMessage(0x80, 60, 40)).toEqual({ message: 'note', channel: 1, number: 60, value: 0 });
    expect(readMessage(0xe0, 0, 64)).toEqual({ message: 'pb', channel: 1, number: 0, value: 8192 });
    const m: MidiMapping = {
      port: 'Knobs',
      channel: 0,
      message: 'cc',
      number: 7,
      fine: true,
      target: 't',
      param: 'volume',
    };
    expect(listens(m, 'Knobs', { message: 'cc', channel: 3, number: 7, value: 1 })).toBe(true);
    expect(listens(m, 'Knobs', { message: 'cc', channel: 3, number: 39, value: 1 })).toBe(true);
    expect(listens(m, 'Other', { message: 'cc', channel: 3, number: 7, value: 1 })).toBe(false);
    expect(listens({ ...m, channel: 2 }, 'Knobs', { message: 'cc', channel: 3, number: 7, value: 1 })).toBe(false);
  });
});

// ---- a controller moving the studio ----

let S: typeof StoreModule;
let L: typeof LearnModule;
let M: typeof MidiModule;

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
  // (the studio's actions, as MIDI learn moves the song through them)
  await import('../src/app/actions.ts');
  L = await import('../src/app/midi-learn.ts');
  M = await import('../src/audio/midi.ts');
  M.midi.addVirtualPort('Knobs', 'remote');
});

let song: Project;
let vocal: string;
let keys: string;
const cc = (n: number, v: number, ch = 1) => M.midi.receive('Knobs', [0xb0 + ch - 1, n, v], 0);
const channel = (id: string) => S.store.get().project?.tracks.find((t) => t.id === id)?.channel;

beforeEach(() => {
  vi.useFakeTimers();
  song = newProject('Controls');
  const v = song.tracks[0];
  if (!v) throw new Error('no track');
  v.name = 'Vocal';
  v.channel.volume = -6;
  const eq = newPlugin('eq');
  eq.id = 'fx_eq';
  v.channel.inserts = [eq];
  const k = newTrack('Keys', { type: 'synth', preset: 'Soft Keys' });
  k.channel.sends = [{ bus: song.buses[0]?.id as string, level: -20, pre: false }];
  song.tracks.push(k);
  vocal = v.id;
  keys = k.id;
  S.store.set({ project: song, undo: [], redo: [], toasts: [], playing: false, selectedTrack: vocal, plugin: null });
  for (const m of [...L.studioMappings()]) L.changeMapping(m, null);
});

/** Learn a control from the next message, as its menu does. */
function learnFrom(t: { target: string; param: string }, send: () => void): void {
  L.learn(t);
  send();
  vi.advanceTimersByTime(100);
}

describe('a song’s mapping', () => {
  it('is learned from the next message, moves the setting as one undo step, and is used up', () => {
    learnFrom({ target: vocal, param: 'volume' }, () => cc(21, 10));
    const map = S.store.get().project?.midiMap;
    expect(map).toEqual([
      { port: 'Knobs', channel: 1, message: 'cc', number: 21, target: vocal, param: 'volume', pickup: true },
    ]);
    expect(S.store.get().toasts.at(-1)?.text).toBe('CC 21 on Knobs → Vocal: volume');
    const steps = S.store.get().undo.length;
    // (picked up: -6 dB is about 74% up the fader)
    const heard: number[] = [];
    const off = M.midi.onEvent((e) => heard.push(e.d1));
    for (const v of [80, 90, 100, 110, 127]) cc(21, v);
    expect(channel(vocal)?.volume).toBe(6);
    vi.advanceTimersByTime(600);
    expect(S.store.get().undo.length).toBe(steps + 1);
    // used up: nothing played it or heard it
    expect(heard).toEqual([]);
    off();
  });

  it('is played too when it says so', () => {
    S.store.set({
      project: {
        ...song,
        midiMap: [
          { port: '*', channel: 0, message: 'cc', number: 74, target: vocal, param: 'fx:fx_eq:b2Freq', through: true },
        ],
      },
    });
    const heard: number[] = [];
    const off = M.midi.onEvent((e) => heard.push(e.d1));
    cc(74, 127);
    expect(channel(vocal)?.inserts[0]?.params.b2Freq).toBe(def('eq', 'b2Freq').max);
    expect(heard).toEqual([74]);
    off();
  });

  it('survives a save and a reload', () => {
    learnFrom({ target: vocal, param: 'pan' }, () => cc(10, 64));
    const read = parseProject(JSON.parse(JSON.stringify(S.store.get().project)));
    expect(read.midiMap).toEqual(S.store.get().project?.midiMap);
  });

  it('reads a 14-bit pair where a controller sends one', () => {
    learnFrom({ target: vocal, param: 'pan' }, () => {
      cc(7, 64);
      cc(39, 0);
    });
    expect(S.store.get().project?.midiMap?.[0]).toMatchObject({ number: 7, fine: true });
    S.store.set({
      project: {
        ...(S.store.get().project as Project),
        midiMap: [{ ...(S.store.get().project?.midiMap?.[0] as MidiMapping), pickup: false }],
      },
    });
    cc(7, 127);
    cc(39, 127);
    expect(channel(vocal)?.pan).toBe(1);
  });
});

describe('a button', () => {
  it('toggles a switch on each press, or holds it while it’s down', () => {
    learnFrom({ target: vocal, param: 'mute' }, () => M.midi.receive('Knobs', [0x90, 36, 100], 0));
    const map = S.store.get().project?.midiMap?.[0];
    expect(map).toMatchObject({ message: 'note', number: 36, button: 'toggle' });
    M.midi.receive('Knobs', [0x80, 36, 0], 0);
    M.midi.receive('Knobs', [0x90, 36, 100], 0);
    expect(channel(vocal)?.mute).toBe(true);
    M.midi.receive('Knobs', [0x80, 36, 0], 0);
    expect(channel(vocal)?.mute).toBe(true);
    M.midi.receive('Knobs', [0x90, 36, 100], 0);
    expect(channel(vocal)?.mute).toBe(false);
    // momentary: on while held
    L.changeMapping(S.store.get().project?.midiMap?.[0] as MidiMapping, {
      ...(map as MidiMapping),
      button: 'momentary',
    });
    M.midi.receive('Knobs', [0x80, 36, 0], 0);
    M.midi.receive('Knobs', [0x90, 36, 100], 0);
    expect(channel(vocal)?.mute).toBe(true);
    M.midi.receive('Knobs', [0x80, 36, 0], 0);
    expect(channel(vocal)?.mute).toBe(false);
  });
});

describe('an endless encoder', () => {
  it('moves the setting a step at a time from where it is', () => {
    S.store.set({
      project: {
        ...song,
        midiMap: [{ port: '*', channel: 0, message: 'cc', number: 16, target: vocal, param: 'pan', relative: 'twos' }],
      },
    });
    for (let i = 0; i < 8; i++) cc(16, 1);
    expect(channel(vocal)?.pan).toBeCloseTo(8 / 64);
    for (let i = 0; i < 16; i++) cc(16, 127);
    expect(channel(vocal)?.pan).toBeCloseTo(-8 / 64);
  });
});

describe('the studio’s mappings', () => {
  it('follow the selected track, are kept on this device, and wait where the song maps the message', () => {
    learnFrom({ target: 'studio', param: 'selected:send1' }, () => cc(30, 0));
    expect(L.studioMappings()).toHaveLength(1);
    expect(S.store.get().project?.midiMap).toBeUndefined();
    expect(JSON.parse(localStorage.getItem('holo:midi-controls') ?? '[]')).toHaveLength(1);
    L.changeMapping(L.studioMappings()[0] as MidiMapping, { ...(L.studioMappings()[0] as MidiMapping), pickup: false });
    // the Vocal has no send: nothing moves; Keys selected, its send does
    cc(30, 127);
    S.store.set({ selectedTrack: keys });
    cc(30, 127);
    expect(channel(keys)?.sends[0]?.level).toBe(6);
    // the song maps CC 30 now: the studio's mapping of it waits
    S.store.set({
      project: {
        ...(S.store.get().project as Project),
        midiMap: [{ port: '*', channel: 0, message: 'cc', number: 30, target: vocal, param: 'volume' }],
      },
    });
    cc(30, 0);
    expect(channel(keys)?.sends[0]?.level).toBe(6);
    expect(channel(vocal)?.volume).toBe(-144);
  });
});

describe('a learned control as the song plays', () => {
  it('records automation on a track in Touch, as the Mixer does: one pass, one undo step', async () => {
    const R: typeof RecordModule = await import('../src/app/auto-record.ts');
    const E: typeof EngineModule = await import('../src/audio/engine.ts');
    const { PPQ } = await import('@holo/session');
    let tick = 0;
    vi.spyOn(E.engine, 'heardTick').mockImplementation(() => (S.store.get().playing ? tick : null));
    vi.spyOn(E.engine, 'touch').mockImplementation(() => {});
    S.store.set({
      project: {
        ...song,
        midiMap: [{ port: '*', channel: 0, message: 'cc', number: 7, target: vocal, param: 'volume' }],
      },
    });
    R.setTrackMode(vocal, 'touch', (await import('../src/app/actions.ts')).apply);
    S.store.set({ playing: true });
    const steps = S.store.get().undo.length;
    for (const [at, v] of [
      [PPQ * 4, 90],
      [PPQ * 5, 100],
      [PPQ * 6, 110],
    ]) {
      tick = at;
      vi.setSystemTime(Date.now() + 100);
      cc(7, v);
    }
    // half a second without a message: the gesture ends, and Touch writes its pass
    vi.advanceTimersByTime(600);
    const lane = channel(vocal)?.automation?.find((l) => l.param === 'volume');
    expect(lane?.mode).toBe('touch');
    expect(lane?.points.length).toBeGreaterThan(1);
    expect(channel(vocal)?.volume).toBe(-6);
    expect(S.store.get().undo.length).toBe(steps + 1);
    expect(S.store.get().undo.at(-1)?.label).toBe('Record automation: Vocal volume');
    S.store.set({ playing: false });
    vi.restoreAllMocks();
  });
});
