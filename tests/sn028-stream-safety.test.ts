import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createApp } from '../server/app.ts';
import { checkComplete, createRunawayGuard } from '../src/core/runaway.ts';
import type { ChatBody, GenerateFrame } from '../src/core/types.ts';

const words = ['quartz', 'lantern', 'meadow', 'cobalt', 'harbor', 'violet', 'timber', 'ember', 'saddle', 'mirror', 'orchid', 'gravel'];
const salad = (n: number) => {
  let s = '';
  let x = 12345;
  while (s.length < n) { x = (x * 1103515245 + 12345) % 2147483648; s += words[(x >> 8) % words.length]! + words[(x >> 16) % words.length]!.slice(0, 1 + (x % 3)) + ' '; }
  return s;
};
function prose(n: number) {
  let s = '';
  for (let i = 0; s.length < n; i++) s += `Sentence ${i} walks past ${words[i % words.length]} and ${words[(i * 5 + 3) % words.length]}, number ${i * 37}. `;
  return s;
}
function feedAll(text: string, channel: 'content' | 'reasoning' = 'content', step = 50) {
  const g = createRunawayGuard();
  for (let i = 0; i < text.length; i += step) {
    const r = g.feed(channel, text.slice(i, i + step));
    if (r) return r;
  }
  return null;
}

