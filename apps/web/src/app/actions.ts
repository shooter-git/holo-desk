/**
 * Everything the studio does to a song goes through here: edits as operations (each an undo
 * step), saving, opening, the transport, tracks and regions. Buttons, key commands, the piano roll
 * and the AI all call these.
 */

import {
  type ClickSound,
  clipKey,
  compileClips,
  compileTempo,
  detectHits,
  encodeWav,
  frameToTick,
  isClickSound,
  kitSource,
  songKits,
  tickToFrame,
} from '@holo/engine';
import type { LiveRoute, LiveRoutes } from '@holo/engine/companion';
import {
  type AudioFile,
  applyOps,
  barToTick,
  type ChannelPatch,
  DIVISIONS,
  DRUM_PIECES,
  type Instrument,
  meterAt,
  type Note,
  newAudioTrack,
  newBus,
  newId,
  newPlugin,
  newRegion,
  newTrack,
  type Op,
  type PackSound,
  type PlayMap,
  PPQ,
  type Project,
  paramValue,
  parseProject,
  pluginDef,
  projectEnd,
  quantize,
  type Region,
  secondsToTick,
  soundTrack,
  TRACK_COLORS,
  type Track,
  type TrackPatch,
  ticksPerBar,
  tickToBarBeat,
  tickToSeconds,
  unrollOps,
  writtenSpans,
} from '@holo/session';
import { bounce, bounceRange } from '../audio/bounce.ts';
import { companion, STUDIO_ENGINE } from '../audio/companion.ts';
import { engine, type RecordedTake, warmEngine } from '../audio/engine.ts';
import { CACHE as AUDIO_CACHE, audioFiles, type Peaks } from '../audio/files.ts';
import { midi } from '../audio/midi.ts';
import { OnceAFrame } from '../audio/once-a-frame.ts';
import { instrumentManifest, packFileData } from '../audio/pack-files.ts';
import { library } from '../audio/samples.ts';
import { takes as keptTakes, type TakePlan, uploadTake } from '../audio/takes.ts';
import { keepAwake, wake } from '../ui/frame.ts';
import { holdDuringDrags } from '../ui/gesture.ts';
import { NOTE_EFFECTS, playsHits } from '../ui/pads.ts';
import { jobLabels } from './agent.ts';
import { ApiError, api } from './api.ts';
import { comparePlan, type Pass } from './compare.ts';
import * as history from './history.ts';
import { browserShelf, Keeper, type Restored, stepJobs } from './kept-history.ts';
// (live.ts imports this module too: neither uses the other while loading, so the cycle is harmless)
import { reconnectSoon, reportHistory } from './live.ts';
import { type AppState, type Step, store, toast } from './store.ts';
import { TakeSender } from './take-sender.ts';

// ---- editing ----

/**
 * Apply operations as one undo step. Returns the new song, or null if they didn't apply. `own` is
 * false for changes made from the command line (the agent hears only of the user's own).
 */
export function apply(ops: Op[], label: string, own = true): Project | null {
  const s = store.get();
  if (!s.project || ops.length === 0) return null;
  let next: Project;
  try {
    next = applyOps(s.project, ops);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return null;
  }
  store.set({ project: next, ...history.push(s, { project: s.project, label, at: Date.now() }), saveState: 'dirty' });
  changed(next);
  if (own) userStep(label);
  return next;
}

/**
 * A step of the user's own while this device's request runs: the host is told, so the agent hears
 * of it before its next reply (and the job's changes after it go in a step of their own).
 */
function userStep(label: string): void {
  const s = store.get();
  if (s.agentReport && Object.values(s.agentJobs).some(Boolean)) reportHistory('step', label);
}

function setDocumentTitle(projectTitle: string): void {
  const title = `${projectTitle} · HO[LO] Desk`;
  if (typeof document !== 'undefined' && document.title !== title) document.title = title;
}

function changed(project: Project): void {
  setDocumentTitle(project.title);
  engine.sync(project);
  loadInstruments(project);
  refreshRouting();
  scheduleSave();
}

export function undo(): void {
  travel(-1);
}

export function redo(): void {
  travel(1);
}

/**
 * Several Undos (`n` below 0) or Redos (above 0) at once, as from the history menu: the song goes
 * straight to where they lead, and the agent hears of each step, as it would of that many presses.
 */
export function travel(n: number): void {
  const s = store.get();
  const moved = s.project && history.travel(s, s.project, n);
  if (!moved) return;
  const { steps, project } = moved;
  const action = n < 0 ? 'undo' : 'redo';
  const verb = n < 0 ? 'Undo' : 'Redo';
  store.set({ project, ...moved.history, selectedNotes: [], saveState: 'dirty' });
  changed(project);
  toast(steps.length === 1 ? `${verb} ${steps[0]?.label}` : `${verb} ${steps.length} steps`);
  if (s.agentReport) for (const step of steps) reportHistory(action, step.label, step.job);
}

/** Go to a step the history menu showed: back to before it, or forward through it. */
export function travelTo(step: Step): void {
  travel(history.distance(store.get(), step));
}

// ---- the agent's changes ----

/** A batch of the agent's changes, as the live channel brought it, for the song open then. */
interface JobBatch {
  project: string;
  ops: Op[];
  job: string;
  batch: string;
  label: string;
}

/** The agent's batches wait here while a gesture or a drag is in progress (they hold it). */
const jobs = new history.JobQueue<JobBatch>(runJob);
let activeDrags = 0;
holdDuringDrags(() => {
  activeDrags++;
  const release = jobs.hold();
  const stay = keepAwake(() => activeDrags > 0);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeDrags--;
    stay();
    release();
  };
});

/**
 * How long a batch waits for a gesture before it goes in anyway: one that never ends (a remote's
 * fader whose phone went away) mustn't stall the agent, whose host gives up on a batch after a minute.
 */
const HOLD_LIMIT_MS = 15_000;

/**
 * Apply a batch of the agent's changes to the open song, as part of its job's undo step (named
 * "Agent: <label>"). It waits while the user is in the middle of a gesture or a drag, so their
 * step lands first; a batch that already went in isn't applied again. Resolves once it's in the song
 * (not saved yet), or with why it was refused, the song unchanged. No toast: the bar says what the
 * agent is doing.
 */
export function applyJob(ops: Op[], job: string, batch: string, label: string): Promise<history.JobResult> {
  const s = store.get();
  if (!s.project) return Promise.resolve({ ok: false, error: 'No song is open in the studio' });
  // (a job is running from its first batch until the host says otherwise)
  if (!Object.hasOwn(s.agentJobs, job)) setJobRunning(job, true);
  const result = jobs.submit({ project: s.project.id, ops, job, batch, label: `Agent: ${label}` });
  if (jobs.waiting(batch)) {
    window.setTimeout(() => {
      if (jobs.waiting(batch)) jobs.letThrough();
    }, HOLD_LIMIT_MS);
  }
  return result;
}

