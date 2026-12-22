import { type Note, newProject, newRegion, newTrack, PPQ, type Project } from '@holo/session';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AgentModule from '../src/app/agent.ts';
import type { AgentState, JobView } from '../src/app/agent.ts';
import type { Actions, BarState } from '../src/app/commands.ts';
import type * as StoreModule from '../src/app/store.ts';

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

const storage = new Storage();
/** Whether you're at this device (app/presence.ts), as a test says. */
const presence = vi.hoisted(() => ({ here: true }));
vi.mock('../src/app/presence.ts', () => ({
  AWAY_MS: 120_000,
  isHere: (shown: boolean, idle: number) => shown && idle < 120_000,
  atDevice: () => presence.here,
  useAtDevice: () => presence.here,
  watchAtDevice: () => () => undefined,
  installPresence: () => undefined,
}));
let A: typeof AgentModule;
let S: typeof StoreModule;
let C: typeof import('../src/app/commands.ts');

beforeAll(async () => {
  // the modules read the browser's storage as they load: theirs is this one
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', globalThis);
  S = await import('../src/app/store.ts');
  A = await import('../src/app/agent.ts');
  C = await import('../src/app/commands.ts');
});

afterEach(() => {
  vi.useRealTimers();
});

const ON = { enabled: true, allowed: true, pairing: false, runner: { connected: true, keyed: true } };
const OFF = { ...ON, enabled: false };

function job(patch: Partial<JobView> = {}): JobView {
  return {
    id: 'agj_000000000001',
    project: 'prj_a',
    device: 'dev_me',
    state: 'waiting',
    request: 'Add a bass line',
    started: 1000,
    ...patch,
  };
}

/** The agent on, for this device (`dev_me`). */
function on(): AgentState {
  return A.reduce(A.reduce(A.EMPTY, { type: 'me', id: 'dev_me' }), { type: 'info', info: ON });
}

/**
 * The song's last exchange, as the bar shows it under its field. Every time it's read here, the page's
 * whole conversation is read too, and ends with the very same exchange.
 */
function exchange(a: AgentState, project: string): AgentModule.Exchange | null {
  const last = A.exchange(a, project);
  expect(A.conversation(a, project).at(-1) ?? null).toEqual(last);
  return last;
}

describe('with the agent off', () => {
  it('shows nothing, and keeps nothing to show', () => {
    let a = on();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running' }), barOpen: false });
    a = A.reduce(a, { type: 'thread', project: 'prj_a', turns: [] });
    expect(exchange(a, 'prj_a')).not.toBeNull();
    expect(A.barSign(a, 'prj_a')).toBe('busy');
    // turned off (on another device, say): the jobs and the conversation go with it
    a = A.reduce(a, { type: 'info', info: OFF });
    expect(A.isOn(a)).toBe(false);
    expect(a.jobs).toEqual({});
    expect(a.thread).toBeNull();
    expect(exchange(a, 'prj_a')).toBeNull();
    expect(A.barSign(a, 'prj_a')).toBeNull();
    // a device that isn't allowed sees nothing either, on or not
    const stranger = A.reduce(A.EMPTY, { type: 'info', info: { ...ON, allowed: false } });
    expect(A.isOn(stranger)).toBe(false);
    expect(exchange(stranger, 'prj_a')).toBeNull();
  });

  it('ignores the agent’s messages and reports nothing', () => {
    A.agent.dispatch({ type: 'info', info: OFF });
    expect(S.store.get().agentReport).toBe(false);
    const r = A.agentMessage({ type: 'agent-status', job: job({ state: 'running' }) });
    expect(r.handled).toBe(true);
    expect(r.effects).toBeUndefined();
    expect(A.agent.get().jobs).toEqual({});
    expect(A.helloFields()).toEqual({});
    // on, and Undo and Redo are reported again
    A.agent.dispatch({ type: 'info', info: ON });
    expect(S.store.get().agentReport).toBe(true);
    A.agent.dispatch({ type: 'info', info: OFF });
    expect(S.store.get().agentReport).toBe(false);
  });

  it('offers no request row in the bar, only the studio’s commands', () => {
    const state = barState();
    const act = new Proxy({} as Actions, { get: () => () => undefined });
    const rows = C.barRows('make the bass louder', state, act);
    expect(rows.map((r) => r.id)).toEqual(['find-sound']);
  });
});

