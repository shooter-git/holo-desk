/**
 * The Sampler instrument's window: its recording as a waveform, with the stretch it plays (drag
 * either end), its loop (Classic) and its slice points (Slices: click to add one, drag to move it,
 * double-click or right-click to remove it, click a piece to hear it), then its settings.
 */
import { sliceAtHits } from '@holo/engine';
import {
  evenSlices,
  type Instrument,
  type Op,
  type ParamDef,
  type Project,
  SAMPLE_MODES,
  SAMPLE_PARAMS,
  SAMPLE_SLICES_MAX,
  sampleSlices,
  sampleValue,
  type Track,
} from '@holo/session';
import { Info, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  apply,
  beginGesture,
  chooseSampleFile,
  endGesture,
  gestureChange,
  sampleName,
  updateTrack,
} from '../app/actions.ts';
import { isPhone, useLayout } from '../app/layout.ts';
import { store, toast } from '../app/store.ts';
import { engine } from '../audio/engine.ts';
import { audioFiles } from '../audio/files.ts';
import { sampleErrors } from '../audio/sample-instruments.ts';
import { startDrag, TAP } from './controls.tsx';
import { prepare } from './frame.ts';
import { PanelContext } from './knob-faces.tsx';
import { openMenu } from './menu.tsx';
import { buildLook } from './plugin-look.ts';
import { type Layout, ProLayout } from './pro-layout.tsx';
import { Floating, Setting, useViewport } from './window.tsx';

type Sample = Extract<Instrument, { type: 'sample' }>;

const WAVE_H = 170;
const LCD = '#07090b';
const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
// (the recording in a warm white, its loop amber, its slices a quiet green: a hardware sampler's screen)
const CYAN = '228,216,192';
const AMBER = '255,160,70';
const GREEN = '127,211,160';

const def = (id: string) => SAMPLE_PARAMS.find((p) => p.id === id) as ParamDef;
/** The settings shown in each mode, in sections (pro-layout.tsx's rows). */
const GROUPS: { title: string; rows: string; modes?: number[] }[] = [
  { title: 'Pitch', rows: 'root:M tune:S fine:S', modes: [0, 1] },
  { title: 'Pitch', rows: 'firstKey:M slicePlay:S | tune:S fine:S', modes: [2] },
  { title: 'Level', rows: 'gain:M velocity:S | attack:S release:S voices:S' },
  { title: 'Playback', rows: 'loop:S reverse:S', modes: [0] },
  { title: 'Playback', rows: 'reverse:S', modes: [1, 2] },
  { title: 'Filter', rows: 'filter:S | cutoff:M resonance:S drive:S' },
];

/** The Sampler's look: a modern sampler's graphite, its screen warm white. */
const LOOK = buildLook('pl-sampler', { skin: 'studio', plate: '#2a2b2f', lamp: '#e2d6bd' }, 'Sampler');

/** What a drag in the waveform has hold of. */
type Grab = { kind: 'start' | 'end' | 'loopStart' | 'loopEnd' } | { kind: 'slice'; index: number };

