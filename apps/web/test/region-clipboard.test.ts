import {
  type Note,
  newAudioTrack,
  newProject,
  newRegion,
  newTrack,
  PPQ,
  type Project,
  type Track,
} from '@holo/session';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ActionsModule from '../src/app/actions.ts';
import type * as BarModule from '../src/app/bar-actions.ts';
import type * as LastCopiedModule from '../src/app/last-copied.ts';
import type * as RegionChoiceModule from '../src/app/region-choice.ts';
import type * as ClipboardModule from '../src/app/region-clipboard.ts';
import type * as StoreModule from '../src/app/store.ts';
import type * as EngineModule from '../src/audio/engine.ts';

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
let B: typeof BarModule;
let C: typeof ClipboardModule;
let E: typeof EngineModule;
const listeners: Record<string, ((e: unknown) => void)[]> = {};
let words = '';
let K: typeof LastCopiedModule;
let R: typeof RegionChoiceModule;

beforeAll(async () => {
  vi.stubGlobal('localStorage', new Storage());
  vi.stubGlobal('sessionStorage', new Storage());
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('addEventListener', (type: string, fn: (e: unknown) => void) => {
    listeners[type] = [...(listeners[type] ?? []), fn];
  });
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('getSelection', () => ({
    isCollapsed: !words,
    toString: () => words,
    removeAllRanges: () => {
      words = '';
    },
  }));
  vi.stubGlobal('document', {
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    activeElement: null,
    documentElement: { style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} } },
    visibilityState: 'visible',
    hidden: false,
  });
  S = await import('../src/app/store.ts');
  A = await import('../src/app/actions.ts');
  B = await import('../src/app/bar-actions.ts');
  C = await import('../src/app/region-clipboard.ts');
  E = await import('../src/audio/engine.ts');
  K = await import('../src/app/last-copied.ts');
  R = await import('../src/app/region-choice.ts');
  (await import('../src/app/keys.ts')).installKeys();
});

const BAR = PPQ * 4;

/** Piano (bars 1 and 5), strings, a vocal (bar 2) and an empty second vocal, a bass. */
function song(id = 'prj_here'): Project {
  const p = { ...newProject('Parts'), id };
  const track = (key: string, name: string): Track => ({
    ...newTrack(name, { type: 'synth', preset: 'Soft Keys' }),
    id: key,
  });
  const piano = track('piano', 'Piano');
  piano.regions = [
    { ...newRegion(0, BAR, 'Riff'), id: 'riff', notes: [{ t: 0, d: PPQ, p: 60, v: 90 }] },
    { ...newRegion(4 * BAR, 2 * BAR, 'Tag'), id: 'tag', notes: [{ t: PPQ, d: PPQ, p: 64, v: 90 }] },
  ];
  const vocal: Track = { ...newAudioTrack('Vocal'), id: 'vocal' };
  vocal.regions = [
    {
      ...newRegion(BAR, 2 * BAR, 'Take'),
      id: 'take',
      audio: { file: 'aud_1', offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 },
    },
  ];
  p.files = [{ id: 'aud_1', name: 'Lead vocal.wav', seconds: 60, rate: 48000, channels: 1 }];
  p.tracks = [
    piano,
    track('strings', 'Strings'),
    vocal,
    { ...newAudioTrack('Double'), id: 'double' },
    track('bass', 'Bass'),
  ];
  return p;
}

const now = () => S.store.get();
const project = () => now().project as Project;
const on = (id: string) =>
  (project().tracks.find((t) => t.id === id) as Track).regions.map((r) => [r.name, r.start / BAR]);
const said = () => now().toasts.at(-1)?.text;
const steps = () => now().undo.map((u) => u.label);

/** A key pressed in the studio: whether the studio took it (the browser's own is held back). */
function press(key: string, more: Record<string, unknown> = {}): boolean {
  let taken = false;
  const e = {
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: null,
    defaultPrevented: false,
    preventDefault: () => {
      taken = true;
    },
    stopPropagation() {},
    ...more,
  };
  for (const fn of listeners.keydown ?? []) fn(e);
  return taken;
}

