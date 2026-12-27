/** The tracks area: track headers, the ruler with the cycle range, and the regions on a timeline. */

import { copiedWords, type RegionMove, type SoundData, soundPreset, trackPreset } from '@holo/agent/edits';
import {
  type AudioClip,
  automationTargets,
  type Bus,
  DIVISIONS,
  DYNAMICS,
  type FormMark,
  type Instrument,
  meterAt,
  offersPerformance,
  onPerformance,
  PPQ,
  type Project,
  playsDynamics,
  quantize,
  type Region,
  type Stack,
  SYNTH_FAMILIES,
  type Track,
  ticksPerBar,
  tickToBarBeat,
  trackLane,
} from '@holo/session';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Eraser,
  EyeOff,
  Headphones,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Power,
  Snowflake,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  type CSSProperties,
  memo,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  addAudioTrack,
  addTrack,
  apply,
  beginGesture,
  chooseSampleFile,
  createRegionAt,
  deleteSelection,
  deleteTrack,
  dropRow,
  endGesture,
  findRegion,
  foldStack,
  gestureChange,
  importAudio,
  liveTakes,
  locate,
  normalizeRegion,
  quantizeSelection,
  repeatRegions,
  sampleName,
  samplerFromRegion,
  selectTrack,
  setCycle,
  setInstrument,
  setPerformance,
  setTrackActive,
  showNow,
  splitAtPlayhead,
  takeLinkedTick,
  takeSightBack,
  tracksSeenAt,
  updateChannel,
  updateTrack,
} from '../app/actions.ts';
import { MODE_LETTER, MODE_WORDS, setTrackMode, TRACK_MODES, trackMode } from '../app/auto-record.ts';
import { duplicate, duplicateStackOf } from '../app/duplicate.ts';
import {
  FROZEN_INPUT,
  type FreezeLook,
  freezeLook,
  freezeTracks,
  freezeWords,
  stopFreezing,
  unfreezeTracks,
  useFreezeLook,
  usePlaysRender,
} from '../app/freeze-actions.ts';
import { loadHere } from '../app/heavy-songs.ts';
import { pressedIn } from '../app/last-copied.ts';
import { isPhone, isTouch, layoutNow, useLayout } from '../app/layout.ts';
import { openMatch } from '../app/match-recording.ts';
import {
  copySelectedRegions,
  copyTrackRegions,
  dropRegions,
  heldRegions,
  pasteHeldRegions,
} from '../app/region-clipboard.ts';
import { hiddenTracks, type Show } from '../app/shown-tracks.ts';
import {
  addToStack,
  beginLevel,
  endLevel,
  joinStack,
  leaveStacks,
  level,
  makeStack,
  mixStackThroughBus,
  muteStack,
  renameStack,
  resetLevel,
  setStackActive,
  soloStack,
  stackState,
  takeOutOfStack,
  unstack,
} from '../app/stack-actions.ts';
import { type AppState, type CycleFrom, store, toast, useApp } from '../app/store.ts';
import {
  isStackRowId,
  rowId,
  rowNumbers,
  rowsSong,
  STACK_ROW,
  stackMoves,
  stackRow,
  trackRows,
} from '../app/track-rows.ts';
import {
  selectedTracks,
  selectOne,
  selectTrackRange,
  startPicking,
  toggleTrack,
  tracksFor,
} from '../app/track-selection.ts';
import { askName, savePreset, yourPresets } from '../app/your-presets.ts';
import { engine } from '../audio/engine.ts';
import { audioFiles } from '../audio/files.ts';
import { hosted } from '../audio/hosted.ts';
import { library } from '../audio/samples.ts';
import {
  denorm,
  drawLanes,
  formatValue,
  type LanePreview,
  laneGeometry,
  norm,
  pointAt,
  targetOf,
} from './automation.ts';
import { AutoChip, useShown, useTrackMode } from './automation-controls.tsx';
import { barNumberEvery, evenBars, gridLines, type Snap, snapLength, snapMove, snapSpan, snapTick } from './bars.ts';
import { CommentMark, commentLine, openTrackComments } from './Comments.tsx';
import { Fader, formatDb, PanKnob } from './controls.tsx';
import { cycleInk, cycleRgb } from './cycle-colors.ts';
import { alpha, movePlayhead, prepare, roundRect, useFontRedraw, useFrame, useSize } from './frame.ts';
import {
  capture,
  edgeScroll,
  type Gesture,
  type GestureOptions,
  isMenuPress,
  LONG_PRESS_MS,
  MAC,
  Pinch,
  screenDpr,
  useWheel,
} from './gesture.ts';
import { hostWords, installedMenu } from './HostedPlugin.tsx';
import { LANE, LANE_TOUCH, type LaneRows, lanesHeight } from './lanes.ts';
import { type MenuEntry, openMenu, openMenuAt } from './menu.tsx';
import { drawMiniNotes, pitchRange } from './mini-notes.ts';
import { DRAWER, PEEK_SWIPE, pinchAxis as pinchAxisOf, pinchedRow, pulledOut, RAIL, railRow } from './rail.ts';
import { pressToReorder, type ReorderList } from './reorder.ts';
import { drawnCycle, rulerHold } from './ruler.ts';
import { SongLaneHeads, SongLanes } from './SongLanes.tsx';
import { TrackGlyph } from './track-icons.tsx';
import { DOUBLE_TAP_MS, revealBy, TouchPan, Viewport, WHEEL_ZOOM, ZOOM } from './view.ts';
import { drawClipWave, drawFades, fadeTo, trimEnd, trimStart } from './wave.ts';

export const tracksView = new Viewport(store.get().zoom);

/** An instrument under its track's name: its label, and whether it's on the Performance player. */
export const instrumentSub = (i: Instrument): string =>
  `${instrumentLabel(i)}${i.type === 'performance' ? ' · Performance' : ''}`;

export function instrumentLabel(i: Instrument): string {
  if (i.type === 'sampler' || i.type === 'performance') {
    const pack = library.packs.find((p) => p.id === i.pack);
    return pack?.instruments.find((x) => x.name === i.name)?.title ?? i.name;
  }
  if (i.type === 'synth') return i.preset;
  if (i.type === 'glass') return i.line ? 'Glass Line' : 'Glass';
  if (i.type === 'sample') return sampleName(i) ?? 'Sampler';
  // an installed plugin: its name, and where it plays when that isn't here
  if (i.type === 'plugin')
    return hosted.plays(i) ? i.plugin.name : `${i.plugin.name} (${hostWords(i, hosted.snapshot())})`;
  if (i.type === 'plugin-of') {
    const t = store.get().project?.tracks.find((x) => x.id === i.track);
    return `${t && t.instrument.type === 'plugin' ? t.instrument.plugin.name : 'A plugin'}, channel ${i.channel}`;
  }
  return 'No instrument';
}

/** The menu of instruments to put on a track (or a new one). */
/** `own`: a sound of the user's own, taken as they saved it. */
export function instrumentMenu(onPick: (i: Instrument, own?: boolean) => void): MenuEntry[] {
  // the user's own instrument sounds first (kept on the host, in every song)
  const sounds = yourPresets().filter((x) => x.kind === 'sound');
  const entries: MenuEntry[] = sounds.length
    ? [
        { heading: 'Your sounds' },
        ...sounds.map((x) => ({
          label: x.name,
          hint: x.type,
          onSelect: () => onPick(structuredClone((x.data as SoundData).instrument), true),
        })),
        'sep',
      ]
    : [];
  // the installed plugins on this computer (where HO[LO] Engine hosts them)
  // (then the plugin hosts' linked here: played there, heard here live or by its render)
  entries.push(...installedMenu('instrument', (e, on) => onPick(hosted.instrument(e, on))));
  // another track's installed plugin, on a MIDI channel of its own (a multi-timbral plugin's next part)
  const song = store.get().project;
  const owners = (song?.tracks ?? []).filter((t) => t.instrument.type === 'plugin');
  if (song && owners.length) {
    entries.push({ heading: 'Another track’s plugin' });
    for (const o of owners) {
      // (the next channel none of its parts is on yet)
      const taken = new Set([
        o.instrument.type === 'plugin' ? (o.instrument.channel ?? 1) : 1,
        ...song.tracks.flatMap((t) =>
          t.instrument.type === 'plugin-of' && t.instrument.track === o.id ? [t.instrument.channel] : [],
        ),
      ]);
      let channel = 1;
      while (taken.has(channel) && channel < 16) channel++;
      if (taken.has(channel)) continue;
      entries.push({
        label: `${o.name}’s ${o.instrument.type === 'plugin' ? o.instrument.plugin.name : 'plugin'}`,
        hint: `channel ${channel}`,
        onSelect: () => onPick({ type: 'plugin-of', track: o.id, channel }),
      });
    }
  }
  // the Sampler: one of the song's own recordings played from the keys, or a file from this device
  entries.push({ heading: 'Sampler' });
  entries.push({ label: 'An audio file…', hint: 'played from the keys', onSelect: () => chooseSampleFile(onPick) });
  for (const file of store.get().project?.files ?? [])
    entries.push({
      label: file.name.replace(/\.[^.]+$/, ''),
      hint: 'in this song',
      onSelect: () => onPick({ type: 'sample', file: file.id }),
    });
  for (const family of SYNTH_FAMILIES) {
    entries.push({ heading: family.name });
    for (const preset of family.presets)
      entries.push({ label: preset, onSelect: () => onPick({ type: 'synth', preset }) });
  }
  for (const pack of library.packs) {
    // a pack with rooms but no instruments has nothing to put under a heading
    if (pack.instruments.length === 0) continue;
    entries.push({ heading: pack.name });
    for (const inst of pack.instruments) {
      entries.push({
        label: inst.title,
        hint: inst.category,
        onSelect: () => onPick({ type: 'sampler', pack: pack.id, name: inst.name }),
      });
    }
  }
  return entries;
}

export function newTrackMenu(): MenuEntry[] {
  return [
    { heading: 'New track' },
    { label: 'Keys', hint: 'Soft Keys', onSelect: () => addTrack({ type: 'synth', preset: 'Soft Keys' }) },
    {
      label: 'Drums',
      hint: 'Drum Synth (GM pads)',
      onSelect: () => addTrack({ type: 'synth', preset: 'Drum Synth' }, 'Drums'),
    },
    { label: 'Bass', hint: 'Analog Bass', onSelect: () => addTrack({ type: 'synth', preset: 'Analog Bass' }) },
    { label: 'Pad', hint: 'Warm Pad', onSelect: () => addTrack({ type: 'synth', preset: 'Warm Pad' }) },
    'sep',
    { label: 'Choose an instrument…', onSelect: () => store.set({ library: true, mobileTab: 'library' }) },
    'sep',
    { label: 'Audio', hint: 'record a voice or an instrument', onSelect: () => addAudioTrack() },
    { label: 'Import audio file…', hint: 'or drop files on the tracks', onSelect: () => chooseAudioFiles() },
  ];
}

/** Pick audio files from this device, into the song at the playhead. */
export function chooseAudioFiles(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*,.wav,.flac,.mp3,.ogg,.aif,.aiff,.m4a';
  input.multiple = true;
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    const s = store.get();
    const target = s.project?.tracks.find((t) => t.id === s.selectedTrack && t.kind === 'audio');
    if (files.length) void importAudio(files, target?.id);
  };
  input.click();
}

/** "Input 1", "Input 1-2". */
export function inputLabel(track: Track): string {
  const i = track.audioInput ?? { input: 0, channels: 1 };
  return i.channels === 2 ? `Input ${i.input + 1}-${i.input + 2}` : `Input ${i.input + 1}`;
}

/** An audio track's input monitoring on or off: whether its input is heard through it. */
export function toggleMonitor(track: Track): void {
  const input = track.audioInput ?? { input: 0, channels: 1 as const, monitor: false };
  updateTrack(track.id, { audioInput: { ...input, monitor: !input.monitor } }, 'Input Monitoring');
}

export const MONITOR_TITLE =
  'Input monitoring: hear the input through the track, its effects and its pan (wear headphones)';

// ---- track headers ----

/** Which setting a track's automation lane shows (● marks the ones that have automation). */
function LaneSelect({ track }: { track: Track }) {
  const project = useApp((s) => s.project);
  const param = useApp((s) => s.autoParam[track.id] ?? 'volume');
  if (!project) return null;
  // (dynamics only where they move something)
  const targets = automationTargets(project, track.channel).filter(
    (t) => t.param !== DYNAMICS || playsDynamics(track, library.packs) || trackLane(track, DYNAMICS),
  );
  const lane = trackLane(track, param);
  return (
    <div className="hstack lane-select" onPointerDown={(e) => e.stopPropagation()}>
      <select
        className="select"
        value={param}
        aria-label={`Automation shown for ${track.name}`}
        title={
          param === DYNAMICS
            ? 'Dynamics: how hard it’s played. In Touch, Latch or Write, the mod wheel records it as the song plays'
            : undefined
        }
        onChange={(e) => store.set((s) => ({ autoParam: { ...s.autoParam, [track.id]: e.target.value } }))}
      >
        {targets.map((t) => (
          <option key={t.param} value={t.param}>
            {trackLane(track, t.param)?.points.length ? '● ' : ''}
            {t.name}
          </option>
        ))}
      </select>
      <AutoChip track={track} />
      {lane && (
        <button
          type="button"
          className={`chip${lane.mode !== 'off' ? ' on' : ''}`}
          style={lane.mode !== 'off' ? { background: '#ffd166', color: '#1c1505' } : undefined}
          title={
            lane.mode !== 'off'
              ? 'On: this lane plays (click to turn it off)'
              : 'Off: this lane is kept but not played (click to turn it on)'
          }
          aria-label={`${track.name}'s lane on`}
          aria-pressed={lane.mode !== 'off'}
          onClick={() =>
            apply(
              [
                {
                  op: 'setAutomation',
                  target: track.id,
                  param,
                  points: lane.points,
                  // (on again: as the track records, Read where it doesn't)
                  mode: lane.mode !== 'off' ? 'off' : trackMode(project, track),
                },
              ],
              'Automation Mode',
            )
          }
        >
          {lane.mode !== 'off' ? 'On' : 'Off'}
        </button>
      )}
    </div>
  );
}

/** A track's A button on its header, while it records (Touch, Latch, Write): Read needs no reminder. */
function RecordingChip({ track }: { track: Track }) {
  const mode = useTrackMode(track);
  return mode === 'read' ? null : <AutoChip track={track} />;
}

/** Room under the last track, for the New track button: the list scrolls this far past it, and a fitted top keeps it. */
const LIST_TAIL = 60;
/** A track's height under a finger, at least: the header's two lines, as under a mouse. */
const TOUCH_ROW = 56;
/** A row shorter than this has its header on one line (a phone's rows can be pinched to 44). */
const FLAT_ROW = 52;
/** A rail cell this tall has room for its marks under the icon (shorter, they go beside it as dots). */
const RAIL_CELL_TALL = 52;
/** A track's height as drawn: rows are taller under a finger, and a phone's are the rail's (rail.ts). */
const rowHeight = (h: number) => {
  if (isPhone(layoutNow())) return railRow(h);
  return isTouch() ? Math.max(TOUCH_ROW, h) : h;
};

/** The drawer opened or put away (and a track's buttons pulled out of the rail put back with it). */
function setDrawer(open: boolean): void {
  const s = store.get();
  if (s.trackDrawer !== open || s.trackPeek) store.set({ trackDrawer: open, trackPeek: null });
}

/** A finger drawn `dx` to the right from a track's place on the rail: its buttons, then the drawer. */
function pullOut(id: string, dx: number): void {
  const s = store.get();
  const what = pulledOut(dx);
  if (what === 'drawer') setDrawer(true);
  else if (what === 'buttons' && !s.trackDrawer && s.trackPeek !== id) store.set({ trackPeek: id });
}
/** The room the note about the tracks View leaves out takes, under New track. */
const HIDDEN_NOTE = 44;
/** The track list with `tracks` rows in it. */
const listHeight = (tracks: number, row: number) => tracks * row + LIST_TAIL;
/**
 * The track list for a song as it's shown here: a row for each track View doesn't leave out, the
 * room under them, and the note's where some are left out.
 */
const shownListHeight = (song: Project, show: Show, row: number) =>
  listHeight(rowsSong(song, show).tracks.length, row) + (hiddenTracks(song.tracks, show) ? HIDDEN_NOTE : 0);
