import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';

const PASS = 'fake-login-passphrase-for-tests';
const GOOD = 'sk-or-v1-synthetic-good-key';
const MGMT = 'sk-or-v1-synthetic-management-key';

async function listen(s: Server): Promise<string> {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const stop = (s: Server) => { s.closeAllConnections(); s.close(); };

async function withUpstream(fn: (origin: string, seen: IncomingHttpHeaders[]) => Promise<void>) {
  const seen: IncomingHttpHeaders[] = [];
  const up = createServer((req, res) => {
    seen.push(req.headers);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: { total_credits: 3, total_usage: 1 }, usd_balance: 1 }));
  });
  const origin = await listen(up);
  try { await fn(origin, seen); } finally { stop(up); }
}
async function withApp(opts: AppOptions, fn: (base: string, cookie: string) => Promise<void>) {
  const app = createApp(Object.assign({ passphrase: PASS, distDir: 'dist', upstreamTimeoutMs: 3000 }, opts));
  const base = await listen(app);
  try {
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: PASS }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await fn(base, cookie);
  } finally { stop(app); }
}
const json = (base: string, cookie: string, extra: Record<string, string> = {}) => ({ origin: base, cookie, 'content-type': 'application/json', ...extra });
const chat = { model: 'deepseek/deepseek-v4-pro', messages: [{ role: 'user', content: 'Go.' }] };

describe('credential confusion: app passphrase used as a provider key', () => {
  it.each(['openrouter', 'openrouter-management', 'nanogpt'])('refuses to save the passphrase as the %s key', async (provider) => {
    await withApp({ persistOpenRouterKey: async () => {}, persistOpenRouterManagementKey: async () => {}, persistServerKey: async () => {} }, async (base, cookie) => {
      const res = await fetch(`${base}/api/server-key?provider=${provider}`, { method: 'PUT', headers: json(base, cookie), body: JSON.stringify({ apiKey: PASS }) });
      const text = await res.text();
      expect(res.status).toBe(400);
      expect(text).toContain('access passphrase');
      expect(text).not.toContain(PASS);
    });
  });

  it('keeps the prior valid key when a replacement is rejected, and still saves a valid one', async () => {
    const saved: Array<string | undefined> = [];
    const opts: AppOptions = { openRouterApiKey: GOOD, persistOpenRouterKey: async (k) => { saved.push(k); } };
    await withApp(opts, async (base, cookie) => {
      const bad = await fetch(`${base}/api/server-key?provider=openrouter`, { method: 'PUT', headers: json(base, cookie), body: JSON.stringify({ apiKey: PASS }) });
      expect(bad.status).toBe(400);
      expect(saved).toEqual([]);
      expect(opts.openRouterApiKey).toBe(GOOD);
      const good = await fetch(`${base}/api/server-key?provider=openrouter`, { method: 'PUT', headers: json(base, cookie), body: JSON.stringify({ apiKey: 'sk-or-v1-synthetic-new-key' }) });
      expect(good.status).toBe(200);
      expect(saved).toEqual(['sk-or-v1-synthetic-new-key']);
    });
  });

  it('blocks a typed passphrase on generate without any upstream request or echo', async () => {
    await withUpstream(async (_o, seen) => {
      await withApp({}, async (base, cookie) => {
        const res = await fetch(base + '/api/generate', { method: 'POST', headers: json(base, cookie), body: JSON.stringify({ baseUrl: 'https://openrouter.ai/api/v1', apiKey: PASS, body: chat }) });
        const text = await res.text();
        expect(res.status).toBe(400);
        expect(text).toContain('access passphrase');
        expect(text).not.toContain(PASS);
        expect(seen).toHaveLength(0);
      });
    });
  });

  it('blocks an already-saved passphrase value at use time without falling back', async () => {
    await withUpstream(async (origin, seen) => {
      await withApp({ openRouterApiKey: PASS, openRouterManagementKey: PASS, serverApiKey: PASS, openRouterCreditsOrigin: origin, balanceOrigin: origin }, async (base, cookie) => {
        const gen = await fetch(base + '/api/generate', { method: 'POST', headers: json(base, cookie), body: JSON.stringify({ baseUrl: 'https://openrouter.ai/api/v1', apiKey: '', body: chat }) });
        const credits = await fetch(base + '/api/openrouter-balance', { headers: { origin: base, cookie } });
        const nano = await fetch(base + '/api/balance', { method: 'POST', headers: json(base, cookie), body: '{}' });
        for (const r of [gen, credits, nano]) {
          const text = await r.text();
          expect(r.status).toBe(400);
          expect(text).toContain('access passphrase');
          expect(text).not.toContain(PASS);
        }
        expect(seen).toHaveLength(0);
      });
    });
  });

  it('still forwards valid keys', async () => {
    await withUpstream(async (origin, seen) => {
      await withApp({ openRouterManagementKey: MGMT, serverApiKey: GOOD, openRouterCreditsOrigin: origin, balanceOrigin: origin }, async (base, cookie) => {
        const credits = await fetch(base + '/api/openrouter-balance', { headers: { origin: base, cookie } });
        expect(credits.status).toBe(200);
        const nano = await fetch(base + '/api/balance', { method: 'POST', headers: json(base, cookie), body: '{}' });
        expect(nano.status).toBe(200);
        expect(seen[0]!.authorization).toBe(`Bearer ${MGMT}`);
        expect(seen.some((h) => h['x-api-key'] === GOOD)).toBe(true);
      });
    });
  });
});
