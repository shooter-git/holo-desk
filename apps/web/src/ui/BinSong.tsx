/**
 * A creation's song moved to the bin (Songs' ⋯ › Move to the bin): its piece stays in the game unless
 * the person says to take it out too. Taken out, it goes the way the game is written: by the server for a
 * public game on the host's disk, by the runner on the game's computer or the link that offers it for the
 * rest, committed in a private game's history; never when it changed in the game since this song had it.
 */
import { useState } from 'react';
import { binSong } from '../app/actions.ts';
import { agent } from '../app/agent.ts';
import { store, toast, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

export function BinSongDialog() {
  const ask = useApp((s) => s.binAsk);
  const [fromGame, setFromGame] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!ask) return null;
  const close = () => {
    setFromGame(false);
    store.set({ binAsk: null });
  };
  const move = async () => {
    setBusy(true);
    try {
      const said = await binSong(ask.id, fromGame ? { piece: ask.piece, game: ask.game } : undefined);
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
  const where = ask.on ? `${ask.game}, on ${ask.on}` : ask.game;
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
            className={`btn ${fromGame ? 'danger' : 'primary'}`}
            disabled={busy}
            onClick={() => void move()}
          >
            {busy ? 'Moving…' : fromGame ? 'Move and remove' : 'Move to the bin'}
          </button>
        </>
      }
    >
      <p>
        <b>{ask.title}</b> is <b>{ask.piece}</b> in {where}. Moved to the bin, it leaves the game as it is.
      </p>
      <label className="bin-from-game">
        <input type="checkbox" checked={fromGame} onChange={(e) => setFromGame(e.target.checked)} />
        <span>Remove {ask.piece} from the game too</span>
      </label>
      <p className="hint">
        {ask.private
          ? 'Its song, recordings and built music go from the game’s folder, as a commit in its music’s own history, where they can be brought back.'
          : 'Its song, recordings and built music are deleted from the game’s folder.'}{' '}
        It stays if it changed there since this song had it, and you’re told so.
      </p>
    </Dialog>
  );
}
