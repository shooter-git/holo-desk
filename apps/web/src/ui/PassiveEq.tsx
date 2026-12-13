/**
 * Passive EQ's window: the curve of each side (left and right, or the middle and the side), then a
 * side's four bands as columns (boost or cut, shelf or bell, gain, bandwidth, frequency), its filters
 * and trim; Link (the second side follows the first) and the stereo mode between them.
 */
import { passiveCurve } from '@holo/engine';
import { type Op, PASSIVE_BAND_NAMES, type ParamDef, type Plugin, paramValue, pluginDef } from '@holo/session';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { apply } from '../app/actions.ts';
import { prepare } from './frame.ts';
import { glass } from './plugin-look.ts';

const FONT = '600 9.5px Inter Variable, system-ui, sans-serif';
const COLORS = ['#a6ecff', '#ffc56b'];
const H = 150;
const FREQS = Float64Array.from({ length: 240 }, (_, i) => 20 * 1000 ** (i / 239));

/** The room one side's four bands want across. */
const SIDE_ROOM = 440;

interface Props {
  target: string;
  plugin: Plugin;
  width: number;
  phone: boolean;
  knob: (def: ParamDef, value: number, label: string, color?: string, size?: number) => ReactNode;
}

export function PassiveEqView({ target, plugin, width, phone, knob }: Props) {
  // its two sides side by side where each has room for its four bands (a band's Cut/Out/Boost and Shelf/Bell
  // toggles with their names want about 105 px), one under the other where they haven't (a tablet), and a
  // side's bands two to a row where even one side hasn't (a phone)
  const stacked = phone || width < SIDE_ROOM * 2 + 14;
  const pairs = phone || width < SIDE_ROOM;
  const ref = useRef<HTMLCanvasElement>(null);
  const params = plugin.params;
  const v = (id: string) => paramValue('passiveeq', params, id);
  const def = pluginDef('passiveeq');
  const ms = Math.round(v('stereo')) === 1;
  const link = v('link') >= 0.5;
  const names = ms ? ['Mid', 'Side'] : ['Left', 'Right'];
  const set = (patch: Record<string, number>, label: string) =>
    apply([{ op: 'updatePlugin', target, plugin: plugin.id, patch: { params: patch } } satisfies Op], label);
  const cw = width - 2;
  useLayoutEffect(() => {
    const ctx = prepare(ref.current, cw, H, true);
    if (!ctx) return;
    ctx.fillStyle = glass(ctx).lcd;
    ctx.fillRect(0, 0, cw, H);
    const x = (f: number) => (Math.log(f / 20) / Math.log(1000)) * cw;
    const y = (db: number) => H / 2 - (Math.max(-14, Math.min(14, db)) / 14) * (H / 2 - 10);
    ctx.lineWidth = 1;
    ctx.strokeStyle = glass(ctx).grid;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      ctx.beginPath();
      ctx.moveTo(Math.round(x(f)) + 0.5, 0);
      ctx.lineTo(Math.round(x(f)) + 0.5, H);
      ctx.stroke();
    }
    for (const d of [-12, -6, 0, 6, 12]) {
      ctx.strokeStyle = d === 0 ? glass(ctx).zero : glass(ctx).grid;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y(d)) + 0.5);
      ctx.lineTo(cw, Math.round(y(d)) + 0.5);
      ctx.stroke();
    }
    ctx.font = FONT;
    ctx.fillStyle = glass(ctx).label;
    for (const [f, label] of [
      [100, '100'],
      [1000, '1k'],
      [10000, '10k'],
    ] as const)
      ctx.fillText(label, x(f) + 3, H - 4);
    (['l', 'r'] as const).forEach((side, i) => {
      const db = passiveCurve(params, side, FREQS);
      ctx.beginPath();
      db.forEach((d, k) => {
        const px = (k / (FREQS.length - 1)) * cw;
        if (k === 0) ctx.moveTo(px, y(d));
        else ctx.lineTo(px, y(d));
      });
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `${COLORS[i]}33`;
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = COLORS[i] as string;
      ctx.lineWidth = 2;
      if (i === 1) ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS[i] as string;
      ctx.fillText(names[i] as string, 8 + i * 44, 13);
    });
  }, [params, cw, names]);

  const side = (s: 'l' | 'r', i: number) => {
    const follows = s === 'r' && link;
    // (a side that follows shows the settings it plays: the first side's)
    const src = follows ? 'l' : s;
    return (
      <section key={s} className={`passive-side${follows ? ' follows' : ''}`}>
        <div className="passive-side-head">
          <span>{names[i]}</span>
          {follows ? <small>follows {names[0]}</small> : null}
        </div>
        <div className="passive-bands">
          {[1, 2, 3, 4].map((k) => {
            const mode = Math.round(v(`${src}${k}mode`));
            const shelf = Math.round(v(`${src}${k}shape`)) === 0;
            const p = (id: string) => def?.params.find((d) => d.id === `${src}${k}${id}`);
            const gain = p('gain');
            const widthDef = p('width');
            const mDef = p('mode');
            const sDef = p('shape');
            const fDef = p('freq');
            return (
              <div key={k} className={`passive-band${mode === 1 ? ' out' : ''}`}>
                <span className="muted passive-band-name">{PASSIVE_BAND_NAMES[k - 1]}</span>
                <div className="passive-switches">
                  {mDef ? knob(mDef, v(mDef.id), 'Boost/Cut', COLORS[i]) : null}
                  {sDef ? knob(sDef, v(sDef.id), shelf ? 'Shelf' : 'Bell', COLORS[i]) : null}
                </div>
                {fDef ? knob(fDef, v(fDef.id), 'Freq', COLORS[i], 40) : null}
                <div className="passive-knobs">
                  {gain ? knob(gain, v(gain.id), 'Gain', COLORS[i]) : null}
                  {widthDef ? knob(widthDef, v(widthDef.id), 'Width', COLORS[i]) : null}
                </div>
              </div>
            );
          })}
        </div>
        <div className="passive-filters">
          {(['hp', 'lp'] as const).map((f) => {
            const d = def?.params.find((x) => x.id === `${src}${f}`);
            return d ? (
              <span key={f} className="passive-filter">
                {knob(d, v(d.id), f === 'hp' ? 'High-pass' : 'Low-pass', COLORS[i], 34)}
              </span>
            ) : null;
          })}
          {(() => {
            const t = def?.params.find((x) => x.id === `${src}trim`);
            return t ? knob(t, v(t.id), 'Trim', COLORS[i]) : null;
          })()}
        </div>
      </section>
    );
  };

  return (
    <div className="passive-eq" style={{ width }}>
      <div className="display passive-display">
        <canvas ref={ref} role="img" aria-label="Passive EQ curve" style={{ display: 'block', width: cw, height: H }} />
      </div>
      <div className="passive-middle">
        <button
          type="button"
          className={`passive-key${link ? ' on' : ''}`}
          aria-pressed={link}
          onClick={() => set({ link: link ? 0 : 1 }, `Passive EQ: link ${link ? 'off' : 'on'}`)}
        >
          <i aria-hidden="true" />
          Link
        </button>
        <div className="passive-keys" role="radiogroup" aria-label="Left and right, or middle and side">
          {['Left/Right', 'Mid/Side'].map((m, j) => (
            // biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={(ms ? 1 : 0) === j}
              className={`passive-key${(ms ? 1 : 0) === j ? ' on' : ''}`}
              onClick={() => set({ stereo: j }, `Passive EQ: ${m}`)}
            >
              <i aria-hidden="true" />
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className={`passive-sides${stacked ? ' stacked' : ''}${pairs ? ' pairs' : ''}`}>
        {side('l', 0)}
        {side('r', 1)}
      </div>
    </div>
  );
}
