/**
 * Settings › Other devices and the phone remote's dialog: where HO[LO] stands on the tailnet, asked of
 * the server (which asks the runner on the host) while one of them is open, every couple of seconds.
 */
import type { HostDevices, TailnetState } from '@holo/host/tailnet-state';
import { signInByHand } from '@holo/host/tailnet-state';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';

export function useHostDevices(
  everyMs = 2500,
  /** false: not asked at all (the remote's dialog, opened on another device). */
  enabled = true,
): {
  devices: HostDevices | null;
  error: string | null;
  /** What a change answered: shown at once, before the next look. */
  set: (d: HostDevices) => void;
} {
  const [devices, setDevices] = useState<HostDevices | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let open = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const d = await api.hostDevices();
        if (!open) return;
        setDevices(d);
        setError(null);
      } catch (err) {
        if (open)
          setError(
            (err as Error)?.name === 'AbortError'
              ? 'HO[LO]’s host didn’t answer in time: looking again…'
              : err instanceof Error
                ? err.message
                : String(err),
          );
      }
      if (open) timer = setTimeout(() => void look(), everyMs);
    };
    void look();
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [everyMs, enabled]);
  const set = useCallback((d: HostDevices) => setDevices(d), []);
  return { devices, error, set };
}

/** Settings › Other devices' steps on the computer HO[LO] runs on, in order. */
export const STEPS = [
  'Tailscale on this computer',
  'Signed in to your Tailscale',
  'HTTPS certificates for your tailnet',
  'HO[LO] on your tailnet',
] as const;

/** Which step a state is at (STEPS.length: all done). */
export function stepOf(s: TailnetState): number {
  switch (s.state) {
    case 'not-installed':
    case 'not-running':
    case 'stopped':
    case 'starting':
      return 0;
    case 'signed-out':
    case 'needs-approval':
    case 'other-user':
      return 1;
    case 'no-https':
      return 2;
    case 'off':
    case 'port-taken':
      return 3;
    case 'on':
      return STEPS.length;
  }
}

/**
 * Just turned on, while Tailscale gets the host's HTTPS certificate (the runner asks for the address so a
 * device's first visit doesn't wait for it): said in the host's own browser only, so what another device
 * is shown stays as it was.
 */
export const gettingCertificate = (d: Pick<HostDevices, 'here' | 'gettingCertificate'>): boolean =>
  d.here && d.gettingCertificate === true;

/** Linux's first sign-in: root's, once (it also makes this user Tailscale's operator). */
export const LINUX_SIGN_IN = 'sudo tailscale up --operator=$USER';

/**
 * Signed out: how the page signs the computer in. `link`: a sign-in under way (Tailscale's status says
 * its link, `url`; or the runner's, as Tailscale printed it); `command`: Linux's line for a terminal;
 * `button`: the runner starts one, asked from a browser on that computer; `waiting`: one started, its
 * link not given yet, as it's said here; `byHand`: where Tailscale is an app, the way in by hand (its
 * window's own buttons don't sign in), as it's said there. `expired`: it was signed in, and its key
 * expired or it was removed from the tailnet: no button then, only Tailscale's app, which keeps its
 * settings (the runner's `tailscale login` would start a profile without them).
 */
export function signInWay(
  d: Pick<HostDevices, 'here' | 'signIn' | 'working' | 'link' | 'platform'>,
  url: string | null,
  expired = false,
): { link: string | null; command: string | null; button: boolean; waiting: string | null; byHand: string | null } {
  const link = url ?? (d.working === 'login' ? d.link : null);
  if (link) return { link, command: null, button: false, waiting: null, byHand: null };
  if (d.platform === 'linux') return { link: null, command: LINUX_SIGN_IN, button: false, waiting: null, byHand: null };
  // (another device never has the link: only the host's browser is given it)
  const waiting =
    d.working !== 'login'
      ? null
      : d.here
        ? 'Asking Tailscale for a link to sign in with…'
        : 'Signing in at the computer HO[LO] runs on…';
  const button = !waiting && !expired && d.here && d.signIn;
  const hand = signInByHand(d.platform ?? '', expired);
  const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  const byHand = !hand
    ? null
    : !d.here
      ? `At the computer HO[LO] runs on: ${lower(hand)}`
      : button || waiting
        ? `Or: ${lower(hand)}`
        : hand;
  return { link: null, command: null, button, waiting, byHand };
}
