/**
 * The Cycle button, and where Play starts while the cycle is on: a click turns the cycle on and off;
 * a right-click (or a finger held on it) opens its panel, to have Play start at the cycle's top
 * every time (teal, the default) or from the playhead (yellow). The choice is this device's.
 */

import { Repeat } from 'lucide-react';
import { useId } from 'react';
import { setCycleFrom, toggleCycle } from '../app/actions.ts';
import { learn } from '../app/midi-learn.ts';
import { type CycleFrom, useApp } from '../app/store.ts';
import { ButtonPanel } from './button-panel.tsx';

const CHOICES: [CycleFrom, string, string][] = [
  ['top', 'At the top of the cycle', 'Play and Record start at the cycle’s start every time'],
  ['playhead', 'Where the playhead is', 'Stop, then Play carries on from there'],
];

/** The cycle on or off, and where Play starts while it's on. */
export function CycleSettings() {
  const on = useApp((s) => s.project?.cycle.on ?? false);
  const song = useApp((s) => s.project !== null);
  const from = useApp((s) => s.cycleFrom);
  const startsId = useId();
  return (
    <div className="vstack metro-settings">
      <label className="hstack">
        <input type="checkbox" checked={on} disabled={!song} onChange={toggleCycle} />
        Loop the cycle
        <kbd>C</kbd>
      </label>
      <div className="vstack">
        <span className="muted" id={startsId}>
          Play starts
        </span>
        <div className="vstack cycle-from" role="radiogroup" aria-labelledby={startsId}>
          {CHOICES.map(([value, name, line]) => (
            // biome-ignore lint/a11y/useSemanticElements: a choice with a line under it, as a radio group
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={from === value}
              className={`cycle-from-choice from-${value}${from === value ? ' on' : ''}`}
              onClick={() => setCycleFrom(value)}
            >
              <span className="dot" aria-hidden="true" />
              <span className="words">
                <b>{name}</b>
                <span>{line}</span>
              </span>
              <span className="swatch" aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="btn small" onClick={() => learn({ target: 'studio', param: 'cycle' })}>
        Learn MIDI control
      </button>
    </div>
  );
}

/** The transport's Cycle button (the studio's and the Remote's take the same colours). */
export function CycleButton() {
  const on = useApp((s) => s.project?.cycle.on ?? false);
  const top = useApp((s) => s.cycleFrom === 'top');
  return (
    <ButtonPanel
      className={`btn cycle${on ? ' on' : ''}${top ? ' top' : ''}`}
      title={`Cycle (C)${top ? ': Play starts at its top' : ''}. Right-click for where Play starts`}
      label="Cycle (C)"
      pressed={on}
      onPress={toggleCycle}
      icon={<Repeat />}
      heading="Cycle"
    >
      <CycleSettings />
    </ButtonPanel>
  );
}
