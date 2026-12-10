/**
 * The Audio Editor (Logic's Audio Track editor): one audio region large, with the rest of its
 * recording faded around it. Drag its edges to trim, Alt-drag the end to time-stretch, drag the
 * corner squares for fades; gain, fades and stretch can be typed in the bar.
 */
import {
  type AudioClip,
  type ParamDef,
  type Project,
  type Region,
  secondsToTick,
  type Track,
  ticksPerBar,
  ticksPerBeat,
  tickToBarBeat,
  tickToSeconds,
} from '@holo/session';
import { Upload, ZoomIn, ZoomOut } from 'lucide-react';
import { memo, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  apply,
  beginGesture,
  endGesture,
  gestureChange,
  locate,
  normalizeRegion,
  secondsBetween,
} from '../app/actions.ts';
import { isPhone, useLayout } from '../app/layout.ts';
import { store, useApp } from '../app/store.ts';
import { NumberBox } from './NumberBox.tsx';

export { NumberBox };

import { engine } from '../audio/engine.ts';
import { audioFiles } from '../audio/files.ts';
import { Knob } from './controls.tsx';
import { alpha, movePlayhead, prepare, useFrame, useSize } from './frame.ts';
import { capture, edgeScroll, type Gesture, Pinch, screenDpr, useWheel } from './gesture.ts';
import { chooseAudioFiles, inputLabel } from './Tracks.tsx';
import { UndoRedo } from './UndoRedo.tsx';
import { gridStep, Viewport, WHEEL_ZOOM, ZOOM } from './view.ts';
import { drawClipWave, drawFades, fadeTo, fileSpan, setStretch, trimEnd, trimStart } from './wave.ts';

export const audioView = new Viewport(120);

const GAIN: ParamDef = { id: 'gain', name: 'Gain', min: -24, max: 24, default: 0, step: 0.1, unit: 'dB' };
/** How close to an edge or a fade square grabs it, with a mouse and with a finger. */
const HANDLE = 9;
const HANDLE_TOUCH = 18;

type Grab = 'start' | 'end' | 'fadeIn' | 'fadeOut';

/** The audio region the editor shows: the selected one on this track, else the one at the playhead, else the first. */
function shownRegion(track: Track | null, selected: string[]): Region | null {
  if (track?.kind !== 'audio') return null;
  const audio = track.regions.filter((r) => r.audio);
  const chosen = audio.find((r) => selected.includes(r.id));
  if (chosen) return chosen;
  const at = engine.positionTick();
  return audio.find((r) => at >= r.start && at < r.start + r.length) ?? audio[0] ?? null;
}

export function useAudioRegion(): { project: Project | null; track: Track | null; region: Region | null } {
  const project = useApp((s) => s.project);
  const trackId = useApp((s) => s.selectedTrack);
  const selected = useApp((s) => s.selectedRegions);
  const track = project?.tracks.find((t) => t.id === trackId) ?? null;
  return { project, track, region: shownRegion(track, selected) };
}

