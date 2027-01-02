/**
 * The field the bar and the page share: what's typed finds the studio's commands, tracks and markers
 * (the list under it in the bar, over it in the page), and with the agent on it takes requests too
 * ("Ask the agent"), with files dropped or pasted on it (each a small chip), or spoken into its mic: the
 * words come back where the caret was, each melody sung in it a chip to hear (app/voice.ts). Up and Down
 * choose a row, Enter runs it, Escape closes; Backspace in an empty field takes the last file off.
 *
 * In the bar it's one line; in the page it grows with what's typed, to six lines, and Shift Enter
 * starts a new one.
 */
import {
  ArrowUp,
  AudioLines,
  FileMusic,
  FileText,
  Image as ImageIcon,
  Mic,
  Music,
  Paperclip,
  Play,
  Square,
  X,
} from 'lucide-react';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ensureAudio, openProject, openTurn, playheadTick, stop } from '../app/actions.ts';
import {
  agent,
  agentCommands,
  ask,
  askScan,
  conversation,
  type Exchange,
  exchange,
  isLive,
  isOn,
  loadThread,
  newConversation,
  requestContext,
  serverNow,
  showChooser,
  songRequests,
  takeLostRequests,
  useAgent,
} from '../app/agent.ts';
import { type MadePanel, madePanels, panelCommands } from '../app/agent-panels.ts';
import { api } from '../app/api.ts';
import { type AttachmentKind, classify, MAX_FILES, MAX_RECORDING_MS, type Ready, ready } from '../app/attach.ts';
import { ACTIONS, barStateOf } from '../app/bar-actions.ts';
import { barRows, type Command, type Extra } from '../app/commands.ts';
import { arrowsChooseRows, shownLines } from '../app/fields.ts';
import { keepTyped, lostNote, typedOn, wordsBack } from '../app/kept-words.ts';
import { isPhone, isTouch, useLayout } from '../app/layout.ts';
import { closeBar, store, useApp } from '../app/store.ts';
import {
  onTerminalAsk,
  type Recording,
  recordVoice,
  splitVoice,
  type Take,
  type TerminalAsk,
  takeSlice,
  terminalAskNow,
} from '../app/voice.ts';
import { clock, lengthOf, melodyChipName, withoutMelody, withoutWords, withWords } from '../app/voice-text.ts';
import { closeMenu } from './menu.tsx';
import { saidDay } from './said-at.ts';
import { Slash } from './slash.tsx';

/**
 * A file waiting to go with the next request: being made ready (a picture drawn again, a recording
 * measured), or on the host already (a voice request's take and melodies: its attachment's id).
 */
interface Chip {
  key: number;
  name: string;
  kind: AttachmentKind;
  ready: Promise<Ready | string>;
  /** A voice request's melody: its number in the words (`[melody k]`), and its stretch of the take to hear. */
  melody?: number;
  hear?: Blob;
}

/**
 * The mic, while it's in use: recording (its level known or not; `terminal`: for the terminal, which asked
 * for at most that many seconds, 0 for two minutes), or the take being split on the host.
 */
export type VoiceState =
  | { phase: 'recording'; started: number; metered: boolean; terminal?: number }
  | { phase: 'splitting'; stage: string }
  | null;

/**
 * A take heard poorly, being looked over: what the host said of it, and what it put in the field (its
 * chips, its words and where they went), for Record again to take back out.
 */
interface Retake {
  words: string;
  keys: number[];
  said: string;
  melodies: number[];
  at: number;
}

const CHIP_ICON: Record<AttachmentKind, typeof ImageIcon> = {
  image: ImageIcon,
  audio: AudioLines,
  midi: Music,
  score: FileMusic,
  text: FileText,
};

let chipKey = 0;

/**
 * A song the New song sheet has just made to start by voice (`from`: the song open before it): the mic
 * records as soon as the field opens on it. Thrown away before anything was done in it (×, nothing to
 * undo), the studio goes back to the song it came from and the empty song goes.
 */
let speakNext: { song: string; from: string | null } | null = null;
let voiceStart: { song: string; from: string | null } | null = null;
export function speakOnOpen(song: string, from: string | null): void {
  speakNext = { song, from };
}

/** A voice start thrown away: back to the song before it, the new one deleted, if nothing was done in it. */
function abandonStart(): void {
  const s = voiceStart;
  voiceStart = null;
  const app = store.get();
  if (!s?.from || app.project?.id !== s.song || app.undo.length) return;
  const from = s.from;
  closeBar();
  void openProject(from)
    .then(() => (store.get().project?.id === from ? api.remove(s.song) : undefined))
    .catch(() => undefined);
}

/**
 * What's typed and the files going with it, on the song they were typed on. They stay as the bar
 * changes form (the window crossing between a desktop's layout and a tablet's swaps the bar for the
 * page). With the agent on they stay as it closes too: a request is often left half typed to look
 * something up in the studio (a track's name), and it's there to carry on with when the bar opens
 * again. What ends them is sending the request, running a command, or emptying the field. The words
 * are kept on the device as well (app/kept-words.ts), so a page the browser reloads by itself has them
 * back. With the agent off the field only searches, and starts empty each time, as it always did.
 */
