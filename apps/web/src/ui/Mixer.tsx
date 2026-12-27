/** The mixer: a channel strip per track, then the buses and the master; and the plugin windows. */

import { type ChainData, chainPreset } from '@holo/agent/edits';
import {
  bandsResponse,
  kitSource,
  MONITOR_MODES,
  MONITOR_NAMES,
  type MonitorMode,
  peqBands,
  tableCurve,
} from '@holo/engine';
import {
  type Bus,
  bpmAt,
  type Channel,
  DRUM_PIECES,
  DRUM_PRESETS,
  FM6_SOUNDS,
  feedsBack,
  type Instrument,
  instrumentKey,
  macroValue,
  type Op,
  offersPerformance,
  onPerformance,
  type ParamDef,
  PEQ_BANDS,
  PEQ_PATHS,
  PEQ_TYPES,
  PLUGINS,
  type Plugin,
  type PluginDef,
  PRISM_SOUNDS,
  type Project,
  paramValue,
  pluginDef,
  type Seat,
  SPACE_FILE,
  SPACE_NAMES,
  type Stack,
  type Stage,
  SYNTH_MACROS,
  SYNTH_NOTES,
  samplerKnobValue,
  shownBuses,
  type Track,
  trackFamily,
  warmthPlace,
} from '@holo/session';
import {
  ChevronDown,
  ChevronRight,
  Headphones,
  Info,
  ListMusic,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Snowflake,
  Spline,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  memo,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  addBusWithSend,
  addPlugin,
  apply,
  beginGesture,
  busesGroupedFirst,
  endGesture,
  foldStack,
  gestureChange,
  groupBusesFirst,
  hitsToMidi,
  moveBus,
  moveShownTrack,
  referenceCandidates,
  selectTrack,
  setInstrument,
  setMonitor,
  setPerformance,
  setReference,
  toggleReference,
  toggleStreamingLevel,
  updateChannel,
  updateTrack,
} from '../app/actions.ts';
import { FROZEN_INPUT, useFreezeKind, usePlaysRender } from '../app/freeze-actions.ts';
import {
  clipboardWords,
  copyFx,
  dropPlugin,
  fxClipboard,
  PLUGIN_DRAG,
  type PluginDrag,
  pasteFx,
  pastesInto,
} from '../app/fx-clipboard.ts';
import { isPhone, isTouch, useLayout } from '../app/layout.ts';
import { measureMatch, setMatch } from '../app/match-eq.ts';
import type { LearnTarget } from '../app/midi-learn.ts';
import { choosesTrack } from '../app/region-choice.ts';
import { beginLevel, endLevel, level, muteStack, renameStack, soloStack, stackState } from '../app/stack-actions.ts';
import { store, toast, useApp } from '../app/store.ts';
import { turnIntoNotes, turnsIntoNotes } from '../app/to-notes.ts';
import { trackRows } from '../app/track-rows.ts';
import { selectedTracks, selectTrackRange, toggleTrack } from '../app/track-selection.ts';
import { addYourChain, askName, savePreset, yourPresets } from '../app/your-presets.ts';
import { engine } from '../audio/engine.ts';
import { hosted } from '../audio/hosted.ts';
import { library, libraryLookup, type PackSummary, samplerKnobDefs } from '../audio/samples.ts';
import { AutoChip, useShown } from './automation-controls.tsx';
import { commentLine } from './Comments.tsx';
import { WarmthSlot } from './ConsoleWarmth.tsx';
import { Fader, type FaderProps, formatDb, InputLevel, Knob, Meter, PanKnob, startDrag, TAP } from './controls.tsx';
import { Fm6Window } from './Fm6Window.tsx';
import {
  DelayView,
  DynamicsView,
  EnvelopeView,
  ReverbView,
  SpreadView,
  STUDIO_BANDS,
  StudioEqView,
} from './FxViews.tsx';
import { prepare, useFrame, useSize } from './frame.ts';
import { isMenuPress, MAC } from './gesture.ts';
import {
  HostedPluginWindow,
  hostedAt,
  installedMenu,
  insteadWords,
  openOwnWindow,
  statusWords,
  useHosted,
} from './HostedPlugin.tsx';
import { useHold } from './hold.ts';
import {
  Drawbars,
  FmLcd,
  instrumentGroups,
  instrumentLook,
  instrumentScene,
  STAGE_PANEL,
  synthKind,
} from './instrument-front.tsx';
import { FAMILY_STAGES, FamilyScene, SynthScene, stageCategory } from './instrument-renders.tsx';
import { KitPads, kitPadGrid, useInstrumentMap } from './KitPads.tsx';
import { PanelContext } from './knob-faces.tsx';
import { learnEntries, openLearnMenu } from './learn-menu.ts';
import {
  AmpView,
  AnalyzerView,
  AutoFilterView,
  ChordView,
  ColorBoxMeters,
  DeEsserView,
  DynEqView,
  FlangerView,
  ImagerView,
  MultibandView,
  RepeatView,
  ShaperView,
  SidechainButton,
  TamerView,
  TapeColorView,
  TransientView,
  TunerView,
  VinylColorView,
  VocoderView,
} from './MoreFxViews.tsx';
import { type MenuEntry, openMenu, openMenuAt, swallowClick } from './menu.tsx';
import { PassiveEqView } from './PassiveEq.tsx';
import { PrecisionEqView } from './PrecisionEq.tsx';
import { PrismPackWindow, PrismWindow } from './PrismWindow.tsx';
import { TapeReels, Turntable } from './plugin-art.tsx';
import { pluginLook, type Skin } from './plugin-look.ts';
import { CrushView, ReverbTailView, SaturationView } from './pro-displays.tsx';
import { PRO_FACES } from './pro-faces.tsx';
import { LAYOUTS, layoutWidth, measureLayout, ProLayout } from './pro-layout.tsx';
import { LedLadder, PresetBox, ProBar } from './pro-parts.tsx';
import { pressToReorder, useNoScrollWhileDragging } from './reorder.ts';
import { SampleWindow } from './SampleWindow.tsx';
import { useScrollCue } from './scroll-cue.ts';
import { pastSlop, sidewaysOnly, upDownOnly } from './slop.ts';
import { pluginPlace, rowProps, slotName, stripRows } from './strips.ts';
import {
  FreezeSlotButton,
  inputLabel,
  instrumentLabel,
  instrumentMenu,
  MONITOR_TITLE,
  openStackMenu,
  openTrackMenu,
  PowerChip,
  toggleMonitor,
} from './Tracks.tsx';
import { Floating, Setting, useViewport } from './window.tsx';

function pluginsOf(kind: 'audio' | 'midi'): PluginDef[] {
  return PLUGINS.filter((p) => p.kind === kind);
}

/** What the clipboard offers an empty slot's menu: the plugin or chain copied, pasted here. */
function pasteEntries(target: string, slot: 'inserts' | 'midiFx'): MenuEntry[] {
  const c = fxClipboard();
  if (!pastesInto(c, slot)) return [];
  const p = store.get().project;
  const what = clipboardWords(c);
  const mine = (slot === 'midiFx' ? p?.tracks.find((t) => t.id === target)?.midiFx : null) ?? null;
  const has = slot === 'midiFx' ? (mine?.length ?? 0) > 0 : !!channelPlugins(p, target).length;
  const automated = c.song === p?.id && c.automation.length > 0;
  return [
    { label: `Paste ${what}`, hint: c.chain && has ? 'after these' : undefined, onSelect: () => void pasteFx(target) },
    ...(c.chain && has
      ? [{ label: `Paste ${what} in place of these`, onSelect: () => void pasteFx(target, { mode: 'replace' }) }]
      : []),
    ...(automated
      ? [{ label: 'Paste with its automation', onSelect: () => void pasteFx(target, { automation: true }) }]
      : []),
    'sep',
  ];
}

/** A channel's chain (its audio effects, or a track's MIDI effects) saved as a chain of yours. */
function saveChain(target: string, slot: 'inserts' | 'midiFx'): void {
  const p = store.get().project;
  const list = slot === 'midiFx' ? (p?.tracks.find((t) => t.id === target)?.midiFx ?? []) : channelPlugins(p, target);
  const name = askName('Save this chain as one of yours', '');
  if (!name) return;
  try {
    void savePreset(chainPreset(list, slot, name));
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/** A channel's audio effects (a track's, a bus's or Stereo Out's). */
function channelPlugins(p: Project | null | undefined, target: string): Plugin[] {
  if (!p) return [];
  if (target === 'master') return p.master.inserts;
  return (
    p.tracks.find((t) => t.id === target)?.channel.inserts ??
    p.buses.find((b) => b.id === target)?.channel.inserts ??
    []
  );
}

function addPluginMenu(el: Element, target: string, slot: 'inserts' | 'midiFx'): void {
  const defs = pluginsOf(slot === 'midiFx' ? 'midi' : 'audio');
  const cats = [...new Set(defs.map((d) => d.category))];
  // the installed plugins on this computer first, then HO[LO]'s own
  const installed = installedMenu(slot === 'midiFx' ? 'midi' : 'effect', (e, on) =>
    addHostedPlugin(target, hosted.insert(e, on), slot),
  );
  // the user's own chains of this kind, ready to add (kept on the host)
  const chains = yourPresets().filter((x) => x.kind === 'chain' && x.type === slot);
  const yours: MenuEntry[] = chains.length
    ? [
        { heading: 'Your chains' },
        ...chains.map((c) => ({
          label: c.name,
          hint: `${(c.data as ChainData).plugins.length} plugins`,
          onSelect: () => addYourChain(target, c),
        })),
        'sep',
      ]
    : [];
  openMenuAt(
    el,
    [...pasteEntries(target, slot), ...yours, ...installed].concat(
      cats.flatMap((c) => [
        { heading: c },
        ...defs
          .filter((d) => d.category === c)
          .map((d) => ({ label: d.name, hint: '', onSelect: () => addPlugin(target, d.type, slot) })),
      ]),
    ),
  );
}

/** An installed plugin into a slot: its window in HO[LO] opens, and its own (where it plays here). */
function addHostedPlugin(target: string, plugin: Plugin, slot: 'inserts' | 'midiFx'): void {
  apply([{ op: 'addPlugin', target, slot, plugin }], `Add ${plugin.hosted?.plugin.name ?? 'Plugin'}`);
  store.set({ plugin: { target, id: plugin.id } });
}

/** The drag type for a plugin of a slot's kind: a drop reads it before it can read what's dragged. */
const dragType = (slot: 'inserts' | 'midiFx') => `${PLUGIN_DRAG}-${slot === 'midiFx' ? 'midi' : 'audio'}`;

/**
 * Where a dragged plugin can land (on a computer): on a slot, before it, or on a chain's "+", after the
 * rest. It moves there (its automation with it); with Alt held, a copy goes there instead.
 */
function dropProps(target: string, slot: 'inserts' | 'midiFx', index: number | undefined) {
  const accepts = (e: ReactDragEvent) => e.dataTransfer.types.includes(dragType(slot));
  return {
    onDragOver: (e: ReactDragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
      e.currentTarget.classList.add('drop-here');
    },
    onDragLeave: (e: ReactDragEvent) => e.currentTarget.classList.remove('drop-here'),
    onDrop: (e: ReactDragEvent) => {
      e.currentTarget.classList.remove('drop-here');
      if (!accepts(e)) return;
      e.preventDefault();
      let drag: PluginDrag;
      try {
        drag = JSON.parse(e.dataTransfer.getData(dragType(slot))) as PluginDrag;
      } catch {
        return;
      }
      if (drag.plugin && !e.altKey && drag.target === target) {
        // (within its own chain: its place counted without it)
        const p = store.get().project;
        const from = p ? pluginPlace(p, target, drag.plugin)?.index : undefined;
        const at = index ?? Number.POSITIVE_INFINITY;
        const final = from !== undefined && at > from ? at - 1 : at;
        if (final === from) return;
        dropPlugin(drag, target, Number.isFinite(final) ? final : undefined, false);
        return;
      }
      dropPlugin(drag, target, index, e.altKey);
    },
  };
}

/**
 * A plugin on a strip: `slot` its chain and `index` its place in it (where a plugin dragged onto it
 * lands, before it). Memoized, and it follows the song only for an installed plugin's words: a song's
 * edits leave the other plugins as they were, so a control moved draws only the slot it's in.
 */
const PluginSlot = memo(function PluginSlot({
  target,
  plugin,
  slot,
  index,
}: {
  target: string;
  plugin: Plugin;
  slot: 'inserts' | 'midiFx';
  index: number;
}) {
  const def = pluginDef(plugin.type);
  const open = () => store.set({ plugin: { target, id: plugin.id } });
  // an installed plugin: its name, where it plays and how it's doing
  const snap = useHosted();
  const h = plugin.type === 'hosted' ? plugin.hosted : undefined;
  const project = useApp((s) => (h ? s.project : null));
  const hstatus = h
    ? statusWords(
        h,
        snap.status[plugin.id],
        snap,
        insteadWords(project, target, slot === 'midiFx' ? 'midiFx' : 'insert'),
      )
    : '';
  // (asked again as the song changes: a laptop's pointer can go from a finger to a mouse)
  const touch = useApp(isTouch);
  // a finger held on it is its right-click (hold.ts): lifting it then isn't the tap that opens the window
  const hold = useHold();
  const menu = (x: number, y: number) => {
    // (the first of its list has nowhere up to go, the last nowhere down)
    const p = store.get().project;
    const at = p && pluginPlace(p, target, plugin.id);
    const midiSlot = !!p?.tracks.find((t) => t.id === target)?.midiFx.some((m) => m.id === plugin.id);
    const slot = midiSlot ? 'midiFx' : 'inserts';
    const clip = fxClipboard();
    openMenu(x, y, [
      { label: 'Open', onSelect: open },
      ...(h && hosted.plays(h)
        ? [
            {
              label: 'Open its own window',
              onSelect: () =>
                openOwnWindow({ key: plugin.id, hosted: h, owner: target, slot: 'insert' }, h.plugin.name),
            },
          ]
        : []),
      {
        label: plugin.bypass ? 'Turn on' : 'Bypass',
        onSelect: () =>
          apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { bypass: !plugin.bypass } }], 'Bypass'),
      },
      ...(turnsIntoNotes(target, plugin)
        ? [{ label: 'Turn into notes', onSelect: () => turnIntoNotes(target, plugin.id) }]
        : []),
      { label: 'Move up', disabled: !at || at.index === 0, onSelect: () => movePlugin(target, plugin.id, -1) },
      {
        label: 'Move down',
        disabled: !at || at.index === at.count - 1,
        onSelect: () => movePlugin(target, plugin.id, 1),
      },
      'sep',
      { label: 'Copy', onSelect: () => copyFx(target, [plugin.id]) },
      { label: midiSlot ? 'Copy MIDI effects' : 'Copy chain', onSelect: () => copyFx(target, null, slot) },
      {
        label: midiSlot ? 'Save MIDI effects as a chain…' : 'Save chain…',
        hint: 'yours, in every song',
        onSelect: () => saveChain(target, slot),
      },
      ...(pastesInto(clip, slot) && !clip.chain
        ? [
            {
              label: `Paste ${clipboardWords(clip)} over this`,
              onSelect: () => void pasteFx(target, { mode: 'over', over: plugin.id }),
            },
          ]
        : []),
      'sep',
      { label: 'Remove', onSelect: () => apply([{ op: 'removePlugin', target, plugin: plugin.id }], 'Remove Plugin') },
    ]);
  };
  return (
    <div
      className={`slot filled${plugin.bypass ? ' bypass' : ''}`}
      title={
        h
          ? `${h.plugin.name} (${hstatus})${plugin.bypass ? ' (bypassed)' : ''}: click to open, double-click for its own window`
          : `${def?.name ?? plugin.type}${plugin.bypass ? ' (bypassed)' : ''}: click to open, right-click or hold for more`
      }
      onDoubleClick={() => {
        if (h && hosted.plays(h))
          openOwnWindow({ key: plugin.id, hosted: h, owner: target, slot: 'insert' }, h.plugin.name);
      }}
      onPointerDown={(e) => hold.down(e, menu)}
      onClick={() => {
        if (!hold.opened) open();
      }}
      onContextMenu={(e) => hold.context(e, menu)}
      // (dragged with a mouse to another strip: moved there, or copied with Alt; a finger holds for the menu)
      draggable={!touch}
      onDragStart={(e) => {
        const drag: PluginDrag = { target, plugin: plugin.id, slot };
        e.dataTransfer.setData(dragType(slot), JSON.stringify(drag));
        e.dataTransfer.effectAllowed = 'copyMove';
      }}
      {...dropProps(target, slot, index)}
    >
      <button
        type="button"
        className="slot-power"
        tabIndex={-1}
        title="Bypass"
        aria-label={plugin.bypass ? 'Turn on' : 'Bypass'}
        onClick={(e) => {
          e.stopPropagation();
          if (hold.opened) return;
          apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { bypass: !plugin.bypass } }], 'Bypass');
        }}
      >
        <Power size={10} />
      </button>
      <span className={`grow${h && !hosted.plays(h) ? ' dim' : ''}`}>
        {h ? h.plugin.name : slotName(plugin.type, def?.name ?? plugin.type)}
      </span>
    </div>
  );
});