export const AudioEditor = memo(function AudioEditor() {
  const { project, track, region } = useAudioRegion();
  const box = useRef<HTMLDivElement>(null);
  const rulerBox = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rulerCanvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const rulerSize = useSize(rulerBox);
  const dirty = useRef(true);
  const boxRect = useRef<DOMRect | null>(null);
  const lastCursor = useRef('');
  const preview = useRef<{ start: number; length: number; audio: AudioClip } | null>(null);
  const [, bump] = useState(0);
  const gesture = useRef<Gesture | null>(null);
  const pinch = useRef(new Pinch());
  const playhead = useRef<HTMLDivElement>(null);
  const lastDpr = useRef(screenDpr());
  const hasAudio = !!project && !!track && !!region?.audio;

  const getBoxRect = (): DOMRect | null => {
    if (!boxRect.current && box.current) {
      boxRect.current = box.current.getBoundingClientRect();
    }
    return boxRect.current;
  };

  // Everything the picture reads: a change to any of it redraws. Of the song that is its tempo,
  // meter and recordings, and the track's color, not the song itself: every fader, knob and mute
  // anywhere is a new song, and none of them is drawn here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is what drawing reads, not what the effect touches
  useEffect(() => {
    dirty.current = true;
  }, [project?.id, project?.tempo, project?.meter, project?.files, track?.color, region, size, rulerSize]);

  // keep the cached box rect fresh across resizes and mounts
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when box layout shifts
  useLayoutEffect(() => {
    boxRect.current = box.current?.getBoundingClientRect() ?? null;
  }, [size, rulerSize, hasAudio]);

  useLayoutEffect(() => {
    if (!hasAudio) lastCursor.current = '';
  }, [hasAudio]);

  useEffect(() => {
    const invalidate = () => {
      boxRect.current = null;
    };
    window.addEventListener('resize', invalidate, { passive: true });
    return () => window.removeEventListener('resize', invalidate);
  }, []);

  useEffect(() => audioView.subscribe(() => (dirty.current = true)), []);
  useEffect(() => audioFiles.subscribe(() => (dirty.current = true)), []);
  useEffect(() => () => gesture.current?.abort(), []);

  // a region opens: the whole recording in view
  // biome-ignore lint/correctness/useExhaustiveDependencies: refits when the region changes, not on every edit
  useLayoutEffect(() => {
    if (!project || !region?.audio || !size.w) return;
    const [a, b] = fileSpan(project, region, region.audio);
    const from = Math.min(a, region.start);
    const to = Math.max(Number.isFinite(b) ? b : region.start + region.length, region.start + region.length);
    const span = Math.max(240, to - from);
    audioView.zoom = Math.max(ZOOM.audio[0], Math.min(ZOOM.audio[1], ((size.w * 0.9) / span) * 960));
    audioView.x = Math.max(0, from - (size.w * 0.05) / audioView.pxPerTick);
    audioView.emit();
  }, [region?.id, size.w > 0]);

  useFrame(() => {
    const p = store.get().project;
    if (!p) return;
    // a drag resting at an edge scrolls the view under it (uses cached rect — zero reflow per frame)
    const g = gesture.current;
    if (g?.edgeScroll) {
      const rect = getBoxRect();
      if (rect) {
        const { dx } = edgeScroll(g.last, rect, 'x');
        if (dx) {
          audioView.scrollBy(dx, 0);
          g.replay();
        }
      }
    }
    const dpr = screenDpr();
    if (dpr !== lastDpr.current) {
      lastDpr.current = dpr;
      dirty.current = true;
    }
    if (dirty.current) {
      dirty.current = false;
      const ctx = prepare(canvas.current, size.w, size.h, true);
      if (ctx) draw(ctx, p, track, region, preview.current, size.w, size.h);
      const rctx = prepare(rulerCanvas.current, rulerSize.w, rulerSize.h, true);
      if (rctx) drawRuler(rctx, p, rulerSize.w, rulerSize.h);
    }
    // the playhead is an element of its own, moved only when it has gone a pixel
    movePlayhead(
      playhead.current,
      Math.round(audioView.tickToX(Math.max(0, engine.positionTick()))),
      size.w,
      store.get().recording,
    );
  });

  const onWheel = (e: WheelEvent, dx: number, dy: number) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) audioView.zoomAt(Math.exp(-dy * WHEEL_ZOOM), e.clientX - rect.left, ...ZOOM.audio);
    else audioView.scrollBy(dx || dy, 0);
  };
  useWheel(box, onWheel);
  useWheel(rulerBox, onWheel);

  if (!project || !track) return <div className="audio-ed empty">Select a track.</div>;
  if (!region?.audio) {
    return (
      <div className="audio-ed empty">
        <div className="vstack" style={{ alignItems: 'center', gap: 10 }}>
          <span>
            {track.name} has no recordings yet. Arm it (R) and record from {inputLabel(track)}, or bring in a file.
          </span>
          <button type="button" className="btn" onClick={() => chooseAudioFiles()}>
            <Upload /> Import audio file…
          </button>
        </div>
      </div>
    );
  }
  const clip = region.audio;
  const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
  const snapTo = (tick: number, free: boolean) => {
    if (free) return Math.round(tick);
    const step = gridStep(audioView.pxPerTick, 14, ticksPerBeat(m), ticksPerBar(m));
    return Math.round(tick / step) * step;
  };

  const grabAt = (x: number, y: number, touch = false): Grab | null => {
    const shown = preview.current ?? { start: region.start, length: region.length, audio: clip };
    const x0 = audioView.tickToX(shown.start);
    const x1 = audioView.tickToX(shown.start + shown.length);
    const s0 = tickToSeconds(project.tempo, shown.start);
    const total = secondsBetween(project, shown.start, shown.start + shown.length);
    const fx = (sec: number) => audioView.tickToX(secondsToTick(project.tempo, s0 + sec));
    const handle = touch ? HANDLE_TOUCH : HANDLE;
    if (y < (touch ? 36 : 22)) {
      if (Math.abs(x - fx(shown.audio.fadeIn)) < handle + 2 && x < (x0 + x1) / 2) return 'fadeIn';
      if (Math.abs(x - fx(total - shown.audio.fadeOut)) < handle + 2 && x > (x0 + x1) / 2) return 'fadeOut';
    }
    if (Math.abs(x - x0) < handle) return 'start';
    if (Math.abs(x - x1) < handle) return 'end';
    return null;
  };

  const commit = (next: { start: number; length: number; audio: AudioClip }, label: string) => {
    if (next.start === region.start && next.length === region.length && next.audio === clip) return;
    apply(
      [
        {
          op: 'updateRegion',
          track: track.id,
          region: region.id,
          patch: { start: next.start, length: next.length, audio: next.audio },
        },
      ],
      label,
    );
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    boxRect.current = rect;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    store.set({ selectedRegions: [region.id] });
    const grab = grabAt(x, y, e.pointerType === 'touch');
    let lx = e.clientX;
    let label = '';
    gesture.current?.abort();
    gesture.current = capture(e, {
      edgeScroll: grab ? 'x' : undefined,
      onMove: (ev) => {
        const tick = audioView.xToTick(ev.clientX - rect.left);
        const free = ev.ctrlKey || ev.metaKey;
        if (grab === 'start') {
          preview.current = trimStart(project, region, clip, snapTo(tick, free));
          label = 'Trim Region';
        } else if (grab === 'end') {
          const stretch = ev.altKey;
          const r = trimEnd(project, region, clip, snapTo(tick, free) - region.start, stretch);
          preview.current = { start: region.start, ...r };
          label = stretch ? 'Time Stretch' : 'Trim Region';
        } else if (grab) {
          preview.current = {
            start: region.start,
            length: region.length,
            audio: fadeTo(project, region, clip, grab, tick),
          };
          label = 'Fade';
        } else {
          // empty space: drag to scroll
          audioView.scrollBy(lx - ev.clientX, 0);
          lx = ev.clientX;
        }
        dirty.current = true;
      },
      onUp: (ev, g) => {
        gesture.current = null;
        const next = preview.current;
        preview.current = null;
        dirty.current = true;
        if (next) commit(next, label);
        else if (!grab && !g.moved) locate(snapTo(audioView.xToTick(ev.clientX - rect.left), true));
        bump((n) => n + 1);
      },
      onAbort: () => {
        gesture.current = null;
        preview.current = null;
        dirty.current = true;
      },
    });
  };

  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const z = pinch.current.move(e);
    if (z) {
      const rect = getBoxRect();
      if (rect) audioView.zoomAt(z.factor, z.x - rect.left, ...ZOOM.audio);
      return;
    }
    if (e.pointerType !== 'mouse' || e.buttons || gesture.current) return;
    const rect = getBoxRect();
    if (!rect) return;
    const grab = grabAt(e.clientX - rect.left, e.clientY - rect.top);
    const next =
      grab === 'start' || grab === 'end'
        ? e.altKey && grab === 'end'
          ? 'col-resize'
          : 'ew-resize'
        : grab
          ? 'crosshair'
          : 'grab';
    if (next !== lastCursor.current) {
      lastCursor.current = next;
      e.currentTarget.style.cursor = next;
    }
  };

  return (
    <div className="audio-ed">
      <div
        className="cell ruler-cell"
        ref={rulerBox}
        title="Click or drag to move the playhead"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const playheadAt = (px: number) => locate(snapTo(audioView.xToTick(px), false));
          playheadAt(e.clientX - rect.left);
          gesture.current?.abort();
          gesture.current = capture(e, {
            threshold: 0,
            onMove: (ev) => playheadAt(ev.clientX - rect.left),
            onUp: () => {
              gesture.current = null;
            },
            onAbort: () => {
              gesture.current = null;
            },
          });
        }}
      >
        <canvas ref={rulerCanvas} />
      </div>
      <div
        className="cell"
        ref={box}
        onPointerEnter={(e) => {
          boxRect.current = e.currentTarget.getBoundingClientRect();
        }}
        onPointerDown={(e) => {
          // a second finger turns whatever the first was doing into a pinch
          if (pinch.current.down(e)) {
            boxRect.current = e.currentTarget.getBoundingClientRect();
            gesture.current?.abort();
            return;
          }
          if (pinch.current.active) return;
          onDown(e);
        }}
        onPointerMove={onMove}
        onPointerUp={(e) => pinch.current.up(e)}
        onPointerCancel={(e) => pinch.current.up(e)}
      >
        <canvas ref={canvas} />
        <div ref={playhead} className="playhead" />
      </div>
    </div>
  );
});

