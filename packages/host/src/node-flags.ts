/**
 * The preload flags a process was started with (`--require …`, `--import …`), to pass on to the Node
 * processes it starts itself. An installed copy of HO[LO] runs every process with
 * `--require <bundle>/packages/host/src/loader.cjs`, which finds HO[LO]'s own packages without links; a
 * child started without it couldn't import them. Other flags (`--watch`, `--env-file`, …) stay behind:
 * the callers pass the ones a child needs themselves. A checkout or the Docker image is started with
 * no preloads, so its children get exactly the flags they always did.
 */
export function preloadFlags(execArgv: readonly string[] = process.execArgv): string[] {
  const out: string[] = [];
  for (let i = 0; i < execArgv.length; i++) {
    const a = execArgv[i] as string;
    if ((a === '--require' || a === '-r' || a === '--import') && i + 1 < execArgv.length) {
      out.push(a, execArgv[i + 1] as string);
      i++;
    } else if (a.startsWith('--require=') || a.startsWith('--import=')) out.push(a);
  }
  return out;
}
