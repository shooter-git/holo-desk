/**
 * The Piano Roll: the keyboard down the left, the notes on a grid. Drag a note up or down to change
 * its pitch, sideways to move it, by its edges to change its length; the lane underneath sets each
 * note's velocity or draws any controller (mod wheel, expression, sustain, pitch bend, aftertouch,
 * any CC number).
 */
import {
  type CCPoint,
  DIVISIONS,
  type MiddleC,
  type Note,
  newRegion,
  noteName,
  PPQ,
  type Project,
  quantize,
  type Region,
  ticksPerBar,
  ticksPerBeat,
  tickToBarBeat,
} from '@holo/session';
import { Eraser, MousePointer2, Pencil, ZoomIn, ZoomOut } from 'lucide-react';
import {
  memo,
  type PointerEvent as ReactPointerEvent,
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
  quantizeSelection,
  replaceNotes,
  transposeSelection,
} from '../app/actions.ts';
import { isPhone, useLayout } from '../app/layout.ts';
import { store, useApp } from '../app/store.ts';
import { engine } from '../audio/engine.ts';
import { midi } from '../audio/midi.ts';
import { alpha, movePlayhead, prepare, roundRect, useFrame, useMedia, useSize, velocityColor } from './frame.ts';
import {
  capture,
  edgeScroll,
  type Gesture,
  type GestureOptions,
  isMenuPress,
  Pinch,
  screenDpr,
  useWheel,
} from './gesture.ts';
import { openMenu } from './menu.tsx';
import { UndoRedo } from './UndoRedo.tsx';
import { DOUBLE_TAP_MS, gridStep, TouchPan, Viewport, WHEEL_ZOOM, ZOOM } from './view.ts';

export const rollView = new Viewport(store.get().pianoZoom);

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

const BLACK = new Set([1, 3, 6, 8, 10]);
const isBlack = (p: number) => BLACK.has(((p % 12) + 12) % 12);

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

// alpha tints are parsed once per color+opacity pair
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

// 128-entry MIDI pitch label lookup table per middle-C convention
const noteNameTables = new Map<MiddleC, string[]>();
function noteNameTable(middleC: MiddleC): string[] {
  let table = noteNameTables.get(middleC);
  if (!table) {
    table = Array.from({ length: 128 }, (_, p) => noteName(p, middleC));
    noteNameTables.set(middleC, table);
  }
  return table;
}

interface NoteRef {
  note: Note;
  region: Region;
}

interface Preview {
  /** Notes being dragged, as they would be. */
  changed: Map<Note, Note>;
  /** The NoteRefs corresponding to `changed`, so dragging keeps viewport culling O(visible + dragged). */
  changedRefs?: NoteRef[];
  /** A note being drawn. */
  drawing?: { start: number; length: number; pitch: number };
  marquee?: { x0: number; y0: number; x1: number; y1: number };
  /** Controller points being drawn. */
  points?: CCPoint[];
}

/** Visible slice `[lo, hi)` of sorted CC points for tick window `[visFrom, visTo]`. */
function ccVisibleBounds(pts: readonly { at: number }[], visFrom: number, visTo: number): [number, number] {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((pts[mid] as { at: number }).at < visFrom) lo = mid + 1;
    else hi = mid;
  }
  let eLo = lo;
  let eHi = pts.length;
  while (eLo < eHi) {
    const mid = (eLo + eHi) >> 1;
    if ((pts[mid] as { at: number }).at <= visTo) eLo = mid + 1;
    else eHi = mid;
  }
  return [lo, eLo];
}

function lanePoints(regions: Region[], lane: string): { region: Region; at: number; value: number }[] {
  const out: { region: Region; at: number; value: number }[] = [];
  for (const r of regions) for (const [t, v] of r.cc[lane] ?? []) out.push({ region: r, at: r.start + t, value: v });
  return out.sort((a, b) => a.at - b.at);
}

const laneRange = (lane: string) => (lane === 'pb' ? { min: -8192, max: 8191 } : { min: 0, max: 127 });

const startOf = (r: NoteRef) => r.region.start + r.note.t;

/** Edge of a note a mouse grabs, and the wider one a finger does. */
const EDGE = 8;
const EDGE_TOUCH = 14;

