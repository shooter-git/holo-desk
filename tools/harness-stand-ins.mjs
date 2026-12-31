// Stand-ins for the model services the agent's harnesses call, on this computer: OpenAI's Responses API
// (Codex), Anthropic's Messages API (Claude Code) and Google's Gemini API (Antigravity). Each plays a model
// that does a run's usual steps with the stub of HO[LO]'s MCP server (tools/agent-spike.mjs): it calls a tool,
// calls one that takes a while, and replies. tools/harness-check.mjs runs the real harnesses against them, so
// nothing signs in, no model is called and nothing is spent.
import { createServer } from 'node:http';

/** The calls the model makes: the stub's `slow`, for this many milliseconds. */
export const WAITS = [5, 1500];
/** What the stub answers one with. */
const answerTo = (ms) => `done after ${ms} ms`;
/** The model's reply, once both are answered. */
export const REPLY = 'All done.';

const json = (res, status, body) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

/** Server-sent events: each event's data, under its type when it has one. */
function events(res, list) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of list) res.write(`${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`);
  res.end();
}

/** Codex reaches the tools through scripts of its own (code mode's `exec`), and waits for a long one with `wait`. */
const openai = {
  // no WebSocket here: Codex goes on over HTTP
  otherwise: (res) => res.writeHead(426).end(),
  asks: (req) => req.method === 'POST' && req.url.endsWith('/responses'),
  steps: (() => {
    const exec = (n, input) => ({
      type: 'custom_tool_call',
      id: `ctc_${n}`,
      call_id: `call_${n}`,
      name: 'exec',
      input,
      status: 'completed',
    });
    return [
      () => exec(1, 'text(ALL_TOOLS.map((t) => t.name))'),
      () => exec(2, `text(await tools.mcp__holo__slow({ ms: ${WAITS[0]} }))`),
      // outlasts its script's yield
      () => exec(3, `// @exec: {"yield_time_ms": 200}\ntext(await tools.mcp__holo__slow({ ms: ${WAITS[1]} }))`),
      (body) => ({
        type: 'function_call',
        id: 'fc_4',
        call_id: 'call_4',
        name: 'wait',
        // (Codex numbers a run's scripts from 1, and says the number of one still running)
        arguments: JSON.stringify({ cell_id: [...JSON.stringify(body).matchAll(/cell ID (\w+)/g)].at(-1)?.[1] ?? '3' }),
        status: 'completed',
      }),
      () => ({
        type: 'message',
        id: 'msg_5',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: REPLY, annotations: [] }],
      }),
    ];
  })(),
  answer(res, item, n) {
    const id = `resp_${n}`;
    events(res, [
      { type: 'response.created', response: { id } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      {
        type: 'response.completed',
        response: { id, output: [item], usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } },
      },
    ]);
  },
};

const anthropic = {
  otherwise: (res) => json(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'Not here' } }),
  asks: (req) => req.method === 'POST' && /\/v1\/messages(\?|$)/.test(req.url),
  // (a request without tools is one of the harness's own, a title for instance: not a step of the run)
  aside: (body) => !body.tools?.length,
  steps: [
    ...WAITS.map((ms, i) => () => ({ type: 'tool_use', id: `toolu_${i}`, name: 'mcp__holo__slow', input: { ms } })),
    () => ({ type: 'text', text: REPLY }),
  ],
  answer(res, block, n, body) {
    const stop_reason = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
    const message = {
      id: `msg_${n}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    };
    if (!body.stream) {
      json(res, 200, { ...message, content: [block], stop_reason, usage: { input_tokens: 100, output_tokens: 10 } });
      return;
    }
    const tool = block.type === 'tool_use';
    events(res, [
      { type: 'message_start', message },
      {
        type: 'content_block_start',
        index: 0,
        content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: tool
          ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
          : { type: 'text_delta', text: block.text },
      },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } },
      { type: 'message_stop' },
    ]);
  },
};

const gemini = {
  otherwise: (res) => json(res, 404, { error: { code: 404, message: 'Not here', status: 'NOT_FOUND' } }),
  asks: (req) => req.method === 'POST' && /:(stream)?generateContent/i.test(req.url),
  aside: (body) => !body.tools?.length,
  steps: [
    ...WAITS.map((ms) => (body) => {
      const name = 'mcp_holo_slow';
      const tool = body.tools.flatMap((t) => t.functionDeclarations ?? []).find((f) => f.name === name);
      const args = { ms };
      // Antigravity adds words of its own to every tool's arguments, which the model must give
      // (1.6.7: `toolSummary`)
      const { required = [] } = tool?.parameters ?? tool?.parametersJsonSchema ?? {};
      for (const key of required) args[key] ??= 'Trying a tool';
      return { functionCall: { name, args } };
    }),
    () => ({ text: REPLY }),
  ],
  answer(res, part, n, _body, req) {
    const answer = {
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 },
      responseId: `r${n}`,
    };
    if (/:stream/i.test(req.url)) events(res, [answer]);
    else json(res, 200, answer);
  },
};

const APIS = { openai, anthropic, gemini };

/**
 * Start one of them: its address, and how many of the model's calls had their answer come back to it (what
 * the harness told the model, rather than what its stream says of itself).
 */
export async function standIn(name) {
  const api = APIS[name];
  const answered = new Set();
  let step = 0;
  let n = 0;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!api.asks(req)) {
        api.otherwise(res);
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        api.otherwise(res);
        return;
      }
      for (const ms of WAITS) if (text.includes(answerTo(ms))) answered.add(ms);
      const said = api.aside?.(body) ? api.steps.at(-1) : api.steps[Math.min(step++, api.steps.length - 1)];
      api.answer(res, said(body), ++n, body, req);
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    answered: () => answered.size,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
