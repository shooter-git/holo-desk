// Whether HO[LO] can still use a given Claude Code, Codex, Cursor or Antigravity (docs/agent-harnesses.md,
// "Checked before users update"), in two steps:
//   - can it be sealed, checked the way the runner checks it;
//   - does a run go through: the harness started as the runner starts it, calling a stub of HO[LO]'s MCP
//     server, its stream read by the runner's own reader (tripwire and all). What the model says comes from a
//     stand-in for the vendor's API on this computer (tools/harness-stand-ins.mjs).
// All in an empty home: nothing signs in, no model is called and nothing is spent. Cursor asks its own servers
// about its sign-in before anything else, so of it only the options a run needs are checked.
// .github/workflows/harness-check.yml runs it against each harness's newest versions, so one that HO[LO] would
// refuse, or stop, is found before users update.
//
//   node --require ./packages/host/src/loader.cjs tools/harness-check.mjs <codex|claude|antigravity|cursor> <program>
//     [--channel "release"]   how the version is said
//     [--holo <folder>]       the HO[LO] whose adapters are tried (its checkout; this one if not given)
//     [--result <file>]       where to write what was found, for harness-record.mjs
//
// Prints what it found as Markdown (and, on GitHub, as the job's summary, with a title and body for an issue).
// Exits 1 when HO[LO] would refuse this version, or its run didn't go through, and 2 when it couldn't be tried.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { REPLY, standIn, WAITS } from './harness-stand-ins.mjs';

const STUB = join(import.meta.dirname, 'agent-spike.mjs');
const PROMPT = 'Try the tools.';
/** A key only the stand-ins take. */
const KEY = 'stand-in';
const RUN_LIMIT_MS = 90_000;

const code = (s) => `\`${s}\``;

/** The lines of a stderr that say something. */
const said = (stderr) =>
  stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^warning:/i.test(l));

/** The first version in what `--version` prints. */
export const versionOf = (text) => /\d+(?:\.\d+)+[\w.-]*/.exec(text)?.[0] ?? null;

/** What a tried run's output comes to, read as the runner reads it: `stdout` and `stderr` are its lines. */
export function readRun(reader, stdout, stderr = []) {
  const seen = [];
  for (const line of stdout) {
    if (!line.trim().startsWith('{')) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    seen.push(...reader.event(e));
  }
  for (const line of stderr) seen.push(...(reader.stderr?.(line) ?? []));
  const of = (kind) => seen.filter((x) => x.kind === kind);
  return {
    stopped: [...new Set(of('trip').map((x) => x.why))],
    failed: of('failed').at(-1)?.error ?? null,
    reply: of('text').at(-1)?.text ?? null,
  };
}

/** Start a harness as the runner does, and read what it says until it ends. */
async function startRun(bin, { args, cwd, env, input, reader }) {
  // (its own process group, as the runner's: stopped whole)
  const child = spawn(bin, args, { cwd, env, detached: true });
  const out = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'])
    child[name].setEncoding('utf8').on('data', (d) => {
      out[name] += d;
    });
  child.stdin.on('error', () => undefined);
  child.stdin.end(input);
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // gone already
    }
  };
  const limit = setTimeout(stop, RUN_LIMIT_MS);
  await new Promise((done) => {
    child.on('error', (err) => {
      out.stderr += `\n${err.message}`;
      done();
    });
    child.on('close', done);
  });
  clearTimeout(limit);
  if (child.pid) stop();
  return { ...readRun(reader, out.stdout.split('\n'), out.stderr.split('\n')), stderr: out.stderr };
}

/** One run against the stand-in for `api`; `how(url)` is what to start. */
async function tryRun(bin, api, how) {
  const service = await standIn(api);
  try {
    const run = await startRun(bin, await how(service.url));
    return { ...run, answered: service.answered() };
  } finally {
    service.close();
  }
}

const sealed = (which) => ({
  title: '',
  lines: [`${which} can be sealed: the model gets only the tools HO[LO] allows.`],
});

/** What the adapter's own seal check found (`info`, as Settings › Agent is told it). */
export function sealFound(name, which, info) {
  if (info.sealed) return sealed(which);
  const why = info.reason ?? 'it gave no reason';
  return {
    // (no version in a title: one issue per finding, whichever versions have it)
    title: `HO[LO] refuses ${name}: ${info.version ? why.replaceAll(` (${info.version})`, '') : why}`.slice(0, 200),
    lines: [`**HO[LO] would refuse ${which}**: ${why}.`],
  };
}

