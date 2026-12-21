/**
 * Transpose song…: the whole song up or down, or into a chosen key, in one undo step. The notes of
 * every pitched track, the key and its changes, the chord symbols and the keys MIDI effects are set to
 * move together; drums stay. What it will do, leave alone and warn of is shown before it's applied,
 * worked out by the same edit the agent's song_set and `holo transpose` make (transposeSong).
 */
import {
  keyWithin,
  semitonesTo,
  TRANSPOSE_MOST,
  type TransposeOptions,
  transposeLabel,
  transposeRefusal,
  transposeSong,
} from '@holo/agent/edits';
import { type KeyMode, type KeyPoint, keysOf, keyText, keyTonic, parseKey } from '@holo/session';
import { ArrowDownUp, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { apply } from '../app/actions.ts';
import { kitMapNow } from '../app/note-view.ts';
import { store, toast, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

type How = 'by' | 'to';
type Way = 'near' | 'up' | 'down';
type Part = 'notes' | 'key' | 'chords' | 'effects';

const PARTS: { id: Part; label: string }[] = [
  { id: 'notes', label: 'Notes on pitched tracks' },
  { id: 'key', label: 'The key and its changes' },
  { id: 'chords', label: 'Chord symbols' },
  { id: 'effects', label: 'MIDI effects’ keys (Harmonizer, Scale Quantizer, Chord Trigger, Pitch Correction)' },
];

const signed = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)}`;
const list = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/** A key point moved by semitones, as the edit spells it (sharps at six unless flats are asked for). */
const keyMovedBy = (first: KeyPoint, semitones: number, flat: boolean): string =>
  keyText({ fifths: keyWithin(first.fifths + 7 * semitones, flat ? 'flat' : 'sharp'), mode: first.mode });

/** The tonics a key is chosen from, each spelled within six sharps or flats in the mode (D♭ major, C♯ minor). */
const TONICS: Record<'major' | 'minor', string[]> = {
  major: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'],
  minor: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'],
};
const tonicsOf = (mode: KeyMode | undefined) =>
  TONICS[mode === 'minor' || mode === 'dorian' || mode === 'phrygian' || mode === 'locrian' ? 'minor' : 'major'];
const pcOf = (k: Pick<KeyPoint, 'fifths' | 'mode'>): number => {
  const tonic = parseKey(`${keyTonic(k)} major`);
  return ((((tonic?.fifths ?? 0) * 7) % 12) + 12) % 12;
};

export function TransposeSongDialog() {
  const project = useApp((s) => s.project);
  const first = project ? keysOf(project)[0] : undefined;
  const [how, setHow] = useState<How>('by');
  const [by, setBy] = useState(2);
  // (to begin with, a tone up)
  const [toTonic, setToTonic] = useState<string>(
    () => tonicsOf(first?.mode)[first ? (pcOf(first) + 2) % 12 : 2] ?? 'D',
  );
  const [way, setWay] = useState<Way>('near');
  const [flat, setFlat] = useState(false);
  const [off, setOff] = useState<Set<Part>>(() => new Set());
  const [lines, setLines] = useState(false);

  const plan = useMemo(() => {
    if (!project) return null;
    const options: TransposeOptions = Object.fromEntries([...off].map((p) => [p, false]));
    let semitones = by;
    if (how === 'to') {
      const from = keysOf(project)[0];
      const chosen = from ? parseKey(`${toTonic} ${from.mode}`) : null;
      if (!chosen) return { error: 'The song has no key to move from: transpose it by semitones instead' };
      const to = { ...chosen, fifths: keyWithin(chosen.fifths, chosen.fifths < 0 ? 'flat' : 'sharp') };
      try {
        semitones = semitonesTo(project, to, way);
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
      options.to = to;
    } else options.spell = flat ? 'flat' : 'sharp';
    options.lines = lines;
    const made = transposeSong(project, semitones, options, (t) => kitMapNow(t.instrument));
    return { semitones, ...made };
  }, [project, how, by, toTonic, way, flat, off, lines]);

  if (!project || !plan) return null;
  const close = () => store.set({ dialog: null });
  const report = 'report' in plan ? plan.report : null;
  const refusal = report ? transposeRefusal(report) : null;
  const error = 'error' in plan ? plan.error : refusal;
  // (recordings read as one line, which the Notes view's shift can move)
  const lineCount = project.tracks
    .filter((t) => t.kind === 'audio')
    .flatMap((t) => t.regions)
    .filter((r) => r.audio?.notes?.mode === 'mono' && r.audio.notes.n.length).length;
  // (a key at six sharps or six flats: which it's written as)
  const sixes = !!first && how === 'by' && keyMovedBy(first, by, false) !== keyMovedBy(first, by, true);
  const notes = report?.moved.reduce((n, m) => n + m.notes, 0) ?? 0;
  const go = () => {
    if (!report || !('ops' in plan) || !plan.ops.length || refusal) return;
    const label = transposeLabel(report);
    close();
    if (apply(plan.ops, label)) toast(label);
  };
  return (
    <Dialog
      title="Transpose song"
      className="transpose-song"
      footer={
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!!error || !report || !('ops' in plan) || !plan.ops.length}
            onClick={go}
          >
            <ArrowDownUp /> {report ? transposeLabel(report) : 'Transpose'}
          </button>
        </>
      }
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a pair of buttons, as the studio's other choices of two are */}
      <div className="seg transpose-how" role="group" aria-label="How far">
        <button
          type="button"
          className={`btn${how === 'by' ? ' on' : ''}`}
          aria-pressed={how === 'by'}
          onClick={() => setHow('by')}
        >
          By semitones
        </button>
        <button
          type="button"
          className={`btn${how === 'to' ? ' on' : ''}`}
          aria-pressed={how === 'to'}
          disabled={!first}
          title={first ? undefined : 'The song has no key: transpose it by semitones'}
          onClick={() => setHow('to')}
        >
          To a key
        </button>
      </div>
      {how === 'by' ? (
        <label className="transpose-row">
          <span>By</span>
          <select className="select" value={by} onChange={(e) => setBy(Number(e.target.value))} aria-label="Semitones">
            {Array.from({ length: TRANSPOSE_MOST * 2 + 1 }, (_, i) => TRANSPOSE_MOST - i)
              .filter((n) => n !== 0)
              .map((n) => (
                <option key={n} value={n}>
                  {signed(n)}
                  {first
                    ? ` (${keyMovedBy(first, n, flat)}${Math.abs(n) === 12 ? `, an octave ${n > 0 ? 'higher' : 'lower'}` : ''})`
                    : ''}
                </option>
              ))}
          </select>
        </label>
      ) : (
        <div className="transpose-row">
          <label className="transpose-row">
            <span>To</span>
            <select className="select" value={toTonic} onChange={(e) => setToTonic(e.target.value)} aria-label="Key">
              {tonicsOf(first?.mode).map((k) => (
                <option key={k} value={k}>
                  {k} {first?.mode}
                </option>
              ))}
            </select>
          </label>
          {/* biome-ignore lint/a11y/useSemanticElements: a choice of three, as the studio's other small choices are */}
          <div className="seg" role="group" aria-label="Which way">
            {(['near', 'up', 'down'] as const).map((w) => (
              <button
                key={w}
                type="button"
                className={`btn${way === w ? ' on' : ''}`}
                aria-pressed={way === w}
                onClick={() => setWay(w)}
              >
                {w === 'near' ? 'Nearer' : w === 'up' ? 'Up' : 'Down'}
              </button>
            ))}
          </div>
        </div>
      )}
      {how === 'to' && report && (
        <p className="transpose-what">
          {signed(report.semitones)}
          {report.to ? ` (${report.from} → ${report.to})` : ''}
        </p>
      )}
      {sixes ? (
        // biome-ignore lint/a11y/useSemanticElements: a pair of buttons, as the studio's other choices of two are
        <div className="seg transpose-how" role="group" aria-label="How the key is written">
          <button
            type="button"
            className={`btn${flat ? '' : ' on'}`}
            aria-pressed={!flat}
            onClick={() => setFlat(false)}
          >
            {first ? keyMovedBy(first, by, false) : 'Sharps'}
          </button>
          <button type="button" className={`btn${flat ? ' on' : ''}`} aria-pressed={flat} onClick={() => setFlat(true)}>
            {first ? keyMovedBy(first, by, true) : 'Flats'}
          </button>
        </div>
      ) : null}
      <fieldset className="transpose-parts">
        <legend className="label">What moves</legend>
        {PARTS.map((p) => (
          <label key={p.id} className="transpose-check">
            <input
              type="checkbox"
              checked={!off.has(p.id)}
              onChange={(e) => {
                const next = new Set(off);
                if (e.target.checked) next.delete(p.id);
                else next.add(p.id);
                setOff(next);
              }}
            />
            <span>{p.label}</span>
          </label>
        ))}
        {lineCount > 0 && (
          <label className="transpose-check">
            <input type="checkbox" checked={lines} onChange={(e) => setLines(e.target.checked)} />
            <span>
              Sung and played lines in recordings ({lineCount === 1 ? '1 region' : `${lineCount} regions`})
              <span className="hint">
                {' '}
                Shifted as the Notes view shifts a note: it changes their sound, and undo takes it back.
              </span>
            </span>
          </label>
        )}
      </fieldset>
      {error ? (
        <p className="transpose-warning error" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : (
        report && (
          <div className="transpose-report">
            <p>
              {notes
                ? `${notes.toLocaleString('en-US')} ${notes === 1 ? 'note' : 'notes'} on ${report.moved.length > 4 ? `${report.moved.length} tracks` : list(report.moved.map((m) => m.track))}`
                : 'No notes'}
              {report.chords ? `, ${report.chords} ${report.chords === 1 ? 'chord symbol' : 'chord symbols'}` : ''}
              {report.effects.length ? `, ${list(report.effects)}` : ''}
              {report.lines.length ? `, the lines of ${list(report.lines)}` : ''}.
            </p>
            {report.drums.length > 0 && <p className="hint">Left alone, as drums: {list(report.drums)}.</p>}
            {report.chordsKept.length > 0 && (
              <p className="hint">
                Left as written: {list([...new Set(report.chordsKept)].map((c) => `“${c}”`))} (
                {report.chordsKept.length}).
              </p>
            )}
            {report.recordings.length > 0 && !lines && (
              <p className="hint">Recordings keep their pitch: {list(report.recordings.map((r) => r.track))}.</p>
            )}
            {report.ranges.map((w) => (
              <p key={w} className="transpose-warning">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>{w}</span>
              </p>
            ))}
            {report.frozen.length > 0 && (
              <p className="transpose-warning">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>Frozen, playing live until frozen again: {list(report.frozen)}.</span>
              </p>
            )}
          </div>
        )
      )}
    </Dialog>
  );
}
