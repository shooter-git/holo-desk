/**
 * Settings › MIDI › Controls: every MIDI learn mapping, this song's and this device's, each with its
 * controller, its message, what it moves and how: the stretch of the travel it covers, the other way
 * round, pickup, an endless encoder's steps, a button's way, and whether the message is played too.
 */
import { type MidiMapping, midiMessageWords } from '@holo/session';
import { useState } from 'react';
import {
  changeMapping,
  controlName,
  learn,
  learningNow,
  STUDIO_CONTROLS,
  songMappings,
  studioMappings,
  useMidiLearn,
} from '../app/midi-learn.ts';
import { useApp } from '../app/store.ts';

export function MidiControls() {
  useMidiLearn();
  const project = useApp((s) => s.project);
  const [role, setRole] = useState(STUDIO_CONTROLS[0]?.param ?? 'selected:volume');
  const song = songMappings(project);
  const studio = studioMappings();
  const waiting = learningNow();
  return (
    <section className="vstack midi-controls">
      <div className="label">Controls</div>
      <span className="muted">
        A knob, fader or button on your controller can move a control: right-click the control (or hold a finger on it)
        and choose Learn MIDI control, then move it. This song’s controls are kept with the song; the studio’s work in
        every song, on this device.
      </span>
      <div className="hstack learn-studio">
        <select
          className="select"
          value={role}
          aria-label="A studio control to learn"
          onChange={(e) => setRole(e.target.value)}
        >
          {STUDIO_CONTROLS.map((c) => (
            <option key={c.param} value={c.param}>
              {c.name}
            </option>
          ))}
        </select>
        <button type="button" className="btn" onClick={() => learn({ target: 'studio', param: role })}>
          {waiting?.target === 'studio' && waiting.param === role ? 'Move a control…' : 'Learn'}
        </button>
      </div>
      <div className="list boxed">
        {!song.length && !studio.length && <div className="list-item muted">No controls mapped yet.</div>}
        {song.map((m, i) => (
          <MappingRow key={`song${i}`} m={m} where="This song" name={controlName(project, m)} />
        ))}
        {studio.map((m, i) => (
          <MappingRow key={`studio${i}`} m={m} where="This device" name={controlName(project, m)} />
        ))}
      </div>
    </section>
  );
}

const percent = (u: number | undefined, fallback: number) => Math.round((u ?? fallback) * 100);

function MappingRow({ m, where, name }: { m: MidiMapping; where: string; name: string }) {
  const set = (patch: Partial<MidiMapping>) => {
    const next: MidiMapping = { ...m, ...patch };
    for (const k of Object.keys(patch) as (keyof MidiMapping)[])
      if (patch[k] === undefined || patch[k] === false) delete next[k];
    changeMapping(m, next);
  };
  const range = (which: 'min' | 'max', text: string) => {
    const n = Number(text);
    if (!Number.isFinite(n)) return;
    const u = Math.max(0, Math.min(100, n)) / 100;
    set({ [which]: (which === 'min' && u === 0) || (which === 'max' && u === 1) ? undefined : u });
  };
  const words = midiMessageWords(m);
  return (
    <div className="list-item mapping" style={{ cursor: 'default' }}>
      <div className="hstack mapping-head">
        <span className="strong">{words}</span>
        <span className="grow mapping-target">→ {name}</span>
        <span className="meta">{where}</span>
        <button type="button" className="btn small" onClick={() => changeMapping(m, null)}>
          Forget
        </button>
      </div>
      <div className="mapping-opts">
        <label>
          Min
          <input
            key={`min${m.min ?? 0}`}
            className="input"
            type="number"
            min={0}
            max={100}
            defaultValue={percent(m.min, 0)}
            aria-label={`${words}: lowest, in percent of the travel`}
            onBlur={(e) => range('min', e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          %
        </label>
        <label>
          Max
          <input
            key={`max${m.max ?? 1}`}
            className="input"
            type="number"
            min={0}
            max={100}
            defaultValue={percent(m.max, 1)}
            aria-label={`${words}: highest, in percent of the travel`}
            onBlur={(e) => range('max', e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          %
        </label>
        <label>
          <input type="checkbox" checked={!!m.invert} onChange={(e) => set({ invert: e.target.checked })} />
          Invert
        </label>
        <label title="Moves the control only once the knob has passed where it is, so nothing jumps">
          <input type="checkbox" checked={!!m.pickup} onChange={(e) => set({ pickup: e.target.checked })} />
          Pickup
        </label>
        {m.message === 'cc' && (
          <select
            className="select"
            value={m.relative ?? ''}
            aria-label={`${words}: an absolute knob or an endless encoder`}
            onChange={(e) =>
              set({ relative: e.target.value === 'twos' || e.target.value === 'offset' ? e.target.value : undefined })
            }
          >
            <option value="">Absolute</option>
            <option value="twos">Relative (two’s complement)</option>
            <option value="offset">Relative (binary offset)</option>
          </select>
        )}
        <select
          className="select"
          value={m.button ?? ''}
          aria-label={`${words}: a knob or a button`}
          onChange={(e) =>
            set({ button: e.target.value === 'toggle' || e.target.value === 'momentary' ? e.target.value : undefined })
          }
        >
          <option value="">{m.message === 'note' ? 'Button: toggle' : 'Knob or fader'}</option>
          <option value="toggle">Button: toggle</option>
          <option value="momentary">Button: momentary</option>
        </select>
        <label title="The message also plays the instrument (else the control uses it up)">
          <input type="checkbox" checked={!!m.through} onChange={(e) => set({ through: e.target.checked })} />
          Also play it
        </label>
      </div>
    </div>
  );
}
