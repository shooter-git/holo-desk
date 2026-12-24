/**
 * How an experience on another computer stands (app/shares.ts): a dot and a line, and the way back when it
 * isn't connected: Share again, or What to do, which unfolds what it means and what to do on its computer.
 * The same in Songs and in Settings › Other devices (there in a word or two).
 */
import { type ReactNode, useId, useState } from 'react';
import { type Share, shareSteps, shareWords } from '../app/shares.ts';
import { toast } from '../app/store.ts';

const copy = (text: string) =>
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast('Copied'))
    .catch(() => undefined);

/** When something was, in words: the time alone when it was today. */
export function whenSeen(ms: number): string {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { timeStyle: 'short' })
    : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

/** A line to run in a terminal, and its Copy. */
export function TerminalLine({ line }: { line: string }) {
  return (
    <div className="hstack device-line">
      <kbd className="wrap-any">{line}</kbd>
      <button type="button" className="btn" onClick={() => copy(line)}>
        Copy
      </button>
    </div>
  );
}

/** What a state means and what to do about it: unfolded by What to do, never in the way before. */
export function ShareHelp({ id, share, mayShare }: { id: string; share: Share; mayShare: boolean }) {
  const w = shareWords(share, whenSeen);
  const help = w.fix === 'steps' ? shareSteps(share, location.origin) : null;
  return (
    <div id={id} className="share-steps">
      {w.means && <span className="muted">{w.means}</span>}
      {w.fix === 'share' && !mayShare && <span>A device allowed in Settings › Agent can share it again.</span>}
      {help?.steps.map((s) => (
        <span key={s}>{s}</span>
      ))}
      {help && <TerminalLine line={help.run} />}
      {help && share.state !== 'offline' && <span className="muted">What else that computer shares stays shared.</span>}
    </div>
  );
}

export function WhatToDo({ open, controls, onClick }: { open: boolean; controls: string; onClick: () => void }) {
  return (
    <button type="button" className="btn ghost" aria-expanded={open} aria-controls={controls} onClick={onClick}>
      What to do
    </button>
  );
}

export function ShareStatus({
  share,
  onShare,
  listed,
  children,
}: {
  share: Share;
  /** Shares it again (null: this device may not: one allowed in Settings › Agent does). */
  onShare: (() => void) | null;
  /** In a list under its computer: its title and a word or two, the computer's own row saying what to do while it's away. */
  listed?: boolean;
  /** A button of the place it's in, after its own. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const w = shareWords(share, whenSeen);
  const helps = listed && share.state === 'offline' ? false : w.fix === 'steps' || (w.fix === 'share' && !onShare);
  const dot = <span className={`status-dot${share.state === 'connected' ? ' ok' : ''}`} aria-hidden="true" />;
  return (
    <div className="share-status">
      <div className="share-line">
        {listed ? (
          <span className="share-words">
            <span className="share-now">
              {dot}
              <span className="strong">{share.title}</span>{' '}
              <span className="muted">
                {[share.state === 'connected' ? 'connected' : w.short, w.waits].filter(Boolean).join(' · ')}
              </span>
            </span>
          </span>
        ) : (
          <span className="share-words">
            <span className="share-now">
              {dot}
              {w.line}
            </span>
            {w.waiting && <span>{w.waiting}</span>}
          </span>
        )}
        {w.fix === 'share' && onShare && (
          <button type="button" className="btn" onClick={onShare}>
            Share again
          </button>
        )}
        {helps && <WhatToDo open={open} controls={id} onClick={() => setOpen((o) => !o)} />}
        {children}
      </div>
      {helps && open && <ShareHelp id={id} share={share} mayShare={onShare !== null} />}
    </div>
  );
}