function runJob(b: JobBatch): history.JobResult {
  flushGestureFrame.flush();
  const s = store.get();
  // (another song was opened while it waited)
  if (!s.project || s.project.id !== b.project) return { ok: false, error: 'That song is not open in the studio' };
  if (!b.ops.length) return { ok: true };
  let next: Project;
  try {
    next = applyOps(s.project, b.ops);
    // what the agent makes must be a song the studio could open again
    parseProject(next);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  let h: history.History = s;
  // a gesture still going once the batch was let through: its step so far lands first, and it goes
  // on from the song with the agent's changes in (its own step after theirs)
  if (gesture) {
    if (gesture.before !== s.project)
      h = history.push(h, { project: gesture.before, label: gesture.label, at: Date.now() });
    gesture.before = next;
    gesture.last = undefined;
  }
  const running = Object.hasOwn(s.agentJobs, b.job) ? s.agentJobs[b.job] === true : true;
  h = history.pushOrMergeJob(h, s.project, b.label, b.job, running);
  // only the history's own fields: `h` may still be the whole state (a batch merged into the job's
  // step leaves it as it was), whose song is the one from before this batch
  store.set({ project: next, undo: h.undo, redo: h.redo, saveState: 'dirty' });
  changed(next);
  return { ok: true };
}

/** Whether a job is still running (its batches merge into its step), as the host says. */
export function setJobRunning(job: string, running: boolean): void {
  store.set((s) => ({ agentJobs: { ...s.agentJobs, [job]: running } }));
}

/** A job's steps, undone or not, take its final name: "Agent: <label>". */
export function relabelJob(job: string, label: string): void {
  store.set(history.relabelJob(store.get(), job, `Agent: ${label}`));
}

/** A job's steps in the song as it is, oldest first: the first one's song is the song from before the job. */
export function jobSteps(job: string): Step[] {
  return history.jobSteps(store.get(), job);
}

/** Before and after under way: how to stop it (the song is put back as it is). */
let comparing: { end: () => void } | null = null;

/**
 * Stretches of a song played one after another, then stopped: each its own song (a version of it,
 * its cycle off) or the song as it is (`song` null), from a tick to a tick. Then the song as it is is
 * back, the playhead where the last began. Pressing Stop, another of these starting, or (while a
 * version plays) a change to the song ends it there; the song as it is plays on through edits, as
 * playback does. `ended` is called once it's over, however it ended.
 */
export function playPasses(passes: readonly Pass[], ended?: () => void): { ok: true } | { ok: false; error: string } {
  const s = store.get();
  const last = passes[passes.length - 1];
  if (!s.project) return { ok: false, error: 'No song is open in the studio' };
  if (!last) return { ok: false, error: 'Nothing to play' };
  comparing?.end();
  if (s.playing) stop();
  const now = s.project;
  let timer = 0;
  const end = () => {
    window.clearInterval(timer);
    if (comparing?.end !== end) return;
    comparing = null;
    engine.stop();
    store.set({ playing: false });
    // the audio thread plays the song as it is again
    const back = store.get().project;
    if (back) engine.sync(back);
    engine.locate(last.from);
    wake();
    ended?.();
  };
  const pass = (i: number) => {
    const p = passes[i];
    if (!p) return end();
    if (p.song) engine.sync(p.song);
    engine.locate(p.from);
    engine.play(p.from);
    store.set({ playing: true });
    window.clearInterval(timer);
    timer = window.setInterval(() => {
      const cur = store.get();
      // stopped, or the song changed under a version: it ends here
      if (!cur.playing || (p.song && cur.project !== now)) return end();
      if (engine.positionTick() >= p.to) pass(i + 1);
    }, 30);
  };
  comparing = { end };
  pass(0);
  return { ok: true };
}

/** Whether playPasses is playing now. */
export const passesPlaying = (): boolean => comparing !== null;

/** Stop what playPasses is playing, if it is. */
export function stopPasses(): void {
  comparing?.end();
}

/**
 * Before and after (the agent's A/B): bars `from` up to `to` as they were before the job, then the same
 * bars as they are now; then the song is back as it is, the playhead where they began. Pressing Stop,
 * or changing the song, ends it. Says why not when the song from before is gone from the undo
 * history.
 */
export function compareJob(job: string, from: number, to: number): { ok: true } | { ok: false; error: string } {
  const s = store.get();
  if (!s.project) return { ok: false, error: 'No song is open in the studio' };
  const plan = comparePlan(jobSteps(job), s.project, from, to);
  if ('error' in plan) return { ok: false, error: plan.error };
  return playPasses([plan.before, plan.after]);
}

/**
 * The song replaced by another of its versions (a reply's Keep), as one undo step: the version's
 * music and mix, under the song's own id, revision and origin.
 */
export function replaceSong(version: Project, label: string): Project | null {
  const s = store.get();
  const cur = s.project;
  if (!cur) return null;
  let next: Project;
  try {
    next = parseProject({
      ...version,
      id: cur.id,
      revision: cur.revision,
      created: cur.created,
      modified: cur.modified,
      origin: cur.origin,
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return null;
  }
  store.set({ project: next, ...history.push(s, { project: cur, label, at: Date.now() }), saveState: 'dirty' });
  changed(next);
  userStep(label);
  return next;
}

// ---- saving ----

let saveTimer = 0;
let saving = false;
let saveAgain = false;
/** A server autosave was deferred while recording so network/JSON work never stalls an active take. */
let saveDeferred = false;

export function scheduleSave(delay = 700): void {
  window.clearTimeout(saveTimer);
  saveTimer = 0;
  if (store.get().recording) {
    saveDeferred = true;
    return;
  }
  saveDeferred = false;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    if (store.get().recording) {
      saveDeferred = true;
      return;
    }
    void saveNow();
  }, delay);
}

/**
 * Save soon, with whatever else arrives meanwhile in the one save (the AI's changes come in bursts).
 * Resolves with the revision the song as it is now was saved under (or null if it couldn't be).
 */
export function saveSoon(delay = 150): Promise<number | null> {
  const s = store.get();
  if (!s.project) return Promise.resolve(null);
  if (s.saveState === 'saved' || s.saveState === 'conflict') return Promise.resolve(s.serverRevision);
  if (!awaited) {
    let resolve: (revision: number | null) => void = () => undefined;
    const promise = new Promise<number | null>((r) => {
      resolve = r;
    });
    awaited = { promise, resolve };
  }
  scheduleSave(delay);
  return awaited.promise;
}
/** Those waiting for the next save that takes in the song as it is now. */
let awaited: { promise: Promise<number | null>; resolve: (revision: number | null) => void } | null = null;

function settle(revision: number | null): void {
  const done = awaited;
  awaited = null;
  done?.resolve(revision);
}

/** The save on its way to the host, if one is: its song, and the revision it gets (null: none). */
let inFlight: { project: Project; revision: Promise<number | null> } | null = null;

/** Save now. Resolves with the saved revision (or null if it couldn't). */
export async function saveNow(): Promise<number | null> {
  const s = store.get();
  const project = s.project;
  if (!project) return null;
  if (saving) {
    saveAgain = true;
    return null;
  }
  if (s.saveState === 'saved' || s.saveState === 'conflict') {
    settle(s.serverRevision);
    return s.serverRevision;
  }
  saving = true;
  store.set({ saveState: 'saving' });
  const sending = api.save(project, s.serverRevision);
  inFlight = {
    project,
    revision: sending.then(
      (r) => r.revision,
      () => null,
    ),
  };
  try {
    const r = await sending;
    const now = store.get();
    // the host answered: the live channel needn't wait for its next retry
    if (now.connection === 'offline') reconnectSoon();
    if (now.project?.id !== project.id) {
      // another song was opened meanwhile: the answer is this song's, not the open one's (what's left
      // of this one is saved on top of it, by saveLeft)
      settle(null);
      return r.revision;
    }
    store.set({ serverRevision: r.revision, saveState: now.project === project ? 'saved' : 'dirty' });
    // (changed meanwhile: those waiting get the save that takes the change in)
    if (now.project !== project) scheduleSave(200);
    else settle(r.revision);
    return r.revision;
  } catch (err) {
    // (another song opened meanwhile: this one's changes are kept on the device, and saveLeft tries again)
    if (store.get().project?.id !== project.id) {
      settle(null);
      return null;
    }
    if (err instanceof ApiError && err.status === 409) {
      store.set({ saveState: 'conflict' });
      toast('This song was changed somewhere else. Choose which version to keep.', 'error', 8000);
    } else {
      store.set({ saveState: 'offline' });
      scheduleSave(5000);
    }
    settle(null);
    return null;
  } finally {
    saving = false;
    inFlight = null;
    if (saveAgain) {
      saveAgain = false;
      scheduleSave(100);
    }
  }
}

/** After a conflict: keep this studio's version (it becomes the newest) or take the saved one. */
export async function resolveConflict(keep: 'mine' | 'theirs'): Promise<void> {
  const s = store.get();
  if (!s.project) return;
  const theirs = await api.project(s.project.id);
  if (keep === 'theirs') {
    // (this studio's changes, kept on the device until saved, go too)
    load(theirs, { discard: true });
    return;
  }
  store.set({ serverRevision: theirs.revision, saveState: 'dirty' });
  await saveNow();
}

// ---- opening ----

/** The open song, kept on this device: its undo history, and its changes the host doesn't have yet (kept-history.ts). */
const keeper = new Keeper(typeof window === 'undefined' ? null : browserShelf(), { made: STUDIO_ENGINE });

/**
 * Keep the open song on the device now (its changes the host doesn't have yet, or its history):
 * resolves once it's written, or couldn't be.
 */
export function keepNow(): Promise<void> {
  keeper.changed(store.get());
  return keeper.flush();
}

/** Keep the open song on the device as it changes, and as the page is hidden. */
function keepOnDevice(): void {
  store.subscribe(() => keeper.changed(store.get()));
  addEventListener('pagehide', () => void keeper.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void keeper.flush();
  });
}

/**
 * What this device kept of the song as it opens: changes the host didn't get (a reload, the tab
 * closed, the host away, another song opened before they were saved), which the song opens with and
 * saves; or its history at the revision it opened at (a reload's Undo and Redo, the agent's steps with
 * them).
 */
async function bringBack(project: Project, kept: Promise<Restored | null>): Promise<void> {
  const back = await kept;
  const s = store.get();
  // (edited, or another song opened, meanwhile: what's there stands)
  if (!back || s.project !== project || s.undo.length || s.redo.length) return;
  if (back.kind === 'unsaved') {
    const song = back.song;
    store.set({
      project: song,
      serverRevision: back.base,
      undo: back.undo,
      redo: back.redo,
      saveState: 'dirty',
      selectedTrack: song.tracks.some((t) => t.id === s.selectedTrack) ? s.selectedTrack : (song.tracks[0]?.id ?? null),
    });
    changed(song);
    // saved at once: on the revision they were made on, or (changed somewhere else since) asking which to keep
    scheduleSave(0);
    toast('Brought back changes to this song that hadn’t been saved');
  } else store.set({ undo: back.undo, redo: back.redo });
  // a job that ended while the page was away: its steps take the name it ended with
  const jobs = stepJobs(back);
  if (jobs.length) for (const [job, label] of await jobLabels(project.id, jobs)) relabelJob(job, label);
}

/** The save states a song left with changes the host doesn't have can be saved from (not a conflict's). */
const LEFT_TO_SAVE: ReadonlySet<AppState['saveState']> = new Set(['dirty', 'saving', 'offline', 'error']);

/**
 * Another song opened while this one had changes the host didn't have yet (they're kept on the
 * device meanwhile): they're saved now, in the background, on top of a save of it already on its
 * way. Not saved (the host away, the song changed somewhere else), they stay on the device, and come
 * back when the song opens here again.
 */
async function saveLeft(left: AppState): Promise<void> {
  const { project, undo, redo } = left;
  if (!project) return;
  let base = left.serverRevision;
  const sending = inFlight;
  if (sending && sending.project.id === project.id) {
    const revision = await sending.revision;
    if (revision === null) return;
    base = revision;
    // (what's kept is on top of that save now: all of it, or what came after it)
    const all = sending.project === project;
    keeper.changed({ project, serverRevision: base, saveState: all ? 'saved' : 'dirty', undo, redo });
    if (all) return;
  }
  try {
    const r = await api.save(project, base);
    keeper.changed({ project, serverRevision: r.revision, saveState: 'saved', undo, redo });
  } catch {
    // kept on the device: saved when the song opens here again
  }
}

/**
 * Open a song as the host has it (`discard`: this device's changes to it that the host doesn't have
 * go, the other version chosen).
 */
export function load(project: Project, { discard = false }: { discard?: boolean } = {}): void {
  pendingGestureOps = null;
  flushGestureFrame.drop();
  const left = store.get();
  // what was kept of the song is read first (the state changing to it would let that go)
  const kept = keeper.open(project, { discard });
  if (left.project && left.project.id !== project.id && LEFT_TO_SAVE.has(left.saveState)) void saveLeft(left);
  store.set({
    project,
    serverRevision: project.revision,
    undo: [],
    redo: [],
    saveState: 'saved',
    selectedTrack: project.tracks[0]?.id ?? null,
    selectedRegions: [],
    selectedNotes: [],
    plugin: null,
  });
  try {
    localStorage.setItem('holo:last', project.id);
  } catch {
    // remembered next time if storage allows
  }
  engine.stop();
  engine.sync(project);
  engine.locate(0);
  loadInstruments(project);
  if (!engine.ctx) void warmProject(project);
  refreshRouting();
  setDocumentTitle(project.title);
  // changes, then takes recorded for this song, that never reached it (a reload, the tab closed, the
  // host away): back now, the takes placed in the song as it is with the changes
  void bringBack(project, kept).finally(sendKeptTakes);
}

