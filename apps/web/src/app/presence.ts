/**
 * Whether you're at this device: HO[LO] is in view here, and was used (a touch, a click, a key, the
 * pointer moving, the wheel, an instrument played into it over USB or HO[LO] Engine) in the last two
 * minutes. Only what you do counts: not the studio's own scrolling (the conversation kept at its foot,
 * the playhead followed), focus it moves, events its code makes, or notes from another device (the
 * network, HO[LO] Remote: those reach every open studio).
 *
 * A reply that ends with its conversation open here counts as read only while you are (agent.ts,
 * `barShows`; notify.ts, `useSeenOnHost`). Otherwise it waits as a dot on every device, and the first
 * use of this page reads it. The host asks too (`agent-front`'s `here`, live.ts) before notices outside
 * HO[LO]: while you're at one of your devices no device is told, and while you're at none, every device
 * with notices on is (agent/push.ts). A page left open on a computer you walked away from no longer
 * reads replies for you, or keeps them from your phone.
 */
import { useSyncExternalStore } from 'react';

/** Not used for this long, HO[LO] takes you to be away from this device. */
export const AWAY_MS = 120_000;

/** Whether you're at a device: its page in view, and used within `AWAY_MS` (`idle`, ms since). */
export function isHere(shown: boolean, idle: number): boolean {
  return shown && idle < AWAY_MS;
}

/** The page's own clock (Date.now jumps when the computer's clock is set). */
const now = () => performance.now();

// as the page opens, you've just opened it
let last = now();
let shown = typeof document === 'undefined' || document.visibilityState !== 'hidden';
let here = shown;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

/** Whether you're here now, told to whatever listens when it changes; and, while you are, when you'd be away. */
function check(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const idle = now() - last;
  const is = isHere(shown, idle);
  if (is !== here) {
    here = is;
    for (const fn of listeners) fn();
  }
  // (one timer at a time: as it fires, it looks at when the page was last used, and waits on from there)
  if (here) timer = setTimeout(check, Math.max(250, AWAY_MS - idle + 50));
}

/** The page was used: you're here (only a change of it is told). */
function used(e: Event): void {
  if (e.isTrusted) played();
}

/** An instrument was played into this studio (audio/midi.ts: a USB device, or one through HO[LO] Engine). */
export function played(): void {
  last = now();
  if (!here) check();
}

/** Where the pointer last was (a browser may tell of a "move" as the page moves under a still pointer). */
let at = '';

function moved(e: PointerEvent): void {
  const where = `${e.screenX} ${e.screenY}`;
  if (where === at) return;
  at = where;
  used(e);
}

/** Whether you're at this device now. */
export function atDevice(): boolean {
  return isHere(shown, now() - last);
}

/** Told as you leave this device, and as you come back; gives back the way to stop being told. */
export function watchAtDevice(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Whether you're at this device, for a component: it renders again as you leave and come back. */
export function useAtDevice(): boolean {
  return useSyncExternalStore(watchAtDevice, () => here);
}

let installed = false;

/** Listens for the page being used, and shown or hidden (main.tsx, once, for the studio). */
export function installPresence(): void {
  if (installed) return;
  installed = true;
  const opts = { capture: true, passive: true } as const;
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, used, opts);
  window.addEventListener('pointermove', moved, opts);
  // (the window's own focus: you came to it. Not an element's, which the studio moves itself)
  window.addEventListener('focus', used, { passive: true });
  document.addEventListener('visibilitychange', () => {
    shown = document.visibilityState !== 'hidden';
    // (shown again, and given the keys: you came back to it. Shown behind another window, or as the
    // screen wakes, it waits to be used)
    if (shown && document.hasFocus()) last = now();
    check();
  });
  check();
}
