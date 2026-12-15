/**
 * A song sent into a private creation whose piece changed there since the song was opened (another
 * studio, the terminal, or a teammate's change pulled into it): asked which to keep, never written
 * over unseen.
 */
import { keepBoth, keepCreationsCopy, sendToCreation } from '../app/actions.ts';
import { shortTitle } from '../app/songs.ts';
import { store, useApp } from '../app/store.ts';
import { Dialog } from './Dialogs.tsx';

export function SendConflictDialog() {
  const ask = useApp((s) => s.sendConflict);
  if (!ask) return null;
  const close = () => store.set({ sendConflict: null });
  // (its title on the button when it fits there whole)
  const short = shortTitle(ask.title);
  const theirs = short ? `Keep ${short}’s` : 'Keep its copy';
  return (
    <Dialog
      title={`Changed in ${ask.title}`}
      className="send-conflict"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => void keepCreationsCopy(ask)}>
            {theirs}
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
        <b>Keep this one</b>: this song goes in, over {ask.title}’s copy. <b>{theirs}</b>: this song becomes {ask.title}
        ’s copy, as one step that Undo takes back. <b>Keep both</b>: {ask.title}’s copy opens as a new song, and this
        one stays as it is, not sent.
      </p>
    </Dialog>
  );
}
