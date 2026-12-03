import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';

const MGMT = 'sk-or-v1-synthetic-management-key';
const INF = 'sk-or-v1-synthetic-inference-key';
const NANO = 'sk-nano-synthetic-server-key';

async function listen(s: Server): Promise<string> {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const stop = (s: Server) => { s.closeAllConnections(); s.close(); };

interface Seen { url: string; headers: IncomingHttpHeaders }
type Handler = (n: number, res: import('node:http').ServerResponse) => void;

async function withMock(handler: Handler, fn: (origin: string, seen: Seen[]) => Promise<void>) {
  const seen: Seen[] = [];
  const up = createServer((req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    handler(seen.length, res);
  });
  const origin = await listen(up);
  try { await fn(origin, seen); } finally { stop(up); }
}
async function withApp(opts: AppOptions, fn: (base: string) => Promise<void>) {
  const app = createApp(Object.assign(opts, { distDir: 'dist', upstreamTimeoutMs: 3000 }));
  const base = await listen(app);
  try { await fn(base); } finally { stop(app); }
}
const ok = (body: unknown): Handler => (_n, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
const status = (code: number, extra: Record<string, string> = {}): Handler => (_n, res) => { res.writeHead(code, extra); res.end('{"error":"x"}'); };
const get = (base: string) => fetch(base + '/api/openrouter-balance', { headers: { origin: base } });
const put = (base: string, key: string) =>
  fetch(base + '/api/server-key?provider=openrouter-management', { method: 'PUT', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: key }) });
const chat = { model: 'deepseek/deepseek-v4-pro', messages: [{ role: 'user', content: 'Go.' }] };
const generate = (base: string, baseUrl: string, apiKey = '') =>
  fetch(base + '/api/generate', { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ baseUrl, apiKey, body: chat }) });

describe('OpenRouter account credits', () => {
  it('computes the remaining balance from source totals with the management key only', async () => {
    await withMock(ok({ data: { total_credits: 25.5, total_usage: 10.25 } }), async (origin, seen) => {
      await withApp({ openRouterManagementKey: MGMT, openRouterApiKey: INF, openRouterCreditsOrigin: origin }, async (base) => {
        const res = await get(base);
        const text = await res.text();
        expect(res.status).toBe(200);
        expect(JSON.parse(text)).toEqual({ ok: true, totalCredits: 25.5, totalUsage: 10.25, remaining: 15.25 });
        expect(seen[0]!.url).toBe('/api/v1/credits');
        expect(seen[0]!.headers.authorization).toBe(`Bearer ${MGMT}`);
        expect(text).not.toContain(MGMT);
        expect(res.headers.get('cache-control')).toBe('no-store');
      });
    });
  });

  it('refuses without a management key and never substitutes the inference key', async () => {
    await withMock(ok({ data: { total_credits: 1, total_usage: 0 } }), async (origin, seen) => {
      await withApp({ openRouterApiKey: INF, serverApiKey: NANO, openRouterCreditsOrigin: origin }, async (base) => {
        const res = await get(base);
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('no_key');
        expect(seen).toHaveLength(0);
      });
    });
  });

  it.each([
    ['missing totals', { data: { total_credits: 5 } }],
    ['negative', { data: { total_credits: -1, total_usage: 0 } }],
    ['string', { data: { total_credits: '5', total_usage: '1' } }],
    ['not an object', []],
  ])('rejects malformed payload: %s', async (_n, payload) => {
    await withMock(ok(payload), async (origin) => {
      await withApp({ openRouterManagementKey: MGMT, openRouterCreditsOrigin: origin }, async (base) => {
        const res = await get(base);
        const text = await res.text();
        expect(res.status).toBe(502);
        expect(JSON.parse(text).error.code).toBe('bad_payload');
        expect(text).not.toContain(MGMT);
      });
    });
  });

  it('maps upstream 401/403/5xx without logging the app out and without echoing the key', async () => {
    for (const [code, expected] of [[401, 'credential_rejected'], [403, 'credential_forbidden'], [503, 'upstream_error']] as const) {
      await withMock(status(code), async (origin) => {
        await withApp({ openRouterManagementKey: MGMT, openRouterCreditsOrigin: origin }, async (base) => {
          const res = await get(base);
          const text = await res.text();
          expect(res.status).toBe(502);
          expect(JSON.parse(text).error.code).toBe(expected);
          expect(text).not.toContain(MGMT);
        });
      });
    }
  });

  it('backs off after 429 without hitting upstream again', async () => {
    await withMock(status(429, { 'retry-after': '120' }), async (origin, seen) => {
      await withApp({ openRouterManagementKey: MGMT, openRouterCreditsOrigin: origin }, async (base) => {
        const first = await get(base);
        expect(first.status).toBe(429);
        expect((await first.json()).error.retryAfterSeconds).toBeGreaterThan(0);
        const second = await get(base);
        expect(second.status).toBe(429);
        expect(seen).toHaveLength(1);
      });
    });
  });

  it('denies redirects and never follows them', async () => {
    await withMock(status(302, { location: 'http://127.0.0.1:1/steal' }), async (origin, seen) => {
      await withApp({ openRouterManagementKey: MGMT, openRouterCreditsOrigin: origin }, async (base) => {
        const res = await get(base);
        expect((await res.json()).error.code).toBe('redirect_denied');
        expect(seen).toHaveLength(1);
      });
    });
  });

  it('bounds the response size', async () => {
    await withMock((_n, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: { total_credits: 1, total_usage: 0 }, pad: 'x'.repeat(200_000) })); }, async (origin) => {
      await withApp({ openRouterManagementKey: MGMT, openRouterCreditsOrigin: origin }, async (base) => {
        const res = await get(base);
        expect(res.status).toBe(502);
      });
    });
  });
});

