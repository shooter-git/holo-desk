/**
 * A setting of names in a plugin's window, drawn as its panel would have it. On a channel strip (a
 * console's or a modern one's): square keys with their names on them, lit when in; more names a stepped
 * rotary (a console's) or a readout that opens a menu. On hardware: On and Off a lamp button to press (a
 * bat-handle toggle on an amp or an enamel panel; both rendered in Blender), a few names keys with a
 * light over the one chosen, more names a stepped rotary with them printed around it. On an instrument's quiet page: a switch,
 * pills, a readout.
 */
import type { ParamDef } from '@holo/session';
import { ChevronDown } from 'lucide-react';
import { useContext } from 'react';
import { Knob } from './controls.tsx';
import { PanelContext } from './knob-faces.tsx';
import { openMenuAt } from './menu.tsx';
import batDown from './renders/bat-down.webp';
import batMid from './renders/bat-mid.webp';
import batUp from './renders/bat-up.webp';
import lampOff from './renders/lamp.webp';
import lampLit from './renders/lamp-lit.webp';

/** A bat-handle's throws, rendered (tools/renders/parts.py). */
const BAT = { up: batUp, mid: batMid, down: batDown };

interface Props {
  skin: string;
  def: ParamDef;
  value: number;
  onBegin: () => void;
  onEnd: () => void;
  onChange: (v: number) => void;
  label?: string;
}

const SOFT = new Set(['stage']);
const SQUARE = new Set(['console', 'studio']);
const TOGGLES = new Set(['amp', 'industrial']);

export function PanelChoice({ skin, def, value, onBegin, onEnd, onChange, label }: Props) {
  const options = def.options ?? [];
  const at = Math.round(value);
  const name = label ?? def.name;
  // (in a narrow column a rotary's names, printed round it, would run into its neighbours)
  const tight = useContext(PanelContext)?.tight === true;
  const set = (v: number) => {
    if (v === at) return;
    onBegin();
    onChange(v);
    onEnd();
  };
  const onOff = options.length === 2 && options[0] === 'Off' && options[1] === 'On';
  const short = options.join('').length <= 22;
  const soft = SOFT.has(skin);
  const square = SQUARE.has(skin);
  // (five short names are keys too: a tape's characters)
  const keys = (options.length <= 4 && short) || (options.length === 5 && options.join('').length <= 26);
  if (onOff && square)
    // a key with its name on it, lit when in
    return (
      <div className="knob sq-one">
        <button
          type="button"
          className={`sq-key${at === 1 ? ' on' : ''}`}
          aria-pressed={at === 1}
          title={`${name}: ${options[at]}`}
          onClick={() => set(at === 1 ? 0 : 1)}
        >
          {/* (a band's switch, unnamed under its band's name, says In) */}
          {name || 'In'}
        </button>
      </div>
    );
  if (keys && square)
    return (
      <div className="knob sq-group">
        <div className="sq-row" role="radiogroup" aria-label={name}>
          {options.map((o, i) => (
            // biome-ignore lint/a11y/useSemanticElements: a strip's keys, as a radio group
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={i === at}
              className={`sq-key${i === at ? ' on' : ''}`}
              onClick={() => set(i)}
            >
              {o}
            </button>
          ))}
        </div>
        <span className="knob-label">{name}</span>
      </div>
    );
  if (onOff && soft)
    return (
      <div className="knob panel-switch">
        <button
          type="button"
          role="switch"
          aria-checked={at === 1}
          aria-label={name}
          className={`switch${at === 1 ? ' on' : ''}`}
          onClick={() => set(at === 1 ? 0 : 1)}
        >
          <i />
        </button>
        <span className="knob-label">{name}</span>
      </div>
    );
  if ((onOff || (options.length <= 3 && short)) && TOGGLES.has(skin))
    return (
      <Bat
        name={name}
        options={onOff ? ['On', 'Off'] : options}
        at={onOff ? 1 - at : at}
        pick={(i) => set(onOff ? 1 - i : i)}
      />
    );
  if (onOff)
    return (
      <div className="knob plate-switch">
        <button
          type="button"
          className={`plate-lamp${at === 1 ? ' on' : ''}`}
          aria-pressed={at === 1}
          aria-label={name}
          title={`${name}: ${options[at]}`}
          onClick={() => set(at === 1 ? 0 : 1)}
        >
          {/* a lamp button, rendered; lit, its lens takes the panel's lamp color */}
          <img src={at === 1 ? lampLit : lampOff} alt="" draggable={false} />
          {at === 1 && <i className="lamp-tint" aria-hidden="true" />}
        </button>
        <span className="knob-label">{name}</span>
      </div>
    );
  if (keys && skin !== 'amp')
    return (
      <div className={`knob ${soft ? 'panel-pills' : 'plate-keys'}`}>
        <div className={soft ? 'pills' : 'plate-keyrow'} role="radiogroup" aria-label={name}>
          {options.map((o, i) => (
            // biome-ignore lint/a11y/useSemanticElements: a panel's keys, as a radio group
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={i === at}
              className={`${soft ? 'pill' : 'plate-key'}${i === at ? ' on' : ''}`}
              onClick={() => set(i)}
            >
              {soft ? null : <i aria-hidden="true" />}
              {o}
            </button>
          ))}
        </div>
        <span className="knob-label">{name}</span>
      </div>
    );
  if (!soft && skin !== 'studio' && !tight && options.length <= 13)
    // a stepped rotary, its names printed around it where they're short
    return (
      <div className="knob panel-rotary">
        <Knob def={def} value={value} onBegin={onBegin} onEnd={onEnd} onChange={onChange} size={38} label={name} />
      </div>
    );
  return (
    <div className="knob plate-menu">
      <button
        type="button"
        className="plate-readout"
        aria-haspopup="menu"
        aria-label={`${name}: ${options[at] ?? at}`}
        onClick={(e) =>
          openMenuAt(
            e.currentTarget,
            options.map((o, i) => ({ label: o, checked: i === at, focus: i === at, onSelect: () => set(i) })),
          )
        }
      >
        <span className="grow">{options[at] ?? at}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <span className="knob-label">{name}</span>
    </div>
  );
}

/** A chrome bat-handle toggle: up for the first name, down for the last (the middle, a third). */
function Bat({
  name,
  options,
  at,
  pick,
}: {
  name: string;
  options: readonly string[];
  at: number;
  pick: (i: number) => void;
}) {
  // (Boost up and Cut down, as a panel has them: names that run from cut to boost turned over)
  const flip = options.at(-1) === 'Boost';
  const shown = flip ? [...options].reverse() : [...options];
  const here = flip ? options.length - 1 - at : at;
  const choose = (i: number) => pick(flip ? options.length - 1 - i : i);
  const pos: keyof typeof BAT =
    (shown.length === 3 ? (['up', 'mid', 'down'] as const)[here] : here === 0 ? 'up' : 'down') ?? 'mid';
  return (
    <div className="knob bat-wrap">
      <div className="bat" role="radiogroup" aria-label={name}>
        <button
          type="button"
          className="bat-switch"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => choose((here + 1) % shown.length)}
        >
          <img src={BAT[pos]} alt="" draggable={false} />
        </button>
        <div className={`bat-names n${shown.length}`}>
          {shown.map((o, i) => (
            // biome-ignore lint/a11y/useSemanticElements: a toggle's positions, as a radio group
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={i === here}
              className={i === here ? 'on' : ''}
              onClick={() => choose(i)}
            >
              {o}
            </button>
          ))}
        </div>
      </div>
      <span className="knob-label">{name}</span>
    </div>
  );
}
