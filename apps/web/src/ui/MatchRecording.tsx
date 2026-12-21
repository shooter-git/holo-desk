/**
 * Match the song to a recording…: what the host heard in it (its tempo, or half or double; its key; where
 * its bars begin; its tuning), chosen from, with what will change said plainly before it does.
 */
import {
  linesUpClearly,
  matchRecording,
  oneTempo,
  recordingRegion,
  relativeKey,
  type TempoReading,
  TUNING_SAID,
} from '@holo/agent/edits';
import { AudioWaveform, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { matchNow, readTempo } from '../app/match-recording.ts';
import { store, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

const close = () => store.set({ dialog: null, matchRegion: null });

/** How sure a tempo choice is, in a word. */
const sureWord = (score: number) => (score >= 0.45 ? 'strong' : score >= 0.25 ? 'likely' : 'faint');

export function MatchRecordingDialog() {
  const project = useApp((s) => s.project);
  const id = useApp((s) => s.matchRegion);
  const [reading, setReading] = useState<TempoReading | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [bpm, setBpm] = useState<number | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [lineUp, setLineUp] = useState(true);
  useEffect(() => {
    if (!id) return;
    let gone = false;
    readTempo(id, setProgress, () => gone).then(
      (r) => {
        if (gone) return;
        const p = store.get().project;
        const tempo = r.steady && p && oneTempo(p) ? r.bpm : null;
        setReading(r);
        setBpm(tempo);
        setKey(r.key?.text ?? null);
        setLineUp(linesUpClearly(r, tempo ?? r.bpm));
      },
      (err) => {
        if (!gone) setFailed(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      gone = true;
    };
  }, [id]);
  if (!project || !id) return null;
  let name = 'the recording';
  try {
    const { region, track } = recordingRegion(project, id);
    name = region.name || track.name;
  } catch {
    // (taken out of the song meanwhile, by another device: there's nothing left to match)
    return null;
  }
  const single = oneTempo(project);
  let said = '';
  let problem: string | null = null;
  if (reading) {
    try {
      said = matchRecording(project, id, reading, { bpm, key, lineUp }).said;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
  }
  const choice = (label: string, detail: string, on: boolean, pick: () => void) => (
    <button key={label} type="button" className={`btn${on ? ' on' : ''}`} aria-pressed={on} onClick={pick}>
      {label}
      {detail && <span className="match-sure">{detail}</span>}
    </button>
  );
  // (the same notes with another home: what a key is most often mistaken for, so always there to choose)
  const relative = reading?.key ? relativeKey(reading.key) : null;
  const chosen = bpm ?? reading?.bpm ?? null;
  const barsHeard = reading?.alternatives.some((a) => a.firstDownbeat !== null) ?? false;
  return (
    <Dialog
      title="Match the song to this recording"
      className="match-recording"
      onClose={close}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!reading || !!problem}
            onClick={() => {
              if (reading && matchNow(id, reading, { bpm, key, lineUp })) close();
            }}
          >
            <AudioWaveform /> Match
          </button>
        </>
      }
    >
      <p className="match-name">{name}</p>
      {!reading && !failed && (
        <div role="status">
          <p className="muted">Listening for its tempo, bars and key…</p>
          <progress max={1} value={progress || undefined} aria-label="Reading the recording" />
        </div>
      )}
      {failed && (
        <p className="transpose-warning" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{failed}</span>
        </p>
      )}
      {reading && (
        <>
          <div className="match-row">
            <span className="label">Tempo</span>
            {reading.bpm === null ? (
              <p className="muted">No steady beat was heard in it.</p>
            ) : (
              <>
                {/* biome-ignore lint/a11y/useSemanticElements: a few buttons, one of them on, as the studio's other small choices are */}
                <div className="seg match-choices" role="group" aria-label="Tempo">
                  {single &&
                    reading.alternatives.map((a) =>
                      choice(`${a.bpm}`, sureWord(a.score), bpm === a.bpm, () => {
                        setBpm(a.bpm);
                        setLineUp(linesUpClearly(reading, a.bpm));
                      }),
                    )}
                  {choice('Leave the tempo', '', bpm === null, () => setBpm(null))}
                </div>
                {!single && (
                  <p className="muted">
                    It sounds like {reading.bpm} BPM, but the song changes tempo, so it can’t take one from a recording.
                  </p>
                )}
                {single && !reading.steady && (
                  <p className="muted">
                    It’s played freely{reading.range ? `, about ${reading.range[0]}–${reading.range[1]} BPM` : ''}: the
                    bars will drift from it.
                  </p>
                )}
              </>
            )}
          </div>
          <div className="match-row">
            <span className="label">Key</span>
            {reading.key ? (
              // biome-ignore lint/a11y/useSemanticElements: a few buttons, one of them on, as the studio's other small choices are
              <div className="seg match-choices" role="group" aria-label="Key">
                {choice(reading.key.text, reading.keySure ? 'clear' : 'perhaps', key === reading.key.text, () =>
                  setKey(reading.key?.text ?? null),
                )}
                {!reading.keySure &&
                  reading.keyRunnerUp &&
                  choice(reading.keyRunnerUp.text, 'perhaps', key === reading.keyRunnerUp.text, () =>
                    setKey(reading.keyRunnerUp?.text ?? null),
                  )}
                {relative &&
                  !(!reading.keySure && reading.keyRunnerUp?.text === relative) &&
                  choice(relative, 'same notes', key === relative, () => setKey(relative))}
                {choice('Leave the key', '', key === null, () => setKey(null))}
              </div>
            ) : (
              <p className="muted">Nothing pitched was held long enough to say.</p>
            )}
          </div>
          {barsHeard && chosen !== null && (
            <label className="transpose-check">
              <input type="checkbox" checked={lineUp} onChange={(e) => setLineUp(e.target.checked)} />
              <span>
                Line up its bars
                <span className="hint">
                  {' '}
                  Moves it half a bar at most, so its first full bar starts on a bar line.
                  {linesUpClearly(reading, chosen) ? '' : ' It isn’t clear which beat is its first.'}
                </span>
              </span>
            </label>
          )}
          {reading.tuningCents !== null && Math.abs(reading.tuningCents) >= TUNING_SAID && (
            <p className="muted">
              It’s tuned about {Math.abs(reading.tuningCents)} cents {reading.tuningCents > 0 ? 'sharp' : 'flat'} of A =
              440, so parts played over it may sound a little off.
            </p>
          )}
          <p className="match-said" role="status">
            {problem ?? said}
          </p>
        </>
      )}
    </Dialog>
  );
}
