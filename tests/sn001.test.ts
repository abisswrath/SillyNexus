import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { validateEndpoint } from '../src/core/endpoint.ts';
import { normalizeUsage } from '../src/core/usage.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { createSampleStory, demoNarrate } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { parseSave, serializeSave } from '../src/core/storage.ts';

describe('core', () => {
  it('validates endpoints', () => {
    expect(validateEndpoint('https://api.nano-gpt.com/api/v1').ok).toBe(true);
    expect(validateEndpoint('http://127.0.0.1:9/v1').ok).toBe(true);
    expect(validateEndpoint('http://example.com/v1').ok).toBe(false);
    expect(validateEndpoint('https://user:pw@example.com/v1').ok).toBe(false);
    expect(validateEndpoint('ftp://example.com').ok).toBe(false);
  });
  it('keeps unknown usage unknown and reported zero as zero', () => {
    expect(normalizeUsage(null, {})).toBeNull();
    const u = normalizeUsage({ prompt_tokens: 10, completion_tokens: 2, cache_creation_input_tokens: 0, prompt_tokens_details: { cached_tokens: 7 } }, {});
    expect(u?.cacheReadTokens).toBe(7);
    expect(u?.cacheWriteTokens).toBe(0);
    expect(u?.cost).toBeNull();
  });
  it('demo is deterministic', () => {
    expect(demoNarrate('I open the door', 1)).toEqual(demoNarrate('I open the door', 1));
  });
  it('builds an exact request and requires a model', () => {
    const story = createSampleStory(true);
    expect(buildRequest(story, { ...DEFAULT_SETTINGS, model: '' }, 'hi').ok).toBe(false);
    const plain = story;
    const r = buildRequest(plain, { ...DEFAULT_SETTINGS, model: 'm1', provider: undefined, reasoning: undefined, includeUsage: false }, 'I look around.');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.model).toBe('m1');
      expect(Object.keys(r.body).sort()).toEqual(['messages', 'model', 'stream']);
      expect(r.body.stream).toBe(true);
      expect(JSON.stringify(r.body)).toContain('I look around.');
    }
  });
  it('exports without a key and rejects bad imports', () => {
    const text = serializeSave([createSampleStory(true)]);
    expect(text).not.toMatch(/apiKey|authorization/i);
    expect(parseSave(text).ok).toBe(true);
    expect(parseSave('{').ok).toBe(false);
    expect(parseSave('{"format":"nope","stories":[]}').ok).toBe(false);
  });
});

interface Seen { auth?: string; body: string; url?: string }

async function listen(s: Server): Promise<number> {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return (s.address() as AddressInfo).port;
}

async function withServers(
  upstream: (req: IncomingMessage, seen: Seen, res: import('node:http').ServerResponse) => void,
  timeout: number,
  fn: (o: { app: number; up: number; seen: Seen }) => Promise<void>,
) {
  const seen: Seen = { body: '' };
  const up = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.body = Buffer.concat(chunks).toString();
      seen.auth = req.headers.authorization;
      seen.url = req.url;
      upstream(req, seen, res);
    });
  });
  const app = createApp({ generationHeadersTimeoutMs: timeout, distDir: 'dist' });
  const upPort = await listen(up);
  const appPort = await listen(app);
  try {
    await fn({ app: appPort, up: upPort, seen });
  } finally {
    up.closeAllConnections();
    app.closeAllConnections();
    up.close();
    app.close();
  }
}

const body = { model: 'm1', messages: [{ role: 'user', content: 'hello' }], temperature: 0.7 };
const post = (port: number, payload: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, ...headers },
    body: JSON.stringify(payload),
  });
