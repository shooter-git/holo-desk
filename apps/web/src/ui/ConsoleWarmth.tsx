/**
 * Console Warmth in the studio: its window (on or off, Drive and Tone in steps, what it adds to a
 * tone, and which strips take it) and each strip's row in its Audio FX, where it sits in the chain
 * (before the plugins or after them), glowing as hard as it works there. Stereo Out has the button
 * that opens the window; it never takes the warmth itself.
 */
import { warmthHarmonics } from '@holo/engine';
import {
  type Channel,
  type Op,
  type Project,
  WARMTH_DRIVE_MAX,
  WARMTH_START,
  WARMTH_TONE_MAX,
  type Warmth,
  type WarmthPlace,
  warmthDriveText,
  warmthPlace,
  warmthText,
  warmthToneText,
} from '@holo/session';
import { Flame, Info, Power, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { apply } from '../app/actions.ts';
import { isPhone, useLayout } from '../app/layout.ts';
import { store, useApp } from '../app/store.ts';
import { engine } from '../audio/engine.ts';
import { prepare, useFrame, useSize } from './frame.ts';
import { openMenu } from './menu.tsx';
import { Valve } from './plugin-art.tsx';
import { glass, pluginLook } from './plugin-look.ts';
import { Floating, useViewport } from './window.tsx';

const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
const H = 140;
const FLOOR = -100;

const STEPS = (max: number) => Array.from({ length: 2 * max + 1 }, (_, i) => i - max);
const PLACE_WORDS: Record<WarmthPlace, string> = {
  after: 'After its plugins',
  before: 'Before its plugins',
  off: 'Off',
};

function setWarmth(next: Warmth, label: string): void {
  apply([{ op: 'setProject', patch: { warmth: next } }], label);
}

/** What the window says of the strips: how many take it where. */
function stripsText(project: Project): string {
  const places = project.tracks.map((t) => warmthPlace(t.channel, 'track'));
  const after = places.filter((p) => p === 'after').length;
  const before = places.filter((p) => p === 'before').length;
  const off = places.length - after - before;
  const buses = project.buses.filter((b) => warmthPlace(b.channel, 'bus') !== 'off').length;
  const parts = [
    after && `${after} track${after === 1 ? '' : 's'} after ${after === 1 ? 'its' : 'their'} plugins`,
    before && `${before} before them`,
    off && `${off} without it`,
    `${buses ? buses : 'no'} bus${buses === 1 ? '' : 'es'}`,
  ].filter(Boolean);
  return `On ${parts.join(', ')}.`;
}

/** What the curve adds to a tone: each harmonic, at a sound's body (−18 dBFS) and when it's loud (−6). */
function HarmonicsView({ drive, width }: { drive: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, width, H, true);
    if (!ctx) return;
    ctx.fillStyle = glass(ctx).lcd;
    ctx.fillRect(0, 0, width, H);
    const top = 18;
    const bottom = H - 22;
    // (−20 dB at the top, the floor at the bottom)
    const y = (db: number) => top + ((-20 - db) / (-20 - FLOOR)) * (bottom - top);
    ctx.font = FONT;
    ctx.lineWidth = 1;
    for (const d of [-40, -60, -80]) {
      ctx.strokeStyle = glass(ctx).grid;
      ctx.beginPath();
      ctx.moveTo(34, Math.round(y(d)) + 0.5);
      ctx.lineTo(width - 6, Math.round(y(d)) + 0.5);
      ctx.stroke();
      ctx.fillStyle = glass(ctx).label;
      ctx.fillText(`${d}`, 6, y(d) + 3);
    }
    const loud = warmthHarmonics(drive, -6);
    const body = warmthHarmonics(drive, -18);
    const cols = loud.length;
    const span = (width - 50) / cols;
    for (let k = 0; k < cols; k++) {
      const x0 = 40 + k * span;
      const bw = Math.min(16, span / 3);
      for (const [list, alpha, dx] of [
        [loud, 0.9, 0],
        [body, 0.45, bw + 3],
      ] as const) {
        const v = Math.max(FLOOR, list[k] as number);
        if (drive === 0 || v <= FLOOR + 1) continue;
        ctx.fillStyle = `rgba(${glass(ctx).lampRgb},${alpha})`;
        ctx.fillRect(x0 + dx, y(v), bw, bottom - y(v));
      }
      ctx.fillStyle = glass(ctx).label;
      // (each its order, 2nd to 7th; just the number where the columns are too narrow for the word)
      ctx.fillText(span >= 24 ? `${k + 2}${k === 0 ? 'nd' : k === 1 ? 'rd' : 'th'}` : `${k + 2}`, x0, H - 8);
    }
    ctx.fillStyle = glass(ctx).label;
    const said = 'Added to a tone: loud (−6 dBFS), and at its body (−18, fainter)';
    ctx.fillText(
      drive === 0
        ? 'Nothing added at 0'
        : ctx.measureText(said).width <= width - 16
          ? said
          : 'Loud and, fainter, at its body',
      8,
      12,
    );
  }, [drive, width]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label="The harmonics Console Warmth adds to a tone"
      style={{ display: 'block', width, height: H }}
    />
  );
}