/** A press on something in the studio (`.tracks`, `.editor-pane`…). */
const pressOn = (...within: string[]) => {
  const target = { closest: (q: string) => (within.includes(q) ? {} : null), tagName: 'DIV' };
  for (const fn of listeners.pointerdown ?? []) fn({ target });
};

const open = (p: Project, patch: Partial<StoreModule.AppState> = {}) => {
  S.store.set({
    project: p,
    undo: [],
    redo: [],
    selectedTrack: 'piano',
    moreTracks: [],
    selectedRegions: [],
    selectedNotes: [],
    toasts: [],
    editor: 'piano',
    noteView: 'roll',
    ...patch,
  });
  E.engine.locate(8 * BAR);
};

beforeEach(() => {
  words = '';
  pressOn('.tracks');
  open(song());
});

describe('Ctrl C, X and V on the timeline', () => {
  it('puts a whole track’s part on another at the same places, in one step', () => {
    const before = project();
    expect(press('c')).toBe(true);
    expect(said()).toMatch(/^Copied both regions of Piano/);
    A.selectTrack('strings');
    expect(press('v')).toBe(true);
    expect(on('strings')).toEqual([
      ['Riff', 0],
      ['Tag', 4],
    ]);
    expect(on('piano')).toEqual(on('strings'));
    expect(steps()).toEqual(['Paste Regions']);
    // what was pasted is selected there, so the next key acts on it
    expect(now().selectedTrack).toBe('strings');
    expect(now().selectedRegions).toEqual(project().tracks[1]?.regions.map((r) => r.id));
    A.undo();
    expect(project()).toBe(before);
  });

  it('puts selected regions at the playhead, or with Shift at the places they came from', () => {
    S.store.set({ selectedRegions: ['tag'] });
    press('c');
    expect(said()).toBe('Copied one region of Piano');
    A.selectTrack('strings');
    press('v');
    expect(on('strings')).toEqual([['Tag', 8]]);
    press('V', { shiftKey: true });
    expect(on('strings')).toEqual([
      ['Tag', 8],
      ['Tag', 4],
    ]);
    // pressed again it would lie on top of itself
    press('V', { shiftKey: true });
    expect(on('strings')).toHaveLength(2);
    expect(said()).toBe('That region is there already');
  });

  it('puts a whole track’s copy on its own track at the playhead', () => {
    press('c');
    press('v');
    expect(on('piano').slice(2)).toEqual([
      ['Riff', 8],
      ['Tag', 12],
    ]);
  });

  it('cuts selected regions, and never a whole track', () => {
    expect(press('x')).toBe(false);
    expect(steps()).toEqual([]);
    S.store.set({ selectedRegions: ['riff'] });
    expect(press('x')).toBe(true);
    expect(on('piano')).toEqual([['Tag', 4]]);
    expect(steps()).toEqual(['Cut Region']);
    A.selectTrack('bass');
    press('v');
    expect(on('bass')).toEqual([['Riff', 8]]);
  });

  it('pastes a recording on an audio track, and says why it can’t on another', () => {
    A.selectTrack('vocal');
    press('c');
    A.selectTrack('strings');
    expect(press('v')).toBe(true);
    expect(said()).toBe('These are recordings: they go on an audio track, and Strings isn’t one');
    expect(steps()).toEqual([]);
    A.selectTrack('double');
    press('v');
    expect(on('double')).toEqual([['Take', 1]]);
    expect(project().tracks[3]?.regions[0]?.audio?.file).toBe('aud_1');
  });

  it('copies the track chosen since, not the regions the last paste left selected', () => {
    press('c');
    A.selectTrack('strings');
    press('v');
    expect(now().selectedRegions).toHaveLength(2);
    A.selectTrack('bass');
    expect(press('x')).toBe(false);
    expect(on('strings')).toHaveLength(2);
    // (nothing on the bass: nothing copied, not the strings again)
    expect(press('c')).toBe(false);
    A.selectTrack('vocal');
    press('c');
    expect(said()).toMatch(/^Copied one region of Vocal/);
    A.selectTrack('double');
    press('v');
    expect(on('double')).toEqual([['Take', 1]]);
    // they stay selected for all else, and are meant again once pressed
    S.store.set({ selectedRegions: ['riff'] });
    A.selectTrack('strings');
    expect(now().selectedRegions).toEqual(['riff']);
    S.store.set({ selectedRegions: [...now().selectedRegions] });
    press('c');
    expect(said()).toBe('Copied one region of Piano');
  });

  it('puts several tracks’ regions back on their own tracks, or from the chosen track down', () => {
    S.store.set({ selectedRegions: ['take', 'tag', 'riff'] });
    press('c');
    expect(said()).toBe('Copied 3 regions of 2 tracks');
    press('v');
    expect(on('piano').slice(2)).toEqual([
      ['Riff', 8],
      ['Tag', 12],
    ]);
    expect(on('vocal').slice(1)).toEqual([['Take', 9]]);
    A.selectTrack('strings');
    press('v');
    expect(on('strings')).toEqual([
      ['Riff', 8],
      ['Tag', 12],
    ]);
    // (the recording is on the vocal there already: it isn't put on top of itself)
    expect(on('vocal')).toHaveLength(2);
  });

  it('leaves the notes’ own copy and paste as they were, and pastes what was copied last', () => {
    const note = project().tracks[0]?.regions[0]?.notes[0] as Note;
    S.store.set({ selectedNotes: [note], selectedRegions: ['riff'] });
    press('c');
    expect(said()).toBe('Copied one note');
    A.selectTrack('strings');
    press('v');
    expect(steps()).toEqual(['Paste Notes']);
    press('V', { shiftKey: true });
    expect(steps()).toEqual(['Paste Notes', 'Paste Notes']);
    A.selectTrack('piano');
    S.store.set({ selectedRegions: ['tag'] });
    press('c');
    A.selectTrack('bass');
    press('v');
    expect(steps().at(-1)).toBe('Paste Region');
    S.store.set({ selectedNotes: [project().tracks[0]?.regions[0]?.notes[0] as Note] });
    press('c');
    press('v');
    expect(steps().at(-1)).toBe('Paste Notes');
  });

  it('works with the Mixer or no editor open, and pastes once while the key is held', () => {
    open(song(), { editor: 'mixer', selectedRegions: ['riff'] });
    press('c');
    A.selectTrack('strings');
    press('v');
    press('v', { repeat: true });
    expect(on('strings')).toEqual([['Riff', 8]]);
    expect(steps()).toHaveLength(1);
  });

  it('leaves words selected on the page, a field and a dialog to the browser', () => {
    words = 'a reply';
    expect(press('c')).toBe(false);
    words = '';
    S.store.set({ dialog: 'shortcuts' });
    expect(press('c')).toBe(false);
    expect(press('v')).toBe(false);
    S.store.set({ dialog: null });
    expect(steps()).toEqual([]);
  });

  it('takes the regions pressed after words were selected, not the words', () => {
    words = 'a reply';
    S.store.set({ selectedRegions: ['riff'] });
    pressOn('.editor-pane');
    expect(press('c')).toBe(false);
    pressOn('.tracks');
    expect(press('c')).toBe(true);
    expect(said()).toBe('Copied one region of Piano');
  });

  it('never cuts the region from an editor', () => {
    const note = project().tracks[0]?.regions[0]?.notes[0] as Note;
    S.store.set({ selectedRegions: ['riff'], selectedNotes: [note] });
    expect(press('x')).toBe(true);
    expect(steps()).toEqual(['Delete Note']);
    // (once more, with no note left selected)
    expect(press('x')).toBe(false);
    pressOn('.editor-pane');
    expect(press('x')).toBe(false);
    expect(press('c')).toBe(true);
    expect(on('piano')).toHaveLength(2);
    pressOn('.tracks');
    expect(press('x')).toBe(true);
    expect(on('piano')).toEqual([['Tag', 4]]);
  });

  it('cuts the regions selected all together or pasted, whatever was pressed before, and never while notes are', () => {
    open(song(), { editor: 'mixer', selectedRegions: ['riff'] });
    pressOn('.editor-pane');
    expect(press('x')).toBe(false);
    // the splitter over it is no part of it, and closed it's the tracks that are left
    pressOn('.tracks');
    pressOn('.editor-pane', '.splitter');
    S.store.set({ selectedRegions: ['tag'] });
    expect(press('x')).toBe(true);
    pressOn('.editor-pane');
    S.store.set({ editor: null, selectedRegions: ['riff'] });
    expect(press('x')).toBe(true);
    expect(on('piano')).toEqual([]);
    S.store.set({ editor: 'mixer' });
    pressOn('.editor-pane');
    A.selectTrack('strings');
    press('v');
    expect(press('x')).toBe(true);
    expect(on('strings')).toEqual([]);
    pressOn('.editor-pane');
    press('a');
    expect(press('x')).toBe(true);
    expect(on('vocal')).toEqual([]);
    // the Step Grid's notes, selected by Ctrl A after a double click on the region
    open(song(), { selectedRegions: ['riff'], noteView: 'steps' });
    press('a');
    expect(now().selectedNotes.length).toBeGreaterThan(0);
    press('x');
    expect(on('piano').length).toBe(2);
  });

  it('still means the region after a control on its own track’s strip, and after a finger scrolled by', () => {
    S.store.set({ selectedRegions: ['riff'] });
    expect([R.choosesTrack('piano', false), R.choosesTrack('strings', true)]).toEqual([false, true]);
    A.selectTrack('piano', false);
    A.selectTrack('vocal', false);
    press('c');
    expect(said()).toBe('Copied one region of Piano');
    // (moved to another track since: the strip chooses its track, and its volume still doesn't)
    S.store.set({ selectedTrack: 'piano', selectedRegions: ['take'] });
    expect([R.choosesTrack('piano', false), R.choosesTrack('piano', true)]).toEqual([true, false]);
  });

  it('offers the track’s regions once what was pasted is undone', () => {
    const offered = () => B.studioCommands().find((c) => c.id === 'copy')?.title;
    press('c');
    A.selectTrack('strings');
    press('v');
    expect(offered()).toBe('Copy the regions');
    A.undo();
    A.selectTrack('piano', false);
    expect(offered()).toBe('Copy the track’s regions');
    expect(B.studioCommands().some((c) => c.id === 'cut')).toBe(false);
  });

  it('puts a recording back on the song’s list when its import was undone since', () => {
    A.selectTrack('vocal');
    press('c');
    const p = project();
    S.store.set({ project: { ...p, files: [], tracks: p.tracks.map((t) => ({ ...t, regions: [] })) } });
    A.selectTrack('double');
    press('v');
    expect(project().files?.map((f) => f.id)).toEqual(['aud_1']);
  });

  it('from the bar, copies the open Score’s notes as its own keys do', () => {
    const cuts: boolean[] = [];
    K.setScoreCopy((cut) => cuts.push(cut) > 0);
    B.ACTIONS.copy();
    B.ACTIONS.cut();
    K.setScoreCopy(null);
    expect(cuts).toEqual([false, true]);
    expect(steps()).toEqual([]);
  });

  it('does the same from the bar', () => {
    const run = (id: string) => {
      const c = B.studioCommands().find((x) => x.id === id);
      c?.run();
      return c?.title;
    };
    S.store.set({ selectedRegions: ['tag'] });
    expect(run('copy')).toBe('Copy the region');
    A.selectTrack('strings');
    expect(run('paste')).toBe('Paste on the selected track');
    expect(on('strings')).toEqual([['Tag', 8]]);
    run('paste-same');
    expect(on('strings').at(-1)).toEqual(['Tag', 4]);
  });
});

