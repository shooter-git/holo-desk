/**
 * The parts Settings' pages are made of. On a phone (`Folded`) each explanation waits behind an ⓘ by
 * what it explains, and the long parts of a page (Audio's readouts, View's lists) fold into a row
 * that says what's in them; on a wider screen the explanations show, as they always have.
 */
import { ChevronDown, Info } from 'lucide-react';
import { createContext, type ReactNode, useContext, useId, useState } from 'react';

/** Whether this Settings is a phone's: explanations behind an ⓘ, long parts folded. */
export const Folded = createContext(false);
export const useFolded = () => useContext(Folded);

/** The ⓘ by a heading or a control: it shows or hides the explanation under it. */
function InfoButton({
  open,
  about,
  controls,
  onClick,
}: {
  open: boolean;
  about: string;
  controls: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="btn ghost icon set-info"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`About ${about}`}
      title={open ? 'Hide the explanation' : 'What this is'}
      onClick={onClick}
    >
      <Info />
    </button>
  );
}

/** An explanation: folded until its ⓘ is pressed on a phone, shown elsewhere. */
function Explanation({
  id,
  open,
  small,
  children,
}: {
  id: string;
  open: boolean;
  small?: boolean;
  children: ReactNode;
}) {
  const folded = useFolded();
  if (!folded)
    return (
      <span id={id} className="muted" style={small ? { fontSize: 11 } : undefined}>
        {children}
      </span>
    );
  return (
    <p id={id} className="set-hint" hidden={!open}>
      {children}
    </p>
  );
}

/**
 * One setting or group of them under a heading, with what it means (`hint`). `aside` sits at the
 * heading's end (a button that acts on the whole section).
 */
export function Section({
  label,
  hint,
  aside,
  className,
  children,
}: {
  label?: string;
  hint?: ReactNode;
  aside?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const folded = useFolded();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className={`vstack set-section${className ? ` ${className}` : ''}`}>
      {(label || aside) && (
        <div className="set-head">
          {label && <div className="label">{label}</div>}
          {folded && hint && label && (
            <InfoButton open={open} about={label} controls={id} onClick={() => setOpen((o) => !o)} />
          )}
          {aside && (
            <>
              <span className="grow" />
              {aside}
            </>
          )}
        </div>
      )}
      {/* on a phone it unfolds under the ⓘ pressed; elsewhere it follows what it explains */}
      {hint && folded && label && (
        <Explanation id={id} open={open}>
          {hint}
        </Explanation>
      )}
      {children}
      {hint && !(folded && label) && (
        <Explanation id={id} open={folded}>
          {hint}
        </Explanation>
      )}
    </section>
  );
}

/**
 * A control with its own explanation under it (a checkbox, a picker): on a phone the ⓘ sits at the
 * control's end. `about` names it for a screen reader.
 */
export function Explained({ about, hint, children }: { about: string; hint: ReactNode; children: ReactNode }) {
  const folded = useFolded();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="vstack set-explained">
      {folded ? (
        <div className="set-explained-row">
          {children}
          <InfoButton open={open} about={about} controls={id} onClick={() => setOpen((o) => !o)} />
        </div>
      ) : (
        children
      )}
      <Explanation id={id} open={open} small>
        {hint}
      </Explanation>
    </div>
  );
}

/**
 * A long part of a page folded into one row on a phone: its name, a line on what's in it (`summary`),
 * and a chevron; under its heading, open, on a wider screen.
 */
export function Fold({
  icon,
  title,
  summary,
  className,
  children,
}: {
  icon?: ReactNode;
  title: string;
  summary?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const folded = useFolded();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!folded)
    return (
      <section className={`vstack set-section${className ? ` ${className}` : ''}`}>
        <div className="label">{title}</div>
        {children}
      </section>
    );
  return (
    <div className={`set-fold${className ? ` ${className}` : ''}`} data-open={open || undefined}>
      <button
        type="button"
        className="set-fold-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        {icon}
        <span className="set-fold-words">
          <span className="set-fold-title">{title}</span>
          {summary && <span className="set-fold-summary">{summary}</span>}
        </span>
        <ChevronDown className="set-fold-chevron" />
      </button>
      <div id={id} className="set-fold-body" hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}

/** A heading that only says what the page's title does on a phone: left out there. */
export function PageLabel({ children }: { children: string }) {
  return useFolded() ? null : <div className="label">{children}</div>;
}
