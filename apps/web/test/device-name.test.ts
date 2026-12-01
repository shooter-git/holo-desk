import { describe, expect, it } from 'vitest';
import { deviceLabel } from '../src/app/device-name.ts';

// browsers' own descriptions, as they send them
const UA = {
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefoxLinux: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  chromeLinux:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  chromebook:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  firefoxIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
  chromeAndroidPhone:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  chromeAndroidTablet:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  samsungPhone:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
};

describe('a device’s name for the others', () => {
  it('names a computer’s system, so two computers aren’t told apart by their browsers alone', () => {
    expect(deviceLabel(UA.edgeWindows)).toBe('Edge on Windows');
    expect(deviceLabel(UA.chromeWindows)).toBe('Chrome on Windows');
    expect(deviceLabel(UA.firefoxLinux)).toBe('Firefox on Linux');
    expect(deviceLabel(UA.chromeLinux)).toBe('Chrome on Linux');
    expect(deviceLabel(UA.safariMac)).toBe('Safari on a Mac');
    expect(deviceLabel(UA.chromebook)).toBe('Chrome on a Chromebook');
  });

  it('names a phone or a tablet, and the browser on an iPhone whatever it is', () => {
    expect(deviceLabel(UA.safariIphone)).toBe('Safari on an iPhone');
    expect(deviceLabel(UA.chromeIphone)).toBe('Chrome on an iPhone');
    expect(deviceLabel(UA.firefoxIphone)).toBe('Firefox on an iPhone');
    expect(deviceLabel(UA.chromeAndroidPhone)).toBe('Chrome on an Android phone');
    expect(deviceLabel(UA.chromeAndroidTablet)).toBe('Chrome on an Android tablet');
    expect(deviceLabel(UA.samsungPhone)).toBe('Samsung Internet on an Android phone');
  });

  it('tells an iPad from a Mac: its Safari says it’s a Mac, but it has a touch screen', () => {
    expect(deviceLabel(UA.safariMac, 5)).toBe('Safari on an iPad');
    expect(deviceLabel(UA.safariMac, 0)).toBe('Safari on a Mac');
  });

  it('says “a computer” for one it doesn’t know', () => {
    expect(deviceLabel('SomeBrowser/1.0')).toBe('Safari on a computer');
  });
});
