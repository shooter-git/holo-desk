// Opens HO[LO] to your own devices over HTTPS with a trusted certificate, through Tailscale Serve:
//   pnpm tailnet on | off | status
// Browsers only allow MIDI and low-latency audio on a secure page, so a laptop, another computer or a
// phone on your tailnet opens https://<this machine>.<tailnet>.ts.net:<HOLO_TAILNET_HTTPS>. Only
// devices signed in to your tailnet can reach it. Nothing else in Tailscale's configuration changes.
// How Tailscale is read and driven is packages/host/src/tailscale.ts (`holo tailnet` uses it too).
import {
  findTailscale,
  readTailnet,
  serveTarget,
  tailnetOff,
  tailnetOn,
  tailnetPorts,
  tailnetSays,
  tailscale,
} from '../packages/host/src/tailscale.ts';

const [command = 'status'] = process.argv.slice(2);
const ports = tailnetPorts();
const target = serveTarget(ports);
const bin = findTailscale();
const run = bin ? tailscale(bin) : null;

/** Tailscale isn't ready to serve: what it says, as before for "not installed or not connected". */
function notReady(s) {
  if (['not-installed', 'not-running', 'signed-out', 'stopped', 'starting', 'other-user'].includes(s.state))
    console.error('Tailscale is not installed or not connected on this machine.');
  else for (const line of tailnetSays(s, process.platform, '.env')) console.error(line);
  process.exit(1);
}

const now = await readTailnet(run, ports);
if (command === 'on') {
  if (now.state === 'port-taken') {
    console.error(
      `Tailnet port ${ports.https} already serves ${now.serves}. Set HOLO_TAILNET_HTTPS in .env to a free port.`,
    );
    process.exit(1);
  }
  if (now.state !== 'on' && now.state !== 'off' && now.state !== 'no-https') notReady(now);
  const done = await tailnetOn(run, ports, {
    onLink: (url) => console.log(`Your tailnet doesn't give its devices HTTPS certificates yet. Turn them on: ${url}`),
  });
  if (done.state !== 'on') notReady(done);
  console.log(`On: ${done.url}`);
  console.log('Open it on any device signed in to your Tailscale (with Tailscale on).');
} else if (command === 'off') {
  if (now.state === 'on') {
    const done = await tailnetOff(run, ports);
    if (done.state === 'on' || done.state === 'operator' || done.state === 'failed') notReady(done);
  } else if (now.state !== 'off' && now.state !== 'port-taken' && now.state !== 'no-https') notReady(now);
  console.log('Off.');
} else {
  if (now.state === 'on') console.log(`On: ${now.url} → ${target}`);
  else if (now.state === 'port-taken') console.log(`Port ${ports.https} serves ${now.serves}`);
  else if (now.state === 'off') console.log(`Off (${now.url} would serve ${target})`);
  else notReady(now);
}