describe('a job, as the host tells it', () => {
  it('works, then replies, under the field', () => {
    let a = on();
    a = A.reduce(a, { type: 'sending', project: 'prj_a', request: 'Add a bass line', at: 999 });
    let ex = exchange(a, 'prj_a');
    expect(ex).toMatchObject({ job: null, request: 'Add a bass line', working: true, reply: null });
    expect(A.barSign(a, 'prj_a')).toBe('busy');

    a = A.reduce(a, { type: 'status', job: job(), barOpen: true });
    expect(a.sending).toBeNull();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running', line: 'Writing bars 5–8' }), barOpen: true });
    ex = exchange(a, 'prj_a');
    expect(ex).toMatchObject({ job: 'agj_000000000001', working: true, line: 'Writing bars 5–8', mine: true });

    a = A.reduce(a, {
      type: 'status',
      job: job({ state: 'done', label: 'Bass line', reply: 'Added a bass line in bars 5–8.' }),
      barOpen: true,
    });
    ex = exchange(a, 'prj_a');
    expect(ex).toMatchObject({ working: false, reply: 'Added a bass line in bars 5–8.', permission: null });
    expect(A.barSign(a, 'prj_a')).toBeNull();
    // (the bar was open: nothing waits to be seen)
    expect(a.unseen).toEqual([]);
  });

  it('marks the bar’s button when a request ends while the bar is closed, whichever device asked', () => {
    let a = on();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running' }), barOpen: false });
    expect(A.barSign(a, 'prj_a')).toBe('busy');
    // another song's job isn't the open song's ring
    expect(A.barSign(a, 'prj_b')).toBeNull();
    // another device's turns it too, and leaves its reply waiting here as well: it's one studio
    const theirs = A.reduce(on(), {
      type: 'status',
      job: job({ device: 'dev_other', state: 'running' }),
      barOpen: false,
    });
    expect(A.barSign(theirs, 'prj_a')).toBe('busy');
    expect(
      A.reduce(theirs, { type: 'status', job: job({ device: 'dev_other', state: 'done' }), barOpen: false }).unseen,
    ).toEqual(['prj_a']);
    // one stopped leaves no reply to read
    expect(
      A.reduce(theirs, { type: 'status', job: job({ device: 'dev_other', state: 'cancelled' }), barOpen: false })
        .unseen,
    ).toEqual([]);
    // another device's this studio never knew at work ended before it connected (or is told again):
    // whether its reply waits is the host's to say
    expect(
      A.reduce(on(), { type: 'status', job: job({ device: 'dev_other', state: 'done' }), barOpen: false }).unseen,
    ).toEqual([]);

    a = A.reduce(a, { type: 'status', job: job({ state: 'done', reply: 'Done.' }), barOpen: false });
    expect(A.barSign(a, 'prj_a')).toBe('done');
    // told again (the same end), still once; opening the bar clears it
    a = A.reduce(a, { type: 'status', job: job({ state: 'done', reply: 'Done.' }), barOpen: false });
    expect(a.unseen).toEqual(['prj_a']);
    a = A.reduce(a, { type: 'seen', project: 'prj_a' });
    expect(A.barSign(a, 'prj_a')).toBeNull();
  });

  it('keeps a reply on another song waiting until that song’s is seen', () => {
    const other = (patch: Partial<JobView> = {}) =>
      job({ id: 'agj_000000000002', project: 'prj_b', title: 'Second song', started: 2000, ...patch });
    let a = on();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running', title: 'First song' }), barOpen: false });
    a = A.reduce(a, { type: 'status', job: other({ state: 'running', line: 'Writing the bridge' }), barOpen: false });
    // each song's button turns for its own request only
    expect(A.barSign(a, 'prj_a')).toBe('busy');
    expect(A.barSign(a, 'prj_b')).toBe('busy');
    expect(A.barSign(a, 'prj_c')).toBeNull();
    // with one song open, the other's request is the bar's to offer; with neither, both, oldest first
    expect(A.songRequests(a, 'prj_a')).toEqual([
      {
        project: 'prj_b',
        job: 'agj_000000000002',
        title: 'Second song',
        working: true,
        line: 'Writing the bridge',
        started: 2000,
      },
    ]);
    expect(A.songRequests(a, 'prj_c').map((r) => r.project)).toEqual(['prj_a', 'prj_b']);
    expect([...A.songSigns(a)]).toEqual([
      ['prj_a', 'busy'],
      ['prj_b', 'busy'],
    ]);

    // the first song's ends while the bar is open on the second (`barOpen` false: not on its song)
    a = A.reduce(a, {
      type: 'status',
      job: job({ state: 'done', reply: 'Done.', title: 'First song' }),
      barOpen: false,
    });
    expect(a.unseen).toEqual(['prj_a']);
    // the second song is still worked on: its ring, and the dot for the first's reply
    expect(A.barSign(a, 'prj_b')).toBe('busy done');
    expect(A.barSign(a, 'prj_c')).toBe('done');
    expect(A.songRequests(a, 'prj_b')).toMatchObject([{ project: 'prj_a', working: false, line: null }]);
    // (those at work come first)
    expect(A.songRequests(a, null).map((r) => [r.project, r.working])).toEqual([
      ['prj_b', true],
      ['prj_a', false],
    ]);
    expect([...A.songSigns(a)]).toEqual([
      ['prj_b', 'busy'],
      ['prj_a', 'done'],
    ]);
    // seeing the second song's conversation doesn't take the first's reply as seen
    a = A.reduce(a, { type: 'seen', project: 'prj_b' });
    expect(a.unseen).toEqual(['prj_a']);
    a = A.reduce(a, { type: 'seen', project: 'prj_a' });
    expect(a.unseen).toEqual([]);
    expect(A.barSign(a, 'prj_a')).toBeNull();
    expect(A.songRequests(a, null).map((r) => r.project)).toEqual(['prj_b']);
    // another device's request on a song is offered here too, and has its ring in the Songs dialog
    let theirs = A.reduce(on(), {
      type: 'status',
      job: other({ device: 'dev_other', state: 'running' }),
      barOpen: false,
    });
    expect(A.songRequests(theirs, 'prj_a')).toMatchObject([{ project: 'prj_b', working: true }]);
    expect([...A.songSigns(theirs)]).toEqual([['prj_b', 'busy']]);
    theirs = A.reduce(theirs, {
      type: 'status',
      job: other({ device: 'dev_other', state: 'done', reply: 'Done.' }),
      barOpen: false,
    });
    expect([...A.songSigns(theirs)]).toEqual([['prj_b', 'done']]);
    expect(A.barSign(theirs, 'prj_a')).toBe('done');
    // seen on the device that asked (the host says so): gone here too
    theirs = A.reduce(theirs, { type: 'seen', project: 'prj_b' });
    expect([...A.songSigns(theirs)]).toEqual([]);
    // a new conversation on a song lets its waiting reply go
    let b = A.reduce(on(), { type: 'status', job: job({ state: 'done' }), barOpen: false });
    expect(b.unseen).toEqual(['prj_a']);
    b = A.reduce(b, { type: 'reset', project: 'prj_a' });
    expect(b.unseen).toEqual([]);
  });

  it('offers the requests on other songs as rows of the bar', () => {
    const opened: string[] = [];
    const run = { scan: () => undefined, reset: () => undefined, open: (r: { job: string }) => opened.push(r.job) };
    const elsewhere = [
      { project: 'prj_b', job: 'agj_000000000002', title: 'Second song', working: true, line: null, started: 2 },
      { project: 'prj_c', job: 'agj_000000000003', title: null, working: false, line: null, started: 3 },
    ];
    const rows = A.agentCommands({ on: true, project: 'prj_a', scan: null, busy: true, elsewhere }, run);
    // a reply that waits is offered with nothing typed, even while this song's request works; a song
    // still at work is found by name
    expect(rows.suggest.map((r) => [r.id, r.title, r.group])).toEqual([
      ['agent-song-prj_c', 'Another song: a reply is waiting', 'Agent'],
    ]);
    expect(rows.commands.map((r) => [r.id, r.title])).toEqual([
      ['agent-new', 'Start a new conversation with the agent'],
      ['agent-song-prj_b', '“Second song”: the agent is at work'],
      ['agent-song-prj_c', 'Another song: a reply is waiting'],
    ]);
    rows.suggest[0]?.run();
    expect(opened).toEqual(['agj_000000000003']);
    // none on other songs: nothing more than before
    expect(A.agentCommands({ on: true, project: 'prj_a', scan: null, busy: false }, run).suggest).toEqual([]);
    expect(A.agentCommands({ on: false, project: 'prj_a', scan: null, busy: false, elsewhere }, run).suggest).toEqual(
      [],
    );
  });

  it('tells the studio whether its job runs, and the step’s final name', () => {
    const a = on();
    expect(A.statusEffects(a, job({ state: 'running' }))).toEqual({ running: true });
    expect(A.statusEffects(a, job({ state: 'done', label: 'Bass line' }))).toEqual({
      running: false,
      label: 'Bass line',
    });
    expect(A.statusEffects(a, job({ state: 'cancelled', error: 'Stopped' }))).toEqual({ running: false });
    expect(A.statusEffects(a, job({ device: 'dev_other', state: 'running' }))).toBeNull();
  });

  it('goes where the reply says only as it arrives, on the device that asked', () => {
    const a = on();
    const running = job({ state: 'running' });
    const done = job({ state: 'done', label: 'Read the take', go: { bar: 12 } });
    expect(A.statusEffects(a, done, running)).toEqual({ running: false, label: 'Read the take', go: { bar: 12 } });
    // told again, or caught up on after a reload: it doesn't go again
    expect(A.statusEffects(a, done, done)).toEqual({ running: false, label: 'Read the take' });
    expect(A.statusEffects(a, done)).toEqual({ running: false, label: 'Read the take' });
    expect(A.statusEffects(a, { ...done, device: 'dev_other' }, running)).toBeNull();
    expect(A.statusEffects(a, { ...done, state: 'cancelled' }, running)).toEqual({
      running: false,
      label: 'Read the take',
    });
  });

  it('shows what the reply shows under it once it’s done, from the job or the song’s conversation', () => {
    const view = { blocks: [{ text: 'Two takes.' }], versions: { before: 3 } };
    let a = on();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running', view }), barOpen: true });
    expect(exchange(a, 'prj_a')?.view).toBeNull();
    a = A.reduce(a, { type: 'status', job: job({ state: 'done', reply: 'Done.', view }), barOpen: true });
    expect(exchange(a, 'prj_a')?.view).toEqual(view);
    let b = on();
    b = A.reduce(b, {
      type: 'thread',
      project: 'prj_a',
      turns: [{ job: 'agj_x', request: 'A/B it', reply: 'Here.', label: 'x', state: 'done', at: 5, view }],
    });
    expect(exchange(b, 'prj_a')?.view).toEqual(view);
  });

  it('asks for a permission with one button, on the device that asked only', () => {
    let a = on();
    const asking = job({
      state: 'awaiting',
      reply: 'The closest flute is a 281 MB download.',
      permission: { kind: 'install-pack', detail: 'Iowa Flute', pack: 'iowa-flute' },
    });
    a = A.reduce(a, { type: 'status', job: asking, barOpen: true });
    expect(exchange(a, 'prj_a')).toMatchObject({
      permission: { kind: 'install-pack', pack: 'iowa-flute' },
      mine: true,
    });
    const elsewhere = A.reduce(on(), { type: 'status', job: { ...asking, device: 'dev_other' }, barOpen: true });
    expect(exchange(elsewhere, 'prj_a')?.mine).toBe(false);
  });

  it('shows a brief with the lines to read twice, and why a job stopped', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'status',
      job: job({
        state: 'done',
        reply: 'That changes HO[LO] itself: here is a brief.',
        brief: 'Make the strips wider\npnpm test\nSee https://example.com',
        briefWarnings: [
          { line: 1, kind: 'command' },
          { line: 2, kind: 'url' },
        ],
      }),
      barOpen: true,
    });
    const ex = exchange(a, 'prj_a');
    expect(ex?.brief).toContain('pnpm test');
    expect([...(ex?.flagged ?? [])]).toEqual([
      [1, 'command'],
      [2, 'url'],
    ]);
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_000000000002', state: 'cancelled', started: 2000 }),
      barOpen: true,
    });
    expect(exchange(a, 'prj_a')).toMatchObject({ job: 'agj_000000000002', reply: 'Stopped' });
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_000000000003', state: 'failed', error: 'The runner disconnected', started: 3000 }),
      barOpen: true,
    });
    expect(exchange(a, 'prj_a')?.reply).toBe('The runner disconnected');
  });

  it('says why a request was turned down, as its reply', () => {
    let a = on();
    a = A.reduce(a, { type: 'sending', project: 'prj_a', request: 'Add strings', at: 5000 });
    a = A.reduce(a, { type: 'refused', project: 'prj_a', request: 'Add strings', error: 'Start the runner', at: 5000 });
    expect(exchange(a, 'prj_a')).toMatchObject({ request: 'Add strings', working: false, reply: 'Start the runner' });
  });

  it('makes a request turned down for its harness’s plan, signed out, a failure on that plan', () => {
    let a = on();
    a = A.reduce(a, { type: 'sending', project: 'prj_a', request: 'Add strings', at: 5000 });
    const context = {
      view: 'tracks',
      selection: { track: null, regions: [], notes: 0 },
      playhead: 0,
      cycle: { on: false, start: 0, end: 0, from: 'top' as const },
    };
    a = A.reduce(a, {
      type: 'refused',
      project: 'prj_a',
      request: 'Add strings',
      error: 'Codex is signed out: sign in, or use its API key, in Settings › Agent',
      at: 5000,
      signedOut: { harness: 'codex', context },
    });
    expect(exchange(a, 'prj_a')).toMatchObject({
      request: 'Add strings',
      reply: 'Codex is signed out: sign in, or use its API key, in Settings › Agent',
      failed: true,
      stop: { why: 'signed-out' },
      harness: 'codex',
      auth: 'plan',
      job: null,
    });
    // any other refusal is only words, as it was
    a = A.reduce(a, { type: 'refused', project: 'prj_a', request: 'Again', error: 'Start the runner', at: 6000 });
    expect(exchange(a, 'prj_a')).toMatchObject({ failed: false, stop: null });
  });

  it('shows the conversation’s last turn until a newer job comes, and forgets it on a new conversation', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'thread',
      project: 'prj_a',
      turns: [
        { job: 'agj_00000000000a', request: 'First', reply: 'One', label: 'One', state: 'done', at: 10 },
        { job: 'agj_00000000000b', request: 'Second', reply: 'Two', label: 'Two', state: 'done', at: 20 },
      ],
    });
    expect(exchange(a, 'prj_a')).toMatchObject({ request: 'Second', reply: 'Two' });
    a = A.reduce(a, { type: 'status', job: job({ request: 'Third', started: 30 }), barOpen: true });
    expect(exchange(a, 'prj_a')?.request).toBe('Third');
    a = A.reduce(a, {
      type: 'status',
      job: job({ request: 'Third', started: 30, state: 'done', reply: '3' }),
      barOpen: true,
    });
    a = A.reduce(a, { type: 'reset', project: 'prj_a' });
    expect(exchange(a, 'prj_a')).toBeNull();
  });

  it('lets this device go when it is removed', () => {
    let a = on();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running' }), barOpen: false });
    a = A.reduce(a, { type: 'removed' });
    expect(A.isOn(a)).toBe(false);
    expect(a.me).toBeNull();
    expect(a.jobs).toEqual({});
  });
});

describe('the request row', () => {
  const act = new Proxy({} as Actions, { get: () => () => undefined });
  const ask = (text: string) => ({
    id: 'ask',
    title: 'Ask the agent',
    group: 'Agent',
    keepOpen: true,
    run: () => text,
  });

  it('comes last when a command fits what was typed, first when none does', () => {
    const s = barState();
    expect(C.barRows('quant', s, act, { ask }).map((r) => r.id)).toEqual(['quantize', 'find-sound', 'ask']);
    expect(C.barRows('make the bass louder', s, act, { ask }).map((r) => r.id)).toEqual(['ask']);
    expect(C.barRows('17', s, act, { ask }).map((r) => r.id)).toEqual(['go-to-position', 'ask']);
    const rows = C.barRows('m', s, act, { ask });
    expect(rows.length).toBeLessThanOrEqual(8);
    expect(rows.at(-1)?.id).toBe('ask');
  });
});

