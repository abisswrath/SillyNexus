import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { writeEnvKey } from '../server/envfile.ts';
import { createSampleStory } from './fixtures.ts';
import { serializeSave } from '../src/core/storage.ts';

const KEY = 'sk-saved-from-settings-123';
const PASS = 'correct horse battery';
let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn004-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(opts: AppOptions, fn: (port: number) => Promise<void>) {
  const app: Server = createApp(Object.assign(opts, { distDir: 'dist' }));
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  try {
    await fn((app.address() as AddressInfo).port);
  } finally {
    app.closeAllConnections();
    app.close();
  }
}

function client(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  let cookie = '';
  const f = async (path: string, init: RequestInit = {}, extra: Record<string, string> = {}) => {
    const res = await fetch(origin + path, { ...init, headers: { origin, ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined), ...extra } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0] ?? '';
    return res;
  };
  const put = (apiKey: unknown, extra: Record<string, string> = {}) =>
    f('/api/server-key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey }) }, extra);
  return { f, put };
}

describe('writeEnvKey', () => {
  it('adds, replaces and removes only the named line', async () => {
    const file = join(dir, '.env.local');
    await writeFile(file, '# comment\nSILLYNEXUS_PORT=5174\nNANOGPT_API_KEY=old\n');
    await writeEnvKey(file, 'NANOGPT_API_KEY', 'new-key');
    const after = await readFile(file, 'utf8');
    expect(after).toContain('NANOGPT_API_KEY=new-key');
    expect(after).not.toContain('=old');
    expect(after).toContain('SILLYNEXUS_PORT=5174');
    expect(after).toContain('# comment');
    await writeEnvKey(file, 'NANOGPT_API_KEY', undefined);
    const removed = await readFile(file, 'utf8');
    expect(removed).not.toContain('NANOGPT_API_KEY');
    expect(removed).toContain('SILLYNEXUS_PORT=5174');
  });

  it('creates the file when missing and rejects multi-line values', async () => {
    const file = join(dir, 'new.env');
    await writeEnvKey(file, 'NANOGPT_API_KEY', 'abc12345');
    expect(await readFile(file, 'utf8')).toBe('NANOGPT_API_KEY=abc12345\n');
    await expect(writeEnvKey(file, 'NANOGPT_API_KEY', 'a\nEVIL=1')).rejects.toThrow();
  });
});

describe('/api/server-key', () => {
  it('saves from loopback without a passphrase, never echoes it, and can remove it', async () => {
    const saved: (string | undefined)[] = [];
    const opts: AppOptions = { persistServerKey: async (k) => void saved.push(k) };
    await run(opts, async (port) => {
      const c = client(port);
      const res = await c.put(`  ${KEY}  `);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain(KEY);
      expect(saved).toEqual([KEY]);
      expect(opts.serverApiKey).toBe(KEY);
      const health = await (await c.f('/api/health')).text();
      expect(health).toContain('"serverKey":true');
      expect(health).not.toContain(KEY);
      const del = await c.f('/api/server-key', { method: 'DELETE' });
      expect(del.status).toBe(200);
      expect(saved).toEqual([KEY, undefined]);
      expect(opts.serverApiKey).toBeUndefined();
    });
  });

  it('rejects invalid keys, wrong content type, bad origin and other methods', async () => {
    const saved: (string | undefined)[] = [];
    await run({ persistServerKey: async (k) => void saved.push(k) }, async (port) => {
      const c = client(port);
      expect((await c.put('short')).status).toBe(400);
      expect((await c.put('has space inside key')).status).toBe(400);
      expect((await c.put(42)).status).toBe(400);
      expect((await c.f('/api/server-key', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: KEY })).status).toBe(415);
      expect((await c.put(KEY, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await c.f('/api/server-key')).status).toBe(405);
      expect(saved).toEqual([]);
    });
  });

  it('is disabled when the server cannot persist', async () => {
    await run({}, async (port) => {
      expect((await client(port).put(KEY)).status).toBe(404);
    });
  });

  it('requires a session when a passphrase is set, and the library then rejects the key', async () => {
    const saved: (string | undefined)[] = [];
    await run({ passphrase: PASS, dataDir: dir, persistServerKey: async (k) => void saved.push(k) }, async (port) => {
      const c = client(port);
      expect((await c.put(KEY)).status).toBe(401);
      expect(saved).toEqual([]);
      await c.f('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: PASS }) });
      expect((await c.put(KEY)).status).toBe(200);
      const leaky = { ...createSampleStory(false), id: 'leak', title: `contains ${KEY}`, updatedAt: Date.now() };
      const res = await c.f('/api/library/leak', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: serializeSave([leaky]) });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });
});

describe('balance proxy', () => {
  async function upstream(fn: (origin: string, seen: { key: string; auth: string }[]) => Promise<void>) {
    const { createServer } = await import('node:http');
    const seen: { key: string; auth: string }[] = [];
    const up = createServer((req, res) => {
      seen.push({ key: String(req.headers['x-api-key'] ?? ''), auth: String(req.headers.authorization ?? '') });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/check-balance') res.end(JSON.stringify({ usd_balance: '10.00000000', usd_spendable_balance: '9.5', usd_pending_usage: '0.000123', nano_balance: '0', nanoDepositAddress: 'nano_SECRETADDR' }));
      else res.end(JSON.stringify({ active: false, state: 'inactive', weeklyInputTokens: { used: 0, remaining: 60000000 } }));
    });
    up.listen(0, '127.0.0.1');
    await once(up, 'listening');
    try { await fn(`http://127.0.0.1:${(up.address() as AddressInfo).port}`, seen); } finally { up.closeAllConnections(); up.close(); }
  }

  it('returns balance with the server key and never leaks key or deposit address', async () => {
    await upstream(async (origin, seen) => {
      await run({ serverApiKey: KEY, balanceOrigin: origin }, async (port) => {
        const { f } = client(port);
        const res = await f('/api/balance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).not.toContain(KEY);
        expect(text).not.toContain('SECRETADDR');
        const j = JSON.parse(text);
        expect(j).toMatchObject({ ok: true, usd: 10, usdSpendable: 9.5, usdPending: 0.000123, nano: 0, subscription: { active: false, state: 'inactive', weeklyUsed: 0, weeklyRemaining: 60000000 } });
        expect(seen.some((s) => s.key === KEY)).toBe(true);
      });
    });
  });

  it('prefers a typed key and reports no_key without any key', async () => {
    await upstream(async (origin, seen) => {
      await run({ balanceOrigin: origin }, async (port) => {
        const { f } = client(port);
        const none = await f('/api/balance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        expect(none.status).toBe(400);
        const typed = await f('/api/balance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: 'sk-typed' }) });
        expect(typed.status).toBe(200);
        expect(seen.some((s) => s.key === 'sk-typed')).toBe(true);
      });
    });
  });

  it('requires a session when a passphrase is set', async () => {
    await run({ serverApiKey: KEY, passphrase: PASS, balanceOrigin: 'http://127.0.0.1:9' }, async (port) => {
      const { f } = client(port);
      const res = await f('/api/balance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(res.status).toBe(401);
    });
  });
});
