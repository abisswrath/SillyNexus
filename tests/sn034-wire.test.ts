import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import { consumeCompletionStream } from '../server/stream.ts';
import { requestGenerate } from '../src/api.ts';
import { NANOGPT_BASE_URL, OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { providerChoice, providerParameter } from '../src/core/providers.ts';
import type { ChatBody, GenerateResponse, GenerationDelta, ToolCall, ToolSchema } from '../src/core/types.ts';

const tool: ToolSchema = { type: 'function', function: { name: 'read_sheet', description: 'Read one synthetic sheet.', parameters: { type: 'object' } } };
const call = (id = 'a', name = 'read_sheet', args = '{"sheet":"A"}'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: args } });
const legacy: ChatBody = { model: 'synthetic/model', messages: [{ role: 'user', content: 'Synthetic scene.' }] };
const offered: ChatBody = { ...legacy, tools: [tool], tool_choice: 'auto' };
const routed: ChatBody = { ...offered, provider: { require_parameters: true } };
const usage = { prompt_tokens: 32, completion_tokens: 4, cost: 0.00001 };
const pricing = { costUsd: 0.00002 };
const orMarker = { x_openrouter: { currency: 'USD', costSource: 'usage.cost' } };
const event = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\r\n\r\n`;
const choice = (delta: unknown, finish_reason: string | null = null) => ({ index: 0, delta, finish_reason });
const done = 'data: [DONE]\r\n\r\n';
function bytes(text: string) {
  const data = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream<Uint8Array>({ pull(c) { if (at === data.length) c.close(); else c.enqueue(data.subarray(at, ++at)); } });
}

describe('tool-enabled route parameters', () => {
  const model = 'deepseek/synthetic';
  const pin = providerChoice('acme/fp8', 'Synthetic pin', model, OPENROUTER_BASE_URL);
  it('merges require_parameters with the existing pin, keeping the catalogue bytes stable', () => {
    const result = providerParameter(pin, model, OPENROUTER_BASE_URL, [tool]);
    expect(result).toEqual({ ok: true, params: { tools: [tool], tool_choice: 'auto', provider: { only: ['acme/fp8'], allow_fallbacks: false, require_parameters: true } } });
    expect(JSON.stringify(providerParameter(pin, model, OPENROUTER_BASE_URL, [tool]))).toBe(JSON.stringify(result));
    expect(providerParameter(undefined, model, OPENROUTER_BASE_URL, [tool])).toEqual({ ok: true, params: { tools: [tool], tool_choice: 'auto', provider: { require_parameters: true } } });
    expect(providerParameter(pin, 'another/model', OPENROUTER_BASE_URL, [tool]).ok).toBe(false);
  });
  it('omits tool_choice for OpenRouter K3 without removing tools', () => {
    expect(providerParameter(undefined, 'moonshotai/kimi-k3', OPENROUTER_BASE_URL, [tool])).toEqual({ ok: true, params: { tools: [tool], provider: { require_parameters: true } } });
  });
  it('keeps NanoGPT string pins and does not add OpenRouter routing on custom endpoints', () => {
    const nano = providerChoice('synthetic', 'Nano pin', model, NANOGPT_BASE_URL);
    expect(providerParameter(nano, model, NANOGPT_BASE_URL, [tool])).toEqual({ ok: true, params: { provider: 'synthetic', tools: [tool], tool_choice: 'auto' } });
    expect(providerParameter(undefined, model, 'https://local.invalid/v1', [tool])).toEqual({ ok: true, params: { tools: [tool], tool_choice: 'auto' } });
  });
  it('does not add any fields to tool-free requests, including empty catalogues', () => {
    expect(JSON.stringify(providerParameter(undefined, model, OPENROUTER_BASE_URL, []))).toBe('{"ok":true,"params":{}}');
    expect(JSON.stringify(providerParameter(pin, model, OPENROUTER_BASE_URL))).toBe('{"ok":true,"params":{"provider":{"only":["acme/fp8"],"allow_fallbacks":false}}}');
  });
});

it('assembles choice zero by call index, joins only argument fragments and retains identifiable reasoning blocks in order', async () => {
  const text = { type: 'reasoning.text', index: 1, format: 'synthetic-v1' };
  const summary = { type: 'reasoning.summary', index: 0, id: 's' };
  const secret = { type: 'reasoning.encrypted', index: 2, data: 'OPAQUE-A' };
  const lines = [
    { choices: [{ index: 1, delta: { content: 'ignored', tool_calls: [{}] } }, choice({
      content: 'Working.', reasoning: ' plan ', reasoning_details: [{ ...text, text: 'a' }, { ...summary, summary: 'x' }],
      tool_calls: [{ index: 1, id: 'b', function: { name: 'roll', arguments: 'not-' } }],
    })] },
    { choices: [choice({ reasoning_details: [{ ...text, id: 't', text: 'b' }, secret], tool_calls: [
      { index: 0, function: { arguments: '{"sheet":' } }, { index: 1, id: 'not-b', function: { name: 'not-roll', arguments: 'json' } },
    ] })] },
    { choices: [choice({ reasoning: '\n', reasoning_details: [{ ...text, signature: 'sig' }, { ...summary, summary: 'y' }, { ...secret, data: 'OPAQUE-B' }],
      tool_calls: [{ index: 0, type: 'function', id: 'a', function: { name: 'read_sheet', arguments: '"🌙"}' } }],
    }, 'tool_calls')] },
    { choices: [choice({}, 'tool_calls')], usage },
  ];
  const deltas: GenerationDelta[] = [];
  const result = await consumeCompletionStream(bytes(lines.map(event).join('') + done), async (delta) => { deltas.push(delta); }, undefined, { tools: true });
  expect(result).toEqual({ content: 'Working.', reasoning: ' plan \n', model: null, finishReason: 'tool_calls', usage, providerExtras: {},
    toolCalls: [call('a', 'read_sheet', '{"sheet":"🌙"}'), call('b', 'roll', 'not-json')],
    reasoningDetails: [{ ...text, id: 't', text: 'ab', signature: 'sig' }, { ...summary, summary: 'xy' }, secret, { ...secret, data: 'OPAQUE-B' }],
  });
  expect(JSON.stringify(deltas)).not.toContain('OPAQUE');
  expect(JSON.stringify(deltas)).not.toContain('sig');
});

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
interface Fixture {
  send(body: unknown): Promise<Response>;
  generate(body: ChatBody, ac?: AbortController, onDelta?: (delta: GenerationDelta) => void): ReturnType<typeof requestGenerate>;
  requests: string[];
}
async function withProxy(reply: (res: ServerResponse, body: string) => void, check: (fixture: Fixture) => Promise<void>, kind: 'openrouter' | 'nanogpt' | 'custom' = 'custom') {
  const requests: string[] = [];
  const upstream = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += String(chunk);
    requests.push(text);
    reply(res, text);
  });
  const baseUrl = `${await listen(upstream)}/v1`;
  const proxy = createApp(kind === 'openrouter' ? { openRouterKeyHosts: ['127.0.0.1'] } : kind === 'nanogpt' ? { serverKeyHosts: ['127.0.0.1'] } : {});
  const local = await listen(proxy);
  const realFetch = globalThis.fetch;
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (input === '/api/generate') return realFetch(`${local}/api/generate`, { ...init, headers: { ...init?.headers, origin: local } });
    if (input !== `${baseUrl}/chat/completions`) throw new Error('Unexpected non-fixture destination.');
    return realFetch(input, init);
  });
  try {
    await check({
      requests,
      generate: (body, ac = new AbortController(), onDelta) => requestGenerate(baseUrl, 'synthetic-key', body, ac.signal, onDelta),
      send: (body) => realFetch(`${local}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json', origin: local }, body: JSON.stringify({ baseUrl, apiKey: 'synthetic-key', body }) }),
    });
  } finally { fetchMock.mockRestore(); await close(proxy); await close(upstream); }
}
const sendSse = (res: ServerResponse, wire: string) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'synthetic-req' });
  res.end(wire);
};