function draw(
  ctx: CanvasRenderingContext2D,
  project: Project,
  track: Track | null,
  region: Region | null,
  preview: { start: number; length: number; audio: AudioClip } | null,
  w: number,
  h: number,
): void {
  const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
  const beat = ticksPerBeat(m);
  const bar = ticksPerBar(m);
  ctx.fillStyle = '#101216';
  ctx.fillRect(0, 0, w, h);
  const step = gridStep(audioView.pxPerTick, 14, beat, bar);
  for (let t = Math.floor(audioView.x / step) * step; t < audioView.xToTick(w); t += step) {
    const x = Math.round(audioView.tickToX(t)) + 0.5;
    ctx.fillStyle = t % bar === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.03)';
    ctx.fillRect(x, 0, 1, h);
  }
  const clip0 = region?.audio;
  if (!region || !clip0 || !track) return;
  const shown = preview ?? { start: region.start, length: region.length, audio: clip0 };
  const r = { start: shown.start, length: shown.length };
  const clip = shown.audio;
  const color = track.color;
  const top = 6;
  const height = h - 12;
  // dB guides: -6 and -12 below full scale
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (const db of [-6, -12]) {
    const a = 10 ** (db / 20) * (height / 2 - 2);
    ctx.fillRect(0, top + height / 2 - a, w, 1);
    ctx.fillRect(0, top + height / 2 + a, w, 1);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(0, Math.round(top + height / 2), w, 1);
  // the whole recording, faded, so a trim shows what it hid
  const [fa, fb] = fileSpan(project, r, clip);
  const style = { y: top, h: height, canvasWidth: w };
  drawClipWave(ctx, project, r, clip, audioView, {
    ...style,
    from: fa,
    to: Number.isFinite(fb) ? fb : r.start + r.length,
    color: 'rgba(160,170,184,0.28)',
    shaped: false,
  });
  // the region itself
  const x0 = audioView.tickToX(r.start);
  const x1 = audioView.tickToX(r.start + r.length);
  ctx.fillStyle = alpha(color, 0.14);
  ctx.fillRect(x0, 0, x1 - x0, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, 0, x1 - x0, h);
  ctx.clip();
  ctx.fillStyle = '#101216';
  ctx.globalAlpha = 0.6;
  ctx.fillRect(x0, top, x1 - x0, height);
  ctx.globalAlpha = 1;
  ctx.fillStyle = alpha(color, 0.14);
  ctx.fillRect(x0, 0, x1 - x0, h);
  const loaded = drawClipWave(ctx, project, r, clip, audioView, {
    ...style,
    from: r.start,
    to: r.start + r.length,
    color: '#f2f5f8',
    shaped: true,
  });
  drawFades(ctx, project, r, clip, audioView, top, height);
  ctx.restore();
  if (!loaded) {
    ctx.fillStyle = '#7d8796';
    ctx.font = '600 12px Inter Variable, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('Loading the recording…', Math.max(12, x0 + 12), h / 2);
  }
  // edges and fade handles
  ctx.fillStyle = color;
  ctx.fillRect(x0 - 1, 0, 2, h);
  ctx.fillRect(x1 - 1, 0, 2, h);
  ctx.fillRect(x0, h / 2 - 14, 5, 28);
  ctx.fillRect(x1 - 5, h / 2 - 14, 5, 28);
  const s0 = tickToSeconds(project.tempo, r.start);
  const total = secondsBetween(project, r.start, r.start + r.length);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#0b0d10';
  for (const sec of [clip.fadeIn, total - clip.fadeOut]) {
    const x = audioView.tickToX(secondsToTick(project.tempo, s0 + sec));
    ctx.fillRect(x - 4, 2, 8, 8);
    ctx.strokeRect(x - 4 + 0.5, 2.5, 7, 7);
  }
  ctx.fillStyle = 'rgba(242,245,248,0.85)';
  ctx.font = '600 11px Inter Variable, system-ui, sans-serif';
  ctx.textBaseline = 'top';
  const facts = [
    region.name || 'Audio',
    clip.gain ? `${clip.gain > 0 ? '+' : ''}${clip.gain.toFixed(1)} dB` : '',
    clip.stretch !== 1 ? `${Math.round(clip.stretch * 1000) / 10}%` : '',
  ].filter(Boolean);
  ctx.fillText(facts.join('  ·  '), Math.max(8, x0 + 10), 14);
}

