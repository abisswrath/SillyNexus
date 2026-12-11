import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { MAX_DISPLAY_REASONING_CHARS } from '../server/stream.ts';

const tool = { type: 'function', function: { name: 'roll', description: 'Roll dice.', parameters: { type: 'object', properties: {} } } };
const base = { model: 'm', messages: [{ role: 'user', content: 'Go' }] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sse = (delta: Record<string, unknown>, finish: string | null = null) => `data: ${JSON.stringify({ model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const loop = 'Wait, let me reconsider the whole plan again and check the scene once more before I answer the player';
const WORDS = ['harbor', 'lantern', 'compass', 'vault', 'ledger', 'tide', 'cable', 'signal', 'bridge', 'watch', 'cipher', 'quay'];
/** Generates long, non-repetitive, punctuated reasoning of at least `minChars` to test display/replay bounds without triggering runaway detection. */
function variedReasoning(minChars: number): string {
  const parts: string[] = [];
  let len = 0;
  for (let i = 0; len < minChars; i++) {
    const line = `Step ${i}: check ${WORDS[i % WORDS.length]} near ${WORDS[(i * 7 + 3) % WORDS.length]} (${i * 19 + 5}) before deciding. `;
    parts.push(line);
    len += line.length;
  }
  return parts.join('');
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function run(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  opts: AppOptions,
  test: (send: (body: Record<string, unknown>, signal?: AbortSignal) => Promise<Response>) => Promise<void>,
) {
  const upstream = createServer((req, res) => { req.resume(); req.once('end', () => handler(req, res)); });
  const up = await listen(upstream);
  const proxy = createApp(opts);
  const local = await listen(proxy);
  try {
    await test((body, signal) => fetch(local + '/api/generate', {
      method: 'POST', signal, headers: { origin: local, 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: `${up}/v1`, apiKey: 'synthetic-key', body }),
    }));
  } finally {
    for (const s of [proxy, upstream]) { s.closeAllConnections(); await new Promise<void>((d) => s.close(() => d())); }
  }
}

type Frame = { type: string; delta?: { reasoning?: string; content?: string }; response?: Record<string, any> };
const frames = async (r: Response) => (await r.text()).trim().split('\n').map((l) => JSON.parse(l) as Frame);
const result = (f: Frame[]) => f.at(-1)!.response!;

describe('SN-051T generation has no default time limit', () => {
  it('waits through silent headers past the old 120 s-style timers (streamed and buffered)', async () => {
    // upstreamTimeoutMs is now catalogue-only: a tiny value must not touch generation.
    await run((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(sse({ content: 'Done.' }));
        setTimeout(() => res.end('data: [DONE]\n\n'), 300);
      }, 400);
    }, { upstreamTimeoutMs: 50 }, async (send) => {
      const r = result(await frames(await send({ ...base, stream: true })));
      expect(r.ok).toBe(true);
      expect(r.content).toBe('Done.');
    });
    await run((_req, res) => {
      setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'Late.' }, finish_reason: 'stop' }] })); }, 400);
    }, { upstreamTimeoutMs: 50 }, async (send) => {
      expect(await (await send(base)).json()).toMatchObject({ ok: true, content: 'Late.' });
    });
  });

  it('does not cut a stream that is only active with reasoning and keeps the exact usage', async () => {
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const t = setInterval(() => {
        if (n++ < 6) { res.write(sse({ reasoning: `Thought ${n}. ` })); return; }
        clearInterval(t);
        res.write(sse({ content: 'Answer.' }, 'stop'));
        res.write(`data: ${JSON.stringify({ usage: { prompt_tokens: 9, completion_tokens: 4 }, choices: [] })}\n\n`);
        res.end('data: [DONE]\n\n');
      }, 100);
    }, { generationIdleTimeoutMs: 400 }, async (send) => {
      const r = result(await frames(await send({ ...base, stream: true })));
      expect(r).toMatchObject({ ok: true, content: 'Answer.', usage: { prompt_tokens: 9, completion_tokens: 4 } });
    });
  });
});

describe('SN-051T opt-in watchdog stays available and truthful', () => {
  it('headers limit: 504 JSON naming the configured limit', async () => {
    await run(() => {}, { generationHeadersTimeoutMs: 200 }, async (send) => {
      const r = await send(base);
      expect(r.status).toBe(504);
      const j = await r.json() as { error: { code: string; message: string } };
      expect(j.error.code).toBe('upstream_timeout');
      expect(j.error.message).toContain('configured 200 ms limit');
    });
  });
  it('idle limit: visible timeout frame after the stream opened', async () => {
    await run((_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(sse({ content: 'Half' })); }, { generationIdleTimeoutMs: 200 }, async (send) => {
      const r = result(await frames(await send({ ...base, stream: true })));
      expect(r.ok).toBe(false);
      expect(r.error).toMatchObject({ code: 'upstream_timeout' });
      expect(r.error.message).toContain('silent for the configured 200 ms limit');
    });
  });
  it('max limit ends an active stream and releases the upstream connection', async () => {
    let closed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => { closed = resolve; });
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.once('close', closed);
      const t = setInterval(() => { if (res.destroyed) clearInterval(t); else res.write(sse({ reasoning: 'Still thinking about the door. ' })); }, 20);
    }, { generationMaxMs: 400 }, async (send) => {
      const r = result(await frames(await send({ ...base, stream: true })));
      expect(r.error.code).toBe('upstream_timeout');
      expect(r.error.message).toContain('limit for one generation');
      await Promise.race([upstreamClosed, sleep(2000).then(() => { throw new Error('upstream not closed'); })]);
    });
  });
});

describe('SN-051T long reasoning vs degenerate reasoning loops', () => {
  it('shows long varied reasoning up to the display budget, marks the rest, and still returns the answer', async () => {
    const longThought = variedReasoning(MAX_DISPLAY_REASONING_CHARS + 120_000);
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < longThought.length; i += 10_000) res.write(sse({ reasoning: longThought.slice(i, i + 10_000) }));
      res.write(sse({ content: 'The door opens.' }, 'stop'));
      res.end('data: [DONE]\n\n');
    }, {}, async (send) => {
      const f = await frames(await send({ ...base, stream: true }));
      const r = result(f);
      expect(r.ok).toBe(true);
      expect(r.content).toBe('The door opens.');
      expect(r.reasoning.length).toBeLessThan(MAX_DISPLAY_REASONING_CHARS + 300);
      expect(r.reasoning).toContain('Further reasoning text was not kept');
      expect(r.reasoning.startsWith('Step 0:')).toBe(true);
      expect(f.filter((x) => x.type === 'delta' && x.delta?.reasoning).map((x) => x.delta!.reasoning!).join('')).toBe(r.reasoning);
    });
  });
  it('cuts genuinely repetitive circling reasoning loops early to protect token spend', async () => {
    const piece = (loop + ' ').repeat(100);
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < 40; i++) res.write(sse({ reasoning: piece }));
      res.write(sse({ content: 'The door opens.' }, 'stop'));
      res.end('data: [DONE]\n\n');
    }, {}, async (send) => {
      const r = result(await frames(await send({ ...base, stream: true })));
      expect(r.ok).toBe(false);
      expect(r.error.code).toBe('degenerate_output');
      expect(r.error.detail).toMatch(/the reasoning/);
    });
  });
  it('accepts the final answer even after many megabytes of long varied reasoning with functions enabled', async () => {
    const huge = variedReasoning(9_000_000);
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < huge.length; i += 100_000) res.write(sse({ reasoning: huge.slice(i, i + 100_000) }));
      res.end(sse({ content: 'The signal returns.' }, 'stop') + 'data: [DONE]\n\n');
    }, {}, async (send) => {
      const r = result(await frames(await send({ ...base, stream: true, tools: [tool] })));
      expect(r).toMatchObject({ ok: true, content: 'The signal returns.', finishReason: 'stop' });
      expect(r.reasoning.length).toBeLessThan(MAX_DISPLAY_REASONING_CHARS + 300);
      expect(r).not.toHaveProperty('replayReasoning');
    });
  }, 15_000);
  it('tool rounds: display reasoning is bounded, the exact plain replay and opaque details are kept whole', async () => {
    const plain = variedReasoning(MAX_DISPLAY_REASONING_CHARS + 50_000);
    const signature = 's'.repeat(1_500_000);
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < plain.length; i += 25_000) res.write(sse({ reasoning_content: plain.slice(i, i + 25_000) }));
      res.write(sse({ reasoning_details: [{ type: 'reasoning.encrypted', data: signature }] }));
      res.write(sse({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'roll', arguments: '{}' } }] }, 'tool_calls'));
      res.end('data: [DONE]\n\n');
    }, {}, async (send) => {
      const f = await frames(await send({ ...base, stream: true, tools: [tool] }));
      const r = result(f);
      expect(r.ok).toBe(true);
      expect(r).not.toHaveProperty('replayReasoning'); // The intact structured blocks take precedence.
      expect(r.reasoning.length).toBeLessThan(MAX_DISPLAY_REASONING_CHARS + 300);
      expect(r.reasoningDetails).toEqual([{ type: 'reasoning.encrypted', data: signature }]);
      expect(r.toolCalls[0].function.name).toBe('roll');
      expect(JSON.stringify(f.filter((x) => x.type === 'delta'))).not.toContain('sss');
    });
  });
  it('passback larger than the protocol bound fails instead of being shortened', async () => {
    await run((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < 5; i++) res.write(sse({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'x'.repeat(2_000_000) }] }));
      res.write(sse({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'roll', arguments: '{}' } }] }, 'tool_calls'));
      res.end('data: [DONE]\n\n');
    }, {}, async (send) => {
      expect(result(await frames(await send({ ...base, stream: true, tools: [tool] }))).error.code).toBe('protocol_error');
    });
  });
  it('buffered reply with long varied readable reasoning is not rejected and compressed bodies work', async () => {
    const plain = variedReasoning(MAX_DISPLAY_REASONING_CHARS + 500);
    const payload = JSON.stringify({ choices: [{ message: { content: 'Fine.', reasoning_content: plain, tool_calls: [] }, finish_reason: 'stop' }], usage: { prompt_tokens: 1 } });
    await run((_req, res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }); res.end(gzipSync(payload)); }, {}, async (send) => {
      const j = await (await send({ ...base, tools: [tool] })).json() as Record<string, any>;
      expect(j).toMatchObject({ ok: true, content: 'Fine.' });
      expect(j).not.toHaveProperty('replayReasoning');
      expect(j.reasoning.length).toBeLessThan(MAX_DISPLAY_REASONING_CHARS + 300);
    });
  });
});

describe('SN-051T cancellation', () => {
  it('browser abort mid-stream and before headers both release the upstream request', async () => {
    for (const phase of ['stream', 'headers'] as const) {
      let closed!: () => void;
      const upstreamClosed = new Promise<void>((resolve) => { closed = resolve; });
      const hits: string[] = [];
      await run((req, res) => {
        hits.push(phase);
        req.socket.once('close', closed);
        if (phase === 'stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const t = setInterval(() => { if (res.destroyed) clearInterval(t); else res.write(sse({ reasoning: 'Hmm. ' })); }, 20);
        }
      }, {}, async (send) => {
        const ac = new AbortController();
        const pending = send({ ...base, stream: true }, ac.signal);
        if (phase === 'stream') { const r = await pending; await r.body!.getReader().read(); }
        else await sleep(150);
        ac.abort();
        await pending.catch(() => undefined);
        await Promise.race([upstreamClosed, sleep(3000).then(() => { throw new Error(`upstream not released (${phase})`); })]);
        expect(hits).toEqual([phase]);
      });
    }
  });
});