function movePlugin(target: string, id: string, by: number): void {
  const p = store.get().project;
  const at = p && pluginPlace(p, target, id);
  if (!at) return;
  apply([{ op: 'movePlugin', target, plugin: id, index: Math.max(0, at.index + by) }], 'Move Plugin');
}

interface StripProps {
  id: string;
  kind: 'track' | 'bus' | 'master';
  name: string;
  color: string;
  channel: Channel;
  track?: Track;
  selected?: boolean;
  /** In the mixer, a track's or a bus's strip can be dragged by its name to move it (a bus among the buses). */
  movable?: boolean;
  /** A track's place in the song, shown before its name where View › Track numbers is on. */
  number?: number;
  /** A phone's Stereo Out, kept at the mixer's left edge while the other strips scroll by. */
  pinned?: boolean;
  /** The colour of the stack a track is in: its strip is marked with it, after the stack's tab. */
  stackColor?: string;
  /**
   * A phone on its side: the strip is a row of the mixer's list, its fader lying down across the
   * row's width, and its slots, sends, stage and output opened under it (`open`) by its FX button,
   * which asks `onOpen` for itself (its id) or for none (null).
   */
  row?: boolean;
  open?: boolean;
  onOpen?: (id: string | null) => void;
}

const NO_BUSES: Bus[] = [];

/** A strip's controls: a tap on one plays its part, and leaves the tracks selected alone while several are picked. */
const STRIP_CONTROLS = 'input, select, textarea, button, [role="slider"], .slot';

/** The song's buses as the mixer shows them (bus-order.ts): the same list while neither they nor their order change. */
function useShownBuses(): Bus[] {
  const buses = useApp((s) => s.project?.buses ?? NO_BUSES);
  const order = useApp((s) => s.project?.busOrder);
  return useMemo(() => shownBuses(order ? { buses, busOrder: order } : { buses }), [buses, order]);
}

/**
 * One channel strip. Memoized: a song's edits leave the other strips' channel and track
 * objects as they were, so only the strip that changed is drawn again.
 */
const NO_TRACKS: Project['tracks'] = [];

/** A strip's fader, showing its lane's value as the song plays (and a red ring while it records). */
function ShownFader({ owner, channel, ...props }: FaderProps & { owner: string; channel: Channel }) {
  const shown = useShown(owner, channel, 'volume', props.db);
  return <Fader {...props} db={shown.value} ring={shown.recording} />;
}

/** A strip's pan, the same. */
function ShownPan({ owner, channel, ...props }: Parameters<typeof PanKnob>[0] & { owner: string; channel: Channel }) {
  const shown = useShown(owner, channel, 'pan', props.value);
  return <PanKnob {...props} value={shown.value} ring={shown.recording} />;
}

/** What each send shows now, by strip and bus: a drag starts from there. */
const shownLevels = new Map<string, number>();

/** A send's level, its lane's as the song plays (red while it records). */
function SendLevel({ owner, channel, bus, level }: { owner: string; channel: Channel; bus: string; level: number }) {
  const shown = useShown(owner, channel, `send:${bus}`, level);
  if (shown.value === level) shownLevels.delete(`${owner}|${bus}`);
  else shownLevels.set(`${owner}|${bus}`, shown.value);
  return (
    <span className="mono" style={shown.recording ? { color: 'var(--rec)' } : undefined}>
      {formatDb(shown.value)}
    </span>
  );
}

