/**
 * A song too big for this phone or tablet, asked about before it loads (app/heavy-songs.ts): what it
 * would hold here and what the browser allows, its heaviest instruments and the tracks that play
 * them, and three ways on: freeze those tracks (on the host), open without them on this device, or
 * load anyway. Closing it opens without them, the safe way. And a device whose storage has no room for
 * some tracks' recordings (SpaceAsk): open without them here, or hold them in memory instead.
 */
import { diskSize } from '../app/disk-size.ts';
import { answerHeavy, type MemoryAsk, type SpaceAsk } from '../app/heavy-songs.ts';
import { useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

/** Bytes as a phone's memory is spoken of: "1.6 GB", "780 MB". */
export function memorySize(bytes: number): string {
  const mb = bytes / 2 ** 20;
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
}

export function HeavySongDialog() {
  const ask = useApp((s) => s.heavy);
  const project = useApp((s) => s.project);
  if (!ask || project?.id !== ask.song) return null;
  if (ask.kind === 'space') return <NoRoom ask={ask} />;
  return <HeavySong ask={ask} />;
}

function NoRoom({ ask }: { ask: SpaceAsk }) {
  const project = useApp((s) => s.project);
  const n = ask.leave.length;
  const them = n === 1 ? 'it' : 'them';
  const names = ask.leave.map((id) => project?.tracks.find((t) => t.id === id)?.name ?? id);
  return (
    <Dialog
      title="No room on this device"
      className="heavy-song"
      onClose={() => answerHeavy('without')}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => answerHeavy('anyway')}>
            Load anyway
          </button>
          <span className="grow" />
          <button type="button" className="btn primary" onClick={() => answerHeavy('without')}>
            Open without {them}
          </button>
        </>
      }
    >
      <p>
        This device’s storage is full: the recordings of {n === 1 ? 'this track' : `these ${n} tracks`} (about{' '}
        {diskSize(ask.need)}) don’t fit, even with everything else HO[LO] keeps here cleared.
      </p>
      <ul className="heavy-list">
        {names.map((name, i) => (
          <li key={ask.leave[i]}>
            <b>{name}</b>
          </li>
        ))}
      </ul>
      <p className="hint">
        <b>Open without {them}</b>: left out on this device until the song is opened again, silent here, the song as it
        is everywhere else. <b>Load anyway</b>: held in memory instead (about {memorySize(ask.memory)})
        {ask.over ? ', which may close the studio: a phone’s or tablet’s browser closes a page at about 1.3 GB' : ''}.
        With space freed on the device, opening the song again plays {them} from its storage.
      </p>
    </Dialog>
  );
}

function HeavySong({ ask }: { ask: MemoryAsk }) {
  const leave = new Set(ask.leave);
  const heavy = ask.cost.instruments.filter((i) => i.tracks.some((t) => leave.has(t.id)));
  const n = ask.leave.length;
  const them = n === 1 ? 'it' : 'them';
  return (
    <Dialog
      title="Too big for this device"
      className="heavy-song"
      onClose={() => answerHeavy('without')}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => answerHeavy('anyway')}>
            Load anyway
          </button>
          <span className="grow" />
          <button type="button" className="btn" onClick={() => answerHeavy('without')}>
            Open without {them}
          </button>
          {ask.freezable && (
            <button type="button" className="btn primary" onClick={() => answerHeavy('freeze')}>
              Freeze {them}
            </button>
          )}
        </>
      }
    >
      <p>
        This song’s sounds would take about {memorySize(ask.cost.bytes)} here, and a phone’s or tablet’s browser closes
        a page at about 1.3 GB: loaded whole, it would close the studio, again each time the song opened. Most of it is:
      </p>
      <ul className="heavy-list">
        {heavy.map((i) => (
          <li key={i.key}>
            <b>{i.name}</b> <span className="size">{memorySize(i.bytes)}</span>
            <div className="heavy-tracks">{i.tracks.map((t) => t.name).join(', ')}</div>
          </li>
        ))}
      </ul>
      <p className="hint">
        {ask.freezable && (
          <>
            <b>Freeze {them}</b>: the host renders {them} once, and {n === 1 ? 'it plays' : 'they play'} that render
            here, light and with the same sound (silent here until it’s ready).{' '}
          </>
        )}
        <b>Open without {them}</b>: left out on this device only, silent here, the song as it is everywhere else;{' '}
        {n === 1 ? 'its' : 'each one’s'} menu loads it again. <b>Load anyway</b> may close the studio.
      </p>
    </Dialog>
  );
}
