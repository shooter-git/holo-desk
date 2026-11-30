/**
 * The supervisor's entry: `node --require <loader> main.ts run`, as bin/holo-host starts it at sign-in.
 * HOLO_HOME (set by the wrapper) says where HO[LO] is installed.
 */
import { holoHome } from './layout.ts';
import { runSupervisor } from './supervisor.ts';

const [command] = process.argv.slice(2);
if (command !== 'run') {
  console.error("Usage: main.ts run (HO[LO]'s supervisor; bin/holo-host starts it)");
  process.exit(2);
}
process.exit(await runSupervisor({ home: holoHome() }));