describe('what a request carries', () => {
  it('the view, the selection with its span, the playhead and the cycle', () => {
    const s = barState();
    const ctx = A.requestContext({ ...S.store.get(), ...s, scanView: null, printView: null }, 3840.4, false);
    expect(ctx).toEqual({
      view: 'tracks and piano roll',
      selection: {
        track: s.selectedTrack,
        regions: [],
        notes: 2,
        from: 4 * 4 * PPQ,
        to: 4 * 4 * PPQ + 4 * PPQ + PPQ,
        // (the selected notes themselves, by region and place: what "selected" picks for a tool on notes)
        noteRefs: [{ region: expect.any(String), notes: [0, 1] }],
      },
      playhead: 3840,
      // (the cycle's top: where Play starts in it unless this device chose the playhead)
      cycle: { on: false, start: s.project?.cycle.start, end: s.project?.cycle.end, from: 'top' },
    });
    // where Play starts in the cycle, on this device, goes with it
    const playhead = A.requestContext(
      { ...S.store.get(), ...s, scanView: null, printView: null, cycleFrom: 'playhead' },
      0,
      false,
    );
    expect(playhead.cycle.from).toBe('playhead');
    const phone = { ...S.store.get(), mobileTab: 'mixer' as const, scanView: null, printView: null };
    expect(A.viewName(phone, true)).toBe('mixer');
    expect(A.viewName({ ...phone, scanView: { id: 'scn_1' } }, true)).toBe('scan');
    // the Step Grid is a kit's: the same choice on a track played by pitch is its Piano Roll
    const steps = {
      ...S.store.get(),
      ...s,
      editor: 'piano' as const,
      noteView: 'steps' as const,
      scanView: null,
      printView: null,
    };
    expect(A.viewName(steps, false)).toBe('tracks and piano roll');
    const kit = newTrack('Drums', { type: 'synth', preset: 'Drum Synth' });
    const drums = { ...steps, project: { ...(s.project as Project), tracks: [kit] }, selectedTrack: kit.id };
    expect(A.viewName(drums, false)).toBe('tracks and step grid');
    expect(A.viewName({ ...drums, mobileTab: 'editor' as const }, true)).toBe('step grid');
  });
});

describe('this device’s token', () => {
  it('is kept in its own key, never in the view this device remembers', () => {
    vi.useFakeTimers();
    A.keepToken('secret-token-123', 'dev_me');
    expect(storage.getItem('holo:agent-token')).toBe('secret-token-123');
    expect(A.helloFields()).toEqual({ agentToken: 'secret-token-123' });
    // the agent on, its state changing, and a remembered setting changing: the view is written
    A.agent.dispatch({ type: 'info', info: ON });
    A.agent.dispatch({ type: 'status', job: job({ state: 'running' }), barOpen: false });
    S.store.set({ zoom: 55, bar: true });
    vi.advanceTimersByTime(1000);
    const view = storage.getItem('holo:view') ?? '';
    expect(view).toContain('"zoom":55');
    expect(view).not.toContain('secret-token-123');
    expect(view).not.toContain('agentReport');
    expect(view).not.toContain('"bar"');
    expect(Object.keys(S.store.get())).not.toContain('token');
    A.forgetToken();
    expect(storage.getItem('holo:agent-token')).toBeNull();
    expect(A.helloFields()).toEqual({});
  });
});

/** The bar's state for a song with Piano selected and two of its notes in bars 5–6. */
function barState(): BarState {
  const project = newProject('Night Window');
  const piano = newTrack('Piano', { type: 'synth', preset: 'Soft Keys' });
  const region = newRegion(4 * 4 * PPQ, 4 * 4 * PPQ);
  const notes: Note[] = [
    { t: 0, d: PPQ, p: 60, v: 100 },
    { t: 4 * PPQ, d: PPQ, p: 64, v: 100 },
  ];
  region.notes = notes;
  piano.regions.push(region);
  project.tracks = [piano];
  return {
    project,
    selectedTrack: piano.id,
    selectedRegions: [],
    selectedNotes: notes,
    editor: 'piano',
    noteView: 'roll',
    inspector: true,
    library: false,
    automationView: false,
    playing: false,
    recording: false,
    typing: false,
    undo: [],
    redo: [],
    bouncing: null,
    rollKey: true,
    rollSnap: false,
    rollOthers: 'selected',
    captureReady: false,
    // (the lanes' commands read View's choices: none is on here)
    show: {} as StoreModule.AppState['show'],
    playhead: 0,
    phone: false,
  };
}

describe('a scan’s tasks in the bar', () => {
  const run = { scan: () => undefined, reset: () => undefined };
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it('are offered only with the agent on and a scan open', () => {
    expect(A.agentCommands({ on: false, project: 'prj_a', scan: 'scn_1', busy: false }, run)).toEqual({
      suggest: [],
      commands: [],
    });
    const noScan = A.agentCommands({ on: true, project: 'prj_a', scan: null, busy: false }, run);
    expect(ids(noScan.suggest)).toEqual([]);
    expect(ids(noScan.commands)).toEqual(['agent-new']);
    const scan = A.agentCommands({ on: true, project: 'prj_a', scan: 'scn_1', busy: false }, run);
    expect(scan.suggest.map((r) => r.title)).toEqual(['Read this scan', 'Check it', 'Fix flagged']);
    expect(ids(scan.commands)).toEqual(['scan-read', 'scan-check', 'scan-fix', 'agent-new']);
    // while the song's request runs, none (the host takes one at a time)
    const busy = A.agentCommands({ on: true, project: 'prj_a', scan: 'scn_1', busy: true }, run);
    expect(busy.suggest).toEqual([]);
  });

  it('come first in the bar before anything is typed, and are found by name', () => {
    const act = new Proxy({} as Actions, { get: () => () => undefined });
    const { suggest, commands } = A.agentCommands({ on: true, project: 'prj_a', scan: 'scn_1', busy: false }, run);
    const rows = C.barRows('', barState(), act, { suggest, commands });
    expect(rows.slice(0, 3).map((r) => r.title)).toEqual(['Read this scan', 'Check it', 'Fix flagged']);
    expect(rows.length).toBeLessThanOrEqual(8);
    expect(C.barRows('fix', barState(), act, { suggest, commands })[0]?.title).toBe('Fix flagged');
  });

  it('send the scan’s preset, not words', () => {
    const asked: string[] = [];
    const { suggest } = A.agentCommands(
      { on: true, project: 'prj_a', scan: 'scn_1', busy: false },
      { scan: (task, scan) => asked.push(`${task}:${scan}`), reset: () => undefined },
    );
    for (const r of suggest) r.run();
    expect(asked).toEqual(['read:scn_1', 'check:scn_1', 'fix:scn_1']);
  });
});

describe('the host’s word on the settings', () => {
  it('turned off on another device: everything of it goes', () => {
    let a = on();
    a = A.reduce(a, { type: 'status', job: job({ state: 'running' }), barOpen: false });
    a = A.reduce(a, { type: 'enabled', enabled: false });
    expect(A.isOn(a)).toBe(false);
    expect(a.jobs).toEqual({});
    expect(A.barSign(a, 'prj_a')).toBeNull();
    a = A.reduce(a, { type: 'enabled', enabled: true });
    expect(A.isOn(a)).toBe(true);
  });

  it('brings back a waiting permission and a brief after a reload, from the conversation', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'thread',
      project: 'prj_a',
      turns: [
        {
          job: 'agj_00000000000a',
          request: 'A darker flute',
          reply: 'The closest is a download.',
          label: 'Flute',
          state: 'awaiting',
          at: 10,
          permission: { kind: 'install-pack', detail: 'Iowa Flute', pack: 'iowa-flute' },
          brief: 'pnpm test',
          briefWarnings: [{ line: 0, kind: 'command' }],
        },
      ],
    });
    const ex = exchange(a, 'prj_a');
    expect(ex?.permission?.pack).toBe('iowa-flute');
    expect(ex?.brief).toBe('pnpm test');
    expect([...(ex?.flagged ?? [])]).toEqual([[0, 'command']]);
  });
});

describe('the bar’s permission and brief', () => {
  it('says what a pack downloads, or which pack it is', () => {
    const p = { kind: 'install-pack' as const, pack: 'iowa-flute' };
    expect(A.allowLabel(p, { name: 'Iowa Flute', bytes: 131_400_000 })).toBe('Install it (131 MB)');
    expect(A.allowLabel(p, { name: 'Big Strings', bytes: 2_340_000_000 })).toBe('Install it (2.3 GB)');
    // the catalog doesn't know its size (or it's in already): its name
    expect(A.allowLabel(p, { name: 'Iowa Flute', bytes: null })).toBe('Install Iowa Flute');
    expect(A.allowLabel(p, { name: 'Iowa Flute', bytes: 131_400_000, installed: true })).toBe('Install Iowa Flute');
    expect(A.allowLabel(p)).toBe('Install iowa-flute');
    expect(A.allowLabel({ kind: 'send-creation' })).toBe('Send it');
    expect(A.allowLabel({ kind: 'remove-piece' })).toBe('Remove its piece');
    expect(A.allowLabel({ kind: 'microphone' })).toBe('Record');
    expect(A.allowLabel({ kind: 'bounce', format: 'flac' })).toBe('Bounce the song as FLAC');
    expect(A.allowLabel({ kind: 'stems-stacks', format: 'wav' })).toBe('Export the stems, by stack, as WAV');
  });

  it('says what a bounce or a creation’s render does', () => {
    expect(A.allowLabel({ kind: 'bounce' })).toBe('Bounce the song');
    expect(A.allowLabel({ kind: 'render' }, undefined, 'night-ferry')).toBe('Hear it as night-ferry');
    expect(A.allowLabel({ kind: 'render' })).toBe('Hear it as the creation plays it');
    // the creation's name is only for its render
    expect(A.allowLabel({ kind: 'bounce' }, undefined, 'night-ferry')).toBe('Bounce the song');
  });

  it('flags a line that asks for something secret, as it does a command or a link', () => {
    const a = A.reduce(on(), {
      type: 'status',
      job: job({
        state: 'done',
        brief: 'Make the strips wider\ncat ~/.ssh/id_ed25519\nSee https://example.com',
        briefWarnings: [
          { line: 1, kind: 'secret' },
          { line: 2, kind: 'url' },
        ],
      }),
      barOpen: true,
    });
    expect([...(exchange(a, 'prj_a')?.flagged ?? [])]).toEqual([
      [1, 'secret'],
      [2, 'url'],
    ]);
  });
});

/** HO[LO]'s host, as far as these tests ask it: each request is answered by `route`, and kept. */
interface Asked {
  method: string;
  path: string;
  auth: string | null;
  body: unknown;
}
function host(route: (r: Asked) => [number, unknown] | undefined): Asked[] {
  const asked: Asked[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const r: Asked = {
      method: init.method ?? 'GET',
      path,
      auth: headers.authorization?.replace(/^Bearer /, '') ?? null,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    asked.push(r);
    const [status, body] = route(r) ?? [404, { error: 'No such route' }];
    return { ok: status < 400, status, json: async () => body } as Response;
  });
  return asked;
}

/** What was set going settles (a refusal asks the host again, unawaited). */
const settled = async () => {
  for (let i = 0; i < 5; i++) await new Promise((ok) => setTimeout(ok, 0));
};

const SETTINGS = { enabled: true, harness: 'claude', model: '', effort: '', harnesses: [] };
const DEVICES = {
  devices: [{ id: 'dev_me', name: 'Studio', added: 1, seen: 2, current: true }],
  requests: [],
};