let openController: AbortController | null = null;

export async function openProject(id: string): Promise<void> {
  openController?.abort();
  const controller = new AbortController();
  openController = controller;
  try {
    const project = await api.project(id, controller.signal);
    if (controller.signal.aborted) return;
    load(project);
    store.set({ dialog: null });
  } catch (err) {
    if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
    toast(err instanceof Error ? err.message : String(err), 'error');
  } finally {
    if (openController === controller) openController = null;
  }
}

/**
 * Give a song a new name. The open song's rename is an undo step like any other edit; one that
 * isn't open is loaded, renamed and saved as it stands. Resolves once the new name is saved.
 */
export async function renameSong(id: string, title: string): Promise<boolean> {
  const name = title.trim();
  if (!name) return false;
  try {
    if (store.get().project?.id === id) {
      if (store.get().project?.title === name) return true;
      if (!apply([{ op: 'setProject', patch: { title: name } }], 'Rename Song')) return false;
      await saveNow();
      return true;
    }
    const doc = await api.project(id);
    if (doc.title === name) return true;
    await api.save({ ...doc, title: name }, doc.revision);
    return true;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
    return false;
  }
}

export async function createProject(title = 'Untitled'): Promise<void> {
  load(await api.create(title));
  store.set({ dialog: null });
}

export async function importMidiFile(file: File): Promise<void> {
  try {
    // a score (MusicXML, .mxl) or a MIDI file, by its name
    const score = /\.(musicxml|xml|mxl)$/i.test(file.name);
    load(await (score ? api.importScore(file) : api.importMidi(file)));
    if (score) store.set({ editor: 'piano', noteView: 'score', scoreAll: true });
    store.set({ dialog: null });
    toast(`Imported ${file.name}`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

export function exportScore(): void {
  const p = store.get().project;
  if (!p) return;
  void saveNow().then(() => {
    const a = document.createElement('a');
    a.href = `/api/projects/${p.id}/musicxml`;
    a.click();
  });
}

export function exportMidi(): void {
  const p = store.get().project;
  if (!p) return;
  void saveNow().then(() => {
    const a = document.createElement('a');
    a.href = `/api/projects/${p.id}/midi`;
    a.click();
  });
}

export async function startup(): Promise<void> {
  keepOnDevice();
  void library.refresh();
  warmEngine();
  void api
    .settings()
    .then((s) => store.set({ middleC: s.middleC }))
    .catch(() => undefined);
  let id: string | null = null;
  try {
    id = new URLSearchParams(location.search).get('project') ?? localStorage.getItem('holo:last');
  } catch {
    id = null;
  }
  if (id) {
    const project = await api.project(id).catch(() => null);
    if (project) {
      load(project);
      goToLinkedBar();
      return;
    }
  }
  try {
    const first = (await api.projects())[0];
    if (first) load(await api.project(first.id));
    else load(await api.create('My First Song'));
  } catch {
    toast('Can’t reach the HO[LO] server. Is it running?', 'error', 10000);
  }
}

/** A link may name a bar (?at=9): the playhead goes there, and the tracks area shows it. */
function goToLinkedBar(): void {
  const p = store.get().project;
  const at = Number(new URLSearchParams(location.search).get('at'));
  if (!p || !(at > 0)) return;
  const tick = barToTick(p.meter, at);
  locate(tick);
  linkedTick = tick;
}

/** Where a link asked the views to start (read once by the tracks area). */
export let linkedTick: number | null = null;
export function takeLinkedTick(): number | null {
  const t = linkedTick;
  linkedTick = null;
  return t;
}

// ---- audio ----

let starting: Promise<void> | null = null;

/** Start the audio (browsers only allow it after a click or a key press). */
export function ensureAudio(): Promise<void> {
  if (engine.started) return Promise.resolve();
  if (!starting) {
    starting = (async () => {
      try {
        await engine.start(store.get().latencyMode);
        store.set({ audioReady: true });
        await engine.setInput(store.get().inputDevice);
        const p = store.get().project;
        if (p) {
          engine.sync(p);
          loadInstruments(p);
        }
        syncMetronome();
        engine.setLowLatency(store.get().lowLatency);
        if (store.get().outputDevice)
          void engine.setOutput(store.get().outputDevice).catch(() => store.set({ outputDevice: '' }));
        void enableMidi();
      } catch (err) {
        toast(`Audio couldn’t start: ${err instanceof Error ? err.message : String(err)}`, 'error', 8000);
      } finally {
        starting = null;
      }
    })();
  }
  return starting;
}

export async function setLatencyMode(mode: AppStateLatency): Promise<void> {
  store.set({ latencyMode: mode, roundTrip: null });
  companion.setFloor(mode);
  if (engine.ctx) {
    await engine.start(mode);
    syncMetronome();
  }
}
type AppStateLatency = ReturnType<typeof store.get>['latencyMode'];

export async function enableMidi(): Promise<void> {
  const status = await midi.enable();
  store.set({ midiStatus: status, midiPorts: midi.ports });
}

// ---- HO[LO] Engine ----

/**
 * Look for HO[LO] Engine on this device. When it has opened its sound device the studio plays
 * through it (and needs no click to start: it isn't the browser's audio); when it goes, the browser's
 * audio and MIDI take over again, as if it had never been there.
 */
export function findCompanion(): void {
  midi.onPorts(() => store.set({ midiPorts: midi.ports }));
  companion.onmidi = (events) => midi.nativeEvents(events);
  // an Engine built with another engine than the studio: said once a connection (the settings offer the matching one)
  let staleSaid = false;
  companion.subscribe(() => {
    const m = companion.snapshot().matches;
    if (m === false && !staleSaid) {
      staleSaid = true;
      toast(
        'HO[LO] Engine on this computer was built with another engine than this studio, so it may play the newest instruments wrong. Settings › Audio has the matching one.',
        'error',
        12000,
      );
    }
    if (m === null) staleSaid = false;
  });
  let ports = companion.snapshot().ports;
  companion.subscribe(() => {
    const snap = companion.snapshot();
    if (snap.ports !== ports) {
      ports = snap.ports;
      midi.setNativePorts(ports);
    }
    const remote = snap.device !== null;
    const rate = snap.device?.rate ?? 0;
    // the browser let go of its audio for it, and it couldn't open the device: the browser plays again
    const released = !remote && !engine.ctx && store.get().audioReady;
    if (!released && remote === engine.remote && (!remote || rate === engine.sampleRate)) return;
    midi.setNative(remote);
    void switchEngine(remote);
  });
  companion.beforeOpen = async () => {
    if (!engine.ctx || engine.remote) return;
    if (store.get().playing) stop();
    await engine.close();
  };
  companion.setFloor(store.get().latencyMode);
  void companion.find(!store.get().shareDevice);
}

async function switchEngine(remote: boolean): Promise<void> {
  if (!remote && !engine.ctx) {
    // it went before the studio had started: nothing plays yet
    void enableMidi();
    return;
  }
  const playing = store.get().playing;
  if (playing) stop();
  starting = null;
  try {
    await engine.start(store.get().latencyMode);
    store.set({ audioReady: true });
    syncMetronome();
    engine.setLowLatency(store.get().lowLatency);
    const p = store.get().project;
    if (p) loadInstruments(p);
    refreshRouting();
    await enableMidi();
    toast(
      remote
        ? 'HO[LO] Engine is playing: native sound and MIDI on this device'
        : 'HO[LO] Engine has stopped: the browser plays again',
      'info',
    );
  } catch (err) {
    toast(`Audio couldn’t start: ${err instanceof Error ? err.message : String(err)}`, 'error', 8000);
  }
}

/** HO[LO] Engine shares the sound device (other apps can play too) or has it to itself (the lowest latency). */
export function setShareDevice(on: boolean): void {
  store.set({ shareDevice: on, roundTrip: null });
  companion.setExclusive(!on);
}

/** Max unique sample files warmed in the background for priority-0 tracks before AudioContext starts. */
const WARM_SAMPLE_LIMIT = 24;
let warmGen = 0;

/**
 * Before "Start the studio" is clicked (when no AudioContext exists yet), prefetch instrument
 * manifests, warm the first batch of priority-0 track samples into CacheStorage, and warm uncached
 * audio clip files into holo-audio-v1 so audio starts with data ready on disk/memory.
 */
async function warmProject(project: Project): Promise<void> {
  const gen = ++warmGen;
  const selected = store.get().selectedTrack;
  const priority0: { pack: string; name: string }[] = [];
  const rest: { pack: string; name: string }[] = [];
  const seen = new Set<string>();
  const add = (pack: string, name: string, first: boolean) => {
    const key = `${pack}/${name}`;
    if (!pack || !name || seen.has(key)) return;
    seen.add(key);
    (first ? priority0 : rest).push({ pack, name });
  };
  for (const t of project.tracks) {
    const first = t.id === selected || t.armed;
    for (const i of [t.instrument, ...t.articulations.map((a) => a.instrument)]) {
      if (i.type === 'sampler' || i.type === 'performance') add(i.pack, i.name, first);
    }
  }
  for (const kit of songKits(project)) {
    const [pack = '', ...parts] = kit.split('/');
    add(pack, parts.join('/'), false);
  }

  // Kick off all manifest fetches (memoized in pack-files.ts), awaiting priority-0 to warm their samples
  const p0Manifests = priority0.map((inst) =>
    instrumentManifest(inst.pack, inst.name)
      .then((manifest) => ({ ...inst, manifest }))
      .catch(() => null),
  );
  for (const inst of rest) void instrumentManifest(inst.pack, inst.name).catch(() => undefined);

  // Warm uncached audio clip files into holo-audio-v1 in parallel with sample warming
  const audioWarm = warmAudioClips(project, gen);

  const loaded = await Promise.all(p0Manifests);
  if (gen !== warmGen || engine.ctx) return;

  const files: { pack: string; file: string }[] = [];
  const seenFiles = new Set<string>();
  for (const entry of loaded) {
    if (!entry) continue;
    for (const z of entry.manifest.zones) {
      const fkey = `${entry.pack}/${z.file}`;
      if (seenFiles.has(fkey)) continue;
      seenFiles.add(fkey);
      files.push({ pack: entry.pack, file: z.file });
      if (files.length >= WARM_SAMPLE_LIMIT) break;
    }
    if (files.length >= WARM_SAMPLE_LIMIT) break;
  }

  // Priority 2 stays strictly below live priority 0/1 loads once AudioContext starts
  await Promise.all([
    audioWarm,
    Promise.all(
      files.map(({ pack, file }) =>
        gen === warmGen && !engine.ctx ? packFileData(pack, file, 2).catch(() => undefined) : Promise.resolve(),
      ),
    ),
  ]);
}

async function warmAudioClips(project: Project, gen: number): Promise<void> {
  const files = project.files;
  if (!files?.length || !('caches' in globalThis)) return;
  const cache = await caches.open(AUDIO_CACHE).catch(() => null);
  if (!cache || gen !== warmGen || engine.ctx) return;
  const queue = [...files];
  const worker = async () => {
    while (queue.length) {
      if (gen !== warmGen || engine.ctx) return;
      const f = queue.shift();
      if (!f) return;
      const url = `/api/projects/${project.id}/files/${f.id}`;
      const hit = await cache.match(url).catch(() => undefined);
      if (hit || gen !== warmGen || engine.ctx) continue;
      try {
        const res = await fetch(url);
        if (res.ok) await cache.put(url, res);
      } catch {
        // fetched again when needed
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker));
}

/** The song's instruments into the audio thread, the selected and armed tracks' first (they're the ones about to be played). */
export function loadInstruments(project: Project): void {
  if (!engine.ctx) return;
  warmGen++;
  const selected = store.get().selectedTrack;
  for (const t of project.tracks) {
    const first = t.id === selected || t.armed;
    for (const i of [t.instrument, ...t.articulations.map((a) => a.instrument)]) {
      // a Performance instrument's live notes play on its pack's plain sampler
      if (i.type === 'sampler' || i.type === 'performance') void library.ensure(i.pack, i.name, first ? 0 : 1);
    }
  }
  // the kits plugins play (a Drum Replacer's)
  for (const kit of songKits(project)) {
    const [pack = '', ...rest] = kit.split('/');
    void library.ensure(pack, rest.join('/'), 1);
  }
}

// ---- live routing ----

function sameRoute(a: LiveRoute | null, b: LiveRoute | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.num === b.num && a.port === b.port && a.channel === b.channel;
}

function sameRoutes(a: LiveRoutes, b: LiveRoutes): boolean {
  if (!sameRoute(a.selected, b.selected) || a.armed.length !== b.armed.length) return false;
  for (let i = 0; i < a.armed.length; i++) {
    if (!sameRoute(a.armed[i] ?? null, b.armed[i] ?? null)) return false;
  }
  return true;
}

let lastRoutes: LiveRoutes | null = null;

/** Live MIDI goes to the armed tracks whose input matches; with none armed, to the selected track. */
export function refreshRouting(): void {
  const s = store.get();
  const tracks = s.project?.tracks ?? [];
  const armed: LiveRoute[] = [];
  let selected: LiveRoute | null = null;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i] as Track;
    if (t.armed) armed.push({ num: engine.numOf(t.id), port: t.input.port, channel: t.input.channel });
    if (t.id === s.selectedTrack) selected = { num: engine.numOf(t.id), port: t.input.port, channel: t.input.channel };
  }
  const next: LiveRoutes = { armed, selected };
  if (lastRoutes && sameRoutes(lastRoutes, next)) return;
  lastRoutes = next;
  midi.setRoutes(next);
}

// ---- transport ----

export function playheadTick(): number {
  return engine.positionTick();
}

export async function togglePlay(): Promise<void> {
  await ensureAudio();
  if (store.get().playing) stop();
  else play(false);
}

export function play(record: boolean): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  let from = Math.max(0, engine.positionTick());
  if (p.cycle.on && !record && (from < p.cycle.start || from >= p.cycle.end)) from = p.cycle.start;
  engine.play(from, record, record ? s.countIn : 0);
  store.set({ playing: true, recording: record });
  if (record) startRecording();
}

export function stop(): void {
  const s = store.get();
  if (!s.playing) {
    // stopped already: back to the beginning, and every note still sounding stops (a latched
    // arpeggio, a key held on a keyboard that came loose, a Drum Replacer's hit)
    engine.panic();
    locate(0);
    return;
  }
  const end = engine.positionTick();
  engine.stop();
  store.set({ playing: false, recording: false });
  if (s.recording) finishRecording();
  engine.locate(Math.max(0, end));
}

export async function toggleRecord(): Promise<void> {
  await ensureAudio();
  const s = store.get();
  if (s.recording) {
    store.set({ recording: false });
    engine.setRecording(false);
    finishRecording();
    return;
  }
  if (s.project?.tracks.some((t) => t.kind === 'audio' && t.armed)) {
    await engine.inputReady();
  }
  const now = store.get();
  if (now.recording) return;
  if (now.playing) {
    // punch in
    store.set({ recording: true });
    engine.setRecording(true);
    startRecording();
    return;
  }
  play(true);
}

export function locate(tick: number): void {
  engine.locate(Math.max(0, Math.round(tick)));
  wake(); // let the position display and playheads catch up without re-rendering React
}

export function moveBars(bars: number): void {
  const p = store.get().project;
  if (!p) return;
  const now = Math.max(0, engine.positionTick());
  const pos = tickToBarBeat(p.meter, now);
  const target = barToTick(
    p.meter,
    Math.max(1, pos.bar + bars + (bars < 0 && pos.beat + pos.div + pos.tick > 3 ? 1 : 0)),
  );
  locate(target);
}

/** The song's repeats and jumps written out, as they play: one undo step. */
export function unrollRepeats(): void {
  const p = store.get().project;
  if (!p) return;
  const ops = unrollOps(p);
  if (!ops.length) {
    toast('This song has no repeats or jumps to write out');
    return;
  }
  if (apply(ops, 'Unroll Repeats')) toast('The repeats are written out: the song plays the same, straight through');
}

export function toggleCycle(): void {
  const p = store.get().project;
  if (!p) return;
  apply([{ op: 'setProject', patch: { cycle: { ...p.cycle, on: !p.cycle.on } } }], 'Cycle');
}

export function setCycle(start: number, end: number): void {
  if (end <= start) return;
  apply([{ op: 'setProject', patch: { cycle: { on: true, start, end } } }], 'Set Cycle');
}

/** The studio full screen (on the computer you look at while playing), and back. */
export function toggleFullscreen(): void {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
    return;
  }
  void document.documentElement
    .requestFullscreen({ navigationUI: 'hide' })
    .catch(() => toast('This browser won’t go full screen here: try F11', 'info'));
}

