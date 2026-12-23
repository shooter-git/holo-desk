/**
 * Songs › Levels: an album's songs (an artist's, an experience's) side by side, each one's loudness as it
 * plays in the studio or as its bounces are, and how far it is from the middle of them. The host measures
 * them one after another in the background, only when asked; it goes on with this closed.
 */
import { useEffect, useState } from 'react';
import { api, type LevelRow } from '../app/api.ts';
import {
  APART,
  aims,
  type LevelView,
  levelNote,
  middleOf,
  offMiddle,
  reading,
  shown,
  toMeasure,
} from '../app/levels.ts';
import { toast } from '../app/store.ts';
import { SongsSheet } from './Songs.tsx';

/** How often the host is asked how far it has got, while it measures (ms). */
const ASK_MS = 2500;

const said = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error');

export function LevelsSheet({
  title,
  songs,
  current,
  onClose,
}: {
  title: string;
  /** The songs, in the order Songs lists them. */
  songs: readonly { id: string; title: string }[];
  current: string | null;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<LevelRow[] | null>(null);
  const [view, setView] = useState<LevelView>('played');
  const ids = songs.map((s) => s.id).join(',');
  const busy = rows?.some((r) => r.state) ?? false;
  useEffect(() => {
    let stale = false;
    const ask = () =>
      void api.levels(ids.split(',')).then(
        (a) => {
          if (!stale) setRows(a.rows);
        },
        (err) => {
          if (!stale) setRows((had) => had ?? []);
          if (!busy) said(err);
        },
      );
    ask();
    const timer = busy ? setInterval(ask, ASK_MS) : undefined;
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [ids, busy]);
  const measure = (again: boolean) => void api.measureLevels(ids.split(','), again).then((a) => setRows(a.rows), said);
  const stop = () =>
    void api
      .stopLevels()
      .then(() => api.levels(ids.split(',')))
      .then((a) => setRows(a.rows), said);

  const list = rows ?? [];
  const middle = middleOf(list, view);
  const left = toMeasure(list).length;
  const waiting = list.filter((r) => r.state).length;
  const differ = aims(list);
  return (
    <SongsSheet label="Levels" title={title} className="levels" onClose={onClose}>
      <div className="levels-top">
        {/* biome-ignore lint/a11y/useSemanticElements: two buttons of a view, not a form's set of fields */}
        <div className="seg" role="group" aria-label="Which levels">
          <button
            type="button"
            className={view === 'played' ? 'btn on' : 'btn'}
            aria-pressed={view === 'played'}
            onClick={() => setView('played')}
          >
            In the studio
          </button>
          <button
            type="button"
            className={view === 'bounced' ? 'btn on' : 'btn'}
            aria-pressed={view === 'bounced'}
            onClick={() => setView('bounced')}
          >
            As bounced
          </button>
        </div>
        <span className="grow" />
        {busy ? (
          <button type="button" className="btn" onClick={stop}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            className={left ? 'btn primary' : 'btn'}
            disabled={!list.length}
            title="Each song is rendered whole on the host, one after another: it can take minutes a song, and goes on with this closed"
            onClick={() => measure(left === 0)}
          >
            {left === 0 ? 'Measure again' : left === list.length ? 'Measure all' : `Measure ${left}`}
          </button>
        )}
      </div>
      {rows === null ? (
        <div className="list-item muted still">Loading…</div>
      ) : (
        <table className="levels-table">
          <thead>
            <tr>
              <th scope="col">Song</th>
              <th scope="col" title="Integrated loudness over the whole song (LUFS)">
                Loudness
              </th>
              <th scope="col" title={`How far from the middle of these songs (LU); marked from ${APART}`}>
                ± middle
              </th>
              <th scope="col" title="Its loudest 3 seconds (LUFS)">
                Loudest
              </th>
              <th scope="col" title="True peak (dBTP)">
                Peak
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const l = reading(r, view);
              const off = l && l.lufs !== null && middle !== null ? l.lufs - middle : null;
              const note = levelNote(r);
              return (
                <tr key={r.id} className={r.stale || r.state ? 'old' : undefined}>
                  <th scope="row" className={r.id === current ? 'here' : undefined}>
                    <span className="levels-name">{r.title}</span>
                    {note && <span className={r.error && !r.state ? 'levels-note bad' : 'levels-note'}>{note}</span>}
                    {r.state === 'measuring' && (
                      <span className="levels-bar" aria-hidden="true">
                        <span style={{ width: `${Math.round((r.progress ?? 0) * 100)}%` }} />
                      </span>
                    )}
                  </th>
                  <td className="strong">{shown(l?.lufs)}</td>
                  <td className={off !== null && Math.abs(off) >= APART ? 'apart' : undefined}>
                    {off === null || middle === null || l?.lufs == null ? '–' : offMiddle(l.lufs, middle)}
                  </td>
                  <td>{shown(l?.loudest)}</td>
                  <td>{shown(l?.peak)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="levels-foot muted">
        {waiting > 0 && (
          <p>{waiting === 1 ? '1 song' : `${waiting} songs`} to go. You can close this: the host carries on.</p>
        )}
        {view === 'bounced' && differ.length > 1 && (
          <p>
            The finishes aim for different loudness:{' '}
            {differ
              .map(
                (a) => `${shown(a.lufs)} LUFS (${a.songs.length > 3 ? `${a.songs.length} songs` : a.songs.join(', ')})`,
              )
              .join('; ')}
            .
          </p>
        )}
        <p>Loudness and Loudest in LUFS, Peak in dBTP.</p>
      </div>
    </SongsSheet>
  );
}
