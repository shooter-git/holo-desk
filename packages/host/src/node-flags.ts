import { flushCompileCache } from 'node:module';
import { compiledFolder } from './compiled.cjs';

/**
 * The flags to start a Node child of an installed copy of HO[LO] with: `--require <absolute path of
 * loader.cjs>`, which finds HO[LO]'s packages without links, when this process was started with it, and
 * nothing otherwise. Only the loader is passed on, by the absolute path it recorded itself, so a child
 * started in another folder (the MCP server runs in a job's workspace) still finds it, and no other
 * tool's preload (a debugger's, a test runner's) is carried along. A checkout or the Docker image never
 * loads the loader, so their children start exactly as they always did.
 */
export function loaderFlags(): string[] {
  const loader = (globalThis as Record<symbol, unknown>)[Symbol.for('holo.loader')];
  return typeof loader === 'string' ? ['--require', loader] : [];
}

/**
 * What to add to a Node child's environment for it, and the Workers it starts, to keep what they compile in a
 * folder of `parent` (compiled.cjs), so the next one starts sooner. Nothing when there can't be one, when
 * `env` has Node's own variables for it (they stand), and in an installed copy, whose loader sees to it.
 */
export function compiledEnv(parent: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (loaderFlags().length || env.NODE_COMPILE_CACHE || env.NODE_DISABLE_COMPILE_CACHE) return {};
  const folder = compiledFolder(parent);
  return folder ? { NODE_COMPILE_CACHE: folder } : {};
}

/**
 * Keep what this program has compiled so far, once it's done with what it's at. Node does it only as a
 * program ends by itself: one ended by a signal, as HO[LO]'s children and MCP servers are, would keep
 * nothing. Quick where all of it was kept before, and nothing to do where nothing is.
 */
export function flushCompiled(): void {
  setImmediate(() => {
    try {
      flushCompileCache();
    } catch {
      // the next start compiles it again
    }
  });
}
