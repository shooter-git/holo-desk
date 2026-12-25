/**
 * HO[LO]'s MCP protocol: JSON-RPC 2.0 over stdio, a message a line, written by hand so it needs nothing
 * beyond Node. Two servers speak it, with the same tools from the same registry:
 *
 * - the in-app agent's (mcp.ts), which a harness starts for one sealed job, its tools reaching HO[LO]
 *   through the job's routes (`httpJobApi`);
 * - `holo mcp` (packages/cli), which any MCP app starts, its tools reaching HO[LO] as the `holo` command
 *   does (`terminalApi`), with a few of the terminal's own.
 *
 * Changes run one at a time, in the order they were called; reading runs alongside. stdout carries
 * JSON-RPC only (`claimStdout`).
 */
import { readFileSync } from 'node:fs';
import { format } from 'node:util';
import { ApiError } from './api.ts';
import { type Args, check } from './args.ts';
import { listTools } from './tool-list.ts';
import { type Tool, type ToolContext, ToolError, type ToolResult } from './tools/common.ts';

/**
 * The protocol versions understood, newest first; a client asking for another gets the newest.
 * Claude Code, Cursor and Antigravity ask for 2025-11-25, Codex for 2025-06-18 (docs/agent-harnesses.md).
 */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const VERSION = packageVersion();

type Id = string | number | null;
export type Message = Record<string, unknown>;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
/** What MCP answers for a resource it doesn't have. */
const RESOURCE_NOT_FOUND = -32002;

const reply = (id: Id, result: unknown): Message => ({ jsonrpc: '2.0', id, result });
const failure = (id: Id, code: number, message: string, data?: unknown): Message => ({
  jsonrpc: '2.0',
  id,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
});

const isId = (v: unknown): v is Id => typeof v === 'string' || typeof v === 'number' || v === null;

/** One call of a tool, as a server's own `run` is given it. */
export interface ToolCall {
  tool: Tool;
  /** Its arguments, checked. */
  args: Args;
  /** The server's context, with notes of the call's own. */
  ctx: ToolContext;
  /**
   * Tells the client how far a long call has got: only when it asked to be told (a progressToken in
   * the call's `_meta`). `progress` grows with each one (one that doesn't is left out).
   */
  progress?: (progress: number, total?: number, message?: string) => void;
}

