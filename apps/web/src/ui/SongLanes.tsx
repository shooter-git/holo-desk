/**
 * The Arrangement, Chords and Tempo lanes, under the tracks' ruler (View switches each on).
 *
 * - **Arrangement**: the song's sections, a block from each marker to the next. Click or tap a block
 *   to go to it (the playhead at its start). Drag a block to move its bars (everything in them: the
 *   `arrange` operation), Alt-drag to copy them; drag the line between two blocks to move the marker;
 *   double-click to rename; the menu (a right click, or a finger held still) lists the song's
 *   sections, to go to any of them, and has the rest. A finger holds a block, then drags it, so a
 *   swipe still scrolls.
 * - **Chords**: the song's chord symbols, the ones the Score writes over its staves. Click one to
 *   change it, an empty beat to write one there, and drag one to another beat.
 * - **Tempo**: the song's tempo as a line over the bars (flat for a step, sloped through a rit. or
 *   accel.), with its changes' tempos and words, and its time signatures at their bars. Double-click
 *   (or tap) a beat to write a change there; drag a change's point up or down for its tempo, sideways
 *   to move it (by beats, Shift by bars); drag the handle at its right end to make it gradual (back to
 *   the point, a step again); its menu has the rest, a time signature from its bar among them. Each
 *   edit is one step, made through the shared tempo edit, recordings keeping their time.
 *
 * Nothing is kept for any of them beyond the song's own `markers`, `chords`, `tempo` and `meter`.
 */
import {
  BPM_MAX,
  BPM_MIN,
  chordOps,
  cleanTempo,
  meterOps,
  meterText,
  moveChordOps,
  parseMeter,
  rampOf,
  type Section,
  sections,
  tempoOps,
  withMeterAt,
  withoutMeterAt,
  withoutTempoAt,
  withRampTo,
  withTempoAt,
  withTempoMoved,
  writtenTempo,
} from '@holo/agent/edits';
import {
  type ChordMark,
  type Marker,
  type MeterPoint,
  meterAt,
  type Project,
  type TempoPoint,
  ticksPerBar,
  tickToBarBeat,
} from '@holo/session';
import { Plus } from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { addSectionAt, addSectionAtPlayhead, apply, locate, playheadTick, setCycle } from '../app/actions.ts';
import { store, toast, useApp } from '../app/store.ts';
import { barsIn, snapTick } from './bars.ts';
import { alpha, movePlayhead, prepare, roundRect, useFontRedraw, useFrame, useSize } from './frame.ts';
import { isMenuPress, LONG_PRESS_MS, useWheel } from './gesture.ts';
import {
  barStart,
  beatStart,
  chordAt,
  chordsShown,
  chordWidth,
  dropPlace,
  edgeAt,
  edgePlace,
  HANDLE_DX,
  type LaneName,
  type LaneRows,
  laneAt,
  lanesHeight,
  laneTop,
  rampWords,
  sectionAt,
  sectionColor,
  type TempoGrip,
  type TempoSpan,
  tempoGrip,
  tempoScale,
  tempoSpans,
  tempoY,
} from './lanes.ts';
import { closeMenu, type MenuEntry, openMenu } from './menu.tsx';
import { TouchPan, type Viewport } from './view.ts';

const FONT = '600 10.5px Inter Variable, system-ui, sans-serif';
const FONT_TOUCH = '600 12px Inter Variable, system-ui, sans-serif';
/** The Tempo lane's words, under its line. */
const TEMPO_FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
const TEMPO_FONT_TOUCH = '600 11px Inter Variable, system-ui, sans-serif';
/** How near a marker's line a mouse grabs it, pixels. */
const EDGE = 5;
/** How far a finger may wander and still be holding still, pixels. */
const FINGER_SLOP = 10;

type Drag =
  | { kind: 'section'; section: Section; grab: number; tick: number; place: number | null; copy: boolean }
  | { kind: 'edge'; section: Section; at: number }
  | { kind: 'chord'; chord: ChordMark; at: number }
  | TempoDrag;

/** A change of tempo in hand: its point or its handle, the way it goes once it's chosen, and what it makes so far. */
interface TempoDrag {
  kind: 'tempo';
  grip: NonNullable<TempoGrip>;
  /** The written points as they were, and as they'd be let go here. */
  base: TempoPoint[];
  written: TempoPoint[];
  /** Up and down (its tempo) or sideways (where it is, or where its ramp ends), chosen as it starts moving. */
  axis: 'x' | 'y' | null;
  x0: number;
  y0: number;
  /** The lane's scale as the drag began (it holds still while the line moves). */
  scale: { lo: number; hi: number };
  /** What it says as it goes ("96 bpm", "rit. to 72 over 2 bars"). */
  label: string;
  x: number;
}

type Edit =
  | { kind: 'section'; marker: string; tick: number; text: string }
  | { kind: 'chord'; tick: number; text: string }
  | { kind: 'tempo'; field: 'bpm' | 'to' | 'text'; tick: number; text: string }
  | { kind: 'meter'; tick: number; text: string };

/** The lane an edit's field is typed in. */
const laneOf = (e: Edit): LaneName => (e.kind === 'section' ? 'arrangement' : e.kind === 'chord' ? 'chords' : 'tempo');

/**
 * The Tempo lane's edits keep recordings where they sound (their time in seconds); its menu can have
 * them move with the bars instead, as they did before, until it's asked again (or the page reloads).
 */
let recordingsMove = false;

/** A tempo as the lane writes it: 96, or 96.5. */
const bpmText = (bpm: number): string => String(Math.round(bpm * 100) / 100);

/** Where a change is, as people say it: "bar 9", or "bar 9.3" off its first beat. */
function barName(meter: readonly MeterPoint[], tick: number): string {
  const b = tickToBarBeat(meter, tick);
  return b.beat === 1 && b.div === 1 && b.tick === 0 ? `bar ${b.bar}` : `bar ${b.bar}.${b.beat}`;
}

/** What each field takes: its length, what it shows empty, its name, and whether it's a number. */
const FIELDS: Record<
  'section' | 'chord' | 'bpm' | 'to' | 'text' | 'meter',
  { max: number; placeholder: string; label: string; numeric?: boolean }
