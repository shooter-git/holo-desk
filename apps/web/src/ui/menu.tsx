/** Pop-up menus: opened from code at a point (a button, a right-click, a long press). */
import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

export type MenuEntry =
  | {
      label: string;
      onSelect: () => void;
      hint?: string;
      icon?: ReactNode;
      /** A color before the label (a track's), beside the check rather than in its place. */
      color?: string;
      checked?: boolean;
      disabled?: boolean;
      /** The keyboard starts here, scrolled into view, not on the first item (a long menu's middle). */
      focus?: boolean;
      /** It throws something away (a song to the bin): in red. */
      danger?: boolean;
    }
  | { heading: string }
  /** A quiet line that isn't pressed (a song's dates, at the menu's foot). */
  | { note: string }
  | 'sep';

interface Open {
  x: number;
  y: number;
  items: MenuEntry[];
  onClose?: () => void;
}

let open: Open | null = null;
/** What had the keyboard when the menu opened: it gets it back when the menu closes. */
let opener: Element | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** (`onClose`: it's closed, by a choice, just before that's made, or without one.) */
export function openMenu(x: number, y: number, items: MenuEntry[], onClose?: () => void): void {
  const was = open;
  if (!was) opener = document.activeElement;
  open = { x, y, items, onClose };
  was?.onClose?.();
  emit();
}

/** Open a menu under an element (a button that was clicked: pressed again, it closes the menu). */
export function openMenuAt(el: Element, items: MenuEntry[]): void {
  const r = el.getBoundingClientRect();
  openMenu(r.left, r.bottom + 4, items);
}

/**
 * The click that ends a press is let go by: the press closed the menu from beside it, or from its
 * own button. A finger's tap clicks whatever is under it once the menu has gone, which would press
 * that control (or open the menu again from its button). (A mouse's press doesn't click there, so the next press, or a
 * moment, ends the wait.) The same for a finger held until a menu opened under it: let go, its click
 * would press the item it's on.
 */
export function swallowClick(): void {
  const stop = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  const done = () => {
    window.clearTimeout(timer);
    window.removeEventListener('click', stop, true);
    window.removeEventListener('pointerdown', done, true);
  };
  const timer = window.setTimeout(done, 800);
  window.addEventListener('click', stop, true);
  // (added after this press's own listeners have run: it's the next press that ends the wait)
  window.setTimeout(() => window.addEventListener('pointerdown', done, true));
}

export function closeMenu(): void {
  if (!open) return;
  const { onClose } = open;
  open = null;
  onClose?.();
  emit();
  const back = opener;
  opener = null;
  if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
}

const ITEMS = '.item:not(:disabled)';
const START = '.item[data-focus]:not(:disabled)';

export function MenuHost() {
  const state = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => open,
  );
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !state) return;
    // keep it on screen, measured where it has the whole width (by the screen's right edge it would
    // narrow to what's left there, its words wrapping)
    el.style.left = '0px';
    const r = el.getBoundingClientRect();
    const x = Math.max(6, Math.min(state.x, window.innerWidth - r.width - 6));
    const y = state.y + r.height > window.innerHeight - 6 ? Math.max(6, window.innerHeight - r.height - 6) : state.y;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    const start = el.querySelector<HTMLElement>(START) ?? el.querySelector<HTMLElement>(ITEMS);
    start?.focus({ preventScroll: true });
    // (the menu is its items' offset parent: it scrolls, the page doesn't)
    if (start && start.offsetTop + start.offsetHeight > el.clientHeight)
      el.scrollTop = start.offsetTop - (el.clientHeight - start.offsetHeight) / 2;
  }, [state]);

  useEffect(() => {
    if (!state) return;
    const down = (e: PointerEvent) => {
      if (!ref.current || ref.current.contains(e.target as Node)) return;
      // a press outside closes the menu and goes no further: the control under it isn't pressed as well.
      // Stopping the press isn't enough: a finger's tap clicks whatever is under it once the menu has
      // gone (on a phone a tap beside a menu opened About from the logo), so its click goes too. That
      // takes in the menu's own button, whose second press closes the menu and doesn't open it again
      e.preventDefault();
      e.stopPropagation();
      swallowClick();
      closeMenu();
    };
    const key = (e: KeyboardEvent) => {
      const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
      const i = items.indexOf(document.activeElement as HTMLElement);
      let to: HTMLElement | undefined;
      if (e.key === 'Escape' || e.key === 'Tab') {
        closeMenu();
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowDown') to = items[(i + 1) % items.length];
      else if (e.key === 'ArrowUp') to = items[(i - 1 + items.length) % items.length];
      else if (e.key === 'Home') to = items[0];
      else if (e.key === 'End') to = items[items.length - 1];
      else return;
      to?.focus();
      e.preventDefault();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [state]);

  if (!state) return null;
  return (
    <>
      {/* catches the press that closes the menu, so nothing under it is hit */}
      <div className="menu-backdrop" onPointerDown={closeMenu} />
      <div
        className="menu"
        ref={ref}
        role="menu"
        style={{ left: state.x, top: state.y }}
        onKeyDown={(e) => {
          // Enter and Space press the focused item; the studio's shortcuts (Return, Space) must not see them
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
        onPointerMove={(e) => {
          // the row under the pointer takes the keyboard: one row is lit, and the arrow keys go on from it
          if (e.pointerType === 'touch') return;
          const row = (e.target as Element).closest<HTMLElement>(ITEMS);
          if (row && row !== document.activeElement) row.focus({ preventScroll: true });
        }}
      >
        {state.items.map((item, i) => {
          if (item === 'sep') return <hr key={`s${i}`} className="sep" />;
          if ('heading' in item) {
            return (
              <div key={`h${i}`} className="heading" role="presentation">
                {item.heading}
              </div>
            );
          }
          if ('note' in item) {
            return (
              <div key={`n${i}`} className="note" role="presentation">
                {item.note}
              </div>
            );
          }
          const radio = item.checked !== undefined;
          return (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-checked goes with menuitemradio, the role set when checked is given
            <button
              key={`${item.label}${i}`}
              type="button"
              className={item.danger ? 'item danger' : 'item'}
              role={radio ? 'menuitemradio' : 'menuitem'}
              aria-checked={radio ? item.checked : undefined}
              disabled={item.disabled}
              data-focus={item.focus || undefined}
              onClick={() => {
                closeMenu();
                item.onSelect();
              }}
            >
              <span className="mark">{item.checked ? <Check size={13} aria-hidden="true" /> : item.icon}</span>
              {item.color && <span className="swatch" style={{ background: item.color }} />}
              <span>{item.label}</span>
              {item.hint && <span className="hint">{item.hint}</span>}
            </button>
          );
        })}
      </div>
    </>
  );
}
