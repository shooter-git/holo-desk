import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig();
const { app } = await buildApp(config);

await app.listen({ port: config.port, host: config.host });
console.log(`HO[LO] Desk on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);

// Stopping closes the live channel's connections and drops what's left after a second (app.ts); if
// anything still holds the server up, it exits anyway a few seconds on. A second signal: at once.
let stopping = false;
function stop(): void {
  if (stopping) process.exit(1);
  stopping = true;
  setTimeout(() => process.exit(0), 3000).unref();
  void app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);

// Started by an installed copy's supervisor (forked, with a channel to it): it asks with 'stop', since
// Windows has no signals to send, and a server whose supervisor is gone stops too, so none is left
// running on its own. A checkout's `pnpm dev` (node --watch) has a channel as well: its parent never
// sends 'stop' (it restarts the server with SIGTERM), and if that parent dies, stopping is right there
// too. The Docker image and `pnpm start` have no channel, so nothing changes for them.
if (process.send) {
  process.on('message', (message) => message === 'stop' && !stopping && stop());
  process.once('disconnect', () => !stopping && stop());
}