export function toggleMetronome(): void {
  store.set({ metronome: !store.get().metronome });
  syncMetronome();
}

/** Tells the engine how the metronome sounds on this device; `audition` plays one click to hear it. */
export function syncMetronome(audition = false): void {
  const s = store.get();
  const level = Number.isFinite(s.metronomeLevel) ? Math.max(0, Math.min(1, s.metronomeLevel)) : 0.6;
  engine.setMetronome(s.metronome, level, isClickSound(s.metronomeSound) ? s.metronomeSound : 'beep', audition);
}

export function setMetronomeSound(sound: ClickSound): void {
  store.set({ metronomeSound: sound });
  syncMetronome(true);
}

/** The metronome's volume (0–1). */
export function setMetronomeLevel(level: number): void {
  store.set({ metronomeLevel: Math.max(0, Math.min(1, level)) });
  syncMetronome();
}

// ---- recording ----

interface Take {
  track: string;
  notes: Note[];
  held: Map<number, Note>;
  cc: Map<string, [number, number][]>;
}

export interface RecordedTakeData {
  notes: readonly Note[];
  cc: ReadonlyMap<string, readonly [number, number][]>;
}

const CC_LANES: readonly string[] = Array.from({ length: 128 }, (_, i) => String(i));

let takes = new Map<string, Take>();
let offRecord: (() => void) | null = null;

/** Notes being recorded right now, for the screen to draw as they're played. */
export function liveTakes(): ReadonlyMap<string, Take> {
  return takes;
}

/**
 * Turn one recorded MIDI take's notes and CC points into written-timeline regions.
 * Uses single-pass loops (no `Math.min/max(...arr)` spreads) so takes with 100k+ CC events never
 * overflow the JS call stack.
 */