/** The track list on screen (there's one tracks area at a time), for spareTrackRoom. */
let shownList: HTMLDivElement | null = null;

/** The empty room under the last track, in pixels: 0 or less when the tracks fill the list (or there's none). */
export function spareTrackRoom(): number {
  const s = store.get();
  if (!shownList || !s.project) return 0;
  return shownList.clientHeight - shownListHeight(s.project, showNow(s), rowHeight(s.trackHeight));
}

/**
 * Move up and Move down, for a track's menu (the keyboard's way to reorder, and a finger's without
 * dragging): a place up or down among the tracks shown, as a drag goes. The Mixer's strips stand in
 * the same order, stack tabs and all, side by side: there it's Move left and Move right (`across`).
 */
function moveEntries(id: string, across = false): MenuEntry[] {
  const s = store.get();
  const rows = s.project ? trackRows(s.project, showNow(s)) : [];
  const i = rows.findIndex((r) => rowId(r) === id);
  // (a stack steps over the whole of what's beside it, a track a row at a time: into a stack, or out)
  const { up, down } = isStackRowId(id)
    ? stackMoves(rows, id.slice(STACK_ROW.length))
    : { up: i > 0 ? i - 1 : null, down: i >= 0 && i < rows.length - 1 ? i + 1 : null };
  return [
    {
      label: across ? 'Move left' : 'Move up',
      disabled: up === null,
      onSelect: () => up !== null && dropRow(id, up),
    },
    {
      label: across ? 'Move right' : 'Move down',
      disabled: down === null,
      onSelect: () => down !== null && dropRow(id, down),
    },
  ];
}

/** A track's part in stacks, for its menu: into one the song has, into a new one, or out of its own. */
/**
 * A track's menu, about stacks: for it alone, or, when it's one of several selected, for them all
 * (each choice then leaves the selected track alone selected). "Select more" lets a finger, which has
 * no Ctrl key, select several: the taps after it add tracks or take them out.
 */
function stackEntries(track: Track): MenuEntry[] {
  const s = store.get();
  const stacks = s.project?.stacks ?? [];
  const ids = tracksFor(track.id, s);
  const more: MenuEntry[] = s.picking
    ? []
    : [
        {
          label: 'Select more tracks',
          ...(isTouch() ? {} : { hint: `${MAC ? '⌘' : 'Ctrl'} click` }),
          onSelect: startPicking,
        },
      ];
  if (ids.length > 1) {
    const tracks = (s.project?.tracks ?? []).filter((t) => ids.includes(t.id));
    const from = [...new Set(tracks.map((t) => t.stack).filter(Boolean))];
    const own =
      from.length === 1 && tracks.every((t) => t.stack === from[0]) ? stacks.find((x) => x.id === from[0]) : undefined;
    const then = (act: () => void) => () => {
      act();
      selectOne();
    };
    return [
      { heading: `${ids.length} tracks selected` },
      { label: `New stack with these ${ids.length}`, hint: 'Ctrl Shift D', onSelect: then(() => void makeStack(ids)) },
      ...stacks
        .filter((x) => tracks.some((t) => t.stack !== x.id))
        .map((x): MenuEntry => ({ label: `Add them to “${x.name}”`, onSelect: then(() => joinStack(ids, x.id)) })),
      ...(from.length
        ? [
            {
              label: own ? `Take them out of “${own.name}”` : 'Take them out of their stacks',
              onSelect: then(() => leaveStacks(ids)),
            },
          ]
        : []),
      ...more,
      { label: 'Select just this track', onSelect: () => selectTrack(track.id) },
    ];
  }
  const own = stacks.find((x) => x.id === track.stack);
  if (own)
    return [
      { label: `Take out of “${own.name}”`, onSelect: () => takeOutOfStack(track.id) },
      ...stacks
        .filter((x) => x.id !== own.id)
        .map((x): MenuEntry => ({ label: `Move to “${x.name}”`, onSelect: () => addToStack(track.id, x.id) })),
      ...more,
    ];
  return [
    { label: 'New stack with this track', hint: 'Ctrl Shift D', onSelect: () => void makeStack([track.id]) },
    ...stacks.map((x): MenuEntry => ({ label: `Add to “${x.name}”`, onSelect: () => addToStack(track.id, x.id) })),
    ...more,
  ];
}

/**
 * A track's menu, the same from its header and from its strip in the Mixer: its mute and solo, name,
 * looks, instrument, recording, on/off, freeze, stacks, its place, and deleting it. When it's one of
 * several selected, what's done with them all comes first, then its own, under its name. Where it was
 * opened says how its name is typed over there (`rename`), and whether its place is along strips
 * standing side by side (`across`: the Mixer's, but for a phone's rows).
 */
/** A track saved as a sound of yours (its instrument, effects, room, level and pan), or its instrument alone. */
function saveTrackSound(id: string, kind: 'track' | 'sound'): void {
  const p = store.get().project;
  const track = p?.tracks.find((t) => t.id === id);
  if (!p || !track) return;
  const name = askName(
    kind === 'track' ? 'Save this track as a sound of yours' : 'Save its instrument as a sound of yours',
    track.name,
  );
  if (!name) return;
  try {
    void savePreset(kind === 'track' ? trackPreset(p, track, name) : soundPreset(track.instrument, name));
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/**
 * Paste, while regions are copied: onto this track, at the places they came from and at the playhead
 * (or at `here`, the place on the lane the menu was opened at).
 */
function pasteEntries(track: string, here?: number): MenuEntry[] {
  const c = heldRegions();
  if (!c) return [];
  const what = copiedWords(c);
  const same: MenuEntry = {
    label: 'Paste at the same places',
    hint: what,
    onSelect: () => pasteHeldRegions({ onto: track, at: 'same' }),
  };
  const at: MenuEntry =
    here === undefined
      ? {
          label: 'Paste at the playhead',
          hint: what,
          onSelect: () => pasteHeldRegions({ onto: track, at: 'playhead' }),
        }
      : { label: 'Paste here', hint: what, onSelect: () => pasteHeldRegions({ onto: track, at: here }) };
  return here === undefined ? [same, at] : [at, same];
}

export function openTrackMenu(
  track: Track,
  x: number,
  y: number,
  here: { rename: () => void; across?: boolean },
): void {
  const s = store.get();
  const freeze: FreezeLook = s.project ? freezeLook(s.project, track, s.freezing) : { kind: 'live', refusal: null };
  // (left out on this device: too big to load here, heavy-songs.ts)
  const leftOut = s.leftOut.includes(track.id);
  // (one of several selected: all of them)
  const these = tracksFor(track.id);
  const many = these.length > 1;
  const parts: MenuEntry[] = [
    {
      label: many ? 'Copy their regions' : 'Copy its regions',
      hint: 'to paste on another track',
      disabled: !s.project?.tracks.some((t) => these.includes(t.id) && t.regions.length > 0),
      onSelect: () => copyTrackRegions(these),
    },
    ...pasteEntries(track.id),
  ];
  const own: MenuEntry[] = [
    // (first, where a finger held on a phone's rail finds them: the rail has no buttons of its own)
    {
      label: track.channel.mute ? 'Unmute' : 'Mute',
      hint: 'M',
      disabled: !!track.inactive,
      onSelect: () => updateChannel(track.id, { mute: !track.channel.mute }, 'Mute'),
    },
    {
      label: track.channel.solo ? 'Unsolo' : 'Solo',
      hint: 'S',
      disabled: !!track.inactive,
      onSelect: () => updateChannel(track.id, { solo: !track.channel.solo }, 'Solo'),
    },
    'sep',
    ...(many ? [] : [...parts, 'sep' as const]),
    { label: 'Rename', onSelect: here.rename },
    { label: 'Icon and color…', onSelect: () => store.set({ look: { track: track.id } }) },
    {
      label: 'Comments…',
      hint: commentLine(track.comment, 18) || undefined,
      onSelect: () => openTrackComments(track.id),
    },
    track.kind === 'audio'
      ? { label: 'Import audio file…', onSelect: () => chooseAudioFiles() }
      : {
          label: 'Instrument…',
          onSelect: () =>
            openMenu(
              x,
              y,
              instrumentMenu((i, own) => setInstrument(track.id, i, false, own)),
            ),
        },
    // (where its instrument has one: on every layout, a finger's too)
    ...(track.kind === 'instrument' && offersPerformance(track, library.packs)
      ? [
          {
            label: 'Performance player',
            hint: 'phrases, not notes',
            checked: onPerformance(track),
            onSelect: () => setPerformance(track.id, !onPerformance(track)),
          },
        ]
      : []),
    {
      label: track.armed ? 'Disarm' : 'Arm for recording',
      // (an inactive track records nothing, nor does a frozen one: it plays its render)
      disabled: !!track.inactive || freeze.kind === 'fresh',
      onSelect: () => updateTrack(track.id, { armed: !track.armed }, 'Arm'),
    },
    {
      label: 'Automation…',
      hint: s.project ? MODE_LETTER[trackMode(s.project, track)] : undefined,
      disabled: !!track.inactive,
      onSelect: () => {
        const mode = s.project ? trackMode(s.project, track) : 'read';
        openMenu(
          x,
          y,
          TRACK_MODES.map((m) => ({
            label: MODE_WORDS[m].split(':')[0] as string,
            hint: MODE_LETTER[m],
            checked: m === mode,
            onSelect: () => setTrackMode(track.id, m, apply),
          })),
        );
      },
    },
    {
      label: track.inactive ? 'Make active' : 'Make inactive',
      onSelect: () => setTrackActive(track.id, !!track.inactive),
    },
    ...freezeEntries(track, freeze),
    ...(leftOut
      ? [{ label: 'Load on this device', hint: 'left out: too big', onSelect: () => loadHere(track.id) }]
      : []),
  ];
  const stacking = stackEntries(track);
  const savable = track.kind === 'instrument' && track.instrument.type !== 'sample' && track.instrument.type !== 'none';
  const rest: MenuEntry[] = [
    ...(savable && !many
      ? [
          {
            label: 'Save as a sound…',
            hint: 'with its effects and room',
            onSelect: () => saveTrackSound(track.id, 'track'),
          },
          { label: 'Save its instrument as a sound…', onSelect: () => saveTrackSound(track.id, 'sound') },
          'sep' as const,
        ]
      : []),
    {
      // (each copy under its own)
      label: many ? `Duplicate ${these.length} tracks` : 'Duplicate',
      hint: 'Ctrl D',
      onSelect: () => duplicate(these, true),
    },
    {
      label: many ? 'Duplicate without their parts' : 'Duplicate without its parts',
      hint: 'the sound, empty lanes',
      onSelect: () => duplicate(these, false),
    },
    'sep',
    ...moveEntries(track.id, here.across),
    'sep',
    { label: 'Delete track', onSelect: () => deleteTrack(track.id) },
  ];
  // one of several selected: what's done with them all comes first, then this track's own, under its name
  openMenu(
    x,
    y,
    many
      ? [...stacking, 'sep', ...parts, 'sep', { heading: track.name }, ...own, 'sep', ...rest]
      : [...own, 'sep', ...stacking, 'sep', ...rest],
  );
}

/**
 * A stack's menu, the same from its header and from its tab in the Mixer: M and S for its tracks
 * together (a phone's rail has no room for its buttons), open or close it, its name, colour and
 * level, its bus, its tracks on or off, frozen or not, its place, and unstacking it. Read from the
 * song as it is when it opens. Where it was opened says how its name is typed over there (`rename`),
 * and whether its place is along strips standing side by side (`across`: the Mixer's, but for a
 * phone's rows).
 */
export function openStackMenu(
  given: Stack,
  x: number,
  y: number,
  here: { rename: () => void; across?: boolean },
): void {
  const s = store.get();
  const p = s.project;
  if (!p) return;
  const stack = p.stacks?.find((x) => x.id === given.id) ?? given;
  const { mute, solo, inactive } = stackState(p, stack);
  const bus = stack.bus ? (p.buses.find((b) => b.id === stack.bus) ?? null) : null;
  const open = !s.foldedStacks.includes(stack.id);
  const frozenIn = p.tracks.filter((t) => t.stack === stack.id && t.frozen).map((t) => t.id);
  openMenu(x, y, [
    { heading: stack.name },
    {
      label: mute ? 'Unmute' : 'Mute',
      hint: bus ? `its bus, ${bus.name}` : 'its tracks',
      disabled: inactive,
      onSelect: () => muteStack(stack.id),
    },
    {
      label: solo ? 'Unsolo' : 'Solo',
      hint: 'its tracks',
      disabled: inactive,
      onSelect: () => soloStack(stack.id),
    },
    'sep',
    { label: open ? 'Close' : 'Open', onSelect: () => foldStack(stack.id, open) },
    { label: 'Rename', onSelect: here.rename },
    { label: 'Color…', hint: 'its tracks follow', onSelect: () => store.set({ look: { stack: stack.id } }) },
    // (its level, the Mixer's fader on its tab: a folder's is its header's here too)
    ...(stack.volume
      ? [
          {
            label: 'Reset level',
            hint: `${formatDb(stack.volume)} on its tracks`,
            onSelect: () => resetLevel(stack.id),
          },
        ]
      : []),
    'sep',
    bus
      ? { label: 'Stop mixing through its bus', onSelect: () => mixStackThroughBus(stack.id, false) }
      : { label: 'Mix through a bus', onSelect: () => mixStackThroughBus(stack.id, true) },
    {
      label: inactive ? 'Make its tracks active' : 'Make its tracks inactive',
      onSelect: () => setStackActive(stack.id, inactive),
    },
    {
      label: 'Freeze its tracks',
      hint: 'rendered on the host',
      disabled: inactive,
      onSelect: () => void freezeTracks({ stack: stack.id }),
    },
    ...(frozenIn.length
      ? [{ label: 'Unfreeze its tracks', onSelect: () => unfreezeTracks(frozenIn, 'Unfreeze stack') }]
      : []),
    'sep',
    { label: 'Duplicate stack', hint: bus ? 'with its bus' : undefined, onSelect: () => duplicateStackOf(stack.id) },
    {
      label: 'Duplicate stack without its parts',
      hint: 'the sound, empty lanes',
      onSelect: () => duplicateStackOf(stack.id, false),
    },
    'sep',
    ...moveEntries(`${STACK_ROW}${stack.id}`, here.across),
    'sep',
    { label: 'Unstack', hint: 'the tracks stay', onSelect: () => unstack(stack.id) },
  ]);
}

interface TrackRowProps {
  track: Track;
  top: number;
  height: number;
  selected: boolean;
  /** A phone's header as a cell of the rail, or a row of the drawer pulled out over the lanes. */
  fold: 'rail' | 'drawer' | null;
  /** How far the list can scroll (a finger dragging a header scrolls it). */
  maxScrollY: number;
  /** Its place among the song's tracks, from 1 (View › Track numbers shows it before the name). */
  number: number;
  /** The colour of the stack it's in (its rows are set in a little, down a line of that colour). */
  stackColor?: string;
}

const TrackRow = memo(function TrackRow({
  track,
  top,
  height,
  selected,
  fold,
  maxScrollY,
  number,
  stackColor,
}: TrackRowProps) {
  const place = { top, height, ...(stackColor ? { '--stack': stackColor } : {}) } as CSSProperties;
  const [renaming, setRenaming] = useState(false);
  const automationView = useApp((s) => s.automationView);
  const show = useApp((s) => s.show);
  const freeze = useFreezeLook(track);
  // (left out on this device: too big to load here, heavy-songs.ts)
  const leftOut = useApp((s) => s.leftOut.includes(track.id));
  // (two lines need 44 px and a little air: shorter, the row is one line, without what the track plays)
  const compact = height < FLAT_ROW;
  const menu = (x: number, y: number) => openTrackMenu(track, x, y, { rename: () => setRenaming(true) });
  // a mouse selects on the press and drags the track to a new place; a finger scrolls the list,
  // selects on a tap, and when held opens the menu and can then drag the track
  const fingerDown = useRef(false);
  const onDown = (e: ReactPointerEvent<HTMLElement>) => {
    const row = e.currentTarget;
    const list: ReorderList = {
      item: row,
      items: () => [...(row.parentElement?.querySelectorAll<HTMLElement>(':scope > .track-row') ?? [])],
      axis: 'y',
      box: row.closest<HTMLElement>('.track-list') ?? row,
      scroll: { get: () => tracksView.y, by: (d) => tracksView.scrollBy(0, d, maxScrollY) },
      onDrop: (index) => dropRow(track.id, index),
      // held over a closed stack's header, it goes in (with the tracks selected with it)
      onto: {
        accepts: (el) => !!el.dataset.closedStack && el.dataset.closedStack !== track.stack,
        drop: (el) => {
          joinStack(tracksFor(track.id), el.dataset.closedStack as string);
          selectOne();
        },
      },
    };
    if (e.pointerType !== 'touch') {
      // the name being typed, or the automation lane's picker, keep their own presses
      const field = e.target instanceof Element && e.target.closest('input, select, textarea, button');
      const menuPress = isMenuPress(e) || e.button !== 0;
      if (!menuPress && !field && (e.shiftKey || (MAC ? e.metaKey : e.ctrlKey) || store.get().picking)) {
        // into the selection or out of it (Ctrl, or ⌘ on a Mac; or "Select more" on), or a run of them (Shift)
        if (e.shiftKey) selectTrackRange(track.id);
        else toggleTrack(track.id);
        return;
      }
      // (a right-click on one of several selected keeps them: its menu is for them all)
      if (!(menuPress && selectedTracks().includes(track.id))) selectTrack(track.id);
      if (!menuPress && !field) pressToReorder(e, list);
      return;
    }
    fingerDown.current = true;
    // a finger that catches the list coasting from a flick stops it, and isn't a tap
    const caught = tracksView.stopFling();
    const pan = new TouchPan(tracksView, 'y', () => maxScrollY, e);
    // on a phone's rail, a finger drawn to the right pulls this track's buttons out beside it, and
    // drawn further, every track's header; in the drawer, drawn back to the left it puts them away.
    // Up and down still scrolls the list: the way the finger first goes decides
    const x0 = e.clientX;
    const y0 = e.clientY;
    let across: boolean | null = fold ? null : false;
    pressToReorder(e, {
      ...list,
      onSwipe: (ev) => {
        const dx = ev.clientX - x0;
        if (across === null) across = Math.abs(dx) > Math.abs(ev.clientY - y0);
        if (!across) pan.move(ev);
        else if (fold === 'rail') pullOut(track.id, dx);
        else if (dx <= -PEEK_SWIPE * 2) setDrawer(false);
      },
      onTap: () => {
        if (caught) return;
        // ("Select more" on: a tap adds the track to the selection, or takes it out)
        if (store.get().picking) toggleTrack(track.id);
        else selectTrack(track.id);
      },
      onHold: (ev) => {
        // (one of several selected keeps them: its menu is for them all)
        if (!selectedTracks().includes(track.id)) selectTrack(track.id);
        menu(ev.clientX, ev.clientY);
      },
      onEnd: (ev) => {
        fingerDown.current = false;
        if (ev) pan.end(ev.timeStamp);
      },
    });
  };
  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    // a finger's long press has its own menu (some browsers raise this event for it too)
    if (!fingerDown.current) menu(e.clientX, e.clientY);
  };
  const swatch = (
    <div
      className="swatch"
      style={{ background: track.color, boxShadow: selected ? `0 0 10px ${track.color}` : undefined }}
    />
  );
  if (fold === 'rail') {
    const on = [
      track.inactive && 'inactive',
      track.channel.mute && 'muted',
      track.channel.solo && 'soloed',
      track.armed && 'armed',
    ];
    return (
      <button
        type="button"
        className={`track-row rail-cell${selected ? ' selected' : ''}${height < RAIL_CELL_TALL ? ' short' : ''}${track.inactive ? ' inactive' : ''}${track.stack ? ' in-stack' : ''}`}
        style={place}
        title={track.name}
        aria-label={[track.name, ...on.filter(Boolean)].join(', ')}
        onPointerDown={onDown}
        // (a press selects it already: the click that counts is the keyboard's, which has no pointer)
        onClick={(e) => {
          if (e.detail === 0) selectTrack(track.id);
        }}
        onContextMenu={onContextMenu}
      >
        {swatch}
        <span className="rail-icon" style={{ color: track.color }}>
          <TrackGlyph track={track} />
        </span>
        <span className="rail-marks" aria-hidden="true">
          {track.channel.mute && <span className="mute">M</span>}
          {track.channel.solo && <span className="solo">S</span>}
          {track.armed && <span className="rec">R</span>}
        </span>
      </button>
    );
  }
  const icons = show.trackIcons;
  const frozenWords = leftOut ? 'not loaded here' : freezeWords(freeze);
  const sub = `${track.kind === 'audio' ? inputLabel(track) : instrumentSub(track.instrument)}${track.origin?.edited ? ' · edited' : ''}`;
  const rowClass = `track-row${selected ? ' selected' : ''}${icons ? '' : ' no-icon'}${track.inactive ? ' inactive' : ''}${track.stack ? ' in-stack' : ''}`;
  const nameField = (
    <input
      className="input"
      // biome-ignore lint/a11y/noAutofocus: shown because the name was double-clicked
      autoFocus
      defaultValue={track.name}
      style={{ height: 22, width: '100%' }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setRenaming(false);
        e.stopPropagation();
      }}
      onBlur={(e) => {
        const name = e.currentTarget.value.trim();
        if (name && name !== track.name) updateTrack(track.id, { name }, 'Rename');
        setRenaming(false);
      }}
    />
  );
  // (a long name is cut short here: the whole of it is its tip)
  const name = (
    <div className="name named" title={track.name}>
      {show.trackNumbers && <span className="num">{number}</span>}
      <span className="name-text">{track.name}</span>
      <CommentMark track={track} />
    </div>
  );
  // The header, in two lines: the name's, then the controls' (the buttons, the volume with the
  // track's level in its groove, the pan). The icon is the track's on/off, so that button leaves the
  // row; with the icons hidden, it comes back. While automation shows, the lane's picker has the
  // second line. A row too short for two lines (a phone's, pinched small) has them side by side.
  const controls = automationView ? (
    <LaneSelect track={track} />
  ) : (
    <>
      {show.trackButtons && <TrackButtons track={track} power={!icons} />}
      {show.trackMix && <TrackMix track={track} />}
    </>
  );
  const lines = automationView || show.trackButtons || show.trackMix;
  return (
    <div
      className={`${rowClass} two${lines ? '' : ' one'}${compact ? ' flat' : ''}`}
      style={place}
      onPointerDown={onDown}
      onContextMenu={onContextMenu}
    >
      {swatch}
      {icons && (
        <PowerIcon
          track={track}
          onHold={(x, y) => {
            selectTrack(track.id);
            menu(x, y);
          }}
        />
      )}
      <div className="title" onDoubleClick={() => setRenaming(true)}>
        {renaming ? (
          nameField
        ) : (
          <>
            {name}
            {!compact && !automationView && show.trackSub && (
              // (a frozen track's state first, never cut: how far a freeze has got, then what the track
              // plays, shown only while there's room for them)
              <div className="sub" title={frozenWords ? `${frozenWords} · ${sub}` : undefined}>
                {frozenWords && <span className="sub-state">{frozenWords.replace(/ \d+%$/, '')}</span>}
                {frozenWords && / \d+%$/.test(frozenWords) && (
                  <span className="sub-more">{/ \d+%$/.exec(frozenWords)?.[0]}</span>
                )}
                <span className="sub-what">{frozenWords ? ` · ${sub}` : sub}</span>
              </div>
            )}
          </>
        )}
      </div>
      {lines && (
        <div className="ctl" onPointerDown={(e) => e.stopPropagation()}>
          {controls}
        </div>
      )}
    </div>
  );
});

