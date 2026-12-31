// Whether HO[LO] can still use a given Codex (docs/agent-harnesses.md, "Codex"), in two steps:
//   - can it be sealed, checked the way the runner checks it: `codex debug prompt-input` with a run's
//     switches;
//   - does a run go through: `codex exec` as the runner starts it, calling a stub of HO[LO]'s MCP server,
//     its stream read by the runner's own reader (tripwire and all). What the model says comes from a
//     stand-in for OpenAI's API on this computer.
// Both in an empty CODEX_HOME: nothing signs in and no model is called. .github/workflows/codex-check.yml
// runs it every day against Codex's newest release and newest test build, so a Codex that HO[LO] would
// refuse, or stop, is found before users update.
//
//   node tools/codex-check.mjs <path to codex> [release | test build]
//
// Prints what it found as Markdown (and, on GitHub, as the job's summary, with a title and body for an
// issue). Exits 1 when HO[LO] would refuse this Codex, or its run didn't go through.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CODEX_DISABLED,
  codexArgs,
  codexExtraTools,
  codexProbeArgs,
  codexReader,
} from '../packages/agent/src/harness/codex.ts';

const code = (s) => `\`${s}\``;

/** Feature names in `codex features list` (name, stage, on), with their stage. */
export function featureStages(stdout) {
  const stages = new Map();
  for (const line of stdout.split('\n')) {
    const [name, stage, on] = line.trim().split(/\s{2,}/);
    if (name && stage && on) stages.set(name, stage);
  }
  return stages;
}

/** What a tried run's stream comes to, read as the runner reads it: `stdout` and `stderr` are its lines. */
export function readRun(stdout, stderr) {
  const reader = codexReader();
  const seen = [];
  const called = [];
  for (const line of stdout) {
    if (!line.trim().startsWith('{')) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    seen.push(...reader.event(e));
    // HO[LO]'s calls that were answered: one only started says nothing of what the model got
    if (e.type === 'item.completed' && e.item?.type === 'mcp_tool_call' && e.item.server === 'holo')
      if (e.item.status === 'completed') called.push(e.item.tool);
  }
  for (const line of stderr) seen.push(...reader.stderr(line));
  const of = (kind) => seen.filter((x) => x.kind === kind);
  return {
    stopped: [...new Set(of('trip').map((x) => x.why))],
    called,
    failed: of('failed').at(-1)?.error ?? null,
    reply: of('text').at(-1)?.text ?? null,
  };
}

/** A script for code mode, as the model asks for one. */
const execCall = (n, input) => ({
  type: 'custom_tool_call',
  id: `ctc_${n}`,
  call_id: `call_${n}`,
  name: 'exec',
  input,
  status: 'completed',
});
const REPLY = 'All done.';
/** What the stand-in's model does, a list of the response's items for each request: a run's usual steps. */
const STEPS = [
  [execCall(1, 'text(ALL_TOOLS.map((t) => t.name))')],
  [execCall(2, 'text(await tools.mcp__holo__echo({ text: "spike-42" }))')],
  // a call that outlasts its script's yield, waited for with code mode's `wait`
  [execCall(3, '// @exec: {"yield_time_ms": 200}\ntext(await tools.mcp__holo__slow({ ms: 1500 }))')],
  [
    {
      type: 'function_call',
      id: 'fc_4',
      call_id: 'call_4',
      name: 'wait',
      // (Codex numbers a run's scripts from 1)
      arguments: '{"cell_id":"3"}',
      status: 'completed',
    },
  ],
  [
    {
      type: 'message',
      id: 'msg_5',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: REPLY, annotations: [] }],
    },
  ],
];

/** A stand-in for OpenAI's Responses API on this computer, answering each request with the next of `steps`. */
async function standIn(steps) {
  let asked = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url.endsWith('/responses')) {
        // no WebSocket here: Codex goes on over HTTP
        res.writeHead(426).end();
        return;
      }
      const output = steps[Math.min(asked, steps.length - 1)];
      const id = `resp_${++asked}`;
      const send = (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      send({ type: 'response.created', response: { id } });
      for (const [i, item] of output.entries()) {
        send({ type: 'response.output_item.added', output_index: i, item });
        send({ type: 'response.output_item.done', output_index: i, item });
      }
      const usage = { input_tokens: 100, output_tokens: 10, total_tokens: 110 };
      send({ type: 'response.completed', response: { id, output, usage } });
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

/** One run as the runner starts it, with the stand-in's address and a key only it takes. */
async function tryRun(bin, home, env) {
  const workspace = join(home, 'workspace');
  mkdirSync(workspace);
  const api = await standIn(STEPS);
  try {
    const stub = join(import.meta.dirname, 'agent-spike.mjs');
    const args = codexArgs(
      { model: null, effort: '', session: null, workspace },
      { command: process.execPath, args: [stub, 'server'], env: {} },
    );
    // (before the last argument, "-": the prompt is on stdin)
    args.splice(-1, 0, '-c', `openai_base_url=${JSON.stringify(api.url)}`);
    const child = spawn(bin, args, { cwd: workspace, env: { ...env, CODEX_API_KEY: 'stand-in' }, timeout: 60_000 });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr'])
      child[name].setEncoding('utf8').on('data', (d) => {
        out[name] += d;
      });
    child.stdin.on('error', () => undefined);
    child.stdin.end('Try the tools.\n');
    await new Promise((done) => {
      child.on('error', done);
      child.on('close', done);
    });
    return { ...readRun(out.stdout.split('\n'), out.stderr.split('\n')), stderr: out.stderr };
  } finally {
    api.close();
  }
}

/** The lines of a stderr that say something. */
const said = (stderr) =>
  stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^warning:/i.test(l));

