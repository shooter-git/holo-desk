/**
 * The metronome button, and what it sounds like: a click toggles it; a right-click (or a finger held
 * on it) opens its sound, volume and count-in. Settings › Metronome has the same controls (on a phone,
 * which has no metronome button, it's the only place).
 */
import type { ClickSound } from '@holo/engine';
import { Metronome } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { setMetronomeLevel, setMetronomeSound, syncMetronome, toggleMetronome } from '../app/actions.ts';
import { openSettings, store, useApp } from '../app/store.ts';
import { companion } from '../audio/companion.ts';
import { playsClickSounds } from '../audio/engine-features.ts';
import { ButtonPanel } from './button-panel.tsx';

const SOUNDS: [ClickSound, string][] = [
  ['beep', 'Beep'],
  ['wood', 'Woodblock'],
  ['stick', 'Sticks'],
  ['soft', 'Soft'],
];

const COUNT_IN: [number, string][] = [
  [0, 'Off'],
  [1, '1 bar'],
  [2, '2 bars'],
];

/**
 * The metronome's sound, volume and count-in (each choice heard as it's made). `inSettings`: in
 * Settings › Metronome, where Off and On turn it off and on; the button's menu has a checkbox for it.
 */
export function MetronomeSettings({ inSettings = false }: { inSettings?: boolean }) {
  const on = useApp((s) => s.metronome);
  const engine = useSyncExternalStore(companion.subscribe, companion.snapshot);
  // the studio plays through an HO[LO] Engine from before the sounds: say so, rather than seem broken
  const beepOnly = engine.device !== null && !playsClickSounds(engine.version);
  const sound = useApp((s) => s.metronomeSound);
  const level = useApp((s) => s.metronomeLevel);
  const countIn = useApp((s) => s.countIn);
  const volume = Math.round(level * 100);
  // in Settings, each part under a heading as the other pages' are; in the button's menu, quieter
  const heading = inSettings ? 'label' : 'muted';
  const slider = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // React's onChange is every step of a drag; the element's own change is the slider let go (or a key's
    // step): then a click plays at the new level
    const el = slider.current;
    const hear = () => syncMetronome(true);
    el?.addEventListener('change', hear);
    return () => el?.removeEventListener('change', hear);
  }, []);
  return (
    <div className="vstack metro-settings">
      {inSettings ? (
        // the same switch as the button and K
        <div className="hstack">
          <div className="seg" role="radiogroup" aria-label="Metronome">
            {/* biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group */}
            <button
              type="button"
              role="radio"
              aria-checked={!on}
              className={`btn${on ? '' : ' on'}`}
              onClick={() => {
                if (on) toggleMetronome();
              }}
            >
              Off
            </button>
            {/* biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group */}
            <button
              type="button"
              role="radio"
              aria-checked={on}
              className={`btn${on ? ' on' : ''}`}
              onClick={() => {
                if (!on) toggleMetronome();
              }}
            >
              On
            </button>
          </div>
          <span className="muted">Click while playing</span>
          <kbd>K</kbd>
        </div>
      ) : (
        <label className="hstack">
          <input type="checkbox" checked={on} onChange={toggleMetronome} />
          Click while playing
          <kbd>K</kbd>
        </label>
      )}
      <div className="vstack">
        <span className={heading}>Sound</span>
        <div className="seg" role="radiogroup" aria-label="Metronome sound">
          {SOUNDS.map(([s, name]) => (
            // biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={sound === s}
              className={`btn${sound === s ? ' on' : ''}`}
              onClick={() => setMetronomeSound(s)}
            >
              {name}
            </button>
          ))}
        </div>
        {beepOnly && (
          <span className="engine-stale" role="status">
            HO[LO] Engine on this computer ({engine.version || 'an older one'}) is from before these sounds, so it plays
            the beep whichever is chosen. Quit it and start the new one:{' '}
            <button type="button" className="btn ghost" onClick={() => openSettings('audio')}>
              Settings › Audio
            </button>{' '}
            has its download.
          </span>
        )}
      </div>
      <label className="vstack">
        <span className="hstack">
          <span className={`${heading} grow`}>Volume</span>
          <span className="mono">{volume}%</span>
        </span>
        <input
          ref={slider}
          type="range"
          min={0}
          max={100}
          value={volume}
          aria-label="Metronome volume"
          style={{ accentColor: '#5cb8ff' }}
          onChange={(e) => setMetronomeLevel(Number(e.currentTarget.value) / 100)}
        />
      </label>
      <div className="vstack">
        <span className={heading}>Count-in when recording</span>
        <div className="seg" role="radiogroup" aria-label="Count-in when recording">
          {COUNT_IN.map(([bars, name]) => (
            // biome-ignore lint/a11y/useSemanticElements: the studio's segmented buttons, as a radio group
            <button
              key={bars}
              type="button"
              role="radio"
              aria-checked={countIn === bars}
              className={`btn${countIn === bars ? ' on' : ''}`}
              onClick={() => store.set({ countIn: bars })}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The metronome button in the control bar: a click toggles it, a right-click or long press opens its settings. */
export function MetronomeButton({ className, title }: { className: string; title: string }) {
  const on = useApp((s) => s.metronome);
  return (
    <ButtonPanel
      className={`${className}${on ? ' on' : ''}`}
      title={`${title}. Right-click for its sound, volume and count-in`}
      label={title}
      pressed={on}
      onPress={toggleMetronome}
      icon={<Metronome />}
      heading="Metronome"
    >
      <MetronomeSettings />
    </ButtonPanel>
  );
}