function drawRuler(ctx: CanvasRenderingContext2D, project: Project, w: number, h: number): void {
  const m = project.meter[0] ?? { tick: 0, num: 4, den: 4 };
  const beat = ticksPerBeat(m);
  const bar = ticksPerBar(m);
  ctx.fillStyle = '#1b1e23';
  ctx.fillRect(0, 0, w, h);
  ctx.font = '600 10.5px Inter Variable, system-ui, sans-serif';
  const step = gridStep(audioView.pxPerTick, 7, beat, bar);
  const labels = Math.max(beat, gridStep(audioView.pxPerTick, 40, beat, bar));
  for (let t = Math.floor(audioView.x / step) * step; t < audioView.xToTick(w); t += step) {
    const x = Math.round(audioView.tickToX(t)) + 0.5;
    const isBar = t % bar === 0;
    ctx.fillStyle = isBar ? '#7d8796' : '#454c57';
    ctx.fillRect(x, isBar ? h - 11 : h - 5, 1, isBar ? 11 : 5);
    if (t % labels === 0) {
      const bb = tickToBarBeat(project.meter, t);
      ctx.fillStyle = isBar ? '#c3cad4' : '#7d8796';
      ctx.fillText(isBar ? String(bb.bar) : `${bb.bar}.${bb.beat}`, x + 3, h - 4);
    }
  }
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(0, h - 1, w, 1);
}

