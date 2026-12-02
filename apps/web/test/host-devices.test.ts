/**
 * Settings › Other devices: which of its steps each of Tailscale's states is at, how a signed-out computer
 * signs in, and when the page says Tailscale is getting the certificate.
 */
import type { HostDevices, TailnetState } from '@holo/host/tailnet-state';
import { describe, expect, it } from 'vitest';
import { gettingCertificate, LINUX_SIGN_IN, STEPS, signInWay, stepOf } from '../src/app/host-devices.ts';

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

describe('just turned on', () => {
  it('says Tailscale is getting the certificate in the host’s browser only, until it has it', () => {
    expect(gettingCertificate({ here: true, gettingCertificate: true })).toBe(true);
    expect(gettingCertificate({ here: true, gettingCertificate: false })).toBe(false);
    // another device is shown what it was; and a server before this doesn't say
    expect(gettingCertificate({ here: false, gettingCertificate: true })).toBe(false);
    expect(gettingCertificate({ here: true } as Pick<HostDevices, 'here' | 'gettingCertificate'>)).toBe(false);
  });
});

describe('signing in, from Other devices', () => {
  const LINK = 'https://login.tailscale.com/a/0123456789ab';
  const ICON = 'click the Tailscale icon by the clock (it may be under ^) and choose Log in.';
  const d = (o: Partial<HostDevices> = {}) => ({
    here: true,
    signIn: true,
    working: null,
    link: null,
    platform: 'win32',
    ...o,
  });

  it('on Windows: a Sign in button where the runner can start one, the icon’s menu as the other way', () => {
    expect(signInWay(d(), null)).toEqual({
      link: null,
      command: null,
      button: true,
      waiting: null,
      byHand: `Or: ${ICON}`,
    });
    // started: waiting for Tailscale's link; then its link (the runner's as printed, or Tailscale's status's)
    expect(signInWay(d({ working: 'login' }), null)).toMatchObject({
      button: false,
      waiting: 'Asking Tailscale for a link to sign in with…',
    });
    // (another device is never given the link: it's told where the sign-in is under way)
    expect(signInWay(d({ working: 'login', here: false }), null)).toMatchObject({
      button: false,
      waiting: 'Signing in at the computer HO[LO] runs on…',
    });
    expect(signInWay(d({ working: 'login', link: LINK }), null)).toMatchObject({ link: LINK, byHand: null });
    expect(signInWay(d(), LINK)).toMatchObject({ link: LINK, button: false, byHand: null });
  });

  it('by hand where the runner can’t (an older one), and from another device', () => {
    expect(signInWay(d({ signIn: false }), null)).toMatchObject({
      button: false,
      byHand: 'Click the Tailscale icon by the clock (it may be under ^) and choose Log in.',
    });
    expect(signInWay(d({ here: false }), null)).toMatchObject({
      button: false,
      byHand: `At the computer HO[LO] runs on: ${ICON}`,
    });
    expect(signInWay(d({ platform: 'darwin' }), null).byHand).toBe(
      'Or: click the Tailscale icon in the menu bar and choose Log in.',
    );
  });

  it('signed in before, its key expired: no button, only Tailscale’s app (which keeps its settings)', () => {
    const again = 'click the Tailscale icon by the clock (it may be under ^) and choose Reauthenticate or Log in.';
    expect(signInWay(d(), null, true)).toEqual({
      link: null,
      command: null,
      button: false,
      waiting: null,
      byHand: `C${again.slice(1)}`,
    });
    expect(signInWay(d({ here: false }), null, true).byHand).toBe(`At the computer HO[LO] runs on: ${again}`);
    expect(signInWay(d({ platform: 'darwin' }), null, true)).toMatchObject({
      button: false,
      byHand: 'Click the Tailscale icon in the menu bar and choose Reauthenticate or Log in.',
    });
    // Tailscale's app signing it in again: its link
    expect(signInWay(d(), LINK, true)).toMatchObject({ link: LINK, button: false });
    // Linux: its line, which keeps Tailscale's settings (`up` refuses to change any it isn't given)
    expect(signInWay(d({ platform: 'linux' }), null, true)).toMatchObject({ command: LINUX_SIGN_IN, button: false });
  });

  it('on Linux: its line for a terminal (the first sign-in needs root), no button', () => {
    expect(signInWay(d({ platform: 'linux' }), null)).toEqual({
      link: null,
      command: LINUX_SIGN_IN,
      button: false,
      waiting: null,
      byHand: null,
    });
    expect(signInWay(d({ platform: 'linux' }), LINK)).toMatchObject({ link: LINK, command: null });
  });
});
