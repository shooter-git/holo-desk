/** Settings › Other devices: which of its steps each of Tailscale's states is at. */
import type { TailnetState } from '@holo/host/tailnet-state';
import { describe, expect, it } from 'vitest';
import { STEPS, stepOf } from '../src/app/host-devices.ts';

describe('Other devices’ steps', () => {
  it('put each state at the step it waits on, and on past them all', () => {
    const url = 'https://studio.example.ts.net:47801';
    const at = (s: TailnetState) => STEPS[stepOf(s)] ?? 'all done';
    expect(at({ state: 'not-installed' })).toBe('Tailscale on this computer');
    expect(at({ state: 'not-running' })).toBe('Tailscale on this computer');
    expect(at({ state: 'stopped' })).toBe('Tailscale on this computer');
    expect(at({ state: 'starting' })).toBe('Tailscale on this computer');
    expect(at({ state: 'signed-out', url: null })).toBe('Signed in to your Tailscale');
    expect(at({ state: 'needs-approval' })).toBe('Signed in to your Tailscale');
    expect(at({ state: 'other-user' })).toBe('Signed in to your Tailscale');
    expect(at({ state: 'no-https', host: 'studio.example.ts.net' })).toBe('HTTPS certificates for your tailnet');
    expect(at({ state: 'off', url })).toBe('HO[LO] on your tailnet');
    expect(at({ state: 'port-taken', url, serves: 'http://127.0.0.1:3000' })).toBe('HO[LO] on your tailnet');
    expect(at({ state: 'on', url })).toBe('all done');
  });
});