/**
 * What the check found. The title names the finding but not the version, so the daily run adds to one
 * open issue per finding instead of opening one for every Codex build that has it. `run` is what a tried
 * run came to (null when none was tried).
 */
export function codexReport({ version, channel, probe, features, run = null }) {
  const which = `Codex ${version} (${channel})`;
  const lines = [];
  let title = '';
  if (probe.status !== 0) {
    const why = said(probe.stderr);
    if (!why.length) why.push(probe.status === null ? 'it was stopped or never started' : `exit ${probe.status}`);
    title = `Codex couldn't list its tools: ${(why.at(-1) ?? '').slice(0, 120)}`;
    lines.push(`**${which} couldn't list its tools**, so HO[LO] would refuse it.`, '', '```', ...why.slice(-8), '```');
  } else {
    const extra = codexExtraTools(probe.stdout);
    if (!extra) {
      title = "Codex didn't list its tools";
      lines.push(`**${which} didn't list its tools**, so HO[LO] would refuse it.`);
    } else if (extra.length) {
      title = `Codex gives the model tools HO[LO] doesn't know: ${extra.join(', ')}`.slice(0, 200);
      lines.push(
        `**${which} gives the model tools HO[LO] doesn't know**, so HO[LO] would refuse it:`,
        '',
        ...extra.map((t) => `- ${code(t)}`),
        '',
        'For each, find out what it can do: `codex debug prompt-input` with the switches in',
        '`docs/agent-harnesses.md` ("Codex") shows its description. Turn it off with a setting if there is one;',
        "allow it in `packages/agent/src/harness/codex.ts` only if it can't reach files, commands or the network.",
      );
    } else {
      lines.push(`${which} can be sealed: the model gets only the tools HO[LO] allows.`);
    }
  }
  if (run?.stopped.length) {
    title ||= `HO[LO] stops an ordinary run of Codex: ${run.stopped.join('; ')}`.slice(0, 200);
    lines.push(
      '',
      `**HO[LO] would stop an ordinary run of ${which}**, one that only calls HO[LO]'s own tools:`,
      '',
      ...run.stopped.map((why) => `- ${why}`),
      '',
      'Its stream says something the tripwire in `packages/agent/src/harness/codex.ts` doesn’t know. Find out what',
      "it stands for (Codex's `codex-rs/exec/src/exec_events.rs`), and let through only what the seal allows.",
    );
  } else if (run && (run.failed || run.reply !== REPLY || !['echo', 'slow'].every((t) => run.called.includes(t)))) {
    title ||= 'An ordinary run of Codex doesn’t go through';
    lines.push(
      '',
      `**An ordinary run of ${which} didn't go through**: it called ${run.called.map(code).join(', ') || 'nothing'}`,
      `and ${run.reply ? `replied "${run.reply}"` : 'never replied'}.`,
      '',
      '```',
      ...(run.failed ? [run.failed] : []),
      ...said(run.stderr ?? '').slice(-8),
      '```',
    );
  } else if (run)
    lines.push('', "An ordinary run goes through: it calls HO[LO]'s tools, waits for a slow one and replies.");
  if (features !== null) {
    const stages = featureStages(features);
    const gone = CODEX_DISABLED.filter((f) => !stages.has(f) || stages.get(f) === 'removed');
    if (gone.length)
      lines.push(
        '',
        `HO[LO] switches off features this Codex has removed or doesn't know: ${gone.map(code).join(', ')}.`,
        "That's harmless (a setting for an unknown feature is ignored); they can leave `CODEX_DISABLED` once no",
        'Codex in use has them.',
      );
  }
  return { ok: !title, title, body: lines.join('\n') };
}

/** Appends a (possibly multi-line) output for the next steps of a GitHub job. */
function output(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  const end = `END_${Math.random().toString(36).slice(2)}`;
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}<<${end}\n${value}\n${end}\n`);
}

async function main() {
  const [bin, channel = 'release'] = process.argv.slice(2);
  if (!bin) {
    console.error('Usage: node tools/codex-check.mjs <path to codex> [release | test build]');
    process.exit(2);
  }
  // an empty CODEX_HOME (and HOME) of its own: nobody's config, sign-in or MCP servers
  const home = mkdtempSync(join(tmpdir(), 'codex-check-'));
  const env = { PATH: process.env.PATH ?? '', HOME: home, CODEX_HOME: home, LANG: 'C.UTF-8' };
  const run = (args) => spawnSync(bin, args, { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
  try {
    const version = /\d+\.\d+\.\d+[\w.-]*/.exec(run(['--version']).stdout)?.[0] ?? 'of unknown version';
    const probe = run(codexProbeArgs());
    const list = run(['features', 'list']);
    const r = codexReport({
      version,
      channel,
      probe: { status: probe.status, stdout: probe.stdout ?? '', stderr: probe.stderr ?? String(probe.error ?? '') },
      features: list.status === 0 ? list.stdout : null,
      run: probe.status === 0 ? await tryRun(bin, home, env) : null,
    });
    console.log(r.body);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${r.body}\n`);
    output('version', version);
    output('title', r.title);
    output('body', r.body);
    process.exitCode = r.ok ? 0 : 1;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
