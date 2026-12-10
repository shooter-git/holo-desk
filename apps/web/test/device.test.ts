import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { device, deviceKind } from '../src/app/device.ts';
import { store } from '../src/app/store.ts';

function withUa(ua: string): void {
  vi.stubGlobal('navigator', { userAgent: ua });
}

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  store.set({ deviceName: '' });
  vi.unstubAllGlobals();
});

describe('device identification', () => {
  it('detects phone, tablet and computer kinds from userAgent', () => {
    withUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1');
    expect(deviceKind()).toBe('phone');
    expect(device()).toBe('Safari on a phone');

    withUa('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/128.0.0.0 Mobile Safari/537.36');
    expect(deviceKind()).toBe('phone');
    expect(device()).toBe('Chrome on a phone');

    withUa('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1');
    expect(deviceKind()).toBe('tablet');
    expect(device()).toBe('Safari on a tablet');

    withUa('Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36');
    expect(deviceKind()).toBe('tablet');
    expect(device()).toBe('Chrome on a tablet');

    withUa('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0');
    expect(deviceKind()).toBe('computer');
    expect(device()).toBe('Firefox on a computer');

    withUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0');
    expect(deviceKind()).toBe('computer');
    expect(device()).toBe('Edge on a computer');
  });

  it('prefers the custom deviceName from Settings › General and trims whitespace', () => {
    withUa('Mozilla/5.0 (X11; Linux x86_64) Chrome/128.0.0.0 Safari/537.36');
    store.set({ deviceName: '  Studio Laptop  ' });
    expect(device()).toBe('Studio Laptop');
    store.set({ deviceName: '   ' });
    expect(device()).toBe('Chrome on a computer');
  });

  it('caches repeated lookups for the same userAgent', () => {
    withUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/128.0.0.0 Safari/537.36');
    expect(deviceKind()).toBe('computer');
    expect(device()).toBe('Chrome on a computer');
    expect(deviceKind()).toBe('computer');
    expect(device()).toBe('Chrome on a computer');
  });
});
