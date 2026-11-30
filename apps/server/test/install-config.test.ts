import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

describe('how the server knows it was installed', () => {
  it('is a checkout, Docker, or the installer’s copy', () => {
    expect(loadConfig({}, false).install).toBe('checkout');
    expect(loadConfig({}, true).install).toBe('docker');
    expect(loadConfig({ HOLO_INSTALL: 'installer', HOLO_DATA_DIR: '/srv/holo/data' }, false).install).toBe('installer');
  });

  it('refuses an installed copy without an absolute data folder (never ./data inside a version folder)', () => {
    expect(() => loadConfig({ HOLO_INSTALL: 'installer' }, false)).toThrow(/HOLO_DATA_DIR, an absolute path/);
    expect(() => loadConfig({ HOLO_INSTALL: 'installer', HOLO_DATA_DIR: './data' }, false)).toThrow(/absolute path/);
  });
});
