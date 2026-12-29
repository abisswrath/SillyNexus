import { afterEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, customKeyApplies } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { loadModelCatalog } from '../server/models.ts';

const KEY = 'sk-custom-provider-key-123';
const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** A minimal OpenAI-compatible model server (bare IDs, as Ollama or LM Studio return them). */
async function fakeProvider(): Promise<{ base: string; auth: (string | undefined)[] }> {
  const auth: (string | undefined)[] = [];
  const port = await listen(createServer((req, res) => {
    auth.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    if (req.url?.endsWith('/chat/completions')) return res.end(JSON.stringify({ choices: [{ message: { content: 'Rain over the harbor.' }, finish_reason: 'stop' }] }));
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'llama3.1:8b', object: 'model', owned_by: 'library' }, { id: 'qwen2.5:14b', object: 'model' }] }));
  }));
  return { base: `http://127.0.0.1:${port}/v1`, auth };
}

describe('custom OpenAI-compatible providers', () => {
  it('lists the models of a keyless local server', async () => {
    const p = await fakeProvider();
    const r = await loadModelCatalog(p.base, '');
    expect(r.ok && r.catalog.models.map((m) => m.id)).toEqual(['llama3.1:8b', 'qwen2.5:14b']);
    expect(r.ok && r.catalog.basic).toBe(true);
    expect(p.auth).toEqual([undefined]);
  });

  it('sends the saved custom key only to the exact endpoint it was saved for', async () => {
    const p = await fakeProvider();
    await loadModelCatalog(p.base, '', { customApiKey: KEY, customBaseUrl: `${p.base}/` });
    await loadModelCatalog(p.base.replace('/v1', '/v2'), '', { customApiKey: KEY, customBaseUrl: p.base });
    await loadModelCatalog(p.base, 'typed-key-wins', { customApiKey: KEY, customBaseUrl: p.base });
    expect(p.auth).toEqual([`Bearer ${KEY}`, undefined, 'Bearer typed-key-wins']);
    expect(customKeyApplies(p.base, { customApiKey: KEY, customBaseUrl: p.base })).toBe(true);
    expect(customKeyApplies(p.base, { customBaseUrl: p.base })).toBe(false);
  });

  it('saves, reports and removes the custom key without echoing it, and refuses NanoGPT/OpenRouter URLs', async () => {
    const saved: [string | undefined, string | undefined][] = [];
    const opts: AppOptions = { distDir: 'dist', persistCustomKey: async (k, url) => void saved.push([k, url]) };
    const port = await listen(createApp(opts));
    const origin = `http://127.0.0.1:${port}`;
    const put = (body: unknown) => fetch(`${origin}/api/server-key?provider=custom`, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const ok = await put({ apiKey: KEY, baseUrl: 'https://api.example.com/v1/' });
    expect(ok.status).toBe(200);
    expect(await ok.text()).not.toContain(KEY);
    expect(saved).toEqual([[KEY, 'https://api.example.com/v1']]);
    const health = await (await fetch(`${origin}/api/health`, { headers: { origin } })).text();
    expect(health).toContain('"customKeyUrl":"https://api.example.com/v1"');
    expect(health).not.toContain(KEY);

    expect((await put({ apiKey: KEY, baseUrl: 'https://api.nano-gpt.com/api/v1' })).status).toBe(400);
    expect((await put({ apiKey: KEY, baseUrl: 'https://openrouter.ai/api/v1' })).status).toBe(400);
    expect((await put({ apiKey: KEY, baseUrl: 'http://example.com/v1' })).status).toBe(400);
    expect((await put({ apiKey: KEY })).status).toBe(400);

    const del = await fetch(`${origin}/api/server-key?provider=custom`, { method: 'DELETE', headers: { origin } });
    expect(del.status).toBe(200);
    expect(saved.at(-1)).toEqual([undefined, undefined]);
    expect(opts.customApiKey).toBeUndefined();
  });

  it('lets other devices use a keyless model of this computer once it has worked there, and nothing else on it', async () => {
    const ollama = await fakeProvider(), other = await fakeProvider(), saved: string[][] = [];
    const opts: AppOptions = { distDir: 'dist', noAuth: true, customApiKey: KEY, customBaseUrl: 'https://api.example.com/v1', persistLocalModels: async (urls) => void saved.push([...urls]) };
    const ask = async (options: AppOptions, device: 'pc' | 'phone', path: string, body: object) => {
      const origin = `http://127.0.0.1:${await listen(createApp(options))}`;
      const forwarded: Record<string, string> = device === 'phone' ? { 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https' } : {};
      const r = await fetch(origin + path, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...forwarded }, body: JSON.stringify(body) });
      return { status: r.status, text: await r.text() };
    };
    const play = { baseUrl: ollama.base, apiKey: '', body: { model: 'llama3.1:8b', messages: [{ role: 'user', content: 'Look around' }] } };

    const early = await ask(opts, 'phone', '/api/generate', play);
    expect(early.status).toBe(403);
    expect(early.text).toContain('Use it there once');
    expect((await ask(opts, 'pc', '/api/generate', play)).status).toBe(200);
    expect(saved).toEqual([[ollama.base]]);
    // People write the same computer in more than one way. Whether "localhost" reaches this one depends on the system, so only the permission counts.
    expect((await ask(opts, 'phone', '/api/models', { baseUrl: ollama.base.replace('127.0.0.1', 'localhost') })).status).not.toBe(403);
    expect((await ask(opts, 'phone', '/api/models', { baseUrl: other.base })).status).toBe(403);
    // The saved key of a hosted service is still there, and never went to the local model.
    expect(opts).toMatchObject({ customApiKey: KEY, customBaseUrl: 'https://api.example.com/v1' });
    expect(ollama.auth.filter(Boolean)).toEqual([]);
    // After a restart it is still allowed.
    expect((await ask({ distDir: 'dist', noAuth: true, localModels: saved[0] }, 'phone', '/api/generate', play)).status).toBe(200);
  });
});
