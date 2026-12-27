/**
 * Recording automation in the studio, with a scripted hand and a fake clock: Touch writes only while
 * the control is held and glides back, Latch holds to Stop, Write replaces Play to Stop, Read and Off
 * don't write, and each pass is one undo step. HO[LO] Engine is told when a hand has a control.
 */
import { automationAt, DYNAMICS, newPlugin, newProject, PPQ, type Project, type Track, trackLane } from '@holo/session';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActionsModule from '../src/app/actions.ts';
import type * as RecordModule from '../src/app/auto-record.ts';
import type * as RemoteModule from '../src/app/remote-channel.ts';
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

let S: typeof StoreModule;
let A: typeof ActionsModule;
let R: typeof RecordModule;
let E: typeof EngineModule;
let M: typeof MidiModule;
let RC: typeof RemoteModule;

/** The song position heard and the time now, as the test moves them (120 bpm: 1920 ticks a second). */
const clock = { tick: 0, ms: 0 };
const at = (seconds: number) => {
  clock.tick = Math.round(seconds * PPQ * 2);
  clock.ms = seconds * 1000;
};
const touches: { id: string; param: string; on: boolean }[] = [];
const hands: { id: string; value: number | null }[] = [];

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
  R = await import('../src/app/auto-record.ts');
  E = await import('../src/audio/engine.ts');
  M = await import('../src/audio/midi.ts');
  RC = await import('../src/app/remote-channel.ts');
  vi.spyOn(performance, 'now').mockImplementation(() => clock.ms);
  vi.spyOn(E.engine, 'heardTick').mockImplementation(() => (S.store.get().playing ? clock.tick : null));
  vi.spyOn(E.engine, 'positionTick').mockImplementation(() => clock.tick);
  vi.spyOn(E.engine, 'touch').mockImplementation((id, param, on) => {
    touches.push({ id, param, on });
  });
  vi.spyOn(E.engine, 'dynamics').mockImplementation((id, value) => {
    hands.push({ id, value });
  });
  // (no audio here: the transport only says where it is)
  vi.spyOn(E.engine, 'play').mockImplementation(() => {});
  vi.spyOn(E.engine, 'stop').mockImplementation(() => {});
});

const BAR = PPQ * 4;
let song: Project;
let vocal: string;

beforeEach(() => {
  song = newProject('Rides');
  song.tempo = [{ tick: 0, bpm: 120 }];
  const t = song.tracks[0];
  if (!t) throw new Error('no track');
  t.name = 'Vocal';
  t.channel.volume = -3;
  const gain = newPlugin('gain');
  gain.id = 'fx_gain';
  t.channel.inserts = [gain];
  // a lane that moves: -20 dB up to 0 over four bars
  t.channel.automation = [
    {
      param: 'volume',
      mode: 'read',
      points: [
        [0, -20],
        [BAR * 4, 0],
      ],
    },
  ];
  vocal = t.id;
  touches.length = 0;
  hands.length = 0;
  at(0);
  S.store.set({ project: song, undo: [], redo: [], toasts: [], playing: false, recording: false });
});

const lane = (param = 'volume') =>
  S.store.get().project?.tracks[0]?.channel.automation?.find((l) => l.param === param) ?? null;
const channel = () => S.store.get().project?.tracks[0]?.channel;

/** A hand on the fader: it takes it at `from`, moves it through the values, a tenth of a second apart. */
function ride(from: number, values: number[], param: 'volume' | 'pan' = 'volume'): void {
  at(from);
  A.beginGesture(param === 'volume' ? 'Volume' : 'Pan');
  values.forEach((v, i) => {
    at(from + i * 0.1);
    A.gestureChange([{ op: 'updateChannel', target: vocal, patch: { [param]: v } }]);
  });
}

function play(from = 0): void {
  at(from);
  A.play(false, Math.round(from * PPQ * 2));
}

