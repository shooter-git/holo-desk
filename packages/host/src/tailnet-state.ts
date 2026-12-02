/**
 * Where HO[LO] stands on the tailnet, as `@holo/host/tailscale` reads it on the host: types and words
 * only, no Node, so the studio and the server use them as they are.
 */
import type { Install } from './words.ts';

/** HO[LO]'s port on this computer, and the tailnet's HTTPS port that serves it (`HOLO_TAILNET_HTTPS`). */
export interface TailnetPorts {
  local: number;
  https: number;
}

/**
 * Where HO[LO] stands on the tailnet:
 * - `not-installed`: no Tailscale here (installing it needs an administrator);
 * - `not-running`: installed, but its service (tailscaled) isn't running;
 * - `signed-out`: this computer isn't signed in to a tailnet (`url`: a sign-in under way; `expired`: it
 *   was, and its key has expired or it was removed from the tailnet, so it's signed in again where
 *   Tailscale keeps its settings, never with `tailscale login`, which starts a fresh profile over them);
 * - `needs-approval`: signed in, waiting for the tailnet's admin to approve this computer;
 * - `other-user`: Tailscale here is signed in by another user of this computer (Windows);
 * - `stopped`: signed in, but Tailscale is turned off here;
 * - `starting`: on its way up;
 * - `no-https`: on, but the tailnet doesn't give its devices HTTPS certificates (a setting in its admin
 *   console, which Serve needs; `tailscale serve` offers a link to turn it on);
 * - `port-taken`: the tailnet port HO[LO] uses already serves something else;
 * - `off`: ready, and not serving HO[LO] (`url`: where it would);
 * - `on`: serving HO[LO] at `url`.
 */
export type TailnetState =
  | { state: 'not-installed' }
  | { state: 'not-running' }
  | { state: 'signed-out'; url: string | null; expired?: true }
  | { state: 'needs-approval' }
  | { state: 'other-user' }
  | { state: 'stopped' }
  | { state: 'starting' }
  | { state: 'no-https'; host: string }
  | { state: 'port-taken'; url: string; serves: string }
  | { state: 'off'; url: string }
  | { state: 'on'; url: string };

/** What turning HO[LO] on (or off) on the tailnet came to: a state, or why it couldn't. */
export type TailnetChange =
  | TailnetState
  /** Linux: changing Serve needs root, or this user as Tailscale's operator (`command`, once). */
  | { state: 'operator'; command: string }
  /** Tailscale refused, saying `said`. */
  | { state: 'failed'; said: string };

/** The command that makes this user Tailscale's operator on Linux, once (Tailscale's own advice). */
export const OPERATOR_COMMAND = 'sudo tailscale set --operator=$USER';

/**
 * Linux: Tailscale's own installer, in a line for a terminal. Fetched with curl or, where there's none (a
 * fresh Ubuntu desktop has only wget), wget: the installer itself downloads with either.
 */
export const TAILSCALE_INSTALL_LINE =
  'sh -c \'if command -v curl >/dev/null; then curl -fsSL "$0"; else wget -qO- "$0"; fi | sh\' https://tailscale.com/install.sh';

/**
 * Where Tailscale is an app (Windows, macOS), signing in by hand: its own window's buttons don't (on
 * Windows, Get Started opened only the browser's first-run screen). `expired`: signed in before, its key
 * expired or removed (the menu may say Reauthenticate). Null on Linux, where it's a command
 * (`sudo tailscale up --operator=$USER`).
 */
export const signInByHand = (platform: string, expired = false): string | null => {
  const choose = expired ? 'choose Reauthenticate or Log in' : 'choose Log in';
  return platform === 'win32'
    ? `Click the Tailscale icon by the clock (it may be under ^) and ${choose}.`
    : platform === 'darwin'
      ? `Click the Tailscale icon in the menu bar and ${choose}.`
      : null;
};