describe('runaway guard', () => {
  it('stops unpunctuated word salad over 1,200 characters', () => {
    expect(feedAll(salad(1300))).toMatch(/characters without punctuation in the reply/);
    expect(feedAll(salad(1100))).toBeNull();
  });
  it('allows a longer run in reasoning', () => {
    expect(feedAll(salad(3500), 'reasoning')).toBeNull();
    expect(feedAll(salad(4200), 'reasoning')).toMatch(/the reasoning/);
  });
  it('does not stop varied prose', () => {
    expect(feedAll(prose(10_000))).toBeNull();
    expect(checkComplete(prose(10_000), prose(10_000))).toBeNull();
  });
  it('does not stop 1,000 characters of JSON without newlines', () => {
    const json = JSON.stringify({ items: Array.from({ length: 60 }, (_, i) => ({ id: i, label: `n${i}` })) }).slice(0, 1000);
    expect(json.length).toBe(1000);
    expect(feedAll(json)).toBeNull();
  });
  it('stops a 300-character passage repeated four times', () => {
    const passage = 'The warden lifts the lantern and studies the cracked seal before he speaks. "We cannot stay here," he says. Rain drums on the slates while the others argue about the road north and the toll at the bridge, and nobody notices the door. ';
    expect(feedAll(passage.repeat(3))).toBeNull();
    expect(feedAll(passage.repeat(5))).toMatch(/repeated \d+ times/);
  });
  it('does not mistake a sheet row quoted several times while thinking for a loop', () => {
    const row = 'Lantern Oath (Family, Novice): Doors open once per night, and the light follows its bearer home. Quiet, unbreakable, unspoken; grows at Lv 12, 24, 36, 48. ';
    const thinking = [400, 900, 650, 1200, 500, 800].map((n, i) => prose(n).replace(/Sentence/g, `Thought ${i}`) + row).join('');
    expect(feedAll(thinking, 'reasoning')).toBeNull();
    expect(feedAll(thinking, 'content')).toMatch(/repeated \d+ times/);
    expect(feedAll((prose(500) + row).repeat(6), 'reasoning')).toMatch(/repeated \d+ times/);
  });
  it('does not stop a repeated panel template with different values', () => {
    let s = '';
    for (let i = 0; i < 40; i++) s += `Health: ${60 + i} / 100\nStamina: ${i * 3} / 90\nMood: ${words[i % words.length]}\n\n`;
    expect(feedAll(s)).toBeNull();
  });
});

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const chunk = (content: string) => `data: ${JSON.stringify({ model: 'm', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
const reasoningChunk = (reasoning: string) => `data: ${JSON.stringify({ model: 'm', choices: [{ index: 0, delta: { reasoning }, finish_reason: null }] })}\n\n`;
const body: ChatBody = { model: 'mock-model', messages: [{ role: 'user', content: 'Hello' }], stream: true };

async function withUpstream(handler: Parameters<typeof createServer>[1], test: (send: (b: ChatBody) => Promise<Response>) => Promise<void>) {
  const upstream = createServer(handler);
  const up = await listen(upstream);
  const proxy = createApp({ upstreamTimeoutMs: 3000 });
  const local = await listen(proxy);
  try {
    await test((b) => fetch(local + '/api/generate', {
      method: 'POST', headers: { origin: local, 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: `${up}/v1`, apiKey: 'synthetic-key', body: b }),
    }));
  } finally {
    for (const s of [proxy, upstream]) { s.closeAllConnections(); await new Promise<void>((d) => s.close(() => d())); }
  }
}

describe('proxy runaway handling', () => {
  it('stops a streamed runaway early, reports degenerate_output and closes the upstream connection', async () => {
    let closed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => { closed = resolve; });
    let sent = 0;
    await withUpstream((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.once('close', closed);
      const timer = setInterval(() => {
        if (res.destroyed) { clearInterval(timer); return; }
        res.write(chunk(salad(100)));
        sent += 100;
        if (sent >= 100_000) { clearInterval(timer); res.end('data: [DONE]\n\n'); }
      }, 1);
    }, async (send) => {
      const response = await send(body);
      const raw = await response.text();
      const frames = raw.trim().split('\n').map((l) => JSON.parse(l) as GenerateFrame);
      const last = frames.at(-1)!;
      expect(last.type).toBe('result');
      if (last.type !== 'result' || last.response.ok) throw new Error('Expected a failure frame');
      expect(last.response.error.code).toBe('degenerate_output');
      expect(last.response.error.message).toContain('unreadable or repeated text');
      await Promise.race([upstreamClosed, new Promise((_, rej) => setTimeout(() => rej(new Error('upstream not closed')), 2000))]);
      expect(sent).toBeLessThan(20_000);
    });
  });
  it('rejects a non-streamed runaway with HTTP 502', async () => {
    await withUpstream((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: salad(1500) }, finish_reason: 'stop' }] }));
    }, async (send) => {
      const response = await send({ ...body, stream: false });
      expect(response.status).toBe(502);
      const json = await response.json() as { error: { code: string } };
      expect(json.error.code).toBe('degenerate_output');
    });
  });
  it('stops a streamed runaway inside reasoning early, reports degenerate_output and closes upstream', async () => {
    let closed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => { closed = resolve; });
    let sent = 0;
    await withUpstream((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.once('close', closed);
      const timer = setInterval(() => {
        if (res.destroyed) { clearInterval(timer); return; }
        res.write(reasoningChunk(salad(200)));
        sent += 200;
        if (sent >= 200_000) { clearInterval(timer); res.end('data: [DONE]\n\n'); }
      }, 1);
    }, async (send) => {
      const response = await send(body);
      const raw = await response.text();
      const frames = raw.trim().split('\n').map((l) => JSON.parse(l) as GenerateFrame);
      const last = frames.at(-1)!;
      expect(last.type).toBe('result');
      if (last.type !== 'result' || last.response.ok) throw new Error('Expected a failure frame');
      expect(last.response.error.code).toBe('degenerate_output');
      expect(last.response.error.detail).toMatch(/the reasoning/);
      await Promise.race([upstreamClosed, new Promise((_, rej) => setTimeout(() => rej(new Error('upstream not closed')), 2000))]);
      expect(sent).toBeLessThan(30_000);
    });
  });
  it('rejects a non-streamed reasoning loop with HTTP 502 while allowing long varied reasoning', async () => {
    const repeated = 'I should check the tavern door and count the guards on the bridge while remembering the seal and the ledger from the harbour master before drafting the dialogue. '.repeat(6);
    await withUpstream((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'A clean short reply.', reasoning: repeated }, finish_reason: 'stop' }] }));
    }, async (send) => {
      const response = await send({ ...body, stream: false });
      expect(response.status).toBe(502);
      const json = await response.json() as { error: { code: string; detail?: string } };
      expect(json.error.code).toBe('degenerate_output');
      expect(json.error.detail).toMatch(/the reasoning/);
    });
    await withUpstream((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(reasoningChunk(prose(12_000)));
      res.write(chunk('Normal reply after long varied reasoning.'));
      res.end('data: [DONE]\n\n');
    }, async (send) => {
      const response = await send(body);
      const raw = await response.text();
      const frames = raw.trim().split('\n').map((l) => JSON.parse(l) as GenerateFrame);
      const last = frames.at(-1)!;
      expect(last.type === 'result' && last.response.ok).toBe(true);
    });
  });
});
