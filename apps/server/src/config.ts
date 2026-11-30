import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { installKind } from '@holo/host/install-kind';
import type { Install } from '@holo/host/words';

/** The engines' image CI publishes, for a server that runs them itself. */
export const OMR_IMAGE = 'ghcr.io/shooter-git/holo-desk:omr-stable';

/** Settings come from the environment (.env when run by hand, the compose file in Docker). */
export interface Config {
  /** How HO[LO] was installed here: what it tells people to run (`holo …` or `pnpm …`). */
  install: Install;
  /**
   * The supervisor that started this server (an installed copy; HOLO_HOST_ID), said in /api/health, so it
   * knows its own server from another HO[LO] on the same port.
   */
  hostId?: string;
  port: number;
  host: string;
  dataDir: string;
  creationsDir: string | null;
  webDir: string;
  /** HO[LO]'s own folder (its engine's sources: what experiences' pinned engines are measured against). */
  repoDir: string;
  /** HO[LO] as a network MIDI session (RTP-MIDI: an iPhone's USB MIDI, a Mac's network MIDI). */
  networkMidi: { port: number; host: string } | null;
  /**
   * The recognition engines, which read scanned sheet music into songs: where they answer (in Docker,
   * their own container), or null.
   */
  omrUrl?: string | null;
  /**
   * Run without Docker and given no address: the engines' image, which the server runs itself in a
   * container of its own (with no network) the first time a scan wants it. Null: it doesn't.
   */
  omrImage?: string | null;
  /** Off because the server runs in a container that wasn't given their address (not turned off). */
  omrUnset?: boolean;
  /**
   * Sites besides HO[LO]'s usual kinds (this computer, the local network, a tailnet) whose pages may
   * use the live channel and the agent: host names, host:port, or origins (HOLO_ALLOWED_HOSTS).
   */
  allowedHosts?: string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, inContainer = existsSync('/.dockerenv')): Config {
  const root = resolve(import.meta.dirname, '../../..');
  const install = installKind(env, inContainer);
  // an installed copy's data lives outside its version folders (which updates replace): never ./data there
  if (install === 'installer' && !(env.HOLO_DATA_DIR && isAbsolute(env.HOLO_DATA_DIR)))
    throw new Error('An installed HO[LO] needs HOLO_DATA_DIR, an absolute path (its holo.env sets it)');
  return {
    install,
    ...(env.HOLO_HOST_ID ? { hostId: env.HOLO_HOST_ID } : {}),
    port: Number(env.HOLO_PORT ?? 47800),
    // on this machine only; other devices come through Tailscale Serve (HTTPS)
    host: env.HOLO_HOST ?? '127.0.0.1',
    dataDir: resolve(root, env.HOLO_DATA_DIR ?? './data'),
    creationsDir: env.HOLO_CREATIONS_DIR ? resolve(root, env.HOLO_CREATIONS_DIR) : null,
    webDir: resolve(root, env.HOLO_WEB_DIR ?? 'apps/web/dist'),
    repoDir: root,
    // a studio served from a public name of your own, say (comma-separated)
    allowedHosts: (env.HOLO_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean),
    ...omr(env, inContainer),
    // off unless asked for: it listens on UDP (in Docker, where it's published decides who reaches it)
    networkMidi:
      env.HOLO_NETWORK_MIDI === 'on'
        ? { port: Number(env.HOLO_NETWORK_MIDI_PORT ?? 5004), host: env.HOLO_NETWORK_MIDI_HOST ?? '0.0.0.0' }
        : null,
  };
}

/**
 * The recognition engines, on unless turned off: HOLO_OMR_URL is where they answer (Docker's compose
 * file sets their container's), and set empty they're off (pnpm omr off). Not set at all, a server run
 * without Docker runs them itself, from HOLO_OMR_IMAGE (in a container of its own, when the computer
 * has Docker); one in a container it wasn't given them for goes without.
 */
function omr(env: NodeJS.ProcessEnv, inContainer: boolean): Pick<Config, 'omrUrl' | 'omrImage' | 'omrUnset'> {
  const url = env.HOLO_OMR_URL;
  if (url !== undefined) return { omrUrl: url.trim().replace(/\/$/, '') || null, omrImage: null };
  if (inContainer) return { omrUrl: null, omrImage: null, omrUnset: true };
  return { omrUrl: null, omrImage: env.HOLO_OMR_IMAGE?.trim() || OMR_IMAGE };
}