export function SampleWindow({ track, inst, project }: { track: Track; inst: Sample; project: Project }) {
  const layout = useLayout();
  const phone = isPhone(layout);
  const vp = useViewport();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [sensitivity, setSensitivity] = useState(50);
  // (its About: how its modes play and how its recording is worked, over its face until closed)
  const [about, setAbout] = useState(false);
  const file = project.files?.find((f) => f.id === inst.file);
  const seconds = file?.seconds ?? 0;
  const width = phone ? vp.w : 720;
  const inner = width - 30;
  const mode = Math.round(sampleValue(inst, 'mode'));
  const v = (id: string) => sampleValue(inst, id);
  const start = Math.min(v('start'), v('end')) / 100;
  const end = Math.max(v('start'), v('end')) / 100;
  const slices = sampleSlices(inst).filter((s) => s > start * seconds && s < end * seconds);
  // the waveform's peaks come once its file has been read
  const peaksVersion = useSyncExternalStore(
    (fn) => audioFiles.subscribe(fn),
    () => audioFiles.version,
  );
  const peaks = audioFiles.peaks.get(inst.file);
  useEffect(() => {
    if (!peaks && file) {
      audioFiles.know(project.files ?? []);
      audioFiles.ensurePeaks(project.id, inst.file, engine.ctx ?? undefined);
    }
  }, [peaks, file, project.id, project.files, inst.file]);

  const x = (frac: number) => frac * inner;
  const fracAt = (px: number) => Math.min(1, Math.max(0, px / inner));

  useEffect(() => {
    const ctx = prepare(canvas.current, inner, WAVE_H, true);
    if (!ctx) return;
    void peaksVersion;
    ctx.fillStyle = LCD;
    ctx.fillRect(0, 0, inner, WAVE_H);
    const mid = WAVE_H / 2;
    // the stretch it plays, lit; the rest of the recording behind it, dim
    ctx.fillStyle = 'rgba(120,214,255,0.05)';
    ctx.fillRect(x(start), 0, x(end) - x(start), WAVE_H);
    if (peaks) {
      const count = peaks.max.length;
      for (let px = 0; px < inner; px++) {
        const i0 = Math.floor((px / inner) * count);
        const i1 = Math.max(i0 + 1, Math.floor(((px + 1) / inner) * count));
        let lo = 0;
        let hi = 0;
        for (let i = i0; i < i1 && i < count; i++) {
          lo = Math.min(lo, peaks.min[i] as number);
          hi = Math.max(hi, peaks.max[i] as number);
        }
        const inside = px >= x(start) && px <= x(end);
        ctx.fillStyle = inside ? `rgba(${CYAN},0.9)` : 'rgba(255,255,255,0.16)';
        ctx.fillRect(px, mid - hi * (mid - 12), 1, Math.max(1, (hi - lo) * (mid - 12)));
      }
    } else {
      ctx.fillStyle = '#4f7d8c';
      ctx.font = FONT;
      ctx.fillText(file ? 'Reading the recording…' : 'This recording isn’t in the song any more', 10, mid);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(0, mid + 0.5);
    ctx.lineTo(inner, mid + 0.5);
    ctx.stroke();
    ctx.font = FONT;
    // the loop, in Classic
    if (mode === 0 && v('loop') >= 0.5) {
      const ls = Math.min(v('loopStart'), v('loopEnd')) / 100;
      const le = Math.max(v('loopStart'), v('loopEnd')) / 100;
      ctx.fillStyle = `rgba(${GREEN},0.12)`;
      ctx.fillRect(x(ls), 0, x(le) - x(ls), WAVE_H);
      for (const f of [ls, le]) {
        ctx.fillStyle = `rgb(${GREEN})`;
        ctx.fillRect(Math.round(x(f)) - 1, 0, 2, WAVE_H);
        ctx.fillRect(Math.round(x(f)) - 4, WAVE_H - 12, 9, 12);
      }
      ctx.fillStyle = `rgb(${GREEN})`;
      ctx.fillText('Loop', x(ls) + 6, WAVE_H - 4);
    }
    // the slices, numbered by the key each is on
    if (mode === 2 && seconds > 0) {
      const first = Math.round(v('firstKey'));
      const bounds = [start * seconds, ...slices, end * seconds];
      bounds.forEach((s, i) => {
        const px = Math.round(x(s / seconds));
        if (i > 0 && i < bounds.length - 1) {
          ctx.fillStyle = `rgb(${AMBER})`;
          ctx.fillRect(px - 1, 0, 2, WAVE_H);
          ctx.fillRect(px - 4, 0, 9, 10);
        }
        if (i < bounds.length - 1 && x((bounds[i + 1] as number) / seconds) - px > 16) {
          ctx.fillStyle = `rgba(${AMBER},0.95)`;
          ctx.fillText(String(first + i), px + 5, 22);
        }
      });
    }
    // the two ends of what it plays
    for (const [f, label] of [
      [start, 'Start'],
      [end, 'End'],
    ] as const) {
      const px = Math.round(x(f));
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillRect(px - 1, 0, 2, WAVE_H);
      ctx.fillRect(label === 'Start' ? px : px - 9, WAVE_H - 12, 9, 12);
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.textAlign = label === 'Start' ? 'left' : 'right';
      ctx.fillText(label, label === 'Start' ? px + 12 : px - 12, WAVE_H - 3);
      ctx.textAlign = 'left';
    }
  });

  const change = (patch: Partial<Sample>) =>
    gestureChange([{ op: 'updateTrack', track: track.id, patch: { instrument: { ...inst, ...patch } } } satisfies Op]);
  const set = (patch: Partial<Sample>, label: string) =>
    apply([{ op: 'updateTrack', track: track.id, patch: { instrument: { ...inst, ...patch } } }], label);
  const setParam = (id: string, value: number) => change({ params: { ...inst.params, [id]: value } });

  /** What's under a point of the waveform: a handle within reach, the nearest first. */
  const grabAt = (px: number): Grab | null => {
    const near: { grab: Grab; at: number }[] = [
      { grab: { kind: 'start' }, at: x(start) },
      { grab: { kind: 'end' }, at: x(end) },
    ];
    if (mode === 0 && v('loop') >= 0.5)
      near.push(
        { grab: { kind: 'loopStart' }, at: x(v('loopStart') / 100) },
        { grab: { kind: 'loopEnd' }, at: x(v('loopEnd') / 100) },
      );
    if (mode === 2 && seconds > 0)
      slices.forEach((s, index) => {
        near.unshift({ grab: { kind: 'slice', index }, at: x(s / seconds) });
      });
    let best: { grab: Grab; at: number } | null = null;
    for (const n of near)
      if (Math.abs(n.at - px) <= 8 && (!best || Math.abs(n.at - px) < Math.abs(best.at - px))) best = n;
    return best?.grab ?? null;
  };

  /** The key a place in the waveform is on, in Slices. */
  const sliceKey = (sec: number) => Math.round(v('firstKey')) + slices.filter((s) => s <= sec).length;

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || seconds <= 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const grab = grabAt(px);
    let moved = 0;
    let at = px;
    startDrag(e, {
      onStart: () => beginGesture(grab?.kind === 'slice' ? 'Sampler: Slice' : 'Sampler'),
      onMove: (dx) => {
        moved += Math.abs(dx);
        at += dx;
        if (!grab || moved < TAP) return;
        const f = fracAt(at);
        if (grab.kind === 'slice') {
          const all = sampleSlices(inst);
          const which = all.indexOf(slices[grab.index] as number);
          if (which < 0) return;
          const next = [...all];
          next[which] = Math.min(end * seconds - 0.003, Math.max(start * seconds + 0.003, f * seconds));
          change({ slices: next.sort((p, q) => p - q) });
        } else setParam(grab.kind, Math.round(f * 100000) / 1000);
      },
      onEnd: () => {
        endGesture();
        if (moved >= TAP || grab) return;
        // a click on the recording itself: in Slices a new slice point there, with its piece heard; else it's heard whole
        const sec = fracAt(px) * seconds;
        if (mode === 2 && sec > start * seconds && sec < end * seconds) {
          if (e.altKey || e.shiftKey) engine.audition(track.id, sliceKey(sec), 100, 400);
          else if (sampleSlices(inst).length < SAMPLE_SLICES_MAX - 1)
            set({ slices: [...sampleSlices(inst), sec].sort((p, q) => p - q) }, 'Sampler: New Slice');
        } else engine.audition(track.id, Math.round(v('root')), 100, 600);
      },
    });
  };

  const removeAt = (px: number): boolean => {
    const grab = grabAt(px);
    if (grab?.kind !== 'slice') return false;
    const gone = slices[grab.index];
    set({ slices: sampleSlices(inst).filter((s) => s !== gone) }, 'Sampler: Remove Slice');
    return true;
  };

  const hits = async () => {
    try {
      const ctx = engine.ctx ?? new OfflineAudioContext(1, 1, 48000);
      const channels = await audioFiles.load(project.id, { file: inst.file, stretch: 1 }, ctx);
      const found = sliceAtHits(channels, ctx.sampleRate, sensitivity, start * seconds, end * seconds);
      set({ slices: found, params: { ...inst.params, mode: 2 } }, `Sampler: ${found.length + 1} slices at its hits`);
    } catch (err) {
      toast(`Couldn’t read the recording: ${err instanceof Error ? err.message : String(err)}`, 'error', 8000);
    }
  };
  const even = (count: number) =>
    set(
      { slices: evenSlices(start * seconds, end * seconds, count), params: { ...inst.params, mode: 2 } },
      `Sampler: ${count} even slices`,
    );

  const title = sampleName(inst) ?? 'Sampler';
  const close = () => store.set({ synth: null });
  const wrong = sampleErrors.get(inst.file);
  const sections: Layout = {
    cols: phone ? 1 : 2,
    s: GROUPS.filter((g) => !g.modes || g.modes.includes(mode)).map((g) => ({ t: g.title, r: g.rows })),
  };
  return (
    <Floating
      key={track.id}
      width={width}
      phone={phone}
      className={`panel ${LOOK.className}`}
      style={LOOK.style}
      label="Sampler"
      onClose={close}
      header={
        <>
          <span className="name">
            {title}
            <small>Sampler</small>
          </span>
          <button
            type="button"
            className={`btn ghost icon about-btn${about ? ' on' : ''}`}
            title="About"
            aria-label="About the Sampler"
            aria-expanded={about}
            onClick={() => setAbout(!about)}
          >
            <Info />
          </button>
          {!phone && <span className="muted owner-name">{track.name}</span>}
          <button
            type="button"
            className="btn ghost icon"
            title="Back to its first settings"
            aria-label="Back to its first settings"
            disabled={!inst.params && !inst.slices}
            onClick={() => updateTrack(track.id, { instrument: { type: 'sample', file: inst.file } }, 'Reset')}
          >
            <RotateCcw />
          </button>
          <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </>
      }
    >
      <PanelContext.Provider value={LOOK.panel}>
        {about && (
          <div className="plugin-about" role="note">
            <p>
              {mode === 2
                ? `Each piece is on a key of its own, from ${Math.round(v('firstKey'))} up (${slices.length + 1} now). Click the recording to add a slice point, drag one to move it, double-click one to remove it; Shift-click a piece to hear it.`
                : `The recording plays across the keys, at its own pitch on key ${Math.round(v('root'))}. Drag either end of what it plays${mode === 0 ? '; with Loop on, the green stretch goes round while a key is held' : ''}. Click the recording to hear it.`}
            </p>
            <button type="button" className="btn tight" onClick={() => setAbout(false)}>
              Close
            </button>
          </div>
        )}
        <div className="sample-modes">
          <div className="sq-row" role="radiogroup" aria-label="Mode">
            {SAMPLE_MODES.map((name, i) => (
              // biome-ignore lint/a11y/useSemanticElements: a sampler's keys, as a radio group
              <button
                key={name}
                type="button"
                role="radio"
                aria-checked={mode === i}
                className={`sq-key${mode === i ? ' on' : ''}`}
                title={
                  i === 0
                    ? 'Across the keys, while a key is held'
                    : i === 1
                      ? 'Across the keys, to its end whatever the key does'
                      : 'Cut into pieces, a key for each'
                }
                onClick={() => set({ params: { ...inst.params, mode: i } }, `Sampler: ${name}`)}
              >
                {name}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="sq-key"
            onClick={() =>
              chooseSampleFile((i) => updateTrack(track.id, { instrument: i }, 'Sampler: Another Recording'))
            }
          >
            Another recording…
          </button>
        </div>
        <div className="display">
          <canvas
            ref={canvas}
            className="scope-canvas sample-wave"
            role="img"
            aria-label="The recording: drag either end of what it plays; in Slices, click to add a slice point, drag one to move it, double-click one to remove it"
            style={{ display: 'block', width: inner, height: WAVE_H, touchAction: 'none' }}
            onPointerDown={down}
            onDoubleClick={(e) => removeAt(e.clientX - e.currentTarget.getBoundingClientRect().left)}
            onContextMenu={(e) => {
              const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
              const grab = grabAt(px);
              if (grab?.kind !== 'slice') return;
              e.preventDefault();
              openMenu(e.clientX, e.clientY, [{ label: 'Remove slice', onSelect: () => removeAt(px) }]);
            }}
          />
        </div>
        {wrong && <div className="sample-wrong">Couldn’t load its recording: {wrong}</div>}
        <div className="sample-tools">
          <span className="sample-tools-title">Slices</span>
          <label className="sample-sense" title="How soft a hit still counts">
            <span>Sensitivity</span>
            <input
              type="range"
              min={0}
              max={100}
              value={sensitivity}
              onChange={(e) => setSensitivity(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            className="sq-key"
            title="A slice point at every hit in the recording"
            onClick={() => void hits()}
          >
            At hits
          </button>
          <div className="sq-row">
            {[4, 8, 16, 32].map((n) => (
              <button
                key={n}
                type="button"
                className="sq-key"
                title={`${n} pieces of equal length`}
                onClick={() => even(n)}
              >
                {n}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="sq-key"
            disabled={!inst.slices?.length}
            onClick={() => set({ slices: [] }, 'Sampler: No Slices')}
          >
            Clear
          </button>
        </div>
        <ProLayout
          layout={sections}
          setting={(id, size) => (
            <Setting
              def={def(id)}
              value={v(id)}
              onBegin={() => beginGesture(`Sampler: ${def(id).name}`)}
              onEnd={endGesture}
              onChange={(value) => setParam(id, value)}
              size={size}
            />
          )}
          value={v}
          dim={(id) =>
            ((id === 'cutoff' || id === 'resonance') && v('filter') === 0) || (id === 'release' && mode === 1)
          }
        />
      </PanelContext.Provider>
    </Floating>
  );
}
