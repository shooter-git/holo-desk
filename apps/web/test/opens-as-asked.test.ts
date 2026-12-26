/**
 * What the studio opens is what was asked for last: the song pressed last, whatever order the songs
 * come in, and the microphone chosen, though another was on its way. And nothing is left waiting: a
 * recording that can't be stretched, a hall kept after its worker has gone.
 */
import { generateSpace, impulseBuffers, prepareImpulse } from '@holo/engine';
import { newProject, newTrack, type Project } from '@holo/session';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActionsModule from '../src/app/actions.ts';
import type * as ApiModule from '../src/app/api.ts';
import type * as StoreModule from '../src/app/store.ts';
import type * as EngineModule from '../src/audio/engine.ts';
import type * as CacheModule from '../src/audio/impulse-cache.ts';

/** The workers the page starts, each answering when the test says. */
const workers = vi.hoisted(() => {
  class Fake {
    static made: Fake[] = [];
    asked: { key: string; id: number }[] = [];
    ended = false;
    onmessage: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onmessageerror: ((e: unknown) => void) | null = null;
    constructor() {
      Fake.made.push(this);
    }
    postMessage(m: { key: string; id: number }) {
      this.asked.push(m);
    }
    terminate() {
      this.ended = true;
    }
  }
  return Fake;
});
vi.mock('../src/audio/impulse.worker.ts?worker', () => ({ default: workers }));
vi.mock('../src/audio/stretch.worker.ts?worker', () => ({ default: workers }));

let S: typeof StoreModule;
let A: typeof ActionsModule;
let E: typeof EngineModule;
let H: typeof CacheModule;
let api: (typeof ApiModule)['api'];

beforeAll(async () => {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  });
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
  E = await import('../src/audio/engine.ts');
  H = await import('../src/audio/impulse-cache.ts');
  api = (await import('../src/app/api.ts')).api;
});

