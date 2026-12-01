/**
 * A device's name for the others, when none is set in Settings › General: the browser and the device as a
 * person says them, "Edge on Windows", "Firefox on Linux", "Safari on an iPhone". It names a device in
 * Settings › Agent's list and in the studio's list of who's connected, where "on a computer" twice told
 * two computers apart by their browsers alone.
 */

/** The browser and device a browser's own description (`userAgent`) says; `touchPoints`: navigator.maxTouchPoints. */
export function deviceLabel(ua: string, touchPoints = 0): string {
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /Firefox\/|FxiOS\//.test(ua)
      ? 'Firefox'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /Chrome\/|CriOS\//.test(ua)
          ? 'Chrome'
          : 'Safari';
  return `${browser} on ${deviceOf(ua, touchPoints)}`;
}

function deviceOf(ua: string, touchPoints: number): string {
  if (/iPhone|iPod/.test(ua)) return 'an iPhone';
  // (an iPad's Safari says it's a Mac, unless asked for the mobile site; a Mac has no touch screen)
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return 'an iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'an Android phone' : 'an Android tablet';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'a Mac';
  if (/CrOS/.test(ua)) return 'a Chromebook';
  if (/Linux|X11/.test(ua)) return 'Linux';
  return 'a computer';
}
