import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { request } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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

  /** Every way to start or call one server. Answers the status of each, 502 when it was allowed and only the program itself failed. */
  async function useServer(port: number, h: Record<string, string>, id: string) {
    const post = async (path: string, body: object) => raw(port, path, h, 'POST', JSON.stringify(body));
    const batch = JSON.parse((await post('/api/mcp/call', { calls: [{ serverId: id, tool: 'x' }] })).text) as { results: { error: string }[] };
    return {
      connect: (await post(`/api/mcp/servers/${id}/connect`, {})).status,
      call: (await post('/api/mcp/call', { serverId: id, tool: 'x' })).status,
      resource: (await post('/api/mcp/read-resource', { serverId: id, uri: 'x' })).status,
      batchRefused: batch.results[0]!.error.includes('set an access passphrase'),
    };
  }
  const REFUSED = { connect: 403, call: 403, resource: 403, batchRefused: true }, ALLOWED = { connect: 502, call: 502, resource: 502, batchRefused: false };

  it('on a passwordless network, only this computer can start or call its own programs', async () => {
    await run({ noAuth: true }, async (port) => {
      const here = { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' };
      const { server } = JSON.parse((await raw(port, '/api/mcp/servers', here, 'POST', STDIO)).text) as { server: { id: string } };
      expect(await useServer(port, { ...here, ...TAILSCALE }, server.id)).toEqual(REFUSED);
      expect(await useServer(port, here, server.id)).toEqual(ALLOWED);
      // Nor can another device put something else in its place.
      expect((await raw(port, '/api/mcp/servers', { ...here, ...TAILSCALE }, 'POST', JSON.stringify({ ...JSON.parse(HTTP) as object, id: server.id }))).status).toBe(403);
    });
    for (const opts of [{ noAuth: true, allowRemoteMcpStdio: true }, { passphrase: PASS }]) {
      await run(opts, async (port) => {
        const h = opts.passphrase ? await signIn(port) : { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' };
        const { servers } = JSON.parse((await raw(port, '/api/mcp/servers', h)).text) as { servers: { id: string }[] };
        expect(await useServer(port, { ...h, ...TAILSCALE }, servers[0]!.id)).toEqual(ALLOWED);
      });
    }
  });

  it('forgets the saved token and headers of a server when its address changes', async () => {
    await run({ noAuth: true }, async (port) => {
      const h = { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' };
      const save = async (extra: object) => (JSON.parse((await raw(port, '/api/mcp/servers', h, 'POST', JSON.stringify({ ...JSON.parse(HTTP) as object, ...extra }))).text) as
        { server: { id: string; hasBearerToken?: boolean; headerKeys?: string[] } }).server;
      const { id } = await save({ bearerToken: 'mcp-secret-token', headers: { 'X-Key': 'other-secret' } });
      expect(await save({ id, enabled: false })).toMatchObject({ hasBearerToken: true, headerKeys: ['X-Key'] });
      const moved = await save({ id, url: 'https://elsewhere.example.com/mcp' });
      expect(moved.hasBearerToken).toBeUndefined();
      expect(moved.headerKeys).toBeUndefined();
      expect(await readFile(join(dir, 'mcp-servers.json'), 'utf8')).not.toContain('secret');
    });
  });
});
