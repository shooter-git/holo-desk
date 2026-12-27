/**
 * The Piano Roll: the keyboard down the left, the notes on a grid. Drag a note up or down to change
 * its pitch, sideways to move it, by its edges to change its length; the lane underneath sets each
 * note's velocity or draws any controller (mod wheel, expression, sustain, pitch bend, aftertouch,
 * any CC number).
 */

import { inKey, intoKey, keySpans, legatoGapOf, slursInto, stepInKey } from '@holo/agent/edits';
import {
  type ArticulationKind,
  type ArticulationOffer,
  type CCPoint,
  DIVISIONS,
  MAIN_ARTICULATION,
  type Note,
  newRegion,
  noteArticulation,
  noteName,
  PPQ,
  type Project,
  quantize,
  type Region,
  scaleAt,
} from '@holo/session';
import { Eraser, Layers2, MousePointer2, Pencil, ZoomIn, ZoomOut } from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  apply,
  deleteNotes,
  ensureAudio,
  locate,
  moveIntoKey,
  quantizeSelection,
  replaceNotes,
  transposeSelection,
} from '../app/actions.ts';
import { hintFrozen } from '../app/freeze-actions.ts';
import { isPhone, isTouch, useLayout } from '../app/layout.ts';
import {
  drawKind,
  drawnOn,
  legatoShapes,
  offersFor,
  runShape,
  setArticulation,
  setArticulations,
  shapeTools,
  slurringKinds,
  unheardSlur,
} from '../app/note-shaping.ts';
import { useKitMaps } from '../app/note-view.ts';
import {
  drawOthers,
  editOther,
  inView,
  OTHERS_MODES,
  type OtherTrack,
  otherAt,
  othersMode,
  othersPatch,
  otherTracks,
  sameOthers,
} from '../app/other-notes.ts';
import { store, useApp } from '../app/store.ts';
import { engine } from '../audio/engine.ts';
import { midi } from '../audio/midi.ts';
import { barAt, barsIn, gridLines, snapTick, zoomSnap } from './bars.ts';
import { cycleRgb } from './cycle-colors.ts';
import {
  alpha,
  movePlayhead,
  prepare,
  roundRect,
  useFontRedraw,
  useFrame,
  useMedia,
  useSize,
  velocityColor,
} from './frame.ts';
import {
  capture,
  edgeScroll,
  type Gesture,
  type GestureOptions,
  isMenuPress,
  MAC,
  Pinch,
  screenDpr,
  useWheel,
} from './gesture.ts';
import { keyShort } from './key-short.ts';
import { drawKeys, drawLanes } from './keys.ts';
import { type MenuEntry, openMenu, openMenuAt } from './menu.tsx';
import { QuantizeButton, QuantizePanel, quantizeHint } from './Quantize.tsx';
import { drawRulerMarks } from './ruler.ts';
import { useLibraryPacks } from './track-icons.tsx';
import { UndoRedo } from './UndoRedo.tsx';
import { TrackChip, UprightBar } from './UprightBar.tsx';
import { DOUBLE_TAP_MS, TouchPan, Viewport, WHEEL_ZOOM, ZOOM } from './view.ts';

export const rollView = new Viewport(store.get().pianoZoom);

/** The hatching over a note outside the key: made once. */
let hatch: CanvasPattern | null = null;
function hatchOf(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (hatch) return hatch;
  const tile = document.createElement('canvas');
  tile.width = 6;
  tile.height = 6;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.strokeStyle = 'rgba(8,10,12,0.55)';
  t.lineWidth = 1.5;
  t.beginPath();
  for (const d of [-6, 0, 6]) {
    t.moveTo(d - 1, 7);
    t.lineTo(d + 7, -1);
  }
  t.stroke();
  hatch = ctx.createPattern(tile, 'repeat');
  return hatch;
}

/** The dots over a note on a short articulation (pizzicato, spiccato, staccato): made once. */
let dots: CanvasPattern | null = null;
function dotsOf(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (dots) return dots;
  const tile = document.createElement('canvas');
  tile.width = 5;
  tile.height = 5;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.fillStyle = 'rgba(8,10,12,0.5)';
  t.fillRect(1, 1, 2, 2);
  dots = ctx.createPattern(tile, 'repeat');
  return dots;
}

/** The lanes: id, the short name the narrow picker shows, the full name (for undo). */
const LANES: [string, string, string][] = [
  ['velocity', 'Vel', 'Velocity'],
  ['1', 'Mod', 'Mod Wheel (CC 1)'],
  ['11', 'Expr', 'Expression (CC 11)'],
  ['64', 'Sust', 'Sustain (CC 64)'],
  ['7', 'Vol', 'Volume (CC 7)'],
  ['10', 'Pan', 'Pan (CC 10)'],
  ['pb', 'Bend', 'Pitch Bend'],
  ['at', 'AT', 'Aftertouch'],
  ['2', 'Breath', 'Breath (CC 2)'],
  ['74', 'Bright', 'Brightness (CC 74)'],
];

// the velocity colors are mixed once per velocity, not per note per frame
const velColors = new Map<number, string>();
function velColor(v: number): string {
  let c = velColors.get(v);
  if (!c) {
    c = velocityColor(v);
    velColors.set(v, c);
  }
  return c;
}

interface NoteRef {
  note: Note;
  region: Region;
}

interface Preview {
  /** Notes being dragged, as they would be. */
  changed: Map<Note, Note>;
  /** A note being drawn. */
  drawing?: { start: number; length: number; pitch: number };
  marquee?: { x0: number; y0: number; x1: number; y1: number };
  /** Controller points being drawn. */
  points?: CCPoint[];
  /** Notes being put on articulations along the Articulation lane, by kind. */
  arts?: Map<Note, string>;
}

function lanePoints(regions: Region[], lane: string): { region: Region; at: number; value: number }[] {
  const out: { region: Region; at: number; value: number }[] = [];
  for (const r of regions) for (const [t, v] of r.cc[lane] ?? []) out.push({ region: r, at: r.start + t, value: v });
  return out.sort((a, b) => a.at - b.at);
}

const laneRange = (lane: string) => (lane === 'pb' ? { min: -8192, max: 8191 } : { min: 0, max: 127 });

/** The Articulation lane's entry in the lane picker (only for a track that's offered articulations). */
const ART_LANE: [string, string, string] = ['art', 'Art', 'Articulation'];

const startOf = (r: NoteRef) => r.region.start + r.note.t;

/**
 * The other tracks shown behind this one's notes: the same list till one of them would be drawn
 * differently. Whether a track is a kit is in its instrument's map, fetched here if it isn't known.
 */