export function buildRecordedRegions(
  take: RecordedTakeData,
  meter: Project['meter'],
  map: PlayMap | null,
): { regions: Region[]; noteCount: number } {
  let minTick = Number.POSITIVE_INFINITY;
  let maxTick = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < take.notes.length; i++) {
    const n = take.notes[i] as Note;
    if (n.t < minTick) minTick = n.t;
    if (n.t > maxTick) maxTick = n.t;
    const endTick = n.t + n.d;
    if (endTick > maxTick) maxTick = endTick;
  }
  for (const pts of take.cc.values()) {
    for (let i = 0; i < pts.length; i++) {
      const t = (pts[i] as [number, number])[0];
      if (t < minTick) minTick = t;
      if (t > maxTick) maxTick = t;
    }
  }
  if (!Number.isFinite(minTick)) return { regions: [], noteCount: 0 };
  const last = maxTick + 1;
  // each time through the music it was played over, a region where that music is written; where a
  // later pass goes over the same bars, it plays and the earlier ones are kept, muted (as takes are)
  const regions: Region[] = [];
  let noteCount = 0;
  for (const span of writtenSpans(map, minTick, last)) {
    const len = span.to - span.from;
    const spanEnd = span.at + len;
    const shift = span.from - span.at;
    const notes: Note[] = [];
    let minAt = Number.POSITIVE_INFINITY;
    let maxEnd = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < take.notes.length; i++) {
      const n = take.notes[i] as Note;
      if (n.t < span.at || n.t >= spanEnd) continue;
      const t = n.t + shift;
      const d = Math.min(n.d, spanEnd - n.t);
      notes.push({ ...n, t, d });
      if (t < minAt) minAt = t;
      if (t > maxEnd) maxEnd = t;
      const e = t + d;
      if (e > maxEnd) maxEnd = e;
    }
    const ccEntries: [string, [number, number][]][] = [];
    for (const [k, pts] of take.cc) {
      const out: [number, number][] = [];
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i] as [number, number];
        const origT = pt[0];
        if (origT < span.at || origT >= spanEnd) continue;
        const t = origT + shift;
        out.push([t, pt[1]]);
        if (t < minAt) minAt = t;
        if (t > maxEnd) maxEnd = t;
      }
      if (out.length) ccEntries.push([k, out]);
    }
    if (!notes.length && !ccEntries.length) continue;
    const m = meterAt(meter, minAt);
    const bar = ticksPerBar(m);
    const start = Math.floor(minAt / bar) * bar;
    const stop = Math.max(start + bar, Math.ceil(maxEnd / bar) * bar);
    const region = newRegion(start, stop - start, span.n > 1 ? `Recording (time ${span.n})` : 'Recording');
    for (let i = 0; i < notes.length; i++) (notes[i] as Note).t -= start;
    region.notes = notes;
    const ccObj: Record<string, [number, number][]> = {};
    for (let i = 0; i < ccEntries.length; i++) {
      const [k, pts] = ccEntries[i] as [string, [number, number][]];
      for (let j = 0; j < pts.length; j++) (pts[j] as [number, number])[0] -= start;
      ccObj[k] = pts;
    }
    region.cc = ccObj;
    for (const r of regions) if (r.start < stop && start < r.start + r.length) r.muted = true;
    regions.push(region);
    noteCount += notes.length;
  }
  return { regions, noteCount };
}

function startRecording(): void {
  // Pause any pending server autosave timer until recording finishes (Keeper still backs up locally).
  if (saveTimer) {
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    saveDeferred = true;
  }
  takes = new Map();
  offRecord?.();
  let cachedTracks: Project['tracks'] | null = null;
  let cachedSelected: string | null = null;
  const targetCache = new Map<string, (readonly string[] | undefined)[]>();
  offRecord = midi.onEvent((e) => {
    const s = store.get();
    if (!s.recording || !s.project) return;
    const kind = e.status & 0xf0;
    if (kind !== 0x90 && kind !== 0x80 && kind !== 0xb0 && kind !== 0xe0 && kind !== 0xd0) return;
    // (in ticks of the song as played: where it repeats, each pass's notes go back where they were played)
    if (e.playedTick === undefined) e.playedTick = engine.heardPlayedTick(e.time, e.frame);
    const tick = e.playedTick;
    if (tick === null || tick < 0) return;
    const tracks = s.project.tracks;
    if (tracks !== cachedTracks || s.selectedTrack !== cachedSelected) {
      cachedTracks = tracks;
      cachedSelected = s.selectedTrack;
      targetCache.clear();
    }
    const channel0 = e.status & 0x0f;
    let byChannel = targetCache.get(e.port);
    if (!byChannel) {
      byChannel = new Array<readonly string[] | undefined>(16);
      targetCache.set(e.port, byChannel);
    }
    let targets = byChannel[channel0];
    if (!targets) {
      const channel = channel0 + 1;
      const armed: string[] = [];
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i] as Track;
        if (
          t.armed &&
          (t.input.port === '*' || t.input.port === e.port) &&
          (t.input.channel === 0 || t.input.channel === channel)
        ) {
          armed.push(t.id);
        }
      }
      if (armed.length) {
        targets = armed;
      } else {
        const sel = s.selectedTrack;
        targets = sel && tracks.some((t) => t.id === sel) ? [sel] : [];
      }
      byChannel[channel0] = targets;
    }
    const rounded = Math.round(tick);
    for (let i = 0; i < targets.length; i++) {
      const trackId = targets[i] as string;
      let take = takes.get(trackId);
      if (!take) {
        take = { track: trackId, notes: [], held: new Map(), cc: new Map() };
        takes.set(trackId, take);
      }
      if (kind === 0x90 && e.d2 > 0) {
        const n: Note = { t: rounded, d: 1, p: e.d1, v: e.d2 };
        take.notes.push(n);
        take.held.set(e.d1, n);
      } else if (kind === 0x80 || kind === 0x90) {
        const n = take.held.get(e.d1);
        if (n) {
          n.d = Math.max(1, rounded - n.t);
          take.held.delete(e.d1);
        }
      } else {
        const lane = kind === 0xb0 ? (CC_LANES[e.d1] ?? String(e.d1)) : kind === 0xe0 ? 'pb' : 'at';
        const value = kind === 0xb0 ? e.d2 : kind === 0xe0 ? ((e.d2 << 7) | e.d1) - 8192 : e.d1;
        let list = take.cc.get(lane);
        if (!list) {
          list = [];
          take.cc.set(lane, list);
        }
        list.push([rounded, value]);
      }
    }
  });
}

function finishRecording(): void {
  offRecord?.();
  offRecord = null;
  const s = store.get();
  const p = s.project;
  if (!p) {
    if (saveDeferred) {
      saveDeferred = false;
      scheduleSave(200);
    }
    return;
  }
  const end = engine.positionTick() < 0 ? 0 : engine.playedPosition();
  const map = engine.playMap;
  const ops: Op[] = [];
  let count = 0;
  for (const take of takes.values()) {
    for (const n of take.held.values()) n.d = Math.max(1, Math.round(end) - n.t);
    if (!take.notes.length && !take.cc.size) continue;
    const { regions, noteCount } = buildRecordedRegions(take, p.meter, map);
    count += noteCount;
    for (const region of regions) ops.push({ op: 'addRegion', track: take.track, region });
  }
  takes = new Map();
  if (ops.length) {
    apply(ops, 'Record');
    toast(`Recorded ${count} note${count === 1 ? '' : 's'}`);
  } else if (saveDeferred) {
    saveDeferred = false;
    scheduleSave(200);
  }
}

// ---- audio recording ----

/**
 * How far behind a recording is: the sound you played along to took the output's time to reach you,
 * and your playing took the input's time to come back. Measured on this device when it has been
 * (Settings › Audio), otherwise worked out from what the browser reports.
 */
export function roundTripFrames(sr: number): number {
  const measured = store.get().roundTrip;
  if (measured && measured > 0) return Math.round((measured / 1000) * sr);
  const l = engine.latency();
  const input = engine.inputLatency() ?? 10;
  return Math.round(((l.base + l.output + input) / 1000) * sr) + 128;
}

/** Already-decoded PCM & peaks for a take currently uploading, handed straight to the engine on land. */
const recordedPcm = new WeakMap<TakePlan, { channels: Float32Array[]; sampleRate: number; peaks?: Peaks }>();

