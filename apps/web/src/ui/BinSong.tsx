/**
 * A creation's song moved to the bin (Songs' ⋯ › Move to the bin): its piece stays in the creation
 * unless the person says to take it out too. Taken out, it goes the way the creation is written: by the
 * server for a public one on the host's disk, by the runner on its computer or the link that offers it
 * for the rest, committed in a private one's history; never when it changed in the creation since this
 * song had it.
 */
import { useState } from 'react';
import { binSong } from '../app/actions.ts';
import { agent } from '../app/agent.ts';
import { store, toast, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

export function BinSongDialog() {
  const ask = useApp((s) => s.binAsk);
  const [withPiece, setWithPiece] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!ask) return null;
  const close = () => {
    setWithPiece(false);
    store.set({ binAsk: null });
  };
  const move = async () => {
    setBusy(true);
    try {
      const said = await binSong(ask.id, withPiece ? { piece: ask.piece, creation: ask.creation } : undefined);
      // (a reply waiting on it has nowhere to be read: its dot goes with the song)
      agent.dispatch({ type: 'seen', project: ask.id });
      if (said) toast(said, 'info', 8000);
      close();
    } catch (err) {
      // (its piece couldn't be taken out: the song stays, and the question with it)
      toast(err instanceof Error ? err.message : String(err), 'error', 10000);
    } finally {
      setBusy(false);
    }
  };
  const where = ask.on ? `${ask.creation}, on ${ask.on}` : ask.creation;
  return (
    <Dialog
      title="Move to the bin"
      className="bin-song"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close}>
            Keep
          </button>
          <span className="grow" />
          <button
            type="button"
            className={`btn ${withPiece ? 'danger' : 'primary'}`}
            disabled={busy}
            onClick={() => void move()}
          >
            {busy ? 'Moving…' : withPiece ? 'Move and remove' : 'Move to the bin'}
          </button>
        </>
      }
    >
      <p>
        <b>{ask.title}</b> is <b>{ask.piece}</b> in {where}. Moved to the bin, it leaves {ask.creation} as it is.
      </p>
      <label className="bin-with-piece">
        <input type="checkbox" checked={withPiece} onChange={(e) => setWithPiece(e.target.checked)} />
        <span>
          Remove {ask.piece} from {ask.creation} too
        </span>
      </label>
      <p className="hint">
        {ask.private
          ? `Its song, recordings and built music go from ${ask.creation}’s folder, as a commit in its music’s own history, where they can be brought back.`
          : `Its song, recordings and built music are deleted from ${ask.creation}’s folder.`}{' '}
        It stays if it changed there since this song had it, and you’re told so.
      </p>
    </Dialog>
  );
}