describe('a track in Touch', () => {
  it('writes only while the fader is held, glides back to the lane, and is one undo step', () => {
    R.setTrackMode(vocal, 'touch', A.apply);
    expect(lane()?.mode).toBe('touch');
    const steps = S.store.get().undo.length;
    play(0);
    // (from 1 s to 2 s: a ramp from -12 up to -2 dB)
    ride(1, [-12, -10, -8, -6, -4, -2]);
    expect(touches).toEqual([{ id: vocal, param: 'volume', on: true }]);
    at(1.5 + 0.1);
    A.endGesture();
    expect(touches.at(-1)).toEqual({ id: vocal, param: 'volume', on: false });
    const l = lane();
    if (!l) throw new Error('no lane');
    // before the touch, the lane as it was
    expect(automationAt(l, PPQ)).toBeCloseTo(-18.75);
    // while held, what the hand did (its points thinned: a ramp keeps its ends)
    expect(automationAt(l, PPQ * 2 + PPQ * 2 * 0.25)).toBeCloseTo(-7, 0);
    expect(l.points.length).toBeLessThan(8);
    // let go at 1.6 s, back on the lane a tenth of a second later
    const back = Math.round(1.7 * PPQ * 2);
    expect(automationAt(l, back)).toBeCloseTo(
      automationAt(
        {
          points: [
            [0, -20],
            [BAR * 4, 0],
          ],
        },
        back,
      ) as number,
      1,
    );
    expect(automationAt(l, BAR * 3)).toBeCloseTo(-5);
    // the fader itself back where it was; one step, named for what it recorded
    expect(channel()?.volume).toBe(-3);
    expect(S.store.get().undo.length).toBe(steps + 1);
    expect(S.store.get().undo.at(-1)?.label).toBe('Record automation: Vocal volume');
    A.stop();
    A.undo();
    expect(lane()?.points).toEqual([
      [0, -20],
      [BAR * 4, 0],
    ]);
  });

  it('records a setting with no lane yet in the mode chosen for the track, joining its own value', () => {
    R.setTrackMode(vocal, 'touch', A.apply);
    play(0);
    ride(1, [0.2, 0.5, 0.8], 'pan');
    at(1.3);
    A.endGesture();
    const l = lane('pan');
    expect(l?.mode).toBe('touch');
    expect(automationAt(l ?? { points: [] }, 0)).toBe(0);
    expect(automationAt(l ?? { points: [] }, PPQ * 2 * 1.2)).toBeCloseTo(0.8);
    expect(automationAt(l ?? { points: [] }, BAR * 2)).toBe(0);
    expect(channel()?.pan).toBe(0);
  });
});

describe('a rest in a ride', () => {
  it('is held in the lane, not drawn as a slope across it', () => {
    R.setTrackMode(vocal, 'touch', A.apply);
    play(0);
    ride(1, [-10]);
    // held at -10 for a second, then a quick move to -4
    at(2);
    A.gestureChange([{ op: 'updateChannel', target: vocal, patch: { volume: -4 } }]);
    at(2.1);
    A.endGesture();
    const l = lane();
    if (!l) throw new Error('no lane');
    expect(automationAt(l, PPQ * 2 * 1.5)).toBeCloseTo(-10);
    expect(automationAt(l, PPQ * 2 * 1.95)).toBeCloseTo(-10);
    expect(automationAt(l, PPQ * 2 * 2.05)).toBeCloseTo(-4);
  });
});

describe('a track in Latch', () => {
  it('holds the last value from the let-go to Stop, one step for the pass', () => {
    R.setTrackMode(vocal, 'latch', A.apply);
    const steps = S.store.get().undo.length;
    play(0);
    ride(1, [-12, -9, -6]);
    at(1.3);
    A.endGesture();
    // still the hand's: nothing written yet, and the engine still has the hand
    expect(lane()?.points).toHaveLength(2);
    expect(touches.at(-1)?.on).toBe(true);
    at(3);
    A.stop();
    expect(touches.at(-1)).toEqual({ id: vocal, param: 'volume', on: false });
    const l = lane();
    if (!l) throw new Error('no lane');
    expect(automationAt(l, PPQ * 2 * 2.5)).toBeCloseTo(-6);
    expect(automationAt(l, PPQ * 2 * 2.99)).toBeCloseTo(-6);
    expect(automationAt(l, BAR * 3.5)).toBeCloseTo(-2.5);
    expect(channel()?.volume).toBe(-3);
    expect(S.store.get().undo.length).toBe(steps + 1);
    expect(S.store.get().undo.at(-1)?.label).toBe('Record automation: Vocal volume');
  });
});