> = {
  section: { max: 60, placeholder: 'Section', label: 'Section name' },
  chord: { max: 24, placeholder: 'Dm7, G7/B…', label: 'Chord symbol' },
  bpm: { max: 6, placeholder: '96', label: 'Tempo', numeric: true },
  to: { max: 6, placeholder: '72', label: 'Tempo it arrives at', numeric: true },
  text: { max: 60, placeholder: 'Allegro, rit., a tempo…', label: 'Tempo words' },
  meter: { max: 20, placeholder: '3/4, 7/8 2+2+3', label: 'Time signature' },
};

/** How long a stretch is, in bars where it's whole ones, else in beats: "2 bars", "3 beats". */
function spanText(meter: readonly MeterPoint[], from: number, to: number): string {
  const a = tickToBarBeat(meter, from);
  const b = tickToBarBeat(meter, to);
  if (a.beat === b.beat && a.div === b.div && a.tick === b.tick && b.bar > a.bar) {
    const n = b.bar - a.bar;
    return `${n} bar${n === 1 ? '' : 's'}`;
  }
  const beats = Math.round(((to - from) / (ticksPerBar(meterAt(meter, from)) / meterAt(meter, from).num)) * 2) / 2;
  return `${beats} beat${beats === 1 ? '' : 's'}`;
}

/** Asked of the lanes from outside (the + in their head): start naming this marker. */
let renameAsked: ((marker: string) => void) | null = null;

/** The lanes' names, left of them: the heads column's foot. */
export function SongLaneHeads({ rows, short }: { rows: LaneRows; short: boolean }) {
  return (
    <div className={`lane-heads${short ? ' short' : ''}`} style={{ height: lanesHeight(rows) }}>
      {rows.arrangement && (
        <div className="lane-head" style={{ height: rows.row }}>
          {!short && <span className="name">Arrangement</span>}
          <button
            type="button"
            className="btn ghost icon lane-add"
            title="Add a section at the playhead’s bar"
            aria-label="Add a section at the playhead"
            onClick={() => {
              const id = addSectionAtPlayhead();
              if (id) renameAsked?.(id);
            }}
          >
            <Plus />
          </button>
        </div>
      )}
      {rows.chords && (
        <div className="lane-head" style={{ height: rows.row }}>
          <span className="name">{short ? 'Chd' : 'Chords'}</span>
        </div>
      )}
      {rows.tempo && (
        <div className="lane-head" style={{ height: rows.row }}>
          <span className="name">{short ? 'Tmp' : 'Tempo'}</span>
        </div>
      )}
    </div>
  );
}

