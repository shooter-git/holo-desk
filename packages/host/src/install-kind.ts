import { existsSync } from 'node:fs';
import type { Install } from './words.ts';

/**
 * How HO[LO] was installed where this process runs: `installer` when the installer's settings say so
 * (`HOLO_INSTALL=installer` in its holo.env), `docker` in a container, `checkout` otherwise.
 */
export function installKind(env: NodeJS.ProcessEnv = process.env, inContainer = existsSync('/.dockerenv')): Install {
  if (env.HOLO_INSTALL === 'installer') return 'installer';
  return inContainer ? 'docker' : 'checkout';
}