/**
 * What Codex's seal check found: `probe` is `codex debug prompt-input` with a run's switches, `extra` the tools
 * it lists that a sealed run may not have (null when it listed none).
 */
export function codexSeal(which, probe, extra) {
  if (probe.status !== 0) {
    const why = said(probe.stderr);
    if (!why.length) why.push(probe.status === null ? 'it was stopped or never started' : `exit ${probe.status}`);
    return {
      title: `Codex couldn't list its tools: ${(why.at(-1) ?? '').slice(0, 120)}`,
      lines: [`**${which} couldn't list its tools**, so HO[LO] would refuse it.`, '', '```', ...why.slice(-8), '```'],
    };
  }
  if (!extra)
    return {
      title: "Codex didn't list its tools",
      lines: [`**${which} didn't list its tools**, so HO[LO] would refuse it.`],
    };
  if (!extra.length) return sealed(which);
  return {
    title: `Codex gives the model tools HO[LO] doesn't know: ${extra.join(', ')}`.slice(0, 200),
    lines: [
      `**${which} gives the model tools HO[LO] doesn't know**, so HO[LO] would refuse it:`,
      '',
      ...extra.map((t) => `- ${code(t)}`),
      '',
      'For each, find out what it can do: `codex debug prompt-input` with the switches in',
      '`docs/agent-harnesses.md` ("Codex") shows its description. Turn it off with a setting if there is one;',
      "allow it in `packages/agent/src/harness/codex.ts` only if it can't reach files, commands or the network.",
    ],
  };
}

/** Feature names in `codex features list` (name, stage, on), with their stage. */
export function featureStages(stdout) {
  const stages = new Map();
  for (const line of stdout.split('\n')) {
    const [name, stage, on] = line.trim().split(/\s{2,}/);
    if (name && stage && on) stages.set(name, stage);
  }
  return stages;
}

/** A note on the features HO[LO] switches off (`disabled`) that this Codex has removed or doesn't know. */
export function featureNotes(disabled, features) {
  const stages = featureStages(features);
  const gone = disabled.filter((f) => !stages.has(f) || stages.get(f) === 'removed');
  if (!gone.length) return [];
  return [
    `HO[LO] switches off features this Codex has removed or doesn't know: ${gone.map(code).join(', ')}.`,
    "That's harmless (a setting for an unknown feature is ignored); they can leave `CODEX_DISABLED` once no",
    'Codex in use has them.',
  ];
}

/**
 * What Cursor's options come to, from what it said started as a run is with nobody signed in. An option it
 * doesn't have is refused before it looks at its sign-in, so asking for the sign-in means it has them all.
 */
export function cursorOptions(which, output, wantsSignIn) {
  const unknown = /unknown option '?(--[\w-]+)/.exec(output)?.[1];
  if (unknown)
    return {
      title: `Cursor no longer has an option HO[LO] needs: ${unknown}`,
      lines: [`**${which} no longer has ${code(unknown)}**, which a sealed run needs.`],
    };
  if (wantsSignIn)
    return {
      title: '',
      lines: [
        `${which} has every option a sealed run needs. (Nothing more can be tried without a Cursor account: it asks`,
        'its own servers about the sign-in first.)',
      ],
    };
  return {
    title: 'Cursor, signed out, no longer says so in words HO[LO] knows',
    lines: [
      `**${which} said something else than that it wants a sign-in**, so its options couldn't be checked:`,
      '',
      '```',
      ...said(output).slice(-8),
      '```',
    ],
    unknown: true,
  };
}

/** What a tried run came to, for the report. */
function runFound(name, which, run) {
  if (run.stopped.length)
    return {
      title: `HO[LO] stops an ordinary run of ${name}: ${run.stopped.join('; ')}`.slice(0, 200),
      lines: [
        `**HO[LO] would stop an ordinary run of ${which}**, one that only calls HO[LO]'s own tools:`,
        '',
        ...run.stopped.map((why) => `- ${why}`),
        '',
        'Its output says something the tripwire in its adapter (`packages/agent/src/harness/`) doesn’t know. Find out',
        'what it stands for, and let through only what the seal allows.',
      ],
    };
  if (!run.failed && run.reply === REPLY && run.answered === WAITS.length)
    return {
      title: '',
      lines: ["An ordinary run goes through: it calls HO[LO]'s tools, waits for a slow one and replies."],
    };
  return {
    title: `An ordinary run of ${name} doesn’t go through`,
    lines: [
      `**An ordinary run of ${which} didn't go through**: ${run.answered} of its ${WAITS.length} calls were answered,`,
      `and ${run.reply ? `it replied "${run.reply}"` : 'it never replied'}.`,
      '',
      '```',
      ...(run.failed ? [run.failed] : []),
      ...said(run.stderr ?? '').slice(-8),
      '```',
    ],
  };
}

