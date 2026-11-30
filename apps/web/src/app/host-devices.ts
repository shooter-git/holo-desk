/**
 * Settings › Other devices and the phone remote's dialog: where HO[LO] stands on the tailnet, asked of
 * the server (which asks the runner on the host) while one of them is open, every couple of seconds.
 */
import type { HostDevices, TailnetState } from '@holo/host/tailnet-state';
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
        if (open) setError(err instanceof Error ? err.message : String(err));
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