describe('real loopback proxy and client', () => {
  it.each(['openrouter', 'nanogpt'] as const)('forwards a chosen Flex tier to %s, but never accepts batch for chat', async kind => {
    await withProxy(res => res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })), async ({ send, requests }) => {
      const body = { ...legacy, service_tier: 'flex', ...(kind === 'openrouter' ? { provider: { only: ['deepinfra/fp8/flex'], allow_fallbacks: false } } : {}) };
      expect((await send(body)).status).toBe(200);
      expect((await send({ ...legacy, service_tier: 'batch' })).status).toBe(400);
      expect(requests.map(text => JSON.parse(text))).toEqual([body]);
    }, kind);
  });
  it.each([false, true])('returns a call-only round, even when streaming is requested but JSON comes back (SSE=%s)', async (sse) => {
    const body = { ...routed, stream: true };
    const details = [{ type: 'reasoning.encrypted', data: 'opaque', format: 'mock' }, { type: 'reasoning.text', text: 'display', signature: 'signed' }];
    const message = { content: null, tool_calls: [call()], reasoning: ' untrimmed ', reasoning_details: details };
    await withProxy((res) => {
      if (sse) sendSse(res, event({ choices: [choice({ ...message, tool_calls: [{ index: 0, ...call() }] }, 'tool_calls')] }) + event({ choices: [choice({}, 'tool_calls')], usage }) + done);
      else res.end(JSON.stringify({ choices: [{ index: 1, message: { content: 'ignored' } }, { index: 0, message, finish_reason: 'tool_calls' }], usage }));
    }, async ({ generate, requests }) => {
      const result = await generate(body);
      expect(result).toMatchObject({ ok: true, content: '', toolCalls: [call()], reasoning: ' untrimmed ', reasoningDetails: details, finishReason: 'tool_calls', usage, providerExtras: orMarker });
      expect(requests).toEqual([JSON.stringify(body)]);
      expect('ok' in result && result.ok && result.request.body).toBe(requests[0]);
    }, 'openrouter');
  });
  it.each([false, true])('surfaces missing id/name instead of dropping a call; non-JSON arguments stay strings (SSE=%s)', async (sse) => {
    const fragments = [{ type: 'function', function: { arguments: '[' } }, call('b', 'read_sheet', 'bad-json')];
    await withProxy((res) => {
      if (sse) sendSse(res, event({ choices: [choice({ tool_calls: fragments.map((c, index) => ({ index, ...c })) }, 'tool_calls')] }) + done);
      else res.end(JSON.stringify({ choices: [{ message: { content: 'Provisional.', tool_calls: fragments }, finish_reason: 'tool_calls' }] }));
    }, async ({ generate }) => {
      expect(await generate({ ...offered, stream: sse })).toMatchObject({ ok: true, content: sse ? '' : 'Provisional.', toolCalls: [call('', '', '['), call('b', 'read_sheet', 'bad-json')] });
    });
  });
  it.each(['length', 'content_filter', 'stop'])('preserves %s without treating a finish-only frame as a call', async (reason) => {
    await withProxy((res) => sendSse(res, event({ choices: [choice({ content: 'Prose.' }, reason)] }) + event({ choices: [choice({}, reason)], usage }) + done), async ({ generate }) => {
      const r = await generate({ ...offered, stream: true });
      expect(r).toMatchObject({ ok: true, content: 'Prose.', finishReason: reason, usage });
      expect(r).not.toHaveProperty('toolCalls');
    });
  });
  it.each([false, true])('reports a filtered or exhausted blank round with its finish reason and observed usage (SSE=%s)', async (sse) => {
    for (const reason of ['length', 'content_filter']) {
      await withProxy((res) => {
        if (sse) sendSse(res, event({ choices: [choice({ reasoning: 'Unfinished.' }, reason)], usage }) + done);
        else res.end(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: reason }], usage }));
      }, async ({ generate }) => {
        expect(await generate({ ...routed, stream: sse })).toMatchObject({ ok: false, error: { code: reason }, accounting: { usage, providerExtras: orMarker } });
      }, 'openrouter');
    }
  });
  it.each(['stream_incomplete', 'upstream_error', 'protocol_error'])('keeps observed accounting on %s and does not retry', async (code) => {
    const frame = event({ choices: [choice({ tool_calls: [{ index: 0, ...call() }] })], usage });
    const later = event({ choices: [], usage: { completion_tokens: 9, cost: null } });
    const tail = code === 'stream_incomplete' ? '' : code === 'upstream_error'
      ? event({ error: { message: 'do-not-echo' }, x_nanogpt_pricing: pricing }) : event({ choices: [choice({ tool_calls: [{ ...call(), index: -1 }] })] });
    await withProxy((res) => sendSse(res, frame + later + tail), async ({ generate, requests }) => {
      const r = await generate({ ...routed, stream: true });
      expect(r).toMatchObject({ ok: false, error: { code, requestId: 'synthetic-req' }, accounting: { usage: { ...usage, completion_tokens: 9 }, providerExtras: { ...orMarker, ...(code === 'upstream_error' ? { x_nanogpt_pricing: pricing } : {}) } } });
      expect(JSON.stringify(r)).not.toContain('do-not-echo');
      expect(r).not.toHaveProperty('toolCalls');
      expect(requests).toHaveLength(1);
    }, 'openrouter');
  });
  it('keeps a pricing-only marker after a browser abort, without a terminal result', async () => {
    await withProxy((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(event({ choices: [], x_nanogpt_pricing: pricing }) + event({ choices: [choice({ content: 'Abort here.' })] }));
    }, async ({ generate, requests }) => {
      const ac = new AbortController();
      expect(await generate({ ...offered, stream: true }, ac, () => ac.abort())).toEqual({ aborted: true, accounting: { usage: null, providerExtras: { x_nanogpt_pricing: pricing } } });
      expect(requests).toHaveLength(1);
    }, 'nanogpt');
  });
  it('reports an actual output-token cutoff on a reasoning-only stream even without functions', async () => {
    await withProxy(res => sendSse(res, event({ choices: [choice({ reasoning: 'Still working.' }, 'length')], usage }) + done),
      async ({ generate, requests }) => {
        expect(await generate({ ...legacy, stream: true, max_tokens: 512 })).toMatchObject({
          ok: false, error: { code: 'length' }, accounting: { usage },
        });
        expect(requests).toHaveLength(1);
      });
  });
  it('never invents billing on interruption before the provider reports it', async () => {
    await withProxy((res) => sendSse(res, event({ choices: [choice({ content: 'Partial.' })] })), async ({ send }) => {
      const r = await send({ ...routed, stream: true });
      const wire = await r.text();
      expect(wire).toContain('"code":"stream_incomplete"');
      expect(wire).not.toContain('accounting');
    }, 'openrouter');
  });
  it('accepts a large exact replay in its next tool round, without raising the ordinary prompt budget', async () => {
    const thoughts = 'Long exact tool replay. '.repeat(102_400);
    const body: ChatBody = { ...offered, stream: true, messages: [...offered.messages,
      { role: 'assistant', content: '', tool_calls: [call()], reasoning: thoughts },
      { role: 'tool', tool_call_id: call().id, content: 'Confirmed.' }] };
    await withProxy(res => sendSse(res, event({ choices: [choice({ content: 'A final answer.' }, 'stop')] }) + done), async ({ generate, requests }) => {
      const r = await generate(body);
      expect(r).toMatchObject({ ok: true, content: 'A final answer.' });
      expect(requests).toEqual([JSON.stringify(body)]);
    });
  });
  it('keeps the narration-only wire unchanged even if the provider sends unsolicited calls, structured reasoning and usage', async () => {
    await withProxy((res) => sendSse(res, event({ choices: [choice({ content: 'Prose.', reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque' }], tool_calls: [{ index: 0, ...call() }] }, 'stop')], usage }) + done), async ({ send, requests }) => {
      const body = { ...legacy, stream: true };
      const wire = await (await send(body)).text();
      const frames = wire.trimEnd().split('\n').map((line) => JSON.parse(line));
      expect(frames.map((f) => f.type)).toEqual(['start', 'delta', 'result']);
      expect(frames[2].response).toEqual({ ok: true, content: 'Prose.', reasoning: null, usage, providerExtras: {}, model: null, finishReason: 'stop', requestId: 'synthetic-req', request: { url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/v1\/chat\/completions$/), body: JSON.stringify(body) } });
      expect(requests).toEqual([JSON.stringify(body)]);
    });
  });
});

describe('tool request allowlist', () => {
  const replay = { role: 'assistant', content: '', tool_calls: [call()], reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque' }] };
  const result = { role: 'tool', tool_call_id: 'a', content: '{"value":1}' };
  it('forwards opaque replay, raw tool results, boundary-size schemas and a strict pin verbatim', async () => {
    const sized = (description: string) => ({ ...tool, function: { ...tool.function, description } });
    const exact = sized('x'.repeat(16 * 1024 - Buffer.byteLength(JSON.stringify(sized('')))));
    const body = { ...routed, tools: [exact, ...Array.from({ length: 7 }, (_, i) => ({ ...tool, function: { ...tool.function, name: `read_${i}` } }))],
      provider: { only: ['acme/fp8'], allow_fallbacks: false, require_parameters: true },
      messages: [...legacy.messages, replay, result, { ...replay, reasoning_details: undefined, reasoning: ' replay ' }, result] };
    await withProxy((res) => res.end(JSON.stringify({ choices: [{ message: { content: 'After.' }, finish_reason: 'stop' }] })), async ({ send, requests }) => {
      expect((await send(body)).status).toBe(200);
      expect(requests).toEqual([JSON.stringify(body)]);
    }, 'openrouter');
  });
  it('retries once with the provider\'s own output limit when none was set, and names it otherwise', async () => {
    const refusal = JSON.stringify({ error: { message: 'You requested 384000 output tokens. No provider your routing settings allow for this model supports more than 128000 output tokens. Reduce max_tokens to 128000 or less, or allow another provider.', type: 'invalid_request_error', code: 'model_parameter_incompatible', param: 'max_tokens' } });
    let seen = 0;
    const answer = (res: ServerResponse) => {
      if (seen++ % 2 === 0) { res.statusCode = 400; res.end(refusal); }
      else res.end(JSON.stringify({ choices: [{ message: { content: 'After.' }, finish_reason: 'stop' }] }));
    };
    await withProxy(answer, async ({ send, requests }) => {
      expect(await (await send(legacy)).json()).toMatchObject({ ok: true, content: 'After.' });
      expect(requests.map(r => (JSON.parse(r) as ChatBody).max_tokens)).toEqual([undefined, 128000]);
      expect(await (await send({ ...legacy, max_tokens: 200000 })).json()).toMatchObject({ ok: false, error: { message: expect.stringContaining('128,000') } });
      expect(requests).toHaveLength(3);
    });
  });
  it('says when a request is too long for the model, without asking again for less output', async () => {
    const refusals: Array<[string, string | null]> = [
      ["This endpoint's maximum context length is 131072 tokens. However, you requested about 140112 tokens (140112 of text input). Please reduce the length of either one.", '131,072'],
      ["'max_tokens' or 'max_completion_tokens' is too large: 8000. This model's maximum context length is 32768 tokens and your request has 30000 input tokens (8000 > 32768 - 30000).", '32,768'],
      ['The sum of input tokens and max_tokens must be at most 131072. Your input has 135000 tokens.', '131,072'],
      ['input length and `max_tokens` exceed context limit: 190000 + 20000 > 200000, decrease input length or `max_tokens` and try again', '200,000'],
      ['request (9000 tokens) exceeds the available context size (8192 tokens), try increasing it', '8,192'],
      ['Prompt contains 140112 tokens and 0 draft tokens, too large for model with 131072 maximum context length', '131,072'],
      ['The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).', '1,048,576'],
      ['Your request exceeded model token limit: 131072', '131,072'],
      ['Prompt exceeds max length', null],
    ];
    let said = '';
    await withProxy((res) => { res.statusCode = 400; res.end(JSON.stringify({ error: { message: said, code: 1261 } })); }, async ({ send, requests }) => {
      for (const [message, takes] of refusals) {
        said = message;
        const sent = requests.length;
        const { error } = await (await send(legacy)).json() as { error: { code: string; message: string } };
        expect(error.code).toBe('context_length');
        expect(error.message).toBe(`This request is too long for the model${takes ? `, which takes ${takes} tokens at a time` : ''}. Choose a model with a larger context.`);
        expect(requests).toHaveLength(sent + 1);
      }
      const capped = await (await send({ ...legacy, max_tokens: 8000 })).json() as { error: { message: string } };
      expect(capped.error.message).toContain('or lower Output token limit in Chat settings');
      said = 'Request too large for model on tokens per minute (TPM): Limit 6000, Requested 7000, input exceeds the limit.';
      expect(await (await send(legacy)).json()).toMatchObject({ error: { code: 'upstream_error', message: 'The provider returned HTTP 400.' } });
    });
  });
  it('asks for less output when the key cannot reserve the longest answer, and explains the budget otherwise', async () => {
    const refuse = (remaining: number) => JSON.stringify({ error: { code: 'api_key_usd_limit', message: 'limit exceeded',
      budget: { limit: 0.5, spent: 0.5 - remaining, remaining, period: 'daily', resets_at: '2026-12-23T00:00:00.000Z', request_estimate: 0.32 } } });
    const tooMany = JSON.stringify({ error: { message: 'Reduce max_tokens to 128000 or less', param: 'max_tokens' } });
    let left = 0.16;
    const answer = (res: ServerResponse, body: string) => {
      const max = (JSON.parse(body) as ChatBody).max_tokens;
      if (max === undefined) { res.statusCode = 400; res.end(tooMany); }
      else if (max > 32000 || left < 0.01) { res.statusCode = 429; res.end(refuse(left)); }
      else res.end(JSON.stringify({ choices: [{ message: { content: 'After.' }, finish_reason: 'stop' }] }));
    };
    await withProxy(answer, async ({ send, requests }) => {
      expect(await (await send(legacy)).json()).toMatchObject({ ok: true, content: 'After.' });
      expect(requests.map(r => (JSON.parse(r) as ChatBody).max_tokens)).toEqual([undefined, 128000, 32000]);
      left = 0.004;
      const refused = await (await send(legacy)).json() as { error: { message: string; detail?: string } };
      expect(refused.error.message).toMatch(/daily spending limit of \$0\.50 and has used \$0\.50.*up to \$0\.32.*2026-12-23 00:00 UTC/);
      expect(refused.error.detail).toBeUndefined();
      expect(requests).toHaveLength(5);
    });
  });
  it('rejects malformed schemas, routing, replay, choices and unsupported controls without an upstream request', async () => {
    const message = (m: unknown) => ({ ...routed, messages: [m] });
    const fn = (f: object) => ({ ...routed, tools: [{ ...tool, function: { ...tool.function, ...f } }] });
    const bad: Array<[unknown, string]> = [
      [{ ...routed, tools: Array(33).fill(tool) }, '32'], [fn({ description: 'é'.repeat(8200) }), '16 KiB'],
      [fn({ parameters: [] }), 'schema'], [fn({ strict: true }), 'schema'],
      [{ ...routed, tool_choice: 'required' }, 'auto'], [{ ...routed, tool_choice: { type: 'function' } }, 'auto'],
      [{ ...routed, parallel_tool_calls: false }, 'unsupported'], [{ ...routed, cache_control: {} }, 'unsupported'],
      [{ ...routed, reasoning: { exclude: true } }, 'invalid reasoning'], [{ ...legacy, tool_choice: 'auto' }, 'unsupported'],
      [message({ ...replay, content: null }), 'string'], [message({ ...replay, reasoning_details: {} }), 'reasoning_details'],
      [message({ ...replay, reasoning: 1 }), 'reasoning'], [message({ ...replay, tool_calls: [] }), 'tool_calls'],
      [message({ ...replay, tool_calls: [call('')] }), 'tool call'], [message({ ...replay, tool_calls: [call('a', '')] }), 'tool call'],
      [message({ ...replay, tool_calls: [{ ...call(), type: 'external' }] }), 'tool call'],
      [message({ ...replay, tool_calls: [{ ...call(), function: { name: 'read', arguments: {} } }] }), 'string arguments'],
      [message({ ...replay, tool_calls: [{ ...call(), index: 0 }] }), 'tool call'],
      [message({ role: 'tool', content: 'ok' }), 'tool_call_id'], [message({ ...result, content: 3 }), 'string'],
      [message({ role: 'assistant', content: '', reasoning: 'stale' }), 'message fields'],
      [{ ...routed, provider: { require_parameters: false } }, 'provider'], [{ ...routed, provider: { only: ['acme'], require_parameters: true } }, 'provider'],
      [{ ...routed, provider: { allow_fallbacks: false, require_parameters: true } }, 'provider'],
      [{ ...legacy, provider: { require_parameters: true } }, 'provider'],
    ];
    await withProxy((res) => res.end('{}'), async ({ send, requests }) => {
      for (const [body, fragment] of bad) {
        const response = await send(body);
        expect(response.status).toBe(400);
        const r = await response.json() as GenerateResponse;
        expect(!r.ok && r.error.message).toContain(fragment);
      }
      expect(requests).toHaveLength(0);
    }, 'openrouter');
  });
});