/** Where to get Tailscale for this computer. */
/** `platform`: the host's, as Node names it. */
export const tailscaleDownload = (platform: string): string =>
  platform === 'win32'
    ? 'https://tailscale.com/download/windows'
    : platform === 'darwin'
      ? 'https://tailscale.com/download/mac'
      : 'https://tailscale.com/download/linux';

const STATES = new Set([
  'not-installed',
  'not-running',
  'signed-out',
  'needs-approval',
  'other-user',
  'stopped',
  'starting',
  'no-https',
  'port-taken',
  'off',
  'on',
  'operator',
  'failed',
]);
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
/**
 * `v` if it's an https address the studio can take apart, of at most 300 characters; else null. Any
 * host: a tailnet may sign in with a login server of its own (Headscale, say), not Tailscale's.
 */
export const httpsLink = (v: unknown): string | null => {
  const t = text(v, 300);
  if (!t || !/^https:\/\/[^\s"'<>]+$/.test(t)) return null;
  try {
    // an address the studio can take apart (its port), as well as one that looks right
    new URL(t);
    return t;
  } catch {
    return null;
  }
};

/**
 * A state or change as a runner reported it, checked (null: not one): only the fields each has, each of
 * the kind and length it should be. Links are https only.
 */
export function tailnetChange(v: unknown): TailnetChange | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const state = typeof o.state === 'string' && STATES.has(o.state) ? o.state : null;
  switch (state) {
    case 'signed-out': {
      const url = o.url === null ? null : httpsLink(o.url);
      if (o.url !== null && !url) return null;
      return o.expired === true ? { state, url, expired: true } : { state, url };
    }
    case 'no-https': {
      const host = text(o.host, 253);
      return host !== null ? { state, host } : null;
    }
    case 'port-taken': {
      const url = httpsLink(o.url);
      const serves = text(o.serves, 300);
      return url && serves !== null ? { state, url, serves } : null;
    }
    case 'off':
    case 'on': {
      const url = httpsLink(o.url);
      return url ? { state, url } : null;
    }
    case 'operator':
      return { state, command: OPERATOR_COMMAND };
    case 'failed': {
      const said = text(o.said, 2000);
      return said !== null ? { state, said } : null;
    }
    case null:
      return null;
    default:
      return { state } as TailnetChange;
  }
}

/** Settings › Other devices, as the server tells the studio (`GET /api/host/devices`, apps/server/src/host-devices.ts). */
export interface HostDevices {
  install: Install;
  /** A runner on the computer HO[LO] runs on that reads and drives Tailscale is connected. */
  runner: boolean;
  /**
   * The runner here, as far as this goes: `ready`; `old` (it doesn't do this yet: started before HO[LO]
   * was updated); `no-key` or `wrong-key` (it can't prove it runs here); `none`.
   */
  runnerState: 'ready' | 'old' | 'no-key' | 'wrong-key' | 'none';
  /** The studio asking is a browser on that computer (only it may turn HO[LO] on or off). */
  here: boolean;
  /** The runner starts a sign-in to Tailscale when asked (one started before HO[LO] was updated doesn't). */
  signIn: boolean;
  /** null: no runner to ask, or it hasn't said yet. */
  tailnet: TailnetState | null;
  /** Why the last change didn't happen. */
  problem: Extract<TailnetChange, { state: 'operator' | 'failed' }> | null;
  /** A link Tailscale gave that the change waits on (turning the tailnet's HTTPS certificates on, or signing in). */
  link: string | null;
  /** The change under way (`login`: a sign-in started, waiting for its link to be followed). */
  working: 'on' | 'off' | 'login' | null;
  /**
   * Just turned on: Tailscale is getting this computer's HTTPS certificate (asked for from the host, so a
   * device's first visit doesn't wait for it). It's on meanwhile, and can be turned off.
   */
  gettingCertificate: boolean;
  /** The host's, as Node names it (win32, darwin, linux). */
  platform: string | null;
}
