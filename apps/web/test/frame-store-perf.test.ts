import { newProject } from '@holo/session';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ActionsModule from '../src/app/actions.ts';
import type * as RemoteModule from '../src/app/remote.ts';
import type * as StoreModule from '../src/app/store.ts';
import type * as MidiModule from '../src/audio/midi.ts';
import type * as FrameModule from '../src/ui/frame.ts';

class MemoryStorage {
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

const registeredWindowEvents: string[] = [];
let rafQueue: [number, FrameRequestCallback][] = [];
let rafSeq = 0;

function runNextFrame(now: number): number {
  const due = rafQueue;
  rafQueue = [];
  for (const [, cb] of due) cb(now);
  return due.length;
}

let Frame: typeof FrameModule;
let Store: typeof StoreModule;
let Actions: typeof ActionsModule;
let Remote: typeof RemoteModule;
let Midi: typeof MidiModule;

beforeAll(async () => {
  vi.stubGlobal('localStorage', new MemoryStorage());
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('addEventListener', (type: string) => {
    registeredWindowEvents.push(type);
  });
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = ++rafSeq;
    rafQueue.push([id, cb]);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    rafQueue = rafQueue.filter(([i]) => i !== id);
  });
  vi.stubGlobal('document', {
    title: '',
    addEventListener() {},
    removeEventListener() {},
    documentElement: {
      dataset: {},
      style: { setProperty() {} },
      classList: { toggle() {}, add() {}, remove() {} },
    },
    visibilityState: 'visible',
    hidden: false,
  });

  Frame = await import('../src/ui/frame.ts');
  Store = await import('../src/app/store.ts');
  Actions = await import('../src/app/actions.ts');
  Remote = await import('../src/app/remote.ts');
  Midi = await import('../src/audio/midi.ts');
});

afterEach(() => {
  rafQueue = [];
});

describe('frame loop sleep, wake, pre-frames, and window listeners', () => {
  it('does not attach pointermove or touchmove wake listeners on window', () => {
    expect(registeredWindowEvents).toContain('pointerdown');
    expect(registeredWindowEvents).toContain('pointerup');
    expect(registeredWindowEvents).toContain('wheel');
    expect(registeredWindowEvents).toContain('keydown');
    expect(registeredWindowEvents).toContain('touchstart');
    expect(registeredWindowEvents).not.toContain('pointermove');
    expect(registeredWindowEvents).not.toContain('touchmove');
  });

  it('fully sleeps with zero scheduled frames when idle, and restarts immediately on wake()', () => {
    let calls = 0;
    const off = Frame.addFrame(() => {
      calls++;
    });
    try {
      expect(rafQueue).toHaveLength(1);
      // Advance far past AWAKE_MS so the loop goes completely to sleep
      const farFuture = performance.now() + 10_000;
      runNextFrame(farFuture);
      expect(calls).toBe(1);
      expect(rafQueue).toHaveLength(0);

      // Calling wake() restarts rAF immediately
      Frame.wake();
      expect(rafQueue).toHaveLength(1);
      runNextFrame(farFuture + 16);
      expect(calls).toBe(2);
    } finally {
      off();
    }
  });

  it('keeps running while a keepAwake predicate is true and sleeps once it turns false', () => {
    let busy = true;
    let ticks = 0;
    const stopKeep = Frame.keepAwake(() => busy);
    const off = Frame.addFrame(() => {
      ticks++;
    });
    try {
      const future = performance.now() + 20_000;
      runNextFrame(future);
      expect(ticks).toBe(1);
      expect(rafQueue).toHaveLength(1);

      busy = false;
      runNextFrame(future + 16);
      expect(ticks).toBe(2);
      expect(rafQueue).toHaveLength(0);
    } finally {
      stopKeep();
      off();
    }
  });

  it('runs addPreFrame callbacks before addFrame callbacks in the same frame and auto-removes when false', () => {
    const order: string[] = [];
    let steps = 0;
    const offDraw = Frame.addFrame(() => {
      order.push('draw');
    });
    const offPre = Frame.addPreFrame(() => {
      steps++;
      order.push(`pre:${steps}`);
      return steps < 2;
    });
    try {
      const t0 = performance.now() + 30_000;
      runNextFrame(t0);
      expect(order).toEqual(['pre:1', 'draw']);
      expect(rafQueue).toHaveLength(1);

      order.length = 0;
      runNextFrame(t0 + 16);
      expect(order).toEqual(['pre:2', 'draw']);
      // preFrame returned false so it was unregistered; loop sleeps now that t0 + 16 >= awakeUntil
      // (run one more frame if awakeUntil was extended by pre:1)
      if (rafQueue.length) {
        order.length = 0;
        runNextFrame(t0 + 10_000);
        expect(order).toEqual(['draw']);
        expect(rafQueue).toHaveLength(0);
      }
    } finally {
      offPre();
      offDraw();
    }
  });
});

