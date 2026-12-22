import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { consumeCompletionStream } from '../server/stream.ts';
import { createApp } from '../server/app.ts';
import { streamLines, sseData } from '../src/core/stream.ts';
import { requestGenerate } from '../src/api.ts';
import type { ChatBody, GenerateFrame, GenerationDelta } from '../src/core/types.ts';

const encode = new TextEncoder();
function bytes(text: string, width = 7) {
  const data = encode.encode(text);
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= data.length) { controller.close(); return; }
      controller.enqueue(data.slice(at, at + width));
      at += width;
    },
  });
}
const event = (delta: unknown, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ model: 'mock-model', choices: [{ index: 0, delta, finish_reason }] })}\r\n\r\n`;
const tail = 'data: {"choices":[],"usage":{"prompt_tokens":32,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":16}},"x_nanogpt_pricing":{"cost":0.001}}\r\n\r\ndata: [DONE]\r\n\r\n';

describe('bounded stream parsing', () => {
  it('handles UTF-8 split at every byte, CRLF and named/comment SSE fields', async () => {
    const text = ': ping\r\nevent: message\r\ndata: first\r\ndata: 🌙 café\r\n\r\ndata: last\r\n\r\n';
    const frames: string[] = [];
    for await (const data of sseData(bytes(text, 1))) frames.push(data);
    expect(frames).toEqual(['first\n🌙 café', 'last']);
  });
  it('rejects oversized or invalid UTF-8 input', async () => {
    const collect = async (input: ReadableStream<Uint8Array>, max: number) => {
      for await (const line of streamLines(input, max, 10)) void line;
    };
    await expect(collect(bytes('123456789012'), 5)).rejects.toThrow('size limit');
    await expect(collect(bytes('123456789012'), 100)).rejects.toThrow('frame exceeded');
    await expect(collect(new ReadableStream({ start(c) { c.enqueue(Uint8Array.from([0xff])); c.close(); } }), 100)).rejects.toThrow();
  });
  it('separates content and modern/legacy/readable reasoning, collecting late usage', async () => {
    const deltas: GenerationDelta[] = [];
    const result = await consumeCompletionStream(bytes(
      event({ reasoning: 'Plan. ' }) + event({ reasoning_content: 'Then act. ' })
      + event({ reasoning: '', reasoning_content: '', reasoning_details: [{ type: 'reasoning.encrypted', data: 'SECRET' }, { type: 'reasoning.text', text: 'Ready.' }] })
      + event({ content: 'You arrive 🌙.' }, 'stop') + tail,
    ), async (delta) => { deltas.push(delta); });
    expect(deltas).toHaveLength(4);
    expect(result.content).toBe('You arrive 🌙.');
    expect(result.reasoning).toBe('Plan. Then act. Ready.');
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(result.usage).toMatchObject({ prompt_tokens: 32 });
    expect(result.providerExtras).toEqual({ x_nanogpt_pricing: { cost: 0.001 } });
  });
  it('ignores tool_call deltas: the result carries only narration text', async () => {
    const result = await consumeCompletionStream(bytes(
      event({ content: 'Rain.', tool_calls: [{ index: 0, id: 'a', function: { name: 'x', arguments: '{}' } }] }, 'tool_calls') + tail,
    ), async () => {});
    expect(result.content).toBe('Rain.');
    expect('toolCalls' in result).toBe(false);
  });
  it.each([
    [event({ content: 'partial' }), 'completion marker'],
    ['data: not json\n\n', 'malformed'],
    ['data: {"error":{"message":"do not echo private context"}}\n\n', 'reported an error'],
  ])('refuses incomplete or malformed stream %s', async (input, message) => {
    await expect(consumeCompletionStream(bytes(input), async () => {})).rejects.toThrow(message);
  });
});

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
async function withProxy(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  test: (send: (body: ChatBody) => Promise<Response>, address: string) => Promise<void>,
  timeout = 1000,
) {
  const upstream = createServer((req, res) => void handler(req, res));
  const up = await listen(upstream);
  const proxy = createApp({ generationIdleTimeoutMs: timeout });
  const local = await listen(proxy);
  try {
    await test((body) => fetch(local + '/api/generate', {
      method: 'POST', headers: { origin: local, 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: `${up}/v1`, apiKey: 'synthetic-stream-key', body }),
    }), local);
  } finally { await stop(proxy); await stop(upstream); }
}
const body: ChatBody = { model: 'mock-model', messages: [{ role: 'user', content: 'Hello' }], stream: true, stream_options: { include_usage: true }, reasoning_effort: 'low' };

describe('real proxy streaming', () => {
  it('delivers deltas before provider completion and preserves the exact request and final usage', async () => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    let finished = false;
    let received: unknown;
    await withProxy(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += String(chunk);
      received = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'req-synthetic-1' });
      res.write(event({ reasoning: 'A visible thought.' }) + event({ content: 'You ' }));
      await wait;
      finished = true;
      res.end(event({ content: 'arrive.' }, 'stop') + tail);
    }, async (send) => {
      const response = await send(body);
      expect(response.headers.get('content-type')).toContain('application/x-ndjson');
      const frames: GenerateFrame[] = [];
      for await (const line of streamLines(response.body!)) {
        const frame = JSON.parse(line) as GenerateFrame;
        frames.push(frame);
        if (frame.type === 'delta' && frame.delta.content === 'You ') {
          expect(finished).toBe(false);
          finish();
        }
      }
      expect(received).toEqual(body);
      expect(frames[0]).toEqual({ type: 'start', requestId: 'req-synthetic-1' });
      const last = frames.at(-1)!;
      expect(last.type).toBe('result');
      if (last.type !== 'result' || !last.response.ok) throw new Error('Expected completed reply');
      expect(last.response.content).toBe('You arrive.');
      expect(JSON.parse(last.response.request.body)).toEqual(body);
      expect(last.response.usage).toMatchObject({ prompt_tokens: 32 });
      expect(JSON.stringify(frames)).not.toContain('synthetic-stream-key');
    });
  });
  it('accepts a provider JSON response without secretly retrying the request', async () => {
    let hits = 0;
    await withProxy((_req, res) => {
      hits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Buffered.', reasoning: 'A thought.' }, finish_reason: 'stop' }] }));
    }, async (send) => {
      const result = await (await send(body)).json() as { ok: boolean; content: string; reasoning: string };
      expect(result).toMatchObject({ ok: true, content: 'Buffered.', reasoning: 'A thought.' });
      expect(hits).toBe(1);
    });
  });
  it('returns a terminal error frame after a midstream error, with no sensitive provider echo', async () => {
    await withProxy((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(event({ content: 'partial' }) + 'data: {"error":{"message":"PRIVATE-ECHO"}}\n\n');
    }, async (send) => {
      const raw = await (await send(body)).text();
      expect(raw).toContain('"code":"stream_failed"');
      expect(raw).not.toContain('PRIVATE-ECHO');
      expect(raw).not.toContain('"ok":true');
    });
  });
  it.each([
    ['length', 'length', 'output limit'],
    ['content_filter', 'content_filter', 'filtered the reply'],
    ['stop', 'empty_response', 'returned no text'],
  ])('says why a streamed reply came back empty: %s', async (finish, code, message) => {
    await withProxy((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(event({ reasoning: 'Thinking.' }) + event({}, finish) + tail);
    }, async (send) => {
      const raw = await (await send(body)).text();
      expect(raw).toContain(`"code":"${code}"`);
      expect(raw).toContain(message);
      expect(raw).toContain('"prompt_tokens":32');
    });
  });
  it('turns an upstream stall into a visible timeout after headers', async () => {
    await withProxy((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(event({ content: 'partial' }));
    }, async (send) => {
      const raw = await (await send(body)).text();
      expect(raw).toContain('"code":"upstream_timeout"');
      expect(raw).not.toContain('"ok":true');
    }, 80);
  });
  it('aborts upstream when a streaming client disconnects', async () => {
    let closed!: () => void;
    const done = new Promise<void>((resolve) => { closed = resolve; });
    await withProxy((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(event({ content: 'partial' }));
      res.once('close', closed);
    }, async (send) => {
      const response = await send(body);
      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel();
      await Promise.race([done, new Promise((_, reject) => setTimeout(() => reject(new Error('Upstream not aborted')), 500))]);
    });
  });
  it('rejects arbitrary stream/reasoning parameters before forwarding', async () => {
    let hits = 0;
    await withProxy((_req, res) => { hits++; res.end('{}'); }, async (send) => {
      expect((await send({ ...body, reasoning_effort: 'made-up' as never })).status).toBe(400);
      expect((await send({ ...body, stream_options: { include_usage: 'yes' as never } })).status).toBe(400);
      expect(hits).toBe(0);
    });
  });
});

afterEach(() => vi.restoreAllMocks());
describe('browser streaming client', () => {
  it('notifies deltas and returns a final result', async () => {
    const frames = [
      { type: 'start', requestId: 'r' },
      { type: 'delta', delta: { content: 'First ' } },
      { type: 'delta', delta: { content: 'second.' } },
      { type: 'result', response: { ok: true, content: 'First second.', toolCalls: [], usage: null } },
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes(frames.map((v) => JSON.stringify(v)).join('\n')), { headers: { 'content-type': 'application/x-ndjson' } }));
    const deltas: GenerationDelta[] = [];
    const result = await requestGenerate('https://api.nano-gpt.com/api/v1', '', body, new AbortController().signal, (d) => deltas.push(d));
    expect('ok' in result && result.ok).toBe(true);
    expect(deltas).toEqual([{ content: 'First ' }, { content: 'second.' }]);
  });
  it('does not turn a missing final frame into a successful partial reply', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes('{"type":"start","requestId":"r"}\n{"type":"delta","delta":{"content":"partial"}}\n'), { headers: { 'content-type': 'application/x-ndjson' } }));
    const result = await requestGenerate('https://api.nano-gpt.com/api/v1', '', body, new AbortController().signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'stream_interrupted', requestId: 'r' } });
  });
});