/** A resource as `resources/list` gives it. */
export interface ResourceInfo {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

/** A family of resources, as `resources/templates/list` gives it. */
export interface ResourceTemplate {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

/** Read-only resources a server offers beside its tools. */
export interface Resources {
  list(): Promise<ResourceInfo[]>;
  templates: readonly ResourceTemplate[];
  /** A resource's text, or null when there's no such resource (or none this server reaches). */
  read(uri: string): Promise<{ text: string; mimeType: string } | null>;
}

/** What a client says of itself when it starts (`initialize`'s params). */
export interface ClientHello {
  protocolVersion?: unknown;
  clientInfo?: { name?: unknown; title?: unknown; version?: unknown };
  [key: string]: unknown;
}

export interface ServerOptions {
  tools: readonly Tool[];
  ctx: ToolContext;
  version?: string;
  /** Where the server's own notes go (stderr), never the protocol. */
  log?: (line: string) => void;
  /**
   * The most its tool list may come to, in bytes, for a harness that keeps only so much of one
   * (`listTools`); none: the tools' own descriptions, in full.
   */
  toolBytes?: number;
  /** Called on each `initialize`, with what the client said of itself: a client has started the server. */
  onInitialize?: (hello: ClientHello) => void;
  /** Called when a call of finish goes through (not when it's refused): the turn has its reply. */
  onFinish?: () => void;
  /** How a call runs, when not as the tool alone (`holo mcp`'s: on the song it's on, waiting out a long one). */
  run?: (call: ToolCall) => Promise<ToolResult>;
  /** Messages to the client that answer nothing (progress): serveStdio writes them out. */
  notify?: (msg: Message) => void;
  /** Read-only resources: offered (and said in `initialize`) only when given. */
  resources?: Resources;
  /** What the client is told of the server at `initialize`, for its model. */
  instructions?: string;
}

export interface Server {
  /** One line from the client: its answer, if it needs one (a notification gets none). */
  handle(line: string): Promise<Message | Message[] | null>;
}

/** A queue of one: each change starts when the one called before it has finished. */
function serial() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
}

const isToken = (v: unknown): v is string | number => typeof v === 'string' || typeof v === 'number';

export function createServer(opts: ServerOptions): Server {
  const { tools, ctx } = opts;
  const log = opts.log ?? (() => undefined);
  const locked = serial();
  const byName = new Map(tools.map((t) => [t.name, t]));
  /** Tool calls under way, by id; those the client has cancelled (notifications/cancelled) get no answer. */
  const running = new Set<Id>();
  const cancelled = new Set<Id>();

  /** The progress of a call whose client asked for it, sent as notifications (none once it's cancelled). */
  function progressOf(id: Id, params: Message): ToolCall['progress'] {
    const meta = params._meta;
    const token =
      typeof meta === 'object' && meta !== null ? (meta as { progressToken?: unknown }).progressToken : undefined;
    const notify = opts.notify;
    if (!isToken(token) || !notify) return undefined;
    let last = Number.NEGATIVE_INFINITY;
    return (progress, total, message) => {
      if (!(progress > last) || cancelled.has(id)) return;
      last = progress;
      notify({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: {
          progressToken: token,
          progress,
          ...(total !== undefined ? { total } : {}),
          ...(message ? { message } : {}),
        },
      });
    };
  }

  async function call(id: Id, params: Message): Promise<Message> {
    const name = params.name;
    if (typeof name !== 'string') return failure(id, INVALID_PARAMS, 'tools/call needs the tool\'s "name"');
    const tool = byName.get(name);
    if (!tool) return failure(id, INVALID_PARAMS, `Unknown tool: ${name}`);
    // _meta is the client's (a progress token, Codex's turn metadata): never one of the tool's arguments
    const given = params.arguments;
    const args =
      typeof given === 'object' && given !== null && !Array.isArray(given) && '_meta' in given
        ? Object.fromEntries(Object.entries(given).filter(([k]) => k !== '_meta'))
        : given;
    const checked = check(tool.args, args);
    if (!checked.ok) {
      return reply(id, {
        content: [{ type: 'text', text: `The arguments for ${name} aren't right:\n- ${checked.errors.join('\n- ')}` }],
        isError: true,
      });
    }
    // (each call its own notes, said after its reply)
    const call: ToolContext = { ...ctx, notes: [] };
    const own = opts.run;
    const progress = own ? progressOf(id, params) : undefined;
    const run = own
      ? () => own({ tool, args: checked.args, ctx: call, ...(progress ? { progress } : {}) })
      : () => tool.run(call, checked.args);
    let result: ToolResult;
    try {
      // changes, and the turn's end, wait their turn; reading doesn't
      result = await (tool.kind === 'change' || tool.kind === 'ask' ? locked(run) : run());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // a mistake in the request is the model's to fix; anything else is worth a note for whoever looks
      if (!(err instanceof ToolError) && !(err instanceof ApiError))
        log(`${name}: ${err instanceof Error ? err.stack : message}`);
      return reply(id, { content: [{ type: 'text', text: message || `${name} failed` }], isError: true });
    }
    if (name === 'finish') opts.onFinish?.();
    if (tool.kind === 'change' && result.progress) {
      ctx.api.progress(result.progress.slice(0, 200)).catch((err: unknown) => {
        log(`progress: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
    // a picture bigger than the harness shows its model would never be seen: left out, and said
    const limit = ctx.pictureBytes;
    const images = result.images ?? [];
    const fits = limit === undefined ? images : images.filter((i) => Buffer.byteLength(i.data, 'base64') <= limit);
    const left = images.length - fits.length;
    const note =
      left && limit !== undefined
        ? `\n(${left === 1 ? 'A picture was' : `${left} pictures were`} left out: here you are shown only pictures up to ${Math.round(limit / 1000)} KB, and ${left === 1 ? 'it is' : 'they are'} bigger. Say that you can't see ${left === 1 ? 'it' : 'them'}; don't guess what ${left === 1 ? 'it shows' : 'they show'}.)`
        : '';
    const notes = call.notes?.length ? `\n${[...new Set(call.notes)].join('\n')}` : '';
    return reply(id, {
      content: [
        { type: 'text', text: `${result.text}${notes}${note}` },
        ...fits.map((i) => ({ type: 'image', data: i.data, mimeType: i.mime })),
      ],
    });
  }

  async function read(id: Id, params: Message, resources: Resources): Promise<Message> {
    const uri = params.uri;
    if (typeof uri !== 'string') return failure(id, INVALID_PARAMS, 'resources/read needs the resource\'s "uri"');
    let found: { text: string; mimeType: string } | null;
    try {
      found = await resources.read(uri);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!(err instanceof ToolError) && !(err instanceof ApiError))
        log(`resources/read ${uri}: ${err instanceof Error ? err.stack : message}`);
      return failure(id, INTERNAL_ERROR, message || `${uri} couldn't be read`);
    }
    if (!found) return failure(id, RESOURCE_NOT_FOUND, 'Resource not found', { uri });
    return reply(id, { contents: [{ uri, mimeType: found.mimeType, text: found.text }] });
  }

  async function one(msg: unknown): Promise<Message | null> {
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg))
      return failure(null, INVALID_REQUEST, 'Not a JSON-RPC message');
    const m = msg as Message;
    const hasId = 'id' in m;
    const id: Id = isId(m.id) ? m.id : null;
    if (m.jsonrpc !== '2.0' || (hasId && !isId(m.id)))
      return hasId ? failure(id, INVALID_REQUEST, 'Not JSON-RPC 2.0') : null;
    // an answer to something we never ask, or a notification: nothing to say
    if (typeof m.method !== 'string') return null;
    if (!hasId) {
      // a call the client gave up on (its own timeout, say): its work carries on (a call again joins a long
      // job), but it gets no answer, as the protocol asks
      if (m.method === 'notifications/cancelled') {
        const asked = (m.params as { requestId?: unknown } | undefined)?.requestId;
        if (isToken(asked) && running.has(asked)) cancelled.add(asked);
      }
      return null;
    }
    const params =
      typeof m.params === 'object' && m.params !== null && !Array.isArray(m.params) ? (m.params as Message) : {};
    const resources = opts.resources;
    switch (m.method) {
      case 'initialize': {
        opts.onInitialize?.(params as ClientHello);
        const asked = params.protocolVersion;
        const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked)
          ? asked
          : PROTOCOL_VERSIONS[0];
        return reply(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            ...(resources ? { resources: { subscribe: false, listChanged: false } } : {}),
          },
          serverInfo: { name: 'holo', version: opts.version ?? VERSION },
          ...(opts.instructions ? { instructions: opts.instructions } : {}),
        });
      }
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: listTools(tools, ctx.middleC, opts.toolBytes).listed });
      case 'tools/call': {
        running.add(id);
        try {
          const answer = await call(id, params);
          return cancelled.has(id) ? null : answer;
        } finally {
          running.delete(id);
          cancelled.delete(id);
        }
      }
      case 'resources/list':
        if (!resources) break;
        try {
          return reply(id, { resources: await resources.list() });
        } catch (err) {
          return failure(id, INTERNAL_ERROR, err instanceof Error ? err.message : String(err));
        }
      case 'resources/templates/list':
        if (!resources) break;
        return reply(id, { resourceTemplates: resources.templates });
      case 'resources/read':
        if (!resources) break;
        return read(id, params, resources);
    }
    // anything else (Claude's server/discover probe, prompts/*, resources/* where there are none) isn't offered
    return failure(id, METHOD_NOT_FOUND, `Method not found: ${m.method}`);
  }

  return {
    async handle(line) {
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return failure(null, PARSE_ERROR, 'Parse error');
      }
      if (Array.isArray(msg)) {
        if (!msg.length) return failure(null, INVALID_REQUEST, 'An empty batch');
        const answers = (await Promise.all(msg.map(one))).filter((a): a is Message => a !== null);
        return answers.length ? answers : null;
      }
      return one(msg);
    },
  };
}

