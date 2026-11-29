/**
 * Stop on Ctrl C (SIGINT) or a service manager's stop (SIGTERM): run `stop`, then end by that same signal
 * rather than by an exit code. A process ended by SIGTERM or SIGINT is a clean stop to systemd; one that
 * exits 143 (128 + 15, what a shell reports for either) is logged as failed, and its unit is left "failed"
 * after every stop and restart. A shell still reports 130 or 143, as before.
 *
 * Should something else still listen for the signal (so it doesn't end the process), it exits with that
 * code a second later.
 */
export function stopOnSignal(stop: () => void): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stop();
      // this listener is gone, so the signal now does what it does by default: end the process
      process.kill(process.pid, signal);
      setTimeout(() => process.exit(signal === 'SIGINT' ? 130 : 143), 1000);
    });
  }
}