describe('a paste into another song', () => {
  it('brings the recordings along first, under their own names', async () => {
    A.selectTrack('vocal');
    press('c');
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      if (init?.method === 'POST' && url.includes('/files'))
        return new Response(JSON.stringify({ id: 'aud_new', seconds: 60, rate: 48000, channels: 1 }), { status: 201 });
      if (url.includes('/files/')) return new Response('RIFF', { headers: { 'content-type': 'audio/wav' } });
      return new Response('{}');
    });
    const next = song('prj_other');
    next.files = [];
    open(next, { selectedTrack: 'double' });
    expect(C.pasteHeldRegions()).toBe(true);
    await vi.waitFor(() => expect(on('double')).toEqual([['Take', 1]]));
    expect(asked.slice(0, 2)).toEqual([
      'GET /api/projects/prj_here/files/aud_1',
      'POST /api/projects/prj_other/files?name=Lead%20vocal.wav',
    ]);
    expect(project().tracks[3]?.regions[0]?.audio?.file).toBe('aud_new');
    expect(project().files).toEqual([{ id: 'aud_new', name: 'Lead vocal.wav', seconds: 60, rate: 48000, channels: 1 }]);
    expect(steps()).toEqual(['Paste Region']);
    // again: it's there, and the recording isn't brought twice; undone and pasted once more, the same one plays
    A.selectTrack('double');
    C.pasteHeldRegions({ at: 'same' });
    await vi.waitFor(() => expect(said()).toBe('That region is there already'));
    A.undo();
    C.pasteHeldRegions({ at: 'same' });
    await vi.waitFor(() => expect(on('double')).toEqual([['Take', 1]]));
    expect(project().files?.map((f) => f.id)).toEqual(['aud_new']);
    expect(asked.filter((a) => a.startsWith('POST') && a.includes('/files'))).toHaveLength(1);
  });

  it('is pasted once, pressed again while its recordings are on their way', async () => {
    A.selectTrack('vocal');
    press('c');
    let sent = 0;
    vi.stubGlobal('fetch', async (_url: string, init?: { method?: string }) => {
      await new Promise((r) => setTimeout(r, 5));
      return init?.method === 'POST'
        ? new Response(JSON.stringify({ id: `aud_${++sent}x` }), { status: 201 })
        : new Response('RIFF');
    });
    open({ ...song('prj_twice'), files: [] }, { selectedTrack: 'double' });
    press('v');
    press('v');
    await vi.waitFor(() => expect(on('double')).toEqual([['Take', 1]]));
    await new Promise((r) => setTimeout(r, 30));
    expect([on('double'), sent]).toEqual([[['Take', 1]], 1]);
    // on another track meanwhile: both, with the recording brought once
    const p = { ...song('prj_both'), files: [] };
    p.tracks = [...p.tracks, { ...newAudioTrack('Triple'), id: 'triple' }];
    open(p, { selectedTrack: 'double' });
    press('v');
    A.selectTrack('triple');
    press('v');
    await vi.waitFor(() => expect(on('triple')).toEqual([['Take', 1]]));
    expect([on('double'), sent]).toEqual([[['Take', 1]], 2]);
    expect(project().files).toHaveLength(1);
  });

  it('pastes nothing when they can’t be read, or another song is opened meanwhile', async () => {
    A.selectTrack('vocal');
    press('c');
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    open(song('prj_unread'), { selectedTrack: 'double' });
    C.pasteHeldRegions();
    await vi.waitFor(() => expect(said()).toMatch(/^Not pasted: /));
    expect(steps()).toEqual([]);
    let go = () => {};
    const held = new Promise<void>((r) => {
      go = r;
    });
    vi.stubGlobal('fetch', async (_url: string, init?: { method?: string }) => {
      await held;
      return init?.method === 'POST'
        ? new Response(JSON.stringify({ id: 'aud_new' }), { status: 201 })
        : new Response('RIFF');
    });
    C.pasteHeldRegions();
    open(song('prj_fourth'), { selectedTrack: 'double' });
    go();
    await new Promise((r) => setTimeout(r, 20));
    expect(on('double')).toEqual([]);
    expect(steps()).toEqual([]);
  });
});