/**
 * What the check found, as an issue would say it. The title names the finding but not the version, so the daily
 * run adds to one open issue per finding instead of opening one for every version that has it.
 */
export function report({ name, version, channel, seal, run = null, notes = [] }) {
  const which = `${name} ${version} (${channel})`;
  const parts = [seal(which), ...(run ? [runFound(name, which, run)] : [])];
  const title = parts.find((p) => p.title)?.title ?? '';
  return {
    verdict: !title ? 'ok' : parts.some((p) => p.unknown) ? 'unknown' : 'fails',
    title,
    body: [...parts.map((p) => p.lines), ...(notes.length ? [notes] : [])].map((l) => l.join('\n')).join('\n\n'),
  };
}

const CHECKS = {
  codex: {
    name: 'Codex',
    async check({ bin, home, env, adapter }) {
      const { CODEX_DISABLED, codexArgs, codexExtraTools, codexProbeArgs, codexReader } = await adapter('codex');
      const own = { ...env, CODEX_HOME: home };
      const ask = (args) => spawnSync(bin, args, { cwd: home, env: own, encoding: 'utf8', timeout: 60_000 });
      const out = ask(codexProbeArgs());
      const probe = { status: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? String(out.error ?? '') };
      const list = ask(['features', 'list']);
      const cwd = join(home, 'workspace');
      mkdirSync(cwd);
      return {
        seal: (which) => codexSeal(which, probe, probe.status === 0 ? codexExtraTools(probe.stdout) : null),
        notes: list.status === 0 ? featureNotes(CODEX_DISABLED, list.stdout) : [],
        run:
          probe.status !== 0
            ? null
            : await tryRun(bin, 'openai', (url) => {
                const args = codexArgs(
                  { model: '', effort: '', workspace: cwd },
                  { command: process.execPath, args: [STUB, 'server'], env: {} },
                );
                // (before the last argument, "-": the prompt is on stdin)
                args.splice(-1, 0, '-c', `openai_base_url=${JSON.stringify(`${url}/v1`)}`);
                return { args, cwd, env: { ...own, CODEX_API_KEY: KEY }, input: `${PROMPT}\n`, reader: codexReader() };
              }),
      };
    },
  },

  claude: {
    name: 'Claude Code',
    async check({ bin, home, env, adapter, look }) {
      const { claudeArgs, claudeReader } = await adapter('claude');
      const { CLAUDE_ENV, harnessEnv } = await adapter('env');
      const { claudeFiles, openWorkspace } = await adapter('workspace');
      const info = await look();
      return {
        seal: (which) => sealFound('Claude Code', which, info),
        run: await tryRun(bin, 'anthropic', (url) => {
          const cwd = openWorkspace(join(home, 'agent'), 'agt_check');
          const files = claudeFiles(cwd, { command: process.execPath, args: [STUB, 'server'], env: {} }, 'Be brief.');
          return {
            args: claudeArgs({ model: 'sonnet', effort: 'low' }, files),
            cwd,
            env: { ...harnessEnv('claude', { ...CLAUDE_ENV, ANTHROPIC_API_KEY: KEY }, env), ANTHROPIC_BASE_URL: url },
            input: `${PROMPT}\n`,
            reader: claudeReader('key'),
          };
        }),
      };
    },
  },

  antigravity: {
    name: 'Antigravity',
    async check({ bin, home, env, adapter, look }) {
      const { antigravityArgs, antigravityEnv, antigravityInput, antigravityReader } = await adapter('antigravity');
      const { harnessEnv } = await adapter('env');
      const { antigravityFiles, antigravityHome, openWorkspace } = await adapter('workspace');
      const info = await look();
      return {
        seal: (which) => sealFound('Antigravity', which, info),
        run: await tryRun(bin, 'gemini', (url) => {
          const cwd = openWorkspace(join(home, 'agent'), 'agt_check');
          const stub = { command: process.execPath, args: [STUB, 'server'], env: {} };
          const files = antigravityFiles(cwd, stub, 'Be brief.', ['echo', 'image', 'slow']);
          antigravityHome(files.home, null);
          return {
            args: antigravityArgs({ model: '', effort: '', auth: 'key' }, null),
            cwd,
            env: {
              ...harnessEnv('antigravity', { ...antigravityEnv(files.home), GEMINI_API_KEY: KEY }, env),
              GOOGLE_GEMINI_BASE_URL: url,
            },
            input: antigravityInput(PROMPT),
            reader: antigravityReader(),
          };
        }),
      };
    },
  },

  cursor: {
    name: 'Cursor',
    async check({ bin, home, env, adapter }) {
      const { cursorArgs, cursorEnv, cursorWantsSignIn } = await adapter('cursor');
      const { harnessEnv } = await adapter('env');
      const { openWorkspace } = await adapter('workspace');
      const cwd = openWorkspace(join(home, 'agent'), 'agt_check');
      const out = spawnSync(bin, cursorArgs({ model: '', workspace: cwd }, 'disabled'), {
        cwd,
        env: harnessEnv('cursor', cursorEnv(home, env), env),
        input: `${PROMPT}\n`,
        encoding: 'utf8',
        timeout: 60_000,
      });
      const output = `${out.stdout ?? ''}\n${out.stderr ?? ''}`;
      return { seal: (which) => cursorOptions(which, output, cursorWantsSignIn(output)) };
    },
  },
};

