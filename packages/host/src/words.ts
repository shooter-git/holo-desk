/**
 * What HO[LO] tells people to do on the computer it runs on, by how it was installed. A checkout and the
 * Docker image say exactly what they always have (`pnpm …`); an installed copy (the one-line installer:
 * no pnpm, no checkout) names its own `holo` command or a place in the studio instead.
 *
 * Plain strings only, no Node: the studio, the server, the CLI and the runner all use it. Where a message
 * is a sentence, each function gives the part that varies, and the caller keeps the rest as it was.
 */

/** How HO[LO] was installed where it runs: the installer's copy, the Docker image, or a checkout. */
export type Install = 'installer' | 'docker' | 'checkout';

const installed = (k: Install) => k === 'installer';

/** After "No runner is connected: ". */
export const startRunner = (k: Install): string =>
  installed(k)
    ? 'HO[LO] starts it itself: restart HO[LO] on the computer it runs on (holo host restart)'
    : 'start it on the computer HO[LO] runs on (pnpm runner; on Linux, pnpm run runner-service on keeps it running)';

/** When the runner went while a request was being sent. */
export const runnerGone = (k: Install): string =>
  installed(k)
    ? 'The runner disconnected: restart HO[LO] on the computer it runs on (holo host restart)'
    : 'The runner disconnected: start it again with pnpm runner';

/** When a creation needs its runner and none is there. */
export const noCreationRunner = (k: Install): string =>
  installed(k)
    ? 'No creation runner is running. HO[LO] runs one itself: restart HO[LO] on the computer it runs on (holo host restart)'
    : 'No creation runner is running. Start one on the computer that has the creation: pnpm runner';

/** `holo render`'s help: what it needs. */
export const renderNeeds = (k: Install): string =>
  installed(k) ? '(needs the runner, which HO[LO] keeps running)' : '(needs `pnpm runner` on the host)';

/** The command that prints a pairing code on the computer HO[LO] runs on. */
export const pairCommand = (k: Install): string => (installed(k) ? 'holo pair' : 'pnpm holo pair');

/** After "Needs HO[LO] opened over HTTPS: ". */
export const httpsWhere = (k: Install): string =>
  installed(k)
    ? 'on your tailnet (Settings › Other devices).'
    : 'on your tailnet (pnpm tailnet on) or your local network (pnpm lan on).';

/** `holo pair`, when no other device can reach HO[LO] yet. */
export const otherDevices = (k: Install): string =>
  installed(k)
    ? 'Another device reaches HO[LO] once it is on your tailnet (holo tailnet on, or Settings › Other devices):'
    : 'Another device reaches HO[LO] once pnpm tailnet on (a tailnet) or pnpm lan on (your network) is on:';

/** When an experience builds with a newer engine than the studio's (lower case: callers capitalize). */
export const newerStudio = (k: Install): string =>
  installed(k) ? 'update HO[LO] (holo host update)' : 'rebuild the studio (pnpm up)';

/** The recognition engines are turned off. `short`: the server's message. */
export const omrOff = (k: Install, short = false): string => {
  if (installed(k))
    return short
      ? 'The recognition engines are turned off (HOLO_OMR_URL in holo.env)'
      : 'The recognition engines are turned off where HO[LO] runs (HOLO_OMR_URL in its holo.env turns them off).';
  return short
    ? 'The recognition engines are turned off (pnpm omr on)'
    : 'The recognition engines are turned off where HO[LO] runs (pnpm omr on turns them on).';
};

/** The recognition engines aren't answering. */
export const omrQuiet = (k: Install): string =>
  installed(k)
    ? 'The recognition engines aren’t answering. If that lasts, restart HO[LO] where it runs (holo host restart).'
    : 'The recognition engines aren’t answering. If that lasts, pnpm omr on, where HO[LO] runs, starts them.';

/** Network MIDI, when only the host can reach it. */
export const netMidiLocal = (k: Install): string =>
  installed(k)
    ? 'Only the host can reach it now: set HOLO_NETWORK_MIDI_HOST in its holo.env, then holo host restart.'
    : 'Only the host can reach it now: run pnpm netmidi on (your tailnet) or pnpm netmidi lan there.';

/** After "HO[LO] isn't answering at <address>. " in the terminal commands. `serve`: `holo pair`'s wording. */
export const startHolo = (k: Install, serve = false): string => {
  if (installed(k)) return 'Start it (holo host start) or set HOLO_URL.';
  return serve
    ? 'Start it (pnpm start, or pnpm run update for Docker) or set HOLO_URL.'
    : 'Start it (pnpm dev, or pnpm up for Docker) or set HOLO_URL.';
};

/** When a harness's installer finished but the runner can't find what it installed. */
export const notSeen = (k: Install): string =>
  installed(k)
    ? 'Installed in ~/.local/bin, which the runner doesn’t see yet: restart HO[LO] (holo host restart)'
    : 'Installed in ~/.local/bin, which the runner doesn’t see: run `pnpm run runner-service on` again on the host';
