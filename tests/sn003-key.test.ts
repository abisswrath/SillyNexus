import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { localKeyApplies } from '../src/core/endpoint.ts';

const SERVER_KEY = 'sk-server-local-999';

async function listen(s: Server): Promise<number> {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return (s.address() as AddressInfo).port;
}

async function run(opts: AppOptions, fn: (o: { app: number; up: number; auth: () => string | undefined }) => Promise<void>) {
  let auth: string | undefined;
  const up = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      auth = req.headers.authorization;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  const app = createApp({ upstreamTimeoutMs: 5000, distDir: 'dist', ...opts });
  const upPort = await listen(up);
  const appPort = await listen(app);
  try {
    await fn({ app: appPort, up: upPort, auth: () => auth });
  } finally {
    up.closeAllConnections();
    app.closeAllConnections();
    up.close();
    app.close();
  }
}

const body = { model: 'm1', messages: [{ role: 'user', content: 'hi' }] };
const post = (port: number, payload: unknown) =>
  fetch(`http://127.0.0.1:${port}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify(payload),
  });
const health = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as Record<string, unknown>;

describe('server-side key (.env.local)', () => {
  it('only applies to NanoGPT https hosts by default', () => {
    expect(localKeyApplies('https://api.nano-gpt.com/api/v1')).toBe(true);
    expect(localKeyApplies('https://nano-gpt.com/api/v1')).toBe(true);
    expect(localKeyApplies('http://api.nano-gpt.com/api/v1')).toBe(false);
    expect(localKeyApplies('https://evil.example/api/v1')).toBe(false);
    expect(localKeyApplies('https://api.nano-gpt.com.evil.example/v1')).toBe(false);
    expect(localKeyApplies('')).toBe(false);
  });

  it('health reports the key presence, never the key', async () => {
    await run({ serverApiKey: SERVER_KEY }, async ({ app }) => {
      const h = await health(app);
      expect(h.serverKey).toBe(true);
      expect(JSON.stringify(h)).not.toContain(SERVER_KEY);
    });
    await run({}, async ({ app }) => {
      expect((await health(app)).serverKey).toBe(false);
    });
  });

  it('uses the server key when the client sends none, without echoing it', async () => {
    await run({ serverApiKey: SERVER_KEY, serverKeyHosts: ['127.0.0.1'] }, async ({ app, up, auth }) => {
      const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: '', body });
      const text = await r.text();
      expect(JSON.parse(text).ok).toBe(true);
      expect(auth()).toBe(`Bearer ${SERVER_KEY}`);
      expect(text).not.toContain(SERVER_KEY);
    });
  });

  it('a typed client key overrides the server key', async () => {
    await run({ serverApiKey: SERVER_KEY, serverKeyHosts: ['127.0.0.1'] }, async ({ app, up, auth }) => {
      await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: 'sk-typed', body });
      expect(auth()).toBe('Bearer sk-typed');
    });
  });

  it('never sends the server key to a non-listed host', async () => {
    await run({ serverApiKey: SERVER_KEY }, async ({ app, up, auth }) => {
      const r = await post(app, { baseUrl: `http://127.0.0.1:${up}/v1`, apiKey: '', body });
      const text = await r.text();
      expect(auth()).toBeUndefined();
      expect(text).not.toContain(SERVER_KEY);
    });
  });
});