describe('pairing and joining', () => {
  afterEach(async () => {
    await settled();
    A.forgetToken();
    A.agent.dispatch({ type: 'removed' });
    vi.stubGlobal('fetch', async () => {
      throw new Error('no host here');
    });
  });

  it('a wrong code leaves this device as it was: not allowed, no token', async () => {
    A.agent.dispatch({ type: 'info', info: { ...OFF, allowed: false, enabled: true } });
    host((r) => {
      if (r.path === '/api/agent/pair') return [401, { error: 'That code is wrong or has expired' }];
      if (r.path === '/api/agent') return [200, { ...ON, allowed: false }];
    });
    await expect(A.pair('000000', 'Studio')).rejects.toThrow('That code is wrong');
    await settled();
    expect(A.helloFields()).toEqual({});
    expect(A.isOn(A.agent.get())).toBe(false);
  });

  it('paired: allowed only once the host says so, and a token it doesn’t take is let go', async () => {
    host((r) => {
      if (r.path === '/api/agent/pair') return [200, { token: 'tok_new', device: { id: 'dev_me', name: 'Studio' } }];
      if (r.path === '/api/agent') return [200, { ...ON, allowed: r.auth === 'tok_good' }];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
    });
    await expect(A.pair('123456', 'Studio')).rejects.toThrow('The host didn’t take this device');
    expect(A.helloFields()).toEqual({});
    expect(A.agent.get().me).toBeNull();
    expect(A.isOn(A.agent.get())).toBe(false);

    host((r) => {
      if (r.path === '/api/agent/pair') return [200, { token: 'tok_good', device: { id: 'dev_me', name: 'Studio' } }];
      if (r.path === '/api/agent') return [200, { ...ON, allowed: r.auth === 'tok_good' }];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
    });
    await A.pair('123456', 'Studio');
    expect(A.helloFields()).toEqual({ agentToken: 'tok_good' });
    expect(A.isOn(A.agent.get())).toBe(true);
  });

  it('the window holo host open opened: allowed with its ticket, the agent left as it is', async () => {
    const asked = host((r) => {
      if (r.path === '/api/agent/pair-here')
        return [200, { token: 'tok_here', device: { id: 'dev_here', name: 'Studio' } }];
      if (r.path === '/api/agent') return [200, { ...OFF, allowed: r.auth === 'tok_here' }];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
    });
    expect(await A.pairHere('T'.repeat(43), 'Studio')).toBe(true);
    const sent = asked.find((r) => r.path === '/api/agent/pair-here');
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toEqual({ ticket: 'T'.repeat(43), name: 'Studio' });
    expect(A.helloFields()).toEqual({ agentToken: 'tok_here' });
    // allowed, and still off
    expect(A.isOn(A.agent.get())).toBe(false);
    expect(A.agent.get().info?.allowed).toBe(true);
    await settled();

    // a browser allowed already lets the ticket lapse
    const again = host((r) => {
      if (r.path === '/api/agent') return [200, { ...OFF, allowed: r.auth === 'tok_here' }];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
    });
    expect(await A.pairHere('U'.repeat(43), 'Studio')).toBe(true);
    expect(again.some((r) => r.path === '/api/agent/pair-here')).toBe(false);
    A.forgetToken();
    A.agent.dispatch({ type: 'removed' });

    // a ticket that lapsed or was used: no token, no error (a code is asked for when it's turned on)
    host((r) => {
      if (r.path === '/api/agent/pair-here') return [401, { error: 'This window’s ticket has lapsed' }];
      if (r.path === '/api/agent') return [200, { ...OFF, allowed: false }];
    });
    expect(await A.pairHere('V'.repeat(43), 'Studio')).toBe(false);
    expect(A.helloFields()).toEqual({});
  });

  it('an answer about the token before pairing landed is asked again with the new one', async () => {
    const asked = host((r) => {
      if (r.path !== '/api/agent') return undefined;
      // pairing lands while the host is asked without a token (the host told every studio the agent is on)
      if (!r.auth) A.keepToken('tok_paired', 'dev_me');
      return [200, { ...ON, allowed: r.auth === 'tok_paired' }];
    });
    const info = await A.refreshAgent();
    expect(info?.allowed).toBe(true);
    expect(asked.filter((r) => r.path === '/api/agent').map((r) => r.auth)).toEqual([null, 'tok_paired']);
    // the token wasn't let go on the strength of the older answer
    expect(A.helloFields()).toEqual({ agentToken: 'tok_paired' });
  });

  it('approved to join: allowed with the token; approved without it (that answer was lost), not', async () => {
    host((r) => {
      if (r.path.startsWith('/api/agent/devices/requests/')) return [200, { state: 'approved' }];
      if (r.path === '/api/agent') return [200, { ...ON, allowed: false }];
    });
    expect(await A.pollJoin('req_1', 'secret')).toBe('lost');
    expect(A.helloFields()).toEqual({});
    expect(A.isOn(A.agent.get())).toBe(false);

    host((r) => {
      if (r.path.startsWith('/api/agent/devices/requests/'))
        return [200, { state: 'approved', token: 'tok_join', device: { id: 'dev_me', name: 'Phone' } }];
      if (r.path === '/api/agent') return [200, { ...ON, allowed: r.auth === 'tok_join' }];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
    });
    expect(await A.pollJoin('req_1', 'secret')).toBe('approved');
    expect(A.isOn(A.agent.get())).toBe(true);
    expect(A.agent.get().me).toBe('dev_me');
  });

  it('a request that lapsed, or was denied, says so', async () => {
    host((r) =>
      r.path.endsWith('req_gone?secret=s') ? [404, { error: 'No such request' }] : [200, { state: 'denied' }],
    );
    expect(await A.pollJoin('req_gone', 's')).toBe('lapsed');
    expect(await A.pollJoin('req_no', 's')).toBe('denied');
    expect(A.helloFields()).toEqual({});
  });
});

describe('the live channel back', () => {
  afterEach(async () => {
    await settled();
    A.forgetToken();
    A.agent.dispatch({ type: 'removed' });
    vi.stubGlobal('fetch', async () => {
      throw new Error('no host here');
    });
  });

  /** This device allowed, the agent on, and a job of its running on prj_a. */
  function allowedWithAJob(): void {
    S.store.set({ bar: false });
    A.keepToken('tok_me', 'dev_me');
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    A.agent.dispatch({ type: 'status', job: job({ state: 'running', line: 'Writing bars 5–8' }), barOpen: false });
  }

  it('after the host restarted: settings and devices read again, and a job it ended ends here too', async () => {
    allowedWithAJob();
    const asked = host((r) => {
      if (r.path === '/api/agent') return [200, ON];
      if (r.path === '/api/agent/settings') return [200, SETTINGS];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
      if (r.path === '/api/agent/threads/prj_a')
        return [
          200,
          {
            thread: {
              turns: [
                {
                  job: 'agj_000000000001',
                  request: 'Add a bass line',
                  reply: null,
                  label: null,
                  state: 'failed',
                  at: 1000,
                  error: 'HO[LO]’s host restarted before it was done',
                },
              ],
            },
            job: null,
          },
        ];
    });
    const effects = await A.catchUp();
    expect(effects).toEqual([{ job: 'agj_000000000001', running: false }]);
    const a = A.agent.get();
    expect(a.jobs.agj_000000000001?.state).toBe('failed');
    expect(exchange(a, 'prj_a')).toMatchObject({
      working: false,
      reply: 'HO[LO]’s host restarted before it was done',
    });
    // whether its reply waits is the host's word, as the channel opened (another device may have read it)
    expect(A.barSign(a, 'prj_a')).toBeNull();
    A.agentMessage({ type: 'agent-signs', jobs: [], unseen: ['prj_a'], now: Date.now() });
    expect(A.barSign(A.agent.get(), 'prj_a')).toBe('done');
    expect(a.settings).toEqual(SETTINGS);
    expect(a.devices).toEqual(DEVICES);
    expect(asked.map((r) => r.path)).toContain('/api/agent/threads/prj_a');
  });

  it('a job that ended while away, its reply read on another device meanwhile, leaves no dot here', async () => {
    allowedWithAJob();
    host((r) => {
      if (r.path === '/api/agent') return [200, ON];
      if (r.path === '/api/agent/settings') return [200, SETTINGS];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
      if (r.path === '/api/agent/threads/prj_a')
        return [
          200,
          {
            thread: {
              turns: [
                {
                  job: 'agj_000000000001',
                  request: 'Add a bass line',
                  reply: 'Added.',
                  label: null,
                  state: 'done',
                  at: 1000,
                },
              ],
            },
            job: null,
          },
        ];
    });
    // the host, as the channel opened: nothing waits to be read
    A.agentMessage({ type: 'agent-signs', jobs: [], unseen: [], now: Date.now() });
    expect(await A.catchUp()).toEqual([{ job: 'agj_000000000001', running: false }]);
    const a = A.agent.get();
    expect(a.jobs.agj_000000000001?.state).toBe('done');
    expect(a.unseen).toEqual([]);
    expect(A.barSign(a, 'prj_a')).toBeNull();
  });

  it('a job the host told of as ended while it was asked about isn’t told as working again', async () => {
    allowedWithAJob();
    host((r) => {
      if (r.path === '/api/agent') return [200, ON];
      if (r.path === '/api/agent/settings') return [200, SETTINGS];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
      if (r.path === '/api/agent/threads/prj_a') {
        // the job ends (the host says so on the channel) while this answer, read before, is on its way
        A.agentMessage({ type: 'agent-status', job: job({ state: 'done', reply: 'Added.' }), now: Date.now() });
        return [200, { thread: null, job: job({ state: 'running', line: 'Writing bars 9–12' }) }];
      }
    });
    expect(await A.catchUp()).toEqual([]);
    expect(A.agent.get().jobs.agj_000000000001?.state).toBe('done');
    expect(A.barSign(A.agent.get(), 'prj_a')).toBe('done');
  });

  it('a job still running is told as the host has it; a device not allowed asks for nothing more', async () => {
    allowedWithAJob();
    host((r) => {
      if (r.path === '/api/agent') return [200, ON];
      if (r.path === '/api/agent/settings') return [200, SETTINGS];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
      if (r.path === '/api/agent/threads/prj_a')
        return [200, { thread: null, job: job({ state: 'running', line: 'Writing bars 9–12' }) }];
    });
    expect(await A.catchUp()).toEqual([{ job: 'agj_000000000001', running: true }]);
    expect(exchange(A.agent.get(), 'prj_a')).toMatchObject({ working: true, line: 'Writing bars 9–12' });

    A.forgetToken();
    const asked = host((r) => (r.path === '/api/agent' ? [200, { ...ON, allowed: false }] : undefined));
    expect(await A.catchUp()).toEqual([]);
    expect(asked.map((r) => r.path)).toEqual(['/api/agent']);
  });

  it('asks how the agent stands when the host’s runners come or go', async () => {
    const asked = host((r) => (r.path === '/api/agent' ? [200, { ...OFF, allowed: false }] : undefined));
    const runner = { role: 'runner', name: 'Runner' };
    const editor = { role: 'editor', name: 'Studio' };
    A.peersSeen([editor, runner, runner, runner, runner]);
    A.peersSeen([editor, runner, runner, runner, runner]);
    await settled();
    expect(asked).toHaveLength(1);
    // the runner went (the host restarted, say), then came back
    A.peersSeen([editor]);
    A.peersSeen([editor, editor]);
    A.peersSeen([editor, runner]);
    await settled();
    expect(asked).toHaveLength(3);
  });
});

