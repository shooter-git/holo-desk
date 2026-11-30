import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

type App = Awaited<ReturnType<typeof buildApp>>['app'];

// Stopping closes the live channel's connections and drops what's left after a second (app.ts); if
// anything still holds the server up, it exits anyway a few seconds on. A second signal: at once.
// Asked while it's still being built, it closes once built (or exits at those few seconds).
let app: App | null = null;
let stopping = false;
function stop(): void {
  if (stopping) process.exit(1);
  stopping = true;
  setTimeout(() => process.exit(0), 3000).unref();
  void app?.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}

// All listened for before anything starts, so a stop that comes while it's starting isn't missed.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);

// Started by an installed copy's supervisor (forked, with a channel to it): it asks with 'stop', since
// Windows has no signals to send, and a server whose supervisor is gone stops too, so none is left
// running on its own. A checkout's `pnpm dev` (node --watch) has a channel as well: its parent never
// sends 'stop' (it restarts the server with SIGTERM), and if that parent dies, stopping is right there
// too. The Docker image and `pnpm start` have no channel, so nothing changes for them.
if (process.send) {
  process.on('message', (message) => message === 'stop' && !stopping && stop());
  process.once('disconnect', () => !stopping && stop());
  // the supervisor went while modules were loading: its disconnect has come and gone
  if (!process.connected) stop();
}

const config = loadConfig();
const built = (await buildApp(config)).app;
app = built;
if (stopping) {
  await built.close();
  process.exit(0);
}

await built.listen({ port: config.port, host: config.host });
console.log(`HO[LO] Desk on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