interface StackRowProps {
  /** Its row's id (the stack's, marked as a stack's). */
  id: string;
  stack: Stack;
  open: boolean;
  color: string;
  top: number;
  height: number;
  fold: 'rail' | 'drawer' | null;
  maxScrollY: number;
}

/**
 * A stack's header, a row of the list like a track's: its arrow folds its tracks away (on this
 * device), its name is renamed in place, M and S act on its tracks together (M on its bus, when it
 * has one), and its fader is a summing stack's bus's, or a folder's level (a VCA for its tracks: on
 * top of their faders without moving them). Dragged, the whole stack moves.
 */
const StackRow = memo(function StackRow({ id, stack, open, color, top, height, fold, maxScrollY }: StackRowProps) {
  const [renaming, setRenaming] = useState(false);
  const show = useApp((s) => s.show);
  // (what its tracks are doing, as one word the store can compare)
  const state = useApp((s) => {
    if (!s.project) return '';
    const st = stackState(s.project, stack);
    return `${st.count}|${st.mute ? 1 : 0}|${st.solo ? 1 : 0}|${st.inactive ? 1 : 0}`;
  });
  const [count, mute, solo, inactive] = state.split('|').map(Number) as [number, number, number, number];
  const bus = useApp((s) => (stack.bus ? (s.project?.buses.find((b) => b.id === stack.bus) ?? null) : null));
  const compact = height < FLAT_ROW;
  const what = `${count === 1 ? '1 track' : `${count} tracks`}${bus ? ` · through ${bus.name}` : ''}`;
  const toggle = () => foldStack(stack.id, open);
  const menu = (x: number, y: number) => openStackMenu(stack, x, y, { rename: () => setRenaming(true) });
  const fingerDown = useRef(false);
  const onDown = (e: ReactPointerEvent<HTMLElement>) => {
    const row = e.currentTarget;
    const list: ReorderList = {
      item: row,
      items: () => [...(row.parentElement?.querySelectorAll<HTMLElement>(':scope > .track-row') ?? [])],
      axis: 'y',
      box: row.closest<HTMLElement>('.track-list') ?? row,
      scroll: { get: () => tracksView.y, by: (d) => tracksView.scrollBy(0, d, maxScrollY) },
      onDrop: (index) => dropRow(id, index),
    };
    if (e.pointerType !== 'touch') {
      const field = e.target instanceof Element && e.target.closest('input, select, textarea, button');
      if (e.button === 0 && !isMenuPress(e) && !field) pressToReorder(e, list);
      return;
    }
    fingerDown.current = true;
    const caught = tracksView.stopFling();
    const pan = new TouchPan(tracksView, 'y', () => maxScrollY, e);
    const onButton = e.target instanceof Element && !!e.target.closest('input, button.chip, .fader');
    pressToReorder(e, {
      ...list,
      onSwipe: (ev) => pan.move(ev),
      // (on a phone's rail the cell is the stack's fold: a tap opens or closes it)
      onTap: () => {
        if (!caught && fold === 'rail' && !onButton) toggle();
      },
      onHold: (ev) => menu(ev.clientX, ev.clientY),
      onEnd: (ev) => {
        fingerDown.current = false;
        if (ev) pan.end(ev.timeStamp);
      },
    });
  };
  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    if (!fingerDown.current) menu(e.clientX, e.clientY);
  };
  const arrow = open ? <ChevronDown /> : <ChevronRight />;
  if (fold === 'rail') {
    return (
      <button
        type="button"
        className={`track-row rail-cell stack-row${open ? ' open' : ''}${inactive ? ' inactive' : ''}`}
        style={{ top, height, '--stack': color } as CSSProperties}
        data-closed-stack={open ? undefined : stack.id}
        title={`${stack.name}: ${what}`}
        aria-label={`${stack.name}, a stack of ${what}, ${open ? 'open' : 'closed'}${mute ? ', muted' : ''}${solo ? ', soloed' : ''}`}
        aria-expanded={open}
        onPointerDown={onDown}
        onClick={(e) => {
          if (e.detail === 0) toggle();
        }}
        onContextMenu={onContextMenu}
      >
        <div className="swatch" style={{ background: color }} />
        <span className="rail-icon" style={{ color }}>
          {arrow}
        </span>
        <span className="stack-foot" aria-hidden="true">
          <span className="stack-count">{count}</span>
          {!!mute && <span className="mark mute">M</span>}
          {!!solo && <span className="mark solo">S</span>}
        </span>
      </button>
    );
  }
  const lines = show.trackButtons || show.trackMix;
  return (
    <div
      className={`track-row stack-row two${lines ? '' : ' one'}${compact ? ' flat' : ''}${open ? ' open' : ''}${inactive ? ' inactive' : ''}`}
      style={{ top, height, '--stack': color } as CSSProperties}
      data-closed-stack={open ? undefined : stack.id}
      onPointerDown={onDown}
      onContextMenu={onContextMenu}
    >
      <div className="swatch" style={{ background: color }} />
      <button
        type="button"
        className="btn ghost icon stack-fold"
        title={open ? `Close ${stack.name}: fold its tracks away` : `Open ${stack.name}`}
        aria-label={open ? `Close the stack ${stack.name}` : `Open the stack ${stack.name}`}
        aria-expanded={open}
        onClick={toggle}
      >
        {arrow}
      </button>
      <div className="title" onDoubleClick={() => setRenaming(true)}>
        {renaming ? (
          <input
            className="input"
            // biome-ignore lint/a11y/noAutofocus: shown because the name was double-clicked
            autoFocus
            defaultValue={stack.name}
            aria-label="The stack's name"
            style={{ height: 22, width: '100%' }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') setRenaming(false);
              e.stopPropagation();
            }}
            onBlur={(e) => {
              renameStack(stack.id, e.currentTarget.value);
              setRenaming(false);
            }}
          />
        ) : (
          <>
            <div className="name" title={stack.name}>
              {stack.name}
            </div>
            {!compact && show.trackSub && <div className="sub">{what}</div>}
          </>
        )}
      </div>
      {lines && (
        <div className="ctl" onPointerDown={(e) => e.stopPropagation()}>
          {show.trackButtons && (
            <div className="chips" onPointerDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                className={`chip power${inactive ? '' : ' on'}`}
                title={
                  inactive
                    ? `${stack.name}’s tracks are inactive: turn them on`
                    : 'Active: turn its tracks off to free their CPU and memory'
                }
                aria-label={inactive ? `Make ${stack.name}’s tracks active` : `Make ${stack.name}’s tracks inactive`}
                aria-pressed={!inactive}
                onClick={() => setStackActive(stack.id, !!inactive)}
              >
                <Power />
              </button>
              <button
                type="button"
                className={`chip mute${mute ? ' on' : ''}`}
                title={bus ? `Mute ${stack.name}: its bus, ${bus.name}` : `Mute ${stack.name}: its tracks`}
                aria-label={`Mute ${stack.name}`}
                aria-pressed={!!mute}
                disabled={!!inactive}
                onClick={() => muteStack(stack.id)}
              >
                M
              </button>
              <button
                type="button"
                className={`chip solo${solo ? ' on' : ''}`}
                title={`Solo ${stack.name}: its tracks`}
                aria-label={`Solo ${stack.name}`}
                aria-pressed={!!solo}
                disabled={!!inactive}
                onClick={() => soloStack(stack.id)}
              >
                S
              </button>
            </div>
          )}
          {show.trackMix && (bus ? <StackFader bus={bus} name={stack.name} /> : <StackLevel stack={stack} />)}
        </div>
      )}
    </div>
  );
});

