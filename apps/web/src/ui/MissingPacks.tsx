/**
 * The open song plays packs that aren't installed (the demo song an installed copy starts with, a
 * backup, someone else's song): one line says which, and what installing them takes. Nothing downloads
 * until Install is pressed; Not now hides it for that song until the studio opens again.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { loadInstruments } from '../app/actions.ts';
import { diskSize } from '../app/disk-size.ts';
import { andList, missingPacks, packsOf } from '../app/missing-packs.ts';
import { store, useApp } from '../app/store.ts';
import { installs, useInstalls } from '../audio/installs.ts';
import { library } from '../audio/samples.ts';

/** The songs whose line was put off with Not now (until the studio opens again). */
const later = new Set<string>();

const label = (song: string) => `song:${song}`;

/** Install a song's missing packs, then load its tracks' instruments that couldn't load without them. */
async function installFor(song: string, ids: string[]): Promise<void> {
  if (!(await installs.install(ids, label(song)))) return;
  library.forgetFailed();
  const project = store.get().project;
  if (project) loadInstruments(project);
}

/** The line, or an empty element (the layout's row stays where it is). */
export function MissingPacks() {
  const project = useApp((s) => s.project);
  const installed = useSyncExternalStore(
    (fn) => library.subscribe(fn),
    () => library.packs,
  );
  const { packs: offered, queue, job } = useInstalls();
  const [, putOff] = useState(0);
  useEffect(() => {
    if (!offered) void installs.load();
  }, [offered]);
  const used = useMemo(() => (project ? packsOf(project) : []), [project]);
  const missing = useMemo(() => missingPacks(used, installed, offered), [used, installed, offered]);
  if (!project || !missing || later.has(project.id)) return <div />;
  const song = project.id;
  const n = missing.names.length;

  if (queue?.label === label(song)) {
    const share = job?.state === 'running' && job.total ? job.done / job.total : 0;
    const percent = Math.round(((queue.at + share) / queue.ids.length) * 100);
    return (
      <div className="banner" role="status">
        <span className="grow">
          Installing {job?.name ?? 'the packs'}
          {queue.ids.length > 1 ? ` (${queue.at + 1} of ${queue.ids.length})` : ''} for this song: {percent}%
        </span>
      </div>
    );
  }
  return (
    <div className="banner" role="status">
      {/* (packs' names are long: more than two are counted, and named on hover) */}
      <span className="grow" title={andList(missing.names)}>
        {n > 2
          ? `${n} packs this song plays aren’t installed, so its tracks on them are silent.`
          : `${andList(missing.names)} ${n === 1 ? 'isn’t' : 'aren’t'} installed, so this song’s tracks on ${n === 1 ? 'it are' : 'them are'} silent.`}
      </span>
      <button
        type="button"
        className="btn primary"
        disabled={!!queue || job?.state === 'running'}
        onClick={() => void installFor(song, missing.ids)}
      >
        Install ({diskSize(missing.bytes)})
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => {
          later.add(song);
          putOff((x) => x + 1);
        }}
      >
        Not now
      </button>
    </div>
  );
}