describe('a track in Write', () => {
  it('replaces the lane from Play to Stop with the control as it is, moved or not', () => {
    R.setTrackMode(vocal, 'write', A.apply);
    // asked once per song: agreed to here
    const asked = S.store.get().toasts.at(-1);
    expect(asked?.action?.label).toBe('Write');
    asked?.action?.run();
    expect(lane()?.mode).toBe('write');
    const steps = S.store.get().undo.length;
    // from 1 s (where the lane is at -17.5 dB) to 3 s, the fader moved to -9 at 2 s
    play(1);
    expect(touches).toEqual([{ id: vocal, param: 'volume', on: true }]);
    expect(channel()?.volume).toBeCloseTo(-17.5);
    ride(2, [-9]);
    at(2.05);
    A.endGesture();
    at(3);
    A.stop();
    const l = lane();
    if (!l) throw new Error('no lane');
    expect(automationAt(l, PPQ * 2 * 1.5)).toBeCloseTo(-17.5);
    expect(automationAt(l, PPQ * 2 * 2.5)).toBeCloseTo(-9);
    // outside the pass, the lane as it was
    expect(automationAt(l, PPQ)).toBeCloseTo(-20 + 20 * (PPQ / (BAR * 4)));
    expect(automationAt(l, BAR * 3.5)).toBeCloseTo(-2.5);
    expect(channel()?.volume).toBe(-3);
    expect(S.store.get().undo.length).toBe(steps + 1);
  });
});

describe('the A button', () => {
  const press = () => {
    const p = S.store.get().project;
    const t = p?.tracks[0];
    if (!p || !t) throw new Error('no track');
    R.pressTrackMode(vocal, R.trackMode(p, t), A.apply);
    return R.trackMode(S.store.get().project as Project, S.store.get().project?.tracks[0] as never);
  };

  it('goes from Latch round to Read while Write is still to be agreed to, the question beside it', () => {
    expect([press(), press()]).toEqual(['touch', 'latch']);
    expect(R.pressedMode(song.id, 'latch')).toBe('read');
    // a question let go by (never answered) doesn't hold the track in Latch
    expect(press()).toBe('read');
    expect(S.store.get().toasts.at(-1)?.action?.label).toBe('Write');
    expect(lane()?.mode).toBe('read');
    // and the question's Write goes on to Write
    S.store.get().toasts.at(-1)?.action?.run();
    expect(lane()?.mode).toBe('write');
  });

  it('goes on through Write once it is agreed to in the song', () => {
    R.setTrackMode(vocal, 'write', A.apply);
    S.store.get().toasts.at(-1)?.action?.run();
    expect(press()).toBe('read');
    expect([press(), press(), press(), press()]).toEqual(['touch', 'latch', 'write', 'read']);
  });
});

describe('Read and Off', () => {
  it("don't write: a fader moved as the song plays is the mixer's step, as before", () => {
    play(0);
    ride(1, [-10, -8]);
    A.endGesture();
    expect(touches).toEqual([]);
    expect(lane()?.points).toHaveLength(2);
    expect(channel()?.volume).toBe(-8);
    expect(S.store.get().undo.at(-1)?.label).toBe('Volume');
    A.stop();
    // a lane that's off doesn't record, whatever the track's mode
    R.setTrackMode(vocal, 'touch', A.apply);
    A.apply(
      [{ op: 'setAutomation', target: vocal, param: 'volume', points: lane()?.points ?? [], mode: 'off' }],
      'Off',
    );
    play(0);
    ride(1, [-4]);
    A.endGesture();
    expect(touches).toEqual([]);
    expect(lane()?.mode).toBe('off');
  });

  it("don't write while the song is stopped", () => {
    R.setTrackMode(vocal, 'touch', A.apply);
    ride(1, [-10]);
    A.endGesture();
    expect(touches).toEqual([]);
    expect(channel()?.volume).toBe(-10);
  });
});