describe('this device’s requests, followed across a reload', () => {
  const asked = job({ id: 'agj_00000000f001', request: 'Brighter chorus' });

  it('while they work, and until their reply has been seen', () => {
    let a = on();
    const step = (list: AgentModule.Followed[], e: AgentModule.AgentEvent) => {
      a = A.reduce(a, e);
      return A.followed(list, a, e);
    };
    let list = step([], { type: 'sent', job: asked });
    expect(list.map((f) => f.id)).toEqual([asked.id]);
    list = step(list, { type: 'status', job: { ...asked, state: 'running' }, barOpen: false });
    expect(list).toHaveLength(1);
    // it ends while the bar is closed (the phone in another app): followed until the bar is opened
    list = step(list, { type: 'status', job: { ...asked, state: 'done', reply: 'Lifted.' }, barOpen: false });
    expect(list).toEqual([
      { id: asked.id, project: 'prj_a', device: 'dev_me', request: 'Brighter chorus', started: 1000 },
    ]);
    // (the bar opened on another song: this one's reply still waits)
    list = step(list, { type: 'seen', project: 'prj_b' });
    expect(list).toHaveLength(1);
    list = step(list, { type: 'seen', project: 'prj_a' });
    expect(list).toEqual([]);
    // one that ends with the bar open was seen as it came; another device's isn't this one's to follow
    list = step(list, { type: 'status', job: { ...asked, state: 'running' }, barOpen: true });
    list = step(list, { type: 'status', job: { ...asked, state: 'done' }, barOpen: true });
    expect(list).toEqual([]);
    list = step(list, { type: 'status', job: { ...asked, device: 'dev_other', state: 'running' }, barOpen: false });
    expect(list).toEqual([]);
    // two at work on two songs keep their places at each one's word (nothing to keep again)
    const second = job({ id: 'agj_00000000f002', project: 'prj_b', started: 2000, state: 'running' });
    list = step(list, { type: 'sent', job: { ...asked, state: 'running' } });
    list = step(list, { type: 'sent', job: second });
    for (const line of ['Bar 1', 'Bar 2']) {
      list = step(list, { type: 'status', job: { ...asked, state: 'running', line }, barOpen: false });
      list = step(list, { type: 'status', job: { ...second, line }, barOpen: false });
      expect(list.map((f) => f.id)).toEqual([asked.id, second.id]);
    }
  });

  it('come back after a reload: the button turns while one works, and says a reply waits once it has', async () => {
    const keep = (list: unknown) => storage.setItem('holo:agent-follow', JSON.stringify(list));
    storage.setItem('holo:agent-token', 'tok_me');
    storage.setItem('holo:agent-device', 'dev_me');
    keep([
      { id: asked.id, project: 'prj_a', device: 'dev_me', request: 'Brighter chorus', started: 1000 },
      { id: 'not a job', project: 'prj_a', device: 'dev_me', request: 'x', started: 1 },
    ]);
    const reload = async () => {
      vi.resetModules();
      return {
        agent: await import('../src/app/agent.ts'),
        store: (await import('../src/app/store.ts')).store,
      };
    };
    const view = {
      blocks: [{ button: 'After', do: { play: { from: 9, to: 17, version: 'after' } } }],
      versions: { after: 12 },
    };
    let turn: Record<string, unknown> = {
      job: asked.id,
      request: 'Brighter chorus',
      reply: null,
      label: null,
      state: 'running',
      at: 1000,
    };
    let running: JobView | null = { ...asked, state: 'running', line: 'Lifting the chorus' };
    host((r) => {
      if (r.path === '/api/agent') return [200, ON];
      if (r.path === '/api/agent/settings') return [200, SETTINGS];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
      if (r.path === '/api/agent/threads/prj_a') return [200, { thread: { turns: [turn] }, job: running }];
    });

    // still working as the page comes back
    let B = await reload();
    B.store.set({ bar: false });
    expect(Object.keys(B.agent.agent.get().jobs)).toEqual([asked.id]);
    expect(await B.agent.catchUp()).toEqual([{ job: asked.id, running: true }]);
    expect(B.agent.barSign(B.agent.agent.get(), 'prj_a')).toBe('busy');
    expect(B.agent.exchange(B.agent.agent.get(), 'prj_a')).toMatchObject({ working: true, line: 'Lifting the chorus' });

    // it ended while the page was gone again: its reply waits (the host says, as the channel opens),
    // with its view
    turn = { ...turn, reply: 'The chorus lifts now.', label: 'Brighter chorus', state: 'done', view };
    running = null;
    const signs = { type: 'agent-signs', jobs: [], unseen: ['prj_a'], now: Date.now() };
    B = await reload();
    B.store.set({ bar: false });
    B.agent.agentMessage(signs);
    expect(await B.agent.catchUp()).toEqual([{ job: asked.id, running: false, label: 'Brighter chorus' }]);
    let a = B.agent.agent.get();
    expect(B.agent.barSign(a, 'prj_a')).toBe('done');
    expect(B.agent.exchange(a, 'prj_a')).toMatchObject({ working: false, reply: 'The chorus lifts now.', view });

    // and again after another reload, until the bar is opened
    B = await reload();
    B.store.set({ bar: false });
    B.agent.agentMessage(signs);
    await B.agent.catchUp();
    expect(B.agent.barSign(B.agent.agent.get(), 'prj_a')).toBe('done');
    B.agent.agent.dispatch({ type: 'seen', project: 'prj_a' });
    a = B.agent.agent.get();
    expect(B.agent.barSign(a, 'prj_a')).toBeNull();
    expect(JSON.parse(storage.getItem('holo:agent-follow') ?? '')).toEqual([]);
    B = await reload();
    expect(B.agent.agent.get().jobs).toEqual({});
    storage.removeItem('holo:agent-token');
    storage.removeItem('holo:agent-device');
  });
});

describe('the agent’s live messages', () => {
  it('shows listening from on to off, and takes nothing it doesn’t know', () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    expect(A.agentMessage({ type: 'agent-listen', job: 'agj_000000000001', state: 'on' }).handled).toBe(true);
    expect(A.agent.get().listening).toBe('agj_000000000001');
    A.agentMessage({ type: 'agent-listen', job: 'agj_000000000001', state: 'what' });
    expect(A.agent.get().listening).toBe('agj_000000000001');
    A.agentMessage({ type: 'agent-listen', job: 'agj_000000000001', state: 'off' });
    expect(A.agent.get().listening).toBeNull();
    // the host sends no `agent-look`: it isn't the agent's to take
    expect(A.agentMessage({ type: 'agent-look' }).handled).toBe(false);
    A.agent.dispatch({ type: 'removed' });
  });
});

