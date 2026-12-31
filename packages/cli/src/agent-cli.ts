/**
 * `holo agent`: the in-app agent's API keys and plans, from a terminal on the computer the runner runs on.
 *
 *   holo agent                          what each harness's requests are billed to, and the keys kept here
 *   holo agent key set HARNESS          keep an API key for it here: asked for and never shown, or piped in
 *   holo agent key remove HARNESS       forget it
 *   holo agent uses HARNESS plan|key    what its requests are billed to (Settings › Agent's "Uses")
 *
 * A key is written straight to the runner's keys file on this computer (@holo/agent/keys: only its user can
 * read it), never through HO[LO]'s server; the runner reads it for each run and says only its last four
 * characters. "Uses" is HO[LO]'s setting: it's asked of the server with the runner key, as `holo pair` is.
 */
import { KEY_HARNESSES, KEY_PROVIDERS, type KeyHarness, keyEnds, keysPath, readKeys, writeKey } from '@holo/agent/keys';
import { readRunnerKey, runnerKeyFile } from './runner-key.ts';

const NAMES: Record<KeyHarness, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

export const AGENT_HELP = `holo agent                          what each harness's requests are billed to (its plan or its API key),
                                    and the API keys kept on this computer (by their last four characters)
holo agent key set HARNESS          keep an API key for claude, codex or antigravity on this computer
                                    (asked for and never shown; or piped in: … | holo agent key set claude)
holo agent key remove HARNESS       forget it
holo agent uses HARNESS plan|key    what its requests are billed to, as Settings › Agent's Uses says it`;

export interface AgentCli {
  base: string;
  repo: string;
  env?: NodeJS.ProcessEnv;
  /** Where a key is read from (the terminal, or what's piped in). */
  stdin?: NodeJS.ReadStream;
  say?: (line: string) => void;
  /** For tests: HO[LO]'s server. */
  fetch?: typeof fetch;
}

const harnessOf = (v: string | undefined): KeyHarness => {
  if (v && (KEY_HARNESSES as readonly string[]).includes(v)) return v as KeyHarness;
  if (v === 'cursor') throw new Error('Grok Build (Cursor) takes no API key: it runs on its own Cursor plan');
  throw new Error(`Name a harness that takes a key: ${KEY_HARNESSES.join(', ')}`);
};

/** A key typed at the terminal with nothing shown, or piped in: its first line, trimmed. */
export async function readSecret(
  question: string,
  stdin: NodeJS.ReadStream,
  say: (s: string) => void,
): Promise<string> {
  if (!stdin.isTTY) {
    let text = '';
    for await (const chunk of stdin) text += String(chunk);
    return (text.split(/\r?\n/)[0] ?? '').trim();
  }
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return await new Promise<string>((ok, no) => {
    let typed = '';
    const end = () => {
      stdin.off('data', on);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
    };
    const on = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          end();
          ok(typed.trim());
          return;
        }
        if (c === '\u0003' || c === '\u0004') {
          end();
          no(new Error('Nothing kept'));
          return;
        }
        if (c === '\u007f' || c === '\b') typed = typed.slice(0, -1);
        else typed += c;
      }
    };
    stdin.on('data', on);
    void say;
  });
}

/** `holo agent …`: the exit code. */
export async function agentCommand(argv: readonly string[], o: AgentCli): Promise<number> {
  const env = o.env ?? process.env;
  const say = o.say ?? ((l: string) => console.log(l));
  const file = keysPath(env);
  const [verb, sub, harness, more] = argv;
  try {
    if (verb === undefined || verb === 'status') {
      const keys = readKeys(file);
      const uses = await askUses(o, env, 'GET').catch(() => null);
      for (const id of KEY_HARNESSES) {
        const key = keys[id];
        const on = uses?.[id];
        say(
          `${NAMES[id].padEnd(12)} ${key ? `API key …${keyEnds(key)}` : 'no API key'}${on ? `, uses its ${on === 'key' ? 'API key' : 'plan'}` : ''}`,
        );
      }
      say('Grok Build (Cursor) runs on its own Cursor plan only');
      if (!uses) say('(What each uses is HO[LO]’s to say: it isn’t answering, or this isn’t its computer.)');
      return 0;
    }
    if (verb === 'key' && sub === 'set') {
      const id = harnessOf(harness);
      const { provider, page } = KEY_PROVIDERS[id];
      const key = await readSecret(
        `Your ${provider} API key for ${NAMES[id]} (it isn't shown; make one at ${page}): `,
        o.stdin ?? process.stdin,
        say,
      );
      if (!key) throw new Error('Nothing kept: no key was given');
      writeKey(file, id, key);
      say(`Kept for ${NAMES[id]} on this computer (…${keyEnds(key)}); it goes nowhere but ${provider}.`);
      say('Settings › Agent shows it at its next look (Look again there). Set a monthly spending limit with');
      say(`${provider} too. To run on it: holo agent uses ${id} key, or Uses in Settings › Agent.`);
      return 0;
    }
    if (verb === 'key' && sub === 'remove') {
      const id = harnessOf(harness);
      writeKey(file, id, null);
      say(`${NAMES[id]}’s API key is forgotten on this computer.`);
      return 0;
    }
    if (verb === 'uses') {
      const id = harnessOf(sub);
      if (harness !== 'plan' && harness !== 'key') throw new Error('Say plan or key: holo agent uses HARNESS plan|key');
      if (more !== undefined) throw new Error('holo agent uses HARNESS plan|key');
      await askUses(o, env, 'PUT', { harness: id, auth: harness });
      say(`${NAMES[id]}’s requests are billed to its ${harness === 'key' ? 'API key' : 'plan'} from now on.`);
      return 0;
    }
    say(AGENT_HELP);
    return verb === 'help' || verb === '--help' ? 0 : 2;
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

/** Each harness's plan or key, asked of (or, PUT, set on) HO[LO]'s server with the runner key. */
async function askUses(
  o: AgentCli,
  env: NodeJS.ProcessEnv,
  method: 'GET' | 'PUT',
  body?: { harness: KeyHarness; auth: 'plan' | 'key' },
): Promise<Partial<Record<KeyHarness, 'plan' | 'key'>>> {
  const key = readRunnerKey(o.repo, env);
  if (!key)
    throw new Error(
      `The runner key couldn't be read (${runnerKeyFile(o.repo, env)}, or HOLO_RUNNER_KEY): run this on HO[LO]'s computer, once it has started`,
    );
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`${o.base}/api/agent/uses`, {
      method,
      headers: { 'x-holo-runner-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error(`HO[LO] isn't answering at ${o.base}`);
  }
  const data = (await res.json().catch(() => ({}))) as { auths?: unknown; error?: unknown };
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HO[LO] answered ${res.status}`);
  return (data.auths ?? {}) as Partial<Record<KeyHarness, 'plan' | 'key'>>;
}