describe('a switch', () => {
  it('pressed as the song plays (Mute) holds to Stop, a step for the pass', () => {
    R.setTrackMode(vocal, 'touch', A.apply);
    const steps = S.store.get().undo.length;
    play(0);
    at(1);
    A.updateChannel(vocal, { mute: true }, 'Mute');
    at(2);
    A.updateChannel(vocal, { mute: false }, 'Mute');
    at(3);
    A.stop();
    const l = lane('mute');
    if (!l) throw new Error('no lane');
    expect(automationAt(l, PPQ * 2 * 0.5, true)).toBe(0);
    expect(automationAt(l, PPQ * 2 * 1.5, true)).toBe(1);
    expect(automationAt(l, PPQ * 2 * 2.5, true)).toBe(0);
    expect(channel()?.mute).toBe(false);
    expect(S.store.get().undo.length).toBe(steps + 1);
  });
});

describe('HO[LO] Remote', () => {
  it("switches a track to Touch from its strip, and its fader's gesture records as the Mixer's does", () => {
    RC.remoteAutomation(vocal, 'touch');
    expect(R.trackMode(S.store.get().project as Project, S.store.get().project?.tracks[0] as never)).toBe('touch');
    const steps = S.store.get().undo.length;
    play(0);
    // as a remote sends a fader: begin, moves (35 ms apart at most), a last value as the finger lifts, end
    at(1);
    RC.remoteChannel({ target: vocal, phase: 'begin', volume: -12 });
    for (const [s, v] of [
      [1.1, -10],
      [1.2, -8],
      [1.3, -6],
    ] as const) {
      at(s);
      RC.remoteChannel({ target: vocal, phase: 'move', volume: v });
    }
    at(1.3);
    RC.remoteChannel({ target: vocal, phase: 'end', volume: -6 });
    expect(touches.map((t) => t.on)).toEqual([true, false]);
    const l = lane();
    if (!l) throw new Error('no lane');
    expect(automationAt(l, PPQ * 2 * 1.15)).toBeCloseTo(-9);
    expect(channel()?.volume).toBe(-3);
    expect(S.store.get().undo.length).toBe(steps + 1);
    expect(S.store.get().undo.at(-1)?.label).toBe('Record automation: Vocal volume');
    // and back to Read from the strip
    RC.remoteAutomation(vocal, 'read');
    expect(lane()?.mode).toBe('read');
  });
});