/** A row of steps either side of the middle, as a radio group. */
function Steps({
  label,
  value,
  max,
  left,
  right,
  disabled,
  name,
  onPick,
}: {
  label: string;
  value: number;
  max: number;
  left: string;
  right: string;
  disabled: boolean;
  name: (v: number) => string;
  onPick: (v: number) => void;
}) {
  return (
    <div className="warmth-steps">
      <span className="label">{label}</span>
      <div className="warmth-step-row">
        <div className="seg" role="radiogroup" aria-label={label}>
          {STEPS(max).map((v) => (
            // biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={value === v}
              aria-label={`${label}: ${name(v)}`}
              title={name(v)}
              disabled={disabled}
              className={`btn tight${value === v ? ' on' : ''}${v === 0 ? ' middle' : ''}`}
              onClick={() => onPick(v)}
            >
              {v === 0 ? '0' : Math.abs(v)}
            </button>
          ))}
        </div>
        <div className="warmth-ends muted">
          <span>← {left}</span>
          <span>{right} →</span>
        </div>
      </div>
    </div>
  );
}

export function WarmthWindow() {
  const open = useApp((s) => s.warmth);
  const project = useApp((s) => s.project);
  const layout = useLayout();
  const phone = isPhone(layout);
  const vp = useViewport();
  const [about, setAbout] = useState(false);
  // (the harmonics' display as wide as the room beside the valve: a phone's is narrower than a window's)
  const shown = useRef<HTMLDivElement>(null);
  const shownSize = useSize(shown);
  if (!open || !project) return null;
  const w = project.warmth;
  const on = !!w && !w.off;
  const width = phone ? vp.w : 600;
  const close = () => store.set({ warmth: false });
  const drive = w?.drive ?? 0;
  const tone = w?.tone ?? 0;
  const power = () => {
    if (!w) setWarmth(WARMTH_START, 'Console Warmth on');
    else
      setWarmth({ drive: w.drive, tone: w.tone, ...(on ? { off: true } : {}) }, `Console Warmth ${on ? 'off' : 'on'}`);
  };
  const allTracks = (place: WarmthPlace) => {
    const ops: Op[] = project.tracks
      .filter((t) => warmthPlace(t.channel, 'track') !== place)
      .map((t) => ({ op: 'updateChannel', target: t.id, patch: { warmth: place } }));
    if (ops.length) apply(ops, `Console Warmth: every track ${place === 'off' ? 'off' : `${place} its plugins`}`);
  };
  return (
    <Floating
      width={width}
      phone={phone}
      className={`panel ${pluginLook('warmth').className}`}
      style={pluginLook('warmth').style}
      label="Console Warmth"
      onClose={close}
      header={
        <>
          <button
            type="button"
            className={`btn icon power${on ? ' on' : ''}`}
            title={on ? 'Switch off' : 'Switch on'}
            aria-label={on ? 'Switch Console Warmth off' : 'Switch Console Warmth on'}
            onClick={power}
          >
            <Power />
          </button>
          <span className="name">
            Console Warmth
            <small>Console</small>
          </span>
          <button
            type="button"
            className={`btn ghost icon about-btn${about ? ' on' : ''}`}
            title="About"
            aria-label="About Console Warmth"
            aria-expanded={about}
            onClick={() => setAbout(!about)}
          >
            <Info />
          </button>
          <span className="muted owner-name">{on ? warmthDriveText(drive) : 'Off'}</span>
          <button type="button" className="btn ghost icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </>
      }
    >
      {about && (
        <div className="plugin-about" role="note">
          <p>
            Analog color on every track at once. Tape adds odd harmonics, rounds the highs first and fills the lows a
            little; valves add even harmonics too, more forward. The harder a sound hits it, the more it adds, and it
            keeps the level. Tone colors the harmonics, not the EQ. Each strip&rsquo;s Warmth row says where it takes
            it; a bus takes it only when asked.
          </p>
          <button type="button" className="btn tight" onClick={() => setAbout(false)}>
            Close
          </button>
        </div>
      )}
      <div className="warmth-show">
        <Valve drive={drive} on={on} />
        <div className="display" ref={shown}>
          <HarmonicsView drive={on ? drive : 0} width={shownSize.w ? shownSize.w - 2 : width - 36 - 110} />
        </div>
      </div>
      <div className={`warmth-body${on ? '' : ' off'}`}>
        <Steps
          label="Drive"
          value={drive}
          max={WARMTH_DRIVE_MAX}
          left="Tape"
          right="Valves"
          disabled={!on}
          name={(v) => warmthDriveText(v)}
          onPick={(v) => setWarmth({ drive: v, tone }, `Console Warmth: ${warmthDriveText(v)}`)}
        />
        <Steps
          label="Tone"
          value={tone}
          max={WARMTH_TONE_MAX}
          left="Darker"
          right="Brighter"
          disabled={!on}
          name={(v) => warmthToneText(v)}
          onPick={(v) => setWarmth({ drive, tone: v }, `Console Warmth: tone ${warmthToneText(v)}`)}
        />
        <div className="warmth-strips">
          <span className="muted">{stripsText(project)}</span>
          <div className="seg">
            {(['after', 'before', 'off'] as const).map((p) => (
              <button key={p} type="button" className="btn tight" onClick={() => allTracks(p)}>
                {p === 'off' ? 'No track' : `Every track ${p}`}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="plate-foot" aria-hidden="true">
        <span>HO[LO]</span>
        <span>Console</span>
      </div>
    </Floating>
  );
}

/** How hard the warmth works on a strip, 0–1: its drive and how loud the strip plays now. */
function glowOf(peak: number, volume: number, drive: number): number {
  // (the meter is after the fader: the fader taken back off, near enough for a glow)
  const db = 20 * Math.log10(Math.max(peak, 1e-9)) - volume;
  return Math.max(0, Math.min(1, (db + 30) / 30)) * (Math.abs(drive) / WARMTH_DRIVE_MAX) ** 0.5;
}

/** A strip's Warmth row: where it takes Console Warmth, glowing with how hard it works there. */
export function WarmthSlot({ id, kind, channel }: { id: string; kind: 'track' | 'bus'; channel: Channel }) {
  const warmth = useApp((s) => s.project?.warmth);
  const dot = useRef<HTMLSpanElement>(null);
  const reading = useRef<[number, number, number]>([0, 0, 0]);
  const place = warmthPlace(channel, kind);
  const heard = !!warmth && !warmth.off && warmth.drive !== 0 && place !== 'off';
  useFrame(() => {
    const el = dot.current;
    if (!el || !warmth) return false;
    if (!heard) {
      el.style.opacity = '0';
      return false;
    }
    const [l, r] = engine.meterInto(id, reading.current);
    const g = glowOf(Math.max(l, r), channel.volume, warmth.drive);
    el.style.opacity = (0.15 + 0.85 * g).toFixed(2);
    return true;
  });
  if (!warmth) return null;
  const pick = (p: WarmthPlace) =>
    apply([{ op: 'updateChannel', target: id, patch: { warmth: p } }], `Console Warmth: ${PLACE_WORDS[p]}`);
  const menu = (x: number, y: number) =>
    openMenu(x, y, [
      { heading: 'Console Warmth' },
      ...(['after', 'before', 'off'] as const).map((p) => ({
        label: PLACE_WORDS[p],
        checked: place === p,
        onSelect: () => pick(p),
      })),
      'sep',
      { label: 'Console Warmth…', onSelect: () => store.set({ warmth: true }) },
    ]);
  return (
    <div
      className={`slot filled warmth-slot${heard ? '' : ' bypass'}`}
      title={`Console Warmth: ${heard ? PLACE_WORDS[place].toLowerCase() : 'off here'} (click for where)`}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        menu(box.left, box.bottom);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        menu(e.clientX, e.clientY);
      }}
    >
      <span ref={dot} className="warmth-glow" aria-hidden="true" />
      <span className="grow">Warmth</span>
    </div>
  );
}

/** Stereo Out's button for the window: the warmth's settings at a glance. */
export function WarmthButton() {
  const warmth = useApp((s) => s.project?.warmth);
  const on = !!warmth && !warmth.off;
  return (
    <div
      className={`slot filled warmth-slot${on && warmth.drive !== 0 ? '' : ' bypass'}`}
      title={`Console Warmth (analog color on every track): ${on ? warmthText(warmth) : 'off'}`}
      onClick={() => store.set({ warmth: true })}
    >
      <Flame size={11} className="warmth-flame" />
      <span className="grow">Warmth</span>
    </div>
  );
}
