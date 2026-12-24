/**
 * How an experience on another computer stands (app/shares.ts): a dot and a line, what it means for its
 * songs, and the way back when it isn't connected: Share again, or what to do on its computer. The same
 * in Songs and in Settings › Other devices.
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

export function ShareStatus({
  share,
  onShare,
  children,
}: {
  share: Share;
  /** Shares it again (null: this device may not: one allowed in Settings › Agent does). */
  onShare: (() => void) | null;
  /** A button of the place it's in, after its own. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const w = shareWords(share, whenSeen);
  const help = w.fix === 'steps' ? shareSteps(share, location.origin) : null;
  return (
    <div className="share-status">
      <div className="share-line">
        <span className="share-words">
          <span className="share-now">
            <span className={`status-dot${share.state === 'connected' ? ' ok' : ''}`} aria-hidden="true" />
            {w.line}
          </span>
          {w.waiting && <span>{w.waiting}</span>}
          {w.means && <span className="muted">{w.means}</span>}
          {w.fix === 'share' && !onShare && (
            <span className="muted">A device allowed in Settings › Agent can share it again.</span>
          )}
        </span>
        {w.fix === 'share' && onShare && (
          <button type="button" className="btn" onClick={onShare}>
            Share again
          </button>
        )}
        {help && (
          <button
            type="button"
            className="btn ghost"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((o) => !o)}
          >
            What to do
          </button>
        )}
        {children}
      </div>
      {help && open && (
        <div id={id} className="share-steps">
          {help.steps.map((s) => (
            <span key={s}>{s}</span>
          ))}
          <TerminalLine line={help.run} />
          {share.state !== 'offline' && <span className="muted">What else that computer shares stays shared.</span>}
        </div>
      )}
    </div>
  );
}