export const AudioEditorBar = memo(function AudioEditorBar() {
  const { project, track, region } = useAudioRegion();
  const layout = useLayout();
  const phone = isPhone(layout);
  const clip = region?.audio;
  const update = (audio: AudioClip, label: string, patch: Partial<Region> = {}) => {
    if (!track || !region) return;
    apply([{ op: 'updateRegion', track: track.id, region: region.id, patch: { ...patch, audio } }], label);
  };
  return (
    <>
      {!phone && <span className="title">Audio Editor</span>}
      <span className="muted" style={{ whiteSpace: 'nowrap' }}>
        {track?.name ?? ''}
      </span>
      {project && track && region && clip && (
        <>
          <div className="hstack" style={{ gap: 4 }}>
            <Knob
              def={GAIN}
              value={clip.gain}
              // (finger-sized where there's no mouse)
              size={layout === 'desktop' ? 26 : 32}
              compact
              label="Region gain"
              color={track.color}
              onBegin={() => beginGesture('Region Gain')}
              onChange={(gain) =>
                gestureChange([
                  {
                    op: 'updateRegion',
                    track: track.id,
                    region: region.id,
                    patch: { audio: { ...clip, gain: Math.round(gain * 10) / 10 } },
                  },
                ])
              }
              onEnd={endGesture}
            />
            <span className="mono" style={{ minWidth: 52 }}>
              {clip.gain > 0 ? '+' : ''}
              {clip.gain.toFixed(1)} dB
            </span>
          </div>
          <NumberBox
            label="Fade in"
            unit="ms"
            value={Math.round(clip.fadeIn * 1000)}
            min={0}
            max={60000}
            onCommit={(v) => update({ ...clip, fadeIn: v / 1000 }, 'Fade')}
          />
          <NumberBox
            label="Fade out"
            unit="ms"
            value={Math.round(clip.fadeOut * 1000)}
            min={0}
            max={60000}
            onCommit={(v) => update({ ...clip, fadeOut: v / 1000 }, 'Fade')}
          />
          <NumberBox
            label="Stretch"
            unit="%"
            value={Math.round(clip.stretch * 1000) / 10}
            min={25}
            max={400}
            onCommit={(v) => {
              const next = setStretch(project, region, clip, v / 100);
              if (next.audio) update(next.audio, 'Time Stretch', { length: next.length });
            }}
          />
          <button
            type="button"
            className="btn"
            title="Set the gain so the loudest peak reaches −1 dB"
            onClick={() => normalizeRegion(track.id, region.id)}
          >
            Normalize
          </button>
        </>
      )}
      <span className="grow" />
      {/* a phone has them in its control bar or side rail, on the same screen */}
      {!phone && <UndoRedo group="seg" />}
      <button
        type="button"
        className="btn ghost icon"
        title="Zoom out"
        onClick={() => audioView.zoomAt(0.7, 0, ...ZOOM.audio)}
      >
        <ZoomOut />
      </button>
      <button
        type="button"
        className="btn ghost icon"
        title="Zoom in"
        onClick={() => audioView.zoomAt(1.4, 0, ...ZOOM.audio)}
      >
        <ZoomIn />
      </button>
    </>
  );
});
