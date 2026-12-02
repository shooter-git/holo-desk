/**
 * A button with a panel of its own (the metronome's, the cycle's): a click is the button's; a
 * right-click, or a finger held on it, opens its panel under it (a phone's sheet), closed by a press
 * outside it, Escape, or a resize.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { isPhone, useLayout } from '../app/layout.ts';
import { LONG_PRESS_MS } from './gesture.ts';

export function ButtonPanel({
  className,
  title,
  label,
  pressed,
  onPress,
  icon,
  heading,
  children,
}: {
  className: string;
  /** The button's tooltip (say there that a right-click opens the panel). */
  title: string;
  /** Its accessible name, which also names the panel. */
  label: string;
  pressed: boolean;
  /** A click (a tap) on it. */
  onPress: () => void;
  icon: ReactNode;
  /** The panel's heading. */
  heading: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const held = useRef<{ timer: number; fired: boolean } | null>(null);
  const labelId = useId();
  const sheet = isPhone(useLayout());

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    };
    // placed under the button as it opens: a resize (or a turn of the phone) moves the button
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const letGo = () => {
    if (held.current) clearTimeout(held.current.timer);
  };
  const rect = button.current?.getBoundingClientRect();
  const place = (r: DOMRect) => {
    const width = Math.min(320, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 8));
    return { top: r.bottom + 6, left };
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        title={title}
        aria-label={label}
        aria-pressed={pressed}
        aria-haspopup="true"
        aria-expanded={open}
        id={labelId}
        onClick={() => {
          // a finger held on it opened the panel: lifting it isn't a click as well
          if (held.current?.fired) {
            held.current = null;
            return;
          }
          onPress();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          letGo();
          held.current = null;
          setOpen(true);
        }}
        onPointerDown={(e) => {
          if (e.pointerType !== 'touch') return;
          letGo();
          const press = {
            fired: false,
            timer: window.setTimeout(() => {
              press.fired = true;
              setOpen(true);
            }, LONG_PRESS_MS),
          };
          held.current = press;
        }}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onPointerLeave={letGo}
      >
        {icon}
      </button>
      {open && rect && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset brings its own box and sizing; this is a styled popover
        <div
          ref={panel}
          className={`metro-menu${sheet ? ' sheet' : ''}`}
          role="group"
          aria-labelledby={labelId}
          style={sheet ? undefined : place(rect)}
        >
          <div className="label">{heading}</div>
          {children}
        </div>
      )}
    </>
  );
}