/** A summing stack's fader: its bus's, with the bus's level in its groove. */
function StackFader({ bus, name }: { bus: Bus; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  return (
    <div className="track-vol" ref={box}>
      {size.w >= 24 && (
        <Fader
          mini
          meter={bus.id}
          length={Math.floor(size.w)}
          db={bus.channel.volume}
          label={`${name} volume (its bus, ${bus.name})`}
          onBegin={() => beginGesture('Volume')}
          onEnd={endGesture}
          onChange={(volume) => gestureChange([{ op: 'updateChannel', target: bus.id, patch: { volume } }])}
        />
      )}
    </div>
  );
}

/** A folder's fader: its level, a VCA for its tracks (on top of their faders, without moving them). */
function StackLevel({ stack }: { stack: Stack }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  return (
    <div className="track-vol" ref={box}>
      {size.w >= 24 && (
        <Fader
          mini
          length={Math.floor(size.w)}
          db={stack.volume ?? 0}
          label={`${stack.name} level (on its tracks' faders)`}
          onBegin={beginLevel}
          onEnd={endLevel}
          onChange={(volume) => level(stack.id, volume)}
          learn={{ target: `stack:${stack.id}`, param: 'level' }}
        />
      )}
    </div>
  );
}

/**
 * A track's icon, which is its on/off (Make Inactive, as in other studios): what it plays while it's
 * on, the on/off's own sign while it's off. Off, the track is kept as it is, but nothing plays, loads
 * or records for it.
 */
function PowerIcon({ track, onHold }: { track: Track; onHold?: (x: number, y: number) => void }) {
  // A finger held still on it is the track's menu, as on the rest of the header and on a phone's
  // rail (where the icon is all there is of a track): the click that ends that press isn't the on/off
  const held = useRef(false);
  const onDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    held.current = false;
    if (e.pointerType !== 'touch' || !onHold) return;
    const id = e.pointerId;
    const x = e.clientX;
    const y = e.clientY;
    const timer = window.setTimeout(() => {
      held.current = true;
      navigator.vibrate?.(10);
      onHold(x, y);
    }, LONG_PRESS_MS);
    // (a finger that wanders off, or lifts first, isn't holding)
    const move = (ev: PointerEvent) => {
      if (ev.pointerId === id && Math.hypot(ev.clientX - x, ev.clientY - y) > 10) done(ev);
    };
    const done = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', done);
      window.removeEventListener('pointercancel', done);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', done);
    window.addEventListener('pointercancel', done);
  };
  return (
    <button
      type="button"
      className={`ico power${track.inactive ? '' : ' on'}`}
      style={track.inactive ? undefined : { color: track.color }}
      title={track.inactive ? `${track.name} is inactive: turn it on` : 'Active: turn off to free its CPU and memory'}
      aria-label={track.inactive ? `Make ${track.name} active` : `Make ${track.name} inactive`}
      aria-pressed={!track.inactive}
      onPointerDown={onDown}
      onClick={() => {
        if (held.current) held.current = false;
        else setTrackActive(track.id, !!track.inactive);
      }}
    >
      {track.inactive ? <Power /> : <TrackGlyph track={track} />}
    </button>
  );
}

/**
 * A track's volume and pan in its header: a small fader on its side, as long as the line leaves it,
 * with the track's level in its groove, and a small pan knob. The wheel over them still scrolls the
 * list (a drag, the arrows or a double-click set them).
 */
function TrackMix({ track }: { track: Track }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  const set = (patch: Partial<Track['channel']>) => gestureChange([{ op: 'updateChannel', target: track.id, patch }]);
  // (as the song plays, where their lanes have them; a red ring while they record)
  const vol = useShown(track.id, track.channel, 'volume', track.channel.volume);
  const pan = useShown(track.id, track.channel, 'pan', track.channel.pan);
  return (
    <>
      <div className="track-vol" ref={box}>
        {size.w >= 24 && (
          <Fader
            mini
            meter={track.id}
            length={Math.floor(size.w)}
            db={vol.value}
            ring={vol.recording}
            learn={{ target: track.id, param: 'volume' }}
            label={`${track.name} volume`}
            onBegin={() => beginGesture('Volume')}
            onEnd={endGesture}
            onChange={(volume) => set({ volume })}
          />
        )}
      </div>
      <PanKnob
        bare
        size={20}
        value={pan.value}
        ring={pan.recording}
        learn={{ target: track.id, param: 'pan' }}
        onBegin={() => beginGesture('Pan')}
        onEnd={endGesture}
        onChange={(pan) => set({ pan })}
      />
    </>
  );
}

/**
 * A track's on/off, mute, solo and record buttons (and an audio track's monitoring). Switched off
 * (inactive), only the first does anything. `power` leaves the on/off out, where the header's icon is it.
 */
function TrackButtons({ track, power = true }: { track: Track; power?: boolean }) {
  const off = !!track.inactive;
  // (a frozen track plays its render: nothing comes in on it until it's unfrozen)
  const frozen = usePlaysRender(track.id);
  return (
    <div className="chips" onPointerDown={(e) => e.stopPropagation()}>
      {power && <PowerChip id={track.id} name={track.name} inactive={off} />}
      <FreezeChip track={track} />
      <RecordingChip track={track} />
      <button
        type="button"
        className={`chip mute${track.channel.mute ? ' on' : ''}`}
        title="Mute (M)"
        aria-pressed={track.channel.mute}
        disabled={off}
        onClick={() => updateChannel(track.id, { mute: !track.channel.mute }, 'Mute')}
      >
        M
      </button>
      <button
        type="button"
        className={`chip solo${track.channel.solo ? ' on' : ''}`}
        title="Solo (S)"
        aria-pressed={track.channel.solo}
        disabled={off}
        onClick={() => updateChannel(track.id, { solo: !track.channel.solo }, 'Solo')}
      >
        S
      </button>
      <button
        type="button"
        className={`chip rec${track.armed ? ' on' : ''}`}
        title={
          frozen
            ? FROZEN_INPUT
            : track.kind === 'audio'
              ? 'Record-arm: the input is recorded here'
              : 'Record-arm: live MIDI is recorded here'
        }
        aria-pressed={track.armed}
        disabled={off || (frozen && !track.armed)}
        onClick={() => updateTrack(track.id, { armed: !track.armed }, 'Arm')}
      >
        R
      </button>
      {track.kind === 'audio' && (
        <button
          type="button"
          className={`chip mon${track.audioInput?.monitor ? ' on' : ''}`}
          title={frozen ? FROZEN_INPUT : MONITOR_TITLE}
          aria-pressed={!!track.audioInput?.monitor}
          disabled={off || (frozen && !track.audioInput?.monitor)}
          onClick={() => toggleMonitor(track)}
        >
          <Headphones />
        </button>
      )}
    </div>
  );
}

/** What a freeze's button says of it: freezing (how far), frozen and current, or out of date. */
function freezeTitle(track: Track, look: FreezeLook): string {
  if (look.kind === 'freezing')
    return `Freezing ${track.name}${look.line && look.line !== 'freezing' ? ` (${look.line})` : ''}: tap to stop`;
  if (look.kind === 'fresh') return `Frozen: ${track.name} plays its render, light on the CPU. Tap to unfreeze`;
  return `Frozen, out of date: ${track.name} was edited and plays live. Tap to freeze it again`;
}

/** A freeze's button pressed: stop it (freezing), unfreeze (frozen), or freeze it again (out of date). */
function freezeTap(track: Track, look: FreezeLook): void {
  if (look.kind === 'freezing') void stopFreezing(track.id);
  else if (look.kind === 'fresh') unfreezeTracks([track.id]);
  else void freezeTracks({ tracks: [track.id] });
}

/**
 * A track's freeze (@holo/session freeze.ts) on its header, shown only while it's frozen or being
 * frozen: lit while it plays its render (a tap unfreezes it), dim once it's been edited since and
 * plays live (a tap freezes it again), turning while the host renders it (a tap stops that).
 */
export function FreezeChip({ track }: { track: Track }) {
  const look = useFreezeLook(track);
  if (look.kind === 'live') return null;
  const title = freezeTitle(track, look);
  return (
    <button
      type="button"
      className={`chip freeze ${look.kind}`}
      title={title}
      aria-label={title}
      aria-pressed={look.kind === 'fresh'}
      onClick={() => freezeTap(track, look)}
    >
      <Snowflake />
    </button>
  );
}

/**
 * The same, inside a Mixer strip's top slot (its instrument's, or its input's beside the headphones),
 * the slot's own button as its headphones and knobs are, as the strip's slots baked into the render
 * are frosted: ice-blue frozen, grey out of date, pulsing while the host renders it.
 */
export function FreezeSlotButton({ track }: { track: Track }) {
  const look = useFreezeLook(track);
  if (look.kind === 'live') return null;
  const title = freezeTitle(track, look);
  return (
    <button
      type="button"
      className={`slot-edit freeze ${look.kind}`}
      title={title}
      aria-label={title}
      aria-pressed={look.kind === 'fresh'}
      onClick={(e) => {
        e.stopPropagation();
        freezeTap(track, look);
      }}
    >
      <Snowflake size={12} />
    </button>
  );
}

/**
 * A track's freeze in its menu: Freeze (said why not, where it can't be), Unfreeze, Freeze again
 * (out of date), or Stop freezing.
 */
function freezeEntries(track: Track, look: FreezeLook): MenuEntry[] {
  if (look.kind === 'freezing') return [{ label: 'Stop freezing', onSelect: () => void stopFreezing(track.id) }];
  if (look.kind === 'fresh')
    return [{ label: 'Unfreeze', hint: 'plays live', onSelect: () => unfreezeTracks([track.id]) }];
  if (look.kind === 'stale')
    return [
      { label: 'Freeze again', hint: 'edited since', onSelect: () => void freezeTracks({ tracks: [track.id] }) },
      { label: 'Unfreeze', onSelect: () => unfreezeTracks([track.id]) },
    ];
  return [
    {
      label: 'Freeze',
      hint: look.refusal ? 'not now' : 'light on the CPU',
      disabled: look.refusal !== null,
      onSelect: () => void freezeTracks({ tracks: [track.id] }),
    },
  ];
}

/**
 * A track's on/off button (Make Inactive, as in other studios): lit while it plays. Off, the track
 * is kept as it is, but nothing plays, loads or records for it. Shared by the headers and the mixer.
 */
export function PowerChip({ id, name, inactive }: { id: string; name: string; inactive: boolean }) {
  return (
    <button
      type="button"
      className={`chip power${inactive ? '' : ' on'}`}
      title={inactive ? `${name} is inactive: turn it on` : 'Active: turn off to free its CPU and memory'}
      aria-label={inactive ? `Make ${name} active` : `Make ${name} inactive`}
      aria-pressed={!inactive}
      onClick={() => setTrackActive(id, inactive)}
    >
      <Power />
    </button>
  );
}

/**
 * A track's buttons pulled out of a phone's rail beside its lane, by a finger drawn to the right:
 * mute or solo another track without selecting it (which would send the keyboard there too). A
 * press anywhere else puts them back.
 */
function RailPeek({ track, top, height }: { track: Track; top: number; height: number }) {
  return (
    <>
      <div
        className="rail-peek-catch"
        onPointerDown={(e) => {
          e.preventDefault();
          store.set({ trackPeek: null });
        }}
      />
      <div
        className="rail-peek"
        style={{ ['--row-top' as string]: `${top}px`, height, ['--c' as string]: track.color }}
        // (in the capture phase: a press on one of its buttons, which keep their presses to themselves, counts too)
        onPointerDownCapture={(e) => {
          // drawn back to the left, they go away
          const x0 = e.clientX;
          const back = (ev: PointerEvent) => {
            if (ev.pointerId === e.pointerId && x0 - ev.clientX > PEEK_SWIPE) store.set({ trackPeek: null });
          };
          const done = () => {
            window.removeEventListener('pointermove', back);
            window.removeEventListener('pointerup', done);
            window.removeEventListener('pointercancel', done);
          };
          window.addEventListener('pointermove', back);
          window.addEventListener('pointerup', done);
          window.addEventListener('pointercancel', done);
        }}
      >
        <span className="name named">
          <span className="name-text">{track.name}</span>
          <CommentMark track={track} />
        </span>
        <TrackButtons track={track} />
        <TrackMix track={track} />
      </div>
    </>
  );
}

/**
 * The selected track under the lanes, on a phone held upright: its header, as wide as the phone, at
 * hand while the headers are folded to the rail (and as the track the keyboard plays, the one most used).
 */
function TrackDock({ track }: { track: Track }) {
  const icons = useApp((s) => s.show.trackIcons);
  return (
    <section
      className="track-dock"
      aria-label={`${track.name}, the selected track${track.inactive ? ' (inactive)' : ''}`}
    >
      <div className={`track-row two${icons ? '' : ' no-icon'}${track.inactive ? ' inactive' : ''}`}>
        <div className="swatch" style={{ background: track.color }} />
        {icons && <PowerIcon track={track} />}
        <div className="title">
          <div className="name named" title={track.name}>
            <span className="name-text">{track.name}</span>
            <CommentMark track={track} />
          </div>
          <div className="sub">{track.kind === 'audio' ? inputLabel(track) : instrumentSub(track.instrument)}</div>
        </div>
        <div className="ctl">
          <TrackButtons track={track} power={!icons} />
          <TrackMix track={track} />
        </div>
      </div>
    </section>
  );
}

// ---- drawing ----

interface Draw {
  project: Project;
  /** The cycle as shown: the one being dragged on the ruler, else the song's. */
  cycle: Project['cycle'];
  /** Where Play starts while it's on, on this device: its colour (teal for its top). */
  cycleFrom: CycleFrom;
  show: AppState['show'];
  selectedTrack: string | null;
  /** Tracks selected along with it: their lanes are lit too. */
  moreTracks: readonly string[];
  selectedRegions: Set<string>;
  trackHeight: number;
  w: number;
  h: number;
  drag: DragPreview | null;
  /** The automation view: each track's chosen setting, and a lane being dragged. */
  automation: { params: Record<string, string>; preview: LanePreview | null } | null;
  /** A phone's rail has no room for the names: each lane carries its own (drawLaneNames). */
  names: boolean;
  /** With them, each track's place in the song where View › Track numbers is on (none for a stack's header). */
  numbers: (number | null)[] | null;
}

interface RegionPreview {
  start: number;
  length: number;
  trackIndex: number;
  /** An audio region trimmed, stretched or faded. */
  audio?: AudioClip;
}

interface DragPreview {
  regions: Map<string, RegionPreview>;
  marquee?: { x0: number; y0: number; x1: number; y1: number };
  /** A finger's drag, which asks on another track whether to move or copy: till then they're in both places. */
  asks?: boolean;
}

const REGION_FONT = '600 10.5px Inter Variable, system-ui, sans-serif';

// colors with an alpha are parsed once, not four times per region per frame
const tints = new Map<string, string>();
function tint(hex: string, a: number): string {
  const key = `${hex}|${a}`;
  let v = tints.get(key);
  if (!v) {
    v = alpha(hex, a);
    tints.set(key, v);
  }
  return v;
}

// a region's fill, made once per color, selection and height; drawn translated to the region's top
const gradients = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();
function regionGradient(ctx: CanvasRenderingContext2D, base: string, selected: boolean, h: number): CanvasGradient {
  let cache = gradients.get(ctx);
  if (!cache) {
    cache = new Map();
    gradients.set(ctx, cache);
  }
  const key = `${base}|${selected ? 1 : 0}|${h}`;
  let g = cache.get(key);
  if (!g) {
    if (cache.size > 200) cache.clear();
    g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, tint(base, selected ? 0.62 : 0.42));
    g.addColorStop(1, tint(base, selected ? 0.48 : 0.3));
    cache.set(key, g);
  }
  return g;
}

/**
 * What of a song the timeline and the ruler draw, as a list to compare with the last one's (the
 * song shares whatever an edit leaves alone): everything but the mixer (each track's and bus's
 * channel, the master), which only the lanes show. With the lanes showing, the whole song.
 */
export function drawnOf(project: Project, lanes: boolean): unknown[] {
  if (lanes) return [project];
  const out: unknown[] = [];
  for (const [key, value] of Object.entries(project)) {
    if (key === 'tracks' || key === 'buses' || key === 'master' || key === 'revision' || key === 'modified') continue;
    out.push(key, value);
  }
  for (const t of project.tracks) out.push(t.id, t.name, t.color, t.kind, t.regions, !!t.inactive);
  return out;
}