describe('store shallow equality, REMEMBER_SET, and wake()', () => {
  it('short-circuits empty and Object.is-equal patches without notifying subscribers', () => {
    const initial = Store.store.get();
    let notifications = 0;
    const unsub = Store.store.subscribe(() => {
      notifications++;
    });
    try {
      Store.store.set({});
      Store.store.set({ tool: initial.tool, zoom: initial.zoom, inspector: initial.inspector });
      expect(notifications).toBe(0);
      expect(Store.store.get()).toBe(initial);

      const nextTool = initial.tool === 'pointer' ? 'pencil' : 'pointer';
      Store.store.set({ tool: nextTool });
      expect(notifications).toBe(1);
      expect(Store.store.get().tool).toBe(nextTool);

      // Setting the exact same value again is a no-op
      Store.store.set({ tool: nextTool });
      expect(notifications).toBe(1);
    } finally {
      unsub();
    }
  });

  it('wakes a sleeping frame loop when store.set mutates state', () => {
    const off = Frame.addFrame(() => {});
    try {
      runNextFrame(performance.now() + 50_000);
      expect(rafQueue).toHaveLength(0);

      Store.store.set({ inspector: !Store.store.get().inspector });
      expect(rafQueue).toHaveLength(1);
    } finally {
      off();
    }
  });
});

