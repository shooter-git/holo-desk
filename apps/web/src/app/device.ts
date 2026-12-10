/**
 * Device identification from the browser's user agent (cached once per UA string so repeated
 * reports never re-run regexes), plus the user's custom name from Settings › General.
 */
import { store } from './store.ts';

export type DeviceKind = 'phone' | 'tablet' | 'computer';

let cachedUa: string | null = null;
let cachedKind: DeviceKind = 'computer';
let cachedDefault = 'Safari on a computer';

function detect(ua: string): void {
  if (cachedUa === ua) return;
  cachedUa = ua;
  cachedKind = /iPhone|Android.+Mobile/.test(ua) ? 'phone' : /iPad|Android/.test(ua) ? 'tablet' : 'computer';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : 'Safari';
  cachedDefault = `${browser} on a ${cachedKind}`;
}

/** What kind of device this is, from the browser's own description. */
export function deviceKind(): DeviceKind {
  detect(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  return cachedKind;
}

/** This device's name for the others: the one set in Settings › General, or the browser and kind. */
export function device(): string {
  const named = store.get().deviceName.trim();
  if (named) return named;
  detect(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  return cachedDefault;
}