export function SongLanes({
  view,
  rows,
  onWheel,
}: {
  view: Viewport;
  rows: LaneRows;
  onWheel: (e: WheelEvent, dx: number, dy: number) => void;
}) {
  const project = useApp((s) => s.project);
  const markers = project?.markers;
  const chords = project?.chords;
  const tempo = project?.tempo;
  const meter = project?.meter;
  const tracks = project?.tracks;
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const size = useSize(box);
  const dirty = useRef(true);
  const drag = useRef<Drag | null>(null);
  const lastClick = useRef({ at: 0, x: 0 });
  const [edit, setEdit] = useState<Edit | null>(null);
  const editing = useRef<Edit | null>(null);
  editing.current = edit;
  const touchRows = rows.row > 24;

  // biome-ignore lint/correctness/useExhaustiveDependencies: what the lanes draw from; any of it changing redraws them
  useEffect(() => {
    dirty.current = true;
  }, [markers, chords, tempo, meter, tracks, rows.arrangement, rows.chords, rows.tempo, rows.row, size, edit]);
  useEffect(
    () =>
      view.subscribe(() => {
        dirty.current = true;
      }),
    [view],
  );
  useFontRedraw(dirty);
  useWheel(box, onWheel);

  const startRename = useCallback((marker: string) => {
    const m = store.get().project?.markers.find((x) => x.id === marker);
    if (m) setEdit({ kind: 'section', marker: m.id, tick: m.tick, text: m.name });
  }, []);
  useEffect(() => {
    renameAsked = startRename;
    return () => {
      if (renameAsked === startRename) renameAsked = null;
    };
  }, [startRename]);
  // what's there is selected as it opens, to be typed over (not again at each letter typed)
  const editKey = edit ? `${edit.kind}:${edit.kind === 'section' ? edit.marker : edit.tick}` : '';
  useEffect(() => {
    if (editKey) input.current?.select();
  }, [editKey]);

  /** Where the field for what's typed at a tick sits: at its place, kept inside the lanes. */
  const entryX = (tick: number) => Math.max(2, Math.min(size.w - 150, view.tickToX(tick) + 2));

  // ---- drawing ----

  const draw = (p: Project) => {
    const w = size.w;
    const h = lanesHeight(rows);
    const ctx = prepare(canvas.current, w, h, true);
    if (!ctx) return;
    const d = drag.current;
    ctx.fillStyle = '#15181c';
    ctx.fillRect(0, 0, w, h);
    ctx.font = touchRows ? FONT_TOUCH : FONT;
    ctx.textBaseline = 'middle';
    let top = 0;
    if (rows.arrangement) {
      const list = sections(p);
      const row = rows.row;
      const block = (s: Section, x0: number, x1: number, ghost: boolean) => {
        if (x1 < 0 || x0 > w) return;
        const color = sectionColor(list, s);
        ctx.globalAlpha = !ghost && d?.kind === 'section' && d.section.id === s.id && !d.copy ? 0.35 : 1;
        if (ghost) {
          // (the block in hand covers what it's over: its name isn't read through another's)
          ctx.fillStyle = '#15181c';
          roundRect(ctx, x0 + 1, top + 2, Math.max(3, x1 - x0 - 2), row - 5, 4);
          ctx.fill();
        }
        ctx.fillStyle = alpha(color, ghost ? 1 : 0.85);
        roundRect(ctx, x0 + 1, top + 2, Math.max(3, x1 - x0 - 2), row - 5, 4);
        ctx.fill();
        if (!s.whole) {
          // its marker (or the next) sits inside a bar: its bars can't be moved until it's on a bar line
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = '#f6c453';
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, top, Math.max(0, x1 - x0 - 4), row);
        ctx.clip();
        const tx = Math.max(x0, ghost ? x0 : 0) + 7;
        const name = s.name || (s.marker ? 'Section' : '');
        ctx.fillStyle = '#0b0d10';
        ctx.fillText(name, tx, top + row / 2 - 0.5);
        const bars = Math.round((s.to - s.from) / ticksPerBar(meterAt(p.meter, s.from)));
        ctx.fillStyle = 'rgba(11,13,16,0.6)';
        ctx.fillText(
          `${bars} bar${bars === 1 ? '' : 's'}`,
          tx + ctx.measureText(name).width + (name ? 8 : 0),
          top + row / 2 - 0.5,
        );
        ctx.restore();
        ctx.globalAlpha = 1;
      };
      for (const s of list) block(s, view.tickToX(s.from), view.tickToX(s.to), false);
      if (!list.length) {
        ctx.fillStyle = '#868e9d';
        ctx.fillText(
          touchRows
            ? 'No sections yet: tap a bar to start one'
            : 'No sections yet: double-click a bar, or + at the left, starts one',
          8,
          top + row / 2,
        );
      }
      if (d?.kind === 'section') {
        // the block under the pointer, and the line where it would land
        const x0 = view.tickToX(d.tick - d.grab);
        block(d.section, x0, x0 + (d.section.to - d.section.from) * view.pxPerTick, true);
        if (d.place !== null) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(Math.round(view.tickToX(d.place)) - 1, top, 2, row - 1);
        }
      }
      if (d?.kind === 'edge') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(Math.round(view.tickToX(d.at)) - 1, top, 2, row - 1);
      }
      ctx.fillStyle = '#0b0d10';
      ctx.fillRect(0, top + row - 1, w, 1);
      top += row;
    }
    if (rows.chords) {
      const row = rows.row;
      const from = view.xToTick(0);
      const to = view.xToTick(w);
      // a faint line at each bar (each in its own time signature), where there's room for them
      const bar = ticksPerBar(meterAt(p.meter, Math.max(0, from)));
      if (bar * view.pxPerTick >= 14) {
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        for (const b of barsIn(p.meter, Math.max(0, from), to))
          ctx.fillRect(Math.round(view.tickToX(b.tick)), top + 3, 1, row - 7);
      }
      for (const c of chordsShown(p.chords, view.pxPerTick)) {
        if (c.tick > to || (c.tick - from) * view.pxPerTick < -chordWidth(c.symbol)) continue;
        const moving = d?.kind === 'chord' && d.chord.tick === c.tick;
        const editingIt = edit?.kind === 'chord' && edit.tick === c.tick;
        if (editingIt) continue;
        ctx.fillStyle = moving ? 'rgba(216,222,232,0.35)' : '#d8dee8';
        ctx.fillText(c.symbol, view.tickToX(c.tick) + 6, top + row / 2 - 0.5);
      }
      if (d?.kind === 'chord') {
        const x = view.tickToX(d.at);
        ctx.fillStyle = 'rgba(92,184,255,0.18)';
        roundRect(ctx, x + 1, top + 2, chordWidth(d.chord.symbol), row - 5, 4);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(d.chord.symbol, x + 6, top + row / 2 - 0.5);
      }
      if (!p.chords.length && !edit) {
        ctx.fillStyle = '#868e9d';
        ctx.fillText(
          touchRows ? 'No chords yet: tap a beat to write one' : 'No chords yet: click a beat to write one',
          8,
          top + row / 2,
        );
      }
      ctx.fillStyle = '#0b0d10';
      ctx.fillRect(0, top + row - 1, w, 1);
      top += row;
    }
    if (rows.tempo) drawTempo(ctx, p, top, w);
  };

  /**
   * The Tempo lane: its line in the upper part (a dot at each change, the handle at its right end),
   * and below it each change's tempo and words and each time signature, at their places.
   */
  const drawTempo = (ctx: CanvasRenderingContext2D, p: Project, top: number, w: number) => {
    const row = rows.row;
    const d = drag.current?.kind === 'tempo' ? (drag.current as TempoDrag) : null;
    const from = view.xToTick(0);
    const to = view.xToTick(w);
    const tempo = d ? d.written : p.tempo;
    const scale = d ? d.scale : tempoScale(p.tempo);
    // the line's band, then the words' band under it (in a smaller hand)
    const font = touchRows ? TEMPO_FONT_TOUCH : TEMPO_FONT;
    const band = row - (touchRows ? 13 : 11);
    const words = top + band + (row - band) / 2 - 1;
    const y = (bpm: number) => tempoY(bpm, scale, top, band);
    const bar = ticksPerBar(meterAt(p.meter, Math.max(0, from)));
    if (bar * view.pxPerTick >= 14) {
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      for (const b of barsIn(p.meter, Math.max(0, from), to))
        ctx.fillRect(Math.round(view.tickToX(b.tick)), top + 3, 1, row - 7);
    }
    const spans = tempoSpans(tempo, Math.max(to, 1));
    // the line: flat for a step, sloped through a ramp, a jump at each change
    ctx.strokeStyle = '#7fc4a8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    spans.forEach((sp, i) => {
      const x0 = view.tickToX(sp.from);
      const x1 = view.tickToX(sp.to);
      if (i === 0) ctx.moveTo(x0, y(sp.bpm));
      else ctx.lineTo(x0, y(sp.bpm));
      if (sp.ramp) {
        ctx.lineTo(view.tickToX(sp.ramp.end), y(sp.ramp.to));
        ctx.lineTo(x1, y(sp.ramp.to));
      } else ctx.lineTo(x1, y(sp.bpm));
    });
    ctx.stroke();
    ctx.lineWidth = 1;
    // the dots and handles, and under them what each change says (where there's room)
    const lit = d ? d.grip.index : -1;
    // what each change and each time signature says, at its place: a time signature first where both
    // are at one bar, and each cut short where the next begins (so none is lost behind another)
    ctx.font = font;
    const said: { x: number; text: string; color: string }[] = [];
    const marks = [
      ...p.meter.map((m) => ({ tick: m.tick, meter: m as MeterPoint | null, span: null as TempoSpan | null })),
      ...spans.map((sp) => ({ tick: sp.from, meter: null, span: sp })),
    ].sort((a, b) => a.tick - b.tick || (a.meter ? -1 : 1));
    for (const l of marks) {
      const before = said.at(-1);
      let x = view.tickToX(l.tick) + 4;
      if (before && l.tick === marks[marks.indexOf(l) - 1]?.tick)
        x = Math.max(x, before.x + ctx.measureText(before.text).width + 6);
      if (l.meter) {
        // (the pickup's bar is bar 0)
        const m = l.meter;
        said.push({ x, text: `${meterText(m)}${m.tick === 0 && m.pickup ? ' · pickup' : ''}`, color: '#b49ae0' });
        continue;
      }
      const sp = l.span as TempoSpan;
      const mark = sp.point.mm ? `♩ = ${bpmText(sp.bpm)}` : bpmText(sp.bpm);
      said.push({
        x,
        text: sp.ramp
          ? `${rampWords(sp.bpm, sp.ramp.to, sp.point.text)} ${bpmText(sp.bpm)} → ${bpmText(sp.ramp.to)}`
          : `${mark}${sp.point.text ? ` ${sp.point.text}` : ''}`,
        color: sp.index === lit ? '#ffffff' : '#d8dee8',
      });
    }
    said.forEach((l, i) => {
      const room = (said[i + 1]?.x ?? w + 400) - 5 - l.x;
      if (room < 12 || l.x > w || l.x + room < 0) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(l.x, top + band - 1, room, row - band);
      ctx.clip();
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, l.x, words);
      ctx.restore();
    });
    ctx.font = touchRows ? FONT_TOUCH : FONT;
    for (const sp of spans) {
      const x = view.tickToX(sp.from);
      if (x < -20 || x > w + 20) continue;
      const on = sp.index === lit;
      ctx.fillStyle = on ? '#ffffff' : '#7fc4a8';
      ctx.beginPath();
      ctx.arc(x, y(sp.bpm), on ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      // the handle: at a ramp's end, or just right of a step (dragged on, it makes the change gradual)
      const hx = sp.ramp ? view.tickToX(sp.ramp.end) : x + HANDLE_DX;
      const hy = y(sp.ramp ? sp.ramp.to : sp.bpm);
      ctx.strokeStyle = on && d?.grip.kind === 'handle' ? '#ffffff' : '#7fc4a8';
      ctx.beginPath();
      ctx.moveTo(hx - 2.5, hy - 3.5);
      ctx.lineTo(hx + 1.5, hy);
      ctx.lineTo(hx - 2.5, hy + 3.5);
      ctx.stroke();
    }
    // what the change in hand comes to, as it goes
    if (d?.label) {
      ctx.font = touchRows ? FONT_TOUCH : FONT;
      const tw = ctx.measureText(d.label).width + 12;
      const x = Math.max(2, Math.min(w - tw - 2, d.x + 12));
      ctx.fillStyle = '#2a3038';
      roundRect(ctx, x, top + 2, tw, row - 5, 4);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(d.label, x + 6, top + row / 2 - 0.5);
    }
    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(0, top + row - 1, w, 1);
  };

  useFrame(() => {
    const p = store.get().project;
    if (!p) return;
    if (dirty.current) {
      dirty.current = false;
      draw(p);
      // what's being typed stays over its place as the view moves
      const e = editing.current;
      if (e && input.current) {
        input.current.style.transform = `translateX(${entryX(e.tick)}px)`;
      }
    }
    movePlayhead(
      playhead.current,
      Math.round(view.tickToX(Math.max(0, playheadTick()))),
      size.w,
      store.get().recording,
    );
  });

  // ---- edits ----

  const song = () => store.get().project;

  const rename = (marker: string, name: string) => {
    const p = song();
    const text = name.trim();
    const m = p?.markers.find((x) => x.id === marker);
    if (!p || !m || !text || text === m.name) return;
    apply(
      [
        {
          op: 'setProject',
          patch: { markers: p.markers.map((x) => (x === m ? { ...x, name: text.slice(0, 60) } : x)) },
        },
      ],
      'Rename Section',
    );
  };

  const commit = (e: Edit | null) => {
    const p = song();
    if (!e || !p) return;
    if (e.kind === 'section') rename(e.marker, e.text);
    else if (e.kind === 'chord') apply(chordOps(p, e.tick, e.text), e.text.trim() ? 'Chord' : 'Remove Chord');
    else if (e.kind === 'meter') setMeterAt(e.tick, e.text);
    else commitTempo(e);
  };

  /** The song's tempo as these written points, as one step (none when they're what it has). */
  const tempoChange = (written: TempoPoint[], label: string) => {
    const p = song();
    if (!p || JSON.stringify(written) === JSON.stringify(cleanTempo(p.tempo))) return;
    apply(tempoOps(p, written, { recordings: recordingsMove ? 'move' : 'keep' }), label);
  };

  /** A tempo typed, as a number the studio takes (said when it isn't one). */
  const typedBpm = (text: string): number | null => {
    const n = Number(text.trim().replace(',', '.'));
    if (text.trim() && !(n >= BPM_MIN && n <= BPM_MAX)) toast(`A tempo is ${BPM_MIN} to ${BPM_MAX}`, 'error');
    return text.trim() && n >= BPM_MIN && n <= BPM_MAX ? n : null;
  };

  const commitTempo = (e: Extract<Edit, { kind: 'tempo' }>) => {
    const p = song();
    if (!p) return;
    if (e.field === 'text') {
      tempoChange(withTempoAt(p, e.tick, { text: e.text }), e.text.trim() ? 'Tempo Words' : 'Remove Tempo Words');
      return;
    }
    const bpm = typedBpm(e.text);
    if (bpm === null) return;
    if (e.field === 'bpm') {
      tempoChange(withTempoAt(p, e.tick, { bpm }), 'Tempo Change');
      return;
    }
    // a gradual change to it: as far as it went, or two bars (the next change at the latest)
    const written = cleanTempo(p.tempo);
    const i = written.findIndex((x) => x.tick === e.tick);
    const next = written[i + 1];
    const end =
      rampOf(written, i)?.end ?? Math.min(next?.tick ?? Infinity, e.tick + 2 * ticksPerBar(meterAt(p.meter, e.tick)));
    const at = withRampTo(p, e.tick, end);
    tempoChange(withTempoAt({ tempo: at }, e.tick, { ramp: { end, to: bpm } }), 'Gradual Tempo Change');
  };

  /** A time signature typed ("3/4", "7/8 2+2+3"), from a bar line on. */
  const setMeterAt = (tick: number, text: string) => {
    const p = song();
    if (!p || !text.trim()) return;
    try {
      const m = parseMeter(text);
      const meter = withMeterAt(p, tick, m);
      if (JSON.stringify(meter) !== JSON.stringify(p.meter)) apply(meterOps(meter), 'Time Signature');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  /** The field for a time signature from the bar a tick is in. */
  const meterField = (tick: number) => {
    const p = song();
    if (!p) return;
    const at = barStart(p.meter, tick);
    setEdit({ kind: 'meter', tick: at, text: meterText(meterAt(p.meter, at)) });
  };

  /** A change's menu: its tempo, a gradual change, its words and mark, Delete, a time signature from its bar. */
  const tempoMenu = (x: number, y: number, index: number) => {
    const p = song();
    if (!p) return;
    const written = writtenTempo(p.tempo);
    const pt = written[index];
    if (!pt) return;
    const ramp = rampOf(written, index);
    const where = barName(p.meter, pt.tick);
    openMenu(x, y, [
      {
        heading: `${ramp ? `${rampWords(pt.bpm, ramp.to, pt.text)} ${bpmText(pt.bpm)} → ${bpmText(ramp.to)}` : `♩ = ${bpmText(pt.bpm)}`}, ${where}`,
      },
      {
        label: 'Tempo…',
        onSelect: () => setEdit({ kind: 'tempo', field: 'bpm', tick: pt.tick, text: bpmText(pt.bpm) }),
      },
      {
        label: 'Gradual change to…',
        onSelect: () => setEdit({ kind: 'tempo', field: 'to', tick: pt.tick, text: bpmText(ramp?.to ?? pt.bpm) }),
      },
      ...(ramp
        ? [{ label: 'Make it a step', onSelect: () => tempoChange(withRampTo(p, pt.tick, pt.tick), 'Tempo Step') }]
        : []),
      { label: 'Text…', onSelect: () => setEdit({ kind: 'tempo', field: 'text', tick: pt.tick, text: pt.text ?? '' }) },
      {
        label: 'Show metronome mark',
        checked: !!pt.mm,
        onSelect: () => tempoChange(withTempoAt(p, pt.tick, { mm: !pt.mm }), 'Metronome Mark'),
      },
      ...(index > 0
        ? [
            {
              label: 'Delete',
              danger: true,
              onSelect: () => tempoChange(withoutTempoAt(p, pt.tick), 'Delete Tempo Change'),
            },
          ]
        : []),
      'sep',
      { label: 'Time signature from this bar…', onSelect: () => meterField(pt.tick) },
      ...recordingsEntry(),
    ]);
  };

  /** Whether the lane's tempo edits move recordings with the bars (as before) or keep their time. */
  const recordingsEntry = (): MenuEntry[] => [
    {
      label: 'Move recordings with the bars',
      checked: recordingsMove,
      onSelect: () => {
        recordingsMove = !recordingsMove;
      },
    },
  ];

  /** A time signature's menu: change it, or take the change away. */
  const meterMenu = (x: number, y: number, m: MeterPoint) => {
    const p = song();
    if (!p) return;
    openMenu(x, y, [
      { heading: `${meterText(m)} from bar ${tickToBarBeat(p.meter, m.tick).bar}` },
      { label: 'Time signature…', onSelect: () => setEdit({ kind: 'meter', tick: m.tick, text: meterText(m) }) },
      ...(m.tick > 0
        ? [
            {
              label: 'Delete',
              danger: true,
              onSelect: () => apply(meterOps(withoutMeterAt(p, m.tick)), 'Delete Time Signature'),
            },
          ]
        : []),
    ]);
  };

  /** The menu of the lane where there's no change: one here, or a time signature from this bar. */
  const emptyTempoMenu = (x: number, y: number, tick: number) => {
    const p = song();
    if (!p) return;
    const at = beatStart(p.meter, tick);
    openMenu(x, y, [
      { label: 'Tempo change here…', onSelect: () => newTempoAt(at) },
      { label: 'Time signature from this bar…', onSelect: () => meterField(tick) },
      ...recordingsEntry(),
    ]);
  };

  /** A new change's field, at a beat: what's typed (Enter) makes it, at the tempo playing there to begin with. */
  const newTempoAt = (tick: number) => {
    const p = song();
    if (!p) return;
    const playing = [...p.tempo].sort((a, b) => a.tick - b.tick);
    const there = playing.filter((x) => x.tick <= tick).at(-1)?.bpm ?? playing[0]?.bpm ?? 120;
    setEdit({ kind: 'tempo', field: 'bpm', tick, text: bpmText(there) });
  };

  const close = (keep: boolean) => {
    if (keep) commit(editing.current);
    setEdit(null);
  };

  const addSection = (tick: number) => {
    const id = addSectionAt(tick);
    if (id) startRename(id);
  };

  const arrange = (edit: 'move' | 'copy' | 'delete', s: Section, at: number | undefined, label: string) => {
    if (!s.whole) return;
    apply([{ op: 'arrange', edit, from: s.from, to: s.to, ...(at !== undefined ? { at } : {}) }], label);
  };

  const sectionMenu = (x: number, y: number, s: Section, tick: number) => {
    const p = song();
    if (!p) return;
    const list = sections(p);
    const i = list.findIndex((q) => q.id === s.id);
    const before = list[i - 1];
    const after = list[i + 1];
    const name = s.name || 'this section';
    const here = barStart(p.meter, tick);
    // first, the song's sections to go to, in their order (this one checked): the menu is how to hop to
    // one that's off the screen, which is most of them on a phone
    const entries: MenuEntry[] = [];
    if (list.length > 1) {
      entries.push({ heading: 'Go to' });
      for (const q of list)
        entries.push({
          label: q.name || 'Before the first marker',
          hint: `bar ${tickToBarBeat(p.meter, q.from).bar}`,
          color: sectionColor(list, q),
          checked: q.id === s.id,
          // (a long song's list opens scrolled to where the press was)
          ...(q.id === s.id ? { focus: true } : {}),
          onSelect: () => locate(q.from),
        });
      entries.push('sep');
    }
    entries.push({ heading: s.name || 'Before the first marker' });
    if (s.marker) entries.push({ label: 'Rename', onSelect: () => startRename((s.marker as Marker).id) });
    else entries.push({ label: 'Name this section', onSelect: () => addSection(0) });
    if (here > s.from && here < s.to) entries.push({ label: 'Split here', onSelect: () => addSection(here) });
    entries.push({ label: 'Cycle this section', onSelect: () => setCycle(s.from, s.to) });
    if (s.whole) {
      entries.push('sep');
      entries.push({ label: 'Repeat', onSelect: () => arrange('copy', s, s.to, `Repeat ${name}`) });
      if (before?.whole)
        entries.push({ label: 'Move earlier', onSelect: () => arrange('move', s, before.from, `Move ${name}`) });
      if (after?.whole)
        entries.push({ label: 'Move later', onSelect: () => arrange('move', s, after.to, `Move ${name}`) });
      entries.push('sep');
      entries.push({
        label: 'Delete the section and its bars',
        onSelect: () => arrange('delete', s, undefined, `Delete ${name}`),
      });
    } else if (s.marker) {
      const m = s.marker;
      entries.push({
        label: 'Move the marker to the bar line',
        onSelect: () =>
          apply(
            [
              {
                op: 'setProject',
                patch: { markers: p.markers.map((x) => (x === m ? { ...x, tick: barStart(p.meter, m.tick) } : x)) },
              },
            ],
            'Move Marker',
          ),
      });
    }
    if (s.marker && s.from > 0) {
      const m = s.marker;
      entries.push({
        label: 'Remove the marker (its bars stay)',
        onSelect: () =>
          apply([{ op: 'setProject', patch: { markers: p.markers.filter((x) => x !== m) } }], 'Remove Marker'),
      });
    }
    openMenu(x, y, entries);
  };

  const chordMenu = (x: number, y: number, c: ChordMark) => {
    openMenu(x, y, [
      { heading: c.symbol },
      { label: 'Change', onSelect: () => setEdit({ kind: 'chord', tick: c.tick, text: c.symbol }) },
      {
        label: 'Remove',
        onSelect: () => {
          const p = song();
          if (p) apply(chordOps(p, c.tick, ''), 'Remove Chord');
        },
      },
    ]);
  };

  // ---- the pointer ----

  /** What's under a point of the lanes. */
  const hit = (clientX: number, clientY: number, touch: boolean) => {
    const rect = (box.current as HTMLElement).getBoundingClientRect();
    const p = song();
    const x = clientX - rect.left;
    const tick = Math.max(0, view.xToTick(x));
    const lane = laneAt(rows, clientY - rect.top);
    if (!p || !lane) return null;
    const none = { section: null, edge: null, chord: null, grip: null, meter: null };
    if (lane === 'arrangement') {
      const list = sections(p);
      const edge = touch ? null : edgeAt(list, tick, EDGE / view.pxPerTick);
      return { ...none, lane, tick, section: sectionAt(list, tick), edge };
    }
    if (lane === 'tempo') {
      // a change's point or handle; else a time signature's label (from its bar line, as far as its words go)
      const grip = tempoGrip(tempoSpans(p.tempo, tick + 1), x, (t) => view.tickToX(t), touch ? 16 : 6);
      const meter = grip
        ? null
        : ([...p.meter].reverse().find((m) => x >= view.tickToX(m.tick) && x <= view.tickToX(m.tick) + 44) ?? null);
      return { ...none, lane, tick, grip, meter };
    }
    return { ...none, lane, tick, chord: chordAt(p.chords, tick, view.pxPerTick) };
  };

  /** A change of tempo in hand, moved: its tempo up and down, its place (or its ramp's end) sideways. */
  const tempoTo = (d: TempoDrag, ev: PointerEvent, p: Project, tick: number) => {
    const dx = ev.clientX - d.x0;
    const dy = ev.clientY - d.y0;
    d.x = ev.clientX - (box.current as HTMLElement).getBoundingClientRect().left;
    if (!d.axis) {
      if (Math.hypot(dx, dy) < 3) return;
      d.axis = Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
    }
    const base = { tempo: d.base };
    const pt = d.base[d.grip.index] as TempoPoint;
    const ramp = rampOf(d.base, d.grip.index);
    const snap = ev.shiftKey ? 'bar' : 'beat';
    if (d.axis === 'y') {
      // (as the control bar's tempo drags: half a bpm a pixel, Alt finer)
      const step = ev.altKey ? 0.05 : 0.5;
      const target = d.grip.kind === 'handle' && ramp;
      const was = target ? ramp.to : pt.bpm;
      const bpm = Math.round(Math.max(BPM_MIN, Math.min(BPM_MAX, was - dy * step)) * 100) / 100;
      d.written = target
        ? withTempoAt(base, pt.tick, { ramp: { end: ramp.end, to: bpm } })
        : withTempoAt(base, pt.tick, { bpm });
      d.label = target ? `${rampWords(pt.bpm, bpm, pt.text)} to ${bpmText(bpm)}` : `${bpmText(bpm)} bpm`;
    } else if (d.grip.kind === 'point') {
      // (the song's first tempo stays at its start)
      if (pt.tick === 0) return;
      const at = Math.max(1, snapTick(p.meter, tick, snap));
      d.written = withTempoMoved(base, pt.tick, at);
      d.label = barName(p.meter, at);
    } else {
      const end = snapTick(p.meter, tick, snap);
      d.written = withRampTo(base, pt.tick, end);
      const i = d.written.findIndex((x) => x.tick === pt.tick);
      const made = rampOf(d.written, i);
      const now = d.written[i] as TempoPoint;
      d.label = made
        ? `${rampWords(now.bpm, made.to, now.text)} to ${bpmText(made.to)} over ${spanText(p.meter, now.tick, made.end)}`
        : `a step to ${bpmText(now.bpm)}`;
    }
  };

  const dragTo = (ev: PointerEvent) => {
    const d = drag.current;
    const p = song();
    if (!d || !p) return;
    const rect = (box.current as HTMLElement).getBoundingClientRect();
    const tick = Math.max(0, view.xToTick(ev.clientX - rect.left));
    if (d.kind === 'tempo') {
      tempoTo(d, ev, p, tick);
      dirty.current = true;
      return;
    }
    if (d.kind === 'section') {
      d.tick = tick;
      d.copy = ev.altKey;
      // a copy may land where the section already is (right after itself is a repeat)
      d.place = dropPlace(sections(p), d.section, tick - d.grab + (d.section.to - d.section.from) / 2);
      if (d.copy && d.place === null)
        d.place = tick < (d.section.from + d.section.to) / 2 ? d.section.from : d.section.to;
    } else if (d.kind === 'edge') d.at = edgePlace(sections(p), d.section, p.meter, tick);
    else d.at = beatStart(p.meter, tick);
    dirty.current = true;
  };

  const drop = () => {
    const d = drag.current;
    drag.current = null;
    dirty.current = true;
    const p = song();
    if (!d || !p) return;
    if (d.kind === 'tempo') {
      if (!d.axis) return;
      const pt = d.base[d.grip.index] as TempoPoint;
      tempoChange(
        d.written,
        d.axis === 'y'
          ? 'Tempo Change'
          : d.grip.kind === 'handle'
            ? rampOf(
                d.written,
                d.written.findIndex((x) => x.tick === pt.tick),
              )
              ? 'Gradual Tempo Change'
              : 'Tempo Step'
            : 'Move Tempo Change',
      );
      return;
    }
    if (d.kind === 'section') {
      if (d.place === null) return;
      const name = d.section.name || 'the section';
      arrange(d.copy ? 'copy' : 'move', d.section, d.place, `${d.copy ? 'Copy' : 'Move'} ${name}`);
    } else if (d.kind === 'edge') {
      const m = d.section.marker;
      if (!m || d.at === m.tick) return;
      apply(
        [{ op: 'setProject', patch: { markers: p.markers.map((x) => (x.id === m.id ? { ...x, tick: d.at } : x)) } }],
        'Move Marker',
      );
    } else apply(moveChordOps(p, d.chord.tick, d.at), 'Move Chord');
  };

  const onDown = (e: ReactPointerEvent) => {
    if (e.button === 1 || !song()) return;
    if (editing.current) close(true);
    const touch = e.pointerType === 'touch';
    const at = hit(e.clientX, e.clientY, touch);
    if (!at) return;
    if (isMenuPress(e)) {
      e.preventDefault();
      if (at.section) sectionMenu(e.clientX, e.clientY, at.section, at.tick);
      else if (at.chord) chordMenu(e.clientX, e.clientY, at.chord);
      else if (at.lane === 'tempo') heldMenu(e.clientX, e.clientY, at);
      return;
    }
    const el = e.currentTarget as HTMLElement;
    const id = e.pointerId;
    try {
      el.setPointerCapture(id);
    } catch {
      // the pointer may already be gone
    }
    const x0 = e.clientX;
    const y0 = e.clientY;
    let last: PointerEvent = e.nativeEvent;
    // (`menu`: a finger held on what can't be dragged, its menu up)
    let mode: 'wait' | 'drag' | 'pan' | 'menu' = 'wait';
    /** Where a finger held still, until it drags on from there. */
    let held: { x: number; y: number } | null = null;
    const pan = touch ? new TouchPan(view, 'x', () => 0, e.nativeEvent) : null;
    // what a drag of this would move: a marker's line, a whole section, a chord
    const begin = (): boolean => {
      if (at.edge) drag.current = { kind: 'edge', section: at.edge, at: at.edge.from };
      else if (at.section?.whole)
        drag.current = {
          kind: 'section',
          section: at.section,
          grab: at.tick - at.section.from,
          tick: at.tick,
          place: null,
          copy: false,
        };
      else if (at.chord) drag.current = { kind: 'chord', chord: at.chord, at: at.chord.tick };
      else if (at.grip) {
        const p = song();
        if (!p) return false;
        const base = cleanTempo(p.tempo);
        drag.current = {
          kind: 'tempo',
          grip: at.grip,
          base,
          written: base,
          axis: null,
          x0: last.clientX,
          y0: last.clientY,
          scale: tempoScale(p.tempo),
          label: '',
          x: last.clientX - (box.current as HTMLElement).getBoundingClientRect().left,
        };
      } else return false;
      mode = 'drag';
      dragTo(last);
      return true;
    };
    // a finger held still: the menu of what's under it, and what it holds lifts, to be dragged on from
    // there (which puts the menu away)
    const timer = touch
      ? window.setTimeout(() => {
          if (mode !== 'wait' || (!at.section && !at.chord && at.lane !== 'tempo')) return;
          held = { x: last.clientX, y: last.clientY };
          if (!begin()) mode = 'menu';
          navigator.vibrate?.(10);
          if (at.section) sectionMenu(held.x, held.y, at.section, at.tick);
          else if (at.chord) chordMenu(held.x, held.y, at.chord);
          else heldMenu(held.x, held.y, at);
        }, LONG_PRESS_MS)
      : 0;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      last = ev;
      const far = Math.hypot(ev.clientX - x0, ev.clientY - y0);
      if (mode === 'wait') {
        if (touch && far > FINGER_SLOP) {
          window.clearTimeout(timer);
          mode = 'pan';
        } else if (!touch && far > 3 && !begin()) mode = 'pan';
      }
      if (mode === 'pan') pan?.move(ev);
      else if (mode === 'drag') {
        if (held) {
          if (Math.hypot(ev.clientX - held.x, ev.clientY - held.y) < FINGER_SLOP) return;
          held = null;
          closeMenu();
          // (a change of tempo lifted by the hold goes from where the finger is now)
          const d = drag.current;
          if (d?.kind === 'tempo') {
            d.x0 = ev.clientX;
            d.y0 = ev.clientY;
          }
        }
        dragTo(ev);
      }
    };
    const done = () => {
      window.clearTimeout(timer);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      done();
      if (mode === 'drag') {
        // (held and let go where it was: its menu is up, and nothing moves)
        if (held) cancel();
        else drop();
      } else if (mode === 'pan') pan?.end(ev.timeStamp);
      else if (mode === 'wait') tap(at, ev, touch);
    };
    const cancel = () => {
      done();
      drag.current = null;
      dirty.current = true;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
  };

  /** The Tempo lane's menu where a press was: a change's, a time signature's, or the lane's own. */
  const heldMenu = (x: number, y: number, at: NonNullable<ReturnType<typeof hit>>) => {
    if (at.grip) tempoMenu(x, y, at.grip.index);
    else if (at.meter) meterMenu(x, y, at.meter);
    else emptyTempoMenu(x, y, at.tick);
  };

  const tap = (at: NonNullable<ReturnType<typeof hit>>, ev: PointerEvent, touch: boolean) => {
    const p = song();
    if (!p) return;
    if (at.lane === 'tempo') {
      // a finger: a tap on a change types its tempo, on a time signature types another, elsewhere
      // writes a change at that beat; a mouse does the same with a double click, and a click on a
      // change goes to it
      const again = ev.timeStamp - lastClick.current.at < 400 && Math.abs(ev.clientX - lastClick.current.x) < 6;
      lastClick.current = { at: again ? 0 : ev.timeStamp, x: ev.clientX };
      const pt = at.grip ? writtenTempo(p.tempo)[at.grip.index] : undefined;
      if (!touch && !again) {
        if (pt) locate(pt.tick);
        return;
      }
      if (pt) setEdit({ kind: 'tempo', field: 'bpm', tick: pt.tick, text: bpmText(pt.bpm) });
      else if (at.meter) setEdit({ kind: 'meter', tick: at.meter.tick, text: meterText(at.meter) });
      else newTempoAt(beatStart(p.meter, at.tick));
      return;
    }
    if (at.lane === 'chords') {
      if (at.chord) setEdit({ kind: 'chord', tick: at.chord.tick, text: at.chord.symbol });
      else setEdit({ kind: 'chord', tick: beatStart(p.meter, at.tick), text: '' });
      return;
    }
    if (touch) {
      // a finger: a tap on a section goes to it (held, it's the section's menu, and a drag from there
      // moves it); on a song with none, the first
      if (at.section) locate(at.section.from);
      else addSection(at.tick);
      return;
    }
    // a mouse: a click on a section goes to it (on a marker's line, to the line); a double click
    // names it, or starts one where there's none
    const again = ev.timeStamp - lastClick.current.at < 400 && Math.abs(ev.clientX - lastClick.current.x) < 6;
    lastClick.current = { at: again ? 0 : ev.timeStamp, x: ev.clientX };
    if (!again) {
      const to = at.edge ?? at.section;
      if (to) locate(to.from);
      return;
    }
    if (at.section?.marker) startRename(at.section.marker.id);
    else addSection(at.section ? 0 : at.tick);
  };

  /** A mouse over the lanes: what a press there would take hold of. */
  const onHover = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse' || e.buttons || drag.current) return;
    const at = hit(e.clientX, e.clientY, false);
    (e.currentTarget as HTMLElement).style.cursor = !at
      ? ''
      : at.edge
        ? 'col-resize'
        : at.lane === 'chords'
          ? 'text'
          : at.grip
            ? at.grip.kind === 'handle'
              ? 'ew-resize'
              : 'move'
            : at.section?.whole
              ? 'grab'
              : '';
  };

  const editTop = edit ? laneTop(rows, laneOf(edit)) : 0;
  const field = edit ? FIELDS[edit.kind === 'tempo' ? edit.field : edit.kind] : null;
  return (
    <div
      className="song-lanes"
      ref={box}
      style={{ height: lanesHeight(rows) }}
      onPointerDown={onDown}
      onPointerMove={onHover}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvas} />
      <div ref={playhead} className="playhead" />
      {edit && (
        <input
          ref={input}
          className="input lane-entry"
          // (in its place from the first paint: the tap that opened it gives it the keyboard only if it's under it)
          style={{ top: editTop + 1, height: rows.row - 3, transform: `translateX(${entryX(edit.tick)}px)` }}
          value={edit.text}
          maxLength={field?.max}
          placeholder={field?.placeholder}
          aria-label={field?.label}
          inputMode={field?.numeric ? 'decimal' : undefined}
          // biome-ignore lint/a11y/noAutofocus: it opens because it was asked for, to be typed in
          autoFocus
          spellCheck={false}
          autoCapitalize={edit.kind === 'section' || (edit.kind === 'tempo' && edit.field === 'text') ? 'words' : 'off'}
          autoCorrect="off"
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => setEdit({ ...edit, text: e.currentTarget.value })}
          onBlur={() => close(true)}
          onKeyDown={(e) => {
            // (the studio's own keys stay out of what's being typed)
            e.stopPropagation();
            if (e.key === 'Escape') close(false);
            else if (e.key === 'Enter') close(true);
            else if (e.key === 'Tab' && edit.kind === 'chord') {
              // on to the next bar (Shift: the one before), what was typed kept
              e.preventDefault();
              const p = song();
              if (!p) return;
              commit(edit);
              const bar = ticksPerBar(meterAt(p.meter, edit.tick));
              const next = Math.max(0, barStart(p.meter, edit.tick) + (e.shiftKey ? -bar : bar));
              const there = (song() ?? p).chords.find((c) => c.tick === next);
              setEdit({ kind: 'chord', tick: next, text: there?.symbol ?? '' });
              view.reveal(next, size.w);
            }
          }}
        />
      )}
    </div>
  );
}
