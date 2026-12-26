/**
 * What hardware-grade plugin windows share: their presets in the header (stepped through or picked),
 * the bar along their foot (the strip it's on, the maker's mark), a row of gain-reduction lights, and an
 * LED ladder of the strip's level down a window's side.
 */
import { type EffectData, effectPreset } from '@holo/agent/edits';
import { type Plugin, type PluginDef, paramValue, presetNamed, presetParams } from '@holo/session';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef } from 'react';
import { apply } from '../app/actions.ts';
import { toast } from '../app/store.ts';
import { applyEffectPreset, askName, deletePreset, renamePreset, savePreset, usePresets } from '../app/your-presets.ts';
import { engine } from '../audio/engine.ts';
import { useFrame } from './frame.ts';
import { type MenuEntry, openMenuAt } from './menu.tsx';

/**
 * A plugin's presets in its header, where they're seen: the one it's on by name (Default, or Custom
 * once a knob is turned from one), the one before and the one after, and the list. Your own presets
 * (kept on the host, in every song and on every device) come first, under "Yours"; the stock ones
 * after. Its menu saves the plugin as it is as one of yours, and renames or deletes the one it's on.
 */
export function PresetBox({ target, plugin, def }: { target: string; plugin: Plugin; def: PluginDef }) {
  const stock = def.presets ?? [];
  const mine = usePresets('effect', plugin.type);
  // (one of yours it's on: every number it keeps the same)
  const yoursNow = mine.find((m) => {
    const params = (m.data as EffectData).params;
    return Object.entries(params).every(([k, v]) => Math.abs((plugin.params[k] ?? Number.NaN) - v) < 1e-9);
  });
  const stockNow = presetNamed(plugin.type, plugin.params);
  const now = yoursNow?.name ?? stockNow;
  const plain = def.params.every((p) => paramValue(plugin.type, plugin.params, p.id) === p.default);
  const load = (name: string) => {
    const params = presetParams(plugin.type, name, plugin.params);
    if (params) apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { params } }], `${def.name}: ${name}`);
  };
  // yours first, then the stock ones: ◀ ▶ step through both
  const all: { name: string; pick: () => void }[] = [
    ...mine.map((m) => ({ name: m.name, pick: () => applyEffectPreset(target, plugin, m, def.name) })),
    ...stock.map((p) => ({ name: p.name, pick: () => load(p.name) })),
  ];
  const step = (by: number) => {
    if (!all.length) return;
    const at = yoursNow
      ? mine.indexOf(yoursNow)
      : stockNow
        ? mine.length + stock.findIndex((p) => p.name === stockNow)
        : -1;
    // (from Default or Custom: the first one forward, the last one back)
    const i = at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length;
    all[i]?.pick();
  };
  const save = () => {
    const name = askName(`Save this ${def.name} as a preset of yours`, yoursNow?.name ?? '');
    if (!name) return;
    try {
      void savePreset(effectPreset(plugin, name));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  };
  const menu: MenuEntry[] = [
    ...(mine.length ? [{ heading: 'Yours' } as MenuEntry] : []),
    ...mine.map((m) => ({
      label: m.name,
      checked: m === yoursNow,
      focus: m === yoursNow,
      onSelect: () => applyEffectPreset(target, plugin, m, def.name),
    })),
    ...(mine.length && stock.length ? [{ heading: 'Presets' } as MenuEntry] : []),
    ...stock.map((p) => ({
      label: p.name,
      checked: !yoursNow && p.name === stockNow,
      focus: !yoursNow && p.name === stockNow,
      onSelect: () => load(p.name),
    })),
    ...(all.length ? ['sep' as const] : []),
    { label: 'Save as preset…', hint: 'yours, in every song', onSelect: save },
    ...(yoursNow
      ? [
          { label: `Rename “${yoursNow.name}”…`, onSelect: () => void renamePreset(yoursNow) },
          { label: `Delete “${yoursNow.name}”`, danger: true, onSelect: () => void deletePreset(yoursNow) },
        ]
      : []),
  ];
  return (
    <div className="preset-box">
      <span className="preset-box-label">Preset</span>
      <button
        type="button"
        className="pro-step"
        aria-label="The preset before"
        disabled={!all.length}
        onClick={() => step(-1)}
      >
        <ChevronLeft size={14} />
      </button>
      <button
        type="button"
        className={`preset-box-name${now ? '' : ' custom'}`}
        aria-haspopup="menu"
        title={`${all.length} presets${mine.length ? `, ${mine.length} of them yours` : ''}`}
        onClick={(e) => openMenuAt(e.currentTarget, menu)}
      >
        <span className="grow">{now ?? (plain ? 'Default' : 'Custom')}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="pro-step"
        aria-label="The preset after"
        disabled={!all.length}
        onClick={() => step(1)}
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

/** The bar along a window's foot: the strip it's on, the maker's mark. */
export function ProBar({ owner, family }: { owner: string; family: string }) {
  return (
    <div className="pro-bar">
      <span className="pro-owner">{owner}</span>
      <span className="pro-mark">
        HO[LO] <b>·</b> {family}
      </span>
    </div>
  );
}

/** Gain reduction's steps, in dB, as the lights read them from the left. */
const GR_STEPS = [26, 23, 20, 17, 14, 12, 10, 8, 6, 4, 2, 1];

/** A row of lights for the gain reduction now: lit from the right, as far as it holds down. */
export function GrLeds({ target, label = 'Gain reduction' }: { target: string; label?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const held = useRef({ gr: 0, drawn: -1 });
  useFrame(() => {
    const el = row.current;
    if (!el) return false;
    const gr = Math.max(0, -engine.pluginGr(target));
    const h = held.current;
    h.gr = gr > h.gr ? gr : h.gr + (gr - h.gr) * 0.18;
    const lit = GR_STEPS.filter((s) => h.gr >= s * 0.92).length;
    const moving = lit !== h.drawn || h.gr - gr > 0.01;
    if (lit !== h.drawn) {
      h.drawn = lit;
      el.querySelectorAll('i').forEach((led, i) => {
        led.className = GR_STEPS.length - i <= lit ? 'on' : '';
      });
    }
    // (lights that stay as they are, on or off, don't keep the studio drawing)
    return moving;
  });
  return (
    <div className="gr-leds" role="img" aria-label={label}>
      <div className="gr-nums">
        {GR_STEPS.map((s) => (
          <span key={s}>{s}</span>
        ))}
      </div>
      <div className="gr-row" ref={row}>
        {GR_STEPS.map((s) => (
          <i key={s} />
        ))}
      </div>
      <span className="gr-label">{label}</span>
    </div>
  );
}

const LADDER = 24;
const LADDER_MARKS = [0, 6, 12, 18, 24, 30, 36, 42, 48, 60];

/** An LED ladder of the strip's level (after its fader), left and right, held a moment at its peak. */
export function LedLadder({ target, label }: { target: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const state = useRef({ l: 0, r: 0, drawn: '', reading: [0, 0, 0] as [number, number, number] });
  useFrame(() => {
    const el = box.current;
    if (!el) return false;
    const s = state.current;
    const [pl, pr] = engine.meterInto(target, s.reading);
    const seg = (p: number) => {
      const db = 20 * Math.log10(Math.max(p, 1e-6));
      return Math.max(0, Math.min(LADDER, Math.round(((db + 60) / 60) * LADDER)));
    };
    s.l = Math.max(seg(pl), s.l - 0.5);
    s.r = Math.max(seg(pr), s.r - 0.5);
    const key = `${Math.round(s.l)}|${Math.round(s.r)}`;
    if (key !== s.drawn) {
      s.drawn = key;
      el.querySelectorAll('.ladder-col').forEach((col, c) => {
        const n = Math.round(c === 0 ? s.l : s.r);
        col.querySelectorAll('i').forEach((led, i) => {
          led.classList.toggle('on', LADDER - i <= n);
        });
      });
    }
    return s.l > 0 || s.r > 0;
  });
  return (
    <div className="led-ladder" ref={box} role="img" aria-label={`${label} level`}>
      <span className="ladder-label">{label}</span>
      <div className="ladder-body">
        <div className="ladder-marks">
          {LADDER_MARKS.map((m) => (
            <span key={m} style={{ top: `${(m / 60) * 100}%` }}>
              {m}
            </span>
          ))}
        </div>
        {[0, 1].map((c) => (
          <div key={c} className="ladder-col">
            {Array.from({ length: LADDER }, (_, i) => (
              <i key={i} className={i < 3 ? 'hot' : i < 7 ? 'warm' : ''} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
