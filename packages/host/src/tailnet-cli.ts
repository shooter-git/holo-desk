/**
 * `holo tailnet on|off|status`: HO[LO] on your tailnet, for your other devices (Tailscale Serve, with a
 * trusted certificate; only devices signed in to your Tailscale reach it). Says what's in the way, and
 * what to do, when Tailscale isn't ready. Settings › Other devices does the same from the studio.
 */
import {
  findTailscale,
  readTailnet,
  type TailnetChange,
  tailnetOff,
  tailnetOn,
  tailnetPorts,
  tailnetSays,
  tailscale,
} from './tailscale.ts';

export const TAILNET_HELP = `holo tailnet: HO[LO] on your tailnet, for your other devices (with Tailscale)
  holo tailnet status                 whether it's on, and at which address; what's in the way if it can't be
  holo tailnet on                     serve HO[LO] to the devices signed in to your Tailscale, over HTTPS
  holo tailnet off                    stop (anything else Tailscale serves is left alone)`;

const print = (s: TailnetChange, envFile: string) => {
  for (const line of tailnetSays(s, process.platform, envFile)) console.log(line);
};

/** Runs it; the exit code: 0 when it's as asked (or, for status, whatever it is), 1 otherwise. */
export async function tailnetCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  envFile = 'holo.env',
  find: (env: NodeJS.ProcessEnv) => string | null = findTailscale,
): Promise<number> {
  const [command = 'status'] = argv;
  const bin = find(env);
  const run = bin ? tailscale(bin) : null;
  const ports = tailnetPorts(env);
  if (command === 'status') {
    print(await readTailnet(run, ports), envFile);
    return 0;
  }
  if (command === 'on') {
    const done = await tailnetOn(run, ports, {
      onLink: (url) => {
        console.log('Your tailnet doesn’t give its devices HTTPS certificates yet, which HO[LO] needs.');
        console.log(`Turn them on here (this waits until they are): ${url}`);
      },
    });
    print(done, envFile);
    return done.state === 'on' ? 0 : 1;
  }
  if (command === 'off') {
    const done = await tailnetOff(run, ports);
    if (done.state === 'off' || done.state === 'port-taken' || done.state === 'no-https') {
      console.log('Off.');
      return 0;
    }
    print(done, envFile);
    return 1;
  }
  console.log(TAILNET_HELP);
  return command === 'help' || command === '--help' ? 0 : 1;
}