function useOthers(): readonly OtherTrack[] {
  const project = useApp((s) => s.project);
  const editing = useApp((s) => s.selectedTrack);
  const more = useApp((s) => s.moreTracks);
  const mode = useApp(othersMode);
  const maps = useKitMaps(
    mode === 'off' ? [] : (project?.tracks.filter((t) => mode === 'all' || more.includes(t.id)) ?? []),
  );
  const last = useRef<readonly OtherTrack[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: isKitNow reads the maps
  const now = useMemo(() => otherTracks(project, editing, more, mode), [project, editing, more, mode, maps]);
  if (!sameOthers(last.current, now)) last.current = now;
  return last.current;
}

/** How far beside another track's note a mouse's press still counts as on it, and a finger's. */
const NEAR = 1;
const NEAR_TOUCH = 8;

/** Edge of a note a mouse grabs, and the wider one a finger does. */
const EDGE = 8;
const EDGE_TOUCH = 14;

export function PianoRoll() {
  const layout = useLayout();
  const phone = isPhone(layout);
  const project = useApp((s) => s.project);
  const trackId = useApp((s) => s.selectedTrack);
  const selectedRegionIds = useApp((s) => s.selectedRegions);
  const selectedNotes = useApp((s) => s.selectedNotes);
  const keyHeight = useApp((s) => (phone ? Math.max(18, s.keyHeight) : s.keyHeight));
  const tool = useApp((s) => s.tool);
  const grid = useApp((s) => s.grid);
  const lane = useApp((s) => s.lane);
  const middleC = useApp((s) => s.middleC);
  const cycleFrom = useApp((s) => s.cycleFrom);
  const keyOn = useApp((s) => s.rollKey);
  /** The tonic marked on the keyboard: the key's at the view's left edge (it changes where the key does). */
  const tonicShown = useRef<number | null>(null);
  const follow = useApp((s) => s.follow);

  const track = project?.tracks.find((t) => t.id === trackId) ?? null;
  const packs = useLibraryPacks();
  // what the track is offered from its pack, each of its articulations' way of playing, and those a
  // Performance part slurs (a tie line between its notes that will)
  // biome-ignore lint/correctness/useExhaustiveDependencies: offersFor reads the track's instrument and the packs
  const offers = useMemo(() => offersFor(track), [track?.instrument, track?.kind, packs]);
  const arts = track?.articulations;
  const kindOf = useMemo(() => {
    const out = new Map<string, ArticulationKind>();
    for (const a of arts ?? []) out.set(a.id, noteArticulation({ articulations: arts ?? [] }, a.id));
    return out;
  }, [arts]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: slurringKinds reads the track's instrument, its list and the packs
  const slurring = useMemo(() => slurringKinds(track), [track?.instrument, arts, packs]);
  /** The lane shown: the Articulation lane only for a track that's offered articulations. */
  const laneId = lane === 'art' && !offers.length ? 'velocity' : lane;
  const notesBox = useRef<HTMLDivElement>(null);
  const keysBox = useRef<HTMLDivElement>(null);
  const laneBox = useRef<HTMLDivElement>(null);
  const keysCanvas = useRef<HTMLCanvasElement>(null);
  const notesCanvas = useRef<HTMLCanvasElement>(null);
  const rulerCanvas = useRef<HTMLCanvasElement>(null);
  const laneCanvas = useRef<HTMLCanvasElement>(null);
  const rulerBox = useRef<HTMLDivElement>(null);
  const size = useSize(notesBox);
  const laneSize = useSize(laneBox);
  const rulerSize = useSize(rulerBox);
  const preview = useRef<Preview | null>(null);
  /** Everything redraws; the keys and the lane also on their own, for what touches only them. */
  const dirty = useRef(true);
  const keysDirty = useRef(false);
  const laneDirty = useRef(false);
  const held = useRef(new Set<number>());
  const lastLength = useRef(PPQ / 2);
  const lastVelocity = useRef(100);
  /** The lane's height: the layout's, until the splitter is dragged. */
  const [laneOverride, setLaneOverride] = useState<number | null>(null);
  const laneHeight = laneOverride ?? (layout === 'phone-landscape' ? 40 : phone ? 70 : 96);
  const keysWidth = phone ? 44 : 66;
  const selected = useMemo(() => new Set(selectedNotes), [selectedNotes]);
  const lastTap = useRef(0);
  const others = useOthers();
  /** The other track whose note the last press was on: a second one soon after opens it. */
  const lastOther = useRef<string | null>(null);
  /** The next track opened keeps the view where it is (it was opened by a note in it). */
  const keepView = useRef(false);
  /** When the lane's splitter was last pressed, for its double-click. */
  const lastLanePress = useRef(0);
  const gesture = useRef<Gesture | null>(null);
  const menuAt = useRef<((ev: PointerEvent) => void) | null>(null);
  /** What the next gesture does if it turns out to be a tap (a finger's second tap on a note), set as it starts. */
  const tapAt = useRef<(() => void) | null>(null);
  const pinch = useRef(new Pinch());
  const zoomTimer = useRef(0);
  const playhead = useRef<HTMLDivElement>(null);
  const lastDpr = useRef(screenDpr());
  const lastTick = useRef(Number.NaN);

  const gridTicks = DIVISIONS[grid] ?? PPQ / 4;
  const total = 128 * keyHeight;

  // The notes on screen: every region of the selected track, in order of where they start. They
  // are the track's regions and nothing else of it: a fader moved on the track's strip gives a new
  // track with the same regions, and the notes aren't gone through again for it.
  const regions = track?.regions;
  const refs = useMemo<NoteRef[]>(() => {
    if (!regions) return [];
    const out = regions.flatMap((region) => region.notes.map((note) => ({ note, region })));
    return out.sort((a, b) => startOf(a) - startOf(b));
  }, [regions]);
  // the longest note: how far left of the view a note may start and still reach into it
  const longest = useMemo(() => refs.reduce((m, r) => Math.max(m, r.note.d), 0), [refs]);
  const lanePts = useMemo(
    () => (regions && laneId !== 'velocity' && laneId !== 'art' ? lanePoints(regions, laneId) : []),
    [regions, laneId],
  );

  // Everything the surfaces read: a change to any of it redraws them all. Of the song that is its
  // meter, and the track's regions and color, not the song itself: every fader, knob and mute
  // anywhere is a new song, and none of them is drawn here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawing reads, not what the effect touches
  useEffect(() => {
    dirty.current = true;
  }, [
    project?.meter,
    regions,
    others,
    track?.id,
    track?.color,
    selectedRegionIds,
    selected,
    keyHeight,
    gridTicks,
    keyOn,
    project?.key,
    project?.keys,
    project?.cycle,
    cycleFrom,
    laneId,
    kindOf,
    slurring,
    offers,
    middleC,
    size,
    laneSize,
    rulerSize,
    keysWidth,
  ]);

  useEffect(() => rollView.subscribe(() => (dirty.current = true)), []);
  useFontRedraw(dirty);
  useEffect(() => () => gesture.current?.abort(), []);
  // a rotation resets the lane to the layout's height
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a layout change, which it doesn't read
  useEffect(() => setLaneOverride(null), [layout]);

  // when a track opens (and only then): show it from the playhead, or its selected or first region,
  // centered on the notes in view
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the track changes, not on every edit
  useLayoutEffect(() => {
    if (!track || !size.h) return;
    if (keepView.current) {
      keepView.current = false;
      return;
    }
    const at = engine.positionTick();
    const first = track.regions.find((r) => selectedRegionIds.includes(r.id)) ?? track.regions[0];
    const from = at > 0 ? at : (first?.start ?? 0);
    rollView.x = Math.max(0, from - PPQ);
    const span = size.w / rollView.pxPerTick;
    const all = track.regions.flatMap((r) => r.notes.map((n) => ({ at: r.start + n.t, p: n.p })));
    const near = all.filter((n) => n.at >= rollView.x && n.at < rollView.x + span);
    const pitches = (near.length ? near : all).map((n) => n.p);
    const mid = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : 66;
    rollView.y = Math.max(0, Math.min(total - size.h, (127 - mid) * keyHeight - size.h / 2));
    rollView.emit();
  }, [track?.id, size.h > 0]);

  // keys lit by what's being played live
  useEffect(
    () =>
      midi.onEvent((e) => {
        const kind = e.status & 0xf0;
        if (kind === 0x90 && e.d2 > 0) held.current.add(e.d1);
        else if (kind === 0x80 || kind === 0x90) held.current.delete(e.d1);
        keysDirty.current = true;
      }),
    [],
  );

  const yOf = (p: number) => (127 - p) * keyHeight - rollView.y;
  const pitchAt = (y: number) => Math.max(0, Math.min(127, 127 - Math.floor((y + rollView.y) / keyHeight)));
  const maxY = Math.max(0, total - size.h);

  // ---- drawing ----

  const drawKeyboard = () => {
    const kctx = prepare(keysCanvas.current, keysWidth, size.h, true);
    if (!kctx) return;
    drawKeys(kctx, {
      width: keysWidth,
      height: size.h,
      keyHeight,
      yOf,
      color: track?.color ?? '#5cb8ff',
      lit: held.current,
      middleC,
      tonic: tonicShown.current,
    });
  };

  /** The refs that can reach into the view, from the first that may to the first that can't. */
  const visibleRefs = (from: number, to: number): [number, number] => {
    let lo = 0;
    let hi = refs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (startOf(refs[mid] as NoteRef) < from - longest) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < refs.length && startOf(refs[end] as NoteRef) <= to) end++;
    return [lo, end];
  };

  const drawNotes = (p: Project) => {
    const w = size.w;
    const h = size.h;
    const v = rollView;
    const pv = preview.current;

    const ctx = prepare(notesCanvas.current, w, h, true);
    if (ctx) {
      // (the keys' rows cover the canvas; under them, all of it is filled, as an opaque canvas must be)
      ctx.fillStyle = '#121418';
      ctx.fillRect(0, 0, w, h);
      // the song's key, where it has one and it's shown: its rows lighter, the others darker
      const spans = keyOn ? keySpans(p, Math.max(0, v.xToTick(0)), Math.max(1, v.xToTick(w))) : [];
      const scaleFor = (tick: number) =>
        spans.find((s) => tick >= s.from && tick < s.to)?.scale ?? (keyOn ? scaleAt(p, Math.max(0, tick)) : null);
      const tonic = spans[0]?.scale.tonic ?? null;
      if (tonic !== tonicShown.current) {
        tonicShown.current = tonic;
        keysDirty.current = true;
      }
      drawLanes(
        ctx,
        w,
        h,
        keyHeight,
        yOf,
        spans.map((s) => ({ x0: v.tickToX(s.from), x1: v.tickToX(s.to), tonic: s.scale.tonic, steps: s.scale.steps })),
      );
      // regions: lighter where the track has one, the selected ones a touch more
      for (const r of track?.regions ?? []) {
        const x0 = v.tickToX(r.start);
        const x1 = v.tickToX(r.start + r.length);
        if (x1 < 0 || x0 > w) continue;
        ctx.fillStyle = selectedRegionIds.includes(r.id)
          ? alpha(track?.color ?? '#5cb8ff', 0.07)
          : 'rgba(255,255,255,0.025)';
        ctx.fillRect(x0, 0, x1 - x0, h);
        ctx.fillStyle = alpha(track?.color ?? '#5cb8ff', 0.5);
        ctx.fillRect(x0, 0, 1, h);
        ctx.fillRect(x1 - 1, 0, 1, h);
      }
      // (each bar in its own time signature)
      for (const line of gridLines(p.meter, v.x, v.xToTick(w), v.pxPerTick, 9, gridTicks)) {
        const x = Math.round(v.tickToX(line.tick)) + 0.5;
        ctx.fillStyle =
          line.kind === 'bar'
            ? 'rgba(255,255,255,0.12)'
            : line.kind === 'beat'
              ? 'rgba(255,255,255,0.055)'
              : 'rgba(255,255,255,0.025)';
        ctx.fillRect(x, 0, 1, h);
      }
      if (p.cycle.on) {
        ctx.fillStyle = `rgba(${cycleRgb(store.get().cycleFrom)}, 0.045)`;
        ctx.fillRect(v.tickToX(p.cycle.start), 0, (p.cycle.end - p.cycle.start) * v.pxPerTick, h);
      }

      // the other tracks' notes, behind this one's
      drawOthers(ctx, others, {
        width: w,
        height: h,
        keyHeight,
        pxPerTick: v.pxPerTick,
        tickToX: (t) => v.tickToX(t),
        xToTick: (x) => v.xToTick(x),
        yOf,
      });

      // notes
      ctx.font = `600 ${Math.min(10.5, keyHeight - 3)}px Inter Variable, system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      const drawNote = (n: Note, region: Region, isSel: boolean, ghost = false, kindNow?: string) => {
        const x = v.tickToX(region.start + n.t);
        const nw = Math.max(3, n.d * v.pxPerTick - 1);
        const y = yOf(n.p) + 1;
        const nh = keyHeight - 2;
        if (x > w || x + nw < 0 || y > h || y + nh < 0) return;
        const c = velColor(n.v);
        ctx.globalAlpha = ghost ? 0.35 : 1;
        roundRect(ctx, x, y, nw, nh, Math.min(3, nh / 3));
        ctx.fillStyle = isSel ? '#ffffff' : c;
        ctx.fill();
        ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(0,0,0,0.55)';
        ctx.lineWidth = isSel ? 1.25 : 1;
        ctx.stroke();
        // a note outside the key is hatched (the key's own notes are plain)
        const outside = keyOn && !inKey(scaleFor(region.start + n.t), n.p);
        if (outside) {
          const hatch = hatchOf(ctx);
          if (hatch) {
            roundRect(ctx, x, y, nw, nh, Math.min(3, nh / 3));
            ctx.fillStyle = hatch;
            ctx.fill();
          }
        }
        // a lighter top edge gives the note its shape without a gradient per note
        if (!isSel && nh > 4) {
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(x + 1, y + 1, Math.max(1, nw - 2), 1);
        }
        // its articulation, whether the note has room for its letter, and then for its name
        const k = kindNow
          ? (offers.find((o) => o.kind === kindNow) ?? MAIN_ARTICULATION)
          : n.art
            ? kindOf.get(n.art)
            : undefined;
        const room = nw >= 14 && nh >= 8;
        const cw = !k?.suffix
          ? 0
          : room
            ? Math.min(nw - 2, k.letter.length > 1 ? 15 : 10)
            : Math.max(2, Math.min(3, nw - 1));
        const textX = x + cw + 4;
        const named = nw > 30 + textX - x && nh >= 10;
        // the velocity, as a line inside the note: along its middle, or, where it has its name, under that
        // (a pixel clear of the letters: on low keys that's the note's bottom edge)
        if (nw > 10 && nh > 6) {
          const down = named ? nh - (nh < 14 ? 1 : 2) : nh / 2 - 0.5;
          ctx.fillStyle = 'rgba(0,0,0,0.35)';
          ctx.fillRect(x + 2, y + down, Math.max(2, (nw - 4) * (n.v / 127)), 1);
        }
        // the articulation (none on the instrument's own: a plain part looks as it did): dots over a
        // short one, a dark notch at its start at any zoom, and its letter there where there's room
        if (k?.suffix) {
          if (k.short) {
            const pattern = dotsOf(ctx);
            if (pattern) {
              roundRect(ctx, x, y, nw, nh, Math.min(3, nh / 3));
              ctx.fillStyle = pattern;
              ctx.fill();
            }
          }
          ctx.fillStyle = 'rgba(8,10,12,0.8)';
          ctx.fillRect(x + 1, y + 1, cw, nh - 2);
          if (room) {
            ctx.fillStyle = k.color;
            ctx.textAlign = 'center';
            ctx.fillText(k.letter, x + 1 + cw / 2, y + nh / 2 + 0.5);
            ctx.textAlign = 'start';
          }
        }
        if (named) {
          // dark text on bright notes, light text on the violets and blues of soft ones (and, a little
          // further up, over hatching or on a faint note, which dark letters would be lost in)
          ctx.fillStyle =
            isSel || n.v >= (outside || ghost ? 64 : 50) ? 'rgba(8,10,12,0.85)' : 'rgba(235,241,255,0.92)';
          ctx.fillText(noteName(n.p, middleC), textX, y + nh / 2 + 0.5);
        }
        ctx.globalAlpha = 1;
      };
      // dragged notes may be anywhere, so a drag draws them all; otherwise only those in reach
      const [from, to] = pv?.changed.size ? [0, refs.length] : visibleRefs(v.x, v.xToTick(w));
      for (let i = from; i < to; i++) {
        const r = refs[i] as NoteRef;
        const changed = pv?.changed.get(r.note);
        if (changed) drawNote(r.note, r.region, false, true);
        drawNote(changed ?? r.note, r.region, selected.has(r.note) || !!changed, false, pv?.arts?.get(r.note));
      }
      // a thin tie between the notes a Performance part will slur (as the notes alone say: its voices aside)
      if (slurring.size && !pv?.changed.size && track) {
        const gap = legatoGapOf(track);
        const kindAt = (r: NoteRef) => (r.note.art && kindOf.get(r.note.art)?.kind) || MAIN_ARTICULATION.kind;
        ctx.strokeStyle = 'rgba(235,241,255,0.6)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        for (let i = from; i < to; i++) {
          const a = refs[i] as NoteRef;
          const ka = kindAt(a);
          if (!slurring.has(ka)) continue;
          const aStart = startOf(a);
          const aEnd = aStart + a.note.d;
          let best: NoteRef | null = null;
          /** Where a note on another articulation starts after this one: legato never crosses that change. */
          let change = Number.POSITIVE_INFINITY;
          for (let j = i + 1; j < refs.length; j++) {
            const b = refs[j] as NoteRef;
            const bStart = startOf(b);
            if (bStart > aEnd + PPQ || bStart > change) break;
            if (bStart <= aStart) continue;
            if (kindAt(b) !== ka) {
              change = Math.min(change, bStart);
              continue;
            }
            if (bStart > change) break;
            if (!slursInto({ ...a.note, t: aStart }, { ...b.note, t: bStart }, p.tempo, gap)) continue;
            if (!best || Math.abs(b.note.p - a.note.p) < Math.abs(best.note.p - a.note.p)) best = b;
          }
          if (!best) continue;
          const x0 = v.tickToX(aEnd) - 3;
          const x1 = v.tickToX(startOf(best)) + 3;
          if (x1 < 0 || x0 > w) continue;
          const y0 = yOf(a.note.p) + keyHeight / 2;
          const y1 = yOf(best.note.p) + keyHeight / 2;
          ctx.moveTo(x0, y0);
          ctx.quadraticCurveTo((x0 + x1) / 2, Math.max(y0, y1) + keyHeight * 0.6, x1, y1);
        }
        ctx.stroke();
      }
      if (pv?.drawing) {
        const d = pv.drawing;
        drawNote(
          { t: d.start, d: d.length, p: d.pitch, v: lastVelocity.current },
          { start: 0 } as Region,
          true,
          false,
          drawKind(track),
        );
      }
      if (pv?.marquee) {
        const mq = pv.marquee;
        ctx.fillStyle = 'rgba(92,184,255,0.1)';
        ctx.strokeStyle = 'rgba(92,184,255,0.8)';
        ctx.fillRect(Math.min(mq.x0, mq.x1), Math.min(mq.y0, mq.y1), Math.abs(mq.x1 - mq.x0), Math.abs(mq.y1 - mq.y0));
        ctx.strokeRect(
          Math.min(mq.x0, mq.x1) + 0.5,
          Math.min(mq.y0, mq.y1) + 0.5,
          Math.abs(mq.x1 - mq.x0),
          Math.abs(mq.y1 - mq.y0),
        );
      }
    }

    // ruler
    const rctx = prepare(rulerCanvas.current, rulerSize.w, rulerSize.h, true);
    if (rctx) {
      rctx.fillStyle = '#1b1e23';
      rctx.fillRect(0, 0, rulerSize.w, rulerSize.h);
      rctx.font = '600 10.5px Inter Variable, system-ui, sans-serif';
      drawRulerMarks(rctx, p.meter, v, rulerSize.w, rulerSize.h);
      rctx.fillStyle = '#0b0d10';
      rctx.fillRect(0, rulerSize.h - 1, rulerSize.w, 1);
    }
  };

  const drawLane = (p: Project) => {
    const v = rollView;
    const pv = preview.current;
    const lctx = prepare(laneCanvas.current, laneSize.w, laneSize.h, true);
    if (!lctx || !track) return;
    const lw = laneSize.w;
    const lh = laneSize.h;
    lctx.fillStyle = '#101215';
    lctx.fillRect(0, 0, lw, lh);
    lctx.fillStyle = 'rgba(255,255,255,0.04)';
    if (laneId !== 'art') for (const f of [0.25, 0.5, 0.75]) lctx.fillRect(0, Math.round(lh * f) + 0.5, lw, 1);
    if (laneId === 'art') {
      // a row for each articulation offered, the instrument's own at the bottom; a band for each note
      // in the row of the one it's on, across its length
      const rows = offers.length;
      const rh = (lh - 4) / rows;
      const rowTop = (kind: string) =>
        2 +
        (rows -
          1 -
          Math.max(
            0,
            offers.findIndex((o) => o.kind === kind),
          )) *
          rh;
      lctx.font = `600 ${Math.max(8, Math.min(10.5, rh - 3))}px Inter Variable, system-ui, sans-serif`;
      lctx.textBaseline = 'middle';
      for (let i = 0; i < rows; i++) {
        const top = 2 + (rows - 1 - i) * rh;
        lctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.045)';
        lctx.fillRect(0, top, lw, rh);
      }
      const [from, to] = pv?.arts?.size ? [0, refs.length] : visibleRefs(v.x, v.xToTick(lw));
      for (let i = from; i < to; i++) {
        const r = refs[i] as NoteRef;
        const kind = pv?.arts?.get(r.note) ?? (r.note.art && kindOf.get(r.note.art)?.kind) ?? MAIN_ARTICULATION.kind;
        const offer = offers.find((o) => o.kind === kind) ?? (offers[0] as ArticulationOffer);
        const x0 = v.tickToX(r.region.start + r.note.t);
        const x1 = v.tickToX(r.region.start + r.note.t + r.note.d);
        if (x1 < -2 || x0 > lw + 2) continue;
        const top = rowTop(offer.kind);
        lctx.fillStyle = offer.color;
        lctx.globalAlpha = offer.suffix ? 0.9 : 0.55;
        lctx.fillRect(x0, top + 1, Math.max(2, x1 - x0 - 1), Math.max(2, rh - 2));
        lctx.globalAlpha = 1;
        if (selected.has(r.note)) {
          lctx.strokeStyle = '#ffffff';
          lctx.lineWidth = 1;
          lctx.strokeRect(x0 + 0.5, top + 1.5, Math.max(2, x1 - x0 - 2), Math.max(1, rh - 3));
        }
      }
      // the rows' names, over what's under them at the lane's left
      offers.forEach((o, i) => {
        const top = 2 + (rows - 1 - i) * rh;
        const label = rh >= 12 ? o.name : o.letter || 'A';
        const tw = lctx.measureText(label).width;
        lctx.fillStyle = 'rgba(16,18,21,0.78)';
        lctx.fillRect(2, top + 1, tw + 6, Math.max(2, rh - 2));
        lctx.fillStyle = o.suffix ? o.color : '#aeb6c2';
        lctx.fillText(label, 5, top + rh / 2 + 0.5);
      });
    } else if (laneId === 'velocity') {
      const [from, to] = pv?.changed.size ? [0, refs.length] : visibleRefs(v.x, v.xToTick(lw));
      for (let i = from; i < to; i++) {
        const r = refs[i] as NoteRef;
        const n = pv?.changed.get(r.note) ?? r.note;
        const x = v.tickToX(r.region.start + n.t);
        if (x < -4 || x > lw + 4) continue;
        const bh = (n.v / 127) * (lh - 6);
        const isSel = selected.has(r.note);
        lctx.fillStyle = isSel ? '#ffffff' : velColor(n.v);
        lctx.fillRect(x, lh - bh, 2, bh);
        lctx.beginPath();
        lctx.arc(x + 1, lh - bh, isSel ? 3.5 : 2.5, 0, Math.PI * 2);
        lctx.fill();
      }
    } else {
      const { min, max } = laneRange(laneId);
      const pts = pv?.points ? pv.points.map(([at, value]) => ({ at, value })) : lanePts;
      const yv = (val: number) => lh - 3 - ((val - min) / (max - min)) * (lh - 6);
      lctx.strokeStyle = track.color;
      lctx.fillStyle = alpha(track.color, 0.22);
      lctx.lineWidth = 1.5;
      if (pts.length) {
        lctx.beginPath();
        const base = laneId === 'pb' ? yv(0) : lh;
        lctx.moveTo(0, base);
        let lastY = base;
        for (const pt of pts) {
          const x = v.tickToX(pt.at);
          lctx.lineTo(x, lastY);
          lastY = yv(pt.value);
          lctx.lineTo(x, lastY);
        }
        lctx.lineTo(lw, lastY);
        lctx.lineTo(lw, base);
        lctx.closePath();
        lctx.fill();
        lctx.stroke();
        lctx.fillStyle = '#ffffff';
        for (const pt of pts) {
          const x = v.tickToX(pt.at);
          if (x < -4 || x > lw + 4) continue;
          lctx.beginPath();
          lctx.arc(x, yv(pt.value), 2.5, 0, Math.PI * 2);
          lctx.fill();
        }
      } else {
        lctx.fillStyle = '#4b525d';
        lctx.font = '500 11px Inter Variable, system-ui, sans-serif';
        lctx.fillText('Draw with the pencil to add controller points', 10, lh / 2);
      }
    }
    // grid in the lane
    lctx.fillStyle = 'rgba(255,255,255,0.07)';
    for (const b of barsIn(p.meter, v.x, v.xToTick(lw))) lctx.fillRect(Math.round(v.tickToX(b.tick)) + 0.5, 0, 1, lh);
  };

  // the zoom is kept for the next launch, once the wheel or the fingers settle
  const persistZoom = (soon = false) => {
    window.clearTimeout(zoomTimer.current);
    if (!soon) {
      store.set({ pianoZoom: rollView.zoom });
      return;
    }
    zoomTimer.current = window.setTimeout(() => store.set({ pianoZoom: rollView.zoom }), 200);
  };

  useFrame(() => {
    const s = store.get();
    const p = s.project;
    if (!p) return;
    const tick = engine.positionTick();
    const busy = !!gesture.current || pinch.current.active;
    if (follow && !busy) {
      // a jump (a locate, a cycle wrap) is shown wherever it lands; playback pages at the right edge
      if (!Number.isNaN(lastTick.current) && Math.abs(tick - lastTick.current) > PPQ / 2) rollView.reveal(tick, size.w);
      else if (s.playing) rollView.follow(tick, size.w);
    }
    lastTick.current = tick;
    // a drag resting at an edge scrolls the view under it (a press there, not moved, leaves it: the second
    // of a double click finds the same row)
    const g = gesture.current;
    if (g?.edgeScroll && g.moved && notesBox.current) {
      const { dx, dy } = edgeScroll(g.last, notesBox.current.getBoundingClientRect(), g.edgeScroll);
      if (dx || dy) {
        rollView.scrollBy(dx, dy, maxY);
        g.replay();
      }
    }
    const dpr = screenDpr();
    if (dpr !== lastDpr.current) {
      lastDpr.current = dpr;
      dirty.current = true;
    }
    if (dirty.current) {
      dirty.current = false;
      keysDirty.current = false;
      laneDirty.current = false;
      drawNotes(p);
      keysDirty.current = false;
      drawKeyboard();
      drawLane(p);
    } else {
      if (keysDirty.current) {
        keysDirty.current = false;
        drawKeyboard();
      }
      if (laneDirty.current) {
        laneDirty.current = false;
        drawLane(p);
      }
    }
    // the playhead is an element of its own, moved only when it has gone a pixel
    movePlayhead(playhead.current, Math.round(rollView.tickToX(Math.max(0, tick))), size.w, s.recording);
  });

  const onWheel = (e: WheelEvent, dx: number, dy: number) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      rollView.zoomAt(Math.exp(-dy * WHEEL_ZOOM), e.clientX - rect.left, ...ZOOM.roll);
      persistZoom(true);
    } else if (e.altKey) {
      store.set({ keyHeight: Math.max(7, Math.min(32, keyHeight - Math.sign(dy))) });
    } else if (e.shiftKey) rollView.scrollBy(dy || dx, 0, maxY);
    else rollView.scrollBy(dx, dy, maxY);
  };
  useWheel(notesBox, onWheel);
  useWheel(keysBox, onWheel);
  useWheel(laneBox, onWheel);

  if (!project) return null;
  if (!track) {
    return (
      <div className="roll" style={{ display: 'grid', placeItems: 'center' }}>
        <span className="muted">Select a track to see its notes.</span>
      </div>
    );
  }

  // ---- editing ----

  const hitNote = (x: number, y: number, touch = false): { ref: NoteRef; edge: 'start' | 'end' | null } | null => {
    const tick = rollView.xToTick(x);
    const pitch = pitchAt(y);
    const edgeMax = touch ? EDGE_TOUCH : EDGE;
    for (let i = refs.length - 1; i >= 0; i--) {
      const r = refs[i] as NoteRef;
      const start = r.region.start + r.note.t;
      if (Math.round(r.note.p) !== pitch || tick < start || tick > start + r.note.d) continue;
      const x0 = rollView.tickToX(start);
      const x1 = rollView.tickToX(start + r.note.d);
      const edgePx = Math.min(edgeMax, (x1 - x0) / 3);
      return { ref: r, edge: x1 - x < edgePx ? 'end' : x - x0 < edgePx && x1 - x0 > 16 ? 'start' : null };
    }
    return null;
  };

  /**
   * Start a gesture on the roll: the one under way at a time, aborted by a second finger or a long
   * press (which opens the menu for the spot), its preview cleared whichever way it ends.
   */
  const start = (e: ReactPointerEvent, o: GestureOptions) => {
    gesture.current?.abort();
    const menu = menuAt.current;
    const tap = tapAt.current;
    tapAt.current = null;
    const g = capture(e, {
      ...o,
      onUp: (ev, gg) => {
        gesture.current = null;
        o.onUp?.(ev, gg);
        if (!gg.moved) tap?.();
      },
      onAbort: () => {
        gesture.current = null;
        preview.current = null;
        dirty.current = true;
        o.onAbort?.();
      },
      onLongPress: menu ? (ev) => menu(ev) : undefined,
    });
    gesture.current = g;
    return g;
  };

  const audition = (pitch: number, velocity = lastVelocity.current) => {
    void ensureAudio().then(() => engine.audition(track.id, pitch, velocity, 240));
  };

  /** The region a new note at `tick` goes into: the one there, or a new one covering the bar. */
  const regionFor = (tick: number): { region: Region; created: boolean } => {
    const inside = track.regions.find((r) => tick >= r.start && tick < r.start + r.length);
    if (inside) return { region: inside, created: false };
    // (the bar it's in, in its own time signature)
    const bar = barAt(project.meter, Math.max(0, tick));
    return { region: newRegion(bar.tick, bar.length, ''), created: true };
  };

  /** The menu for a note (and the selection it belongs to): what the keyboard does, by name. */
  const noteMenu = (x: number, y: number, note: Note) => {
    const group = selected.has(note) ? selectedNotes : [note];
    if (!selected.has(note)) store.set({ selectedNotes: [note] });
    const velocity = (v: number) => replaceNotes(new Map(group.map((n) => [n, { ...n, v }])), 'Velocity');
    const kindOfNote = (n: Note) => (n.art && kindOf.get(n.art)?.kind) || MAIN_ARTICULATION.kind;
    const articulation = (): MenuEntry[] => [
      { heading: 'Articulation' },
      ...offers.map(
        (o, i): MenuEntry => ({
          label: o.name,
          hint: String(i + 1),
          color: o.suffix ? o.color : undefined,
          checked: group.every((n) => kindOfNote(n) === o.kind),
          onSelect: () => setArticulation(o.kind, group),
        }),
      ),
    ];
    const legato = (): MenuEntry[] => [
      { heading: 'Legato' },
      ...legatoShapes().map(
        (sh): MenuEntry => ({ label: sh.name, hint: unheardSlur(sh, track), onSelect: () => runShape(sh) }),
      ),
    ];
    const shape = (): MenuEntry[] => [
      { heading: 'Shape' },
      ...shapeTools().map((sh): MenuEntry => ({ label: sh.name, onSelect: () => runShape(sh) })),
    ];
    openMenu(x, y, [
      { label: 'Quantize', hint: 'Q', onSelect: quantizeSelection },
      { label: 'Up an octave', hint: 'Shift ↑', onSelect: () => transposeSelection(12) },
      { label: 'Down an octave', hint: 'Shift ↓', onSelect: () => transposeSelection(-12) },
      { label: 'Up a semitone', hint: '↑', onSelect: () => transposeSelection(1) },
      { label: 'Down a semitone', hint: '↓', onSelect: () => transposeSelection(-1) },
      ...(project && scaleAt(project, 0) ? [{ label: 'Move into key', onSelect: moveIntoKey } as const] : []),
      'sep',
      ...(offers.length ? [{ label: 'Articulation', hint: '▸', onSelect: () => openMenu(x, y, articulation()) }] : []),
      { label: 'Legato', hint: '▸', onSelect: () => openMenu(x, y, legato()) },
      { label: 'Shape', hint: '▸', onSelect: () => openMenu(x, y, shape()) },
      'sep',
      { heading: 'Velocity' },
      { label: 'Soft', hint: '50', onSelect: () => velocity(50) },
      { label: 'Medium', hint: '90', onSelect: () => velocity(90) },
      { label: 'Hard', hint: '120', onSelect: () => velocity(120) },
      'sep',
      { label: group.length > 1 ? 'Delete notes' : 'Delete', hint: 'Delete', onSelect: () => deleteNotes(group) },
    ]);
  };

  /** A finger scrolling the roll, as a phone scrolls a page (TouchPan): a flick carries on after it lifts. */
  const panDrag = (e: ReactPointerEvent, onTap?: () => void) => {
    const pan = new TouchPan(rollView, 'xy', () => maxY, e);
    start(e, {
      // over a note the finger may also rest for its menu: a wobble isn't a move (the gesture's own threshold)
      threshold: onTap ? undefined : 0,
      onMove: (ev) => pan.move(ev),
      onUp: (ev) => {
        pan.end(ev.timeStamp);
        // (a scroll isn't the first tap of a double tap: a second swipe soon after draws no note)
        if (pan.panned) lastTap.current = 0;
        else onTap?.();
      },
    });
  };

  const onNotesDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const touch = e.pointerType === 'touch';
    // a finger landing while the roll still coasts from a flick catches it, as on a page: it
    // scrolls on from there, and neither draws nor selects
    if (rollView.stopFling() && touch) {
      lastTap.current = 0;
      panDrag(e);
      return;
    }
    const now = performance.now();
    const doubleTap = now - lastTap.current < DOUBLE_TAP_MS;
    lastTap.current = now;
    menuAt.current = null;
    const h = hitNote(x, y, touch);
    // another track's note takes no press of its own: only a second one on it opens its track
    const other = h
      ? null
      : otherAt(others, rollView.xToTick(x), pitchAt(y), (touch ? NEAR_TOUCH : NEAR) / rollView.pxPerTick);
    const again = doubleTap && other !== null && other.id === lastOther.current;
    lastOther.current = other?.id ?? null;
    if (isMenuPress(e)) {
      if (h) noteMenu(e.clientX, e.clientY, h.ref.note);
      return;
    }
    if (h) {
      const { ref } = h;
      if (tool === 'eraser') {
        deleteNotes(selected.has(ref.note) ? [...selected] : [ref.note]);
        return;
      }
      // a finger's second tap on a note deletes it (and the notes selected with it) once it lifts:
      // a tap that selects a note and a drag straight after it move the note
      if (doubleTap && touch && selected.has(ref.note)) tapAt.current = () => deleteNotes([...selected]);
      // A finger on a note that isn't selected scrolls the roll, as it does beside the note: a tap
      // selects it (and plays it), and a selected note is the one a finger moves and stretches. A
      // scroll that happened to begin on a note used to drag it to another pitch or beat.
      if (touch && !selected.has(ref.note)) {
        const select = () => {
          store.set({ selectedNotes: [ref.note] });
          audition(ref.note.p, ref.note.v);
          lastVelocity.current = ref.note.v;
          lastLength.current = ref.note.d;
        };
        menuAt.current = (ev) => noteMenu(ev.clientX, ev.clientY, ref.note);
        panDrag(e, select);
        return;
      }
      let sel = selectedNotes;
      if (e.shiftKey) sel = selected.has(ref.note) ? sel.filter((n) => n !== ref.note) : [...sel, ref.note];
      else if (!selected.has(ref.note)) sel = [ref.note];
      store.set({ selectedNotes: sel });
      audition(ref.note.p, ref.note.v);
      lastVelocity.current = ref.note.v;
      lastLength.current = ref.note.d;
      menuAt.current = (ev) => noteMenu(ev.clientX, ev.clientY, ref.note);
      dragNotes(e, sel, h.edge, e.altKey);
      return;
    }
    const tick = rollView.xToTick(x);
    const pitch = pitchAt(y);
    const open =
      again && tool !== 'pencil'
        ? () => {
            lastTap.current = 0;
            lastOther.current = null;
            keepView.current = true;
            editOther(other.id);
          }
        : null;
    if (tool === 'pencil' || (doubleTap && !open)) {
      drawNoteAt(e, tick, pitch);
      return;
    }
    store.set({ selectedNotes: [] });
    if (touch) {
      panDrag(e, open ?? undefined);
      return;
    }
    // (once it lifts: a drag from there still selects)
    tapAt.current = open;
    start(e, {
      edgeScroll: 'xy',
      onMove: (ev) => {
        preview.current = {
          changed: new Map(),
          marquee: { x0: x, y0: y, x1: ev.clientX - rect.left, y1: ev.clientY - rect.top },
        };
        dirty.current = true;
      },
      onUp: () => {
        const mq = preview.current?.marquee;
        preview.current = null;
        dirty.current = true;
        if (!mq) return;
        const t0 = rollView.xToTick(Math.min(mq.x0, mq.x1));
        const t1 = rollView.xToTick(Math.max(mq.x0, mq.x1));
        const p0 = pitchAt(Math.max(mq.y0, mq.y1));
        const p1 = pitchAt(Math.min(mq.y0, mq.y1));
        store.set({
          selectedNotes: refs
            .filter((r) => {
              const s = r.region.start + r.note.t;
              return s + r.note.d > t0 && s < t1 && r.note.p >= p0 && r.note.p <= p1;
            })
            .map((r) => r.note),
        });
      },
    });
  };

  const drawNoteAt = (e: ReactPointerEvent, tick: number, at: number) => {
    const start0 = Math.max(0, Math.floor(tick / gridTicks) * gridTicks);
    // (with Snap to key on, a note drawn outside the key lands on its nearest note)
    const s = store.get();
    const pitch = s.rollSnap && s.project ? intoKey(scaleAt(s.project, start0), at) : at;
    let length = lastLength.current;
    audition(pitch);
    preview.current = { changed: new Map(), drawing: { start: start0, length, pitch } };
    dirty.current = true;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    start(e, {
      edgeScroll: 'x',
      onMove: (ev) => {
        const t = rollView.xToTick(ev.clientX - rect.left);
        length = Math.max(gridTicks, quantize(t - start0, gridTicks));
        preview.current = { changed: new Map(), drawing: { start: start0, length, pitch } };
        dirty.current = true;
      },
      onUp: () => {
        preview.current = null;
        dirty.current = true;
        lastLength.current = length;
        const { region, created } = regionFor(start0);
        // (on the articulation new notes are drawn with: the track's list takes it in the same step)
        const drawn = drawnOn(track, [{ t: start0 - region.start, d: length, p: pitch, v: lastVelocity.current }]);
        const note = drawn.notes[0] as Note;
        if (created) {
          const bar = region.length;
          region.length = Math.max(bar, Math.ceil((note.t + length) / bar) * bar);
          apply([...drawn.ops, { op: 'addRegion', track: track.id, region: { ...region, notes: [note] } }], 'Add Note');
        } else {
          if (note.t + note.d > region.length) {
            apply(
              [
                ...drawn.ops,
                {
                  op: 'updateRegion',
                  track: track.id,
                  region: region.id,
                  patch: { length: Math.ceil((note.t + note.d) / gridTicks) * gridTicks },
                },
                { op: 'addNotes', track: track.id, region: region.id, notes: [note] },
              ],
              'Add Note',
            );
          } else
            apply([...drawn.ops, { op: 'addNotes', track: track.id, region: region.id, notes: [note] }], 'Add Note');
        }
        store.set({ selectedNotes: [note] });
      },
    });
  };

  const dragNotes = (e: ReactPointerEvent, notes: Note[], edge: 'start' | 'end' | null, copy: boolean) => {
    const startX = e.clientX;
    const startY = e.clientY;
    let lastPitchShift = 0;
    const byNote = new Map(refs.map((r) => [r.note, r]));
    const song = store.get().project;
    const snap = store.get().rollSnap;
    start(e, {
      edgeScroll: 'xy',
      onMove: (ev, g) => {
        // a finger wobbles more than a mouse: the gesture's threshold tells a tap from a drag
        if (!g.moved) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const fine = ev.shiftKey;
        const dTick = fine ? Math.round(dx / rollView.pxPerTick) : quantize(dx / rollView.pxPerTick, gridTicks);
        const dPitch = edge ? 0 : -Math.round(dy / keyHeight);
        const changed = new Map<Note, Note>();
        for (const n of notes) {
          const r = byNote.get(n);
          if (!r) continue;
          if (edge === 'end') changed.set(n, { ...n, d: Math.max(fine ? 10 : gridTicks / 2, n.d + dTick) });
          else if (edge === 'start') {
            const t = Math.min(n.t + n.d - 10, Math.max(-r.region.start, n.t + dTick));
            changed.set(n, { ...n, t, d: n.d - (t - n.t) });
          } else {
            // (with Snap to key on, a row up or down is a step of the key in force at the note)
            const key = snap && song ? scaleAt(song, Math.max(0, r.region.start + n.t)) : null;
            changed.set(n, {
              ...n,
              t: Math.max(-r.region.start, n.t + dTick),
              p: key ? stepInKey(key, n.p, dPitch) : Math.max(0, Math.min(127, n.p + dPitch)),
            });
          }
        }
        if (dPitch !== lastPitchShift && notes[0]) {
          lastPitchShift = dPitch;
          audition((changed.get(notes[0]) ?? notes[0]).p);
        }
        preview.current = { changed };
        dirty.current = true;
      },
      onUp: (_ev, g) => {
        const changed = preview.current?.changed;
        preview.current = null;
        dirty.current = true;
        if (!g.moved || !changed?.size) return;
        // a wobble that settled back where it started is not an edit
        const same = [...changed].every(([o, n]) => o.t === n.t && o.d === n.d && o.p === n.p && o.v === n.v);
        if (same) return;
        // a note moved past its region's start goes before it: grow the region to keep it
        const ops = [];
        const growth = new Map<string, { region: Region; start: number; end: number }>();
        for (const [orig, next] of changed) {
          const r = byNote.get(orig);
          if (!r) continue;
          const g = growth.get(r.region.id) ?? {
            region: r.region,
            start: r.region.start,
            end: r.region.start + r.region.length,
          };
          g.start = Math.min(g.start, r.region.start + next.t);
          g.end = Math.max(g.end, r.region.start + next.t + next.d);
          growth.set(r.region.id, g);
        }
        if (copy) {
          for (const [, g] of growth) {
            const added = [...changed].filter(([o]) => byNote.get(o)?.region.id === g.region.id).map(([, n]) => n);
            ops.push({ op: 'addNotes' as const, track: track.id, region: g.region.id, notes: added });
          }
          apply(ops, 'Copy Notes');
          store.set({ selectedNotes: [...changed.values()] });
          return;
        }
        const needsGrow = [...growth.values()].some(
          (g) => g.start < g.region.start || g.end > g.region.start + g.region.length,
        );
        if (!needsGrow) {
          replaceNotes(changed, edge ? 'Note Length' : 'Move Notes');
          return;
        }
        for (const g of growth.values()) {
          const shift = g.region.start - g.start;
          const notesNext = g.region.notes.map((n) => {
            const c = changed.get(n) ?? n;
            return shift > 0 ? { ...c, t: c.t + shift } : c;
          });
          ops.push({
            op: 'updateRegion' as const,
            track: track.id,
            region: g.region.id,
            patch: { start: g.start, length: Math.ceil((g.end - g.start) / gridTicks) * gridTicks },
          });
          ops.push({ op: 'setNotes' as const, track: track.id, region: g.region.id, notes: notesNext });
        }
        apply(ops, 'Move Notes');
        store.set({ selectedNotes: [] });
      },
    });
  };

  // the keyboard: press to hear, slide for a glissando
  const onKeysDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    let pitch = pitchAt(e.clientY - rect.top);
    const vel = Math.round(40 + 87 * Math.min(1, (e.clientX - rect.left) / (keysWidth - 6)));
    void ensureAudio().then(() => engine.live(0x90, pitch, vel, track.id));
    hintFrozen(track.id);
    held.current.add(pitch);
    keysDirty.current = true;
    const release = () => {
      engine.live(0x80, pitch, 0, track.id);
      held.current.delete(pitch);
      keysDirty.current = true;
    };
    capture(e, {
      threshold: 0,
      onMove: (ev) => {
        const p = pitchAt(ev.clientY - rect.top);
        if (p !== pitch) {
          engine.live(0x80, pitch, 0, track.id);
          held.current.delete(pitch);
          pitch = p;
          engine.live(0x90, pitch, vel, track.id);
          held.current.add(pitch);
          keysDirty.current = true;
        }
      },
      onUp: release,
      onAbort: release,
    });
  };

  // the controller lane
  const onLaneDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const lh = rect.height;
    menuAt.current = null;
    if (laneId === 'art') {
      // press or drag along a row: the notes it crosses go onto that row's articulation (a finger's
      // tap on a note's band, too); the row is the one under the pointer as it crosses each
      const rows = offers.length;
      const kindAt = (y: number) => {
        const row = Math.max(0, Math.min(rows - 1, Math.floor((y - 2) / ((lh - 4) / rows))));
        return (offers[rows - 1 - row] as ArticulationOffer).kind;
      };
      const reach = e.pointerType === 'touch' ? 10 : 4;
      const kinds = new Map<Note, string>();
      let lastX = e.clientX - rect.left;
      const visit = (ev: { clientX: number; clientY: number }) => {
        const x = ev.clientX - rect.left;
        const kind = kindAt(ev.clientY - rect.top);
        const t0 = rollView.xToTick(Math.min(x, lastX) - reach);
        const t1 = rollView.xToTick(Math.max(x, lastX) + reach);
        lastX = x;
        for (const r of refs) {
          const s0 = startOf(r);
          if (s0 > t1) break;
          if (s0 + r.note.d >= t0) kinds.set(r.note, kind);
        }
        preview.current = { changed: new Map(), arts: new Map(kinds) };
        dirty.current = true;
      };
      visit(e);
      start(e, {
        threshold: 0,
        onMove: visit,
        onUp: () => {
          preview.current = null;
          dirty.current = true;
          setArticulations(kinds);
        },
      });
      return;
    }
    if (laneId === 'velocity') {
      const pick = (x: number) => {
        let best: NoteRef | null = null;
        let dist = e.pointerType === 'touch' ? 14 : 8;
        for (const r of refs) {
          const d = Math.abs(rollView.tickToX(r.region.start + r.note.t) - x);
          if (d < dist) {
            dist = d;
            best = r;
          }
        }
        return best;
      };
      const first = pick(e.clientX - rect.left);
      const group = first && selected.has(first.note) ? selectedNotes : first ? [first.note] : [];
      const startY = e.clientY;
      const base = new Map(group.map((n) => [n, n.v]));
      const drawn = new Map<Note, Note>();
      start(e, {
        threshold: 0,
        onMove: (ev) => {
          const changed = new Map<Note, Note>();
          if (tool === 'pencil' || !first) {
            // drawing across bars sets each one it crosses
            const r = pick(ev.clientX - rect.left);
            if (r)
              drawn.set(r.note, {
                ...r.note,
                v: Math.round(Math.max(1, Math.min(127, ((lh - (ev.clientY - rect.top)) / (lh - 6)) * 127))),
              });
            for (const [k, v] of drawn) changed.set(k, v);
          } else {
            const dv = Math.round(((startY - ev.clientY) / (lh - 6)) * 127);
            for (const n of group) changed.set(n, { ...n, v: Math.max(1, Math.min(127, (base.get(n) ?? n.v) + dv)) });
          }
          preview.current = { changed };
          dirty.current = true;
        },
        onUp: () => {
          const changed = preview.current?.changed;
          preview.current = null;
          dirty.current = true;
          if (changed?.size) {
            replaceNotes(changed, 'Velocity', group.length > 0);
            const v = [...changed.values()][0]?.v;
            if (v) lastVelocity.current = v;
          }
        },
      });
      return;
    }
    // controller points: draw with any tool (the eraser clears what it crosses)
    const lane = laneId;
    const { min, max } = laneRange(lane);
    const valueAt = (y: number) => Math.round(min + Math.max(0, Math.min(1, (lh - 3 - y) / (lh - 6))) * (max - min));
    const existing = lanePts.map(({ at, value }): CCPoint => [at, value]);
    const step = Math.max(gridTicks / 2, PPQ / 16);
    const touched = new Map<number, number>();
    const visit = (ev: { clientX: number; clientY: number }) => {
      const at = Math.max(0, quantize(rollView.xToTick(ev.clientX - rect.left), step));
      touched.set(at, tool === 'eraser' ? Number.NaN : valueAt(ev.clientY - rect.top));
      const merged = existing.filter(([t]) => !touched.has(t));
      for (const [t, v] of touched) if (!Number.isNaN(v)) merged.push([t, v]);
      merged.sort((a, b) => a[0] - b[0]);
      preview.current = { changed: new Map(), points: merged };
      laneDirty.current = true;
    };
    visit(e);
    start(e, {
      threshold: 0,
      onMove: visit,
      onAbort: () => {
        laneDirty.current = true;
      },
      onUp: () => {
        const pts = preview.current?.points ?? existing;
        preview.current = null;
        laneDirty.current = true;
        // points go to the regions they fall in (a region is made for any that fall outside all)
        const ops = [];
        const byRegion = new Map<string, CCPoint[]>();
        const loose: CCPoint[] = [];
        for (const r of track.regions) byRegion.set(r.id, []);
        for (const [at, v] of pts) {
          const r = track.regions.find((x) => at >= x.start && at <= x.start + x.length);
          if (r) byRegion.get(r.id)?.push([at - r.start, v]);
          else loose.push([at, v]);
        }
        for (const r of track.regions) {
          const next = byRegion.get(r.id) ?? [];
          if (JSON.stringify(next) !== JSON.stringify(r.cc[lane] ?? []))
            ops.push({ op: 'setCC' as const, track: track.id, region: r.id, lane, points: next });
        }
        if (loose.length) {
          const first = loose[0] as CCPoint;
          const { region } = regionFor(first[0]);
          const last = loose[loose.length - 1] as CCPoint;
          region.length = Math.max(
            region.length,
            Math.ceil((last[0] - region.start + 1) / region.length) * region.length,
          );
          region.cc = { [lane]: loose.map(([at, v]): CCPoint => [at - region.start, v]) };
          ops.push({ op: 'addRegion' as const, track: track.id, region });
        }
        if (ops.length) apply(ops, LANES.find(([id]) => id === lane)?.[2] ?? 'Controller');
      },
    });
  };

  const cursorFor = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const h = hitNote(e.clientX - rect.left, e.clientY - rect.top);
    e.currentTarget.style.cursor = h?.edge ? 'ew-resize' : h ? 'grab' : tool === 'pencil' ? 'crosshair' : 'default';
  };

  return (
    <div className="roll" style={{ ['--lane' as string]: `${laneHeight}px`, ['--keys' as string]: `${keysWidth}px` }}>
      <div className="corner" />
      <div
        className="cell ruler-cell"
        ref={rulerBox}
        style={{ borderBottom: '1px solid var(--line)' }}
        title="Click or drag to move the playhead"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const playheadAt = (px: number) => {
            const tick = rollView.xToTick(px);
            locate(snapTick(project.meter, tick, zoomSnap(project.meter, tick, rollView.pxPerTick, 14)));
          };
          menuAt.current = null;
          playheadAt(e.clientX - rect.left);
          start(e, { threshold: 0, onMove: (ev) => playheadAt(ev.clientX - rect.left) });
        }}
      >
        <canvas ref={rulerCanvas} />
      </div>
      <div
        className="cell"
        ref={keysBox}
        onPointerDown={onKeysDown}
        style={{ borderRight: '1px solid var(--line)', cursor: 'pointer' }}
      >
        <canvas ref={keysCanvas} />
      </div>
      <div
        className="cell notes-cell"
        ref={notesBox}
        onPointerDown={(e) => {
          // a second finger turns whatever the first was doing into a pinch
          if (pinch.current.down(e)) {
            gesture.current?.abort();
            return;
          }
          if (pinch.current.active) return;
          onNotesDown(e);
        }}
        onPointerMove={(e) => {
          const z = pinch.current.move(e);
          if (z) {
            const rect = e.currentTarget.getBoundingClientRect();
            rollView.zoomAt(z.factor, z.x - rect.left, ...ZOOM.roll);
          } else cursorFor(e);
        }}
        onPointerUp={(e) => {
          if (pinch.current.up(e)) {
            lastTap.current = 0;
            persistZoom();
          }
        }}
        onPointerCancel={(e) => {
          if (pinch.current.up(e)) lastTap.current = 0;
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas ref={notesCanvas} />
        <div ref={playhead} className="playhead" />
      </div>
      <div
        className="splitter"
        style={{ gridColumn: '1 / -1' }}
        title="Drag to resize the lane, double-click for its usual height"
        onPointerDown={(e) => {
          // a double-click (a finger's double tap too) puts the lane back to the layout's height: the notes
          // above always have more to scroll to, so there's no empty room to fit as the tracks' bar does
          const now = performance.now();
          if (now - lastLanePress.current < DOUBLE_TAP_MS) {
            lastLanePress.current = 0;
            setLaneOverride(null);
            return;
          }
          lastLanePress.current = now;
          const y0 = e.clientY;
          let h = laneHeight;
          let ly = e.clientY;
          capture(e, {
            threshold: 0,
            onMove: (ev) => {
              if (Math.abs(ev.clientY - y0) > 3) lastLanePress.current = 0;
              h = Math.max(40, Math.min(260, h - (ev.clientY - ly)));
              ly = ev.clientY;
              setLaneOverride(h);
            },
          });
        }}
      />
      <div className="lane-label">
        <select
          className="select"
          value={laneId}
          aria-label="Controller lane"
          title={[ART_LANE, ...LANES].find(([id]) => id === laneId)?.[2]}
          onChange={(e) => store.set({ lane: e.target.value })}
        >
          {(offers.length ? [LANES[0] as (typeof LANES)[number], ART_LANE, ...LANES.slice(1)] : LANES).map(
            ([id, short, name]) => (
              <option key={id} value={id} title={name}>
                {short}
              </option>
            ),
          )}
        </select>
      </div>
      <div
        className="cell"
        ref={laneBox}
        onPointerDown={onLaneDown}
        style={{ borderTop: '1px solid var(--line)', cursor: 'crosshair' }}
      >
        <canvas ref={laneCanvas} />
      </div>
    </div>
  );
}

/** The piano roll's own bar: tools, grid, quantize, transpose, velocity and zoom. */
export function PianoRollBar() {
  const tool = useApp((s) => s.tool);
  const grid = useApp((s) => s.grid);
  const selectedNotes = useApp((s) => s.selectedNotes);
  const layout = useLayout();
  const phone = isPhone(layout);
  // (as narrow as the control bar leaves undo and redo to this bar: the velocity slider makes room)
  const narrow = useMedia('(max-width: 860px)');
  // (a phone held upright has Quantize behind ⋯, and its strength and swing as a sheet from there)
  const [quantOpen, setQuantOpen] = useState(false);
  const closeQuant = useCallback(() => setQuantOpen(false), []);
  const quantHint = quantizeHint(
    useApp((s) => s.quantStrength),
    useApp((s) => s.quantSwing),
    grid,
  );
  const vel = selectedNotes.length
    ? Math.round(selectedNotes.reduce((a, n) => a + n.v, 0) / selectedNotes.length)
    : null;
  const zoomBy = (factor: number) => {
    rollView.zoomAt(factor, 0, ...ZOOM.roll);
    store.set({ pianoZoom: rollView.zoom });
  };
  // The song's key: shown in the roll or not, notes moved by its steps or not, and the notes outside it brought in
  const songKey = useApp((s) => s.project?.key ?? null);
  const hasKey = useApp((s) => (s.project ? scaleAt(s.project, 0) !== null : false));
  const keyOn = useApp((s) => s.rollKey);
  const keySnap = useApp((s) => s.rollSnap);
  const keyEntries = (): MenuEntry[] => [
    { label: 'Show the key', checked: keyOn, onSelect: () => store.set({ rollKey: !keyOn }) },
    { label: 'Snap to key', checked: keySnap, onSelect: () => store.set({ rollSnap: !keySnap }) },
    { label: 'Move into key', onSelect: moveIntoKey },
  ];
  // The other tracks shown behind this one: which, and whose they are, each a way to its track
  const others = useOthers();
  const othersOf = useApp(othersMode);
  const othersName = OTHERS_MODES.find(([m]) => m === othersOf)?.[1] ?? '';
  const otherEntries = (): MenuEntry[] => {
    const box = document.querySelector('.roll .notes-cell')?.getBoundingClientRect();
    const rows = isPhone(layout) ? Math.max(18, store.get().keyHeight) : store.get().keyHeight;
    const seen = (t: OtherTrack) =>
      !box ||
      inView(
        t,
        rollView.xToTick(0),
        rollView.xToTick(box.width),
        127 - Math.floor((rollView.y + box.height) / rows),
        127 - Math.floor(rollView.y / rows),
      );
    const touch = isTouch();
    const select = touch
      ? 'Hold a track for Select more tracks: those you tap show here'
      : `${MAC ? '⌘' : 'Ctrl'}-click more tracks to show them here`;
    return [
      { heading: 'Other tracks’ notes' },
      ...OTHERS_MODES.map(
        ([m, label]): MenuEntry => ({
          label,
          checked: m === othersOf,
          onSelect: () => store.set(othersPatch(m, store.get().show)),
        }),
      ),
      ...(othersOf === 'off' ? [] : ['sep' as const]),
      ...(others.length
        ? [
            { heading: 'Shown (press one to edit it)' },
            ...others.map(
              (t): MenuEntry => ({
                label: t.name,
                color: t.color,
                hint: t.muted ? 'muted' : seen(t) ? undefined : 'out of view',
                onSelect: () => editOther(t.id),
              }),
            ),
            { note: `Or double-${touch ? 'tap' : 'click'} one of its notes` },
          ]
        : othersOf === 'selected'
          ? [{ note: select }]
          : othersOf === 'all'
            ? [{ note: 'No other track has notes to show' }]
            : []),
    ];
  };
  // The articulation chip: the selected notes' articulation (set them by it), else the one new notes
  // are drawn and recorded with. Only for a track its pack offers articulations to.
  const track = useApp((s) => s.project?.tracks.find((t) => t.id === s.selectedTrack) ?? null);
  const packs = useLibraryPacks();
  // biome-ignore lint/correctness/useExhaustiveDependencies: offersFor reads the track's instrument and the packs
  const offers = useMemo(() => offersFor(track), [track?.instrument, track?.kind, packs]);
  useApp((s) => s.drawArt);
  const drawn = drawKind(track);
  const selKinds = new Set(selectedNotes.map((n) => (track ? noteArticulation(track, n.art).kind : '')));
  const shownKind = selectedNotes.length ? (selKinds.size === 1 ? [...selKinds][0] : null) : drawn;
  const shownArt = offers.find((o) => o.kind === shownKind) ?? null;
  const chooseArt = (kind: string) => {
    if (!track) return;
    store.set({ drawArt: { ...store.get().drawArt, [track.id]: kind } });
    if (selectedNotes.length) setArticulation(kind, selectedNotes);
  };
  const artEntries = (): MenuEntry[] => [
    { heading: selectedNotes.length ? 'Articulation' : 'New notes play' },
    ...offers.map(
      (o, i): MenuEntry => ({
        label: o.name,
        hint: selectedNotes.length ? String(i + 1) : undefined,
        color: o.suffix ? o.color : undefined,
        checked: o.kind === shownKind,
        onSelect: () => chooseArt(o.kind),
      }),
    ),
  ];
  const legatoEntries = (): MenuEntry[] => [
    { heading: selectedNotes.length ? 'Legato' : 'Legato: all the notes' },
    ...legatoShapes().map(
      (sh): MenuEntry => ({ label: sh.name, hint: unheardSlur(sh, track), onSelect: () => runShape(sh) }),
    ),
  ];
  const shapeEntries = (): MenuEntry[] => [
    { heading: selectedNotes.length ? 'Shape' : 'Shape: all the notes' },
    ...shapeTools().map((sh): MenuEntry => ({ label: sh.name, onSelect: () => runShape(sh) })),
  ];
  const artChip = offers.length ? (
    <button
      type="button"
      className="btn art-chip"
      title={`Articulation: ${shownArt?.name ?? 'several'}${selectedNotes.length ? ' (the selected notes)' : ' (new notes)'}`}
      aria-haspopup="menu"
      style={shownArt?.suffix ? { color: shownArt.color } : undefined}
      onClick={(e) => openMenuAt(e.currentTarget, artEntries())}
    >
      {shownArt ? (narrow || phone ? shownArt.letter || 'Arco' : shownArt.name) : '…'}
    </button>
  ) : null;
  const tools = (
    <div className="seg">
      {(
        [
          ['pointer', <MousePointer2 key="p" />, 'Pointer: select, move, stretch'],
          ['pencil', <Pencil key="c" />, 'Pencil: draw notes and controllers'],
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
  );
  const gridSelect = (
    <select
      className="select"
      value={grid}
      title="Grid and note length"
      aria-label="Grid"
      onChange={(e) => store.set({ grid: e.target.value as keyof typeof DIVISIONS })}
    >
      {Object.keys(DIVISIONS).map((d) => (
        <option key={d} value={d}>
          {d}
        </option>
      ))}
    </select>
  );
  /** The selected notes' velocity: a set width, or (upright) the one the bar's style gives it. */
  const velocitySlider = (width?: number) => (
    <input
      type="range"
      min={1}
      max={127}
      value={vel ?? 100}
      aria-label="Velocity of the selected notes"
      style={width ? { width, flex: 'none', accentColor: '#5cb8ff' } : { accentColor: '#5cb8ff' }}
      onChange={(e) => {
        const v = Number(e.target.value);
        replaceNotes(new Map(selectedNotes.map((n) => [n, { ...n, v }])), 'Velocity');
      }}
    />
  );
  if (layout === 'phone-portrait') {
    // Upright, the selected notes' velocity takes the grid's place, and the grid waits behind ⋯ till
    // they're let go: with both, the bar is wider than the phone. Its value has its name under it, as
    // the position display's do, rather than beside it. Quantize and zoom are behind ⋯ too (two
    // fingers zoom as well).
    const grids = (): MenuEntry[] => [
      { heading: 'Grid' },
      ...Object.keys(DIVISIONS).map(
        (d): MenuEntry => ({
          label: d,
          checked: d === grid,
          focus: d === grid,
          onSelect: () => store.set({ grid: d }),
        }),
      ),
    ];
    return (
      <>
        <UprightBar
          more={(at) => [
            { label: 'Quantize', hint: quantHint || 'Q', onSelect: quantizeSelection },
            { label: 'Strength and swing…', onSelect: () => setQuantOpen(true) },
            ...(offers.length
              ? [{ label: 'Articulation', hint: shownArt?.name ?? '…', onSelect: () => openMenuAt(at, artEntries()) }]
              : []),
            { label: 'Legato', hint: '▸', onSelect: () => openMenuAt(at, legatoEntries()) },
            { label: 'Shape', hint: '▸', onSelect: () => openMenuAt(at, shapeEntries()) },
            ...(hasKey ? ['sep' as const, { heading: `Key: ${songKey}` }, ...keyEntries()] : []),
            { label: 'Other tracks’ notes', hint: othersName, onSelect: () => openMenuAt(at, otherEntries()) },
            ...(vel === null ? [] : [{ label: 'Grid', hint: grid, onSelect: () => openMenuAt(at, grids()) }]),
            'sep',
            { label: 'Zoom in', onSelect: () => zoomBy(1.4) },
            { label: 'Zoom out', onSelect: () => zoomBy(0.7) },
          ]}
        >
          {tools}
          {vel === null ? (
            gridSelect
          ) : (
            <>
              {velocitySlider()}
              <span className="vel-readout">
                <span className="mono">{vel}</span>
                <span className="label">vel</span>
              </span>
            </>
          )}
        </UprightBar>
        {quantOpen && <QuantizePanel anchor={null} onClose={closeQuant} />}
      </>
    );
  }
  return (
    <>
      {!phone && <span className="title view-title">Piano Roll</span>}
      <TrackChip />
      {tools}
      {gridSelect}
      <QuantizeButton />
      {hasKey && songKey && (
        <button
          type="button"
          className={`btn key-chip${keyOn ? ' on' : ''}${keySnap ? ' snap' : ''}`}
          title={`The song’s key, ${songKey}: ${keyOn ? 'shown' : 'not shown'} in the Piano Roll${keySnap ? ', notes snap to it' : ''}`}
          aria-haspopup="menu"
          onClick={(e) => openMenuAt(e.currentTarget, [{ heading: songKey }, ...keyEntries()])}
        >
          {keyShort(songKey)}
        </button>
      )}
      <button
        type="button"
        className={`btn icon others-chip${others.length ? ' on' : ''}`}
        title={
          others.length
            ? `Other tracks’ notes, faint behind this one’s: ${others.map((t) => t.name).join(', ')}`
            : `Other tracks’ notes, faint behind this one’s: ${othersName.toLowerCase()}`
        }
        aria-label={`Other tracks’ notes: ${othersName}`}
        aria-haspopup="menu"
        onClick={(e) => openMenuAt(e.currentTarget, otherEntries())}
      >
        <Layers2 />
      </button>
      {artChip}
      {selectedNotes.length > 0 && (
        <>
          <span className="label">vel</span>
          {velocitySlider(phone ? 64 : narrow ? 80 : 110)}
          <span className="mono" style={{ minWidth: 24 }}>
            {vel}
          </span>
        </>
      )}
      <span className="grow" />
      {/* a phone has them in its control bar or side rail, on the same screen */}
      {!phone && <UndoRedo group="seg pane-undo" />}
      <button type="button" className="btn ghost icon" title="Zoom out" onClick={() => zoomBy(0.7)}>
        <ZoomOut />
      </button>
      <button type="button" className="btn ghost icon" title="Zoom in" onClick={() => zoomBy(1.4)}>
        <ZoomIn />
      </button>
    </>
  );
}