describe('every device in step', () => {
  const theirs = (patch: Partial<JobView> = {}) =>
    job({ id: 'agj_000000000002', project: 'prj_b', device: 'dev_other', title: 'Second song', ...patch });

  it('takes how every song stands as the host tells it on connecting', () => {
    let a = on();
    // known here: this device's request at work, and a reply on prj_c that came while the bar was closed
    a = A.reduce(a, { type: 'status', job: job({ state: 'running', line: 'Bar 1' }), barOpen: false });
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_000000000009', project: 'prj_c', state: 'running' }),
      barOpen: false,
    });
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_000000000009', project: 'prj_c', state: 'done', reply: 'Done.' }),
      barOpen: false,
    });
    expect(a.unseen).toEqual(['prj_c']);
    const replied = job({
      id: 'agj_000000000003',
      project: 'prj_d',
      device: 'dev_other',
      state: 'done',
      title: 'Third',
    });
    a = A.reduce(a, {
      type: 'signs',
      jobs: [job({ state: 'done', reply: 'Told before the channel opened' }), theirs({ state: 'running' }), replied],
      unseen: ['prj_d', 'prj_d'],
    });
    // what's known is caught up on as it is (catchUp asks how it stands): the host's word doesn't take its place
    expect(a.jobs.agj_000000000001?.state).toBe('running');
    // another device's at work, and a reply it got that no device has seen, come in
    expect(a.jobs.agj_000000000002).toMatchObject({ state: 'running', device: 'dev_other' });
    expect(a.jobs.agj_000000000003).toEqual(replied);
    // prj_c's reply was read on another device while this one was away: no dot for it here any more
    expect(a.unseen).toEqual(['prj_d']);
    expect([...A.songSigns(a)]).toEqual([
      ['prj_a', 'busy'],
      ['prj_b', 'busy'],
      ['prj_d', 'done'],
    ]);
    expect(A.barSign(a, 'prj_b')).toBe('busy done');
    expect(A.songRequests(a, 'prj_a').map((r) => [r.project, r.title, r.working])).toEqual([
      ['prj_b', 'Second song', true],
      ['prj_d', 'Third', false],
    ]);
  });

  it('on the live channel: kept before the host has said the agent is on here, and a song seen anywhere seen here', () => {
    A.agent.dispatch({ type: 'removed' });
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    expect(
      A.agentMessage({
        type: 'agent-signs',
        jobs: [theirs({ state: 'running' }), { id: 1 }, null, 'agj_0'],
        unseen: ['prj_d', 7],
        now: Date.now(),
      }).handled,
    ).toBe(true);
    A.agent.dispatch({ type: 'info', info: ON });
    let a = A.agent.get();
    expect(Object.keys(a.jobs)).toEqual(['agj_000000000002']);
    expect(a.unseen).toEqual(['prj_d']);
    expect([...A.songSigns(a)]).toEqual([
      ['prj_b', 'busy'],
      ['prj_d', 'done'],
    ]);
    // another device's ends while no bar here is open on it: it waits here too, until a device reads it
    A.agentMessage({ type: 'agent-status', job: theirs({ state: 'done', reply: 'Done.' }), now: Date.now() });
    expect(A.agent.get().unseen).toEqual(['prj_d', 'prj_b']);
    expect(A.agentMessage({ type: 'agent-seen', project: 'prj_b' }).handled).toBe(true);
    A.agentMessage({ type: 'agent-seen', project: 42 });
    a = A.agent.get();
    expect(a.unseen).toEqual(['prj_d']);
    expect([...A.songSigns(a)]).toEqual([['prj_d', 'done']]);
    A.agent.dispatch({ type: 'removed' });
  });

  it('reads a reply that ends with the bar open on its song only while you’re at this device', () => {
    A.agent.dispatch({ type: 'removed' });
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    S.store.set({ project: { id: 'prj_b' } as Project, bar: true });
    try {
      // you're here: read as it comes, no dot
      A.agentMessage({ type: 'agent-status', job: theirs({ state: 'running' }), now: Date.now() });
      A.agentMessage({ type: 'agent-status', job: theirs({ state: 'done', reply: 'Done.' }), now: Date.now() });
      expect(A.agent.get().unseen).toEqual([]);
      // walked away with the bar left open: the next reply waits, here too, until you're back
      presence.here = false;
      const next = (state: JobView['state']) =>
        theirs({ id: 'agj_000000000004', state, ...(state === 'done' ? { reply: 'Done.' } : {}) });
      A.agentMessage({ type: 'agent-status', job: next('running'), now: Date.now() });
      A.agentMessage({ type: 'agent-status', job: next('done'), now: Date.now() });
      expect(A.agent.get().unseen).toEqual(['prj_b']);
      expect([...A.songSigns(A.agent.get())]).toEqual([['prj_b', 'done']]);
    } finally {
      presence.here = true;
      S.store.set({ project: null, bar: false });
      A.agent.dispatch({ type: 'removed' });
    }
  });

  it('takes how a request goes as soon as the channel is open: one ending there leaves its dot', () => {
    A.agent.dispatch({ type: 'removed' });
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agentMessage({ type: 'agent-signs', jobs: [theirs({ state: 'running' })], unseen: [], now: Date.now() });
    // (before the host's word that the agent is on here has come back)
    A.agentMessage({ type: 'agent-status', job: theirs({ state: 'done', reply: 'Done.' }), now: Date.now() });
    A.agent.dispatch({ type: 'info', info: ON });
    expect([...A.songSigns(A.agent.get())]).toEqual([['prj_b', 'done']]);
    // with the agent off here, nothing is taken
    A.agent.dispatch({ type: 'info', info: OFF });
    A.agentMessage({ type: 'agent-status', job: theirs({ id: 'agj_000000000008', state: 'running' }), now: 1 });
    expect(A.agent.get().jobs).toEqual({});
    A.agent.dispatch({ type: 'removed' });
  });

  it('never tells a request over for good as working again: an answer from before it ended', () => {
    let a = on();
    a = A.reduce(a, { type: 'status', job: theirs({ state: 'running' }), barOpen: false });
    a = A.reduce(a, { type: 'status', job: theirs({ state: 'done', reply: 'Done.' }), barOpen: false });
    for (const state of ['running', 'waiting', 'awaiting'] as const)
      expect(A.reduce(a, { type: 'status', job: theirs({ state }), barOpen: false, caughtUp: true })).toBe(a);
    expect([...A.songSigns(a)]).toEqual([['prj_b', 'done']]);
    // one waiting for an OK goes on once it's given (it isn't over)
    let b = A.reduce(on(), { type: 'status', job: theirs({ state: 'awaiting' }), barOpen: false });
    b = A.reduce(b, { type: 'status', job: theirs({ state: 'running' }), barOpen: false });
    expect(b.jobs.agj_000000000002?.state).toBe('running');
  });

  it('lets a conversation started over on another device go, whichever song is open here', () => {
    A.agent.dispatch({ type: 'removed' });
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    A.agentMessage({ type: 'agent-status', job: theirs({ state: 'running' }), now: 1 });
    A.agentMessage({ type: 'agent-status', job: theirs({ state: 'done', reply: 'Old reply.' }), now: 1 });
    expect(A.agent.get().unseen).toEqual(['prj_b']);
    expect(A.agentMessage({ type: 'agent-reset', project: 'prj_b' }).handled).toBe(true);
    const a = A.agent.get();
    expect(a.jobs).toEqual({});
    expect(a.unseen).toEqual([]);
    expect(exchange(a, 'prj_b')).toBeNull();
    A.agent.dispatch({ type: 'removed' });
  });
});

describe('a sign-in under way', () => {
  it('is shown again from the host after a reload, or on a device that didn’t see it start', () => {
    A.agent.dispatch({ type: 'info', info: ON });
    const running = {
      harness: 'claude' as const,
      kind: 'login' as const,
      state: 'running' as const,
      url: 'https://claude.example/oauth',
      ask: 'code' as const,
    };
    const settings = { enabled: true, harness: 'claude' as const, model: '', effort: '', harnesses: [] };
    A.agent.dispatch({ type: 'settings', settings: { ...settings, relays: [running] } });
    expect(A.agent.get().harness.claude).toEqual(running);
    // what this page saw itself, still running, stays as it is
    const later = { ...running, line: 'Waiting for the code' };
    A.agent.dispatch({ type: 'harness', event: later });
    A.agent.dispatch({ type: 'settings', settings: { ...settings, relays: [running] } });
    expect(A.agent.get().harness.claude).toEqual(later);
    // none under way: nothing is added
    A.agent.dispatch({ type: 'settings', settings: { ...settings, relays: [] } });
    expect(A.agent.get().harness.codex).toBeUndefined();
  });
});

describe('the song’s whole conversation, for the page', () => {
  const turn = (job: string, at: number, patch: Partial<AgentModule.Turn> = {}): AgentModule.Turn => ({
    job,
    request: `Request ${job.slice(-1)}`,
    reply: `Reply ${job.slice(-1)}`,
    label: `Step ${job.slice(-1)}`,
    state: 'done',
    at,
    ...patch,
  });

  it('is every turn, oldest first, then a request on its way', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'thread',
      project: 'prj_a',
      // (as the host keeps them, in any order)
      turns: [turn('agj_00000000000b', 20), turn('agj_00000000000a', 10), turn('agj_00000000000c', 30)],
    });
    a = A.reduce(a, { type: 'sending', project: 'prj_a', request: 'Fourth', at: 40 });
    const all = A.conversation(a, 'prj_a');
    expect(all.map((x) => x.request)).toEqual(['Request a', 'Request b', 'Request c', 'Fourth']);
    expect(all[0]).toMatchObject({ job: 'agj_00000000000a', at: 10, started: 10, label: 'Step a', reply: 'Reply a' });
    expect(all[3]).toMatchObject({ job: null, working: true, mine: true, label: null });
    // another song's, or with the agent off: none
    expect(A.conversation(a, 'prj_b')).toEqual([]);
    expect(A.conversation(A.reduce(a, { type: 'info', info: OFF }), 'prj_a')).toEqual([]);
    expect(A.conversation(a, null)).toEqual([]);
  });

  it('shows a request tried again as one exchange: its latest go', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'thread',
      project: 'prj_a',
      turns: [
        turn('agj_00000000000a', 10),
        turn('agj_00000000000b', 20, { state: 'failed', reply: null, error: 'Overloaded' }),
        turn('agj_00000000000c', 30, {
          state: 'failed',
          reply: null,
          error: 'Overloaded',
          continues: 'agj_00000000000b',
        }),
        turn('agj_00000000000d', 40, { continues: 'agj_00000000000b', reply: 'Done at last' }),
      ],
    });
    expect(A.conversation(a, 'prj_a').map((x) => [x.job, x.reply])).toEqual([
      ['agj_00000000000a', 'Reply a'],
      ['agj_00000000000d', 'Done at last'],
    ]);
    // while the next go is on its way, the failed one it carries on is already out of sight
    let b = on();
    b = A.reduce(b, {
      type: 'thread',
      project: 'prj_a',
      turns: [turn('agj_00000000000b', 20, { state: 'failed', reply: null, error: 'Overloaded' })],
    });
    expect(A.conversation(b, 'prj_a')[0]).toMatchObject({ failed: true, reply: 'Overloaded' });
    b = A.reduce(b, { type: 'sending', project: 'prj_a', request: 'Request b', at: 50, continues: 'agj_00000000000b' });
    expect(A.conversation(b, 'prj_a')).toHaveLength(1);
    expect(A.conversation(b, 'prj_a')[0]).toMatchObject({ job: null, working: true });
  });

  it('says what a failure needs, and offers to try again only when that might help', () => {
    const at = (resets: number) => `at ${resets}`;
    const failed = { failed: true, harness: 'codex' as const };
    expect(A.afterFailure({ failed: false, stop: null, harness: 'codex' }, at)).toBeNull();
    expect(A.afterFailure({ ...failed, stop: null }, at)).toEqual({ say: null, again: true });
    expect(A.afterFailure({ ...failed, stop: { why: 'interrupted' } }, at)).toEqual({ say: null, again: true });
    expect(A.afterFailure({ ...failed, stop: { why: 'usage', resets: 99 } }, at)).toEqual({
      say: 'Codex is out of usage: its limit starts again at 99.',
      again: false,
    });
    expect(A.afterFailure({ ...failed, stop: { why: 'usage' } }, at)).toEqual({
      say: 'Codex is out of usage.',
      again: false,
    });
    expect(A.afterFailure({ ...failed, stop: { why: 'signed-out' } }, at)?.say).toBe(
      'Codex is signed out: sign it in again in Settings › Agent.',
    );
    expect(A.afterFailure({ ...failed, harness: null, stop: { why: 'not-installed' } }, at)).toMatchObject({
      again: false,
    });
    // a limit that has started again since: trying again may do, and nothing says "in 1 min" for ever
    expect(A.afterFailure({ ...failed, stop: { why: 'usage', resets: 99 } }, at, 98)?.again).toBe(false);
    expect(A.afterFailure({ ...failed, stop: { why: 'usage', resets: 99 } }, at, 99)).toEqual({
      say: 'Codex was out of usage: its limit has started again since.',
      again: true,
    });
  });

  it('offers to carry on when a limit resets only where its harness said when, and says when it waits', () => {
    const out = { failed: true, stop: { why: 'usage' as const, resets: 500 }, wait: null };
    expect(A.resetOffer(out, 100)).toEqual({ at: 500 });
    // asked for: it waits (till a moment after), and that can be called off
    expect(A.resetOffer({ ...out, wait: 515 }, 100)).toEqual({ waiting: 515 });
    // no time said, the time passed, another kind of failure, not a failure
    expect(A.resetOffer({ ...out, stop: { why: 'usage' } }, 100)).toBeNull();
    expect(A.resetOffer(out, 500)).toBeNull();
    expect(A.resetOffer({ ...out, stop: { why: 'signed-out' } }, 100)).toBeNull();
    expect(A.resetOffer({ ...out, stop: null }, 100)).toBeNull();
    expect(A.resetOffer({ ...out, failed: false }, 100)).toBeNull();
    // a job's news, or its turn's, says it waits; only one that failed does
    let a = on();
    a = A.reduce(a, {
      type: 'status',
      job: job({ state: 'failed', error: 'Limit', stop: { why: 'usage', resets: 500 }, wait: 515 }),
      barOpen: true,
    });
    expect(exchange(a, 'prj_a')).toMatchObject({ failed: true, wait: 515 });
    // (carried on, it's a job of its own: one over for good never works again)
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_000000000005', state: 'running', wait: 515, continues: 'agj_000000000001', started: 2000 }),
      barOpen: true,
    });
    expect(exchange(a, 'prj_a')?.wait).toBeNull();
  });

  it('takes whether a failed request waits from its turn, over what’s kept here of a job that’s over', () => {
    const failed = job({ state: 'failed', error: 'Limit', stop: { why: 'usage', resets: 500 } });
    const turnOf = (wait?: number) => ({
      job: failed.id,
      request: failed.request,
      reply: null,
      label: null,
      state: 'failed',
      at: failed.started,
      error: 'Limit',
      stop: { why: 'usage' as const, resets: 500 },
      ...(wait === undefined ? {} : { wait }),
    });
    // asked for on the host after it restarted (it tells of the conversation, not of the job)
    let a = A.reduce(on(), { type: 'status', job: failed, barOpen: true });
    a = A.reduce(a, { type: 'thread', project: 'prj_a', turns: [turnOf(515)] });
    expect(exchange(a, 'prj_a')).toMatchObject({ failed: true, wait: 515 });
    // called off there
    a = A.reduce(a, { type: 'thread', project: 'prj_a', turns: [turnOf()] });
    expect(exchange(a, 'prj_a')?.wait).toBeNull();
    expect(a.jobs[failed.id]).not.toHaveProperty('wait');
    // a job at work is the host's to tell of
    const live = A.reduce(on(), { type: 'status', job: job({ state: 'running' }), barOpen: true });
    expect(A.reduce(live, { type: 'thread', project: 'prj_a', turns: [turnOf(515)] }).jobs).toBe(live.jobs);
  });

  it('has the host’s news of a job stand for its turn, kept where the turn was', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'thread',
      project: 'prj_a',
      turns: [turn('agj_00000000000a', 10), turn('agj_00000000000b', 20, { state: 'running', reply: null })],
    });
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_00000000000b', started: 20, request: 'Request b', state: 'running', line: 'Bar 5' }),
      barOpen: true,
    });
    let all = A.conversation(a, 'prj_a');
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ job: 'agj_00000000000b', working: true, line: 'Bar 5', started: 20 });
    a = A.reduce(a, {
      type: 'status',
      job: job({
        id: 'agj_00000000000b',
        started: 20,
        request: 'Request b',
        state: 'done',
        reply: 'Done now',
        label: 'B',
      }),
      barOpen: true,
    });
    all = A.conversation(a, 'prj_a');
    expect(all[1]).toMatchObject({ working: false, reply: 'Done now', label: 'B' });
    // a job of another song's isn't this one's
    a = A.reduce(a, {
      type: 'status',
      job: job({ id: 'agj_00000000000z', project: 'prj_b', started: 50 }),
      barOpen: true,
    });
    expect(A.conversation(a, 'prj_a')).toHaveLength(2);
  });

  it('says a request turned down where it was asked, and a new conversation leaves only what still works', () => {
    let a = on();
    a = A.reduce(a, { type: 'thread', project: 'prj_a', turns: [turn('agj_00000000000a', 10)] });
    a = A.reduce(a, { type: 'refused', project: 'prj_a', request: 'Too soon', error: 'Start the runner', at: 15 });
    a = A.reduce(a, { type: 'status', job: job({ started: 30, state: 'running' }), barOpen: true });
    expect(A.conversation(a, 'prj_a').map((x) => x.reply ?? (x.working ? 'working' : ''))).toEqual([
      'Reply a',
      'Start the runner',
      'working',
    ]);
    a = A.reduce(a, { type: 'reset', project: 'prj_a' });
    expect(A.conversation(a, 'prj_a').map((x) => x.job)).toEqual([job().id]);
  });

  it('ends with what the bar shows, two at the same time included', () => {
    let a = on();
    a = A.reduce(a, { type: 'thread', project: 'prj_a', turns: [turn('agj_00000000000a', 10)] });
    a = A.reduce(a, { type: 'status', job: job({ started: 10, state: 'done', reply: 'Same time' }), barOpen: true });
    a = A.reduce(a, { type: 'refused', project: 'prj_a', request: 'Also then', error: 'No', at: 10 });
    expect(exchange(a, 'prj_a')?.request).toBe('Also then');
    expect(A.conversation(a, 'prj_a').map((x) => x.request)).toEqual(['Request a', 'Add a bass line', 'Also then']);
  });
});