function drawTimeline(ctx: CanvasRenderingContext2D, d: Draw): void {
  const { project, w, h, trackHeight, show } = d;
  const v = tracksView;
  ctx.fillStyle = '#121418';
  ctx.fillRect(0, 0, w, h);

  // lanes
  project.tracks.forEach((t, i) => {
    const y = i * trackHeight - v.y;
    if (y > h || y + trackHeight < 0) return;
    // (an inactive track's lane sits darker, as its header does)
    const lit = t.id === d.selectedTrack || d.moreTracks.includes(t.id);
    ctx.fillStyle = t.inactive ? '#0f1114' : lit ? '#1a1e24' : i % 2 ? '#131519' : '#14171b';
    const head = stackRow(t);
    if (head) ctx.fillStyle = '#171a1f';
    ctx.fillRect(0, y, w, trackHeight);
    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(0, y + trackHeight - 1, w, 1);
    if (head) drawStackLane(ctx, head.tracks, v, y, w, trackHeight);
  });

  // cycle band
  if (d.cycle.on) {
    const x0 = v.tickToX(d.cycle.start);
    const x1 = v.tickToX(d.cycle.end);
    ctx.fillStyle = `rgba(${cycleRgb(d.cycleFrom)}, 0.05)`;
    ctx.fillRect(x0, 0, x1 - x0, h);
  }

  // grid
  if (show.gridLines) {
    // (each bar in its own time signature)
    for (const line of gridLines(project.meter, v.x, v.xToTick(w), v.pxPerTick, 14)) {
      const x = Math.round(v.tickToX(line.tick)) + 0.5;
      ctx.fillStyle = line.kind === 'bar' ? 'rgba(255,255,255,0.075)' : 'rgba(255,255,255,0.03)';
      ctx.fillRect(x, 0, 1, h);
    }
  }

  // regions
  const pxPerTick = v.pxPerTick;
  ctx.font = REGION_FONT;
  ctx.textBaseline = 'middle';
  project.tracks.forEach((t, i) => {
    for (const r of t.regions) {
      const moved = d.drag?.regions.get(r.id);
      const start = moved?.start ?? r.start;
      const length = moved?.length ?? r.length;
      const row = moved?.trackIndex ?? i;
      const x = v.tickToX(start);
      const rw = length * pxPerTick;
      const rh = trackHeight - 5;
      // on its way to another track, and it may be a copy that goes: it's still here, faintly
      if (moved && d.drag?.asks && row !== i) {
        ctx.globalAlpha = 0.4;
        const at = v.tickToX(r.start);
        const wide = r.length * pxPerTick;
        const top = i * trackHeight - v.y + 2;
        if (at <= w && at + wide >= 0 && top <= h && top + rh >= 0)
          drawRegion(ctx, r, t.color, at, top, wide, rh, false, false, project, w, show, !!t.inactive);
        ctx.globalAlpha = 1;
      }
      if (x > w || x + rw < 0) continue;
      const y = row * trackHeight - v.y + 2;
      if (y > h || y + rh < 0) continue;
      const audio = moved?.audio ?? r.audio;
      const shown = moved ? { ...r, start, length, ...(audio ? { audio } : {}) } : r;
      drawRegion(
        ctx,
        shown,
        t.color,
        x,
        y,
        rw,
        rh,
        d.selectedRegions.has(r.id),
        !!moved,
        project,
        w,
        show,
        !!t.inactive,
      );
    }
  });

  if (d.names) drawLaneNames(ctx, project, trackHeight, w, h, d.numbers);

  if (d.automation) drawLanes(ctx, project, v, trackHeight, w, h, d.automation.params, d.automation.preview);

  if (d.drag?.marquee) {
    const mq = d.drag.marquee;
    ctx.fillStyle = 'rgba(92,184,255,0.1)';
    ctx.strokeStyle = 'rgba(92,184,255,0.7)';
    ctx.lineWidth = 1;
    ctx.fillRect(Math.min(mq.x0, mq.x1), Math.min(mq.y0, mq.y1), Math.abs(mq.x1 - mq.x0), Math.abs(mq.y1 - mq.y0));
    ctx.strokeRect(
      Math.min(mq.x0, mq.x1) + 0.5,
      Math.min(mq.y0, mq.y1) + 0.5,
      Math.abs(mq.x1 - mq.x0),
      Math.abs(mq.y1 - mq.y0),
    );
  }
}

const NAME_FONT = '600 11.5px Inter Variable, system-ui, sans-serif';

/**
 * Each track's name on its lane, for a phone whose headers are folded to the rail: at the lane's
 * left edge, under the regions' name bands, where it stays as the song scrolls by (a region's own
 * name goes off the edge with the region's start). A muted or inactive track's lane is dimmed.
 */
/**
 * A stack's own lane: its tracks' parts together, a thin strip for each track where it has regions,
 * in that track's colour (fainter for one that's off or muted). It's to see by, not to edit.
 */
function drawStackLane(
  ctx: CanvasRenderingContext2D,
  tracks: readonly Track[],
  v: Viewport,
  y: number,
  w: number,
  rowH: number,
): void {
  if (!tracks.length) return;
  const room = rowH - 12;
  const strip = Math.max(2, Math.min(7, Math.floor(room / tracks.length) - 1));
  const gap = strip >= 4 ? 1 : 0;
  const total = tracks.length * (strip + gap) - gap;
  const top = y + 6 + Math.max(0, (room - total) / 2);
  tracks.forEach((t, k) => {
    const sy = top + k * (strip + gap);
    if (sy + strip > y + rowH - 3) return;
    ctx.globalAlpha = t.inactive ? 0.25 : t.channel.mute ? 0.4 : 0.85;
    ctx.fillStyle = t.color;
    for (const r of t.regions) {
      const x = v.tickToX(r.start);
      const rw = Math.max(2, r.length * v.pxPerTick - 1);
      if (x > w || x + rw < 0) continue;
      ctx.fillRect(Math.max(-2, x), sy, Math.min(rw, w + 4), strip);
    }
  });
  ctx.globalAlpha = 1;
}

function drawLaneNames(
  ctx: CanvasRenderingContext2D,
  project: Project,
  trackHeight: number,
  w: number,
  h: number,
  numbers: (number | null)[] | null,
) {
  const v = tracksView;
  const room = Math.min(220, w * 0.6);
  const band = 2 + Math.min(15, (trackHeight - 5) * 0.32) + 2;
  ctx.font = NAME_FONT;
  ctx.textBaseline = 'middle';
  project.tracks.forEach((t, i) => {
    const y = i * trackHeight - v.y;
    if (y > h || y + trackHeight < 0) return;
    const dim = t.channel.mute || t.inactive;
    if (dim) {
      ctx.fillStyle = 'rgba(18, 20, 24, 0.62)';
      ctx.fillRect(0, y, w, trackHeight - 1);
    }
    const number = numbers?.[i];
    let name = number ? `${number}  ${t.name}` : t.name;
    while (name.length > 1 && ctx.measureText(name).width > room) name = `${name.slice(0, -2)}…`;
    const top = y + band;
    ctx.fillStyle = 'rgba(11, 13, 16, 0.78)';
    roundRect(ctx, 5, top, ctx.measureText(name).width + 14, 19, 5);
    ctx.fill();
    ctx.fillStyle = t.color;
    ctx.fillRect(5, top, 3, 19);
    ctx.fillStyle = dim ? '#6d7584' : '#e4e8ef';
    ctx.fillText(name, 13, top + 10);
  });
}

/** What's being recorded right now, drawn on the overlay so the timeline needn't redraw per frame. */
function drawLiveTakes(ctx: CanvasRenderingContext2D, project: Project, trackHeight: number): void {
  const v = tracksView;
  const pxPerTick = v.pxPerTick;
  const now = engine.positionTick();
  for (const take of liveTakes().values()) {
    const i = project.tracks.findIndex((t) => t.id === take.track);
    if (i < 0) continue;
    const y = i * trackHeight - v.y + 2;
    let start = now;
    for (const n of take.notes) if (n.t < start) start = n.t;
    const x = v.tickToX(start);
    ctx.fillStyle = 'rgba(255, 79, 94, 0.28)';
    roundRect(ctx, x, y, Math.max(4, v.tickToX(now) - x), trackHeight - 5, 4);
    ctx.fill();
    ctx.fillStyle = '#ffd9dc';
    for (const n of take.notes) {
      const end = n.d > 1 ? n.t + n.d : now;
      const ny = y + trackHeight - 8 - ((n.p % 48) / 48) * (trackHeight - 12);
      ctx.fillRect(v.tickToX(n.t), ny, Math.max(2, (end - n.t) * pxPerTick), 2);
    }
  }
}

/** What a region is called on the timeline: its name, or what's in it. */
const nameOf = (r: Region): string =>
  r.name || (r.audio ? 'Audio' : r.notes.length ? `${r.notes.length} notes` : 'MIDI');

