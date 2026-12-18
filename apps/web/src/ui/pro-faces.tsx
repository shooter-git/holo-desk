/**
 * Faces laid out as their hardware would be, for the windows that lead: the Punch Compressor (its
 * gain-reduction lights over a lit row of ratios, chunky buttons with their lights, four big skirted
 * knobs under engraved brackets) and the Bus Compressor (its level knobs left, its needle in the middle
 * with its stepped times under it, its filter, mix and fade right).
 */
import { type Plugin, paramValue, pluginDef } from '@holo/session';
import { type ReactNode, useEffect, useRef } from 'react';
import { engine } from '../audio/engine.ts';
import { EchoLoomFace } from './echo-loom-face.tsx';
import { useSize } from './frame.ts';
import { KilnFace } from './kiln-face.tsx';
import { GeodeFace } from './geode-face.tsx';
import { HearthFace } from './HearthFace.tsx';
import { BusCompView, PunchLights } from './MoreFxViews.tsx';
import { OrbitFace } from './OrbitFace.tsx';
import { GrLeds } from './pro-parts.tsx';
import { WreckerFace } from './wrecker-face.tsx';

export interface FaceProps {
  target: string;
  plugin: Plugin;
  /** A setting's control: its knob (at a size) or its names, as the window draws them. */
  setting: (id: string, size: number, label?: string) => ReactNode;
  /** Sets settings at once, as one step. */
  set: (params: Record<string, number>, label: string) => void;
}

/** A key's lights: one beside each of its states, lit at the one it's in (each a press to go there). */
function HwStates({ states, at, onPick }: { states: readonly string[]; at: number; onPick: (i: number) => void }) {
  return (
    <div className="hw-states">
      {states.map((s, i) => (
        <button key={s} type="button" className={`hw-state${i === at ? ' on' : ''}`} onClick={() => onPick(i)}>
          <i />
          {s}
        </button>
      ))}
    </div>
  );
}

const RATIO_NAMES = ['1:1', '1.5', '2', '3', '4', '6', '8', '10', '20', 'Brick'];

/**
 * The Punch Compressor laid out on a grid as its hardware is: its name; its gain-reduction lights over
 * its lit ratios; its keys in a row along one line, each key's lights over it; four big knobs under
 * their names and the blend; its detector's knobs and its saturation lights along the foot.
 */
export function PunchFace({ target, plugin, setting, set }: FaceProps) {
  useEffect(() => engine.watchPlugin(target, plugin.id), [target, plugin.id]);
  const v = (id: string) => Math.round(paramValue('punchcomp', plugin.params, id));
  const ratio = v('ratio');
  const keys = [
    { id: 'opto', label: 'Optical', states: ['Off', 'Cell 1', 'Cell 2'] },
    { id: 'link', label: 'Link', states: ['Linked', 'Summed', 'Dual'] },
    { id: 'listen', label: 'Listen', states: ['Off', 'On'] },
  ];
  return (
    <div className="punch-face">
      <div className="punch-top">
        <div className="punch-logo">
          <span>Punch</span>
          <small>Character compressor</small>
        </div>
        <div className="punch-gr">
          <GrLeds target={target} />
        </div>
        <div className="punch-ratio">
          <div className="ratio-row" role="radiogroup" aria-label="Ratio">
            {RATIO_NAMES.map((r, i) => (
              // biome-ignore lint/a11y/useSemanticElements: a row of lit ratios, as a radio group
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={i === ratio}
                className={`ratio-led${i === ratio ? ' on' : ''}${i === 9 ? ' brick' : ''}`}
                onClick={() => set({ ratio: i }, `Punch Compressor: ratio ${r}`)}
              >
                <span>{r}</span>
                <i />
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="hw-btn punch-key-ratio"
          onClick={() => set({ ratio: (ratio + 1) % RATIO_NAMES.length }, 'Punch Compressor: ratio')}
        >
          Ratio
        </button>
        {keys.map((k, n) => {
          const at = v(k.id);
          return [
            <div key={`${k.id}s`} className={`punch-states k${n}`}>
              <HwStates
                states={k.states}
                at={at}
                onPick={(i) => set({ [k.id]: i }, `Punch Compressor: ${k.label.toLowerCase()}`)}
              />
            </div>,
            <button
              key={k.id}
              type="button"
              className={`hw-btn punch-key k${n}`}
              aria-label={`${k.label}: next`}
              onClick={() => set({ [k.id]: (at + 1) % k.states.length }, `Punch Compressor: ${k.label.toLowerCase()}`)}
            >
              {k.label}
            </button>,
          ];
        })}
      </div>
      <div className="punch-knobs">
        {(['input', 'attack', 'release', 'output'] as const).map((id) => (
          <div key={id} className="punch-knob">
            <span className="punch-name">{id}</span>
            {setting(id, 78, '')}
          </div>
        ))}
        <div className="punch-knob small">
          <span className="punch-name">Blend</span>
          {setting('blend', 44, '')}
        </div>
      </div>
      <div className="punch-sub">
        <span className="punch-sub-title">Detector</span>
        <div className="punch-sub-knobs">
          {setting('snap', 34)}
          {setting('detHp', 34, 'Low cut')}
          {setting('detGain', 34, 'Band')}
          {setting('detFreq', 34, 'Band freq')}
          {setting('detWidth', 34, 'Band width')}
        </div>
        <span className="punch-sub-title">Saturation</span>
        <div className="punch-sub-knobs sat">
          {setting('saturation', 34, 'Drive')}
          <PunchLights target={target} plugin={plugin} />
        </div>
      </div>
    </div>
  );
}

export function BusFace({ target, plugin, setting }: FaceProps) {
  const fade = paramValue('buscomp', plugin.params, 'fade') >= 0.5;
  void pluginDef;
  // (its needle as wide as the face lets it be: a phone's face is narrower than the meter's own width)
  const face = useRef<HTMLDivElement>(null);
  const { w } = useSize(face);
  return (
    <div className="bus-face" ref={face}>
      <div className="bus-side">
        {setting('threshold', 70)}
        {setting('makeup', 54, 'Make-up')}
      </div>
      <div className="bus-center">
        <div className="bus-meter">
          <BusCompView target={target} plugin={plugin} width={w ? Math.min(330, w - 36) : 330} />
        </div>
        <span className="label-bar">Compression</span>
        <div className="bus-steps">
          {setting('attack', 40)}
          {setting('release', 40)}
          {setting('ratio', 40)}
        </div>
      </div>
      <div className="bus-side">
        {setting('scFilter', 44, 'S/C filter')}
        {setting('mix', 54)}
        <div className={`bus-fade${fade ? ' on' : ''}`}>
          {setting('fade', 0, 'Auto fade')}
          {setting('rate', 34, 'Rate')}
        </div>
      </div>
    </div>
  );
}

/** The faces that lay their windows out as hardware, by plugin type. */
export const PRO_FACES: Record<string, (p: FaceProps) => ReactNode> = {
  punchcomp: PunchFace,
  buscomp: BusFace,
  kiln: KilnFace,
  echoloom: EchoLoomFace,
  geode: GeodeFace,
  hearth: HearthFace,
  orbit: OrbitFace,
  wrecker: WreckerFace,
};