export const CHECKED = Object.keys(CHECKS);

/** Check one program, in an empty home of its own: nobody's config, sign-in or MCP servers. */
async function check(id, { bin, channel, holo }) {
  const { name, check: run } = CHECKS[id];
  const home = mkdtempSync(join(tmpdir(), `${id}-check-`));
  const env = { PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8' };
  const adapter = (file) => import(pathToFileURL(join(holo, 'packages', 'agent', 'src', 'harness', `${file}.ts`)).href);
  try {
    const out = spawnSync(bin, ['--version'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    const version = versionOf(out.stdout ?? '');
    if (!version) throw new Error(`it didn't say its version: ${out.error?.message ?? said(out.stderr ?? '').at(-1)}`);
    // the adapter's own look at it, as Settings › Agent asks for one, on the key
    const look = async () => {
      const { createHarnesses } = await adapter('index');
      const root = join(home, 'look');
      const harnesses = createHarnesses({
        env: { ...env, [`HOLO_${id.toUpperCase()}`]: bin },
        root,
        repo: holo,
        key: () => KEY,
        // (not whether there's a newer one)
        fetchText: () => Promise.reject(new Error('not asked')),
      });
      return harnesses[id].info(true);
    };
    const found = await run({ bin, home, env, adapter, look });
    return { harness: id, version, ...report({ name, version, channel, ...found }) };
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Appends a (possibly multi-line) output for the next steps of a GitHub job. */
function output(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  const end = `END_${Math.random().toString(36).slice(2)}`;
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}<<${end}\n${value}\n${end}\n`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { channel: { type: 'string' }, holo: { type: 'string' }, result: { type: 'string' } },
  });
  const [id, program] = positionals;
  if (!CHECKED.includes(id) || !program) {
    console.error(`Usage: node tools/harness-check.mjs <${CHECKED.join('|')}> <program> [--channel …] [--holo …]`);
    process.exit(2);
  }
  const o = {
    bin: resolve(program),
    channel: values.channel ?? 'release',
    holo: resolve(values.holo ?? join(import.meta.dirname, '..')),
  };
  let r;
  try {
    r = await check(id, o);
    // a slow computer or a service's hiccup isn't a finding: one has to show twice
    if (r.verdict !== 'ok') r = await check(id, o);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    r = {
      harness: id,
      verdict: 'unknown',
      title: `${CHECKS[id].name} couldn’t be checked`,
      body: `**${CHECKS[id].name} (${o.channel}) couldn't be checked**: ${why}`,
    };
  }
  console.log(r.body);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${r.body}\n\n`);
  output('version', r.version ?? '');
  output('title', r.title);
  output('body', r.body);
  if (values.result && r.version && r.verdict !== 'unknown')
    writeFileSync(values.result, `${JSON.stringify({ harness: id, version: r.version, works: r.verdict === 'ok' })}\n`);
  // (some leave a connection open)
  process.exit(r.verdict === 'ok' ? 0 : r.verdict === 'fails' ? 1 : 2);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