function drawRegion(
  ctx: CanvasRenderingContext2D,
  r: Region,
  color: string,
  x: number,
  y: number,
  w: number,
  h: number,
  selected: boolean,
  dragging: boolean,
  project: Project,
  canvasWidth: number,
  show: AppState['show'],
  /** On an inactive track: drawn as a muted region is, its waveform only if kept on this device. */
  inactive = false,
): void {
  const dim = r.muted || inactive;
  const base = dim ? '#5d6470' : color;
  const header = show.regionNames ? Math.min(15, h * 0.32) : 0;
  ctx.save();
  roundRect(ctx, x + 0.5, y + 0.5, Math.max(3, w - 1), h, 4);
  ctx.clip();
  ctx.translate(0, y);
  ctx.fillStyle = regionGradient(ctx, base, selected, h);
  ctx.fillRect(x, 0, w, h + 1);
  ctx.translate(0, -y);
  ctx.fillStyle = tint(base, selected ? 0.95 : 0.78);
  ctx.fillRect(x, y, w, header);
  if (w > 26 && header >= 10) {
    ctx.fillStyle = '#0b0d10';
    ctx.fillText(nameOf(r), x + 5, y + header / 2 + 0.5);
  }
  if (r.audio && show.regionContents)
    drawWave(ctx, project, r, r.audio, x, y + header, w, h - header, canvasWidth, inactive);
  // the notes, scaled to the region's own range
  if (r.notes.length && show.regionContents) {
    ctx.fillStyle = dim ? '#9aa1ab' : '#f2f5f8';
    drawMiniNotes(ctx, r.notes, r.length, { x, y: y + header + 3, w, h: h - header - 6 }, pitchRange(r), canvasWidth);
  }
  ctx.restore();
  ctx.lineWidth = selected ? 1.5 : 1;
  ctx.strokeStyle = selected ? '#ffffff' : tint(base, 0.95);
  if (dragging) ctx.setLineDash([4, 3]);
  roundRect(ctx, x + 0.5, y + 0.5, Math.max(3, w - 1), h, 4);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** An audio region's waveform as the song plays it (offset, stretch, gain and fades), and its fades. */
function drawWave(
  ctx: CanvasRenderingContext2D,
  project: Project,
  r: Region,
  clip: AudioClip,
  x: number,
  y: number,
  w: number,
  h: number,
  canvasWidth: number,
  inactive: boolean,
): void {
  const color = r.muted || inactive ? 'rgba(220,226,234,0.55)' : 'rgba(242,245,248,0.92)';
  // (an inactive track's recording isn't loaded: its waveform is drawn from what this device kept, if anything)
  const style = { from: r.start, to: r.start + r.length, y, h, color, shaped: true, canvasWidth, keptOnly: inactive };
  if (!drawClipWave(ctx, project, r, clip, tracksView, style)) return;
  drawFades(ctx, project, r, clip, tracksView, y, h);
  if (Math.abs(clip.stretch - 1) > 1e-4 && w > 60) {
    ctx.fillStyle = 'rgba(11,13,16,0.75)';
    ctx.font = '600 9.5px Inter Variable, system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${Math.round(clip.stretch * 100)}%`, x + 5, y + h - 2);
    ctx.font = REGION_FONT;
    ctx.textBaseline = 'middle';
  }
}

const FORM_WORDS: Partial<Record<FormMark['k'], string>> = {
  segno: 'Segno',
  coda: 'Coda',
  toCoda: 'To Coda',
  fine: 'Fine',
};

/**
 * The song's repeats and jumps on the ruler, as on a score: repeat signs at their bar lines, first and
 * second endings bracketed, the jumps named. The timeline keeps the music as written; these say how
 * it plays.
 */
function drawForm(
  ctx: CanvasRenderingContext2D,
  project: Project,
  w: number,
  h: number,
  /** Where a bar line's number ends (words written from a bar line go after it). */
  labelEnd: (tick: number) => number,
): void {
  const v = tracksView;
  const color = '#62d2c3';
  const top = h / 2;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  for (const f of project.form ?? []) {
    const x = Math.round(v.tickToX(f.tick));
    const xe = f.e !== undefined ? Math.round(v.tickToX(f.e)) : x;
    if (xe < -100 || x > w + 100) continue;
    if (f.k === 'start' || f.k === 'end') {
      // a thick line and a thin one, the dots on the inside
      const dir = f.k === 'start' ? 1 : -1;
      ctx.fillRect(x - (dir > 0 ? 0 : 2), top + 1, 2, h - top - 2);
      ctx.fillRect(x + dir * 4, top + 1, 1, h - top - 2);
      for (const y of [top + (h - top) * 0.38, top + (h - top) * 0.66]) {
        ctx.beginPath();
        ctx.arc(x + dir * 7.5, y, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      if (f.k === 'end' && (f.times ?? 2) > 2) ctx.fillText(`×${f.times}`, x - 26, top + 9);
    } else if (f.k === 'ending') {
      ctx.fillRect(x, top + 1, Math.max(4, xe - x - 3), 1);
      ctx.fillRect(x, top + 1, 1, 4);
      ctx.fillText(`${(f.passes ?? []).join(',')}.`, labelEnd(f.tick) + 3, h - 3);
    } else {
      const word =
        f.k === 'dc' || f.k === 'ds'
          ? `${f.k === 'dc' ? 'D.C.' : 'D.S.'}${f.al ? ` al ${f.al === 'fine' ? 'Fine' : 'Coda'}` : ''}`
          : (FORM_WORDS[f.k] ?? f.k);
      // signs where music starts read from the bar line on; those where it stops, up to it
      const before = f.k !== 'segno' && f.k !== 'coda';
      ctx.fillText(word, before ? x - ctx.measureText(word).width - 4 : labelEnd(f.tick) + 3, h - 3);
    }
  }
}

function drawRuler(
  ctx: CanvasRenderingContext2D,
  project: Project,
  cycle: Project['cycle'],
  cycleFrom: CycleFrom,
  showMarkers: boolean,
  w: number,
  h: number,
): void {
  const v = tracksView;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#20242a');
  g.addColorStop(1, '#191c21');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // cycle strip (top half): yellow while the cycle is on (teal where Play starts at its top). Off, its
  // range is still here, to move or to switch back on, as a grey outline: a fainter yellow read as a
  // cycle that was still lit
  const x0 = v.tickToX(cycle.start);
  const x1 = v.tickToX(cycle.end);
  const cw = Math.max(2, x1 - x0);
  if (cycle.on) {
    ctx.fillStyle = `rgba(${cycleRgb(cycleFrom)}, 0.9)`;
    roundRect(ctx, x0, 2, cw, h / 2 - 4, 3);
    ctx.fill();
  } else {
    ctx.fillStyle = 'rgba(169,177,190,0.08)';
    roundRect(ctx, x0, 2, cw, h / 2 - 4, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(169,177,190,0.5)';
    ctx.lineWidth = 1;
    roundRect(ctx, x0 + 0.5, 2.5, Math.max(1, cw - 1), h / 2 - 5, 3);
    ctx.stroke();
  }
  // bar numbers and ticks (each bar in its own time signature)
  const lines = gridLines(project.meter, v.x, v.xToTick(w), v.pxPerTick, 7);
  const labelEvery = barNumberEvery(project.meter, v.x, v.pxPerTick, 34);
  const numbered = new Set(lines.filter((l) => l.kind === 'bar' && l.index % labelEvery === 0).map((l) => l.tick));
  ctx.font = REGION_FONT;
  ctx.textBaseline = 'alphabetic';
  // (a repeat sign at a bar line moves its number along)
  const starts = new Set((project.form ?? []).filter((f) => f.k === 'start').map((f) => f.tick));
  const labelX = (t: number) => v.tickToX(t) + 3 + (starts.has(t) ? 10 : 0);
  const labelEnd = (t: number) =>
    numbered.has(t) ? labelX(t) + ctx.measureText(String(tickToBarBeat(project.meter, t).bar)).width : labelX(t);
  for (const line of lines) {
    const t = line.tick;
    const x = Math.round(v.tickToX(t)) + 0.5;
    const isBar = line.kind === 'bar';
    ctx.fillStyle = isBar ? '#7d8796' : '#454c57';
    ctx.fillRect(x, isBar ? h - 12 : h - 5, 1, isBar ? 12 : 5);
    if (numbered.has(t)) {
      ctx.fillStyle = '#b4bcc8';
      ctx.fillText(String(tickToBarBeat(project.meter, t).bar), labelX(t), h - 3);
    }
  }
  drawForm(ctx, project, w, h, labelEnd);
  // markers
  for (const mk of showMarkers ? project.markers : []) {
    const x = v.tickToX(mk.tick);
    if (x < -100 || x > w) continue;
    ctx.fillStyle = '#c792ff';
    ctx.fillRect(x, 0, 1.5, h);
    ctx.fillText(mk.name, x + 4, 11);
    if (cycle.on) {
      // where the name runs over the lit strip it's in the strip's dark ink: purple on it can't be read
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 2, cw, h / 2 - 4);
      ctx.clip();
      ctx.fillStyle = cycleInk(cycleFrom);
      ctx.fillText(mk.name, x + 4, 11);
      ctx.restore();
    }
  }
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(0, h - 1, w, 1);
}

// ---- the component ----

/** How close to a region's edge grabs it, with a mouse and with a finger. */
const EDGE = 7;
const EDGE_TOUCH = 16;
type Edge = 'left' | 'right' | 'fadeIn' | 'fadeOut';

export function TracksArea() {
  const layout = useLayout();
  const phone = isPhone(layout);
  const song = useApp((s) => s.project);
  const show = useApp((s) => s.show);
  const folded = useApp((s) => s.foldedStacks);
  // the rows are the tracks View shows (it may leave the inactive ones out), with a header's row for
  // each stack and without the tracks folded away in a closed one: everything here that lays out,
  // draws or finds what's under the pointer goes by this list, never by the song's own
  const project = song && rowsSong(song, { inactiveTracks: show.inactiveTracks, folded });
  const hidden = song ? hiddenTracks(song.tracks, show) : 0;
  const selectedTrack = useApp((s) => s.selectedTrack);
  const moreTracks = useApp((s) => s.moreTracks);
  const selectedRegionsList = useApp((s) => s.selectedRegions);
  const trackHeight = useApp((s) => rowHeight(s.trackHeight));
  const tool = useApp((s) => s.tool);
  const automationView = useApp((s) => s.automationView);
  const autoParam = useApp((s) => s.autoParam);
  const follow = useApp((s) => s.follow);
  const cycleFrom = useApp((s) => s.cycleFrom);
  // a phone folds the headers to a rail, pulled out as a drawer (and one track's buttons beside it)
  const drawer = useApp((s) => s.trackDrawer) && phone;
  const peek = useApp((s) => (phone && !s.trackDrawer ? s.trackPeek : null));
  const fold = phone ? (drawer ? 'drawer' : 'rail') : null;
  // (a track's buttons pulled out of the rail are put back when the tracks go: another tab, say)
  useEffect(
    () => () => {
      if (store.get().trackPeek) store.set({ trackPeek: null });
    },
    [],
  );
  const lanePreview = useRef<LanePreview | null>(null);
  const laneTip = useRef<HTMLDivElement>(null);

  const timelineBox = useRef<HTMLDivElement>(null);
  const rulerBox = useRef<HTMLDivElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  const listInner = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const rulerCanvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(timelineBox);
  const rulerSize = useSize(rulerBox);
  const drag = useRef<DragPreview | null>(null);
  /** The cycle while it's dragged on the ruler: drawn in place of the song's, committed once on release. */
  const cyclePreview = useRef<Project['cycle'] | null>(null);
  const dirty = useRef(true);
  /** The one gesture under way on the timeline (a drag, a pan, a lane edit). */
  const gesture = useRef<Gesture | null>(null);
  /** The menu a long press opens for what's under the finger, set as each gesture starts. */
  const menuAt = useRef<((ev: PointerEvent) => void) | null>(null);
  /** What the next gesture does if it turns out to be a tap (a finger's second tap on a region), set as it starts. */
  const tapAt = useRef<(() => void) | null>(null);
  const pinch = useRef(new Pinch());
  /** Which way two fingers on a phone went: across zooms in time, up and down sets the rows' height. */
  const pinchAxis = useRef<'x' | 'y' | null>(null);
  /** The rows' height and the fingers' span up and down as an up-and-down pinch began. */
  const pinchRows = useRef<{ span: number; row: number } | null>(null);
  const lastTap = useRef(0);
  const zoomTimer = useRef(0);
  const playhead = useRef<HTMLDivElement>(null);
  /** The overlay holds a take's notes from the last frame (it's cleared once the take ends). */
  const takesDrawn = useRef(false);
  const lastDpr = useRef(screenDpr());
  const lastTick = useRef(Number.NaN);

  const selectedRegions = useMemo(() => new Set(selectedRegionsList), [selectedRegionsList]);

  const redraw = () => {
    dirty.current = true;
  };
  useFontRedraw(dirty);

  // everything the timeline and ruler read: a change to any of it redraws them. Of the song, that's
  // what's drawn (drawnOf): a fader, a knob or a mute moving redraws nothing here
  const drawnNow = project ? drawnOf(project, automationView) : [];
  // (a phone's lanes show what's muted, dimmed)
  if (phone && project && !automationView) for (const t of project.tracks) drawnNow.push(t.channel.mute);
  const drawnBefore = useRef<unknown[]>([]);
  if (drawnNow.length !== drawnBefore.current.length || drawnNow.some((x, i) => x !== drawnBefore.current[i])) {
    drawnBefore.current = drawnNow;
    dirty.current = true;
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawing reads, not what the effect touches
  useEffect(() => {
    dirty.current = true;
  }, [
    selectedTrack,
    moreTracks,
    selectedRegions,
    trackHeight,
    show,
    automationView,
    autoParam,
    size,
    rulerSize,
    phone,
    cycleFrom,
  ]);

  // waveforms arrive after the regions
  useEffect(
    () =>
      audioFiles.subscribe(() => {
        dirty.current = true;
      }),
    [],
  );

  // scrolling moves the headers along with the canvases, without a render
  useEffect(
    () =>
      tracksView.subscribe(() => {
        dirty.current = true;
        if (listInner.current) listInner.current.style.transform = `translateY(${-tracksView.y}px)`;
      }),
    [],
  );
  useLayoutEffect(() => {
    if (listInner.current) listInner.current.style.transform = `translateY(${-tracksView.y}px)`;
  });

  useLayoutEffect(() => {
    const z = store.get().zoom;
    if (tracksView.zoom !== z) tracksView.zoom = z;
  }, []);

  // the gesture under way ends with the component
  useEffect(() => () => gesture.current?.abort(), []);

  // a link to a bar: start the view a bar before it. Else, on a page that opened again where it was
  // (a reload), the view starts scrolled as it was
  useEffect(() => {
    if (!project) return;
    const at = takeLinkedTick();
    const back = takeSightBack();
    if (at !== null) {
      tracksView.x = Math.max(0, at - ticksPerBar(meterAt(project.meter, Math.max(0, at - 1))));
      tracksView.emit();
    } else if (back) {
      tracksView.x = back.x;
      tracksView.y = back.y;
      tracksView.emit();
    }
  }, [project]);
  // how far the view is scrolled is kept for such a page (app/kept-place.ts)
  useEffect(() => tracksView.subscribe(() => tracksSeenAt(tracksView.x, tracksView.y)), []);

  /** How far the list scrolls: read as it's asked, so a gesture under way goes by the song as it is now. */
  const maxScrollY = () => {
    const s = store.get();
    return s.project ? Math.max(0, shownListHeight(s.project, showNow(s), trackHeight) - size.h) : 0;
  };
  // rows gone from under the view (tracks left out in View, or deleted): the list comes back up to its end
  const listEnd = maxScrollY();
  useLayoutEffect(() => {
    if (size.h && tracksView.y > listEnd) tracksView.scrollBy(0, 0, listEnd);
  }, [listEnd, size.h]);

  // the zoom is kept for the next launch, once the wheel or the fingers settle
  const persistZoom = (soon = false) => {
    window.clearTimeout(zoomTimer.current);
    if (!soon) {
      store.set({ zoom: tracksView.zoom });
      return;
    }
    zoomTimer.current = window.setTimeout(() => store.set({ zoom: tracksView.zoom }), 200);
  };

  useFrame(() => {
    const s = store.get();
    if (!s.project) return;
    const p = rowsSong(s.project, showNow(s));
    const tick = engine.positionTick();
    const busy = !!gesture.current || pinch.current.active;
    if (follow && !busy) {
      // a jump (a locate, a cycle wrap) is shown wherever it lands; playback pages at the right edge
      if (!Number.isNaN(lastTick.current) && Math.abs(tick - lastTick.current) > PPQ / 2)
        tracksView.reveal(tick, size.w);
      else if (s.playing) tracksView.follow(tick, size.w);
    }
    lastTick.current = tick;
    // a drag resting at an edge scrolls the view under it
    const g = gesture.current;
    if (g?.edgeScroll && g.moved && timelineBox.current) {
      const { dx, dy } = edgeScroll(g.last, timelineBox.current.getBoundingClientRect(), g.edgeScroll);
      if (dx || dy) {
        tracksView.scrollBy(dx, dy, maxScrollY());
        g.replay();
      }
    }
    // the screen's density changed (another screen, the browser zoomed): every canvas resizes
    const dpr = screenDpr();
    if (dpr !== lastDpr.current) {
      lastDpr.current = dpr;
      dirty.current = true;
    }
    if (dirty.current) {
      dirty.current = false;
      const cycle = cyclePreview.current ?? p.cycle;
      const ctx = prepare(canvas.current, size.w, size.h, true);
      if (ctx)
        drawTimeline(ctx, {
          project: p,
          cycle,
          cycleFrom: s.cycleFrom,
          show: s.show,
          selectedTrack,
          moreTracks,
          selectedRegions,
          trackHeight,
          w: size.w,
          h: size.h,
          drag: drag.current,
          automation: s.automationView ? { params: s.autoParam, preview: lanePreview.current } : null,
          names: phone,
          // (each track's place in the whole song, whatever View leaves out of the list)
          numbers: phone && s.show.trackNumbers ? rowNumbers(s.project, p) : null,
        });
      const rctx = prepare(rulerCanvas.current, rulerSize.w, rulerSize.h, true);
      // (the Arrangement lane names the markers: the ruler doesn't say them twice)
      if (rctx) drawRuler(rctx, p, cycle, s.cycleFrom, s.show.markers && !s.show.arrangement, rulerSize.w, rulerSize.h);
    }
    // what's being recorded is drawn on a layer over the timeline, each frame while there is any
    // (and once more as it ends, to clear it): nothing is drawn there the rest of the time
    const recording = liveTakes().size > 0;
    if (recording || takesDrawn.current) {
      takesDrawn.current = recording;
      const octx = prepare(overlay.current, size.w, size.h);
      if (octx) {
        octx.clearRect(0, 0, size.w, size.h);
        if (recording) drawLiveTakes(octx, p, trackHeight);
      }
    }
    // the playhead is an element of its own, moved only when it has gone a pixel
    movePlayhead(playhead.current, Math.round(tracksView.tickToX(Math.max(0, tick))), size.w, s.recording);
  });

  const onWheel = (e: WheelEvent, dx: number, dy: number) => {
    if (!store.get().project) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      tracksView.zoomAt(Math.exp(-dy * WHEEL_ZOOM), e.clientX - rect.left, ...ZOOM.tracks);
      persistZoom(true);
    } else if (e.shiftKey) tracksView.scrollBy(dy || dx, 0, maxScrollY());
    else tracksView.scrollBy(dx, dy, maxScrollY());
  };
  useWheel(timelineBox, onWheel);
  useWheel(rulerBox, onWheel);
  useWheel(listBox, (_e, _dx, dy) => {
    if (store.get().project) tracksView.scrollBy(0, dy, maxScrollY());
  });

  // the Arrangement, Chords and Tempo lanes, under the ruler, when View has them on
  const laneRows: LaneRows = {
    arrangement: show.arrangement,
    chords: show.chordLane,
    tempo: show.tempoLane,
    row: isTouch() ? LANE_TOUCH : LANE,
  };
  const lanesTall = lanesHeight(laneRows);
  if (!project || !song) return <div className="tracks" />;
  // what a drag snaps to: beats once a bar (where the view starts) is wide, else bar lines; each bar in its own time signature
  const snapTicks = (): Snap =>
    tracksView.pxPerTick * ticksPerBar(meterAt(project.meter, tracksView.x)) > 160 ? 'beat' : 'bar';

  /**
   * What's under the pointer. Region edges resize; an audio region's left edge trims its start, and
   * its top corners (the name bar) drag its fades. A finger gets a wider edge than a mouse.
   */
  const hit = (
    x: number,
    y: number,
    touch = false,
  ): { track: Track; index: number; region: Region | null; edge: Edge | null } | null => {
    const index = Math.floor((y + tracksView.y) / trackHeight);
    const track = project.tracks[index];
    // (a stack's header has no lane of its own: nothing is selected, drawn or dropped there)
    if (!track || stackRow(track)) return null;
    const tick = tracksView.xToTick(x);
    const edgePx = touch ? EDGE_TOUCH : EDGE;
    for (let i = track.regions.length - 1; i >= 0; i--) {
      const r = track.regions[i] as Region;
      if (tick >= r.start && tick <= r.start + r.length) {
        const left = tracksView.tickToX(r.start);
        const right = tracksView.tickToX(r.start + r.length);
        const top = index * trackHeight - tracksView.y + 2;
        const inHeader = y - top < Math.min(15, (trackHeight - 5) * 0.32) + 2;
        let edge: Edge | null = null;
        if (r.length * tracksView.pxPerTick > edgePx * 3) {
          if (right - x < edgePx) edge = r.audio && inHeader ? 'fadeOut' : 'right';
          else if (r.audio && x - left < edgePx) edge = inHeader ? 'fadeIn' : 'left';
        }
        return { track, index, region: r, edge };
      }
    }
    return { track, index, region: null, edge: null };
  };

  const regionMenu = (x: number, y: number, region: Region, track: Track) =>
    openMenu(x, y, [
      {
        label: region.audio ? 'Open in Audio Editor' : 'Open in Piano Roll',
        hint: 'double-click',
        onSelect: () => openInEditor(track.id, region.id),
      },
      { label: 'Split at playhead', hint: 'Ctrl T', onSelect: splitAtPlayhead },
      { label: 'Repeat', hint: 'Ctrl R', onSelect: repeatRegions },
      { label: 'Copy', hint: 'Ctrl C', onSelect: () => copySelectedRegions() },
      { label: 'Cut', hint: 'Ctrl X', onSelect: () => copySelectedRegions(true) },
      region.audio
        ? { label: 'Normalize', hint: 'loudest peak to −1 dB', onSelect: () => normalizeRegion(track.id, region.id) }
        : { label: 'Quantize', hint: 'Q', onSelect: quantizeSelection },
      ...(region.audio
        ? [
            {
              label: 'Match the song to this recording…',
              hint: 'its tempo and key',
              onSelect: () => openMatch(region.id),
            },
            {
              label: 'New Sampler track from region',
              hint: 'play it from the keys',
              onSelect: () => samplerFromRegion(track.id, region.id),
            },
          ]
        : []),
      {
        label: region.muted ? 'Unmute' : 'Mute',
        onSelect: () =>
          apply(
            [{ op: 'updateRegion', track: track.id, region: region.id, patch: { muted: !region.muted } }],
            'Mute Region',
          ),
      },
      {
        label: 'Rename…',
        onSelect: () => {
          const name = window.prompt('Region name', region.name);
          if (name !== null)
            apply([{ op: 'updateRegion', track: track.id, region: region.id, patch: { name } }], 'Rename Region');
        },
      },
      { label: 'Loop cycle to region', onSelect: () => setCycle(region.start, region.start + region.length) },
      'sep',
      { label: 'Delete', hint: 'Delete', onSelect: deleteSelection },
    ]);

  /** The menu of an empty place on a lane, while regions are copied: they go there, snapped as a drag is. */
  const laneMenu = (x: number, y: number, track: Track, laneX: number) => {
    const at = snapTick(project.meter, Math.max(0, tracksView.xToTick(laneX)), snapTicks());
    const entries = pasteEntries(track.id, Math.max(0, at));
    if (entries.length) openMenu(x, y, entries);
  };

  const openInEditor = (trackId: string, regionId: string) => {
    pressedIn(true);
    store.set({ selectedTrack: trackId, selectedRegions: [regionId], editor: 'piano', mobileTab: 'editor' });
  };

  /**
   * Start a gesture on the timeline: the one under way at a time, aborted by a second finger or a
   * long press (which opens the menu for the spot), its preview cleared whichever way it ends.
   */
  const start = (e: ReactPointerEvent, o: GestureOptions) => {
    gesture.current?.abort();
    const menu = menuAt.current;
    const tap = tapAt.current;
    tapAt.current = null;
    const clear = () => {
      drag.current = null;
      lanePreview.current = null;
      cyclePreview.current = null;
      if (laneTip.current) laneTip.current.style.display = 'none';
      redraw();
    };
    const g = capture(e, {
      ...o,
      onUp: (ev, gg) => {
        gesture.current = null;
        o.onUp?.(ev, gg);
        if (!gg.moved) tap?.();
      },
      onAbort: () => {
        gesture.current = null;
        clear();
        o.onAbort?.();
      },
      onLongPress: menu ? (ev) => menu(ev) : undefined,
    });
    gesture.current = g;
    return g;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const touch = e.pointerType === 'touch';
    // a finger landing while the view still coasts from a flick catches it, as on a page: it
    // scrolls on from there and selects nothing
    if (tracksView.stopFling() && touch) {
      lastTap.current = 0;
      // (what a tap or a hold does is of the press before, somewhere else)
      menuAt.current = null;
      tapAt.current = null;
      panDrag(e);
      return;
    }
    const h = hit(x, y, touch);
    const now = performance.now();
    const doubleTap = now - lastTap.current < DOUBLE_TAP_MS;
    lastTap.current = now;
    menuAt.current = null;
    if (automationView && h) {
      onLane(e, x, y, h.track, h.index, doubleTap);
      return;
    }
    if (isMenuPress(e)) {
      if (h?.region) {
        // (pressed again, they're what's meant: region-choice.ts)
        if (selectedRegions.has(h.region.id)) store.set({ selectedRegions: [...selectedRegionsList] });
        else store.set({ selectedRegions: [h.region.id], selectedTrack: h.track.id });
        regionMenu(e.clientX, e.clientY, h.region, h.track);
      } else if (h) laneMenu(e.clientX, e.clientY, h.track, x);
      return;
    }
    if (!h) {
      store.set({ selectedRegions: [] });
      if (touch) panDrag(e);
      return;
    }
    // (a finger may only be scrolling by; a tap or a press on a region selects it below, and then it's meant)
    selectTrack(h.track.id, false);
    if (!h.region) {
      if (tool === 'pencil' || (doubleTap && !touch)) {
        createRegionAt(h.track.id, tracksView.xToTick(x));
        return;
      }
      store.set({ selectedRegions: [] });
      // (a finger's second tap makes the region once it lifts: a swipe straight after a tap scrolls)
      // (and one held there, while regions are copied, opens the menu that pastes them)
      const pastes = touch && !!heldRegions();
      if (pastes) menuAt.current = (ev) => laneMenu(ev.clientX, ev.clientY, h.track, x);
      if (doubleTap && touch) panDrag(e, () => createRegionAt(h.track.id, tracksView.xToTick(x)));
      else if (touch) panDrag(e, pastes ? () => {} : undefined);
      else marqueeDrag(e, x, y);
      return;
    }
    const region = h.region;
    if (tool === 'eraser') {
      apply([{ op: 'removeRegion', track: h.track.id, region: region.id }], 'Delete Region');
      return;
    }
    if (doubleTap) {
      // a mouse's second press opens the region. A finger's second tap opens it once it lifts: a tap
      // that selects a region and a drag straight after it move the region
      if (!touch) {
        openInEditor(h.track.id, region.id);
        return;
      }
      if (selectedRegions.has(region.id)) tapAt.current = () => openInEditor(h.track.id, region.id);
    }
    // A finger on a region that isn't selected scrolls the view, as it does on the lane beside it:
    // a tap selects the region, and a selected region is the one a finger moves, trims and fades.
    // On a phone the timeline is mostly regions, and a scroll that happened to begin on one carried
    // it off to another bar or another track.
    if (touch && !selectedRegions.has(region.id)) {
      const select = () => store.set({ selectedRegions: [region.id] });
      menuAt.current = (ev) => {
        select();
        regionMenu(ev.clientX, ev.clientY, region, h.track);
      };
      panDrag(e, select);
      return;
    }
    let selection = selectedRegionsList;
    if (e.shiftKey) {
      selection = selectedRegions.has(region.id)
        ? selection.filter((id) => id !== region.id)
        : [...selection, region.id];
    } else if (!selectedRegions.has(region.id)) selection = [region.id];
    store.set({ selectedRegions: [...selection] });
    // a finger held on the region opens its menu
    menuAt.current = (ev) => regionMenu(ev.clientX, ev.clientY, region, h.track);
    if (h.edge === 'right') resizeDrag(e, region, h.track, e.altKey && !!region.audio);
    else if (h.edge === 'left') trimStartDrag(e, region, h.track);
    else if (h.edge === 'fadeIn' || h.edge === 'fadeOut') fadeDrag(e, region, h.track, h.edge);
    else moveDrag(e, selection, e.altKey);
  };

  /** Automation: add a point (click), move one (drag), delete one (double-click or its menu). */
  const onLane = (e: ReactPointerEvent, x: number, y: number, track: Track, index: number, doubleTap: boolean) => {
    selectTrack(track.id);
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const target = targetOf(project, track, store.get().autoParam[track.id] ?? 'volume');
    const lane = trackLane(track, target.param);
    const points = (lane?.points ?? []).map((p): [number, number] => [p[0], p[1]]);
    const g = laneGeometry(index, trackHeight, tracksView.y);
    const toY = (v: number) => g.top + (1 - norm(track.channel, target, v)) * g.height;
    const fromY = (py: number) => denorm(track.channel, target, 1 - (py - g.top) / g.height);
    const hit = pointAt(points, x, y, tracksView, toY, e.pointerType === 'touch' ? 16 : 10);
    const commit = (pts: [number, number][], label: string) =>
      apply([{ op: 'setAutomation', target: track.id, param: target.param, points: pts }], label);
    const menu = (cx: number, cy: number) =>
      openMenu(cx, cy, [
        ...(hit >= 0
          ? [
              {
                label: 'Delete point',
                onSelect: () =>
                  commit(
                    points.filter((_, i) => i !== hit),
                    'Delete Point',
                  ),
              },
            ]
          : []),
        {
          label: `Clear ${target.name} automation`,
          disabled: !points.length,
          onSelect: () => commit([], 'Clear Automation'),
        },
      ]);
    if (isMenuPress(e)) {
      menu(e.clientX, e.clientY);
      return;
    }
    const touch = e.pointerType === 'touch';
    if (hit >= 0 && doubleTap) {
      const remove = () =>
        commit(
          points.filter((_, i) => i !== hit),
          'Delete Point',
        );
      // a mouse's second press deletes the point. A finger's second tap does once it lifts: a tap on
      // a point and a drag straight after it move the point
      if (!touch) {
        remove();
        return;
      }
      tapAt.current = remove;
    }
    const grid = DIVISIONS[store.get().grid] ?? 240;
    let working = points;
    let at = hit;
    if (at < 0) {
      const tick = Math.max(0, quantize(tracksView.xToTick(x), grid));
      at = working.findIndex((p) => p[0] > tick);
      if (at < 0) at = working.length;
      working = [...working.slice(0, at), [tick, fromY(y)], ...working.slice(at)];
    }
    // A finger on a lane, away from its points, scrolls the view, as it does with the lanes hidden:
    // a tap puts a point there, and a point is what a finger drags. With the lanes showing, a scroll
    // over the tracks used to leave a point wherever it began.
    if (touch && hit < 0) {
      const added = working;
      menuAt.current = (ev) => menu(ev.clientX, ev.clientY);
      panDrag(e, () => commit(added, 'Add Automation Point'));
      return;
    }
    const show = (px: number, py: number, v: number) => {
      const tip = laneTip.current;
      if (!tip) return;
      tip.style.display = 'block';
      tip.style.left = `${px + 12}px`;
      tip.style.top = `${py - 26}px`;
      tip.textContent = `${target.name}: ${formatValue(target, v)}`;
    };
    lanePreview.current = { track: track.id, param: target.param, points: working };
    show(x, y, (working[at] as [number, number])[1]);
    redraw();
    menuAt.current = (ev) => menu(ev.clientX, ev.clientY);
    start(e, {
      onMove: (ev) => {
        const px = ev.clientX - rect.left;
        const py = ev.clientY - rect.top;
        const lo = at > 0 ? (working[at - 1] as [number, number])[0] : 0;
        const hi = at < working.length - 1 ? (working[at + 1] as [number, number])[0] : Number.POSITIVE_INFINITY;
        const raw = ev.shiftKey ? Math.round(tracksView.xToTick(px)) : quantize(tracksView.xToTick(px), grid);
        const tick = Math.max(lo, Math.min(hi, Math.max(0, raw)));
        const v = fromY(py);
        working = working.map((p, i): [number, number] => (i === at ? [tick, v] : p));
        lanePreview.current = { track: track.id, param: target.param, points: working };
        show(px, py, v);
        redraw();
      },
      onUp: (_ev, g) => {
        if (laneTip.current) laneTip.current.style.display = 'none';
        lanePreview.current = null;
        redraw();
        // (a point pressed and let go where it was hasn't moved: that is no step to undo)
        if (hit >= 0 && !g.moved) return;
        commit(working, hit >= 0 ? 'Move Automation Point' : 'Add Automation Point');
      },
    });
  };

  /** A finger scrolling the timeline, as a phone scrolls a page (TouchPan): a flick carries on after it lifts. */
  const panDrag = (e: ReactPointerEvent, onTap?: () => void) => {
    const pan = new TouchPan(tracksView, 'xy', maxScrollY, e);
    start(e, {
      // over a region the finger may also rest for its menu: a wobble isn't a move (the gesture's own threshold)
      threshold: onTap ? undefined : 0,
      onMove: (ev) => pan.move(ev),
      onUp: (ev) => {
        pan.end(ev.timeStamp);
        // (a scroll isn't the first tap of a double tap: a second swipe soon after makes no region)
        if (pan.panned) lastTap.current = 0;
        else onTap?.();
      },
    });
  };

  const marqueeDrag = (e: ReactPointerEvent, x0: number, y0: number) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    start(e, {
      edgeScroll: 'xy',
      onMove: (ev) => {
        drag.current = {
          regions: new Map(),
          marquee: { x0, y0, x1: ev.clientX - rect.left, y1: ev.clientY - rect.top },
        };
        redraw();
      },
      onUp: () => {
        const mq = drag.current?.marquee;
        drag.current = null;
        redraw();
        if (!mq) return;
        const t0 = tracksView.xToTick(Math.min(mq.x0, mq.x1));
        const t1 = tracksView.xToTick(Math.max(mq.x0, mq.x1));
        const r0 = Math.floor((Math.min(mq.y0, mq.y1) + tracksView.y) / trackHeight);
        const r1 = Math.floor((Math.max(mq.y0, mq.y1) + tracksView.y) / trackHeight);
        const ids: string[] = [];
        project.tracks.forEach((t, i) => {
          if (i < r0 || i > r1) return;
          for (const r of t.regions) if (r.start < t1 && r.start + r.length > t0) ids.push(r.id);
        });
        store.set({ selectedRegions: ids });
      },
    });
  };

  /** The row a region lands on: the nearest one of its own kind (audio stays on audio tracks). */
  const rowFor = (from: number, dRow: number, kind: Track['kind']): number => {
    const want = Math.max(0, Math.min(project.tracks.length - 1, from + dRow));
    for (let d = 0; d < project.tracks.length; d++) {
      for (const i of [want - d, want + d]) {
        const t = project.tracks[i];
        if (t && t.kind === kind && !stackRow(t) && (d === 0 || (dRow < 0 ? i <= from : i >= from))) return i;
      }
    }
    return from;
  };

  /**
   * Regions let go of on other tracks by a finger, which has no Alt to say that a copy is meant: a menu
   * asks, under the row the finger is on (theirs may be out of sight: the nearest track of their kind, or one
   * the drag scrolled past), and they're shown there until it's answered. Closed, nothing has moved.
   */
  const askDrop = (
    x: number,
    y: number,
    regions: Map<string, RegionPreview>,
    moves: readonly (RegionMove & { stays: boolean; name: string })[],
  ) => {
    const box = timelineBox.current?.getBoundingClientRect();
    if (!box) return;
    drag.current = { regions, asks: true };
    redraw();
    const row = Math.floor((y - box.top + tracksView.y) / trackHeight);
    // (one of several with no track of its kind to go to is where it was)
    const going = moves.filter((m) => !m.stays);
    const [first] = going;
    const what = going.length === 1 && first ? first.name : `${going.length} regions`;
    const to = going.every((m) => m.to === first?.to) && project.tracks.find((t) => t.id === first?.to)?.name;
    openMenu(
      x,
      box.top + (row + 1) * trackHeight - tracksView.y + 4,
      [
        { heading: to ? `${what} to ${to}` : what },
        { label: 'Move here', onSelect: () => dropRegions(moves, false) },
        // (one that stays isn't put on itself)
        { label: 'Copy here', onSelect: () => dropRegions(going, true) },
      ],
      () => {
        drag.current = null;
        redraw();
      },
    );
  };

  const moveDrag = (e: ReactPointerEvent, ids: string[], copy: boolean) => {
    const asks = e.pointerType === 'touch' && !copy;
    const startX = e.clientX;
    const startY = e.clientY;
    const snap = snapTicks();
    const originals = ids.map((id) => findRegion(project, id)).filter((x): x is NonNullable<typeof x> => !!x);
    start(e, {
      edgeScroll: 'xy',
      onMove: (ev, g) => {
        if (!g.moved) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const dTick = snapMove(project.meter, originals[0]?.region.start ?? 0, dx / tracksView.pxPerTick, snap);
        const dRow = Math.round(dy / trackHeight);
        const preview = new Map<string, { start: number; length: number; trackIndex: number }>();
        for (const { track, region } of originals) {
          const row = rowFor(project.tracks.indexOf(track), dRow, track.kind);
          preview.set(region.id, { start: Math.max(0, region.start + dTick), length: region.length, trackIndex: row });
        }
        drag.current = { regions: preview, asks };
        redraw();
      },
      onUp: (ev, g) => {
        const preview = drag.current?.regions;
        drag.current = null;
        redraw();
        if (!g.moved || !preview) return;
        const moves = originals.flatMap(({ track, region }) => {
          const p = preview.get(region.id);
          if (!p) return [];
          const to = project.tracks[p.trackIndex] ?? track;
          const stays = to.id === track.id && p.start === region.start;
          return [{ from: track.id, to: to.id, region: region.id, start: p.start, stays, name: nameOf(region) }];
        });
        if (asks && moves.some((m) => m.from !== m.to)) askDrop(ev.clientX, ev.clientY, preview, moves);
        else dropRegions(moves, copy);
      },
    });
  };

  /** The right edge: longer or shorter; on an audio region with Alt (Option on a Mac), time-stretched. */
  const resizeDrag = (e: ReactPointerEvent, region: Region, track: Track, stretch: boolean) => {
    const startX = e.clientX;
    const snap = snapTicks();
    const clip = region.audio;
    const trackIndex = project.tracks.indexOf(track);
    start(e, {
      edgeScroll: 'x',
      onMove: (ev) => {
        const length = snapSpan(
          project.meter,
          region.start,
          region.length + (ev.clientX - startX) / tracksView.pxPerTick,
          snap,
        );
        const next: RegionPreview = clip
          ? { start: region.start, trackIndex, ...trimEnd(project, region, clip, length, stretch) }
          : { start: region.start, length, trackIndex };
        drag.current = { regions: new Map([[region.id, next]]) };
        redraw();
      },
      onUp: () => {
        const p = drag.current?.regions.get(region.id);
        drag.current = null;
        redraw();
        if (!p) return;
        const stretched = !!p.audio && p.audio.stretch !== clip?.stretch;
        if (p.length === region.length && !stretched) return;
        apply(
          [
            {
              op: 'updateRegion',
              track: track.id,
              region: region.id,
              patch: p.audio ? { length: p.length, audio: p.audio } : { length: p.length },
            },
          ],
          stretched ? 'Time Stretch' : 'Resize Region',
        );
      },
    });
  };

  /** An audio region's left edge: starts later (or earlier, as far as the recording goes). */
  const trimStartDrag = (e: ReactPointerEvent, region: Region, track: Track) => {
    const clip = region.audio;
    if (!clip) return;
    const startX = e.clientX;
    const snap = snapTicks();
    const trackIndex = project.tracks.indexOf(track);
    start(e, {
      edgeScroll: 'x',
      onMove: (ev) => {
        const start = snapTick(project.meter, region.start + (ev.clientX - startX) / tracksView.pxPerTick, snap);
        drag.current = { regions: new Map([[region.id, { trackIndex, ...trimStart(project, region, clip, start) }]]) };
        redraw();
      },
      onUp: () => {
        const p = drag.current?.regions.get(region.id);
        drag.current = null;
        redraw();
        if (!p?.audio || p.start === region.start) return;
        apply(
          [
            {
              op: 'updateRegion',
              track: track.id,
              region: region.id,
              patch: { start: p.start, length: p.length, audio: p.audio },
            },
          ],
          'Trim Region',
        );
      },
    });
  };

  /** Dragging a fade's corner. */
  const fadeDrag = (e: ReactPointerEvent, region: Region, track: Track, which: 'fadeIn' | 'fadeOut') => {
    const clip = region.audio;
    if (!clip) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const trackIndex = project.tracks.indexOf(track);
    start(e, {
      edgeScroll: 'x',
      onMove: (ev) => {
        const audio = fadeTo(project, region, clip, which, tracksView.xToTick(ev.clientX - rect.left));
        drag.current = {
          regions: new Map([[region.id, { start: region.start, length: region.length, trackIndex, audio }]]),
        };
        redraw();
      },
      onUp: () => {
        const p = drag.current?.regions.get(region.id);
        drag.current = null;
        redraw();
        if (!p?.audio) return;
        apply([{ op: 'updateRegion', track: track.id, region: region.id, patch: { audio: p.audio } }], 'Fade');
      },
    });
  };

  // ruler: top half sets or moves the cycle, bottom half moves the playhead (on a phone, a finger
  // moves the playhead anywhere but at the cycle's edges: rulerHold; held still first, it draws a new cycle)
  const onRulerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // the ruler has no menu: a right-click (or a wheel's click) does nothing here, as on the editors' rulers
    if (e.button !== 0 || isMenuPress(e)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tick = tracksView.xToTick(x);
    const snap = snapTicks();
    const finger = phone && e.pointerType === 'touch';
    const playheadAt = (px: number) => locate(snapTick(project.meter, tracksView.xToTick(px), 'beat'));
    menuAt.current = null;
    const c = project.cycle;
    const edges = { x0: tracksView.tickToX(c.start), x1: tracksView.tickToX(c.end) };
    const mode = rulerHold(x, y, rect.height, edges, finger);
    if (mode === 'playhead') {
      playheadAt(x);
      // A phone's ruler has no strip a finger could aim at to draw a cycle in, so the finger holds
      // still first: then, drawn along, it draws a new cycle from where it held. Moved before that,
      // it moves the playhead, as a mouse does
      let from: number | null = null;
      let drawn: { start: number; end: number } | null = null;
      let hold = 0;
      const g = start(e, {
        threshold: finger ? undefined : 0,
        onMove: (ev, gg) => {
          if (from === null) {
            if (gg.moved) window.clearTimeout(hold);
            playheadAt(ev.clientX - rect.left);
            return;
          }
          const t = snapTick(project.meter, tracksView.xToTick(ev.clientX - rect.left), snap);
          // (a finger that only trembles where it held hasn't drawn anything)
          if (!drawn && t === from) return;
          drawn = drawnCycle(from, t, snapLength(project.meter, from, snap));
          cyclePreview.current = { on: true, ...drawn };
          redraw();
        },
        onUp: () => {
          window.clearTimeout(hold);
          if (from === null) return;
          cyclePreview.current = null;
          redraw();
          if (drawn) setCycle(drawn.start, drawn.end);
        },
        onAbort: () => window.clearTimeout(hold),
      });
      if (finger)
        hold = window.setTimeout(() => {
          if (g.moved) return;
          from = snapTick(project.meter, tracksView.xToTick(g.last.clientX - rect.left), snap);
          g.edgeScroll = 'x';
          navigator.vibrate?.(10);
          // the cycle begins under the finger, a grid step long, so the hold is seen to have taken
          cyclePreview.current = { on: true, ...drawnCycle(from, from, snapLength(project.meter, from, snap)) };
          redraw();
        }, LONG_PRESS_MS);
      return;
    }
    const meter = project.meter;
    const anchor = snapTick(meter, tick, snap);
    // (a step of the grid where each end is: a bar or a beat of its own bar)
    const len = (at: number) => snapLength(meter, at, snap);
    let next = { start: c.start, end: c.end };
    start(e, {
      // a finger's edge is a drag only once it travels: a tap there moves the playhead (onUp)
      threshold: finger ? undefined : 0,
      onMove: (ev, g) => {
        if (!g.moved) return;
        const raw = tracksView.xToTick(ev.clientX - rect.left);
        const t = snapTick(meter, raw, snap);
        if (mode === 'start') next = { start: Math.min(t, c.end - len(c.end - 1)), end: c.end };
        else if (mode === 'end') next = { start: c.start, end: Math.max(t, c.start + len(c.start)) };
        else if (mode === 'move') {
          const d = evenBars(meter) ? t - anchor : snapMove(meter, c.start, raw - tick, snap);
          next = { start: Math.max(0, c.start + d), end: Math.max(len(0), c.end + d) };
        } else next = drawnCycle(anchor, t, len(anchor));
        // drawn in place of the song's cycle until release: one undo step, no store writes per pixel
        cyclePreview.current = { on: true, ...next };
        redraw();
      },
      onUp: (_ev, g) => {
        cyclePreview.current = null;
        redraw();
        if (finger && !g.moved) {
          playheadAt(x);
          return;
        }
        if (mode === 'new' && next.start === c.start && next.end === c.end) {
          apply([{ op: 'setProject', patch: { cycle: { ...c, on: !c.on } } }], 'Cycle');
          return;
        }
        setCycle(next.start, next.end);
      },
    });
  };

  const zoomBy = (factor: number) => {
    tracksView.zoomAt(factor, 0, ...ZOOM.tracks);
    persistZoom();
  };

  /** Two fingers spread up and down `span` apart, `cy` down the lanes: the rows grow with them. */
  const rowsBy = (span: number, cy: number) => {
    const s = store.get();
    if (!s.project) return;
    if (!pinchRows.current) {
      pinchRows.current = { span, row: rowHeight(s.trackHeight) };
      return;
    }
    const old = rowHeight(s.trackHeight);
    const row = pinchedRow(pinchRows.current.row, pinchRows.current.span, span);
    if (row === old) return;
    // the row between the fingers stays between them
    const y = ((tracksView.y + cy) * row) / old - cy;
    store.set({ trackHeight: row });
    tracksView.scrollBy(0, y - tracksView.y, Math.max(0, shownListHeight(s.project, showNow(s), row) - size.h));
  };

  const headerWidth = phone ? RAIL : layout === 'tablet' ? 210 : 230;
  // (each stack's colour, as its header has it: its tracks' rows carry it down their left edge)
  const stackColors = new Map(project.tracks.filter((t) => stackRow(t)).map((t) => [t.stack as string, t.color]));
  const listMax = maxScrollY();
  const peekIndex = peek ? project.tracks.findIndex((t) => t.id === peek) : -1;
  const peekTrack = project.tracks[peekIndex];
  // (the selected track, whichever it is: one View leaves out of the rows can still be selected, from the Score say)
  const docked = layout === 'phone-portrait' ? song.tracks.find((t) => t.id === selectedTrack) : undefined;
  const showHidden = () => store.set((s) => ({ show: { ...s.show, inactiveTracks: true } }));
  const hiddenNote = `${hidden} inactive ${hidden === 1 ? 'track' : 'tracks'} hidden`;

  return (
    <div
      className={`tracks${phone ? ' rail' : ''}${drawer ? ' drawer-open' : ''}${docked ? ' docked' : ''}`}
      style={{
        ['--headers' as string]: `${headerWidth}px`,
        ['--drawer' as string]: `${DRAWER}px`,
        ['--lanes' as string]: `${lanesTall}px`,
      }}
    >
      <div className="tracks-toolbar">
        {lanesTall > 0 && <SongLaneHeads rows={laneRows} short={phone && !drawer} />}
        {phone && (
          <button
            type="button"
            className={`btn icon${drawer ? ' on' : ''}`}
            title={drawer ? 'Put the track headers away' : 'Track headers: names, mute, solo and record'}
            aria-expanded={drawer}
            onClick={() => setDrawer(!drawer)}
          >
            {drawer ? <PanelLeftClose /> : <PanelLeftOpen />}
          </button>
        )}
        {(!phone || drawer) && (
          <>
            <button
              type="button"
              className="btn icon"
              title="New track (Alt Ctrl N)"
              onClick={(e) => openMenuAt(e.currentTarget, newTrackMenu())}
            >
              <Plus />
            </button>
            {!phone && (
              <div className="seg tool-seg">
                {(
                  [
                    ['pointer', <MousePointer2 key="p" />, 'Pointer'],
                    ['pencil', <Pencil key="c" />, 'Pencil: click to make a region'],
                    ['eraser', <Eraser key="e" />, 'Eraser'],
                  ] as const
                ).map(([t, icon, title]) => (
                  <button
                    key={t}
                    type="button"
                    className={`btn icon${tool === t ? ' on' : ''}`}
                    title={title}
                    onClick={() => store.set({ tool: t })}
                  >
                    {icon}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className={`btn icon${automationView ? ' on' : ''}`}
              style={
                automationView
                  ? { background: 'linear-gradient(180deg, #ffe08a, #ffd166)', color: '#1c1505' }
                  : undefined
              }
              title="Automation (A): draw how volume, pan, sends and plugins move"
              onClick={() => store.set({ automationView: !automationView })}
            >
              <Activity />
            </button>
            <span className="grow" />
            <button type="button" className="btn ghost icon" title="Zoom out (Ctrl wheel)" onClick={() => zoomBy(0.7)}>
              <ZoomOut />
            </button>
            <button type="button" className="btn ghost icon" title="Zoom in" onClick={() => zoomBy(1.4)}>
              <ZoomIn />
            </button>
          </>
        )}
      </div>
      <div className="ruler">
        <div
          className="ruler-strip"
          ref={rulerBox}
          onPointerDown={onRulerDown}
          onContextMenu={(e) => e.preventDefault()}
          title="Top: drag to set the cycle. Bottom: click to move the playhead"
        >
          <canvas ref={rulerCanvas} />
        </div>
        {lanesTall > 0 && <SongLanes view={tracksView} rows={laneRows} onWheel={onWheel} />}
      </div>
      <div
        className="track-list"
        ref={(el) => {
          listBox.current = el;
          shownList = el;
        }}
        // the headers move with the view, never by the browser's own scrolling: a header the keyboard
        // reaches below the fold is brought into view by the view, so its lane comes with it
        onFocus={(e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>('.track-row');
          if (!row || !(e.target as HTMLElement).matches(':focus-visible')) return;
          const by = revealBy(row.offsetTop, row.offsetHeight, tracksView.y, e.currentTarget.clientHeight);
          if (by) tracksView.scrollBy(0, by, listMax);
        }}
        onScroll={(e) => {
          // (a browser that scrolled the box anyway, to show what took the keyboard: put it back)
          if (e.currentTarget.scrollTop) e.currentTarget.scrollTop = 0;
        }}
      >
        <div className="track-list-inner" ref={listInner}>
          {project.tracks.map((t, i) => {
            const head = stackRow(t);
            return head ? (
              <StackRow
                key={t.id}
                id={t.id}
                stack={head.stack}
                open={head.open}
                color={t.color}
                top={i * trackHeight}
                height={trackHeight}
                fold={fold}
                maxScrollY={listMax}
              />
            ) : (
              <TrackRow
                key={t.id}
                track={t}
                top={i * trackHeight}
                height={trackHeight}
                selected={t.id === selectedTrack || moreTracks.includes(t.id)}
                fold={fold}
                maxScrollY={listMax}
                // (its place in the song, whatever View leaves out of the list)
                number={(song?.tracks.indexOf(t) ?? i) + 1}
                {...(t.stack ? { stackColor: stackColors.get(t.stack) ?? t.color } : {})}
              />
            );
          })}
          <button
            type="button"
            className={`btn ghost new-track${fold === 'rail' ? ' on-rail' : ''}`}
            title="New track"
            aria-label={fold === 'rail' ? 'New track' : undefined}
            style={{ top: project.tracks.length * trackHeight + 8 }}
            onClick={(e) => openMenuAt(e.currentTarget, newTrackMenu())}
          >
            <Plus /> {fold !== 'rail' && 'New track'}
          </button>
          {hidden > 0 && (
            // the tracks View leaves out (Inactive tracks): said under the list, with the way to see them again
            <button
              type="button"
              className={`btn ghost hidden-tracks${fold === 'rail' ? ' on-rail' : ''}`}
              title={`${hiddenNote}: show ${hidden === 1 ? 'it' : 'them'} (View › Inactive tracks)`}
              aria-label={fold === 'rail' ? `${hiddenNote}: show ${hidden === 1 ? 'it' : 'them'}` : undefined}
              style={{ top: project.tracks.length * trackHeight + 8 }}
              onClick={showHidden}
            >
              <EyeOff /> {fold !== 'rail' && hiddenNote}
            </button>
          )}
        </div>
      </div>
      <div
        className="timeline"
        ref={timelineBox}
        onPointerDown={(e) => {
          // a second finger turns whatever the first was doing into a pinch
          if (pinch.current.down(e)) {
            gesture.current?.abort();
            return;
          }
          if (pinch.current.active) return;
          onPointerDown(e);
        }}
        onPointerMove={(e) => {
          const z = pinch.current.move(e);
          if (z) {
            const rect = e.currentTarget.getBoundingClientRect();
            // on a phone, fingers one above the other set the rows' height (nothing on them needs
            // them tall); side by side, as everywhere, they zoom in time
            if (pinchAxis.current === null) pinchAxis.current = phone ? pinchAxisOf(z.dx, z.dy) : 'x';
            if (pinchAxis.current === 'y') rowsBy(z.dy, z.y - rect.top);
            else tracksView.zoomAt(z.factor, z.x - rect.left, ...ZOOM.tracks);
          } else if (e.pointerType !== 'touch') {
            const rect = e.currentTarget.getBoundingClientRect();
            const h = hit(e.clientX - rect.left, e.clientY - rect.top);
            e.currentTarget.style.cursor =
              h?.edge === 'fadeIn' || h?.edge === 'fadeOut'
                ? 'crosshair'
                : h?.edge
                  ? e.altKey && h.region?.audio && h.edge === 'right'
                    ? 'col-resize'
                    : 'ew-resize'
                  : tool === 'pencil' && !h?.region
                    ? 'copy'
                    : 'default';
          }
        }}
        onPointerUp={(e) => {
          if (pinch.current.up(e)) {
            // the fingers lifting are not a tap, and the zoom they settled on is kept
            lastTap.current = 0;
            if (pinchAxis.current === 'x') persistZoom();
            pinchAxis.current = null;
            pinchRows.current = null;
          }
        }}
        onPointerCancel={(e) => {
          if (pinch.current.up(e)) {
            lastTap.current = 0;
            pinchAxis.current = null;
            pinchRows.current = null;
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files];
          if (!files.length) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          const h = hit(e.clientX - rect.left, e.clientY - rect.top);
          const tick = Math.max(0, snapTick(project.meter, tracksView.xToTick(e.clientX - rect.left), snapTicks()));
          void importAudio(files, h?.track.kind === 'audio' ? h.track.id : null, tick);
        }}
      >
        <canvas ref={canvas} />
        <canvas ref={overlay} style={{ pointerEvents: 'none' }} />
        {drawer && (
          // the lanes under the drawer: a press here puts it away, and goes no further
          <div
            className="drawer-scrim"
            onPointerDown={(e) => {
              e.stopPropagation();
              setDrawer(false);
            }}
          />
        )}
        <div ref={playhead} className="playhead" />
        <div ref={laneTip} className="lane-tip" />
        {/* (the song's own tracks: a closed stack's row stands in for its tracks and has no regions of its own) */}
        {song?.tracks.every((t) => t.regions.length === 0) && (
          <div className="empty-hint">
            <div>
              {isTouch()
                ? 'Double-tap a lane to make a region,'
                : 'Double-click a lane (or use the pencil) to make a region,'}
              <br />
              press <kbd>R</kbd> and play your keyboard to record, or drop audio files here.
            </div>
          </div>
        )}
      </div>
      {peekTrack && <RailPeek track={peekTrack} top={peekIndex * trackHeight - tracksView.y} height={trackHeight} />}
      {docked && <TrackDock track={docked} />}
    </div>
  );
}