describe('a song’s own choice of what its conversation runs with', () => {
  const CODEX = { harness: 'codex', model: 'gpt-6.1-sol', effort: 'low' };
  afterEach(() => {
    S.store.set({ project: null });
    A.agent.dispatch({ type: 'info', info: OFF });
    vi.unstubAllGlobals();
  });

  it('is read with the conversation, set and taken back on the host, and carried on with', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    let choice: typeof CODEX | null = CODEX;
    const asked = host((r) => {
      if (r.path === '/api/agent/threads/prj_a') return [200, { thread: { turns: [] }, job: null, choice }];
      if (r.path === '/api/agent/threads/prj_a/choice') {
        choice = (r.body as { harness: string | null }).harness ? (r.body as typeof CODEX) : null;
        return [200, { thread: { turns: [] }, job: null, choice }];
      }
      if (r.path === '/api/agent/jobs/agj_00000000000a/continue') return [200, { job: 'agj_00000000000b' }];
    });
    await A.loadThread('prj_a');
    expect(A.agent.get().thread).toMatchObject({ project: 'prj_a', turns: [], choice: CODEX });
    await A.setChoice('prj_a', null);
    expect(asked.at(-1)).toMatchObject({ method: 'PUT', body: { harness: null } });
    expect(A.agent.get().thread?.choice).toBeNull();
    await A.setChoice('prj_a', CODEX);
    expect(asked.at(-1)).toMatchObject({ method: 'PUT', body: CODEX });
    expect(A.agent.get().thread?.choice).toEqual(CODEX);
    // Try again as it is, with a harness picked, and with what Settings says
    const ex = { job: 'agj_00000000000a', request: 'Strings', continues: null };
    await A.tryAgain(ex, 'prj_a');
    expect(asked.at(-1)?.body).toEqual({});
    await A.tryAgain(ex, 'prj_a', CODEX);
    expect(asked.at(-1)?.body).toEqual(CODEX);
    await A.tryAgain(ex, 'prj_a', null);
    expect(asked.at(-1)?.body).toEqual({ harness: null });
  });

  it('is read again when the host says it changed, for the song the page has', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    let choice: typeof CODEX | null = null;
    const asked = host((r) => {
      if (r.path.startsWith('/api/agent/threads/')) return [200, { thread: { turns: [] }, job: null, choice }];
    });
    await A.loadThread('prj_a');
    choice = CODEX;
    expect(A.agentMessage({ type: 'agent-thread', project: 'prj_b' })).toEqual({ handled: true });
    await settled();
    expect(asked).toHaveLength(1);
    A.agentMessage({ type: 'agent-thread', project: 'prj_a' });
    await settled();
    expect(A.agent.get().thread?.choice).toEqual(CODEX);
  });

  it('isn’t taken from an answer about a song that’s no longer the open one, or from an older ask', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    const waiting: Record<string, (answer: Response) => void> = {};
    vi.stubGlobal(
      'fetch',
      (path: string) =>
        new Promise<Response>((ok) => {
          waiting[path] = ok;
        }),
    );
    const answer = (path: string, choice: unknown) =>
      waiting[path]?.({
        ok: true,
        status: 200,
        json: async () => ({ thread: { turns: [] }, job: null, choice }),
      } as Response);
    S.store.set({ project: { id: 'prj_a' } as Project });
    const a = A.loadThread('prj_a');
    // another song opens before the first one's answer comes
    S.store.set({ project: { id: 'prj_b' } as Project });
    const b = A.loadThread('prj_b');
    answer('/api/agent/threads/prj_b', null);
    await b;
    answer('/api/agent/threads/prj_a', CODEX);
    await a;
    expect(A.agent.get().thread).toMatchObject({ project: 'prj_b', turns: [], choice: null });
    // two asks about the open song, answered out of order: the later ask's answer stays
    const first = A.loadThread('prj_b');
    const firstAnswer = waiting['/api/agent/threads/prj_b'];
    const second = A.loadThread('prj_b');
    answer('/api/agent/threads/prj_b', CODEX);
    await second;
    firstAnswer?.({
      ok: true,
      status: 200,
      json: async () => ({ thread: { turns: [] }, job: null, choice: null }),
    } as Response);
    await first;
    expect(A.agent.get().thread?.choice).toEqual(CODEX);
  });
});

