import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { request } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { isDirectLocal } from '../server/auth.ts';

// tailscale serve and cloudflared connect to SillyNexus from 127.0.0.1, so a loopback socket alone
// must not unlock local commands: the forwarding headers they add mark the request as remote.

const PASS = 'correct horse battery';
let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn-mcp-proxy-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(opts: Partial<AppOptions>, fn: (port: number) => Promise<void>) {
  const app: Server = createApp({ distDir: 'dist', dataDir: dir, ...opts } as AppOptions);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  try {
    await fn((app.address() as AddressInfo).port);
  } finally {
    app.closeAllConnections();
    app.close();
  }
}

function raw(port: number, path: string, headers: Record<string, string>, method = 'GET', body?: string): Promise<{ status: number; text: string; cookie?: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

async function signIn(port: number): Promise<Record<string, string>> {
  const base = { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' };
  const r = await raw(port, '/api/login', base, 'POST', JSON.stringify({ passphrase: PASS }));
  expect(r.status).toBe(200);
  return { ...base, cookie: r.cookie! };
}

const STDIO = JSON.stringify({ name: 'Local tool', transport: 'stdio', command: 'node', args: ['-e', '1'] });
const HTTP = JSON.stringify({ name: 'Remote tool', transport: 'http', url: 'https://mcp.example.com/mcp' });
const TAILSCALE = { 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https', 'tailscale-user-login': 'someone@example.com' };

describe('isDirectLocal', () => {
  const req = (remoteAddress: string, headers: Record<string, string> = {}) => ({ socket: { remoteAddress }, headers }) as unknown as IncomingMessage;

  it('accepts a loopback socket without proxy headers', () => {
    expect(isDirectLocal(req('127.0.0.1'))).toBe(true);
    expect(isDirectLocal(req('::1'))).toBe(true);
    expect(isDirectLocal(req('::ffff:127.0.0.1'))).toBe(true);
  });

  it('rejects other machines and any forwarded request', () => {
    expect(isDirectLocal(req('192.168.1.20'))).toBe(false);
    for (const h of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'via', 'cf-connecting-ip', 'tailscale-user-login', 'tailscale-user-name']) {
      expect(isDirectLocal(req('127.0.0.1', { [h]: 'x' })), h).toBe(false);
    }
  });
});

describe('MCP commands through a local proxy', () => {
  it('this computer can add stdio servers and build local ones', async () => {
    await run({ passphrase: PASS }, async (port) => {
      const h = await signIn(port);
      expect((await raw(port, '/api/mcp/servers', h, 'POST', STDIO)).status).toBe(200);
      // An invalid body reaches validation (400) instead of being refused (403).
      expect((await raw(port, '/api/mcp/scaffold', h, 'POST', '{}')).status).toBe(400);
    });
  });

  it('a device signed in through tailscale serve cannot add stdio commands or build scripts', async () => {
    await run({ passphrase: PASS }, async (port) => {
      const h = { ...(await signIn(port)), ...TAILSCALE };
      const add = await raw(port, '/api/mcp/servers', h, 'POST', STDIO);
      expect(add.status).toBe(403);
      expect(add.text).toContain('not through Tailscale');
      expect((await raw(port, '/api/mcp/scaffold', h, 'POST', '{}')).status).toBe(403);
      // Remote HTTP MCP servers stay available from other devices.
      expect((await raw(port, '/api/mcp/servers', h, 'POST', HTTP)).status).toBe(200);
    });
  });

  it('cloudflared-style headers alone are enough to count as remote', async () => {
    await run({ passphrase: PASS }, async (port) => {
      const h = { ...(await signIn(port)), 'cf-connecting-ip': '203.0.113.7' };
      expect((await raw(port, '/api/mcp/servers', h, 'POST', STDIO)).status).toBe(403);
    });
  });

  it('SILLYNEXUS_ALLOW_REMOTE_MCP still opts in, with a passphrase', async () => {
    await run({ passphrase: PASS, allowRemoteMcpStdio: true }, async (port) => {
      const h = { ...(await signIn(port)), ...TAILSCALE };
      expect((await raw(port, '/api/mcp/servers', h, 'POST', STDIO)).status).toBe(200);
    });
  });

  it('without a passphrase a forwarded request cannot use MCP at all', async () => {
    await run({}, async (port) => {
      const origin = { origin: `http://127.0.0.1:${port}` };
      expect((await raw(port, '/api/mcp/servers', origin)).status).toBe(200);
      expect((await raw(port, '/api/mcp/servers', { ...origin, ...TAILSCALE })).status).toBe(403);
    });
  });
});