describe('management key persistence', () => {
  it('saves, replaces and removes the key, reports a boolean only and never echoes it', async () => {
    const saved: (string | undefined)[] = [];
    await withApp({ persistOpenRouterManagementKey: async (k: string | undefined) => { saved.push(k); } }, async (base) => {
      const r1 = await put(base, MGMT);
      const t1 = await r1.text();
      expect(r1.status).toBe(200);
      expect(t1).not.toContain(MGMT);
      let health = await (await fetch(base + '/api/health')).text();
      expect(JSON.parse(health).openRouterManagementKey).toBe(true);
      expect(health).not.toContain(MGMT);
      const r2 = await put(base, MGMT + '-2');
      expect(r2.status).toBe(200);
      expect(saved).toEqual([MGMT, MGMT + '-2']);
      const del = await fetch(base + '/api/server-key?provider=openrouter-management', { method: 'DELETE', headers: { origin: base } });
      expect(del.status).toBe(200);
      health = await (await fetch(base + '/api/health')).text();
      expect(JSON.parse(health).openRouterManagementKey).toBe(false);
      expect(saved[saved.length - 1]).toBeUndefined();
      expect(saved).toHaveLength(3);
    });
  });
});

describe('OpenRouter inference key guard', () => {
  it('rejects with no_key before any upstream call when only management or Nano keys exist', async () => {
    await withMock(ok({ choices: [] }), async (origin, seen) => {
      await withApp({ openRouterManagementKey: MGMT, serverApiKey: NANO, openRouterKeyHosts: ['127.0.0.1'] }, async (base) => {
        const res = await generate(base, `${origin}/v1`);
        const text = await res.text();
        expect(res.status).toBe(400);
        expect(JSON.parse(text).error.code).toBe('no_key');
        expect(text).not.toContain(MGMT);
        expect(text).not.toContain(NANO);
        expect(seen).toHaveLength(0);
      });
    });
  });

  it('uses a typed or saved inference key and never the management key', async () => {
    await withMock(ok({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), async (origin, seen) => {
      await withApp({ openRouterManagementKey: MGMT, openRouterApiKey: INF, openRouterKeyHosts: ['127.0.0.1'] }, async (base) => {
        await generate(base, `${origin}/v1`);
        await generate(base, `${origin}/v1`, 'sk-typed');
        expect(seen[0]!.headers.authorization).toBe(`Bearer ${INF}`);
        expect(seen[1]!.headers.authorization).toBe('Bearer sk-typed');
        expect(JSON.stringify(seen)).not.toContain(MGMT);
      });
    });
  });
});