describe('actions: locate wake, rAF gesture coalescing, and routing diff', () => {
  it('locate() wakes the frame loop without firing store subscribers', () => {
    const off = Frame.addFrame(() => {});
    let storeNotified = 0;
    const unsub = Store.store.subscribe(() => {
      storeNotified++;
    });
    try {
      runNextFrame(performance.now() + 60_000);
      expect(rafQueue).toHaveLength(0);

      Actions.locate(960);
      expect(storeNotified).toBe(0);
      expect(rafQueue).toHaveLength(1);
    } finally {
      off();
      unsub();
    }
  });

  it('coalesces multiple gestureChange calls within one frame and flushes synchronously on endGesture', () => {
    const song = newProject('Gesture Perf');
    const trackId = song.tracks[0]?.id as string;
    Store.store.set({ project: song, undo: [], redo: [], saveState: 'saved' });
    let updates = 0;
    const unsub = Store.store.subscribe(() => {
      updates++;
    });
    try {
      Actions.beginGesture('Volume');
      Actions.gestureChange([{ op: 'updateChannel', target: trackId, patch: { volume: -12 } }]);
      Actions.gestureChange([{ op: 'updateChannel', target: trackId, patch: { volume: -9 } }]);
      Actions.gestureChange([{ op: 'updateChannel', target: trackId, patch: { volume: -6 } }]);
      // Not applied yet before the next animation frame
      expect(updates).toBe(0);

      // One frame flushes all accumulated ops in a single store.set
      runNextFrame(performance.now());
      expect(updates).toBe(1);
      expect(Store.store.get().project?.tracks[0]?.channel.volume).toBe(-6);

      // Final drag move followed immediately by endGesture (before next rAF) flushes synchronously
      Actions.gestureChange([{ op: 'updateChannel', target: trackId, patch: { volume: -3 } }]);
      Actions.endGesture();
      expect(Store.store.get().project?.tracks[0]?.channel.volume).toBe(-3);
      expect(Store.store.get().undo).toHaveLength(1);
      expect(Store.store.get().undo[0]?.project).toBe(song);
    } finally {
      unsub();
    }
  });

  it('cancelGesture drops pending ops cleanly with zero undo step', () => {
    const song = newProject('Cancel Perf');
    const trackId = song.tracks[0]?.id as string;
    const beforeVol = song.tracks[0]?.channel.volume;
    Store.store.set({ project: song, undo: [], redo: [] });

    Actions.beginGesture('Volume');
    Actions.gestureChange([{ op: 'updateChannel', target: trackId, patch: { volume: -24 } }]);
    Actions.cancelGesture();
    runNextFrame(performance.now());
    expect(Store.store.get().project).toBe(song);
    expect(Store.store.get().project?.tracks[0]?.channel.volume).toBe(beforeVol);
    expect(Store.store.get().undo).toHaveLength(0);
  });

  it('refreshRouting skips midi.setRoutes when routes have not structurally changed', () => {
    const song = newProject('Routing Perf');
    const trackId = song.tracks[0]?.id as string;
    Store.store.set({ project: song, selectedTrack: trackId });
    const spy = vi.spyOn(Midi.midi, 'setRoutes');
    try {
      Actions.refreshRouting();
      const afterFirst = spy.mock.calls.length;
      // Repeated refresh with identical routes is a no-op
      Actions.refreshRouting();
      Actions.refreshRouting();
      expect(spy.mock.calls.length).toBe(afterFirst);

      // Changing selectedTrack triggers a single update
      Store.store.set({ selectedTrack: null });
      Actions.refreshRouting();
      expect(spy.mock.calls.length).toBe(afterFirst + 1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('remote store: playhead-only fast path and in-place meter tuple reuse', () => {
  it('updates playhead without notifying React subscribers while notifying on structural changes', () => {
    const firstTrack = {
      id: 'trk_1',
      name: 'Piano',
      color: '#5cb8ff',
      kind: 'instrument' as const,
      sub: 'Piano',
      armed: false,
      mute: false,
      solo: false,
      volume: 0,
      pan: 0,
    };
    const baseState = {
      project: 'prj_1',
      title: 'Demo',
      playing: true,
      recording: false,
      tick: 0,
      position: '1 1 1',
      bpm: 120,
      selection: { track: 'trk_1' },
      cycle: { on: false, start: 0, end: 0 },
      middleC: 'C3',
      device: 'Studio',
      audio: true,
      seconds: 0,
      sig: '4/4',
      key: null,
      metronome: false,
      countIn: 0,
      canUndo: false,
      canRedo: false,
      saveState: 'saved',
      markers: [],
      tracks: [firstTrack],
      master: { volume: 0 },
      tempo: [{ tick: 0, bpm: 120 }],
      meter: [{ tick: 0, num: 4, den: 4 }],
      hidden: false,
    };

    let renders = 0;
    const unsub = Remote.remote.subscribe(() => {
      renders++;
    });
    const offFrame = Frame.addFrame(() => {});
    try {
      // Initial studio state notifies React once
      Remote.handleRemoteMessage({ type: 'studio', name: 'Studio', state: { ...baseState, updated: 1 } });
      expect(renders).toBe(1);
      const entryRef = Remote.activeStudio();

      // Put frame loop to sleep so we can verify playhead-only wake
      runNextFrame(performance.now() + 90_000);
      expect(rafQueue).toHaveLength(0);

      // Playhead-only updates during playback: zero React notifications, in-place state + remotePlayhead + wake()
      Remote.handleRemoteMessage({
        type: 'studio',
        name: 'Studio',
        state: { ...baseState, tick: 960, position: '1 2 1', seconds: 0.5, updated: 2 },
      });
      Remote.handleRemoteMessage({
        type: 'studio',
        name: 'Studio',
        state: { ...baseState, tick: 1920, position: '1 3 1', seconds: 1.0, updated: 3 },
      });
      expect(renders).toBe(1);
      expect(Remote.activeStudio()).toBe(entryRef);
      expect(Remote.activeStudio()?.state.tick).toBe(1920);
      expect(Remote.remotePlayhead('Studio')).toMatchObject({ tick: 1920, position: '1 3 1', seconds: 1.0 });
      expect(rafQueue).toHaveLength(1);

      // Structural change (mute toggled) immediately notifies React
      Remote.handleRemoteMessage({
        type: 'studio',
        name: 'Studio',
        state: {
          ...baseState,
          tick: 2400,
          tracks: [{ ...firstTrack, mute: true }],
          updated: 4,
        },
      });
      expect(renders).toBe(2);
      expect(Remote.activeStudio()?.state.tracks[0]?.mute).toBe(true);
    } finally {
      unsub();
      offFrame();
    }
  });

  it('mutates existing meter tuples in-place without allocating new tuples', () => {
    Remote.handleRemoteMessage({
      type: 'meters',
      name: 'Studio',
      levels: [
        ['trk_1', 0.4, 0.3],
        ['master', 0.5, 0.5],
      ],
    });
    const trackTuple = Remote.levels.get('trk_1');
    const masterTuple = Remote.levels.get('master');
    expect(trackTuple).toEqual([0.4, 0.3]);
    expect(masterTuple).toEqual([0.5, 0.5]);

    Remote.handleRemoteMessage({
      type: 'meters',
      name: 'Studio',
      levels: [
        ['trk_1', 0.8, 0.7],
        ['master', 0.9, 0.85],
      ],
    });
    expect(Remote.levels.get('trk_1')).toBe(trackTuple);
    expect(Remote.levels.get('master')).toBe(masterTuple);
    expect(trackTuple).toEqual([0.8, 0.7]);
    expect(masterTuple).toEqual([0.9, 0.85]);
  });
});
