import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { once } from 'node:events';
import { consumeCompletionStream } from '../server/stream.ts';
import { createApp } from '../server/app.ts';
import { REPLY_ID_HEADER } from '../server/replies.ts';
import type { ReplyLimits } from '../server/replies.ts';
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

describe('a reply that outlives its connection', () => {
  /** Enough for a busy test machine. */
  const soon = { timeout: 4000 };
  /** The real server and the real page code. The test decides what the provider says and when the connection is cut. */
  async function rig(limits: ReplyLimits, test: (t: {
    /** The provider's side of the next request it gets. */
    provider: () => Promise<ServerResponse>;
    /** How often the provider was asked, and how many of those requests were given up. */
    asked: () => number; givenUp: () => number;
    generate: (signal?: AbortSignal) => { heard: () => string; result: ReturnType<typeof requestGenerate> };
    /** A request of the page's own, with a reply id. */
    raw: (path: string, method?: string, headers?: Record<string, string>, signal?: AbortSignal) => Promise<Response>;
    cut: () => void;
  }) => Promise<void>) {
    const requests: ServerResponse[] = [], sockets = new Set<Socket>();
    let taken = 0, givenUp = 0;
    const upstream = createServer((req, res) => {
      req.resume().once('end', () => requests.push(res));
      res.once('close', () => { if (!res.writableEnded) givenUp++; });
    });
    const up = await listen(upstream), proxy = createApp({ replyLimits: limits, noAuth: true, localModels: [`${up}/v1`] });
    proxy.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
    const local = await listen(proxy), real = globalThis.fetch;
    const page = (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (!headers.has('origin')) headers.set('origin', local);
      return real(local + path, { ...init, headers });
    };
    vi.stubGlobal('fetch', page);
    try {
      await test({
        provider: async () => { await expect.poll(() => requests.length, soon).toBeGreaterThan(taken); return requests[taken++]!; },
        asked: () => requests.length, givenUp: () => givenUp,
        generate: (signal = new AbortController().signal) => {
          let heard = '';
          return { heard: () => heard, result: requestGenerate(`${up}/v1`, '', body, signal, (d) => { heard += d.content ?? ''; }) };
        },
        raw: (path, method = 'POST', headers = {}, signal) => page(path, { method, signal, headers: { 'content-type': 'application/json', ...headers },
          ...(path === '/api/generate' ? { body: JSON.stringify({ baseUrl: `${up}/v1`, apiKey: '', body }) } : {}) }),
        cut: () => { for (const s of sockets) s.destroy(); },
      });
    } finally {
      vi.unstubAllGlobals();
      await stop(proxy);
      await stop(upstream);
    }
  }
  const start = (res: ServerResponse) => res.writeHead(200, { 'content-type': 'text/event-stream' });

  it('arrives whole after its connection was cut twice, and the provider is asked once', async () => {
    await rig({}, async (t) => {
      const { heard, result } = t.generate(), provider = await t.provider();
      start(provider).write(event({ content: 'Rain 🌙 ' }));
      await expect.poll(heard, soon).toBe('Rain 🌙 ');
      t.cut();
      // Said while nobody was listening.
      provider.write(event({ content: 'over the ' }));
      await expect.poll(heard, soon).toBe('Rain 🌙 over the ');
      t.cut();
      provider.end(event({ content: 'harbor.' }, 'stop') + tail);
      expect(await result).toMatchObject({ ok: true, content: 'Rain 🌙 over the harbor.', usage: { prompt_tokens: 32 } });
      expect([heard(), t.asked(), t.givenUp()]).toEqual(['Rain 🌙 over the harbor.', 1, 0]);
    });
  });

  it('stops the provider at once when the player presses Stop, connected or not', async () => {
    for (const connected of [true, false]) {
      await rig({}, async (t) => {
        const stopButton = new AbortController(), { heard, result } = t.generate(stopButton.signal);
        start(await t.provider()).write(event({ content: 'Rain' }));
        await expect.poll(heard, soon).toBe('Rain');
        if (!connected) t.cut();
        stopButton.abort();
        expect(await result).toEqual({ aborted: true });
        await expect.poll(t.givenUp, soon).toBe(1);
      });
    }
  });

  it('stops the provider after a while when the page never comes back, and then knows nothing about the reply', async () => {
    // A page on this computer has its own, shorter limit: only a phone loses its connection and comes back.
    const devices: [ReplyLimits, Record<string, string>][] = [
      [{ keepMs: 60_000, keepLocalMs: 400 }, {}],
      [{ keepMs: 400, keepLocalMs: 60_000 }, { 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https' }],
    ];
    for (const [limits, headers] of devices) {
      await rig(limits, async (t) => {
        const id = 'a'.repeat(32), page = new AbortController(), res = await t.raw('/api/generate', 'POST', { ...headers, [REPLY_ID_HEADER]: id }, page.signal);
        start(await t.provider()).write(event({ content: 'Rain' }));
        await res.body!.getReader().read();
        const left = Date.now();
        page.abort();
        await expect.poll(t.givenUp, soon).toBe(1);
        expect(Date.now() - left).toBeGreaterThan(380);
        expect((await t.raw(`/api/generate/${id}?from=0`, 'POST', headers)).status).toBe(404);
      });
    }
  });

  it('hands over a reply only to the page that has its id, from this site', async () => {
    await rig({}, async (t) => {
      const id = 'b'.repeat(32), res = await t.raw('/api/generate', 'POST', { [REPLY_ID_HEADER]: id });
      start(await t.provider()).write(event({ content: 'Rain' }));
      await res.body!.getReader().read();
      for (const method of ['POST', 'DELETE']) expect((await t.raw(`/api/generate/${id}?from=0`, method, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await t.raw(`/api/generate/${'c'.repeat(32)}?from=0`)).status).toBe(404);
      for (const from of ['', '-1', '99999', 'x']) expect((await t.raw(`/api/generate/${id}?from=${from}`)).status, from).toBe(404);
      // An id cannot be taken over or chosen badly.
      for (const bad of [id, 'short', '../x']) expect((await t.raw('/api/generate', 'POST', { [REPLY_ID_HEADER]: bad })).status, bad).toBe(400);
      expect([t.asked(), t.givenUp()]).toEqual([1, 0]);
    });
  });

  it('keeps a silent connection open before the first word, and reports a refusal as without an id', async () => {
    await rig({ pingMs: 30 }, async (t) => {
      const waiting = await t.raw('/api/generate', 'POST', { [REPLY_ID_HEADER]: 'd'.repeat(32) }), reader = waiting.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe('');
      await t.provider();
      await reader.cancel();

      const refuse = (res: ServerResponse) => res.writeHead(402, { 'content-type': 'application/json' }).end('{"error":{"message":"No credit left."}}');
      const { result } = t.generate();
      refuse(await t.provider());
      const plain = t.raw('/api/generate');
      refuse(await t.provider());
      const refused = await result;
      expect(refused).toMatchObject({ ok: false, error: { code: 'upstream_error', upstreamStatus: 402 } });
      expect(refused).toEqual(await (await plain).json());
    });
  });
});