const NOTHING: { song: string | null; query: string; chips: Chip[] } = { song: null, query: '', chips: [] };
let draft = NOTHING;

/** The song's own draft, if the field has one to open with. */
const draftFor = (song: string | null) => (store.get().bar && draft.song === song ? draft : NOTHING);

/** What the field opens with: what it held, else what was left typed on the song (a reload, another day). */
function openingWords(): string {
  if (!store.get().bar) return '';
  const song = store.get().project?.id ?? null;
  const held = draftFor(song).query;
  if (held) return held;
  return song && isOn(agent.get()) ? typedOn(song) : '';
}

/** How many lines a field's words take as it shows them (a one-line input, one). */
function linesOf(el: HTMLInputElement | HTMLTextAreaElement): number {
  if (!(el instanceof HTMLTextAreaElement)) return 1;
  const s = getComputedStyle(el);
  const padding = Number.parseFloat(s.paddingTop) + Number.parseFloat(s.paddingBottom);
  return shownLines(el.scrollHeight, padding || 0, Number.parseFloat(s.lineHeight));
}

/** Where the field is: the bar's one line, or the page's field that grows. */
export type FieldMode = 'bar' | 'page';

/** The field's state and what it does, for the field, the list and what holds them. */
export interface CommandFieldState {
  mode: FieldMode;
  /** The agent is on for this device. */
  on: boolean;
  project: string | null;
  /** The song's last exchange (the bar shows it under the field). */
  ex: Exchange | null;
  /** Something is typed. */
  typed: boolean;
  /** The exchange stands in for the list (nothing typed). */
  talking: boolean;
  /** A request runs on the song. */
  busy: boolean;
  query: string;
  setQuery: (q: string) => void;
  chips: Chip[];
  /** Files picked to go with the next request (the field's own button, on a touch screen). */
  attach: (files: File[]) => void;
  takeOff: (key: number) => void;
  /** The mic: offered with the agent on and a song open. */
  mic: boolean;
  voice: VoiceState;
  startVoice: () => void;
  stopVoice: () => void;
  cancelVoice: () => void;
  /** Hears each block's level while it records (the strip's meter). */
  meter: RefObject<((peak: number) => void) | null>;
  /**
   * What was heard poorly in the take just split (said over the field, with Record again and Send anyway),
   * or null: it was heard clearly, or it's been sent, recorded again, or taken off.
   */
  retake: string | null;
  /** The take's words and files taken back out, and the mic recording again where they were. */
  recordAgain: () => void;
  /** The request sent as it is (Enter does the same); null when there's nothing to send. */
  sendAnyway: (() => void) | null;
  /** A file turned away, said under the field (no toast). */
  note: string;
  dropping: boolean;
  rows: Command[];
  /** The chosen row. */
  at: number;
  setActive: (i: number) => void;
  run: (c: Command) => void;
  onKey: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onPaste: (e: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onDrop: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  placeholder: string;
  field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  list: RefObject<HTMLDivElement | null>;
  id: string;
}

/**
 * What the bar held: what's typed and the row chosen, the files going with the next request, the rows
 * found, and the keys. As it opens, a menu left open closes, the field takes the keys (on a touch
 * screen the page leaves them when there's a conversation to read, so no keyboard comes up over it),
 * a reply that came while it was closed has been seen, and the song's conversation is read afresh; as
 * it closes, the keyboard goes back to where it was.
 */
export function useCommandField({
  mode,
  openPanel,
}: {
  mode: FieldMode;
  /** Opens the turn a panel is in, at it (the page: a bar has no conversation to open it in). */
  openPanel?: (p: MadePanel) => void;
}): CommandFieldState {
  const app = useApp((s) => s);
  const a = useAgent((x) => x);
  const layout = useLayout();
  const phone = isPhone(layout);
  const [query, setQueryState] = useState(openingWords);
  const [active, setActive] = useState(0);
  const [chips, setChips] = useState<Chip[]>(() => draftFor(store.get().project?.id ?? null).chips);
  const [note, setNote] = useState('');
  const [dropping, setDropping] = useState(false);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  // the field is showing (what's read for it after it's gone isn't given to it)
  const shows = useRef(false);
  // the song whose typed words are kept on the device (null: none are)
  const keptFor = useRef<string | null>(null);
  const playhead = playheadTick();
  const state = barStateOf(app, playhead, phone);
  const project = app.project?.id ?? null;
  const on = isOn(a);
  const ex = exchange(a, project);
  const typed = query.trim() !== '';
  // with nothing typed, the song's last exchange stands in for the list
  const talking = on && ex !== null && !typed;
  const context = () => requestContext(app, playhead, phone);
  const busy = Object.values(a.jobs).some((j) => j.project === project && isLive(j.state));
  const agentRows = agentCommands(
    {
      on,
      project,
      scan: app.scanView?.id ?? null,
      busy,
      // the requests on other songs, whichever device asked: each a row that opens its song at it
      elsewhere: songRequests(a, project),
    },
    {
      scan: (task, scan) => project && void askScan(task, scan, project, context()),
      reset: () => project && void newConversation(project).catch(() => undefined),
      open: (r) => openTurn(r.project, r.job),
      choose: () => project && showChooser(project),
    },
  );
  /** The panels the agent has made on this song, found by their titles and what they hold. */
  const madeRows = () => {
    if (!openPanel || !app.project) return [];
    const now = serverNow();
    return panelCommands(madePanels(conversation(a, project), app.project), (at) => saidDay(at, { now }), openPanel);
  };
  const extra: Extra =
    on && project
      ? {
          suggest: agentRows.suggest,
          // (made only once something's typed: with nothing typed, no panel is offered)
          commands: [...agentRows.commands, ...(typed ? madeRows() : [])],
          ask: (text) => ({
            id: 'ask',
            title: chips.length
              ? `Ask the agent, with ${chips.length === 1 ? 'the file' : `${chips.length} files`}`
              : 'Ask the agent',
            group: 'Agent',
            keys: '↵',
            keepOpen: true,
            run: () => {
              // why it couldn't join the song's queue, when it couldn't, is said under the field, and what
              // was typed and attached is back in it (unless something else has been since)
              const files = chips;
              void ask(
                text,
                project,
                context(),
                files.map((c) => c.ready),
              ).then((why) => {
                if (!why) return;
                setNote(why);
                setQueryState((now) => now || text);
                setChips((now) => (now.length ? now : files));
              });
              setChips([]);
              setNote('');
            },
          }),
        }
      : {};
  // with the exchange showing, only what fits the window open (a scan's tasks) is offered under it
  const rows = talking ? agentRows.suggest : barRows(query, state, ACTIONS, extra);

  /** Files dropped or pasted: each a chip, made ready at once; one HO[LO] doesn't take is said why. */
  const take = (files: File[]) => {
    const room = MAX_FILES - chips.length;
    const added: Chip[] = [];
    let why = files.length > room ? `At most ${MAX_FILES} files go with one request` : '';
    for (const file of files.slice(0, Math.max(0, room))) {
      const c = classify(file);
      if ('error' in c) {
        why = c.error;
        continue;
      }
      const chip: Chip = { key: ++chipKey, name: file.name || 'pasted picture', kind: c.kind, ready: ready(file) };
      // (one that can't be read after all leaves, and says so)
      chip.ready.catch((err: Error) => {
        setChips((all) => all.filter((x) => x.key !== chip.key));
        setNote(err.message);
      });
      added.push(chip);
    }
    if (added.length) setChips((all) => [...all, ...added]);
    setNote(why);
    field.current?.focus({ preventScroll: true });
  };
  const onDrop = (e: DragEvent) => {
    setDropping(false);
    if (!on || !e.dataTransfer.files.length) return;
    e.preventDefault();
    take([...e.dataTransfer.files]);
  };
  const onDragOver = (e: DragEvent) => {
    if (!on || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dropping) setDropping(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget === e.target) setDropping(false);
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (!on || !files.length) return;
    e.preventDefault();
    take(files);
  };
  // ---- the mic: a request spoken, its words put in where the caret was, each melody sung in it a chip ----
  const [voice, setVoice] = useState<VoiceState>(null);
  const [retake, setRetake] = useState<Retake | null>(null);
  const recording = useRef<Recording | null>(null);
  // (each use of the mic its own: one thrown away or given up on is let go when it answers)
  const voiceRun = useRef(0);
  const meter = useRef<((peak: number) => void) | null>(null);
  // where the words go: the caret as the mic was pressed (the field is the strip meanwhile)
  const caretAt = useRef<number | null>(null);
  const placeCaret = useRef<number | null>(null);
  const mic = on && project !== null;

  // the terminal's ask being recorded (`holo voice --record`), and when it stops by itself
  const terminal = useRef<TerminalAsk | null>(null);
  const terminalTimer = useRef(0);
  const letTerminalGo = (error?: string) => {
    window.clearTimeout(terminalTimer.current);
    const ask = terminal.current;
    terminal.current = null;
    ask?.done(null, error);
  };

  const cancelVoice = () => {
    voiceRun.current++;
    recording.current?.cancel();
    recording.current = null;
    setVoice(null);
    letTerminalGo();
    if (voiceStart?.song === project) abandonStart();
  };

  /** The take split on the host: its words put in, its take and melodies files going with the request. */
  const stopVoice = async () => {
    const r = recording.current;
    const ask = terminal.current;
    if (r && ask) {
      // the terminal's: handed back as it is, split there
      recording.current = null;
      terminal.current = null;
      window.clearTimeout(terminalTimer.current);
      setVoice(null);
      try {
        ask.done(await r.stop());
        setNote('The take went to the terminal');
      } catch (err) {
        ask.done(null, (err as Error).message);
        setNote((err as Error).message);
      }
      return;
    }
    if (!r || !project) return;
    recording.current = null;
    const run = voiceRun.current;
    const song = project;
    const mine = () => run === voiceRun.current && shows.current && store.get().project?.id === song;
    setVoice({ phase: 'splitting', stage: 'Sending the recording' });
    let take: Take | null = null;
    try {
      take = await r.stop();
      if (!mine()) return;
      if (take.samples.length < take.rate * 0.5) {
        setVoice(null);
        setNote('Nothing was recorded: hold on to speak a little longer');
        return;
      }
      const recorded = take;
      const split = await splitVoice(recorded, song, (stage) => mine() && setVoice({ phase: 'splitting', stage }));
      if (!mine()) return;
      setVoice(null);
      // (a voice start with its words in: kept, whatever comes of it)
      if (voiceStart?.song === song) voiceStart = null;
      const seconds = recorded.samples.length / recorded.rate;
      const made: Chip[] = [
        {
          key: ++chipKey,
          name: `Recording · ${lengthOf(seconds)}`,
          kind: 'audio',
          ready: Promise.resolve(split.take),
        },
        ...split.melodies.map(
          (m): Chip => ({
            key: ++chipKey,
            name: melodyChipName(m),
            kind: 'audio',
            ready: Promise.resolve(m.attachment),
            melody: m.index,
            hear: takeSlice(recorded, m.start, m.end),
          }),
        ),
      ];
      const room = MAX_FILES - chips.length;
      setChips((all) => [...all, ...made.slice(0, Math.max(0, room))]);
      const at = caretAt.current ?? query.length;
      // heard poorly: said over the field, to send anyway or record again
      const poorly = split.quality?.words;
      setRetake(
        poorly
          ? {
              words: poorly,
              keys: made.map((c) => c.key),
              said: split.text,
              melodies: split.melodies.map((m) => m.index),
              at,
            }
          : null,
      );
      setQueryState((now) => {
        const put = withWords(now, Math.min(at, now.length), split.text);
        placeCaret.current = put.caret;
        return put.text;
      });
      setActive(0);
      setNote(
        made.length > room
          ? `At most ${MAX_FILES} files go with one request: take some off to send the melodies`
          : split.wordsError
            ? `${split.wordsError}. Type the words in.`
            : !split.text.trim()
              ? 'Nothing was heard in the recording'
              : '',
      );
    } catch (err) {
      if (!mine()) return;
      setVoice(null);
      setNote((err as Error).message);
      // (the take isn't lost: it can go with the request as it is)
      if (take?.samples.length) {
        const kept = take;
        const file: Ready = {
          blob: takeSlice(kept, 0.15, kept.samples.length / kept.rate),
          name: 'Voice request.wav',
          type: 'audio/wav',
          kind: 'audio',
          meta: null,
        };
        setChips((all) =>
          all.length < MAX_FILES
            ? [...all, { key: ++chipKey, name: 'Voice request.wav', kind: 'audio', ready: Promise.resolve(file) }]
            : all,
        );
      }
    }
  };
  // (two minutes up: stopped as Stop does)
  const stopNow = useRef(stopVoice);
  stopNow.current = stopVoice;

  /**
   * The mic: a request (the mic pressed; `at`, where its words go when it isn't the caret), or the
   * terminal's take (`ask`, with or without the agent).
   */
  const startVoice = async (ask?: TerminalAsk, at?: number) => {
    if (voice || recording.current) {
      ask?.done(null, 'The studio is recording a request already');
      return;
    }
    if (!ask && !mic) return;
    const s = store.get();
    if (s.recording) {
      ask?.done(null, 'The studio is recording the song: stop it first');
      setNote('Stop the song’s recording first');
      return;
    }
    if (!ask) {
      const el = field.current;
      caretAt.current =
        at ?? (el && document.activeElement === el ? (el.selectionStart ?? query.length) : query.length);
      // (another take: what was said of the last one is done with)
      setRetake(null);
    }
    setNote('');
    // (what's playing would be heard in it)
    if (s.playing) stop();
    const run = ++voiceRun.current;
    try {
      await ensureAudio();
      const r = await recordVoice(
        (peak) => meter.current?.(peak),
        () => void stopNow.current(),
        s.inputDevice || null,
      );
      if (run !== voiceRun.current || !shows.current) {
        r.cancel();
        ask?.done(null, 'The studio’s bar closed');
        return;
      }
      recording.current = r;
      if (ask) {
        terminal.current = ask;
        if (ask.seconds) terminalTimer.current = window.setTimeout(() => void stopNow.current(), ask.seconds * 1000);
      }
      setVoice({
        phase: 'recording',
        started: Date.now(),
        metered: r.metered,
        ...(ask ? { terminal: ask.seconds } : {}),
      });
    } catch (err) {
      ask?.done(null, (err as Error).message);
      if (run === voiceRun.current) setNote((err as Error).message);
    }
  };

  // the terminal asks for a take (holo voice --record): recorded here, as the field opens or while it shows
  const startNow = useRef(startVoice);
  startNow.current = startVoice;
  useEffect(() => {
    const take = () => {
      const ask = terminalAskNow();
      if (ask && terminal.current !== ask) void startNow.current(ask);
    };
    take();
    return onTerminalAsk(take);
  }, []);

  // a song the New song sheet made to start by voice: the mic records as the field opens on it
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the field opens on that song
  useEffect(() => {
    const next = speakNext;
    if (!next || !mic || project !== next.song) return;
    speakNext = null;
    voiceStart = next;
    void startVoice();
  }, [mic, project]);

  // the words put in: the caret after them, the field with the keys
  useLayoutEffect(() => {
    const to = placeCaret.current;
    const el = field.current;
    if (to === null || !el || voice) return;
    placeCaret.current = null;
    el.focus({ preventScroll: true });
    el.setSelectionRange(to, to);
  });

  // gone (closed, or changing form), or another song opened under it: the mic is let go
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the field goes, once
  useEffect(
    () => () => {
      voiceRun.current++;
      recording.current?.cancel();
      recording.current = null;
      letTerminalGo('The studio’s bar closed');
    },
    [],
  );

  const at = Math.max(0, Math.min(active, rows.length - 1));

  const run = (c: Command) => {
    // (a request sent, or a command run: what was said of the take is done with)
    setRetake(null);
    if (!c.keepOpen) {
      // a command that closes the bar was what the words were for: they go with it
      draft = NOTHING;
      if (keptFor.current) keepTyped(keptFor.current, '');
      setChips([]);
      closeBar();
    }
    c.run();
    // (a request sent, or a command run: the field is empty for the next)
    setQueryState('');
    setActive(0);
  };

  /**
   * The song's conversation has been read: a request typed here that never reached the host (the page
   * was reloaded while it was on its way) is back in the field, before what was being typed, and the
   * field says so.
   */
  const giveBack = useCallback(
    (song: string) => {
      // (the field gone meanwhile, or on another song: they wait for the next time it opens on this one)
      if (!shows.current || store.get().project?.id !== song) return;
      const lost = takeLostRequests(song);
      if (!lost?.length) return;
      setQueryState((now) => wordsBack(lost, now, mode === 'bar'));
      setNote(lostNote(lost));
    },
    [mode],
  );

  useEffect(() => {
    // a menu left open would keep the arrow keys; the keyboard comes back to where it was when the bar closes
    closeMenu();
    const was = document.activeElement;
    const song = store.get().project?.id ?? null;
    // (on a touch screen the page has a conversation to read first: no keyboard comes up over it. One
    // not read yet counts as one, unless the agent is off and there's only the search)
    const now = agent.get();
    const read = now.thread?.project === song;
    const toRead = isOn(now) && (!read || conversation(now, song).length > 0);
    if (mode === 'bar' || !isTouch() || !toRead) field.current?.focus({ preventScroll: true });
    // the song's reply that came while it was closed has been seen; its conversation is read afresh
    agent.dispatch({ type: 'seen', project: song });
    shows.current = true;
    if (song) void loadThread(song).then(() => giveBack(song));
    return () => {
      shows.current = false;
      if (was instanceof HTMLElement && was.isConnected) was.focus({ preventScroll: true });
      // closed with the agent off: what was typed goes with it. With it on, the words wait for the bar
      // to open again (still open, the bar is changing form, and they're kept either way)
      if (store.get().bar || keptFor.current) return;
      draft = NOTHING;
    };
  }, [mode, giveBack]);

  // another song opened under it (from the Songs dialog, or a row of the bar's): that song's reply is
  // seen now, and its conversation read
  const shown = useRef(project);
  useEffect(() => {
    if (project === shown.current) return;
    shown.current = project;
    voiceRun.current++;
    recording.current?.cancel();
    recording.current = null;
    setVoice(null);
    setRetake(null);
    agent.dispatch({ type: 'seen', project });
    if (project) void loadThread(project).then(() => giveBack(project));
  }, [project, giveBack]);

  useEffect(() => {
    draft = { song: project, query, chips };
    // on the device too, by song, with the agent on (what's typed goes with the bar to another song)
    const song = on ? project : null;
    const was = keptFor.current;
    if (was && was !== song) keepTyped(was, '');
    keptFor.current = song;
    if (!song) return;
    if (was !== song && !query) {
      // nothing typed as the song's words start being kept (the agent's state came after the bar
      // opened, or another song opened under it): what a reload left typed on it comes back
      const left = typedOn(song);
      if (left) {
        setQueryState(left);
        return;
      }
    }
    keepTyped(song, query);
  }, [query, chips, on, project]);

  // the take's files all taken off: what was said of it goes with them
  useEffect(() => {
    if (retake && !chips.some((c) => retake.keys.includes(c.key))) setRetake(null);
  }, [chips, retake]);

  // the chosen row stays in sight where the list scrolls (a phone on its side, with its keyboard up)
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the chosen row or the rows change, read from the page
  useEffect(() => {
    list.current?.querySelector('.hl')?.scrollIntoView({ block: 'nearest' });
  }, [at, query]);

  const onKey = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // the page's list is over the field, its first row nearest: Up goes on to the next. Its field grows:
    // there the arrows choose rows only while the list shows and the words are on one line, and move the
    // caret otherwise
    const caret = mode === 'page' && !arrowsChooseRows(rows.length, linesOf(e.currentTarget));
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !caret) {
      const next = (e.key === 'ArrowDown') === (mode === 'bar');
      if (rows.length) setActive((at + (next ? 1 : rows.length - 1)) % rows.length);
    } else if (e.key === 'Enter' && !(mode === 'page' && e.shiftKey)) {
      const row = rows[at];
      if (row) run(row);
    } else if (e.key === 'Escape') closeBar();
    // Backspace in an empty field takes the last file off
    else if (e.key === 'Backspace' && !query && chips.length) setChips((all) => all.slice(0, -1));
    // the keyboard stays in the bar's field, unless the exchange under it has a button to reach (the
    // page's conversation, over it, always may have)
    else if (e.key !== 'Tab' || talking || mode === 'page') return;
    e.preventDefault();
    e.stopPropagation();
  };

  const placeholder = !on
    ? layout === 'phone-portrait'
      ? 'Search commands, tracks…'
      : 'Search commands, tracks, markers, sounds'
    : ex
      ? 'Reply…'
      : layout === 'phone-portrait'
        ? 'Ask, or type a command'
        : 'Ask anything, or type a command';

  return {
    mode,
    on,
    project,
    ex,
    typed,
    talking,
    busy,
    query,
    setQuery: (q) => {
      setQueryState(q);
      setActive(0);
    },
    chips,
    attach: take,
    takeOff: (key) => {
      // (a melody's words go with it: its `[melody k]` out of the text)
      const melody = chips.find((x) => x.key === key)?.melody;
      if (melody !== undefined) setQueryState((now) => withoutMelody(now, melody));
      setChips((all) => all.filter((x) => x.key !== key));
    },
    mic,
    voice,
    startVoice: () => void startVoice(),
    stopVoice: () => void stopVoice(),
    cancelVoice,
    meter,
    retake: retake?.words ?? null,
    recordAgain: () => {
      const r = retake;
      if (!r) return;
      setRetake(null);
      setChips((all) => all.filter((c) => !r.keys.includes(c.key)));
      setQueryState((now) => withoutWords(now, r.said, r.melodies));
      setNote('');
      void startVoice(undefined, r.at);
    },
    sendAnyway: (() => {
      const ask = rows.find((c) => c.id === 'ask');
      return ask ? () => run(ask) : null;
    })(),
    note,
    dropping,
    rows,
    at,
    setActive,
    run,
    onKey,
    onPaste,
    onDrop,
    onDragOver,
    onDragLeave,
    placeholder,
    field,
    list,
    id,
  };
}