beforeEach(() => {
  workers.made.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A promise settled by the test. */
function later<T>() {
  let ok!: (v: T) => void;
  let fail!: (err: Error) => void;
  const promise = new Promise<T>((a, b) => {
    ok = a;
    fail = b;
  });
  return { promise, ok, fail };
}
const settled = () => new Promise((r) => setTimeout(r, 5));

const song = (id: string): Project => ({ ...newProject(id), id });

describe('the song that opens', () => {
  it('is the one pressed last, though the one before it comes later', async () => {
    const coming = new Map([
      ['prj_slow', later<Project>()],
      ['prj_quick', later<Project>()],
    ]);
    vi.spyOn(api, 'project').mockImplementation(
      (id: string) => (coming.get(id) as ReturnType<typeof later>).promise as never,
    );
    S.store.set({ project: song('prj_open'), dialog: 'projects' as never });
    const first = A.openProject('prj_slow');
    const second = A.openProject('prj_quick');
    coming.get('prj_quick')?.ok(song('prj_quick'));
    await second;
    expect(S.store.get().project?.id).toBe('prj_quick');
    coming.get('prj_slow')?.ok(song('prj_slow'));
    await first;
    expect(S.store.get().project?.id).toBe('prj_quick');
  });

  it('is the one pressed last when they come in the order they were pressed: the first is never shown', async () => {
    const slow = later<Project>();
    const quick = later<Project>();
    vi.spyOn(api, 'project').mockImplementation(((id: string) => (id === 'prj_a' ? quick : slow).promise) as never);
    S.store.set({ project: song('prj_open') });
    const opened: (string | undefined)[] = [];
    const off = S.store.subscribe(() => opened.push(S.store.get().project?.id));
    const both = [A.openProject('prj_a'), A.openProject('prj_b')];
    quick.ok(song('prj_a'));
    await settled();
    slow.ok(song('prj_b'));
    await Promise.all(both);
    off();
    expect(S.store.get().project?.id).toBe('prj_b');
    expect(opened).not.toContain('prj_a');
  });

  it('is the one asked for before, when the last couldn’t be opened', async () => {
    const [b, c] = [later<Project>(), later<Project>()];
    vi.spyOn(api, 'project').mockImplementation(((id: string) => (id === 'prj_b' ? b : c).promise) as never);
    vi.spyOn(api, 'importMidi').mockRejectedValue(new Error('not a MIDI file'));
    for (const then of [() => A.openProject('prj_c'), () => A.importMidiFile(new File([], 'a.mid'))]) {
      S.store.set({ project: song('prj_open') });
      const first = A.openProject('prj_b');
      const last = then();
      b.ok(song('prj_b'));
      c.fail(new Error('No such song'));
      await Promise.all([first, last]);
      expect(S.store.get().project?.id).toBe('prj_b');
    }
  });

  it('is what was asked for, though the open one is read again meanwhile, saved elsewhere', async () => {
    const [again, pressed] = [later<Project>(), later<Project>()];
    vi.spyOn(api, 'project').mockImplementation(
      ((id: string) => (id === 'prj_open' ? again : pressed).promise) as never,
    );
    S.store.set({ project: song('prj_open'), saveState: 'saved' });
    // read again first, then the one pressed
    const both = [A.openProject('prj_b'), A.openProject('prj_open', true)];
    again.ok({ ...song('prj_open'), title: 'As saved elsewhere' });
    await settled();
    expect(S.store.get().project?.title).toBe('As saved elsewhere');
    pressed.ok(song('prj_b'));
    await Promise.all(both);
    expect(S.store.get().project?.id).toBe('prj_b');
  });

  it('isn’t taken away again by the one before, read again too late', async () => {
    const [again, pressed] = [later<Project>(), later<Project>()];
    vi.spyOn(api, 'project').mockImplementation(
      ((id: string) => (id === 'prj_open' ? again : pressed).promise) as never,
    );
    S.store.set({ project: song('prj_open'), saveState: 'saved' });
    const both = [A.openProject('prj_open', true), A.openProject('prj_b')];
    pressed.ok(song('prj_b'));
    await settled();
    again.ok(song('prj_open'));
    await Promise.all(both);
    expect(S.store.get().project?.id).toBe('prj_b');
  });

  it('stays, with a conflict’s answer for the song it was asked of', async () => {
    const theirs = later<Project>();
    vi.spyOn(api, 'project').mockReturnValue(theirs.promise as never);
    S.store.set({ project: song('prj_one'), serverRevision: 1, saveState: 'conflict' });
    const mine = A.resolveConflict('mine');
    S.store.set({ project: song('prj_two'), serverRevision: 7, saveState: 'saved' });
    theirs.ok({ ...song('prj_one'), revision: 9 });
    await mine;
    expect(S.store.get()).toMatchObject({ serverRevision: 7, saveState: 'saved' });
  });
});

/** What a test looks into the engine for. */
interface Inside {
  ctx: unknown;
  node: unknown;
  port: unknown;
  inputWanted: boolean;
  inputRecorded: boolean;
  inputSource: unknown;
  openInput(): Promise<void>;
}

describe('the microphone', () => {
  /** The engine running, with a browser that opens each microphone when the test says. */
  function mics() {
    const engine = new E.AudioEngine();
    const inside = engine as unknown as Inside;
    const running = () => ({
      state: 'running',
      createMediaStreamSource: (s: unknown) => ({ stream: s, connect() {}, disconnect() {} }),
    });
    inside.ctx = running();
    inside.node = {};
    inside.inputWanted = true;
    inside.inputRecorded = true;
    const asked: { device: string; stream: ReturnType<typeof later<unknown>>; stopped: boolean }[] = [];
    vi.stubGlobal('navigator', {
      hardwareConcurrency: 4,
      mediaDevices: {
        getUserMedia: ({ audio }: { audio: { deviceId?: { exact: string } } }) => {
          const one = { device: audio.deviceId?.exact ?? '', stream: later<unknown>(), stopped: false };
          asked.push(one);
          return one.stream.promise;
        },
      },
    });
    const come = (i: number) => {
      const one = asked[i] as (typeof asked)[number];
      one.stream.ok({ device: one.device, getTracks: () => [{ stop: () => (one.stopped = true) }] });
    };
    const open = () => (inside.inputSource as { stream: { device: string } } | null)?.stream.device ?? null;
    return { engine, inside, asked, come, open, running };
  }

  it('is the chosen one, though the default was still opening when it was chosen', async () => {
    const { engine, inside, asked, come, open } = mics();
    void inside.openInput();
    const chosen = engine.setInput('usb');
    come(0);
    await settled();
    expect(asked.map((a) => [a.device, a.stopped])).toEqual([
      ['', true],
      ['usb', false],
    ]);
    expect([open(), engine.recordInputComing]).toEqual([null, true]);
    come(1);
    await chosen;
    expect([open(), engine.recordInputComing]).toEqual(['usb', false]);
  });

  it('is asked for once while the browser asks the user', async () => {
    const { inside, asked, come, open } = mics();
    void inside.openInput();
    void inside.openInput();
    expect(asked.length).toBe(1);
    come(0);
    await settled();
    expect(open()).toBe('');
  });

  it('is opened though the one before it couldn’t be, and only the chosen one’s trouble is said', async () => {
    const { engine, inside, asked, come, open } = mics();
    const said: string[] = [];
    engine.onInputError((m) => said.push(m));
    void inside.openInput();
    const chosen = engine.setInput('usb');
    asked[0]?.stream.fail(new Error('gone'));
    await settled();
    come(1);
    await chosen;
    expect([open(), said]).toEqual(['usb', []]);
    const other = engine.setInput('missing');
    asked[2]?.stream.fail(new Error('no such microphone'));
    await other;
    expect([open(), said, engine.recordInputComing]).toEqual([null, ['no such microphone'], false]);
  });

  it('goes to the audio as it is by then, and to none that is closed or needs none', async () => {
    const { inside, asked, come, open, running } = mics();
    void inside.openInput();
    inside.ctx = running();
    come(0);
    await settled();
    expect(open()).toBe('');
    inside.inputSource = null;
    void inside.openInput();
    inside.inputWanted = false;
    come(1);
    await settled();
    expect([open(), asked[1]?.stopped]).toEqual([null, true]);
  });

  it('is waited for by Record, with the sounds, and a take starts when it’s open', async () => {
    const engine = E.engine;
    const p = song('prj_take');
    p.tracks = [{ ...newTrack('Voice', { type: 'synth', preset: 'Soft Keys' }), kind: 'audio', armed: true }];
    S.store.set({ project: p, playing: false, recording: false, playWaiting: null, countIn: 0 });
    vi.spyOn(engine, 'started', 'get').mockReturnValue(true);
    const coming = vi.spyOn(engine, 'recordInputComing', 'get').mockReturnValue(true);
    const play = vi.spyOn(engine, 'play').mockImplementation(() => undefined);
    await A.toggleRecord();
    expect([S.store.get().playWaiting, play.mock.calls.length]).toEqual(['record', 0]);
    coming.mockReturnValue(false);
    (engine as unknown as { pendingChanged(): void }).pendingChanged();
    expect([S.store.get().playWaiting, play.mock.calls.length]).toEqual([null, 1]);
    S.store.set({ playing: false, recording: false });
    // (Play doesn't: it isn't recording)
    coming.mockReturnValue(true);
    await A.togglePlay();
    expect(play.mock.calls.length).toBe(2);
    S.store.set({ playing: false });
  });
});

describe('Record', () => {
  /** The engine as it is with these tracks, the browser's question about the microphone never answered. */
  function unanswered(tracks: Partial<Project['tracks'][number]>[]) {
    const engine = new E.AudioEngine();
    const inside = engine as unknown as Inside & { syncInputs(p: Project): void };
    vi.stubGlobal('navigator', {
      hardwareConcurrency: 4,
      mediaDevices: { getUserMedia: () => new Promise(() => {}) },
    });
    inside.ctx = { state: 'running' };
    inside.node = {};
    inside.port = { postMessage() {} };
    const put = (over: Partial<Project['tracks'][number]>[]) =>
      inside.syncInputs({
        ...song('prj_mic'),
        tracks: over.map((o, i) => ({ ...newTrack(`T${i}`, { type: 'synth', preset: 'Soft Keys' }), ...o })),
      });
    put(tracks);
    void inside.openInput();
    return { engine, put };
  }
  const listens = { input: 0, channels: 1 as const, monitor: true };

  it('waits for a microphone only when an armed track records it', () => {
    const { engine, put } = unanswered([{ kind: 'audio', armed: true }]);
    expect(engine.recordInputComing).toBe(true);
    // only heard, disarmed since, or gone since: there's nothing of it to miss
    put([{ armed: true }, { kind: 'audio', armed: false, audioInput: listens }]);
    expect(engine.recordInputComing).toBe(false);
    put([{ armed: true }, { kind: 'audio', armed: false }]);
    expect(engine.recordInputComing).toBe(false);
    put([{ armed: true }]);
    expect(engine.recordInputComing).toBe(false);
    put([{ kind: 'audio', armed: true, audioInput: listens }]);
    expect(engine.recordInputComing).toBe(true);
  });

  it('waits for the same unanswered question once', () => {
    const { engine } = unanswered([{ kind: 'audio', armed: true }]);
    engine.dontWaitForInput();
    expect(engine.recordInputComing).toBe(false);
  });
});

describe('a recording that can’t be stretched', () => {
  it('is said to have failed, so Play stops waiting for it', async () => {
    const { AudioFiles } = await import('../src/audio/files.ts');
    const files = new AudioFiles();
    files.readCopiesWith(null);
    vi.stubGlobal('caches', undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ArrayBuffer(8)));
    const ctx = {
      sampleRate: 48000,
      decodeAudioData: async () => ({
        length: 100,
        numberOfChannels: 1,
        sampleRate: 48000,
        getChannelData: () => new Float32Array(100),
      }),
    } as unknown as BaseAudioContext;
    const clip = files.load('prj_x', { file: 'aud_x', stretch: 1.25 }, ctx);
    const said = clip.then(
      () => 'played',
      (err: Error) => err.message,
    );
    await vi.waitFor(() => expect(workers.made.length).toBe(1));
    workers.made[0]?.onmessage?.({ data: { id: workers.made[0]?.asked[0]?.id, error: 'out of memory' } });
    expect(await said).toBe('A recording couldn’t be stretched: out of memory');
  });
});

describe('a hall made here', () => {
  it('is kept by the page: its worker is gone as soon as it’s in', async () => {
    const kept = new Map<string, Response>();
    let listed = 0;
    vi.stubGlobal('caches', {
      open: async () => ({
        put: async (url: string, r: Response) => {
          // (a write takes a moment, longer than the worker has)
          await settled();
          kept.set(url, r);
        },
        match: async (url: string) => kept.get(url)?.clone(),
        keys: async () => {
          listed++;
          return [...kept.keys()].map((u) => ({ url: `https://studio.test${u}` }));
        },
        delete: async () => true,
      }),
    });
    const engine = new E.AudioEngine();
    const inside = engine as unknown as {
      impulseQueue: unknown[];
      impulsesSent: Set<string>;
      impulseMade: { next(k: string): number };
      makeImpulses(): void;
    };
    const hall = prepareImpulse(generateSpace('room', 7, 0.3, 48000));
    for (const key of ['one', 'two']) {
      inside.impulsesSent.add(key);
      inside.impulseQueue.push({
        key,
        source: { kind: 'space' },
        rate: 48000,
        engine: 'eng',
        ask: {},
        made: inside.impulseMade.next(key),
      });
      inside.makeImpulses();
    }
    for (const w of workers.made) {
      const packed = H.packImpulse(hall);
      w.onmessage?.({ data: { key: w.asked[0]?.key, data: structuredClone(hall), packed } });
      expect(w.ended).toBe(true);
    }
    await vi.waitFor(() => expect(kept.size).toBe(2));
    await settled();
    const back = await H.keptImpulse('eng', 'two');
    expect(back?.length).toBe(hall.length);
    expect(impulseBuffers(back as typeof hall).length).toBe(impulseBuffers(hall).length);
    // (the cache is looked through for another engine's halls once, not at every save)
    expect(listed).toBe(1);
  });

  it('isn’t kept when a knob has been turned past it since', async () => {
    const put = vi.fn(async () => {});
    vi.stubGlobal('caches', { open: async () => ({ put, match: async () => undefined, keys: async () => [] }) });
    const inside = new E.AudioEngine() as unknown as {
      impulseQueue: unknown[];
      impulsesSent: Set<string>;
      impulseMade: { next(k: string): number };
      makeImpulses(): void;
    };
    const hall = prepareImpulse(generateSpace('room', 7, 0.3, 48000));
    inside.impulsesSent.add('past');
    inside.impulseQueue.push({
      key: 'past',
      source: { kind: 'space' },
      rate: 48000,
      engine: 'eng',
      ask: {},
      made: inside.impulseMade.next('past'),
    });
    inside.makeImpulses();
    inside.impulsesSent.delete('past');
    const [w] = workers.made;
    w?.onmessage?.({ data: { key: 'past', data: structuredClone(hall), packed: H.packImpulse(hall) } });
    await settled();
    expect(put).not.toHaveBeenCalled();
  });
});