/**
 * A stream's lines, each ended by "\n" (or "\r\n") and by nothing else: node:readline ends one at U+2028
 * and U+2029 too, which JSON may hold as they are (lyrics pasted from a web page), and a message cut in
 * two there is never answered. The last line counts without its ending.
 */
async function* linesOf(input: NodeJS.ReadableStream): AsyncGenerator<string> {
  input.setEncoding('utf8');
  let rest = '';
  for await (const chunk of input as AsyncIterable<string>) {
    // (only what just came is searched: a message of several MB comes in many pieces)
    let from = 0;
    for (let i = chunk.indexOf('\n'); i >= 0; i = chunk.indexOf('\n', from)) {
      yield (rest + chunk.slice(from, i)).replace(/\r$/, '');
      rest = '';
      from = i + 1;
    }
    rest += chunk.slice(from);
  }
  if (rest) yield rest.replace(/\r$/, '');
}

/** Serve over a pair of streams until the input ends; answers in flight then get a moment to finish. */
export async function serveStdio(
  opts: ServerOptions & { input?: NodeJS.ReadableStream; write?: (text: string) => void },
): Promise<void> {
  const input = opts.input ?? process.stdin;
  const write = opts.write ?? ((text: string) => void process.stdout.write(text));
  const server = createServer({ notify: (msg) => write(`${JSON.stringify(msg)}\n`), ...opts });
  const pending = new Set<Promise<void>>();
  for await (const line of linesOf(input)) {
    if (!line.trim()) continue;
    const p: Promise<void> = server
      .handle(line)
      .then((answer) => {
        if (answer) write(`${JSON.stringify(answer)}\n`);
      })
      .catch((err: unknown) => opts.log?.(`internal: ${err instanceof Error ? err.stack : String(err)}`))
      .finally(() => pending.delete(p));
    pending.add(p);
  }
  await Promise.race([Promise.allSettled([...pending]), new Promise((ok) => setTimeout(ok, 2000).unref())]);
}

/**
 * stdout is the protocol: only the answers are written to it. Whatever else is printed (console, a
 * library writing to stdout itself) goes to stderr, where the client keeps it as a log. Returns the
 * protocol's own writer.
 */
export function claimStdout(): (text: string, done?: () => void) => boolean {
  for (const k of ['log', 'info', 'warn', 'debug'] as const) {
    console[k] = (...a: unknown[]) => process.stderr.write(`${format(...a)}\n`);
  }
  const protocol = process.stdout.write.bind(process.stdout) as (text: string, done?: () => void) => boolean;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) =>
    (process.stderr.write as (...a: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
  process.stdout.on('error', () => process.exit(0));
  return protocol;
}