/** A take's regions into the open song, where it was played (false: its song isn't the one open). */
function placeTake(take: TakePlan, file: AudioFile): boolean {
  const p = store.get().project;
  if (!p || p.id !== take.project) return false;
  const pcm = recordedPcm.get(take);
  if (pcm) {
    recordedPcm.delete(take);
    audioFiles.seed(take.project, file.id, pcm.channels, pcm.sampleRate, pcm.peaks);
    if (pcm.sampleRate === engine.sampleRate) engine.seedAudio(clipKey({ file: file.id, stretch: 1 }), pcm.channels);
  }
  const ops: Op[] = [{ op: 'addFile', file }];
  const track = p.tracks.find((t) => t.id === take.track);
  if (track) {
    for (const r of take.regions) {
      const region = newRegion(r.from, r.length, r.name);
      region.audio = { file: file.id, offset: r.offset, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
      ops.push({ op: 'addRegion', track: track.id, region });
    }
  }
  apply(ops, 'Record Audio');
  toast(
    track
      ? `Recorded ${take.name} (${file.seconds.toFixed(1)} s)`
      : `${take.name} is in the song’s files: the track it was recorded on is gone`,
  );
  return true;
}

/** A take as a file for the person to keep (when it couldn't be sent). */
function saveCopy(name: string, wav: Blob): void {
  const url = URL.createObjectURL(wav);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const takeSender = new TakeSender({
  takes: keptTakes,
  upload: uploadTake,
  place: placeTake,
  say: toast,
  save: saveCopy,
  wait: (ms) => new Promise((done) => window.setTimeout(done, ms)),
});

/** Takes kept on this device for the open song are sent again every so often until none wait. */
let takesTimer = 0;
function sendKeptTakes(): void {
  const id = store.get().project?.id;
  if (!id) return;
  void takeSender.resume(id).then((left) => {
    if (left > 0 && !takesTimer) takesTimer = window.setInterval(sendKeptTakes, 20_000);
    if (left === 0 && takesTimer) {
      window.clearInterval(takesTimer);
      takesTimer = 0;
    }
  });
}
if (typeof window !== 'undefined') window.addEventListener('online', sendKeptTakes);

async function keepTake(take: RecordedTake): Promise<void> {
  const p = store.get().project;
  const track = p?.tracks.find((t) => t.id === take.trackId);
  const first = take.channels[0];
  if (!p || !track || !first) return;
  const sr = take.sampleRate;
  const skip = Math.min(roundTripFrames(sr), first.length - 1);
  const n = track.regions.filter((r) => r.audio).length + 1;
  const name = `${track.name} #${String(n).padStart(2, '0')}`;
  // (ticks of the song as played: where it repeats, the take is cut where each pass was played over)
  const start = Math.max(0, Math.round(frameToTick(engine.segments, take.frame)));
  const end = Math.round(frameToTick(engine.segments, take.frame + first.length - skip));
  const plan: TakePlan = {
    project: p.id,
    track: track.id,
    name,
    rate: sr,
    channels: take.channels.length,
    seconds: first.length / sr,
    regions: writtenSpans(engine.playMap, start, Math.max(start + 1, end)).map((span) => ({
      from: span.from,
      length: span.to - span.from,
      name: span.n > 1 ? `${name} (time ${span.n})` : name,
      offset: skip / sr + (tickToFrame(engine.segments, span.at) - take.frame) / sr,
    })),
  };
  // as it was captured (32-bit float, nothing lost); kept on this device in parallel with upload
  const wav = take.wav ?? new Blob([encodeWav(take.channels, sr, 'float32') as BlobPart], { type: 'audio/wav' });
  recordedPcm.set(plan, { channels: take.channels, sampleRate: sr, peaks: take.peaks });
  if (!(await takeSender.record(plan, wav))) {
    recordedPcm.delete(plan);
    sendKeptTakes();
  }
}

engine.onTake((take) => void keepTake(take));
engine.onError((message) => {
  console.error(`[engine] ${message}`);
  toast(`The audio engine hit a problem: ${message.split('\n')[0]}`, 'error', 8000);
});
engine.onInputError((message) =>
  toast(
    `The audio input couldn’t open: ${message}. Allow the microphone for this site, or choose another input in Settings › Audio.`,
    'error',
    9000,
  ),
);

/** An empty audio track below the selected one. */
export function addAudioTrack(name?: string): string | null {
  const s = store.get();
  const p = s.project;
  if (!p) return null;
  const color = TRACK_COLORS[p.tracks.length % TRACK_COLORS.length];
  const count = p.tracks.filter((t) => t.kind === 'audio').length + 1;
  const track = newAudioTrack(name ?? `Audio ${count}`, color);
  const index = s.selectedTrack ? p.tracks.findIndex((t) => t.id === s.selectedTrack) + 1 : p.tracks.length;
  apply([{ op: 'addTrack', track, index }], 'New Audio Track');
  selectTrack(track.id);
  return track.id;
}

const AUDIO_FILE = /\.(wav|flac|mp3|ogg|oga|m4a|aac|aif|aiff)$/i;
export const isAudioFile = (f: File) => AUDIO_FILE.test(f.name) || f.type.startsWith('audio/');

/**
 * Audio files into the song (dropped or chosen): each becomes a region at the tick, the first on the
 * audio track it was dropped on (if it was), the rest on new audio tracks.
 */
export async function importAudio(files: File[], trackId?: string | null, tick?: number): Promise<void> {
  const list = files.filter(isAudioFile);
  if (!list.length) {
    if (files.length) toast('Those aren’t audio files (WAV, FLAC, MP3, Ogg, AIFF or M4A)', 'error');
    return;
  }
  const ctx = engine.ctx ?? new OfflineAudioContext(1, 1, 48000);
  const at = Math.max(0, Math.round(tick ?? engine.positionTick()));
  let target = trackId
    ? store.get().project?.tracks.find((t) => t.id === trackId && t.kind === 'audio')?.id
    : undefined;
  for (const f of list) {
    const p = store.get().project;
    if (!p) return;
    store.set({ bouncing: `Importing ${f.name}…` });
    try {
      const file = await audioFiles.upload(p.id, f, f.name, ctx);
      const name = f.name.replace(/\.[^.]+$/, '');
      const id = target ?? addAudioTrack(name);
      if (!id) return;
      const startSec = tickToSeconds(p.tempo, at);
      const end = Math.round(secondsToTick(p.tempo, startSec + file.seconds));
      const region = newRegion(at, Math.max(1, end - at), name);
      region.audio = { file: file.id, offset: 0, gain: 0, fadeIn: 0, fadeOut: 0, stretch: 1 };
      apply(
        [
          { op: 'addFile', file },
          { op: 'addRegion', track: id, region },
        ],
        'Import Audio',
      );
      store.set({ selectedRegions: [region.id], selectedTrack: id });
      target = undefined;
    } catch (err) {
      toast(`${f.name}: ${err instanceof Error ? err.message : String(err)}`, 'error', 8000);
    } finally {
      store.set({ bouncing: null });
    }
  }
}

/** An audio region's gain set so its loudest peak reaches −1 dB. */
export function normalizeRegion(trackId: string, regionId: string): void {
  const p = store.get().project;
  const region = p?.tracks.find((t) => t.id === trackId)?.regions.find((r) => r.id === regionId);
  const clip = region?.audio;
  const peaks = clip ? audioFiles.peaks.get(clip.file) : undefined;
  if (!p || !region || !clip || !peaks) return;
  const seconds = secondsBetween(p, region.start, region.start + region.length) / clip.stretch;
  const perPeak = peaks.rate / peaks.step;
  const i0 = Math.max(0, Math.floor(clip.offset * perPeak));
  const i1 = Math.min(peaks.max.length, Math.ceil((clip.offset + seconds) * perPeak));
  let peak = 0;
  for (let i = i0; i < i1; i++)
    peak = Math.max(peak, Math.abs(peaks.min[i] as number), Math.abs(peaks.max[i] as number));
  if (peak < 1e-6) return;
  const gain = Math.round((-1 - 20 * Math.log10(peak)) * 10) / 10;
  apply([{ op: 'updateRegion', track: trackId, region: regionId, patch: { audio: { ...clip, gain } } }], 'Normalize');
  toast(`${region.name || 'Region'}: ${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB`);
}

/** Seconds of song between two ticks. */
export function secondsBetween(project: Project, from: number, to: number): number {
  return tickToSeconds(project.tempo, to) - tickToSeconds(project.tempo, from);
}

// ---- tracks ----

export function selectTrack(id: string | null): void {
  store.set({ selectedTrack: id, selectedNotes: [] });
  refreshRouting();
}

export function addTrack(instrument: Instrument, name?: string): string | null {
  const s = store.get();
  const p = s.project;
  if (!p) return null;
  const color = TRACK_COLORS[p.tracks.length % TRACK_COLORS.length];
  const track = newTrack(name ?? defaultName(instrument), instrument, color);
  const reverb = p.buses[0];
  if (reverb) track.channel.sends.push({ bus: reverb.id, level: -18, pre: false });
  const index = s.selectedTrack ? p.tracks.findIndex((t) => t.id === s.selectedTrack) + 1 : p.tracks.length;
  apply([{ op: 'addTrack', track, index }], 'New Track');
  selectTrack(track.id);
  return track.id;
}

/**
 * A palette's sound as a new track: its instrument, effects, level and pan, sending to its room (the
 * room's bus made when the song hasn't one). Its packs must be installed first (the Library does it).
 */
export function addSound(sound: PackSound): string | null {
  const s = store.get();
  const p = s.project;
  if (!p) return null;
  const color = TRACK_COLORS[p.tracks.length % TRACK_COLORS.length];
  const index = s.selectedTrack ? p.tracks.findIndex((t) => t.id === s.selectedTrack) + 1 : p.tracks.length;
  const { ops, track } = soundTrack(p, sound, { ...(color ? { color } : {}), index });
  apply(ops, 'New Track');
  selectTrack(track.id);
  return track.id;
}

/**
 * A Drum Replacer's hits, heard in its track's recordings as the track plays them (each region at its
 * gain, the later of overlapping regions on top), as notes of its piece on a new track that plays its
 * kit: the drum part to play on any kit from here on.
 */
export async function hitsToMidi(trackId: string, pluginId: string): Promise<void> {
  const p = store.get().project;
  const t = p?.tracks.find((x) => x.id === trackId);
  const plugin = t?.channel.inserts.find((x) => x.id === pluginId);
  if (!p || !t || !plugin || t.kind !== 'audio') return;
  await ensureAudio();
  const ctx = engine.ctx;
  if (!ctx) return;
  const sr = ctx.sampleRate;
  const segments = compileTempo(p, sr);
  const audioOf = new Map(t.regions.flatMap((r) => (r.audio ? [[clipKey(r.audio), r.audio] as const] : [])));
  const loaded = new Map<string, Float32Array[]>();
  const frames: { frame: number; velocity: number }[] = [];
  try {
    for (const clip of compileClips(t, segments, sr)) {
      const audio = audioOf.get(clip.key);
      if (!audio) continue;
      let channels = loaded.get(clip.key);
      if (!channels) {
        channels = await audioFiles.load(p.id, audio, ctx);
        loaded.set(clip.key, channels);
      }
      // the stretch of it this piece plays, at its gain
      const from = Math.max(0, clip.source);
      const to = Math.min(channels[0]?.length ?? 0, clip.source + (clip.end - clip.start));
      if (to <= from) continue;
      const len = to - from;
      const gain = clip.gain;
      const played = channels.map((c) => {
        const out = new Float32Array(len);
        for (let i = 0; i < len; i++) out[i] = (c[from + i] as number) * gain;
        return out;
      });
      for (const h of detectHits(played, sr, plugin.params))
        frames.push({ frame: clip.start + (from - clip.source) + h.frame, velocity: h.velocity });
    }
  } catch (err) {
    toast(`The recording couldn’t be read: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return;
  }
  if (!frames.length) {
    toast('No hits heard: lower the Threshold or raise the Sensitivity, then try again', 'info');
    return;
  }
  const key = DRUM_PIECES[Math.round(paramValue('replacer', plugin.params, 'piece'))]?.key ?? 36;
  const kit = kitSource(plugin.settings?.kit);
  let instrument: Instrument = { type: 'synth', preset: 'Drum Synth' };
  if (kit.kind === 'synth') instrument = { type: 'synth', preset: kit.preset };
  else {
    const [pack = '', ...rest] = kit.key.split('/');
    instrument = { type: 'sampler', pack, name: rest.join('/') };
  }
  const audible = t.regions.filter((r) => r.audio && !r.muted);
  const start = Math.min(...audible.map((r) => r.start));
  const end = Math.max(...audible.map((r) => r.start + r.length));
  const region = newRegion(start, end - start, `${t.name} hits`);
  region.notes = frames.map((h) => ({
    t: Math.max(0, Math.round(frameToTick(segments, h.frame)) - start),
    d: PPQ / 4,
    p: key,
    v: h.velocity,
  }));
  const track = newTrack(`${t.name} Hits`, instrument, t.color);
  track.regions = [region];
  const index = p.tracks.findIndex((x) => x.id === t.id) + 1;
  apply([{ op: 'addTrack', track, index }], 'Hits to MIDI');
  toast(`${frames.length} hits on ${track.name}`, 'info');
}

export function defaultName(i: Instrument): string {
  if (i.type === 'sampler' || i.type === 'performance')
    return i.name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  if (i.type === 'synth') return i.preset;
  if (i.type === 'glass') return i.line ? 'Glass Line' : 'Glass';
  return 'Instrument';
}

/** Move a track to a new place in the list (and the mixer): one undo step. */
export function moveTrack(id: string, index: number): void {
  const p = store.get().project;
  const from = p?.tracks.findIndex((t) => t.id === id) ?? -1;
  if (!p || from < 0) return;
  const to = Math.max(0, Math.min(p.tracks.length - 1, index));
  if (to !== from) apply([{ op: 'moveTrack', track: id, index: to }], 'Move Track');
}

export function deleteTrack(id: string): void {
  const p = store.get().project;
  if (!p) return;
  const index = p.tracks.findIndex((t) => t.id === id);
  apply([{ op: 'removeTrack', track: id }], 'Delete Track');
  const next = store.get().project?.tracks[Math.max(0, index - 1)];
  selectTrack(next?.id ?? null);
}

export function setInstrument(trackId: string, instrument: Instrument, rename = false): void {
  const p = store.get().project;
  const t = p?.tracks.find((x) => x.id === trackId);
  if (!t) return;
  const patch: TrackPatch = { instrument };
  if (rename) patch.name = defaultName(instrument);
  apply([{ op: 'updateTrack', track: trackId, patch }], 'Instrument');
  void warnNoteEffects(trackId, instrument);
}

/**
 * A kit (or any instrument that plays each key as its own hit) put on a track whose MIDI effects
 * move or add notes: each hit would play other drums too (a Harmonizer's added note lands on
 * another piece). Said once, with the effects a press away from bypassed.
 */
async function warnNoteEffects(trackId: string, instrument: Instrument): Promise<void> {
  const effects = () =>
    store
      .get()
      .project?.tracks.find((t) => t.id === trackId)
      ?.midiFx.filter((p) => !p.bypass && NOTE_EFFECTS.has(p.type)) ?? [];
  if (!effects().length) return;
  let manifest = null;
  if (instrument.type === 'sampler' || instrument.type === 'performance')
    manifest = await instrumentManifest(instrument.pack, instrument.name).catch(() => null);
  if (!playsHits(instrument, manifest)) return;
  const live = effects();
  const t = store.get().project?.tracks.find((x) => x.id === trackId);
  // the instrument may have changed again while its map came
  if (!live.length || !t || JSON.stringify(t.instrument) !== JSON.stringify(instrument)) return;
  const what = manifest?.title ?? (instrument.type === 'synth' ? instrument.preset : 'This kit');
  const names = live.map((p) => pluginDef(p.type)?.name ?? p.type);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  toast(
    `${what} plays each note as a drum, and the ${list} on ${t.name} ${names.length === 1 ? 'changes' : 'change'} which notes play: each hit would sound other drums too.`,
    'info',
    12000,
    {
      label: names.length === 1 ? `Bypass ${names[0]}` : 'Bypass them',
      run: () =>
        apply(
          live.map((p) => ({ op: 'updatePlugin', target: trackId, plugin: p.id, patch: { bypass: true } })),
          'Bypass MIDI Effects',
        ),
    },
  );
}

export function updateTrack(trackId: string, patch: TrackPatch, label = 'Track'): void {
  apply([{ op: 'updateTrack', track: trackId, patch }], label);
}

export function updateChannel(target: string, patch: ChannelPatch, label = 'Mixer'): void {
  apply([{ op: 'updateChannel', target, patch }], label);
}

/**
 * Mixer moves while dragging: applied live, one undo step per gesture. A gesture holds the agent's
 * changes back until it ends (`release`), so they don't land in the middle of its step.
 */
let gesture: { label: string; before: Project; last?: Project; release: () => void } | null = null;
let pendingGestureOps: Op[] | null = null;

function flushGestureOps(): void {
  const ops = pendingGestureOps;
  if (!ops?.length) {
    pendingGestureOps = null;
    return;
  }
  pendingGestureOps = null;
  const s = store.get();
  if (!s.project) return;
  try {
    const next = applyOps(s.project, ops);
    if (gesture) gesture.last = next;
    store.set({ project: next, saveState: 'dirty' });
    // (the pointer moves far more often than frames are drawn: the audio thread follows once a frame)
    engine.syncSoon(next);
  } catch {
    // ignore a change that no longer applies mid-drag
  }
}

const flushGestureFrame = new OnceAFrame<true>(() => flushGestureOps());

export function beginGesture(label: string): void {
  flushGestureFrame.flush();
  const p = store.get().project;
  if (!p) return;
  // (one that never ended, as a remote's whose connection went, holds them no longer)
  const old = gesture;
  gesture = { label, before: p, release: jobs.hold() };
  keeper.setGesturing(true);
  old?.release();
}
export function gestureChange(ops: Op[]): void {
  if (!ops.length || !store.get().project) return;
  if (!pendingGestureOps) pendingGestureOps = [...ops];
  else for (let i = 0; i < ops.length; i++) pendingGestureOps.push(ops[i] as Op);
  flushGestureFrame.ask(true);
}
export function endGesture(): void {
  flushGestureFrame.flush();
  const s = store.get();
  const g = gesture;
  gesture = null;
  keeper.setGesturing(false);
  if (g && s.project && g.before !== s.project) {
    store.set(history.push(s, { project: g.before, label: g.label, at: Date.now() }));
    changed(s.project);
    userStep(g.label);
  }
  // the agent's changes that waited go in now, after the gesture's step
  g?.release();
}
/**
 * Calls a gesture off (Escape): the song goes back to how it was, with no undo step. Where something
 * else changed the song meanwhile, that stays: the gesture ends as usual.
 */
export function cancelGesture(): void {
  pendingGestureOps = null;
  flushGestureFrame.drop();
  const s = store.get();
  if (!gesture) return;
  if (s.project === gesture.before) {
    const { release } = gesture;
    gesture = null;
    keeper.setGesturing(false);
    release();
    return;
  }
  if (!gesture.last || s.project !== gesture.last) {
    endGesture();
    return;
  }
  const { before, release } = gesture;
  gesture = null;
  keeper.setGesturing(false);
  store.set({ project: before });
  changed(before);
  release();
}

export function addPlugin(target: string, type: string, slot: 'inserts' | 'midiFx'): void {
  const plugin = newPlugin(type);
  apply([{ op: 'addPlugin', target, slot, plugin }], 'Add Plugin');
  store.set({ plugin: { target, id: plugin.id } });
}

export function addBus(name = 'Bus'): string | null {
  const bus = newBus(name);
  return apply([{ op: 'addBus', bus }], 'New Bus') ? bus.id : null;
}

/** A new bus with a send to it from a channel, as one undo step (undone, the bus goes with the send). */
export function addBusWithSend(target: string, name = 'Bus', level = -12): string | null {
  const p = store.get().project;
  const channel =
    target === 'master'
      ? p?.master
      : (p?.tracks.find((t) => t.id === target)?.channel ?? p?.buses.find((b) => b.id === target)?.channel);
  if (!channel) return null;
  const bus = newBus(name);
  const ops: Op[] = [
    { op: 'addBus', bus },
    { op: 'updateChannel', target, patch: { sends: [...channel.sends, { bus: bus.id, level, pre: false }] } },
  ];
  return apply(ops, 'New Bus') ? bus.id : null;
}

// ---- regions ----

export function findRegion(project: Project, regionId: string): { track: Track; region: Region } | null {
  for (const track of project.tracks) {
    const region = track.regions.find((r) => r.id === regionId);
    if (region) return { track, region };
  }
  return null;
}

/** A region covering a bar, on a track, at a tick (Logic: click with the pencil). */
export function createRegionAt(trackId: string, tick: number, bars = 1): Region | null {
  const p = store.get().project;
  if (!p) return null;
  const m = meterAt(p.meter, tick);
  const bar = ticksPerBar(m);
  const start = Math.floor(tick / bar) * bar;
  const region = newRegion(start, bar * bars, '');
  apply([{ op: 'addRegion', track: trackId, region }], 'New Region');
  store.set({ selectedRegions: [region.id], selectedTrack: trackId });
  return region;
}

export function deleteSelection(): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  if (s.selectedNotes.length) {
    deleteNotes(s.selectedNotes);
    return;
  }
  const ops: Op[] = [];
  for (const id of s.selectedRegions) {
    const found = findRegion(p, id);
    if (found) ops.push({ op: 'removeRegion', track: found.track.id, region: id });
  }
  if (ops.length) {
    apply(ops, ops.length > 1 ? 'Delete Regions' : 'Delete Region');
    store.set({ selectedRegions: [] });
  }
}

export function splitAtPlayhead(): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  const at = Math.round(engine.positionTick());
  const ops: Op[] = [];
  const ids = s.selectedRegions.length
    ? s.selectedRegions
    : (p.tracks.find((t) => t.id === s.selectedTrack)?.regions.map((r) => r.id) ?? []);
  for (const id of ids) {
    const found = findRegion(p, id);
    if (!found) continue;
    const { track, region } = found;
    if (at <= region.start || at >= region.start + region.length) continue;
    const cut = at - region.start;
    const left: Region = { ...region, length: cut, notes: region.notes.filter((n) => n.t < cut) };
    const right: Region = {
      ...region,
      id: newId('rgn'),
      start: at,
      length: region.length - cut,
      notes: region.notes.filter((n) => n.t >= cut).map((n) => ({ ...n, t: n.t - cut })),
      cc: Object.fromEntries(
        Object.entries(region.cc).map(([k, v]) => [
          k,
          v.filter((x) => x[0] >= cut).map(([t, y]): [number, number] => [t - cut, y]),
        ]),
      ),
    };
    left.cc = Object.fromEntries(Object.entries(region.cc).map(([k, v]) => [k, v.filter((x) => x[0] < cut)]));
    if (region.audio) {
      // the right half plays on from where the cut fell in the recording
      const a = region.audio;
      left.audio = { ...a, fadeOut: 0 };
      right.audio = { ...a, fadeIn: 0, offset: a.offset + secondsBetween(p, region.start, at) / a.stretch };
    }
    ops.push(
      { op: 'removeRegion', track: track.id, region: region.id },
      { op: 'addRegion', track: track.id, region: left },
      { op: 'addRegion', track: track.id, region: right },
    );
  }
  if (ops.length) apply(ops, 'Split');
}

export function repeatRegions(): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  const ops: Op[] = [];
  const newIds: string[] = [];
  for (const id of s.selectedRegions) {
    const found = findRegion(p, id);
    if (!found) continue;
    const copy = {
      ...structuredClone(found.region),
      id: newId('rgn'),
      start: found.region.start + found.region.length,
    };
    newIds.push(copy.id);
    ops.push({ op: 'addRegion', track: found.track.id, region: copy });
  }
  if (ops.length) {
    apply(ops, 'Repeat');
    store.set({ selectedRegions: newIds });
  }
}

// ---- notes ----

/** Where a note lives: its track and region, found by object identity. */
export function locateNote(project: Project, note: Note): { track: Track; region: Region } | null {
  for (const track of project.tracks)
    for (const region of track.regions) if (region.notes.includes(note)) return { track, region };
  return null;
}

export function deleteNotes(notes: readonly Note[]): void {
  const p = store.get().project;
  if (!p) return;
  const doomed = new Set(notes);
  const ops: Op[] = [];
  for (const track of p.tracks) {
    for (const region of track.regions) {
      if (!region.notes.some((n) => doomed.has(n))) continue;
      ops.push({
        op: 'setNotes',
        track: track.id,
        region: region.id,
        notes: region.notes.filter((n) => !doomed.has(n)),
      });
    }
  }
  if (ops.length) {
    apply(ops, notes.length > 1 ? 'Delete Notes' : 'Delete Note');
    store.set({ selectedNotes: [] });
  }
}

/** Replace some notes with changed copies (moved, stretched, re-velocitied), keeping them selected. */
export function replaceNotes(changes: Map<Note, Note>, label: string, keepSelected = true): void {
  const p = store.get().project;
  if (!p || !changes.size) return;
  const ops: Op[] = [];
  for (const track of p.tracks) {
    for (const region of track.regions) {
      if (!region.notes.some((n) => changes.has(n))) continue;
      ops.push({
        op: 'setNotes',
        track: track.id,
        region: region.id,
        notes: region.notes.map((n) => changes.get(n) ?? n),
      });
    }
  }
  if (apply(ops, label) && keepSelected) store.set({ selectedNotes: [...changes.values()] });
}

/** Collect quantized note replacements in a single O(N) pass over the project's regions. */
export function collectQuantizeChanges(
  p: Project,
  selectedNotes: readonly Note[],
  selectedRegions: readonly string[],
  selectedTrack: string | null,
  grid: number,
): Map<Note, Note> {
  const changes = new Map<Note, Note>();
  if (selectedNotes.length) {
    const wanted = new Set(selectedNotes);
    for (const track of p.tracks) {
      for (const region of track.regions) {
        for (const n of region.notes) {
          if (!wanted.has(n)) continue;
          const abs = region.start + n.t;
          changes.set(n, { ...n, t: quantize(abs, grid) - region.start });
        }
      }
    }
    return changes;
  }
  if (selectedRegions.length) {
    const wantedRegions = new Set(selectedRegions);
    for (const track of p.tracks) {
      for (const region of track.regions) {
        if (!wantedRegions.has(region.id)) continue;
        for (const n of region.notes) {
          const abs = region.start + n.t;
          changes.set(n, { ...n, t: quantize(abs, grid) - region.start });
        }
      }
    }
    return changes;
  }
  const track = p.tracks.find((t) => t.id === selectedTrack);
  if (track) {
    for (const region of track.regions) {
      for (const n of region.notes) {
        const abs = region.start + n.t;
        changes.set(n, { ...n, t: quantize(abs, grid) - region.start });
      }
    }
  }
  return changes;
}

export function quantizeSelection(): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  const grid = DIVISIONS[s.grid] ?? PPQ / 4;
  const changes = collectQuantizeChanges(p, s.selectedNotes, s.selectedRegions, s.selectedTrack, grid);
  replaceNotes(changes, 'Quantize', s.selectedNotes.length > 0);
}

export function transposeSelection(semitones: number): void {
  const notes = store.get().selectedNotes;
  if (!notes.length) return;
  replaceNotes(new Map(notes.map((n) => [n, { ...n, p: Math.max(0, Math.min(127, n.p + semitones)) }])), 'Transpose');
}

export function selectAll(): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  if (s.editor === 'piano' && s.selectedTrack) {
    const t = p.tracks.find((x) => x.id === s.selectedTrack);
    store.set({ selectedNotes: t?.regions.flatMap((r) => r.notes) ?? [] });
  } else {
    store.set({ selectedRegions: p.tracks.flatMap((t) => t.regions.map((r) => r.id)) });
  }
}

// ---- creations ----

/**
 * The creation renders this song itself (its samples, halls and mastering, with the edits made here),
 * through the creation runner on the host; its render comes back as a soloed audio track.
 */
export async function renderInCreation(): Promise<void> {
  const p = store.get().project;
  if (!p?.origin) return;
  await saveNow();
  try {
    const res = await fetch(`/api/projects/${p.id}/render`, { method: 'POST' });
    const body = (await res.json()) as { ok?: boolean; error?: string; already?: boolean; note?: string };
    if (!res.ok) throw new Error(body.error ?? 'The render could not start');
    store.set({ dialog: null, bouncing: `${p.origin.creation} is rendering ${p.title}…` });
    if (body.note) toast(body.note, undefined, 10000);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 10000);
  }
}

/** A creation's render as the host tells it (`GET /api/renders/:id`). */
interface RenderView {
  state: 'waiting' | 'running' | 'done' | 'failed';
  title: string;
  piece: string;
  error: string | null;
}

/**
 * The creation renders this song for the agent (the bar's "Hear it as …"): what to tell it once the
 * render is back on its track, soloed, or failed. A render that can't start throws, with why (the bar
 * shows it, and the button stays). Its progress shows as a render's always does.
 */
export async function renderForAgent(): Promise<string> {
  const p = store.get().project;
  if (!p?.origin) return 'This song didn’t come from a creation, so there’s none to render it';
  await saveNow();
  const res = await fetch(`/api/projects/${p.id}/render`, { method: 'POST' });
  const started = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok || !started.id) throw new Error(started.error ?? 'The render could not start');
  const until = Date.now() + 30 * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => window.setTimeout(r, 2000));
    const job = (await fetch(`/api/renders/${started.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as RenderView | null;
    if (job?.state === 'done')
      return `${job.title} rendered “${p.title}”: it's on the track “${job.title} render” at the top, soloed (unsoloed, the studio's own mix plays)`;
    if (job?.state === 'failed') return `${job.title} couldn’t render ${job.piece}: ${job.error ?? 'it failed'}`;
  }
  return `${p.origin.creation} is still rendering after 30 minutes: its render will come back as a soloed track`;
}

/**
 * Send the song to the creation it came from: whether it went, and what to say of it (null when the
 * song has no creation). `quiet` when the bar asked: the agent's reply says how it went, so no toast
 * says it as well.
 */
export async function sendToCreation(quiet = false): Promise<{ ok: boolean; text: string } | null> {
  const p = store.get().project;
  if (!p?.origin) return null;
  await saveNow();
  try {
    const r = await api.send(p.id);
    const sent = r.edited.length
      ? `Sent to ${p.origin.creation}: ${r.edited.length} edited track${r.edited.length === 1 ? '' : 's'} (${r.path})`
      : `Sent to ${p.origin.creation} (${r.path})`;
    const text = r.note ? `${sent}. ${r.note}` : sent;
    // what its pinned packs did: a pack it can't play yet is worth reading
    const cant = r.packs?.missing.some((m) => m.why !== 'imported') ?? false;
    if (!quiet) toast(text, cant ? 'error' : undefined, r.note ? 12000 : undefined);
    return { ok: true, text };
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    if (!quiet) toast(text, 'error', 8000);
    return { ok: false, text };
  }
}

export async function openPiece(creation: string, piece: string): Promise<void> {
  try {
    load(await api.openPiece(creation, piece));
    store.set({ dialog: null });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 8000);
  }
}

// ---- bouncing ----

/**
 * Render the song (or the cycle, when it's on) to a WAV file, keep a copy with the song on the host,
 * and download it on this device when asked.
 */
export async function bounceSong(
  download = true,
): Promise<{ file: string; url: string; path: string; seconds: number } | null> {
  const p = store.get().project;
  if (!p || store.get().bouncing) return null;
  const range = bounceRange(p, projectEnd(p));
  const name = p.cycle.on ? `${p.title} (cycle)` : p.title;
  store.set({ bouncing: 'Starting…' });
  try {
    const { wav, seconds } = await bounce(p, {
      ...range,
      tail: 3,
      onProgress: (text) => store.set({ bouncing: text }),
    });
    store.set({ bouncing: 'Saving…' });
    const res = await fetch(`/api/projects/${p.id}/bounces?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
    });
    const saved = res.ok ? ((await res.json()) as { file: string; url: string; path: string }) : null;
    if (download) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(wav);
      a.download = `${name}.wav`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
    const m = Math.floor(seconds / 60);
    toast(
      `Bounced ${m}:${String(Math.round(seconds % 60)).padStart(2, '0')} of “${name}” (24-bit WAV${saved ? ', kept with the song' : ''})`,
    );
    return saved ? { ...saved, seconds } : null;
  } catch (err) {
    toast(`The bounce failed: ${err instanceof Error ? err.message : String(err)}`, 'error', 8000);
    return null;
  } finally {
    store.set({ bouncing: null });
  }
}

/** How long the song runs, in ticks, plus a few empty bars to write into. */
export function songLength(project: Project): number {
  const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
  return projectEnd(project) + ticksPerBar(m) * 8;
}