/** What the page's field has as a box (ui/TalkPage.tsx), beside what every field has. */
export interface FieldBox {
  /** What the conversation runs with (ui/AgentRuns.tsx). */
  picker: ReactNode;
  /** Stops the request at work on the song; null: none works. */
  stop: (() => void) | null;
}

/**
 * The field: the slash, then what's typed, with the files going with the request in a row of their own
 * over the words (lined up with them, wrapping as they need). In the bar one line; in the page
 * (`multiline`), it grows with the words to six lines and then scrolls.
 *
 * With the agent on, a button at its end picks files to go with the request, on every screen: a touch
 * screen can drop nothing on the field and paste little, and a computer may have only a keyboard or a
 * trackpad to hand. It opens the device's own chooser (a phone's offers its photos, its camera and its
 * files); what HO[LO] doesn't take is said under the field, as for a file dropped.
 *
 * With the agent on, the mic at its very end records a request (VoiceStrip, in the field's place while it
 * does); a melody sung in it comes back as a chip with a button to hear it.
 */
export function CommandField({
  f,
  multiline = false,
  listed = f.rows.length > 0,
  box: boxed = null,
  onFocus,
  onBlur,
}: {
  f: CommandFieldState;
  multiline?: boolean;
  /** The rows found are shown in a list. */
  listed?: boolean;
  /** The page's field as a box of its own, with its buttons in a row under the words; null: the plain field. */
  box?: FieldBox | null;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const box = f.field as RefObject<HTMLTextAreaElement | null>;
  const picker = useRef<HTMLInputElement>(null);
  const picks = f.on && f.project !== null;
  const hear = useHearing();
  // the page's field is as tall as its words, to its most (six lines, or three on a phone on its side
  // with its keyboard up: the style's max-height)
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again as the words change, and as files come and go (they change its room and its padding)
  useLayoutEffect(() => {
    const el = box.current;
    if (!multiline || !el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // (and again once laid out: put back after the mic's strip, beside new chips, Firefox first measures it
    // before it has its width there, one line short)
    const frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [multiline, f.query, f.chips.length]);
  const common = {
    role: 'combobox',
    'aria-label': f.on ? 'Ask, or search commands' : 'Search commands',
    'aria-expanded': listed,
    'aria-controls': `${f.id}-list`,
    'aria-activedescendant': listed ? `${f.id}-${f.at}` : undefined,
    'aria-autocomplete': 'list',
    // a phone held upright has room for the start of it beside the selection's words
    placeholder: f.placeholder,
    autoComplete: 'off',
    // with the agent on, what's typed is mostly a request: the keyboard corrects and capitalises
    // it as it does a message, and its key says Send. A command is still found by its first
    // letters (a correction only comes at a word's end, and case doesn't count)
    autoCorrect: f.on ? 'on' : 'off',
    autoCapitalize: f.on ? 'sentences' : 'off',
    spellCheck: f.on,
    enterKeyHint: f.on ? 'send' : undefined,
    value: f.query,
    onKeyDown: f.onKey,
    onPaste: f.onPaste,
    onFocus,
    onBlur,
  } as const;
  if (f.voice)
    return (
      <div className={`field voice${boxed ? ' boxed' : ''}`}>
        {!boxed && <Slash />}
        <VoiceStrip f={f} />
      </div>
    );
  const buttons = (
    <>
      {picks && (
        <>
          {/* (any kind may be picked: a phone greys out what a list of kinds doesn't know, a MusicXML
              file among them, and what HO[LO] doesn't take is said under the field) */}
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              // (the same file can be picked again after it's taken off)
              e.target.value = '';
              if (files.length) f.attach(files);
            }}
          />
          <button
            type="button"
            className="att-add"
            title="Attach a file"
            aria-label="Attach a file"
            onClick={() => picker.current?.click()}
          >
            <Paperclip aria-hidden="true" />
          </button>
        </>
      )}
      {boxed?.picker}
      {f.mic && (
        <button
          type="button"
          className={`att-add att-mic${picks ? '' : ' alone'}`}
          title="Speak a request"
          aria-label="Speak a request"
          onClick={f.startVoice}
        >
          <Mic aria-hidden="true" />
        </button>
      )}
    </>
  );
  const askRow = f.rows.find((c) => c.id === 'ask');
  return (
    // (a press on the box's own room goes to its words)
    <div
      className={`field${f.chips.length ? ' has-chips' : ''}${boxed ? ' boxed' : ''}`}
      onClick={
        boxed ? (e) => !(e.target as Element).closest('button, input, textarea') && box.current?.focus() : undefined
      }
    >
      {!boxed && <Slash />}
      {/* the files going with it: a row of their own over the words, which keep their line */}
      {f.chips.length > 0 && (
        <div className="field-chips">
          {f.chips.map((c) => {
            const Icon = CHIP_ICON[c.kind];
            const name = c.name.split(' · ')[0] ?? c.name;
            const playing = hear.playing === c.key;
            return (
              <span key={c.key} className="att" title={c.name}>
                {c.hear ? (
                  <button
                    type="button"
                    className="att-play"
                    aria-label={`${playing ? 'Stop' : 'Hear'} ${name}`}
                    aria-pressed={playing}
                    onClick={() => (c.hear ? hear.toggle(c.key, c.hear) : undefined)}
                  >
                    {playing ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                  </button>
                ) : (
                  <Icon aria-hidden="true" />
                )}
                <span className="att-name">{c.name}</span>
                <button
                  type="button"
                  className="att-x"
                  aria-label={`Take ${name} off`}
                  onClick={() => {
                    if (playing) hear.stop();
                    f.takeOff(c.key);
                  }}
                >
                  <X aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
      )}
      {multiline ? (
        <textarea ref={box} rows={1} {...common} onChange={(e) => f.setQuery(e.target.value)} />
      ) : (
        <input
          ref={f.field as RefObject<HTMLInputElement | null>}
          type="text"
          {...common}
          onChange={(e) => f.setQuery(e.target.value)}
        />
      )}
      {boxed ? (
        // (the words keep the keyboard as a button under them is pressed: a phone's would go, and come back)
        <div className="field-bar" onMouseDown={(e) => (e.target as Element).closest('button') && e.preventDefault()}>
          {buttons}
          {boxed.stop && (
            <button type="button" className="btn icon field-stop" title="Stop" aria-label="Stop" onClick={boxed.stop}>
              <Square aria-hidden="true" />
            </button>
          )}
          {/* (while one works with nothing typed there's only Stop: the picker has the room) */}
          {(!boxed.stop || f.typed) && (
            <button
              type="button"
              className="btn icon primary field-send"
              title={askRow?.title ?? 'Ask the agent'}
              aria-label={askRow?.title ?? 'Ask the agent'}
              disabled={!f.sendAnyway}
              onClick={() => f.sendAnyway?.()}
            >
              <ArrowUp aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        buttons
      )}
    </div>
  );
}

/**
 * What was heard poorly in the take just split, over the field (with the note's other words): "Hard to
 * hear: very quiet and a low rumble. Melody 1: only 5 notes came through." Then the choice:
 * **Record again** (its words and files taken back out, the mic recording where they were) or **Send
 * anyway** (as Enter does). Nothing is held up: the words can be changed and sent as ever.
 */
export function TakeNotice({ f }: { f: CommandFieldState }) {
  if (!f.retake) return null;
  return (
    <div className="bar-note take-note" role="status">
      <span className="take-words">{f.retake}</span>
      <span className="take-acts">
        <button type="button" className="btn small" onClick={f.recordAgain}>
          Record again
        </button>
        {f.sendAnyway && (
          <button type="button" className="btn small" onClick={f.sendAnyway}>
            Send anyway
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * A chip's melody heard: one at a time, from its stretch of the take kept here (nothing fetched), stopped
 * when another is, when it's taken off, or when the field goes.
 */
function useHearing(): { playing: number | null; toggle: (key: number, wav: Blob) => void; stop: () => void } {
  const [playing, setPlaying] = useState<number | null>(null);
  const now = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  const stopIt = useCallback(() => {
    const n = now.current;
    now.current = null;
    if (n) {
      n.audio.pause();
      URL.revokeObjectURL(n.url);
    }
    setPlaying(null);
  }, []);
  useEffect(() => stopIt, [stopIt]);
  const toggle = (key: number, wav: Blob) => {
    const was = playing;
    stopIt();
    if (was === key) return;
    const url = URL.createObjectURL(wav);
    const audio = new Audio(url);
    now.current = { audio, url };
    audio.onended = () => {
      if (now.current?.audio === audio) stopIt();
    };
    setPlaying(key);
    audio.play().catch(() => {
      if (now.current?.audio === audio) stopIt();
    });
  };
  return { playing, toggle, stop: stopIt };
}

/** Its level as the meter shows it: −60 dBFS empty, 0 dBFS full. */
const meterLevel = (peak: number) => Math.max(0, Math.min(1, (20 * Math.log10(Math.max(peak, 1e-6)) + 60) / 60));

/**
 * The mic in use, in the field's place: recording (a red dot, the level as it comes, how long so far of
 * the two minutes it may run, Stop and ×; Escape throws it away), then how far the host has got with it.
 */
function VoiceStrip({ f }: { f: CommandFieldState }) {
  const v = f.voice;
  const [level, setLevel] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const recording = v?.phase === 'recording';
  const meter = f.meter;
  useEffect(() => {
    // (falling back slowly, as a meter's needle does)
    meter.current = (peak) => setLevel((was) => Math.max(meterLevel(peak), was * 0.8));
    return () => {
      meter.current = null;
    };
  }, [meter]);
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [recording]);
  if (!v) return null;
  const x = (
    <button type="button" className="att-x voice-x" aria-label="Throw the recording away" onClick={f.cancelVoice}>
      <X aria-hidden="true" />
    </button>
  );
  if (v.phase === 'splitting')
    return (
      <div className="voice-strip" role="status">
        <span className="voice-stage">{v.stage}…</span>
        {x}
      </div>
    );
  return (
    <fieldset
      className="voice-strip"
      aria-label="Recording a request"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        f.cancelVoice();
      }}
    >
      <span className="voice-dot" aria-hidden="true" />
      {v.metered ? (
        <span className="voice-meter" aria-hidden="true">
          <span className="voice-level" style={{ transform: `scaleX(${level})` }} />
        </span>
      ) : (
        <span className="voice-listening">Listening</span>
      )}
      {v.terminal !== undefined && (
        <span className="voice-for" title="Recorded for the terminal (holo voice --record)">
          <span className="voice-for-long">For the terminal</span>
          <span className="voice-for-short">Terminal</span>
        </span>
      )}
      <span className="voice-time">
        {clock(now - v.started)} / {clock(v.terminal ? v.terminal * 1000 : MAX_RECORDING_MS)}
      </span>
      {/* biome-ignore lint/a11y/noAutofocus: the keys go to Stop, so Enter or Space ends the recording */}
      <button type="button" className="btn primary small voice-stop" autoFocus onClick={f.stopVoice}>
        Stop
      </button>
      {x}
    </fieldset>
  );
}

/** The rows found: under the bar's field; over the page's (`upward`), the first nearest it. */
export function CommandList({ f, upward = false }: { f: CommandFieldState; upward?: boolean }) {
  return (
    <div
      ref={f.list}
      className={`list${upward ? ' upward' : ''}`}
      role="listbox"
      id={`${f.id}-list`}
      aria-label="Commands"
    >
      {f.rows.map((c, i) => (
        <div
          key={c.id}
          id={`${f.id}-${i}`}
          className={`item${i === f.at ? ' hl' : ''}`}
          role="option"
          aria-selected={i === f.at}
          tabIndex={-1}
          // the field keeps the keyboard (and a phone its keyboard) when a row is pressed
          onPointerDown={(e) => e.preventDefault()}
          onPointerMove={() => i !== f.at && f.setActive(i)}
          onClick={() => f.run(c)}
        >
          {c.lamp !== undefined && (
            <i
              className="made-lamp"
              style={c.lamp ? { background: c.lamp, color: c.lamp } : undefined}
              aria-hidden="true"
            />
          )}
          <span className="title">{c.title}</span>
          {c.keys ? <span className="hint keys">{c.keys}</span> : c.note && <span className="hint">{c.note}</span>}
        </div>
      ))}
    </div>
  );
}
