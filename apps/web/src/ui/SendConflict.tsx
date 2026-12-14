/**
 * A song sent into a private creation whose piece changed there since the song was opened (another
 * studio, the terminal, or a teammate's change pulled into it): asked which to keep, never written
 * over unseen.
 */
import { keepBoth, keepGamesCopy, sendToCreation } from '../app/actions.ts';
import { store, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

export function SendConflictDialog() {
  const ask = useApp((s) => s.sendConflict);
  if (!ask) return null;
  const close = () => store.set({ sendConflict: null });
  return (
    <Dialog
      title="Changed in the game"
      className="send-conflict"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => void keepGamesCopy(ask)}>
            Keep the game’s
          </button>
          <span className="grow" />
          <button type="button" className="btn" onClick={() => void keepBoth(ask)}>
            Keep both
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              close();
              void sendToCreation(false, true);
            }}
          >
            Keep this one
          </button>
        </>
      }
    >
      <p>
        <b>{ask.piece}</b> changed in {ask.title} since this song was opened: sent from another studio or the terminal,
        or a change pulled into its music. Sending now would write over it.
      </p>
      <p className="hint">
        <b>Keep this one</b>: this song goes in, over the game’s. <b>Keep the game’s</b>: this song becomes the game’s
        copy (what you changed here stays in the song’s history). <b>Keep both</b>: the game’s copy opens as a new song,
        and this one stays as it is, not sent.
      </p>
    </Dialog>
  );
}