export const Strip = memo(function Strip({
  id,
  kind,
  name,
  color,
  channel,
  track,
  selected,
  movable,
  number,
  pinned,
  stackColor,
  row = false,
  open = false,
  onOpen,
}: StripProps) {
  const buses = useShownBuses();
  const monitor = useApp((s) => s.monitor);
  // (a frozen track plays its render: nothing comes in on it until it's unfrozen)
  const frozen = usePlaysRender(track?.id);
  // (frozen, out of date or freezing: the slots baked into its render frosted, its snowflake in its top slot)
  const freeze = useFreezeKind(track?.id);
  const listen = useApp((s) =>
    kind === 'master'
      ? `${s.referenceOn ? 1 : 0}|${s.reference ?? ''}|${s.streamingLevel ? 1 : 0}|${s.listenNote}`
      : '',
  );
  const [refOn, refId, streaming, listenNote] = listen.split('|') as [string, string, string, string];
  // (the song itself is what's selected: a list made afresh on every read would never settle)
  const song = useApp((s) => (kind === 'master' ? s.project : null));
  const candidates = useMemo(() => (song ? referenceCandidates(song) : NO_TRACKS), [song]);
  const show = useApp((s) => s.show);
  // (a kit's knobs show once the library knows it)
  const packs = useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
  const set = (patch: Partial<Channel>) => gestureChange([{ op: 'updateChannel', target: id, patch }]);
  // the fader has the height its row gives it (the same on every strip: see strips.ts); the slots
  // above scroll where there are more than fit, and fade at the edge that has more. In a row it lies
  // down, as long as the row's column for it is wide (the same on every row)
  const faderBox = useRef<HTMLDivElement>(null);
  const faderSize = useSize(faderBox);
  const faderLength = row ? Math.max(80, faderSize.w) : Math.max(56, faderSize.h - 2);
  const slots = useRef<HTMLDivElement>(null);
  useScrollCue(slots);
  // a finger held on a send or the stage is its right-click (hold.ts), and then drags nothing
  const hold = useHold();
  // (and whether the press on the stage dragged its distance: the click that ends it isn't a tap then)
  const stageDragged = useRef(false);
  const stageMenu = (x: number, y: number) =>
    openMenu(x, y, [
      { label: 'Seats…', onSelect: () => store.set({ stage: id }) },
      { label: 'Take it off the stage', onSelect: () => updateChannel(id, { stage: null }, 'Remove Stage') },
    ]);
  // a tap on the strip selects its track; a scroll, a fader drag or a right-click doesn't
  const press = useRef<{ x: number; y: number } | null>(null);
  // a row opened near the foot of the list is scrolled up into sight (above Stereo Out, pinned there)
  const self = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = self.current;
    const list = el?.parentElement;
    if (!row || !open || !el || !list) return;
    const box = list.getBoundingClientRect();
    const pin = list.querySelector<HTMLElement>(':scope > .strip.pinned');
    const foot = box.bottom - (pin && pin !== el ? pin.offsetHeight : 0);
    const r = el.getBoundingClientRect();
    if (r.bottom > foot) list.scrollTop += Math.min(r.bottom - foot, r.top - box.top);
  }, [row, open]);
  // in the mixer, a track's or a bus's strip's name is its handle: drag it (a finger holds it first) to move it
  const nameBar = useRef<HTMLDivElement>(null);
  useNoScrollWhileDragging(nameBar);
  // (a finger on a track's or a bus's name: its long press opens the menu itself, so the browser's menu event for it opens nothing)
  const fingerDown = useRef(false);
  // (what pressed the strip last: a finger's long press elsewhere on it is a fader's or a knob's, not its menu)
  const pointer = useRef('');
  // a track's or a bus's name, double-clicked, is typed over where it stands (Stereo Out keeps its own)
  const [renaming, setRenaming] = useState(false);
  const canceled = useRef(false);
  const rename = (typed: string) => {
    setRenaming(false);
    const to = canceled.current ? '' : typed.trim();
    canceled.current = false;
    if (!to || to === name) return;
    if (kind === 'track') updateTrack(id, { name: to }, 'Rename');
    else if (kind === 'bus') apply([{ op: 'updateBus', bus: id, patch: { name: to } }], 'Rename Bus');
  };
  // a bus's menu (a right-click on its name, or a finger held there): move it along the buses, put the
  // groups before the returns, rename it
  const busMenu = (x: number, y: number) => {
    const p = store.get().project;
    if (kind !== 'bus' || !p) return;
    const shown = shownBuses(p);
    const at = shown.findIndex((b) => b.id === id);
    openMenu(x, y, [
      { label: row ? 'Move up' : 'Move left', disabled: at <= 0, onSelect: () => moveBus(id, at - 1) },
      {
        label: row ? 'Move down' : 'Move right',
        disabled: at < 0 || at >= shown.length - 1,
        onSelect: () => moveBus(id, at + 1),
      },
      {
        label: 'Group buses first, then returns',
        disabled: busesGroupedFirst(p),
        onSelect: groupBusesFirst,
      },
      'sep',
      { label: 'Rename…', onSelect: () => setRenaming(true) },
    ]);
  };
  // a track's menu (a right-click on its strip, or a finger held on its name): its header's own
  // (Tracks.tsx), moving it along the strips. One of several selected keeps them: it's for them all
  const trackMenu = (x: number, y: number) => {
    if (kind !== 'track' || !track) return;
    if (!selectedTracks().includes(id)) selectTrack(id);
    openTrackMenu(track, x, y, { rename: () => setRenaming(true), across: !row });
  };
  // (whether a finger held on the name opened the menu: its lift is no tap on the strip then)
  const heldMenu = useRef(false);
  // the strip's parts: a strip stands them in a column, a row lays them side by side
  const sections = (
    <>
      {track?.kind === 'audio' && show.stripInstrument && (
        <div className="section">
          <span className="label">Input</span>
          <div className="slot instrument input" title="The input it records (the Inspector chooses it)">
            <span className="grow">{inputLabel(track)}</span>
            <FreezeSlotButton track={track} />
            {/* (playing its render it can't monitor: the headphones give the snowflake their room) */}
            {!(frozen && !track.audioInput?.monitor) && (
              <button
                type="button"
                className={`slot-edit mon${track.audioInput?.monitor ? ' on' : ''}`}
                title={frozen ? FROZEN_INPUT : MONITOR_TITLE}
                aria-label={`${track.name}: input monitoring`}
                aria-pressed={!!track.audioInput?.monitor}
                disabled={!!track.inactive || (frozen && !track.audioInput?.monitor)}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMonitor(track);
                }}
              >
                <Headphones size={12} />
              </button>
            )}
            {!track.inactive && (track.armed || track.audioInput?.monitor) && <InputLevel id={track.id} />}
          </div>
        </div>
      )}
      {track && track.kind !== 'audio' && show.stripInstrument && (
        <div className="section">
          <span className="label">Instrument</span>
          <div
            className="slot instrument"
            title={
              track.instrument.type === 'plugin'
                ? 'Instrument: click to change, double-click for its own window'
                : 'Instrument: click to change'
            }
            onClick={(e) =>
              openMenuAt(
                e.currentTarget,
                instrumentMenu((i, own) => setInstrument(id, i, false, own)),
              )
            }
            onDoubleClick={() => {
              const i = track.instrument;
              if (i.type === 'plugin' && hosted.plays(i))
                openOwnWindow(
                  { key: instrumentKey(track.id), hosted: i, owner: track.id, slot: 'instrument' },
                  `${track.name} · ${i.plugin.name}`,
                );
            }}
          >
            <span className="grow">{instrumentLabel(track.instrument)}</span>
            <FreezeSlotButton track={track} />
            {offersPerformance(track, packs) && <PerformanceButton track={track} />}
            {(hasKnobs(track.instrument, packs) || track.instrument.type === 'plugin') && (
              <button
                type="button"
                className="slot-edit"
                title="Its knobs"
                aria-label={`${instrumentLabel(track.instrument)}: its knobs`}
                onClick={(e) => {
                  e.stopPropagation();
                  store.set({ synth: id });
                }}
              >
                <SlidersHorizontal size={12} />
              </button>
            )}
          </div>
        </div>
      )}
      {track && track.kind !== 'audio' && show.stripMidiFx && (
        <div className="section">
          <span className="label">MIDI FX</span>
          {track.midiFx.map((p, i) => (
            <PluginSlot key={p.id} target={id} plugin={p} slot="midiFx" index={i} />
          ))}
          <div
            className="slot empty"
            title="Add a MIDI effect"
            onClick={(e) => addPluginMenu(e.currentTarget, id, 'midiFx')}
            {...dropProps(id, 'midiFx', undefined)}
          >
            +
          </div>
        </div>
      )}
      {show.stripAudioFx && (
        <div className="section">
          <span className="label">Audio FX</span>
          {/* (Console Warmth's row where it sits in the chain: before the plugins or after them) */}
          {warmthPlace(channel, kind) === 'before' && <WarmthSlot id={id} kind={kind} channel={channel} />}
          {channel.inserts.map((p, i) => (
            <PluginSlot key={p.id} target={id} plugin={p} slot="inserts" index={i} />
          ))}
          {warmthPlace(channel, kind) !== 'before' && <WarmthSlot id={id} kind={kind} channel={channel} />}
          <div
            className="slot empty"
            title="Add an effect"
            onClick={(e) => addPluginMenu(e.currentTarget, id, 'inserts')}
            {...dropProps(id, 'inserts', undefined)}
          >
            +
          </div>
        </div>
      )}
      {kind !== 'master' && show.stripSends && (
        <div className="section">
          <span className="label">Sends</span>
          {channel.sends.map((s) => {
            const bus = buses.find((b) => b.id === s.bus);
            const menu = (x: number, y: number) =>
              openMenu(x, y, [
                {
                  label: s.pre ? 'Post-fader' : 'Pre-fader',
                  onSelect: () =>
                    updateChannel(
                      id,
                      { sends: channel.sends.map((x) => (x.bus === s.bus ? { ...x, pre: !x.pre } : x)) },
                      'Send',
                    ),
                },
                {
                  label: 'Remove send',
                  onSelect: () =>
                    updateChannel(id, { sends: channel.sends.filter((x) => x.bus !== s.bus) }, 'Remove Send'),
                },
                'sep',
                ...learnEntries({ target: id, param: `send:${s.bus}` }),
              ]);
            return (
              <div
                key={s.bus}
                className="slot send drag"
                title={`Send to ${bus?.name ?? 'bus'}: drag to set the level, right-click or hold for more`}
                onPointerDown={(e) => {
                  hold.down(e, menu);
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  // (as the song plays, from where its lane has it: what's heard and shown)
                  let level = shownLevels.get(`${id}|${s.bus}`) ?? s.level;
                  // (a finger's sideways swipe scrolls the strips: the level follows it up and down;
                  // in a row, up and down scrolls the rows, and it follows the finger sideways: slop.ts)
                  const upDown = upDownOnly(e);
                  const side = sidewaysOnly(e);
                  const rise = pastSlop();
                  beginGesture('Send Level');
                  startDrag(e, {
                    onMove: (dx, dy) => {
                      if (hold.opened) return;
                      const by = upDown ? -rise(dy) : side ? rise(dx) : dx - dy;
                      if (by === 0) return;
                      level = Math.max(-60, Math.min(6, level + by * 0.25));
                      gestureChange([
                        {
                          op: 'updateChannel',
                          target: id,
                          patch: {
                            sends: channel.sends.map((x) =>
                              x.bus === s.bus ? { ...x, level: Math.round(level * 10) / 10 } : x,
                            ),
                          },
                        },
                      ]);
                    },
                    onEnd: endGesture,
                  });
                }}
                onContextMenu={(e) => hold.context(e, menu)}
              >
                <span className="grow">{bus?.name ?? 'No bus'}</span>
                <SendLevel owner={id} channel={channel} bus={s.bus} level={s.level} />
              </div>
            );
          })}
          <div
            className="slot empty"
            title="Send to a bus"
            onClick={(e) =>
              openMenuAt(e.currentTarget, [
                ...buses
                  // (never a bus that plays back into this one: a loop)
                  .filter((b) => !channel.sends.some((s) => s.bus === b.id) && !feedsBack(buses, id, b.id))
                  .map((b) => ({
                    label: b.name,
                    onSelect: () =>
                      updateChannel(
                        id,
                        { sends: [...channel.sends, { bus: b.id, level: -12, pre: false }] },
                        'Add Send',
                      ),
                  })),
                'sep' as const,
                {
                  label: 'New bus…',
                  // the bus and its send are one step, so undo takes both back together
                  onSelect: () => addBusWithSend(id, `Bus ${buses.length + 1}`, -12),
                },
              ])
            }
          >
            +
          </div>
        </div>
      )}
      {/* (the stage is a slot like the others: it scrolls with them where the strip is short) */}
      {kind !== 'master' && show.stripStage && (
        <div className="section">
          <span className="label">Stage</span>
          {channel.stage ? (
            <div
              className="slot send drag"
              title="Stage: drag to move it nearer or further back, click for its seats, right-click or hold for more"
              onPointerDown={(e) => {
                hold.down(e, stageMenu);
                if (e.button !== 0) return;
                e.stopPropagation();
                const stage = channel.stage as Stage;
                let d = stage.distance;
                // a tap opens the seats (its click, below); the distance only moves once the finger has clearly dragged
                let tx = 0;
                let ty = 0;
                let moved = false;
                stageDragged.current = false;
                // (a finger's sideways swipe scrolls the strips: the distance follows it up and down;
                // in a row it follows the finger sideways, slop.ts)
                const upDown = upDownOnly(e);
                const side = sidewaysOnly(e);
                const rise = pastSlop();
                beginGesture('Distance');
                startDrag(e, {
                  onMove: (dx, dy) => {
                    if (hold.opened) return;
                    tx += dx;
                    ty += dy;
                    const by = upDown ? -rise(dy) : side ? rise(dx) : dx - dy;
                    if (upDown || side ? by === 0 : !moved && Math.hypot(tx, ty) < TAP) return;
                    moved = true;
                    stageDragged.current = true;
                    d = Math.max(0, Math.min(1, d + by * 0.004));
                    gestureChange([
                      {
                        op: 'updateChannel',
                        target: id,
                        patch: { stage: { ...stage, distance: Math.round(d * 1000) / 1000 } },
                      },
                    ]);
                  },
                  onEnd: endGesture,
                });
              }}
              // The seats open on the click, not as the finger lifts: on a phone they're a sheet over
              // the page, and the click of a press that had already opened it landed on the sheet's
              // backdrop and closed it again. (A scroll that began on the slot is canceled by the
              // browser, and has no click.)
              onClick={() => {
                if (!stageDragged.current && !hold.opened) store.set({ stage: id });
              }}
              onContextMenu={(e) => hold.context(e, stageMenu)}
            >
              <span className="grow">Distance</span>
              <span className="mono">{Math.round(channel.stage.distance * 100)}%</span>
            </div>
          ) : (
            <div
              className="slot empty"
              title="Put it on a stage: a near and a far seat, each with its own rooms, and a distance between them"
              onClick={() => {
                updateChannel(id, { stage: newStage() }, 'Stage');
                store.set({ stage: id });
              }}
            >
              +
            </div>
          )}
        </div>
      )}
    </>
  );
  const hasOutput = kind !== 'master' ? show.stripOutput : show.stripOutput || monitor !== 'off' || refOn === '1';
  const outputs = (
    <>
      {kind !== 'master' && show.stripOutput && (
        <select
          className="select strip-output"
          value={channel.output || 'master'}
          aria-label="Output"
          title="Output"
          onChange={(e) => updateChannel(id, { output: e.target.value }, 'Output')}
        >
          <option value="master">Stereo Out</option>
          {buses
            .filter((b) => b.id === channel.output || !feedsBack(buses, id, b.id))
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
        </select>
      )}
      {kind === 'master' && (show.stripOutput || monitor !== 'off' || refOn === '1') && (
        // Listen: how you hear the mix here (after the master; a bounce never has it). Left on, it shows
        // whatever View hides, so the mix is never heard as a phone without saying so
        <select
          className={`select strip-output strip-listen${monitor !== 'off' || refOn === '1' ? ' on' : ''}`}
          value={refOn === '1' && refId ? `ref:${refId}` : monitor}
          aria-label="Listen"
          title={
            refOn === '1'
              ? `Listening to the reference: ${listenNote || 'B'} (only here, never in a bounce)`
              : monitor === 'off'
                ? 'Listen: hear the mix as one speaker, its side, or a rough stand-in for a phone, a laptop, earbuds or a car; or a reference track in its place (only here: never in a bounce)'
                : `Listening as ${MONITOR_NAMES[monitor]}: only here, never in a bounce`
          }
          onChange={(e) => {
            const v = e.target.value;
            if (v.startsWith('ref:')) setReference(true, v.slice(4));
            else {
              if (refOn === '1') setReference(false);
              setMonitor(v as MonitorMode);
            }
          }}
        >
          {MONITOR_MODES.map((m) => (
            <option key={m} value={m}>
              {LISTEN_SHORT[m]}
            </option>
          ))}
          {candidates.length > 0 && (
            <optgroup label="Reference (in place of the mix)">
              {candidates.map((t) => (
                <option key={t.id} value={`ref:${t.id}`}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
    </>
  );
  const pan = (
    <div className={`strip-pan${show.stripPan ? '' : ' off'}`}>
      <ShownPan
        owner={id}
        channel={channel}
        learn={{ target: id, param: 'pan' }}
        value={channel.pan}
        onBegin={() => beginGesture('Pan')}
        onEnd={endGesture}
        onChange={(v) => set({ pan: v })}
        bare={row}
      />
    </div>
  );
  const fader = (
    <div className="strip-fader" ref={faderBox}>
      <ShownFader
        owner={id}
        channel={channel}
        learn={kind === 'master' ? { target: 'studio', param: 'master:volume' } : { target: id, param: 'volume' }}
        db={channel.volume}
        length={faderLength}
        label={`${name} volume`}
        horizontal={row}
        noWheel={row}
        onBegin={() => beginGesture('Volume')}
        onEnd={endGesture}
        onChange={(v) => set({ volume: v })}
      />
      {row ? (
        <Meter id={id} horizontal width={Math.max(20, faderLength - 26)} height={6} />
      ) : (
        <Meter id={id} height={Math.max(40, faderLength - 8)} width={12} />
      )}
    </div>
  );
  const chips = (power: boolean) => (
    <div className={`strip-chips${show.stripButtons ? '' : ' off'}`}>
      {power && track && <PowerChip id={id} name={name} inactive={!!track.inactive} />}
      {kind === 'master' && (
        <>
          <button
            type="button"
            className={`chip listen-ab${refOn === '1' ? ' on' : ''}`}
            title={
              refOn === '1'
                ? `B: ${listenNote || 'the reference'}. Press for the mix (A)`
                : candidates.length
                  ? 'A/B: hear the reference in place of the mix, at its loudness (choose it under Listen)'
                  : 'A/B: put a released song on an audio track (muted, so it stays out of the mix) to compare with'
            }
            aria-label="A/B: the reference in place of the mix"
            aria-pressed={refOn === '1'}
            disabled={!candidates.length}
            onClick={() => toggleReference()}
          >
            A/B
          </button>
          <button
            type="button"
            className={`chip listen-streaming${streaming === '1' ? ' on' : ''}`}
            title={
              streaming === '1'
                ? `At streaming level: ${listenNote || 'as Spotify plays it'}. Press for as it is`
                : 'Hear it at streaming level: as Spotify plays it (−14 LUFS)'
            }
            aria-label="At streaming level"
            aria-pressed={streaming === '1'}
            onClick={() => toggleStreamingLevel()}
          >
            −14
          </button>
        </>
      )}
      {kind !== 'master' && (
        <>
          <button
            type="button"
            className={`chip mute${channel.mute ? ' on' : ''}`}
            title="Mute"
            aria-label={`Mute ${name}`}
            aria-pressed={channel.mute}
            disabled={!!track?.inactive}
            onClick={() => updateChannel(id, { mute: !channel.mute }, 'Mute')}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openLearnMenu(e.clientX, e.clientY, { target: id, param: 'mute' });
            }}
          >
            M
          </button>
          {kind === 'track' && (
            <button
              type="button"
              className={`chip solo${channel.solo ? ' on' : ''}`}
              title="Solo"
              aria-label={`Solo ${name}`}
              aria-pressed={channel.solo}
              disabled={!!track?.inactive}
              onClick={() => updateChannel(id, { solo: !channel.solo }, 'Solo')}
            >
              S
            </button>
          )}
        </>
      )}
      {track && <AutoChip track={track} label={name} />}
      {track && (
        <button
          type="button"
          className={`chip rec${track.armed ? ' on' : ''}`}
          title={frozen ? FROZEN_INPUT : 'Record-arm'}
          aria-label={`Record-arm ${name}`}
          aria-pressed={track.armed}
          disabled={!!track.inactive || (frozen && !track.armed)}
          onClick={() => updateTrack(id, { armed: !track.armed }, 'Arm')}
        >
          R
        </button>
      )}
    </div>
  );
  const nameBox = (
    <div
      ref={nameBar}
      className={`strip-name${movable ? ' movable' : ''}${track?.comment?.trim() ? ' has-comment' : ''}`}
      style={{ background: color }}
      title={`${
        movable && kind === 'bus'
          ? `${name}: drag to move the bus, double-click to rename, right-click or hold for more`
          : movable
            ? `${name}: drag to move the track, double-click to rename, right-click or hold for more`
            : kind === 'master'
              ? name
              : `${name}: double-click to rename`
      }${track?.comment?.trim() ? `\nComments: ${commentLine(track.comment, 120)}` : ''}`}
      onDoubleClick={() => {
        if (kind !== 'master') setRenaming(true);
      }}
      onPointerDown={(e) => {
        // (the name being typed keeps its presses: they place the caret, and move nothing)
        if (renaming) return;
        if (!movable || (e.pointerType !== 'touch' && (e.button !== 0 || isMenuPress(e)))) return;
        const strip = e.currentTarget.closest<HTMLElement>('.strip');
        const mixer = strip?.parentElement;
        if (!strip || !mixer) return;
        const bus = kind === 'bus';
        const finger = e.pointerType === 'touch';
        if (finger) fingerDown.current = true;
        // (whether a finger held still opened the menu: the click its lift makes would press an item under it)
        let held = false;
        pressToReorder(e, {
          item: strip,
          // (a track among the tracks' strips, a bus among the buses')
          items: () => [...mixer.querySelectorAll<HTMLElement>(bus ? ':scope > .strip.bus' : ':scope > .strip.track')],
          axis: row ? 'y' : 'x',
          box: mixer,
          scroll: row
            ? {
                get: () => mixer.scrollTop,
                by: (d) => {
                  mixer.scrollTop += d;
                },
              }
            : {
                get: () => mixer.scrollLeft,
                by: (d) => {
                  mixer.scrollLeft += d;
                },
              },
          // (a finger held still lifts it and opens its menu: dragging on moves it and closes the menu)
          onHold: (ev: PointerEvent) => {
            held = true;
            heldMenu.current = true;
            if (bus) busMenu(ev.clientX, ev.clientY);
            else trackMenu(ev.clientX, ev.clientY);
          },
          onEnd: (ev?: PointerEvent) => {
            fingerDown.current = false;
            if (ev && held) swallowClick();
          },
          ...(bus
            ? { onDrop: (index: number) => moveBus(id, index) }
            : {
                // (a mouse drags the track alone; a finger's hold keeps the tracks selected with it, for its menu)
                onLift: () => {
                  if (!finger || !selectedTracks().includes(id)) selectTrack(id);
                },
                onDrop: (index: number) => moveShownTrack(id, index),
              }),
        });
      }}
      // a finger's long press is the drag here and its menu, not the browser's menu
      onContextMenu={(e) => {
        if (renaming || !movable) return;
        e.preventDefault();
        if (fingerDown.current) return;
        // (a bus or a track in the mixer, not the Inspector's: moving it left or right means something there)
        if (kind === 'bus') busMenu(e.clientX, e.clientY);
        else trackMenu(e.clientX, e.clientY);
      }}
    >
      {renaming ? (
        <input
          className="input strip-rename"
          // biome-ignore lint/a11y/noAutofocus: shown because the name was double-clicked
          autoFocus
          defaultValue={name}
          aria-label={`Rename ${name}`}
          onFocus={(e) => e.currentTarget.select()}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            // (Escape leaves the name as it was: leaving the field is what sets it)
            if (e.key === 'Escape') canceled.current = true;
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
          }}
          onBlur={(e) => rename(e.currentTarget.value)}
        />
      ) : (
        <>
          {number !== undefined && <span className="num">{number}</span>}
          {name}
          {freeze !== 'live' && <Snowflake className={`strip-name-snow ${freeze}`} aria-hidden />}
        </>
      )}
    </div>
  );
  const fx = channel.inserts.length + (track && track.kind !== 'audio' ? track.midiFx.length : 0);
  const classes = `strip${row ? ' row' : ''} ${kind}${selected ? ' selected' : ''}${track?.inactive ? ' inactive' : ''}${pinned ? ' pinned' : ''}${stackColor ? ' in-stack' : ''}${freeze !== 'live' ? ` frost-${freeze}` : ''}${row && open ? ' open' : ''}`;
  // (a tap on the strip, or the row, selects its track: see press above)
  // Ctrl or ⌘ adds it to the tracks selected or takes it out, as a tap does while "Select more" is on
  // (its menu's), and Shift selects the run of them up to it: a tap on one of its controls then leaves
  // the tracks selected as they are. A right-click anywhere on it that nothing there takes is its menu
  const tapSelects = {
    onPointerDown: (e: ReactPointerEvent) => {
      press.current = e.button === 0 && !isMenuPress(e) ? { x: e.clientX, y: e.clientY } : null;
      pointer.current = e.pointerType;
      heldMenu.current = false;
    },
    onPointerUp: (e: ReactPointerEvent) => {
      const p = press.current;
      press.current = null;
      if (!p || kind !== 'track' || heldMenu.current || Math.hypot(e.clientX - p.x, e.clientY - p.y) >= TAP) return;
      // (the Mixer's strips: the Inspector's is the selected track's own)
      const picking = movable && store.get().picking;
      const adding = picking || (movable && (MAC ? e.metaKey : e.ctrlKey));
      const run = movable && e.shiftKey && !picking;
      const control = e.target instanceof Element && !!e.target.closest(STRIP_CONTROLS);
      if (!adding && !run) selectTrack(id, choosesTrack(id, control));
      else if (control) return;
      else if (run) selectTrackRange(id);
      else toggleTrack(id);
    },
    onContextMenu: (e: ReactMouseEvent) => {
      if (kind !== 'track' || !movable || e.defaultPrevented || pointer.current === 'touch') return;
      // (a field keeps the browser's own menu: copy and paste)
      if (e.target instanceof Element && e.target.closest('input, textarea')) return;
      e.preventDefault();
      trackMenu(e.clientX, e.clientY);
    },
  };
  const style = stackColor ? ({ '--stack': stackColor } as CSSProperties) : undefined;
  if (row)
    return (
      <section ref={self} className={classes} style={style} {...tapSelects} aria-label={`${name} channel strip`}>
        {nameBox}
        {/* (an inactive track's M, S and R do nothing: its on/off is the row's one button, to turn it back on) */}
        {track?.inactive ? (
          <div className={`strip-chips${show.stripButtons ? '' : ' off'}`}>
            <PowerChip id={id} name={name} inactive />
          </div>
        ) : (
          chips(false)
        )}
        {pan}
        {fader}
        <div className="db-readout">{formatDb(channel.volume)}</div>
        <button
          type="button"
          className={`chip strip-more${open ? ' on' : ''}${fx ? '' : ' none'}`}
          title={
            open
              ? 'Fold its slots away'
              : kind === 'master'
                ? 'Its plugins, and Listen'
                : 'Its instrument, plugins, sends, stage and output'
          }
          aria-label={`${name}: ${open ? 'fold its slots away' : 'its slots'}`}
          aria-expanded={open}
          onClick={() => onOpen?.(open ? null : id)}
        >
          {fx ? `${fx} FX` : 'FX'}
          {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        </button>
        {open && (
          <div className="strip-top strip-open" ref={slots}>
            {sections}
            {/* (the output, or Stereo Out's Listen, whose menu says so; a track's on/off beside it) */}
            {(hasOutput || (track && !track.inactive)) && (
              <div className="section">
                {hasOutput && kind !== 'master' && <span className="label">Output</span>}
                {hasOutput && outputs}
                {track && !track.inactive && <PowerChip id={id} name={name} inactive={false} />}
              </div>
            )}
          </div>
        )}
      </section>
    );
  return (
    <section className={classes} style={style} {...tapSelects} aria-label={`${name} channel strip`}>
      <div className="strip-top" ref={slots}>
        {sections}
      </div>
      {outputs}
      {pan}
      <div className="db-readout">{formatDb(channel.volume)}</div>
      {fader}
      {chips(true)}
      {nameBox}
    </section>
  );
});

/** Listen's modes as a strip's narrow selector shows them (its title says each in full). */
const LISTEN_SHORT: Record<MonitorMode, string> = {
  off: 'Listen',
  mono: 'Mono',
  side: 'Side',
  phone: 'Phone',
  laptop: 'Laptop',
  earbuds: 'Earbuds',
  car: 'Car',
};

/** The editor pane's height the mixer wants at least: a few of its slots, a fader with room to travel, and the name, all in view. */
const MIXER_PANE = 480;

/**
 * A stack's tab, before its tracks' strips: its arrow folds them away (on this device, as in the
 * tracks pane), its name runs up it, its level's fader (a VCA for its tracks: on top of their faders
 * without moving them, their post-fader sends following) stands in line with theirs, and M and S act
 * on its tracks together (M on its bus, when it has one: that bus's strip is among the buses, with
 * its own fader). Among the rows of a phone on its side it's a header row over its tracks' rows, the
 * same arrow, name, M and S and level, the fader lying down in line with theirs. Its menu is its
 * header's (a right-click on the tab, or a finger held on its name), and its name is typed over where
 * it stands: in a field over it, across the strips after it where the name runs up the tab.
 */
function StackTab({ stack, open, color, row = false }: { stack: Stack; open: boolean; color: string; row?: boolean }) {
  const state = useApp((s) => {
    if (!s.project) return '';
    const st = stackState(s.project, stack);
    return `${st.count}|${st.mute ? 1 : 0}|${st.solo ? 1 : 0}|${st.inactive ? 1 : 0}`;
  });
  const [count, mute, solo, inactive] = state.split('|').map(Number) as [number, number, number, number];
  const bus = useApp((s) => (stack.bus ? (s.project?.buses.find((b) => b.id === stack.bus)?.name ?? null) : null));
  const what = `${count === 1 ? '1 track' : `${count} tracks`}${bus ? `, mixed through ${bus}` : ''}`;
  const levelBox = useRef<HTMLDivElement>(null);
  const levelSize = useSize(levelBox);
  const levelLength = row ? Math.max(80, levelSize.w) : Math.max(56, levelSize.h - 2);
  const db = stack.volume ?? 0;
  const [renaming, setRenaming] = useState(false);
  const canceled = useRef(false);
  const menu = (x: number, y: number) => openStackMenu(stack, x, y, { rename: () => setRenaming(true), across: !row });
  // a finger held on its name is its right-click (hold.ts); a finger's long press elsewhere is its fader's
  const hold = useHold();
  const pointer = useRef('');
  const nameField = renaming && (
    <input
      className="input stack-tab-rename"
      // biome-ignore lint/a11y/noAutofocus: shown because Rename was chosen, or the name double-clicked
      autoFocus
      defaultValue={stack.name}
      aria-label="The stack's name"
      onFocus={(e) => e.currentTarget.select()}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        // (Escape leaves the name as it was: leaving the field is what sets it)
        if (e.key === 'Escape') canceled.current = true;
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
      }}
      onBlur={(e) => {
        if (!canceled.current) renameStack(stack.id, e.currentTarget.value);
        canceled.current = false;
        setRenaming(false);
      }}
    />
  );
  return (
    <section
      className={`stack-tab${row ? ' row' : ''}${open ? ' open' : ''}${inactive ? ' inactive' : ''}`}
      style={{ '--stack': color } as CSSProperties}
      aria-label={`The stack ${stack.name}: ${what}`}
      onPointerDown={(e) => {
        pointer.current = e.pointerType;
      }}
      // (a right-click anywhere on it that nothing there takes for its own)
      onContextMenu={(e) => {
        if (e.defaultPrevented || pointer.current === 'touch') return;
        if (e.target instanceof Element && e.target.closest('input')) return;
        e.preventDefault();
        menu(e.clientX, e.clientY);
      }}
    >
      <div className="stack-tab-head">
        <button
          type="button"
          className="btn ghost icon stack-fold"
          title={open ? `Close ${stack.name}: fold its strips away` : `Open ${stack.name}`}
          aria-label={open ? `Close the stack ${stack.name}` : `Open the stack ${stack.name}`}
          aria-expanded={open}
          onClick={() => foldStack(stack.id, open)}
        >
          {open ? <ChevronDown /> : <ChevronRight />}
        </button>
        <div
          className="stack-tab-name"
          title={`${stack.name}: ${what}. Double-click to rename, right-click or hold for more`}
          onDoubleClick={() => setRenaming(true)}
          onPointerDown={(e) => hold.down(e, menu)}
          // (a finger held until the menu opened under it: its lift would press the item it's on)
          onPointerUp={() => {
            if (hold.opened) swallowClick();
          }}
          onContextMenu={(e) => hold.context(e, menu)}
        >
          <span>{stack.name}</span>
          <span className="stack-tab-count">{count}</span>
        </div>
      </div>
      {nameField}
      <div className="db-readout" title={`${stack.name}'s level: on its tracks' faders`}>
        {formatDb(db)}
      </div>
      <div className="stack-tab-fader" ref={levelBox}>
        <Fader
          db={db}
          length={levelLength}
          label={`${stack.name} level (on its tracks' faders)`}
          horizontal={row}
          noWheel={row}
          onBegin={beginLevel}
          onEnd={endLevel}
          onChange={(v) => level(stack.id, v)}
          learn={{ target: `stack:${stack.id}`, param: 'level' }}
        />
      </div>
      <div className="stack-tab-chips">
        <button
          type="button"
          className={`chip mute${mute ? ' on' : ''}`}
          title={bus ? `Mute ${stack.name}: its bus, ${bus}` : `Mute ${stack.name}: its tracks`}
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
    </section>
  );
}

export function Mixer() {
  // the slices are stable while something else changes, so an edit redraws one strip, not the row
  const tracks = useApp((s) => s.project?.tracks);
  const stacks = useApp((s) => s.project?.stacks);
  const folded = useApp((s) => s.foldedStacks);
  const buses = useShownBuses();
  const master = useApp((s) => s.project?.master);
  const selected = useApp((s) => s.selectedTrack);
  // (the tracks selected with it: their menu is for them all, so their strips are lit too)
  const more = useApp((s) => s.moreTracks);
  const show = useApp((s) => s.show);
  const layout = useLayout();
  const phone = isPhone(layout);
  // Stereo Out pinned (View): beside the studio it stands on its own, so it isn't here as well; a
  // phone has no room for that, and keeps it here, at the left edge, while the other strips scroll by
  const pinned = show.masterRail && !phone;
  const pinnedHere = show.masterRail && phone;
  // A phone on its side is wide and short: the strips are rows there, a list that scrolls up and down
  // with each fader lying down across the row (a strip would be too short to show whole). One row's
  // slots are opened under it at a time, here only (rows and strips alike start folded again).
  const asRows = layout === 'phone-landscape';
  const [openRow, setOpenRow] = useState<string | null>(null);
  // in the editor pane (not a phone's own tab) the mixer opens tall enough to use
  useEffect(() => {
    if (phone) return;
    store.set((s) => ({ editorHeight: Math.max(s.editorHeight, Math.min(MIXER_PANE, window.innerHeight - 180)) }));
  }, [phone]);
  if (!tracks || !master) return null;
  // View leaves strips out: the inactive tracks' (with the tracks pane), the buses' and the master's;
  // a stack has a tab before its strips, and a closed one's strips are folded away under it
  const rows = trackRows({ tracks, ...(stacks ? { stacks } : {}) }, { inactiveTracks: show.inactiveTracks, folded });
  // (with every strip the song has left out, the mixer says so, and brings them back)
  if (!rows.length && !(show.mixerBuses && buses.length) && !(show.mixerMaster && !pinned) && !pinnedHere)
    return (
      <div className="mixer-empty">
        <p>The strips this song has are hidden in View.</p>
        <button type="button" className="btn" onClick={showStrips}>
          Show them
        </button>
      </div>
    );
  if (asRows)
    return (
      // (a list of its own, not the strips' row turned: nothing of the strips' is kept for it)
      <div key="rows" className="mixer rows">
        {rows.map((row) => {
          if (row.kind === 'stack') {
            const color = row.stack.color ?? row.tracks[0]?.color ?? '#7c8a99';
            return <StackTab key={`stack:${row.stack.id}`} stack={row.stack} open={row.open} color={color} row />;
          }
          const t = row.track;
          const inStack = row.stack
            ? (row.stack.color ?? tracks.find((x) => x.stack === row.stack?.id)?.color)
            : undefined;
          return (
            <Strip
              key={t.id}
              id={t.id}
              kind="track"
              name={t.name}
              color={t.color}
              channel={t.channel}
              track={t}
              selected={t.id === selected || more.includes(t.id)}
              movable
              number={show.trackNumbers ? tracks.indexOf(t) + 1 : undefined}
              {...(inStack ? { stackColor: inStack } : {})}
              row
              open={openRow === t.id}
              onOpen={setOpenRow}
            />
          );
        })}
        {show.mixerBuses &&
          buses.map((b) => (
            <Strip
              key={b.id}
              id={b.id}
              kind="bus"
              name={b.name}
              color={b.color}
              channel={b.channel}
              movable
              row
              open={openRow === b.id}
              onOpen={setOpenRow}
            />
          ))}
        {/* (Stereo Out pinned stays at the list's foot while the rows scroll by over it) */}
        {(pinnedHere || show.mixerMaster) && (
          <Strip
            id="master"
            kind="master"
            name="Stereo Out"
            color="#e9d8b4"
            channel={master}
            pinned={pinnedHere}
            row
            open={openRow === 'master'}
            onOpen={setOpenRow}
          />
        )}
      </div>
    );
  return (
    <div key="strips" className="mixer" ref={stripRows} {...rowProps('mixer')}>
      {pinnedHere && <Strip id="master" kind="master" name="Stereo Out" color="#e9d8b4" channel={master} pinned />}
      {rows.map((row) => {
        if (row.kind === 'stack') {
          const color = row.stack.color ?? row.tracks[0]?.color ?? '#7c8a99';
          return <StackTab key={`stack:${row.stack.id}`} stack={row.stack} open={row.open} color={color} />;
        }
        const t = row.track;
        const inStack = row.stack
          ? (row.stack.color ?? tracks.find((x) => x.stack === row.stack?.id)?.color)
          : undefined;
        return (
          <Strip
            key={t.id}
            id={t.id}
            kind="track"
            name={t.name}
            color={t.color}
            channel={t.channel}
            track={t}
            selected={t.id === selected || more.includes(t.id)}
            movable
            // (its place in the song, whatever View leaves out of the mixer)
            number={show.trackNumbers ? tracks.indexOf(t) + 1 : undefined}
            {...(inStack ? { stackColor: inStack } : {})}
          />
        );
      })}
      {show.mixerBuses &&
        buses.map((b) => (
          <Strip key={b.id} id={b.id} kind="bus" name={b.name} color={b.color} channel={b.channel} movable />
        ))}
      {show.mixerMaster && !pinned && !pinnedHere && (
        <Strip id="master" kind="master" name="Stereo Out" color="#e9d8b4" channel={master} />
      )}
    </div>
  );
}

/** Every strip View can leave out of the mixer, shown again. */
function showStrips(): void {
  store.set((s) => ({ show: { ...s.show, inactiveTracks: true, mixerBuses: true, mixerMaster: true } }));
}

// ---- plugin windows ----

/** The EQ's curve: the same filters as the engine, evaluated across the spectrum. */
function eqResponse(params: Record<string, number>, freqs: Float64Array, sr = 48000): Float64Array {
  const v = (id: string) => paramValue('eq', params, id);
  const out = new Float64Array(freqs.length);
  const bands: { kind: string; f: number; q: number; g: number; order?: number }[] = [];
  if (v('hpOn') >= 0.5) bands.push({ kind: 'hp', f: v('hpFreq'), q: Math.SQRT1_2, g: 0, order: 2 });
  bands.push({ kind: 'ls', f: v('lsFreq'), q: Math.SQRT1_2, g: v('lsGain') });
  bands.push({ kind: 'pk', f: v('b1Freq'), q: v('b1Q'), g: v('b1Gain') });
  bands.push({ kind: 'pk', f: v('b2Freq'), q: v('b2Q'), g: v('b2Gain') });
  bands.push({ kind: 'pk', f: v('b3Freq'), q: v('b3Q'), g: v('b3Gain') });
  bands.push({ kind: 'hs', f: v('hsFreq'), q: Math.SQRT1_2, g: v('hsGain') });
  if (v('lpOn') >= 0.5) bands.push({ kind: 'lp', f: v('lpFreq'), q: Math.SQRT1_2, g: 0, order: 2 });
  for (const b of bands) {
    const w0 = (2 * Math.PI * b.f) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * b.q);
    const A = 10 ** (b.g / 40);
    let b0 = 1;
    let b1 = 0;
    let b2 = 0;
    let a0 = 1;
    let a1 = 0;
    let a2 = 0;
    if (b.kind === 'pk') {
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else if (b.kind === 'ls' || b.kind === 'hs') {
      const s = 2 * Math.sqrt(A) * alpha;
      const sign = b.kind === 'ls' ? 1 : -1;
      b0 = A * (A + 1 - sign * (A - 1) * cos + s);
      b1 = sign * 2 * A * (A - 1 - sign * (A + 1) * cos);
      b2 = A * (A + 1 - sign * (A - 1) * cos - s);
      a0 = A + 1 + sign * (A - 1) * cos + s;
      a1 = -sign * 2 * (A - 1 + sign * (A + 1) * cos);
      a2 = A + 1 + sign * (A - 1) * cos - s;
    } else if (b.kind === 'hp') {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    }
    freqs.forEach((f, i) => {
      const w = (2 * Math.PI * f) / sr;
      const cr = (x: number) => Math.cos(x);
      const sr2 = (x: number) => Math.sin(x);
      const nr = b0 + b1 * cr(-w) + b2 * cr(-2 * w);
      const ni = b1 * sr2(-w) + b2 * sr2(-2 * w);
      const dr = a0 + a1 * cr(-w) + a2 * cr(-2 * w);
      const di = a1 * sr2(-w) + a2 * sr2(-2 * w);
      const mag = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
      out[i] = (out[i] as number) + 20 * Math.log10(mag) * (b.order ?? 1);
    });
  }
  out.forEach((v2, i) => {
    out[i] = v2 + v('output');
  });
  return out;
}

/** Parametric EQ's bands, each in its own color (the curve's handles and the strip below it). */
const PEQ_COLORS = ['#c8473c', '#cf7a34', '#c9a43a', '#4f9f62', '#3f9490', '#4f7fc4', '#7a62b4', '#b0506e'];
/** The band types a gain means something for: Low Shelf, Bell, High Shelf. */
const PEQ_GAINED = new Set([2, 3, 6]);

/** Either EQ's curve, in dB, from the coefficients its engine runs (a Parametric EQ's middle, or its side). */
function curveOf(
  type: string,
  params: Record<string, number>,
  freqs: Float64Array,
  sr: number,
  path: 'mid' | 'side' = 'mid',
): Float64Array {
  if (type !== 'peq') return eqResponse(params, freqs, sr);
  const out = paramValue('peq', params, 'output');
  return bandsResponse(peqBands(params), freqs, sr, path).map((v) => v + out);
}

/** Which bands of a Parametric EQ work on the middle and which on the side alone (none: both sides as they are). */
const peqPaths = (type: string, params: Record<string, number>) => {
  const bands = type === 'peq' ? peqBands(params) : [];
  return { mid: bands.some((b) => b.path === 'mid'), side: bands.some((b) => b.path === 'side') };
};

/** A band's place, as its handle and its switch say it: both sides, the middle, the side. */
const PATH_SHORT = ['LR', 'M', 'S'];

const EQ_H = 150;
const eqX = (f: number, width: number) => (Math.log(f / 20) / Math.log(1000)) * width;
const eqY = (db: number) => EQ_H / 2 - (db / 24) * (EQ_H / 2 - 8);

/** The frequencies an EQ's curve is drawn through, 20 Hz to 20 kHz, even in octaves. */
const EQ_FREQS = new Float64Array(220).map((_, i) => 20 * 1000 ** (i / 219));

/** Where a Parametric EQ's band handles sit on its curve (a cut's, notch's or band pass's on the 0 dB line). */
function peqHandles(type: string, params: Record<string, number>, width: number) {
  const out: { band: number; x: number; y: number; on: boolean; path: number }[] = [];
  if (type !== 'peq') return out;
  for (let b = 1; b <= PEQ_BANDS; b++) {
    const kind = Math.round(paramValue('peq', params, `t${b}`));
    const gain = PEQ_GAINED.has(kind) ? paramValue('peq', params, `g${b}`) : 0;
    const path = Math.round(paramValue('peq', params, `w${b}`));
    out.push({ band: b, x: eqX(paramValue('peq', params, `f${b}`), width), y: eqY(gain), on: kind > 0, path });
  }
  return out;
}

function EqDisplay({
  type = 'eq',
  params,
  width,
  onBand,
}: {
  type?: string;
  params: Record<string, number>;
  width: number;
  /** A Parametric EQ's band handle dragged: its new frequency and gain. */
  onBand?: { begin: (band: number) => void; move: (band: number, freq: number, gain: number) => void; end: () => void };
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = EQ_H;
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, h, true);
    if (!ctx) return;
    const n = EQ_FREQS.length;
    const resp = curveOf(type, params, EQ_FREQS, engine.sampleRate);
    const paths = peqPaths(type, params);
    const x = (f: number) => eqX(f, width);
    const y = eqY;
    ctx.fillStyle = '#07090b';
    ctx.fillRect(0, 0, width, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      ctx.beginPath();
      ctx.moveTo(Math.round(x(f)) + 0.5, 0);
      ctx.lineTo(Math.round(x(f)) + 0.5, h);
      ctx.stroke();
    }
    for (const d of [-12, 0, 12]) {
      ctx.strokeStyle = d === 0 ? 'rgba(92,184,255,0.25)' : 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y(d)) + 0.5);
      ctx.lineTo(width, Math.round(y(d)) + 0.5);
      ctx.stroke();
    }
    ctx.fillStyle = '#4f7d8c';
    ctx.font = '600 9.5px Inter Variable, system-ui, sans-serif';
    for (const [f, label] of [
      [100, '100'],
      [1000, '1k'],
      [10000, '10k'],
    ] as const)
      ctx.fillText(label, x(f) + 3, h - 4);
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(92,184,255,0.35)');
    g.addColorStop(1, 'rgba(92,184,255,0.02)');
    ctx.beginPath();
    resp.forEach((db, i) => {
      const px = (i / (n - 1)) * width;
      const py = y(Math.max(-30, Math.min(30, db)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    // a wider, fainter stroke under the curve is its glow: a blur would be worked out again for
    // every move of a knob or a band
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(166,236,255,0.16)';
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(166,236,255,0.22)';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = '#a6ecff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(width, h / 2);
    ctx.lineTo(0, h / 2);
    ctx.fillStyle = g;
    ctx.fill();
    // with a band on the middle or the side alone: the side's curve too, dashed, and which is which
    if (paths.mid || paths.side) {
      const side = curveOf(type, params, EQ_FREQS, engine.sampleRate, 'side');
      ctx.beginPath();
      side.forEach((db, i) => {
        const px = (i / (n - 1)) * width;
        const py = y(Math.max(-30, Math.min(30, db)));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#ffc56b';
      ctx.lineWidth = 1.75;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 9.5px Inter Variable, system-ui, sans-serif';
      ctx.fillStyle = '#a6ecff';
      ctx.fillText('Mid', 8, 14);
      ctx.fillStyle = '#ffc56b';
      ctx.fillText('Side', 34, 14);
    }
    for (const hd of peqHandles(type, params, width)) {
      if (!hd.on) continue;
      ctx.beginPath();
      ctx.arc(hd.x, hd.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = PEQ_COLORS[hd.band - 1] ?? '#fff';
      ctx.fill();
      ctx.strokeStyle = '#07090b';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#07090b';
      ctx.font = '700 9.5px Inter Variable, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(hd.band), hd.x, hd.y + 3.5);
      if (hd.path) {
        ctx.fillStyle = hd.path === 2 ? '#ffc56b' : '#a6ecff';
        ctx.font = '700 8.5px Inter Variable, system-ui, sans-serif';
        ctx.fillText(PATH_SHORT[hd.path] ?? '', hd.x, hd.y + 17);
      }
      ctx.textAlign = 'start';
    }
  }, [params, width, type]);
  return (
    <canvas
      ref={ref}
      style={{ display: 'block', width, height: h, cursor: onBand ? 'pointer' : undefined, touchAction: 'none' }}
      onPointerDown={(e) => {
        if (!onBand) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        let best: { band: number; x: number; y: number } | null = null;
        let dist = 14;
        for (const hd of peqHandles(type, params, width)) {
          const d = Math.hypot(hd.x - px, hd.y - py);
          if (hd.on && d < dist) {
            best = hd;
            dist = d;
          }
        }
        if (!best) return;
        const band = best;
        let bx = band.x;
        let by = band.y;
        startDrag(e, {
          onStart: () => onBand.begin(band.band),
          onMove: (dx, dy) => {
            bx = Math.max(0, Math.min(width, bx + dx));
            by = Math.max(8, Math.min(h - 8, by + dy));
            const freq = 20 * 1000 ** (bx / width);
            const gain = ((h / 2 - by) / (h / 2 - 8)) * 24;
            onBand.move(band.band, Math.round(freq * 10) / 10, Math.round(gain * 10) / 10);
          },
          onEnd: onBand.end,
        });
      }}
    />
  );
}

interface PluginSettingProps {
  /** The channel the plugin is on, the plugin, and its name (for the undo step's). */
  target: string;
  plugin: string;
  of: string;
  def: ParamDef;
  value: number;
  color?: string;
  size?: number;
  label?: string;
}

/**
 * One of a plugin's settings, told what it is and not handed functions made for it: so it is drawn
 * again only when its own value changes. A knob dragged in a window of twenty-four (the Parametric
 * EQ's) used to draw all twenty-four on every move of the pointer.
 */
const PluginSetting = memo(function PluginSetting({
  target,
  plugin,
  of,
  def,
  value,
  color,
  size,
  label,
}: PluginSettingProps) {
  const begin = useCallback(() => beginGesture(`${of}: ${def.name}`), [of, def.name]);
  const change = useCallback(
    (v: number) =>
      gestureChange([{ op: 'updatePlugin', target, plugin, patch: { params: { [def.id]: v } } } satisfies Op]),
    [target, plugin, def.id],
  );
  // (as the song plays, where its lane has it; a red ring while it records)
  const channel = useApp((s) => channelOf(s.project, target));
  const shown = useShown(target, channel, `fx:${plugin}:${def.id}`, value);
  return (
    <Setting
      def={def}
      value={shown.value}
      onBegin={begin}
      onEnd={endGesture}
      onChange={change}
      color={color}
      size={size}
      label={label}
      ring={shown.recording}
      learn={learnOf(target, plugin, def.id)}
    />
  );
});

/** A plugin's setting as MIDI learn maps it (made once each, so a memo'd knob stays as it is). */
const learned = new Map<string, LearnTarget>();
function learnOf(target: string, plugin: string, param: string): LearnTarget {
  const key = `${target}|fx:${plugin}:${param}`;
  let t = learned.get(key);
  if (!t) {
    t = { target, param: `fx:${plugin}:${param}` };
    learned.set(key, t);
  }
  return t;
}

/** A track's, a bus's or Stereo Out's channel, by its id ("master"). */
function channelOf(p: Project | null, id: string): Channel | undefined {
  if (!p) return undefined;
  if (id === 'master') return p.master;
  return p.tracks.find((t) => t.id === id)?.channel ?? p.buses.find((b) => b.id === id)?.channel;
}

/** Channel EQ's bands, low to high: each one's switch, frequency, gain and Q, as it has them. */
const EQ_BANDS: { name: string; on?: string; f: string; g?: string; q?: string }[] = [
  { name: 'Low Cut', on: 'hpOn', f: 'hpFreq' },
  { name: 'Low Shelf', f: 'lsFreq', g: 'lsGain' },
  { name: 'Low Mid', f: 'b1Freq', g: 'b1Gain', q: 'b1Q' },
  { name: 'Mid', f: 'b2Freq', g: 'b2Gain', q: 'b2Q' },
  { name: 'High Mid', f: 'b3Freq', g: 'b3Gain', q: 'b3Q' },
  { name: 'High Shelf', f: 'hsFreq', g: 'hsGain' },
  { name: 'High Cut', on: 'lpOn', f: 'lpFreq' },
];

/**
 * Channel EQ, a band to a column as its curve reads, low to high: frequency, then gain, then Q on
 * the same lines across the bands, and a cut's switch where the others have their gain.
 */
function EqBands({
  def,
  params,
  target,
  plugin,
  cap,
}: {
  def: PluginDef;
  params: Record<string, number>;
  target: string;
  plugin: string;
  /** A setting's cap, as its window colors them (a band's own). */
  cap?: (id: string) => string | undefined;
}) {
  const param = (id?: string) => (id ? def.params.find((p) => p.id === id) : undefined);
  const setting = (p: ParamDef, label: string, dim = false) => (
    <div key={p.id} className={`peq-knob${dim ? ' dim' : ''}`}>
      <PluginSetting
        target={target}
        plugin={plugin}
        of={def.name}
        def={p}
        value={paramValue(def.type, params, p.id)}
        size={30}
        label={label}
        color={cap?.(p.id)}
      />
    </div>
  );
  return (
    <div className="eq-bands">
      {EQ_BANDS.map((b) => {
        const on = param(b.on);
        const off = !!on && paramValue('eq', params, on.id) < 0.5;
        const f = param(b.f);
        const g = param(b.g);
        const q = param(b.q);
        return (
          <div key={b.name} className="eq-band">
            <span className="label">{b.name}</span>
            {f && setting(f, 'Freq', off)}
            {/* (its button says On or Off: it needs no name under it) */}
            {on && setting(on, '')}
            {g && setting(g, 'Gain')}
            {q && setting(q, 'Q')}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Studio EQ's bands, a column each as its curve reads, low to high: the band's switch, then its
 * frequency, its gain (a cut's slope), and its Q, on the same lines across the bands.
 */
function StudioEqBands({
  def,
  params,
  target,
  plugin,
}: {
  def: PluginDef;
  params: Record<string, number>;
  target: string;
  plugin: string;
}) {
  const panel = useContext(PanelContext);
  const param = (id: string) => def.params.find((p) => p.id === id);
  const setting = (id: string, label: string, color: string, dim: boolean) => {
    const p = param(id);
    if (!p) return null;
    return (
      <div key={id} className={`peq-knob${dim ? ' dim' : ''}`}>
        <PluginSetting
          target={target}
          plugin={plugin}
          of={def.name}
          def={p}
          value={paramValue('studioeq', params, id)}
          size={30}
          label={label}
          color={color}
        />
      </div>
    );
  };
  return (
    // (a band's column is narrow: its slope a readout, not a rotary with its names printed round it)
    <PanelContext.Provider value={panel ? { ...panel, tight: true } : null}>
      <div className="studio-bands">
        {STUDIO_BANDS.map((b) => {
          const off = paramValue('studioeq', params, `${b.key}On`) < 0.5;
          return (
            <div key={b.key} className={`eq-band studio-band${off ? ' off' : ''}`}>
              <span className="label studio-band-name">
                <span className="studio-dot" style={{ background: b.color }} />
                {b.name}
              </span>
              {setting(`${b.key}On`, '', b.color, false)}
              {setting(`${b.key}Freq`, 'Freq', b.color, off)}
              {b.cut ? setting(`${b.key}Slope`, 'Slope', b.color, off) : setting(`${b.key}Gain`, 'Gain', b.color, off)}
              {setting(`${b.key}Q`, 'Q', b.color, off)}
            </div>
          );
        })}
      </div>
    </PanelContext.Provider>
  );
}

/** Shorter names under a group's knobs, where the group's own name says the rest (Dual Delay's sides). */
const FACE_LABELS: Record<string, Record<string, string>> = {
  colorbox: {
    saturation: 'Amount',
    satMix: 'Mix',
    compression: 'Amount',
    compHp: 'Low Cut',
    compMix: 'Mix',
    density: 'Amount',
    focus: 'Range',
  },
  dualdelay: {
    noteL: 'Note',
    grooveL: 'Groove',
    timeL: 'Time',
    fbL: 'Feedback',
    crossLR: 'To Right',
    invL: 'Invert',
    noteR: 'Note',
    grooveR: 'Groove',
    timeR: 'Time',
    fbR: 'Feedback',
    crossRL: 'To Left',
    invR: 'Invert',
  },
  tamer: {
    from: 'From',
    to: 'To',
    e1Freq: 'Freq',
    e1Gain: 'Gain',
    e1Width: 'Width',
    e2Freq: 'Freq',
    e2Gain: 'Gain',
    e2Width: 'Width',
  },
  imager: {
    w1: 'Low',
    w2: 'Low Mid',
    w3: 'High Mid',
    w4: 'High',
    xLow: 'Lows end',
    xMid: 'Mid split',
    xHigh: 'Highs start',
  },
  multiband: Object.fromEntries(
    [1, 2, 3, 4].flatMap((b) => [
      [`on${b}`, 'On'],
      [`t${b}`, 'Threshold'],
      [`r${b}`, 'Ratio'],
      [`a${b}`, 'Attack'],
      [`l${b}`, 'Release'],
      [`g${b}`, 'Gain'],
    ]),
  ),
  dyneq: Object.fromEntries(
    [1, 2, 3, 4].flatMap((b) => [
      [`on${b}`, 'On'],
      [`t${b}`, 'Type'],
      [`f${b}`, 'Freq'],
      [`q${b}`, 'Q'],
      [`g${b}`, 'Gain'],
      [`th${b}`, 'Threshold'],
      [`rg${b}`, 'Dynamic'],
    ]),
  ),
};

/** A setting that does nothing as the others stand (a free delay's note, a synced one's time; the limit with the limiter off), drawn faint. */
function dimmed(type: string, id: string, params: Record<string, number>, settings?: Record<string, string>): boolean {
  const v = (x: string) => paramValue(type, params, x);
  if (type === 'dualdelay') {
    const sync = v('sync') >= 0.5;
    if (id.startsWith('time')) return sync;
    if (id.startsWith('note') || id.startsWith('groove')) return !sync;
  }
  if (type === 'delay') {
    const sync = v('sync') >= 0.5;
    if (id === 'time') return sync;
    if (id === 'division') return !sync;
  }
  if (type === 'charcomp') {
    const circuit = Math.round(v('circuit'));
    if (id === 'limit') return v('limiter') < 0.5;
    // (an FET and a Feedback circuit hear their own peaks, an opto cell its power: none has a choice of detector)
    if (id === 'detector') return [1, 3, 5].includes(circuit);
    // a Table with a song's own curve: the curve stands in for Ratio and Knee
    const curve = circuit === 4 && tableCurve(settings?.curve) !== undefined;
    if (id === 'ratio' || id === 'knee') return curve;
    if (id === 'curveTop') return !curve;
    if (id === 'cellPower') return Math.round(v('cell')) === 0;
  }
  if (type === 'colorbox') {
    // a stage at 0 is off: its other settings wait
    if (id === 'headroom' || id === 'satMix') return v('saturation') <= 0;
    if (['style', 'compHp', 'link', 'compMix'].includes(id)) return v('compression') <= 0;
    if (id === 'focus') return v('density') <= 0;
  }
  if (type === 'multiband' || type === 'dyneq') {
    // a band that's switched off: its settings wait
    const band = /^(?:th|rg|[trlagfq])([1-4])$/.exec(id)?.[1];
    if (band && v(`on${band}`) < 0.5) return true;
  }
  // (a bell has a Q of its own; a shelf doesn't)
  if (type === 'dyneq' && /^q[1-4]$/.test(id)) return Math.round(v(`t${id.slice(1)}`)) !== 0;
  if (type === 'autofilter') {
    const sync = v('sync') >= 0.5;
    if (id === 'rate') return sync;
    if (id === 'division') return !sync;
    if (id === 'attack' || id === 'release') return v('envDepth') === 0;
    if (id === 'shape' || id === 'stereo') return v('lfoDepth') === 0;
  }
  if (type === 'vocoder' && id === 'note') return Math.round(v('carrier')) === 2;
  if (type === 'chord') {
    const inKey = v('mode') >= 0.5;
    if (id === 'chord') return inKey;
    if (id === 'size' || id === 'key' || id === 'scale') return !inKey;
    if (id === 'direction') return v('strum') === 0;
  }
  if (type === 'pitchshift' && id === 'delay') return v('feedback') === 0;
  // (the dry sound held back: nothing to hold with the dry off)
  if (type === 'envreverb' && id === 'dryDelay') return v('dry') <= -60;
  // (only Follower mode's gain has an attack, and its level a fall)
  if (type === 'limiter' && (id === 'attack' || id === 'fall')) return Math.round(v('mode')) !== 1;
  if (type === 'amp' && id === 'mic') return Math.round(v('cabinet')) === 0;
  return false;
}

/** Window widths by plugin (the ones with a wide display or many bands want more room than a row of knobs). */
const WINDOW_WIDTHS: Record<string, number> = {
  punchcomp: 900,
  wrecker: 640,
  expander: 540,
  colorbox: 640,
  peq: 780,
  eq: 700,
  studioeq: 800,
  charcomp: 640,
  limiter: 520,
  compressor: 460,
  dualdelay: 640,
  echoloom: 780,
  roomreverb: 600,
  smoothhall: 500,
  envreverb: 600,
  bandspread: 520,
  multiband: 680,
  imager: 560,
  dyneq: 680,
  analyzer: 720,
  autofilter: 600,
  orbit: 780,
  vocoder: 560,
  amp: 600,
  tapecolor: 600,
  hearth: 620,
  passiveeq: 1000,
  buscomp: 860,
  precisioneq: 820,
  vinylcolor: 560,
  shaper: 600,
  tamer: 700,
  tuner: 420,
  chord: 760,
  pitchshift: 520,
  kiln: 660,
  geode: 660,
};

/** Parametric EQ's eight bands, side by side: each one's type, and its frequency, gain and Q. */
function PeqBands({
  def,
  params,
  target,
  plugin,
  set,
}: {
  def: PluginDef;
  params: Record<string, number>;
  target: string;
  plugin: string;
  set: (param: string, value: number, label: string) => void;
}) {
  const param = (id: string) => def.params.find((p) => p.id === id);
  return (
    <div className="peq-bands">
      {Array.from({ length: PEQ_BANDS }, (_, i) => {
        const b = i + 1;
        const kind = Math.round(paramValue('peq', params, `t${b}`));
        const on = kind > 0;
        return (
          <div key={b} className={`peq-band${on ? '' : ' off'}`}>
            <span className="peq-num" style={{ background: PEQ_COLORS[i] }}>
              {b}
            </span>
            <select
              className="select"
              value={kind}
              aria-label={`Band ${b} type`}
              onChange={(e) => set(`t${b}`, Number(e.target.value), `Band ${b} Type`)}
            >
              {PEQ_TYPES.map((t, k) => (
                <option key={t} value={k}>
                  {t}
                </option>
              ))}
            </select>
            <div
              className="seg peq-path"
              role="radiogroup"
              aria-label={`Band ${b}: both sides, the middle or the side`}
            >
              {PEQ_PATHS.map((w, k) => {
                const path = Math.round(paramValue('peq', params, `w${b}`));
                return (
                  // biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group
                  <button
                    key={w}
                    type="button"
                    role="radio"
                    aria-checked={path === k}
                    title={
                      k === 0
                        ? 'Both sides as they are'
                        : k === 1
                          ? 'The middle only (what both sides share)'
                          : 'The side only (what differs between them)'
                    }
                    className={`btn tight${path === k ? ' on' : ''}`}
                    disabled={!on}
                    onClick={() => set(`w${b}`, k, `Band ${b}: ${w}`)}
                  >
                    {PATH_SHORT[k]}
                  </button>
                );
              })}
            </div>
            {(['f', 'g', 'q'] as const).map((k) => {
              const p = param(`${k}${b}`);
              if (!p) return null;
              const dim = !on || (k === 'g' && !PEQ_GAINED.has(kind));
              return (
                <div key={k} className={`peq-knob${dim ? ' dim' : ''}`}>
                  <PluginSetting
                    target={target}
                    plugin={plugin}
                    of={def.name}
                    def={p}
                    value={paramValue('peq', params, p.id)}
                    size={30}
                    label={k === 'f' ? 'Freq' : k === 'g' ? 'Gain' : 'Q'}
                    color={PEQ_COLORS[i]}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Match…: the bands set so the sound this EQ gets moves toward a reference track of the song (a
 * released song on an audio track), measured on the host; all of the match or half, as one undo step.
 */
function PeqMatch({ target, plugin }: { target: string; plugin: string }) {
  const song = useApp((s) => s.project);
  const candidates = useMemo(
    () => (song ? referenceCandidates(song).filter((t) => t.id !== target) : NO_TRACKS),
    [song, target],
  );
  const [state, setState] = useState<{ busy: number | null; note: string }>({ busy: null, note: '' });
  // (a bus's EQ isn't matched yet: the host measures a track's sound or the mix's)
  if (song?.buses.some((b) => b.id === target)) return null;
  const run = (ref: Project['tracks'][number], amount: 'full' | 'half') => {
    setState({ busy: 0, note: '' });
    measureMatch(target, plugin, ref.id, (f) => setState({ busy: f, note: '' }))
      .then((m) => {
        if (!m.bands.length) {
          setState({
            busy: null,
            note: `Already close to ${m.reference} (${m.before.toFixed(1)} dB apart): no broad band would help`,
          });
          return;
        }
        setMatch(target, plugin, m, amount);
        setState({
          busy: null,
          note: `Matched to ${m.reference}${amount === 'half' ? ', half of it' : ''}: ${m.before.toFixed(1)} dB apart before, ${m.after.toFixed(1)} dB after all of it (${m.bands.length === 1 ? '1 band' : `${m.bands.length} bands`})`,
        });
      })
      .catch((e: unknown) => setState({ busy: null, note: e instanceof Error ? e.message : String(e) }));
  };
  return (
    <div className="peq-match">
      <button
        type="button"
        className="btn"
        aria-haspopup="menu"
        disabled={state.busy !== null || !candidates.length}
        title={
          candidates.length
            ? 'Match: set the bands so the sound this EQ gets moves toward a reference track of the song'
            : 'Match: put a released song on an audio track (muted, so it stays out of the mix) to match to'
        }
        onClick={(e) =>
          openMenuAt(
            e.currentTarget,
            candidates.flatMap((t) => [
              { label: `Match to ${t.name}`, onSelect: () => run(t, 'full') },
              { label: `Match to ${t.name}, half of it`, onSelect: () => run(t, 'half') },
            ]),
          )
        }
      >
        {state.busy !== null ? `Matching… ${Math.round(state.busy * 100)}%` : 'Match…'}
      </button>
      {state.note && <span className="muted peq-match-note">{state.note}</span>}
    </div>
  );
}

function GainReduction({ target, plugin }: { target: string; plugin: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  // this plugin's own reduction, not the channel's deepest (a gate beside a compressor would show)
  useEffect(() => engine.watchPlugin(target, plugin), [target, plugin]);
  // written to a tenth of a dB, and only when that changes: a steady reading costs no layout
  const shown = useRef(Number.NaN);
  useFrame(() => {
    const gr = Math.round(engine.pluginGr(target) * 10) / 10;
    if (gr === shown.current) return;
    shown.current = gr;
    // (as wide as its track and scaled to the reduction: nothing is laid out for a new reading)
    if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, -gr / 30)})`;
    if (text.current) text.current.textContent = `${gr.toFixed(1)} dB`;
  });
  return (
    <div className="gr">
      <div className="gr-head">
        <span className="label gr-label">Gain reduction</span>
        <span ref={text} className="mono gr-value" />
      </div>
      <div className="gr-track">
        <div ref={bar} className="gr-bar" />
      </div>
    </div>
  );
}

/** How big a panel's knobs are, by its skin: the leading ones, and the rest. */
export const KNOB_SIZES: Record<Skin, [number, number]> = {
  plate: [56, 44],
  cream: [56, 44],
  industrial: [58, 46],
  console: [46, 40],
  rack: [42, 36],
  studio: [58, 46],
  amp: [50, 44],
  wood: [54, 44],
  analog: [58, 50],
  organ: [50, 44],
  ep: [54, 48],
  digital: [50, 44],
  machine: [50, 44],
  choir: [58, 50],
  bronze: [56, 48],
};

/** The skins with an LED ladder of the strip's level down their side (a layout may want one too). */
const LADDERS = new Set<Skin>(['rack', 'plate', 'cream']);

/** Ways to work a display, said in its window's About. */
const PLUGIN_HINTS: Record<string, string> = {
  precisioneq:
    'On the graph: double-click (double-tap) to add a band, drag a band, the wheel for its Q (with Alt, its range), Alt-click to bypass it, double-click it to remove it.',
};

export function PluginWindow() {
  const open = useApp((s) => s.plugin);
  const project = useApp((s) => s.project);
  const playing = useApp((s) => s.playing);
  const layout = useLayout();
  const phone = isPhone(layout);
  const vp = useViewport();
  // (its About: what it does and how to work it, over the panel until closed)
  const [about, setAbout] = useState<string | null>(null);
  // (the room its picture has, beside the meter or not: the reels and the turntable fit it)
  const artBox = useRef<HTMLDivElement>(null);
  const artSize = useSize(artBox);
  // (and the room its displays have: the column beside the level's ladder, less a display's margins)
  const mainBox = useRef<HTMLDivElement>(null);
  const mainSize = useSize(mainBox);
  // (and as wide as its sections are measured to want, where that's wider than the first guess: a row of
  // keys, a long label; never narrower again while it's open, so it doesn't jump as a value's words change)
  const [fitted, setFitted] = useState<{ id: string; width: number }>({ id: '', width: 0 });
  useLayoutEffect(() => {
    // (an EQ's bands with its output beside them, or a face's sections)
    const face = phone ? null : mainBox.current?.querySelector<HTMLElement>('.eq-strip, .pl-layout');
    const win = face?.closest<HTMLElement>('.plugin-window');
    if (!open || !face || !win) return;
    const short = measureLayout(face) - face.getBoundingClientRect().width;
    if (short <= 0.5) return;
    const want = Math.ceil(win.getBoundingClientRect().width + short);
    setFitted((f) => (f.id === open.id && f.width >= want ? f : { id: open.id, width: want }));
  });
  if (!open || !project) return null;
  const { target, id } = open;
  const owner =
    target === 'master'
      ? { name: 'Stereo Out', list: project.master.inserts }
      : (() => {
          const bus = project.buses.find((b) => b.id === target);
          if (bus) return { name: bus.name, list: bus.channel.inserts };
          const t = project.tracks.find((x) => x.id === target);
          return t ? { name: t.name, list: [...t.midiFx, ...t.channel.inserts] } : null;
        })();
  const plugin = owner?.list.find((p) => p.id === id);
  // an installed plugin: HO[LO]'s window for it (its parameters, and its own window)
  if (owner && plugin?.type === 'hosted') {
    const at = hostedAt(project, target, plugin.id);
    if (at)
      return (
        <HostedPluginWindow at={at} title={owner.name} phone={phone} onClose={() => store.set({ plugin: null })} />
      );
  }
  const def = plugin ? pluginDef(plugin.type) : undefined;
  if (!owner || !plugin || !def) return null;
  // (its settings laid out by hand, in sections; the window as wide as they want, or its display)
  const face = LAYOUTS[plugin.type];
  const width = phone
    ? vp.w
    : Math.min(
        Math.max(1060, fitted.id === id ? fitted.width : 0),
        Math.max(WINDOW_WIDTHS[plugin.type] ?? 460, face ? layoutWidth(face) : 0, fitted.id === id ? fitted.width : 0),
        // (on a screen too narrow for it, as wide as the screen: its rows and sections then take more lines)
        Math.max(320, vp.w - 16),
      );
  // (a synced delay's display at the tempo where the playhead is)
  const bpm = bpmAt(project.tempo, Math.max(0, engine.positionTick()));
  // (a display's width: what its column leaves it, inside a panel's display margins and border)
  const shown = mainSize.w ? Math.max(120, mainSize.w - 38) : width - 30;
  const close = () => store.set({ plugin: null });
  const look = pluginLook(plugin.type);
  const normal = KNOB_SIZES[look.skin][1];
  const capOf = (pid: string) => look.cap(pid) ?? (def.kind === 'midi' ? 'var(--midi)' : 'var(--accent)');
  // (a face laid out as its hardware would be, where it has one)
  const Face = PRO_FACES[plugin.type];
  const setting = (pid: string, size: number, label?: string) => {
    const p = def.params.find((x) => x.id === pid);
    if (!p || p.hidden) return null;
    // (a space made from a file has no room to vary, nor a length to scale; a drift curve stands in for
    // every generated setting)
    if ((plugin.type === 'space' || plugin.type === 'shimmer') && !spaceKnob(plugin.type, pid, plugin.params))
      return null;
    if (plugin.type === 'wow' && plugin.settings?.curve) return null;
    const named = label ?? FACE_LABELS[plugin.type]?.[pid];
    return (
      <PluginSetting
        key={pid}
        target={target}
        plugin={id}
        of={def.name}
        def={p}
        value={paramValue(def.type, plugin.params, pid)}
        size={size || normal}
        color={capOf(pid)}
        {...(named !== undefined ? { label: named } : {})}
      />
    );
  };
  const setParams = (params: Record<string, number>, label: string) =>
    apply([{ op: 'updatePlugin', target, plugin: id, patch: { params } }], label);
  const sections = face && (
    <ProLayout
      layout={face}
      setting={setting}
      value={(pid) => paramValue(def.type, plugin.params, pid)}
      dim={(pid) => dimmed(plugin.type, pid, plugin.params, plugin.settings)}
    />
  );
  // (an EQ's bands, a column each, with its output beside them as a strip has them)
  const bands =
    plugin.type === 'eq' ? (
      <EqBands def={def} params={plugin.params} target={target} plugin={id} cap={look.cap} />
    ) : plugin.type === 'peq' ? (
      <PeqBands
        def={def}
        params={plugin.params}
        target={target}
        plugin={id}
        set={(param, value, label) =>
          apply([{ op: 'updatePlugin', target, plugin: id, patch: { params: { [param]: value } } }], label)
        }
      />
    ) : plugin.type === 'studioeq' ? (
      <StudioEqBands def={def} params={plugin.params} target={target} plugin={id} />
    ) : null;
  return (
    <Floating
      key={id}
      width={width}
      phone={phone}
      className={`panel ${look.className}`}
      style={look.style}
      label={def.name}
      onClose={close}
      header={
        <>
          <button
            type="button"
            className={`btn icon power${plugin.bypass ? '' : ' on'}`}
            title={plugin.bypass ? 'Turn on' : 'Bypass'}
            aria-label={plugin.bypass ? 'Turn on' : 'Bypass'}
            onClick={() =>
              apply([{ op: 'updatePlugin', target, plugin: id, patch: { bypass: !plugin.bypass } }], 'Bypass')
            }
          >
            <Power />
          </button>
          <span className="name">
            {def.name}
            <small>{look.family}</small>
          </span>
          {turnsIntoNotes(target, plugin) && (
            <button
              type="button"
              className="btn ghost icon"
              title="Turn into notes: what it plays, written as notes (over the cycle, else the track's regions), and it bypassed"
              aria-label="Turn into notes"
              onClick={() => turnIntoNotes(target, id)}
            >
              <ListMusic />
            </button>
          )}
          <button
            type="button"
            className={`btn ghost icon about-btn${about === id ? ' on' : ''}`}
            title="About"
            aria-label={`About ${def.name}`}
            aria-expanded={about === id}
            onClick={() => setAbout(about === id ? null : id)}
          >
            <Info />
          </button>

          <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </>
      }
    >
      <PanelContext.Provider value={look.panel}>
        {/* its presets and what it listens to, in a strip under its name */}
        <div className="pro-toolbar">
          <PresetBox target={target} plugin={plugin} def={def} />
          <SidechainButton target={target} plugin={plugin} project={project} />
        </div>
        <div className="pro-row">
          <div className="pro-main" ref={mainBox}>
            {about === id && (
              <div className="plugin-about" role="note">
                <p>{def.description}</p>
                {PLUGIN_HINTS[plugin.type] && <p className="muted">{PLUGIN_HINTS[plugin.type]}</p>}
                <button type="button" className="btn tight" onClick={() => setAbout(null)}>
                  Close
                </button>
              </div>
            )}
            {look.art === 'reels' && (
              <div className="art" ref={artBox}>
                <TapeReels width={artSize.w || width - 36} playing={playing && !plugin.bypass} />
              </div>
            )}
            {look.art === 'turntable' && (
              <div className="art" ref={artBox}>
                <Turntable
                  width={artSize.w || width - 36}
                  playing={playing && !plugin.bypass}
                  depth={paramValue(def.type, plugin.params, 'harmonics') / 100}
                />
              </div>
            )}
            {Face ? (
              <Face target={target} plugin={plugin} setting={setting} set={setParams} />
            ) : (
              <>
                {plugin.type === 'eq' && (
                  <div className="display">
                    <EqDisplay params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'peq' && (
                  <div className="display">
                    <EqDisplay
                      type="peq"
                      params={plugin.params}
                      width={shown}
                      onBand={{
                        begin: (b) => beginGesture(`Parametric EQ: Band ${b}`),
                        move: (b, freq, gain) => {
                          const kind = Math.round(paramValue('peq', plugin.params, `t${b}`));
                          const params: Record<string, number> = { [`f${b}`]: Math.min(22000, Math.max(10, freq)) };
                          if (PEQ_GAINED.has(kind)) params[`g${b}`] = Math.min(30, Math.max(-30, gain));
                          gestureChange([{ op: 'updatePlugin', target, plugin: id, patch: { params } } satisfies Op]);
                        },
                        end: endGesture,
                      }}
                    />
                  </div>
                )}

                {plugin.type === 'studioeq' && (
                  <div className="display">
                    <StudioEqView target={target} plugin={plugin} width={shown} sr={engine.sampleRate} />
                  </div>
                )}
                {(plugin.type === 'charcomp' ||
                  plugin.type === 'compressor' ||
                  plugin.type === 'limiter' ||
                  plugin.type === 'expander' ||
                  plugin.type === 'clipper') && (
                  <div className="display">
                    <DynamicsView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'saturator' && (
                  <div className="display">
                    <SaturationView params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'reverb' && (
                  <div className="display">
                    <ReverbTailView params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'lofi' && (
                  <div className="display">
                    <CrushView params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'gate' && (
                  <div className="display">
                    <GainReduction target={target} plugin={plugin.id} />
                  </div>
                )}
                {plugin.type === 'dualdelay' && (
                  <div className="display">
                    <DelayView params={plugin.params} width={shown} bpm={bpm} />
                  </div>
                )}
                {(plugin.type === 'roomreverb' || plugin.type === 'smoothhall') && (
                  <div className="display">
                    <ReverbView type={plugin.type} params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'envreverb' && (
                  <div className="display">
                    <EnvelopeView
                      params={plugin.params}
                      settings={plugin.settings}
                      width={shown}
                      sr={engine.sampleRate}
                    />
                  </div>
                )}
                {plugin.type === 'bandspread' && (
                  <div className="display">
                    <SpreadView params={plugin.params} width={shown} sr={engine.sampleRate} />
                  </div>
                )}
                {plugin.type === 'tuner' && (
                  <div className="display">
                    <TunerView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'analyzer' && (
                  <div className="display">
                    <AnalyzerView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'multiband' && (
                  <div className="display">
                    <MultibandView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'imager' && (
                  <div className="display">
                    <ImagerView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'dyneq' && (
                  <div className="display">
                    <DynEqView target={target} plugin={plugin} width={shown} sr={engine.sampleRate} />
                  </div>
                )}
                {plugin.type === 'deesser' && (
                  <div className="display">
                    <DeEsserView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'transient' && (
                  <div className="display">
                    <TransientView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'autofilter' && (
                  <div className="display">
                    <AutoFilterView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'flanger' && (
                  <div className="display">
                    <FlangerView params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'vocoder' && (
                  <div className="display">
                    <VocoderView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'amp' && (
                  <div className="display">
                    <AmpView params={plugin.params} width={shown} sr={engine.sampleRate} />
                  </div>
                )}
                {plugin.type === 'tapecolor' && (
                  <div className="display">
                    <TapeColorView target={target} plugin={plugin} width={shown} sr={engine.sampleRate} />
                  </div>
                )}
                {plugin.type === 'precisioneq' && (
                  <div className="display">
                    <PrecisionEqView
                      target={target}
                      plugin={plugin}
                      width={shown}
                      phone={phone}
                      knob={(d, value, label, color) => (
                        <PluginSetting
                          target={target}
                          plugin={id}
                          of={def.name}
                          def={d}
                          value={value}
                          size={34}
                          label={label}
                          color={color}
                        />
                      )}
                    />
                  </div>
                )}
                {plugin.type === 'passiveeq' && (
                  <PassiveEqView
                    target={target}
                    plugin={plugin}
                    width={shown}
                    phone={phone}
                    knob={(d, value, label, color, size) => (
                      <PluginSetting
                        target={target}
                        plugin={id}
                        of={def.name}
                        def={d}
                        value={value}
                        size={size ?? 34}
                        label={label}
                        color={color}
                      />
                    )}
                  />
                )}
                {plugin.type === 'colorbox' && (
                  <div className="display">
                    <ColorBoxMeters target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'vinylcolor' && (
                  <div className="display">
                    <VinylColorView params={plugin.params} width={shown} sr={engine.sampleRate} />
                  </div>
                )}
                {plugin.type === 'shaper' && (
                  <div className="display">
                    <ShaperView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'tamer' && (
                  <div className="display">
                    <TamerView target={target} plugin={plugin} width={shown} />
                  </div>
                )}
                {plugin.type === 'chord' && (
                  <div className="display">
                    <ChordView params={plugin.params} width={shown} />
                  </div>
                )}
                {plugin.type === 'repeat' && (
                  <div className="display">
                    <RepeatView params={plugin.params} width={shown} />
                  </div>
                )}
                {(plugin.type === 'space' || plugin.type === 'shimmer') && (
                  <SpacePicker target={target} plugin={plugin} />
                )}
                {plugin.type === 'replacer' && <KitPicker target={target} plugin={plugin} />}
                {plugin.type === 'wow' && plugin.settings?.curve && <WowDrift target={target} plugin={plugin} />}
                {bands ? (
                  <>
                    <div className="eq-strip">
                      {bands}
                      {sections}
                    </div>
                    {plugin.type === 'peq' && <PeqMatch target={target} plugin={id} />}
                  </>
                ) : (
                  sections
                )}
              </>
            )}
          </div>
          {(LADDERS.has(look.skin) || face?.ladder) && <LedLadder target={target} label="Track" />}
        </div>
        <ProBar owner={owner.name} family={look.family} />
      </PanelContext.Provider>
    </Floating>
  );
}

/**
 * A track on the Performance player, or off it, from its instrument's slot: shown where the
 * instrument's pack has what the player needs.
 */
function PerformanceButton({ track }: { track: Track }) {
  const on = onPerformance(track);
  return (
    <button
      type="button"
      className={`slot-edit perf${on ? ' on' : ''}`}
      title={
        on
          ? 'Performance on: its notes are played as phrases, each running into the next, with a Dynamics lane (press to play them one at a time)'
          : 'Performance off: each note is played on its own (press to have them played as phrases, with a Dynamics lane)'
      }
      aria-label={`${track.name}: Performance player`}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        setPerformance(track.id, !on);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Spline size={12} />
    </button>
  );
}

/** Whether an instrument has knobs of its own: a synth with them, or any sampled instrument (its microphones, tune and decay). */
function hasKnobs(i: Instrument, packs: PackSummary[]): boolean {
  if (i.type === 'synth') return Boolean(SYNTH_MACROS[i.preset]);
  if (i.type === 'sample') return true;
  return samplerKnobDefs(i, packs) !== null || playsThroughSynth(i, packs);
}

/** A pack instrument that plays through a built-in synth (Prism): that synth's window. */
function playsThroughSynth(i: Instrument, packs: PackSummary[]): boolean {
  if (i.type !== 'sampler') return false;
  return Boolean(packs.find((p) => p.id === i.pack)?.instruments.find((x) => x.name === i.name)?.synth);
}

/** What a kit's knobs do, for its window. */
const KIT_NOTE =
  "Tune moves the hits that come after it, up or down; Decay keeps that much of each hit's ring, shortening what rings now too.";
/** What a sampled instrument's knobs do (a piano's, a cello's), for its window. */
const SAMPLED_NOTE =
  "Tune moves the notes that come after it, a semitone a step: an octave either way. Decay keeps that much of each note's ring, held or let go, shortening what rings now too.";
const MICS_NOTE = (what: string) =>
  `Each microphone the ${what} was recorded with, at its own level, mixed as it plays: all the way down, a microphone is off. `;

/**
 * An instrument's picture on a phone: as wide as the window leaves it, but no taller than half the
 * screen, so on a phone on its side the knobs aren't pushed out of sight (the pictures are 16 by 9).
 */
function stagePicture(room: number, screenHeight: number): number {
  return Math.min(room, Math.round(((screenHeight * 0.5) / 9) * 16));
}

/** A synth's own knobs (Fat, Ethereal…), or a sampled instrument's (its microphones, tune, decay): turned, they change what's sounding. */
export function SynthWindow() {
  const id = useApp((s) => s.synth);
  const project = useApp((s) => s.project);
  const layout = useLayout();
  const phone = isPhone(layout);
  const vp = useViewport();
  const packs = useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
  // (its About: what the sound is, over its front until closed)
  const [about, setAbout] = useState(false);
  if (!id || !project) return null;
  const track = project.tracks.find((t) => t.id === id);
  const inst = track?.instrument;
  if (track && inst?.type === 'sample') return <SampleWindow track={track} inst={inst} project={project} />;
  // an installed plugin: HO[LO]'s window for it (its parameters, and its own window)
  if (track && inst?.type === 'plugin') {
    const at = hostedAt(project, track.id, null);
    return at ? (
      <HostedPluginWindow at={at} title={track.name} phone={phone} onClose={() => store.set({ synth: null })} />
    ) : null;
  }
  if (track && inst?.type === 'sampler')
    return playsThroughSynth(inst, packs) ? (
      <PrismPackWindow track={track} inst={inst} />
    ) : (
      <KitWindow track={track} inst={inst} packs={packs} />
    );
  if (!track || inst?.type !== 'synth') return null;
  if (FM6_SOUNDS.includes(inst.preset)) return <Fm6Window track={track} inst={inst} />;
  if (PRISM_SOUNDS.includes(inst.preset)) return <PrismWindow track={track} inst={inst} />;
  const defs = SYNTH_MACROS[inst.preset];
  if (!defs) return null;
  const close = () => store.set({ synth: null });
  const change = (param: string, value: number) =>
    gestureChange([
      {
        op: 'updateTrack',
        track: track.id,
        patch: { instrument: { ...inst, params: { ...inst.params, [param]: value } } },
      } satisfies Op,
    ]);
  const kind = synthKind(defs);
  const look = instrumentLook(inst.preset, kind);
  const width = phone ? vp.w : 580;
  const inner = width - 40;
  const v = (pid: string) => macroValue(inst.preset, inst.params, pid);
  const setting = (p: ParamDef, size: number) => (
    <Setting
      key={p.id}
      def={p}
      value={v(p.id)}
      onBegin={() => beginGesture(`${inst.preset}: ${p.name}`)}
      onEnd={endGesture}
      onChange={(x) => change(p.id, x)}
      size={size}
      {...(look.cap(p.id) ? { color: look.cap(p.id) } : {})}
    />
  );
  const groups = instrumentGroups(kind);
  const scene = instrumentScene(inst.preset, kind);
  const pick = (i: number) => {
    beginGesture(`${inst.preset}: Drawbars`);
    change('drawbars', i);
    endGesture();
  };
  return (
    <Floating
      key={id}
      width={width}
      phone={phone}
      className={`panel instrument stage-layout inst-${kind}`}
      style={look.style}
      label={inst.preset}
      onClose={close}
      header={
        <>
          <span className="name">
            <small>{scene.category}</small>
            {inst.preset}
          </span>
          <button
            type="button"
            className={`btn ghost icon about-btn${about ? ' on' : ''}`}
            title="About"
            aria-label={`About ${inst.preset}`}
            aria-expanded={about}
            onClick={() => setAbout(!about)}
          >
            <Info />
          </button>
          {!phone && <span className="muted owner-name">{track.name}</span>}
          <button
            type="button"
            className="btn ghost icon"
            title="Back to the preset's settings"
            aria-label="Back to the preset's settings"
            disabled={!inst.params}
            onClick={() => updateTrack(track.id, { instrument: { type: 'synth', preset: inst.preset } }, 'Reset')}
          >
            <RotateCcw />
          </button>
          <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </>
      }
    >
      <PanelContext.Provider value={STAGE_PANEL}>
        {about && (
          <div className="plugin-about" role="note">
            <p>{SYNTH_NOTES[inst.preset]}</p>
            <button type="button" className="btn tight" onClick={() => setAbout(false)}>
              Close
            </button>
          </div>
        )}
        <div className="stage" style={{ ['--backdrop' as string]: scene.backdrop }}>
          <SynthScene preset={inst.preset} kind={kind} width={phone ? stagePicture(inner, vp.h) : inner} />
          {kind === 'fm' && (
            <div className="stage-lcd">
              <FmLcd
                width={Math.min(360, inner)}
                name={inst.preset}
                attack={v('attack')}
                decay={v('decay')}
                release={v('release')}
                ratio={v('ratio')}
                feedback={v('feedback')}
              />
            </div>
          )}
        </div>
        {kind === 'organ' && (
          <div className="stage-drawbars">
            <Drawbars at={Math.round(v('drawbars'))} pick={pick} />
          </div>
        )}
        <div className="inst-controls">
          {(groups ?? [{ title: '', ids: defs.map((d) => d.id) }]).map((g) => (
            <section key={g.title} className="inst-group">
              {g.title && <span className="inst-group-title">{g.title}</span>}
              <div className="inst-group-knobs">
                {g.ids.map((pid) => {
                  const p = defs.find((d) => d.id === pid);
                  return p ? setting(p, 40) : null;
                })}
              </div>
            </section>
          ))}
        </div>
      </PanelContext.Provider>
    </Floating>
  );
}

/** Which page a kit's window opened on last: its own knobs, or its pads. */
let kitView: 'kit' | 'pads' = 'kit';

/**
 * A sampled instrument's window: its picture, its knobs (each microphone's level, then tune and decay),
 * and a kit's pads on a page of their own.
 */
function KitWindow({
  track,
  inst,
  packs,
}: {
  track: Track;
  inst: Extract<Instrument, { type: 'sampler' }>;
  packs: PackSummary[];
}) {
  const layout = useLayout();
  const phone = isPhone(layout);
  const vp = useViewport();
  const map = useInstrumentMap(inst);
  const [view, setView] = useState(kitView);
  // (its About: what its knobs do, over its front until closed)
  const [about, setAbout] = useState(false);
  const defs = samplerKnobDefs(inst, packs);
  if (!defs) return null;
  const title = instrumentLabel(inst);
  const mics = defs.length > 2;
  const summary = packs.find((p) => p.id === inst.pack)?.instruments.find((x) => x.name === inst.name);
  const isKit = Boolean(summary?.kit);
  // (its own picture where its words name one: a flute, a tabla; else its family's)
  const words = `${summary?.title ?? ''} ${inst.name}`;
  const grid = kitPadGrid(inst, map);
  const pads = view === 'pads' && map !== null && grid !== null;
  const show = (v: 'kit' | 'pads') => {
    kitView = v;
    setView(v);
  };
  const width = phone ? vp.w : pads ? 780 : 580;
  // (the instrument drawn by its family: a kit on its rug, a piano with its lid up…)
  const family = trackFamily(track, libraryLookup(packs));
  const stage = FAMILY_STAGES[family ?? 'other'];
  const close = () => store.set({ synth: null });
  const change = (param: string, value: number) =>
    gestureChange([
      {
        op: 'updateTrack',
        track: track.id,
        patch: { instrument: { ...inst, params: { ...inst.params, [param]: value } } },
      } satisfies Op,
    ]);
  const knob = (p: ParamDef) => (
    <Setting
      key={p.id}
      def={p}
      value={samplerKnobValue(defs, inst.params, p.id)}
      onBegin={() => beginGesture(`${title}: ${p.name}`)}
      onEnd={endGesture}
      onChange={(v) => change(p.id, v)}
      size={40}
    />
  );
  // (its pages, Kit and Pads: in the header, or on a phone in a row of their own under it)
  const pageSwitch = grid && (
    <div className="stage-pages" role="radiogroup" aria-label="Page">
      {/* biome-ignore lint/a11y/useSemanticElements: a window's pages, as a radio group */}
      <button
        type="button"
        role="radio"
        aria-checked={!pads}
        className={pads ? '' : 'on'}
        title="The kit's own knobs: tune, decay and its microphones"
        onClick={() => show('kit')}
      >
        Kit
      </button>
      {/* biome-ignore lint/a11y/useSemanticElements: a window's pages, as a radio group */}
      <button
        type="button"
        role="radio"
        aria-checked={pads}
        className={pads ? 'on' : ''}
        title="Each pad's own level, tune, velocity curve and saturator"
        onClick={() => show('pads')}
      >
        Pads
      </button>
    </div>
  );
  const sound = defs.filter((p) => p.id === 'tune' || p.id === 'decay');
  const micDefs = defs.filter((p) => !sound.includes(p));
  return (
    <Floating
      key={track.id}
      width={width}
      phone={phone}
      className={`panel instrument stage-layout inst-sampled${pads ? ' on-pads' : ''}`}
      label={title}
      onClose={close}
      header={
        <>
          <span className="name" title={title}>
            <small>{stageCategory(family, words)}</small>
            {title}
          </span>
          <button
            type="button"
            className={`btn ghost icon about-btn${about ? ' on' : ''}`}
            title="About"
            aria-label={`About ${title}`}
            aria-expanded={about}
            onClick={() => setAbout(!about)}
          >
            <Info />
          </button>
          {!phone && <span className="muted owner-name">{track.name}</span>}
          {!phone && pageSwitch}
          <button
            type="button"
            className="btn ghost icon"
            title={`Back to the ${isKit ? 'kit' : 'instrument'} as it was ${mics ? 'mixed' : 'recorded'}`}
            aria-label={`Back to the ${isKit ? 'kit' : 'instrument'}'s own settings`}
            disabled={!inst.params}
            onClick={() =>
              updateTrack(track.id, { instrument: { type: 'sampler', pack: inst.pack, name: inst.name } }, 'Reset')
            }
          >
            <RotateCcw />
          </button>
          <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </>
      }
    >
      <PanelContext.Provider value={STAGE_PANEL}>
        {phone && pageSwitch && <div className="stage-pages-row">{pageSwitch}</div>}
        {about && (
          <div className="plugin-about" role="note">
            <p>{(mics ? MICS_NOTE(isKit ? 'kit' : 'instrument') : '') + (isKit ? KIT_NOTE : SAMPLED_NOTE)}</p>
            <button type="button" className="btn tight" onClick={() => setAbout(false)}>
              Close
            </button>
          </div>
        )}
        {pads ? (
          <KitPads track={track} inst={inst} map={map} grid={grid} width={width} phone={phone} />
        ) : (
          <>
            <div className="stage" style={{ ['--backdrop' as string]: stage.backdrop }}>
              <FamilyScene family={family} words={words} width={phone ? stagePicture(width - 40, vp.h) : width - 40} />
            </div>
            <div className="inst-controls">
              {micDefs.length > 0 && (
                <section className="inst-group">
                  <span className="inst-group-title">Microphones</span>
                  <div className="inst-group-knobs">{micDefs.map(knob)}</div>
                </section>
              )}
              <section className="inst-group">
                <span className="inst-group-title">Sound</span>
                <div className="inst-group-knobs">{sound.map(knob)}</div>
              </section>
            </div>
          </>
        )}
      </PanelContext.Provider>
    </Floating>
  );
}

/** A new stage: close (a little room) and far back (the hall), at the near seat; sends added in its window. */
function newStage(): Stage {
  return { distance: 0, near: { depth: 0.12, sends: [] }, far: { depth: 0.85, sends: [] } };
}

// shown in percent; the stage keeps them as 0–1
const DISTANCE: ParamDef = { id: 'distance', name: 'Distance', min: 0, max: 100, default: 0, unit: '%' };
const DEPTH: ParamDef = { id: 'depth', name: 'Depth', min: 0, max: 100, default: 50, unit: '%' };
const SEAT_SEND: ParamDef = { id: 'level', name: 'Level', min: -60, max: 6, default: -12, unit: 'dB' };

/** A stage's seats, and the distance between them. */
export function StageWindow() {
  const target = useApp((s) => s.stage);
  const project = useApp((s) => s.project);
  const layout = useLayout();
  const phone = isPhone(layout);
  if (!target || !project) return null;
  const owner = project.tracks.find((t) => t.id === target) ?? project.buses.find((b) => b.id === target) ?? null;
  const stage = owner?.channel.stage;
  if (!owner || !stage) return null;
  const setStage = (next: Stage) => gestureChange([{ op: 'updateChannel', target, patch: { stage: next } }]);
  const applyStage = (next: Stage, label: string) => updateChannel(target, { stage: next }, label);
  const seat = (which: 'near' | 'far') => {
    const s = stage[which];
    const put = (next: Seat) => ({ ...stage, [which]: next });
    const unsent = shownBuses(project).filter(
      (b) => !s.sends.some((x) => x.bus === b.id) && !feedsBack(project.buses, target, b.id),
    );
    return (
      <div className="stage-seat">
        <span className="label">{which === 'near' ? 'Near seat' : 'Far seat'}</span>
        <Knob
          def={DEPTH}
          value={s.depth * 100}
          label="Depth"
          onBegin={() => beginGesture(`Stage: ${which === 'near' ? 'Near' : 'Far'} Depth`)}
          onEnd={endGesture}
          onChange={(v) => setStage(put({ ...s, depth: Math.round(v * 10) / 1000 }))}
        />
        {s.sends.map((x) => (
          <div key={x.bus} className="stage-send">
            <span className="grow">{project.buses.find((b) => b.id === x.bus)?.name ?? 'No bus'}</span>
            <Knob
              def={SEAT_SEND}
              value={x.level}
              size={30}
              compact
              onBegin={() => beginGesture('Stage: Send')}
              onEnd={endGesture}
              onChange={(v) =>
                setStage(
                  put({
                    ...s,
                    sends: s.sends.map((y) => (y.bus === x.bus ? { ...y, level: Math.round(v * 10) / 10 } : y)),
                  }),
                )
              }
            />
            <span className="mono">{formatDb(x.level)}</span>
            <button
              type="button"
              className="btn ghost icon"
              title="Remove this send"
              onClick={() =>
                applyStage(put({ ...s, sends: s.sends.filter((y) => y.bus !== x.bus) }), 'Stage: Remove Send')
              }
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn"
          disabled={!unsent.length}
          onClick={(e) =>
            openMenuAt(
              e.currentTarget,
              unsent.map((b) => ({
                label: b.name,
                onSelect: () =>
                  applyStage(put({ ...s, sends: [...s.sends, { bus: b.id, level: -12 }] }), 'Stage: Add Send'),
              })),
            )
          }
        >
          Send to a room…
        </button>
      </div>
    );
  };
  const close = () => store.set({ stage: null });
  return (
    <Floating
      key={target}
      width={460}
      phone={phone}
      className="stage-window"
      label="Stage"
      onClose={close}
      header={
        <>
          <span className="name">Stage</span>
          <span className="muted">{owner.name}</span>
          <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </>
      }
    >
      <div className="stage-distance">
        <span className="muted">Near</span>
        <Knob
          def={DISTANCE}
          value={stage.distance * 100}
          size={54}
          onBegin={() => beginGesture('Stage: Distance')}
          onEnd={endGesture}
          onChange={(v) => setStage({ ...stage, distance: Math.round(v * 10) / 1000 })}
        />
        <span className="muted">Far</span>
      </div>
      <div className="stage-seats">
        {seat('near')}
        {seat('far')}
      </div>
      <div className="muted plugin-note">
        Distance moves the sound between its seats at equal power (and can be automated). Depth sets a seat back: its
        direct sound darker and quieter. The seats’ sends are the sound as it reaches them, so further back is wetter.
      </div>
    </Floating>
  );
}

/** A Wow & Flutter following a drift curve in the song's files (a creation's own), and the way back to its own. */
function WowDrift({ target, plugin }: { target: string; plugin: Plugin }) {
  const files = useApp((s) => s.project?.files);
  const id = plugin.settings?.curve ?? '';
  const name = files?.find((f) => f.id === id)?.name ?? id;
  return (
    <div className="display space-picker">
      <span>
        <span className="label">Drift</span> follows the song’s curve <strong>{name}</strong>, exactly as it was made.
      </span>
      <button
        type="button"
        className="btn"
        onClick={() =>
          apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { settings: { curve: '' } } }], 'Drift')
        }
      >
        Generate its own instead
      </button>
    </div>
  );
}

/** Convolution Reverb's (or Shimmer's) space: a generated one, or a pack's response file. */
function SpacePicker({ target, plugin }: { target: string; plugin: Plugin }) {
  const packs = useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
  const space = Math.round(paramValue(plugin.type, plugin.params, 'space'));
  const files = packs.flatMap((p) =>
    (p.impulses ?? []).map((i) => ({ key: `${p.id}/${i.name}`, title: i.title, pack: p.name })),
  );
  const set = (patch: { params?: Record<string, number>; settings?: Record<string, string> }, label: string) =>
    apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch }], label);
  return (
    <div className="display space-picker">
      <label className="hstack">
        <span className="label">Space</span>
        <select
          className="select"
          value={space}
          onChange={(e) => set({ params: { space: Number(e.target.value) } }, 'Space')}
        >
          {SPACE_NAMES.map((n, i) => (
            <option key={n} value={i}>
              {n.replace(/\b\w/g, (c) => c.toUpperCase())}
            </option>
          ))}
          <option value={SPACE_FILE}>From a file…</option>
        </select>
      </label>
      {space >= SPACE_FILE && (
        <label className="hstack">
          <span className="label">Response</span>
          <select
            className="select"
            value={plugin.settings?.ir ?? ''}
            onChange={(e) => set({ settings: { ir: e.target.value } }, 'Impulse Response')}
          >
            <option value="">{files.length ? 'Choose a response' : 'No pack has responses yet'}</option>
            {files.map((f) => (
              <option key={f.key} value={f.key}>
                {f.title} ({f.pack})
              </option>
            ))}
          </select>
        </label>
      )}
      <span className="muted plugin-hint">
        {space >= SPACE_FILE
          ? 'A recorded or exported response, played as it is.'
          : 'Generated to a design: Variation picks another room of the same kind, Decay scales how long it rings.'}
      </span>
    </div>
  );
}

/** The kits a Drum Replacer can play: the built-in ones, then every installed pack's drums and percussion. */
function useKits(): { key: string; title: string; pack: string }[] {
  const packs = useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
  return packs.flatMap((p) =>
    p.instruments
      .filter((i) => /drum|kit|percussion/i.test(i.category))
      .map((i) => ({ key: `${p.id}/${i.name}`, title: i.title, pack: p.name })),
  );
}

/** A Drum Replacer's kit and the piece it plays, and its hits as notes of their own. */
function KitPicker({ target, plugin }: { target: string; plugin: Plugin }) {
  const kits = useKits();
  const track = useApp((s) => s.project?.tracks.find((t) => t.id === target));
  useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.version,
  );
  const kit = plugin.settings?.kit ?? '';
  const src = kitSource(kit);
  const piece = Math.round(paramValue('replacer', plugin.params, 'piece'));
  const [pack = '', ...rest] = src.kind === 'pack' ? src.key.split('/') : [];
  const load = src.kind === 'pack' ? library.state(pack, rest.join('/')) : undefined;
  const set = (patch: { params?: Record<string, number>; settings?: Record<string, string> }, label: string) =>
    apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch }], label);
  const known = src.kind === 'synth' || kits.some((k) => k.key === kit);
  const [busy, setBusy] = useState(false);
  return (
    <div className="display space-picker">
      <label className="hstack">
        <span className="label">Kit</span>
        <select className="select" value={kit} onChange={(e) => set({ settings: { kit: e.target.value } }, 'Kit')}>
          <optgroup label="Built in">
            {DRUM_PRESETS.map((name) => (
              <option key={name} value={name === 'Drum Synth' ? '' : `synth:${name}`}>
                {name}
              </option>
            ))}
          </optgroup>
          {kits.length > 0 && (
            <optgroup label="Packs">
              {kits.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.pack.toLowerCase().includes(k.title.toLowerCase()) ? k.pack : `${k.title} (${k.pack})`}
                </option>
              ))}
            </optgroup>
          )}
          {!known && <option value={kit}>{rest.join('/') || kit} (not installed)</option>}
        </select>
      </label>
      <label className="hstack">
        <span className="label">Piece</span>
        <select
          className="select"
          value={piece}
          onChange={(e) => set({ params: { piece: Number(e.target.value) } }, 'Piece')}
        >
          {DRUM_PIECES.map((p, i) => (
            <option key={p.key} value={i}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {track?.kind === 'audio' && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          title="The hits heard in this track’s recordings, as notes on a new track playing this kit"
          onClick={() => {
            setBusy(true);
            void hitsToMidi(target, plugin.id).finally(() => setBusy(false));
          }}
        >
          {busy ? 'Listening…' : 'Hits to MIDI'}
        </button>
      )}
      <span className="muted plugin-hint">
        {load?.state === 'loading'
          ? `Loading the kit (${load.done} of ${load.total})…`
          : load?.state === 'error'
            ? `The kit couldn’t load: ${load.message}`
            : 'Set the Threshold just under the softest hit, and Detect Low and High around the drum, so its neighbors’ spill isn’t heard as hits.'}
      </span>
    </div>
  );
}

/**
 * Convolution Reverb's and Shimmer's knobs: the space has its own menu, and a file's response has no
 * variation or decay.
 */
function spaceKnob(type: string, id: string, params: Record<string, number>): boolean {
  if (id === 'space') return false;
  const file = Math.round(paramValue(type, params, 'space')) >= SPACE_FILE;
  return !(file && (id === 'seed' || id === 'decay'));
}
