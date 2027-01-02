/**
 * HO[LO]'s MCP server for the in-app agent: JSON-RPC 2.0 over stdio, a message a line, written by
 * hand so it needs nothing beyond Node. The runner starts it as the harness's only tool server:
 *
 *     node --disable-warning=ExperimentalWarning packages/agent/src/mcp.ts
 *
 * with HOLO_URL (the server), HOLO_JOB (the job), HOLO_JOB_TOKEN_FILE (where the job token is; the
 * token itself is never in the environment or argv) and HOLO_MIDDLE_C ("C3" or "C4", the studio's
 * note naming). With HOLO_MCP_READY_FILE, it writes that (empty) file when a harness first says
 * `initialize`: how the runner knows a harness that doesn't say so started it (Antigravity). With
 * HOLO_TOOL_BYTES, its tool list is made to fit that many bytes (`listTools`: Antigravity's). With
 * HOLO_PLAYBOOK=1 the tools are the Mixing playbook's (playbook.ts).
 *
 * stdout carries JSON-RPC only: anything else printed goes to stderr. Changes run one at a time, in
 * the order they were called; reading runs alongside. It exits when stdin closes.
 */
import { realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushCompiled } from '@holo/host/node-flags';
import type { MiddleC } from '@holo/session';
import { httpJobApi } from './api.ts';
import { dropProviderKeys } from './harness/env.ts';
import { FINISHED_FILE } from './harness/workspace.ts';
import { claimStdout, serveStdio, VERSION } from './mcp-protocol.ts';
import { newMemory, type ToolContext } from './tools/common.ts';
import { toolsFor } from './tools/playbook.ts';

// (the protocol is shared with `holo mcp`: mcp-protocol.ts)
export {
  type ClientHello,
  createServer,
  PROTOCOL_VERSIONS,
  type Resources,
  type Server,
  type ServerOptions,
  serveStdio,
  type ToolCall,
  VERSION,
} from './mcp-protocol.ts';

async function main(): Promise<void> {
  // a harness may hand its own environment on (a run on a key has the key in it): HO[LO]'s tools never
  // need one, so none stays here, whatever a tool is made to do
  dropProviderKeys(process.env);
  const err = (line: string) => process.stderr.write(`[holo mcp] ${line}\n`);
  // stdout is the protocol: whatever else is printed goes to stderr, where the harness keeps it as a log
  const protocol = claimStdout();
  process.on('unhandledRejection', (e) => err(`unhandled: ${e instanceof Error ? e.message : String(e)}`));
  const base = process.env.HOLO_URL ?? `http://127.0.0.1:${process.env.HOLO_PORT ?? 47800}`;
  const job = process.env.HOLO_JOB;
  const tokenFile = process.env.HOLO_JOB_TOKEN_FILE;
  if (!job || !tokenFile) {
    err('HOLO_JOB and HOLO_JOB_TOKEN_FILE must be set: the runner starts this server for a job');
    process.exit(2);
  }
  // the studio names middle C C3 unless set otherwise, so that's what a missing setting means
  const middleC: MiddleC = process.env.HOLO_MIDDLE_C === 'C4' ? 'C4' : 'C3';
  let api: ToolContext['api'];
  try {
    api = httpJobApi(base, job, tokenFile);
  } catch (e) {
    err(`can't read the job token: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  // one memory for the run: a listen in parts is heard as one, and the last one is kept
  // the largest picture the harness shows its model, when it has such a limit (the runner knows it)
  const pictureBytes = Number(process.env.HOLO_PICTURE_BYTES);
  const ctx: ToolContext = {
    api,
    middleC,
    memory: newMemory(),
    ...(Number.isInteger(pictureBytes) && pictureBytes > 0 ? { pictureBytes } : {}),
  };
  const ready = process.env.HOLO_MCP_READY_FILE;
  const onInitialize = ready
    ? () => {
        try {
          writeFileSync(ready, '', { mode: 0o600 });
        } catch (e) {
          err(`can't mark the server started: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    : undefined;
  // beside the job's token, in the run's workspace: the runner reads it when the run ends
  const finished = join(dirname(tokenFile), FINISHED_FILE);
  const onFinish = () => {
    try {
      writeFileSync(finished, '', { mode: 0o600 });
    } catch (e) {
      err(`can't mark the turn finished: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // the most its tool list may come to, when the harness keeps only so much of one (the runner knows it)
  const toolBytes = Number(process.env.HOLO_TOOL_BYTES);
  // (kept before it serves: a harness may end it with a signal)
  flushCompiled();
  await serveStdio({
    tools: toolsFor(process.env.HOLO_PLAYBOOK === '1'),
    ctx,
    version: VERSION,
    ...(Number.isInteger(toolBytes) && toolBytes > 0 ? { toolBytes } : {}),
    log: err,
    write: (t) => void protocol(t),
    onFinish,
    ...(onInitialize ? { onInitialize } : {}),
  });
  protocol('', () => process.exit(0));
}

/** Run as a program (not imported by a test): node …/mcp.ts. */
function isEntry(): boolean {
  if ((import.meta as { main?: boolean }).main === true) return true;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) void main();