describe('a request sent while another works on the song', () => {
  const context = {
    view: 'tracks',
    selection: { track: null, regions: [], notes: 0 },
    playhead: 0,
    cycle: { on: false, start: 0, end: 0 },
  };
  afterEach(() => {
    A.agent.dispatch({ type: 'info', info: OFF });
    vi.unstubAllGlobals();
  });

  it('joins the song’s queue: nothing shows as on its way, and the page lists it from the host', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    A.agent.dispatch({ type: 'status', job: job({ state: 'running' }), barOpen: true });
    const waits = [{ id: 'agq_00000000000a', text: 'Then a bass', device: 'dev_me', at: 5 }];
    const asked = host((r) => {
      if (r.path === '/api/agent/requests') return [200, { queued: 'agq_00000000000a' }];
      if (r.path === '/api/agent/threads/prj_a')
        return [200, { thread: { turns: [] }, job: null, queue: waits, held: false }];
    });
    expect(await A.ask('Then a bass', 'prj_a', context)).toBeNull();
    expect(asked[0]).toMatchObject({ method: 'POST', body: { text: 'Then a bass', queue: true } });
    expect(A.agent.get().sending).toBeNull();
    expect(A.agent.get().thread).toMatchObject({ queue: waits, held: false });
    // (the working request is still the song's newest exchange)
    expect(exchange(A.agent.get(), 'prj_a')).toMatchObject({ working: true });
  });

  it('says why when it can’t join (the queue is full), without taking the working request’s place', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    A.agent.dispatch({ type: 'status', job: job({ state: 'running' }), barOpen: true });
    host((r) => {
      if (r.path === '/api/agent/requests')
        return [409, { error: '5 requests already wait on this song: let one go first', reason: 'queue-full' }];
    });
    expect(await A.ask('One more', 'prj_a', context)).toBe('5 requests already wait on this song: let one go first');
    expect(A.agent.get().refused).toBeNull();
    expect(exchange(A.agent.get(), 'prj_a')).toMatchObject({ working: true });
  });

  it('reads what a key spent again when a request on it ends (the page’s line says it), not for a plan’s', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    const asked = host((r) => {
      if (r.path === '/api/agent/settings')
        return [200, { enabled: true, harness: null, model: '', effort: '', harnesses: [] }];
    });
    A.agentMessage({ type: 'agent-status', job: job({ id: 'agj_00000000abcd', state: 'running', auth: 'key' }) });
    A.agentMessage({ type: 'agent-status', job: job({ id: 'agj_00000000abcd', state: 'done', auth: 'key' }) });
    A.agentMessage({ type: 'agent-status', job: job({ id: 'agj_00000000abce', state: 'running' }) });
    A.agentMessage({ type: 'agent-status', job: job({ id: 'agj_00000000abce', state: 'done' }) });
    await new Promise((r) => setTimeout(r, 0));
    expect(asked.filter((r) => r.path === '/api/agent/settings')).toHaveLength(1);
  });

  it('turned down for a signed-out plan the host names, offers what it’s about though Settings names none', async () => {
    // (a first install: Settings says no harness, whichever is ready; the host names the one it turned down for)
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    host((r) => {
      if (r.path === '/api/agent/requests')
        return [
          409,
          {
            error: 'Codex is signed out: sign in, or use its API key, in Settings › Agent',
            reason: 'signed-out',
            harness: 'codex',
          },
        ];
    });
    expect(await A.ask('Quieter', 'prj_a', context)).toBeNull();
    expect(A.agent.get().refused).toMatchObject({ request: 'Quieter', signedOut: { harness: 'codex', context } });
    expect(exchange(A.agent.get(), 'prj_a')).toMatchObject({
      failed: true,
      stop: { why: 'signed-out' },
      harness: 'codex',
      auth: 'plan',
    });
  });

  it('starts at once when nothing works on the song, and joins after all when the host knows better', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    let answer: Record<string, string> = { job: 'agj_000000000777' };
    host((r) => {
      if (r.path === '/api/agent/requests') return [200, answer];
      if (r.path === '/api/agent/threads/prj_a')
        return [
          200,
          {
            thread: { turns: [] },
            job: null,
            queue: [{ id: 'agq_00000000000b', text: 'Two', device: 'dev_x', at: 1 }],
            held: true,
          },
        ];
    });
    expect(await A.ask('One', 'prj_a', context)).toBeNull();
    expect(A.agent.get().jobs.agj_000000000777).toMatchObject({ request: 'One', state: 'waiting' });
    // (another device's request was working, unknown here: the host queued it)
    A.agent.dispatch({ type: 'status', job: job({ id: 'agj_000000000777', state: 'done' }), barOpen: true });
    answer = { queued: 'agq_00000000000b' };
    expect(await A.ask('Two', 'prj_a', context)).toBeNull();
    expect(A.agent.get().sending).toBeNull();
    expect(A.agent.get().thread).toMatchObject({ queue: [{ text: 'Two' }], held: true });
  });

  it('is sent, reworded or taken out on the host, and the conversation read again after', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    const asked = host((r) => {
      if (r.path.startsWith('/api/agent/queue/'))
        return r.path.endsWith('refused') ? [409, { error: 'No' }] : [200, { ok: true }];
      if (r.path === '/api/agent/threads/prj_a')
        return [200, { thread: { turns: [] }, job: null, queue: [], held: false }];
    });
    const seen = () => asked.map((r) => `${r.method} ${r.path}`);
    await A.queued('prj_a', 'agq_00000000000a', { send: true });
    await A.queued('prj_a', 'agq_00000000000a', { text: 'Reworded' });
    await A.queued('prj_a', 'agq_00000000000a', { remove: true });
    expect(seen()).toEqual([
      'POST /api/agent/queue/agq_00000000000a/send',
      'GET /api/agent/threads/prj_a',
      'PUT /api/agent/queue/agq_00000000000a',
      'GET /api/agent/threads/prj_a',
      'DELETE /api/agent/queue/agq_00000000000a',
      'GET /api/agent/threads/prj_a',
    ]);
    expect(asked[2]?.body).toEqual({ text: 'Reworded' });
    // a refusal is the caller's to say, and the conversation is still read again
    await expect(A.queued('prj_a', 'refused', { remove: true })).rejects.toThrow('No');
    expect(seen().at(-1)).toBe('GET /api/agent/threads/prj_a');
  });

  it('says how what waits stands: going on, held, or behind a reply’s question', async () => {
    const { queueTitle } = await import('../src/ui/AgentQueue.tsx');
    expect(queueTitle({ held: false, asks: false })).toBe('Then');
    expect(queueTitle({ held: true, asks: false })).toBe('Waiting: Send lets them go on');
    expect(queueTitle({ held: true, asks: true })).toBe('Waiting for your answer above: or Send, to go on without it');
    let a = on();
    a = A.reduce(a, { type: 'thread', project: 'prj_a', turns: [], queue: [], held: true, asks: true });
    expect(a.thread).toMatchObject({ held: true, asks: true });
    expect(A.reduce(a, { type: 'thread', project: 'prj_a', turns: [] }).thread).toMatchObject({
      queue: [],
      held: false,
      asks: false,
    });
  });

  it('is read again when the live channel comes back: the host may hold it since', async () => {
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    const waits = [{ id: 'agq_00000000000a', text: 'Two', device: 'dev_me', at: 5 }];
    let held = false;
    host((r) => {
      if (r.path === '/api/agent') return [200, ON];
      if (r.path === '/api/agent/settings') return [200, SETTINGS];
      if (r.path === '/api/agent/devices') return [200, DEVICES];
      if (r.path === '/api/agent/threads/prj_a') return [200, { thread: { turns: [] }, job: null, queue: waits, held }];
    });
    await A.loadThread('prj_a');
    expect(A.agent.get().thread).toMatchObject({ queue: waits, held: false });
    // the host restarted under the request that was working: what waited behind it is held
    held = true;
    await A.catchUp();
    expect(A.agent.get().thread).toMatchObject({ queue: waits, held: true });
  });

  it('goes from the page with its conversation started over', () => {
    let a = on();
    a = A.reduce(a, {
      type: 'thread',
      project: 'prj_a',
      turns: [],
      queue: [{ id: 'agq_00000000000a', text: 'Two', device: 'dev_me', at: 1 }],
      held: true,
    });
    expect(a.thread).toMatchObject({ queue: [{ text: 'Two' }], held: true });
    expect(A.reduce(a, { type: 'reset', project: 'prj_a' }).thread).toMatchObject({ queue: [], held: false });
    // one that joined the queue was never on its way
    a = A.reduce(a, { type: 'sending', project: 'prj_a', request: 'Three', at: 2 });
    expect(A.reduce(a, { type: 'unsent', project: 'prj_a' }).sending).toBeNull();
    expect(A.reduce(a, { type: 'unsent', project: 'prj_b' }).sending).not.toBeNull();
  });
});

describe('the host’s clock', () => {
  it('is kept from what the host says, and a difference under a second is let be', () => {
    let a = on();
    expect(a.skew).toBe(0);
    a = A.reduce(a, { type: 'clock', skew: 400 });
    expect(a.skew).toBe(0);
    a = A.reduce(a, { type: 'clock', skew: 5000 });
    expect(a.skew).toBe(5000);
    expect(A.reduce(a, { type: 'clock', skew: 5600 })).toBe(a);
    a = A.reduce(a, { type: 'clock', skew: -3000 });
    expect(a.skew).toBe(-3000);
    // (kept as the agent is turned off and on: it's the host's clock, not the agent's)
    expect(A.reduce(a, { type: 'info', info: OFF }).skew).toBe(-3000);
  });

  it('comes with a status and with the song’s conversation, and requests are stamped with it', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    A.agent.dispatch({ type: 'me', id: 'dev_me' });
    A.agent.dispatch({ type: 'info', info: ON });
    A.agentMessage({ type: 'agent-status', job: job({ state: 'running', started: 1_050_000 }), now: 1_060_000 });
    expect(A.agent.get().skew).toBe(60_000);
    expect(A.serverNow()).toBe(1_060_000);
    host((r) => {
      if (r.path === '/api/agent/threads/prj_a') return [200, { thread: { turns: [] }, job: null, now: 990_000 }];
      if (r.path === '/api/agent/requests') return [200, { job: 'agj_000000000777' }];
    });
    await A.loadThread('prj_a');
    expect(A.agent.get().skew).toBe(-10_000);
    const context = {
      view: 'tracks',
      selection: { track: null, regions: [], notes: 0 },
      playhead: 0,
      cycle: { on: false, start: 0, end: 0 },
    };
    await A.ask('Lift it', 'prj_a', context);
    expect(A.agent.get().jobs.agj_000000000777?.started).toBe(990_000);
    A.agent.dispatch({ type: 'clock', skew: 0 });
    A.agent.dispatch({ type: 'info', info: OFF });
  });

  it('counts how long a request has worked on the host’s clock', () => {
    // started at 1000 on the host, whose clock is 5 s ahead: 2 s later here is 7 s of work
    expect(A.elapsedMs(1000, 3000, 5000)).toBe(7000);
    expect(A.elapsedMs(10_000, 3000, 0)).toBe(0);
    expect(A.elapsedClock(0)).toBe('0:00');
    expect(A.elapsedClock(7_400)).toBe('0:07');
    expect(A.elapsedClock(65_000)).toBe('1:05');
    expect(A.elapsedClock(3_729_000)).toBe('1:02:09');
    expect(A.elapsedClock(-50)).toBe('0:00');
  });
});

describe('Look again', () => {
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      ),
    );
  /** Whether it's over, without waiting for it. */
  const watch = (p: Promise<void>) => {
    const seen = { over: '' };
    p.then(
      () => (seen.over = 'done'),
      (err: Error) => (seen.over = err.message),
    );
    return seen;
  };

  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', globalThis);
    vi.useFakeTimers();
  });

  it('is over once a runner says it has looked, not when the host takes the request', async () => {
    answer(200, { ok: true });
    const seen = watch(A.lookForHarnesses());
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen.over).toBe('');
    // another thing under way, or a look that isn't over, doesn't end it
    A.agentMessage({ type: 'agent-harness', harness: 'claude', kind: 'update', state: 'done' });
    A.agentMessage({ type: 'agent-harness', harness: 'claude', kind: 'refresh', state: 'running' });
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.over).toBe('');
    A.agentMessage({ type: 'agent-harness', harness: 'claude', kind: 'refresh', state: 'done' });
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.over).toBe('done');
  });

  it('says why when the host turns it down, and when no runner answers', async () => {
    answer(409, { error: 'Start the runner', reason: 'no-runner' });
    const refused = watch(A.lookForHarnesses());
    await vi.advanceTimersByTimeAsync(10);
    expect(refused.over).toBe('Start the runner');
    answer(200, { ok: true });
    const silent = watch(A.lookForHarnesses());
    await vi.advanceTimersByTimeAsync(A.LOOK_MS + 10);
    expect(silent.over).toMatch(/didn’t answer/);
  });
});