describe('moves in an installed plugin’s own window', () => {
  it('record into the plugin’s lane, named for its parameter, and a rest lets the hand go', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const p = S.store.get().project as Project;
      const t = p.tracks[0] as Project['tracks'][number];
      const synth = {
        ...t,
        instrument: {
          type: 'plugin' as const,
          plugin: { format: 'clap', uid: 'x', name: 'A Synth', vendor: 'V', version: '1', kind: 'instrument' },
          host: 'hst_0123456789abcdef',
          hostName: 'Here',
        },
      };
      S.store.set({ project: { ...p, tracks: [synth] } });
      R.setTrackMode(vocal, 'touch', A.apply);
      play(0);
      const writes: string[] = [];
      const done = (w: { project: Project; label: string }) => {
        writes.push(w.label);
        S.store.set({ project: w.project });
      };
      const name = (i: number) => (i === 3 ? 'Cutoff' : null);
      [0.2, 0.4, 0.6].forEach((v, i) => {
        at(1 + i * 0.1);
        R.recordHosted(`t:${vocal}`, [3, v], name, done);
      });
      expect(touches.at(-1)).toEqual({ id: vocal, param: 'inst:3', on: true });
      at(1.3);
      vi.advanceTimersByTime(700);
      expect(writes).toEqual(['Record automation: Vocal A Synth: Cutoff']);
      const track = S.store.get().project?.tracks[0];
      expect(track?.instrument.type === 'plugin' && track.instrument.params?.['3']).toBe('Cutoff');
      const l = lane('inst:3');
      expect(automationAt(l as NonNullable<typeof l>, Math.round(1.2 * PPQ * 2))).toBeCloseTo(0.6, 1);
      expect(touches.at(-1)).toEqual({ id: vocal, param: 'inst:3', on: false });
      A.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the mod wheel on a Performance track', () => {
  /** The song's first track as a string part on the Performance player, its Dynamics lane in a mode. */
  function strings(mode?: 'touch' | 'latch' | 'write', dyn?: [number, number][]): void {
    const t = song.tracks[0] as Track;
    const play = dyn ? { dyn, ...(mode ? { dynMode: mode } : {}) } : {};
    S.store.set({
      project: {
        ...song,
        tracks: [{ ...t, instrument: { type: 'performance', pack: 'orch', name: 'violins', play } }],
      },
      selectedTrack: t.id,
    });
    if (mode && !dyn) R.setTrackMode(t.id, mode, A.apply);
    hands.length = 0;
  }
  const dynamics = () => trackLane(S.store.get().project?.tracks[0] as Track, DYNAMICS);
  const value = (seconds: number) => automationAt(dynamics() ?? { points: [] }, seconds * PPQ * 2);
  const wheel = (seconds: number, v: number) => {
    at(seconds);
    M.midi.receive('Keyboard', [0xb0, 1, v], seconds * 1000);
  };
  const flat: [number, number][] = [
    [0, 0.2],
    [BAR * 4, 0.2],
  ];

  it('records its dynamics in Touch, heard as it’s ridden, and gives them back once it rests', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      strings('touch', flat);
      const steps = S.store.get().undo.length;
      play(0);
      for (let i = 0; i <= 10; i++) wheel(1 + i * 0.1, 40 + i * 8);
      expect(hands.at(-1)).toEqual({ id: vocal, value: 0.945 });
      expect(R.isRecording(vocal, DYNAMICS)).toBe(true);
      at(2.6);
      vi.advanceTimersByTime(700);
      expect(hands.at(-1)).toEqual({ id: vocal, value: null });
      expect(value(0.5)).toBeCloseTo(0.2);
      expect(value(1.5)).toBeCloseTo(80 / 127, 1);
      expect(value(2.5)).toBeCloseTo(120 / 127, 2);
      expect(value(3)).toBeCloseTo(0.2);
      expect(dynamics()?.mode).toBe('touch');
      expect(S.store.get().undo.length).toBe(steps + 1);
      expect(S.store.get().undo.at(-1)?.label).toBe('Record automation: Vocal dynamics');
      // (kept with the instrument, never a lane of the channel's)
      expect(channel()?.automation?.map((l) => l.param)).toEqual(['volume']);
      A.stop();
      A.undo();
      expect(dynamics()?.points).toEqual(flat);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds to Stop in Latch, and makes the lane where there was none', () => {
    strings('latch');
    play(0);
    wheel(1, 100);
    wheel(1.2, 110);
    at(4);
    A.stop();
    expect(value(3.9)).toBeCloseTo(110 / 127, 2);
    expect(dynamics()?.mode).toBe('latch');
  });

  it('replaces them from Play to Stop in Write, moved or not', () => {
    strings('write', [
      [0, 0.2],
      [BAR * 2, 0.8],
      [BAR * 4, 0.1],
    ]);
    play(0);
    expect(hands).toEqual([{ id: vocal, value: 0.2 }]);
    at(3);
    A.stop();
    expect(value(2.9)).toBeCloseTo(0.2);
    expect(value(8)).toBeCloseTo(0.1);
    expect(hands.at(-1)).toEqual({ id: vocal, value: null });
  });

  it('leaves them alone in Read, while the song is stopped, off the player, and on another control', () => {
    strings(undefined, flat);
    play(0);
    wheel(1, 100);
    A.stop();
    strings('touch', flat);
    wheel(1, 100);
    play(0);
    at(1);
    M.midi.receive('Keyboard', [0xb0, 11, 100], 1000);
    A.stop();
    expect(dynamics()?.points).toEqual(flat);
    const t = song.tracks[0] as Track;
    S.store.set({ project: song, selectedTrack: t.id });
    R.setTrackMode(t.id, 'touch', A.apply);
    play(0);
    wheel(1, 100);
    A.stop();
    expect(S.store.get().project?.tracks[0]?.instrument).toEqual(t.instrument);
    expect(hands).toEqual([]);
  });
});