export const PianoRoll = memo(function PianoRoll() {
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
  const follow = useApp((s) => s.follow);

  const track = project?.tracks.find((t) => t.id === trackId) ?? null;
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
  /** Independent dirty flags so vertical scroll, horizontal scroll, selection and edits only redraw what changed. */
  const keysDirty = useRef(true);
  const notesDirty = useRef(true);
  const rulerDirty = useRef(true);
  const laneDirty = useRef(true);
  /** Cached notes container rect: refreshed on resize, pointerenter and pointerdown. */
  const notesRect = useRef<DOMRect | null>(null);
  const lastCursor = useRef('');
  const keyGrads = useRef<{
    ctx: CanvasRenderingContext2D;
    kw: number;
    color: string;
    white: CanvasGradient;
    whiteLit: CanvasGradient;
  } | null>(null);
  const held = useRef(new Set<number>());
  const lastLength = useRef(PPQ / 2);
  const lastVelocity = useRef(100);
  /** The lane's height: the layout's, until the splitter is dragged. */
  const [laneOverride, setLaneOverride] = useState<number | null>(null);
  const laneHeight = laneOverride ?? (layout === 'phone-landscape' ? 40 : phone ? 70 : 96);
  const keysWidth = phone ? 44 : 66;
  const selected = useMemo(() => new Set(selectedNotes), [selectedNotes]);
  const selectedRegions = useMemo(() => new Set(selectedRegionIds), [selectedRegionIds]);
  const lastTap = useRef(0);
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
  const hasTrack = !!project && !!track;

  const getNotesRect = (): DOMRect | null => {
    if (!notesRect.current && notesBox.current) {
      notesRect.current = notesBox.current.getBoundingClientRect();
    }
    return notesRect.current;
  };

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
  const lanePts = useMemo(() => (regions && lane !== 'velocity' ? lanePoints(regions, lane) : []), [regions, lane]);

  // Split dirty effects per surface: selection and note edits don't dirty keys or ruler; fader/knob/mute moves dirty nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawKeys reads
  useEffect(() => {
    keysDirty.current = true;
  }, [hasTrack, track?.color, keyHeight, middleC, size.h, keysWidth]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawNotes reads
  useEffect(() => {
    notesDirty.current = true;
  }, [
    hasTrack,
    project?.meter,
    project?.cycle,
    regions,
    track?.id,
    track?.color,
    selectedRegions,
    selected,
    keyHeight,
    gridTicks,
    middleC,
    size,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawRuler reads
  useEffect(() => {
    rulerDirty.current = true;
  }, [hasTrack, project?.meter, rulerSize]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawLane reads
  useEffect(() => {
    laneDirty.current = true;
  }, [hasTrack, project?.meter, regions, track?.id, track?.color, selected, lane, laneSize]);

  // keep the cached notes rect fresh across resizes and layout changes
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when box layout shifts
  useLayoutEffect(() => {
    notesRect.current = notesBox.current?.getBoundingClientRect() ?? null;
  }, [size, layout, keysWidth, laneHeight, hasTrack]);

  useLayoutEffect(() => {
    if (!hasTrack) lastCursor.current = '';
  }, [hasTrack]);

  useEffect(() => {
    const invalidate = () => {
      notesRect.current = null;
    };
    window.addEventListener('resize', invalidate, { passive: true });
    return () => window.removeEventListener('resize', invalidate);
  }, []);

  // vertical scroll only dirties keys + notes; horizontal scroll / zoom dirties notes + ruler + lane
  useEffect(() => {
    let lastX = rollView.x;
    let lastY = rollView.y;
    let lastZoom = rollView.zoom;
    return rollView.subscribe(() => {
      const horiz = rollView.x !== lastX || rollView.zoom !== lastZoom;
      const vert = rollView.y !== lastY;
      lastX = rollView.x;
      lastY = rollView.y;
      lastZoom = rollView.zoom;
      if (vert) {
        keysDirty.current = true;
        notesDirty.current = true;
      }
      if (horiz) {
        notesDirty.current = true;
        rulerDirty.current = true;
        laneDirty.current = true;
      }
    });
  }, []);
  useEffect(() => () => gesture.current?.abort(), []);
  // a rotation resets the lane to the layout's height
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a layout change, which it doesn't read
  useEffect(() => setLaneOverride(null), [layout]);

  // when a track opens (and only then): show it from the playhead, or its selected or first region,
  // centered on the notes in view
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the track changes, not on every edit
  useLayoutEffect(() => {
    if (!track || !size.h) return;
    const at = engine.positionTick();
    const first = track.regions.find((r) => selectedRegions.has(r.id)) ?? track.regions[0];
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

  const drawKeys = () => {
    const h = size.h;
    const kw = keysWidth;
    const kctx = prepare(keysCanvas.current, kw, h, true);
    if (!kctx) return;
    const color = track?.color ?? '#5cb8ff';
    kctx.fillStyle = '#0b0d10';
    kctx.fillRect(0, 0, kw, h);
    // the white keys' sheen runs sideways, so one cached gradient serves every key
    let grads = keyGrads.current;
    if (!grads || grads.ctx !== kctx || grads.kw !== kw || grads.color !== color) {
      const white = kctx.createLinearGradient(0, 0, kw, 0);
      white.addColorStop(0, '#d9dde3');
      white.addColorStop(1, '#f1f3f6');
      const whiteLit = kctx.createLinearGradient(0, 0, kw, 0);
      whiteLit.addColorStop(0, color);
      whiteLit.addColorStop(1, tint(color, 0.7));
      grads = { ctx: kctx, kw, color, white, whiteLit };
      keyGrads.current = grads;
    }
    const { white, whiteLit } = grads;
    const blackLit = tint(color, 0.6);
    const names = noteNameTable(middleC);
    const blackW = Math.round(kw * 0.6);
    const font = `600 ${Math.min(11, keyHeight - 2)}px Inter Variable, system-ui, sans-serif`;
    kctx.font = font;
    kctx.textBaseline = 'middle';
    for (let pitch = 0; pitch < 128; pitch++) {
      const y = yOf(pitch);
      if (y > h || y + keyHeight < 0) continue;
      const lit = held.current.has(pitch);
      if (isBlack(pitch)) {
        kctx.fillStyle = lit ? color : '#1d2026';
        kctx.fillRect(0, y, blackW, keyHeight);
        kctx.fillStyle = lit ? blackLit : '#e9ecf1';
        kctx.fillRect(blackW, y, kw - blackW, keyHeight);
      } else {
        kctx.fillStyle = lit ? whiteLit : white;
        kctx.fillRect(0, y, kw, keyHeight);
      }
      if (pitch % 12 === 0 || pitch % 12 === 5) {
        kctx.fillStyle = '#9aa1ab';
        kctx.fillRect(0, y + keyHeight - 0.5, kw, 1);
      }
      if (pitch % 12 === 0 && keyHeight >= 9) {
        kctx.fillStyle = '#3a414c';
        kctx.fillText(names[pitch] ?? '', kw - 22, y + keyHeight / 2);
      }
    }
    kctx.fillStyle = '#0b0d10';
    kctx.fillRect(kw - 1, 0, 1, h);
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
    const m = p.meter[0] ?? { tick: 0, num: 4, den: 4 };
    const beat = ticksPerBeat(m);
    const bar = ticksPerBar(m);
    const pv = preview.current;
    const ctx = prepare(notesCanvas.current, w, h, true);
    if (!ctx) return;

    // (the keys' rows cover the canvas; under them, all of it is filled, as an opaque canvas must be)
    ctx.fillStyle = '#121418';
    ctx.fillRect(0, 0, w, h);
    for (let pitch = 0; pitch < 128; pitch++) {
      const y = yOf(pitch);
      if (y > h || y + keyHeight < 0) continue;
      ctx.fillStyle = isBlack(pitch) ? '#121418' : '#181b20';
      ctx.fillRect(0, y, w, keyHeight);
      if (pitch % 12 === 0 || pitch % 12 === 5) {
        ctx.fillStyle = pitch % 12 === 0 ? '#2a2f37' : '#1f2329';
        ctx.fillRect(0, y + keyHeight - 1, w, 1);
      }
    }
    // regions: lighter where the track has one, the selected ones a touch more
    const trackColor = track?.color ?? '#5cb8ff';
    const selRegionFill = tint(trackColor, 0.07);
    const regionEdge = tint(trackColor, 0.5);
    for (const r of track?.regions ?? []) {
      const x0 = v.tickToX(r.start);
      const x1 = v.tickToX(r.start + r.length);
      if (x1 < 0 || x0 > w) continue;
      ctx.fillStyle = selectedRegions.has(r.id) ? selRegionFill : 'rgba(255,255,255,0.025)';
      ctx.fillRect(x0, 0, x1 - x0, h);
      ctx.fillStyle = regionEdge;
      ctx.fillRect(x0, 0, 1, h);
      ctx.fillRect(x1 - 1, 0, 1, h);
    }
    const step = Math.max(gridTicks, gridStep(v.pxPerTick, 9, beat, bar));
    for (let t = Math.floor(v.x / step) * step; t < v.xToTick(w); t += step) {
      const x = Math.round(v.tickToX(t)) + 0.5;
      ctx.fillStyle =
        t % bar === 0
          ? 'rgba(255,255,255,0.12)'
          : t % beat === 0
            ? 'rgba(255,255,255,0.055)'
            : 'rgba(255,255,255,0.025)';
      ctx.fillRect(x, 0, 1, h);
    }
    if (p.cycle.on) {
      ctx.fillStyle = 'rgba(246,196,83,0.045)';
      ctx.fillRect(v.tickToX(p.cycle.start), 0, (p.cycle.end - p.cycle.start) * v.pxPerTick, h);
    }

    // notes
    ctx.font = `600 ${Math.min(10.5, keyHeight - 3)}px Inter Variable, system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    const names = noteNameTable(middleC);
    let curAlpha = 1;
    const setAlpha = (a: number) => {
      if (curAlpha !== a) {
        curAlpha = a;
        ctx.globalAlpha = a;
      }
    };
    const drawNote = (n: Note, region: Region, isSel: boolean, ghost = false) => {
      const x = v.tickToX(region.start + n.t);
      const nw = Math.max(3, n.d * v.pxPerTick - 1);
      const y = yOf(n.p) + 1;
      const nh = keyHeight - 2;
      if (x > w || x + nw < 0 || y > h || y + nh < 0) return;
      const c = velColor(n.v);
      setAlpha(ghost ? 0.35 : 1);
      roundRect(ctx, x, y, nw, nh, Math.min(3, nh / 3));
      ctx.fillStyle = isSel ? '#ffffff' : c;
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(0,0,0,0.55)';
      ctx.lineWidth = isSel ? 1.25 : 1;
      ctx.stroke();
      // a lighter top edge gives the note its shape without a gradient per note
      if (!isSel && nh > 4) {
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(x + 1, y + 1, Math.max(1, nw - 2), 1);
      }
      // the velocity, as a line inside the note (as Logic draws it)
      if (nw > 10 && nh > 6) {
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(x + 2, y + nh / 2 - 0.5, Math.max(2, (nw - 4) * (n.v / 127)), 1);
      }
      if (nw > 34 && nh >= 10) {
        // dark text on bright notes, light text on dark (soft) ones
        ctx.fillStyle = isSel || n.v >= 64 ? 'rgba(8,10,12,0.85)' : 'rgba(235,241,255,0.92)';
        ctx.fillText(names[n.p] ?? noteName(n.p, middleC), x + 4, y + nh / 2 + 0.5);
      }
    };
    // keep viewport culling active even during drags: draw visible non-dragged notes + dragged notes O(visible + dragged)
    const [from, to] = visibleRefs(v.x, v.xToTick(w));
    const changed = pv?.changed;
    for (let i = from; i < to; i++) {
      const r = refs[i] as NoteRef;
      if (changed?.has(r.note)) continue;
      drawNote(r.note, r.region, selected.has(r.note));
    }
    if (changed?.size) {
      if (pv?.changedRefs) {
        for (const r of pv.changedRefs) {
          const next = changed.get(r.note);
          if (!next) continue;
          drawNote(r.note, r.region, false, true);
          drawNote(next, r.region, true);
        }
      } else {
        for (let i = 0; i < refs.length; i++) {
          const r = refs[i] as NoteRef;
          const next = changed.get(r.note);
          if (!next) continue;
          drawNote(r.note, r.region, false, true);
          drawNote(next, r.region, true);
        }
      }
    }
    if (pv?.drawing) {
      const d = pv.drawing;
      drawNote({ t: d.start, d: d.length, p: d.pitch, v: lastVelocity.current }, { start: 0 } as Region, true);
    }
    setAlpha(1);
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
  };

  const drawRuler = (p: Project) => {
    const v = rollView;
    const m = p.meter[0] ?? { tick: 0, num: 4, den: 4 };
    const beat = ticksPerBeat(m);
    const bar = ticksPerBar(m);
    const rctx = prepare(rulerCanvas.current, rulerSize.w, rulerSize.h, true);
    if (!rctx) return;
    rctx.fillStyle = '#1b1e23';
    rctx.fillRect(0, 0, rulerSize.w, rulerSize.h);
    rctx.font = '600 10.5px Inter Variable, system-ui, sans-serif';
    const step = gridStep(v.pxPerTick, 7, beat, bar);
    // labels on beats at the finest (a label between beats would repeat its beat's number)
    const labels = Math.max(beat, gridStep(v.pxPerTick, 40, beat, bar));
    for (let t = Math.floor(v.x / step) * step; t < v.xToTick(rulerSize.w); t += step) {
      const x = Math.round(v.tickToX(t)) + 0.5;
      const isBar = t % bar === 0;
      rctx.fillStyle = isBar ? '#7d8796' : '#454c57';
      rctx.fillRect(x, isBar ? rulerSize.h - 11 : rulerSize.h - 5, 1, isBar ? 11 : 5);
      if (t % labels === 0) {
        const bb = tickToBarBeat(p.meter, t);
        rctx.fillStyle = isBar ? '#c3cad4' : '#7d8796';
        rctx.fillText(isBar ? String(bb.bar) : `${bb.bar}.${bb.beat}`, x + 3, rulerSize.h - 4);
      }
    }
    rctx.fillStyle = '#0b0d10';
    rctx.fillRect(0, rulerSize.h - 1, rulerSize.w, 1);
  };

  const drawLane = (p: Project) => {
    const v = rollView;
    const bar = ticksPerBar(p.meter[0] ?? { tick: 0, num: 4, den: 4 });
    const pv = preview.current;
    const lctx = prepare(laneCanvas.current, laneSize.w, laneSize.h, true);
    if (!lctx || !track) return;
    const lw = laneSize.w;
    const lh = laneSize.h;
    lctx.fillStyle = '#101215';
    lctx.fillRect(0, 0, lw, lh);
    lctx.fillStyle = 'rgba(255,255,255,0.04)';
    for (const f of [0.25, 0.5, 0.75]) lctx.fillRect(0, Math.round(lh * f) + 0.5, lw, 1);
    if (lane === 'velocity') {
      const [from, to] = visibleRefs(v.x, v.xToTick(lw));
      const changed = pv?.changed;
      const drawVel = (r: NoteRef, n: Note) => {
        const x = v.tickToX(r.region.start + n.t);
        if (x < -4 || x > lw + 4) return;
        const bh = (n.v / 127) * (lh - 6);
        const isSel = selected.has(r.note);
        lctx.fillStyle = isSel ? '#ffffff' : velColor(n.v);
        lctx.fillRect(x, lh - bh, 2, bh);
        lctx.beginPath();
        lctx.arc(x + 1, lh - bh, isSel ? 3.5 : 2.5, 0, Math.PI * 2);
        lctx.fill();
      };
      for (let i = from; i < to; i++) {
        const r = refs[i] as NoteRef;
        if (changed?.has(r.note)) continue;
        drawVel(r, r.note);
      }
      if (changed?.size) {
        if (pv?.changedRefs) {
          for (const r of pv.changedRefs) {
            const next = changed.get(r.note);
            if (next) drawVel(r, next);
          }
        } else {
          for (let i = 0; i < refs.length; i++) {
            const r = refs[i] as NoteRef;
            const next = changed.get(r.note);
            if (next) drawVel(r, next);
          }
        }
      }
    } else {
      const { min, max } = laneRange(lane);
      const pts = pv?.points ? pv.points.map(([at, value]) => ({ at, value })) : lanePts;
      const yv = (val: number) => lh - 3 - ((val - min) / (max - min)) * (lh - 6);
      lctx.strokeStyle = track.color;
      lctx.fillStyle = tint(track.color, 0.22);
      lctx.lineWidth = 1.5;
      if (pts.length) {
        const [lo, eLo] = ccVisibleBounds(pts, v.x, v.xToTick(lw));
        const base = lane === 'pb' ? yv(0) : lh;
        lctx.beginPath();
        let lastY = base;
        if (lo > 0) {
          const prevPt = pts[lo - 1] as { at: number; value: number };
          lastY = yv(prevPt.value);
          lctx.moveTo(-2, base);
          lctx.lineTo(-2, lastY);
        } else {
          lctx.moveTo(0, base);
        }
        for (let i = lo; i < eLo; i++) {
          const pt = pts[i] as { at: number; value: number };
          const x = v.tickToX(pt.at);
          lctx.lineTo(x, lastY);
          lastY = yv(pt.value);
          lctx.lineTo(x, lastY);
        }
        if (eLo < pts.length) {
          const nextPt = pts[eLo] as { at: number; value: number };
          const rightX = Math.min(lw + 2, v.tickToX(nextPt.at));
          lctx.lineTo(rightX, lastY);
          lctx.lineTo(rightX, base);
        } else {
          lctx.lineTo(lw, lastY);
          lctx.lineTo(lw, base);
        }
        lctx.closePath();
        lctx.fill();
        lctx.stroke();
        // visible handle dots (binary-searched slice with 1-point margins on each side)
        const dotFrom = Math.max(0, lo - 1);
        const dotTo = Math.min(pts.length, eLo + 1);
        lctx.fillStyle = '#ffffff';
        lctx.beginPath();
        let dots = false;
        for (let i = dotFrom; i < dotTo; i++) {
          const pt = pts[i] as { at: number; value: number };
          const x = v.tickToX(pt.at);
          if (x < -4 || x > lw + 4) continue;
          const y = yv(pt.value);
          lctx.moveTo(x + 2.5, y);
          lctx.arc(x, y, 2.5, 0, Math.PI * 2);
          dots = true;
        }
        if (dots) lctx.fill();
      } else {
        lctx.fillStyle = '#4b525d';
        lctx.font = '500 11px Inter Variable, system-ui, sans-serif';
        lctx.fillText('Draw with the pencil to add controller points', 10, lh / 2);
      }
    }
    // grid in the lane
    lctx.fillStyle = 'rgba(255,255,255,0.07)';
    for (let t = Math.floor(v.x / bar) * bar; t < v.xToTick(lw); t += bar) {
      lctx.fillRect(Math.round(v.tickToX(t)) + 0.5, 0, 1, lh);
    }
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
    // a drag resting at an edge scrolls the view under it (uses cached rect — zero reflow per frame)
    const g = gesture.current;
    if (g?.edgeScroll) {
      const rect = getNotesRect();
      if (rect) {
        const { dx, dy } = edgeScroll(g.last, rect, g.edgeScroll);
        if (dx || dy) {
          rollView.scrollBy(dx, dy, maxY);
          g.replay();
        }
      }
    }
    const dpr = screenDpr();
    if (dpr !== lastDpr.current) {
      lastDpr.current = dpr;
      keysDirty.current = true;
      notesDirty.current = true;
      rulerDirty.current = true;
      laneDirty.current = true;
    }
    if (keysDirty.current) {
      keysDirty.current = false;
      drawKeys();
    }
    if (notesDirty.current) {
      notesDirty.current = false;
      drawNotes(p);
    }
    if (rulerDirty.current) {
      rulerDirty.current = false;
      drawRuler(p);
    }
    if (laneDirty.current) {
      laneDirty.current = false;
      drawLane(p);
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
    const [from, to] = visibleRefs(tick, tick);
    for (let i = to - 1; i >= from; i--) {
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
        notesDirty.current = true;
        laneDirty.current = true;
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
    const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
    const bar = ticksPerBar(m);
    const start = Math.floor(tick / bar) * bar;
    return { region: newRegion(start, bar, ''), created: true };
  };

  /** The menu for a note (and the selection it belongs to): what the keyboard does, by name. */
  const noteMenu = (x: number, y: number, note: Note) => {
    const group = selected.has(note) ? selectedNotes : [note];
    if (!selected.has(note)) store.set({ selectedNotes: [note] });
    const velocity = (v: number) => replaceNotes(new Map(group.map((n) => [n, { ...n, v }])), 'Velocity');
    openMenu(x, y, [
      { label: 'Quantize', hint: 'Q', onSelect: quantizeSelection },
      { label: 'Up an octave', hint: 'Shift ↑', onSelect: () => transposeSelection(12) },
      { label: 'Down an octave', hint: 'Shift ↓', onSelect: () => transposeSelection(-12) },
      { label: 'Up a semitone', hint: '↑', onSelect: () => transposeSelection(1) },
      { label: 'Down a semitone', hint: '↓', onSelect: () => transposeSelection(-1) },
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
    notesRect.current = rect;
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
    if (tool === 'pencil' || doubleTap) {
      drawNoteAt(e, tick, pitch);
      return;
    }
    store.set({ selectedNotes: [] });
    if (touch) {
      panDrag(e);
      return;
    }
    start(e, {
      edgeScroll: 'xy',
      onMove: (ev) => {
        preview.current = {
          changed: new Map(),
          marquee: { x0: x, y0: y, x1: ev.clientX - rect.left, y1: ev.clientY - rect.top },
        };
        notesDirty.current = true;
      },
      onUp: () => {
        const mq = preview.current?.marquee;
        preview.current = null;
        notesDirty.current = true;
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

  const drawNoteAt = (e: ReactPointerEvent, tick: number, pitch: number) => {
    const start0 = Math.max(0, Math.floor(tick / gridTicks) * gridTicks);
    let length = lastLength.current;
    audition(pitch);
    preview.current = { changed: new Map(), drawing: { start: start0, length, pitch } };
    notesDirty.current = true;
    const rect = notesRect.current ?? (e.currentTarget as HTMLElement).getBoundingClientRect();
    start(e, {
      edgeScroll: 'x',
      onMove: (ev) => {
        const t = rollView.xToTick(ev.clientX - rect.left);
        length = Math.max(gridTicks, quantize(t - start0, gridTicks));
        preview.current = { changed: new Map(), drawing: { start: start0, length, pitch } };
        notesDirty.current = true;
      },
      onUp: () => {
        preview.current = null;
        notesDirty.current = true;
        lastLength.current = length;
        const { region, created } = regionFor(start0);
        const note: Note = { t: start0 - region.start, d: length, p: pitch, v: lastVelocity.current };
        if (created) {
          const bar = region.length;
          region.length = Math.max(bar, Math.ceil((note.t + length) / bar) * bar);
          apply([{ op: 'addRegion', track: track.id, region: { ...region, notes: [note] } }], 'Add Note');
        } else {
          if (note.t + note.d > region.length) {
            apply(
              [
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
          } else apply([{ op: 'addNotes', track: track.id, region: region.id, notes: [note] }], 'Add Note');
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
    const draggedRefs = notes.map((n) => byNote.get(n)).filter((r): r is NoteRef => !!r);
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
        for (const r of draggedRefs) {
          const n = r.note;
          if (edge === 'end') changed.set(n, { ...n, d: Math.max(fine ? 10 : gridTicks / 2, n.d + dTick) });
          else if (edge === 'start') {
            const t = Math.min(n.t + n.d - 10, Math.max(-r.region.start, n.t + dTick));
            changed.set(n, { ...n, t, d: n.d - (t - n.t) });
          } else {
            changed.set(n, {
              ...n,
              t: Math.max(-r.region.start, n.t + dTick),
              p: Math.max(0, Math.min(127, n.p + dPitch)),
            });
          }
        }
        if (dPitch !== lastPitchShift && notes[0]) {
          lastPitchShift = dPitch;
          audition((changed.get(notes[0]) ?? notes[0]).p);
        }
        preview.current = { changed, changedRefs: draggedRefs };
        notesDirty.current = true;
        if (lane === 'velocity') laneDirty.current = true;
      },
      onUp: (_ev, g) => {
        const changed = preview.current?.changed;
        preview.current = null;
        notesDirty.current = true;
        if (lane === 'velocity') laneDirty.current = true;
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
    if (lane === 'velocity') {
      const pick = (x: number) => {
        let best: NoteRef | null = null;
        let dist = e.pointerType === 'touch' ? 14 : 8;
        const [from, to] = visibleRefs(rollView.xToTick(x - dist), rollView.xToTick(x + dist));
        for (let i = from; i < to; i++) {
          const r = refs[i] as NoteRef;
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
      const groupSet = new Set(group);
      const groupRefs = group.length ? refs.filter((r) => groupSet.has(r.note)) : [];
      const startY = e.clientY;
      const base = new Map(group.map((n) => [n, n.v]));
      const drawn = new Map<Note, Note>();
      const drawnRefs = new Map<Note, NoteRef>();
      start(e, {
        threshold: 0,
        onMove: (ev) => {
          const changed = new Map<Note, Note>();
          let changedRefs: NoteRef[];
          if (tool === 'pencil' || !first) {
            // drawing across bars sets each one it crosses
            const r = pick(ev.clientX - rect.left);
            if (r) {
              drawn.set(r.note, {
                ...r.note,
                v: Math.round(Math.max(1, Math.min(127, ((lh - (ev.clientY - rect.top)) / (lh - 6)) * 127))),
              });
              drawnRefs.set(r.note, r);
            }
            for (const [k, v] of drawn) changed.set(k, v);
            changedRefs = [...drawnRefs.values()];
          } else {
            const dv = Math.round(((startY - ev.clientY) / (lh - 6)) * 127);
            for (const n of group) changed.set(n, { ...n, v: Math.max(1, Math.min(127, (base.get(n) ?? n.v) + dv)) });
            changedRefs = groupRefs;
          }
          preview.current = { changed, changedRefs };
          notesDirty.current = true;
          laneDirty.current = true;
        },
        onUp: () => {
          const changed = preview.current?.changed;
          preview.current = null;
          notesDirty.current = true;
          laneDirty.current = true;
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
    if (e.pointerType !== 'mouse' || gesture.current) return;
    const rect = getNotesRect();
    if (!rect) return;
    const h = hitNote(e.clientX - rect.left, e.clientY - rect.top);
    const next = h?.edge ? 'ew-resize' : h ? 'grab' : tool === 'pencil' ? 'crosshair' : 'default';
    if (next !== lastCursor.current) {
      lastCursor.current = next;
      e.currentTarget.style.cursor = next;
    }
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
          const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
          const playheadAt = (px: number) =>
            locate(quantize(rollView.xToTick(px), gridStep(rollView.pxPerTick, 14, ticksPerBeat(m), ticksPerBar(m))));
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
        className="cell"
        ref={notesBox}
        onPointerEnter={(e) => {
          notesRect.current = e.currentTarget.getBoundingClientRect();
        }}
        onPointerDown={(e) => {
          // a second finger turns whatever the first was doing into a pinch
          if (pinch.current.down(e)) {
            notesRect.current = e.currentTarget.getBoundingClientRect();
            gesture.current?.abort();
            return;
          }
          if (pinch.current.active) return;
          onNotesDown(e);
        }}
        onPointerMove={(e) => {
          const z = pinch.current.move(e);
          if (z) {
            const rect = getNotesRect();
            if (rect) rollView.zoomAt(z.factor, z.x - rect.left, ...ZOOM.roll);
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
          let raf = 0;
          let pending = h;
          capture(e, {
            threshold: 0,
            onMove: (ev) => {
              if (Math.abs(ev.clientY - y0) > 3) lastLanePress.current = 0;
              h = Math.max(40, Math.min(260, h - (ev.clientY - ly)));
              ly = ev.clientY;
              pending = h;
              if (!raf) {
                raf = requestAnimationFrame(() => {
                  raf = 0;
                  setLaneOverride(pending);
                });
              }
            },
            onUp: () => {
              if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
                setLaneOverride(pending);
              }
            },
            onAbort: () => {
              if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
              }
            },
          });
        }}
      />
      <div className="lane-label">
        <select
          className="select"
          value={lane}
          aria-label="Controller lane"
          title={LANES.find(([id]) => id === lane)?.[2]}
          onChange={(e) => store.set({ lane: e.target.value })}
        >
          {LANES.map(([id, short, name]) => (
            <option key={id} value={id} title={name}>
              {short}
            </option>
          ))}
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
});

/** The piano roll's own bar: tools, grid, quantize, transpose, velocity and zoom. */
export const PianoRollBar = memo(function PianoRollBar() {
  const tool = useApp((s) => s.tool);
  const grid = useApp((s) => s.grid);
  const selectedNotes = useApp((s) => s.selectedNotes);
  const trackName = useApp((s) => s.project?.tracks.find((t) => t.id === s.selectedTrack)?.name ?? '');
  const layout = useLayout();
  const phone = isPhone(layout);
  // (as narrow as the control bar leaves undo and redo to this bar: the velocity slider makes room)
  const narrow = useMedia('(max-width: 860px)');
  const vel = selectedNotes.length
    ? Math.round(selectedNotes.reduce((a, n) => a + n.v, 0) / selectedNotes.length)
    : null;
  const zoomBy = (factor: number) => {
    rollView.zoomAt(factor, 0, ...ZOOM.roll);
    store.set({ pianoZoom: rollView.zoom });
  };
  return (
    <>
      {!phone && <span className="title view-title">Piano Roll</span>}
      <span className="muted" style={{ whiteSpace: 'nowrap' }}>
        {trackName}
      </span>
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
      <button type="button" className="btn" title="Quantize the selection (Q)" onClick={quantizeSelection}>
        Q
      </button>
      {selectedNotes.length > 0 && (
        <>
          <span className="label">vel</span>
          <input
            type="range"
            min={1}
            max={127}
            value={vel ?? 100}
            aria-label="Velocity of the selected notes"
            style={{ width: phone ? 64 : narrow ? 80 : 110, flex: 'none', accentColor: '#5cb8ff' }}
            onChange={(e) => {
              const v = Number(e.target.value);
              replaceNotes(new Map(selectedNotes.map((n) => [n, { ...n, v }])), 'Velocity');
            }}
          />
          <span className="mono" style={{ minWidth: 24 }}>
            {vel}
          </span>
        </>
      )}
      <span className="grow" />
      {/* a phone has them in its control bar or side rail, on the same screen */}
      {!phone && <UndoRedo group="seg" />}
      <button type="button" className="btn ghost icon" title="Zoom out" onClick={() => zoomBy(0.7)}>
        <ZoomOut />
      </button>
      <button type="button" className="btn ghost icon" title="Zoom in" onClick={() => zoomBy(1.4)}>
        <ZoomIn />
      </button>
    </>
  );
});
