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
