/**
 * The supervisor's entry: `node --require <loader> main.ts run`, as bin/holo-host starts it at sign-in.
 * HOLO_HOME (set by the wrapper) says where HO[LO] is installed.
 */
import { join } from 'node:path';
import { holoHome, layout } from './layout.ts';
import { RotatingLog } from './logs.ts';
import { runSupervisor } from './supervisor.ts';

const [command] = process.argv.slice(2);
if (command !== 'run') {
  console.error("Usage: main.ts run (HO[LO]'s supervisor; bin/holo-host starts it)");
  process.exit(2);
}
const home = holoHome();
try {
  process.exit(await runSupervisor({ home }));
} catch (err) {
  // started at sign-in there's no terminal to show this: it goes in host.log
  const log = new RotatingLog(join(layout(home).logs, 'host.log'));
  log.line(`The supervisor failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  log.close();
  console.error(err);
  process.exit(1);
}