const ok = (_r: IncomingMessage, _s: Seen, res: import('node:http').ServerResponse) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ model: 'm1', choices: [{ message: { content: 'The lantern sways.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
};

describe('mocked provider (T1)', () => {
  it('forwards the exact payload and key, returns content, hides the key', async () => {
    await withServers(ok, 5000, async ({ app, up, seen }) => {
      const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'sk-secret-123', body });
      const j = (await r.json()) as Record<string, any>;
      expect(j.ok).toBe(true);
      expect(j.content).toBe('The lantern sways.');
      expect(seen.url).toBe('/v1/chat/completions');
      expect(seen.auth).toBe('Bearer sk-secret-123');
      expect(seen.body).toBe(JSON.stringify(body));
      expect(j.request.body).toBe(JSON.stringify(body));
      expect(JSON.stringify(j)).not.toContain('sk-secret-123');
      expect(j.usage.prompt_tokens).toBe(5);
    });
  });
  it('sends a story of several MB as it is: the model sets the limit', async () => {
    await withServers(ok, 5000, async ({ app, up, seen }) => {
      const long = { ...body, messages: [{ role: 'system', content: 'Codex. '.repeat(500_000) }, ...body.messages] };
      expect((await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body: long })).status).toBe(200);
      expect(seen.body === JSON.stringify(long)).toBe(true);
    });
  });
  it('reports upstream errors without the key', async () => {
    await withServers((_r, _s, res) => { res.statusCode = 401; res.end('bad key sk-secret-123'); }, 5000, async ({ app, up }) => {
      const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'sk-secret-123', body });
      const j = (await r.json()) as Record<string, any>;
      expect(j.ok).toBe(false);
      expect(j.error.upstreamStatus).toBe(401);
      expect(JSON.stringify(j)).not.toContain('sk-secret-123');
    });
  });
  it('blocks redirects', async () => {
    await withServers((_r, _s, res) => { res.statusCode = 302; res.setHeader('location', 'http://127.0.0.1:1/x'); res.end(); }, 5000, async ({ app, up }) => {
      const j = (await (await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body })).json()) as Record<string, any>;
      expect(j.error.code).toBe('redirect_blocked');
    });
  });
  it('times out', async () => {
    await withServers(() => {}, 200, async ({ app, up }) => {
      const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body });
      expect(r.status).toBe(504);
      expect(((await r.json()) as Record<string, any>).error.code).toBe('upstream_timeout');
    });
  });
  it('rejects empty replies', async () => {
    await withServers((_r, _s, res) => res.end(JSON.stringify({ choices: [{ message: { content: ' ' } }] })), 5000, async ({ app, up }) => {
      const j = (await (await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body })).json()) as Record<string, any>;
      expect(j.error.code).toBe('empty_response');
    });
  });
  it('retains the reported token-limit cause and usage when a buffered, tool-free picker returns no text', async () => {
    const usage = { completion_tokens: 512, completion_tokens_details: { reasoning_tokens: 512 } };
    await withServers((_r, _s, res) => res.end(JSON.stringify({ usage, choices: [{ finish_reason: 'length', message: { content: '' } }] })), 5000, async ({ app, up }) => {
      const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'fixture', body: { ...body, max_tokens: 512 } });
      expect(await r.json()).toMatchObject({ ok: false, error: { code: 'length' }, accounting: { usage } });
    });
  });
  it('leaves usage null when the provider reports none', async () => {
    await withServers((_r, _s, res) => res.end(JSON.stringify({ choices: [{ message: { content: 'x' } }] })), 5000, async ({ app, up }) => {
      const j = (await (await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body })).json()) as Record<string, any>;
      expect(j.usage).toBeNull();
    });
  });
  it('enforces origin, host, content type, body keys and endpoint rules', async () => {
    await withServers(ok, 5000, async ({ app, up }) => {
      const base = `http://127.0.0.1:${up}/v1`;
      expect((await post(app, { baseUrl: base, body }, { origin: 'http://evil.example' })).status).toBe(403);
      expect((await post(app, { baseUrl: base, body }, { 'content-type': 'text/plain' })).status).toBe(415);
      expect((await post(app, { baseUrl: base, body: { ...body, prompt_caching: true } })).status).toBe(400);
      expect((await post(app, { baseUrl: 'http://example.com/v1', body })).status).toBe(400);
      expect((await post(app, { baseUrl: 'https://u:p@example.com/v1', body })).status).toBe(400);
      const bigBody = { baseUrl: base, body: { model: 'm', messages: [{ role: 'user', content: 'x'.repeat(33 * 1024 * 1024) }] } };
      expect((await post(app, bigBody)).status).toBe(413);
      const status = await new Promise<number>((resolve, reject) => {
        const rq = httpRequest({ host: '127.0.0.1', port: app, path: '/api/health', headers: { host: 'evil.example' } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        rq.on('error', reject);
        rq.end();
      });
      expect(status).toBe(403);
    });
  });
  it('aborts the upstream request when the client disconnects', async () => {
    let closed: () => void = () => {};
    const done = new Promise<void>((r) => (closed = r));
    await withServers((req) => { req.on('close', closed); }, 5000, async ({ app, up }) => {
      const ac = new AbortController();
      const p = post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body }).catch(() => null);
      setTimeout(() => ac.abort(), 0);
      const p2 = fetch(`http://127.0.0.1:${app}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${app}` },
        body: JSON.stringify({ baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'k', body }),
        signal: ac.signal,
      }).catch(() => null);
      await p2;
      await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('upstream not aborted')), 3000))]);
      void p;
    });
  });
});
